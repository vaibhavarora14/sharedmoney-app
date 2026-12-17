import { verifyAuth } from "../_shared/auth.ts";
import { guestSignInRequiredResponse } from "../_shared/guest.ts";
import { SUPABASE_SERVICE_ROLE_KEY } from "../_shared/env.ts";
import { createErrorResponse, handleError } from "../_shared/error-handler.ts";
import {
  createEmptyResponse,
  createSuccessResponse,
} from "../_shared/response.ts";
import { fetchUserEmails } from "../_shared/user-email.ts";
import { fetchUserProfiles } from "../_shared/user-profiles.ts";
import {
  findUserIdByEmail,
  findUserIdByPhone,
  isGuestAccount,
  isMutuallyBlocked,
} from "../_shared/user-lookup.ts";
import {
  CONNECT_CODES,
  isUniqueViolation,
  noAccountCodeFor,
  normalizeOptionalPhoneInput,
  resolveConnectCandidates,
  uniqueViolationField,
} from "../_shared/connect-identity.ts";
import {
  buildReusablePeopleDirectory,
  directoryWantsAccounts,
  isReusableParticipantType,
  REUSABLE_PARTICIPANT_TYPES,
  resolveReuseSourceName,
  type ReusablePerson,
} from "../_shared/reusable-people.ts";
import {
  addExistingAccountErrorContext,
  addExistingAccountParticipant,
  reuseAccountAllowed,
  canManageGroupParticipants,
} from "../_shared/participant-permissions.ts";
import {
  isMissingTargetMembershipError,
  planPersonRemoval,
} from "../_shared/remove-person.ts";
import {
  EMAIL_FORMAT_ERROR,
  isValidEmail,
  isValidUUID,
  PHONE_FORMAT_ERROR,
  validateBodySize,
} from "../_shared/validation.ts";

/**
 * Participants Edge Function
 *
 * Handles group people:
 * - GET /participants?group_id=xxx - Get all participants (members, invited, former) for a group
 * - POST /participants - Add a person to a group with name and optional email
 * - PATCH /participants/:id - Edit a person's name/email
 * - POST /participants/:id/invite - Invite a person with an email
 * - POST /participants/:id/connect - Connect a person to an existing SharedMoney account by email
 * - DELETE /participants/:id - Remove an active person (delete if unused, otherwise mark former)
 * @route /functions/v1/participants
 * @requires Authentication
 */

/** Same text connect_group_participant raises for a refused account. */
const ACCOUNT_NOT_CONNECTABLE_MESSAGE =
  "This account can't be connected to this participant";

interface Participant {
  id: string;
  group_id: string;
  user_id?: string | null;
  email?: string | null;
  phone?: string | null;
  type: "member" | "invited" | "former";
  role?: "owner" | "member";
  full_name?: string | null;
  avatar_url?: string | null;
  joined_at?: string | null;
  left_at?: string | null;
  created_at: string;
  updated_at: string;
}

interface CreateParticipantRequest {
  group_id?: string;
  full_name?: string;
  email?: string | null;
  /** Reuses someone the requester has already been grouped with. */
  source_participant_id?: string;
}

interface UpdateParticipantRequest {
  full_name?: string;
  email?: string | null;
  phone?: string | null;
  country_code?: string | null;
}

interface ParticipantIdentity {
  id: string;
  user_id?: string | null;
  email?: string | null;
  full_name: string;
}

function normalizeName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 255) return null;
  return trimmed;
}

function normalizeOptionalEmail(email: unknown): string | null {
  if (email === undefined || email === null) return null;
  if (typeof email !== "string") return null;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

async function requireCanManageParticipants(
  supabase: Awaited<ReturnType<typeof verifyAuth>>["supabase"],
  groupId: string,
  userId: string,
): Promise<boolean> {
  // Active membership only. A group creator who left is refused (#677).
  return await canManageGroupParticipants(supabase, groupId, userId);
}

async function hasBeenGroupedIn(
  supabase: Awaited<ReturnType<typeof verifyAuth>>["supabase"],
  groupId: string,
  userId: string,
): Promise<boolean> {
  const { data: membership, error: membershipError } = await supabase
    .from("group_members")
    .select("id")
    .eq("group_id", groupId)
    .eq("user_id", userId)
    .maybeSingle();

  if (!membershipError && membership) return true;

  const { data: group, error: groupError } = await supabase
    .from("groups")
    .select("created_by")
    .eq("id", groupId)
    .maybeSingle();

  return !groupError && !!group &&
    (group as { created_by: string }).created_by === userId;
}

async function fetchParticipantById(
  supabase: Awaited<ReturnType<typeof verifyAuth>>["supabase"],
  participantId: string,
): Promise<Participant | null> {
  const { data, error } = await supabase
    .from("participants")
    .select("*")
    .eq("id", participantId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return (data as Participant | null) ?? null;
}

function toPersonIdentity(
  person: Participant,
  profileName?: string | null,
  profileEmail?: string | null,
): ParticipantIdentity {
  return {
    id: person.id,
    user_id: person.user_id,
    email: person.email || profileEmail || null,
    full_name: person.full_name || profileName || "",
  };
}

async function fetchReusablePeople(
  supabase: Awaited<ReturnType<typeof verifyAuth>>["supabase"],
  targetGroupId: string | null,
  userId: string,
  currentUserEmail: string | null,
  includeUserId = false,
): Promise<ReusablePerson[]> {
  const [membershipsResult, ownedGroupsResult] = await Promise.all([
    supabase
      .from("group_members")
      .select("group_id")
      .eq("user_id", userId),
    supabase
      .from("groups")
      .select("id")
      .eq("created_by", userId),
  ]);

  if (membershipsResult.error) throw membershipsResult.error;
  if (ownedGroupsResult.error) throw ownedGroupsResult.error;

  const groupIds = new Set<string>();
  (membershipsResult.data || []).forEach((membership: { group_id: string }) =>
    groupIds.add(membership.group_id)
  );
  (ownedGroupsResult.data || []).forEach((group: { id: string }) =>
    groupIds.add(group.id)
  );

  if (groupIds.size === 0) return [];

  const directoryGroupIds = Array.from(groupIds);
  const { data: people, error: peopleError } = await supabase
    .from("participants")
    .select("id, group_id, user_id, email, full_name, type, created_at")
    .in("group_id", directoryGroupIds)
    .in("type", [...REUSABLE_PARTICIPANT_TYPES])
    .order("created_at", { ascending: true });

  if (peopleError) throw peopleError;

  const participantRows = (people as Participant[] | null) ?? [];
  const userIds = participantRows
    .map((person) => person.user_id)
    .filter((id): id is string => Boolean(id));
  const [profileMap, emailMap] = await Promise.all([
    fetchUserProfiles(supabase, userIds),
    fetchUserEmails(userIds, userId, currentUserEmail),
  ]);

  const candidates: ParticipantIdentity[] = [];
  const alreadyInTarget: ParticipantIdentity[] = [];

  for (const person of participantRows) {
    const profile = person.user_id ? profileMap.get(person.user_id) : undefined;
    const identity = toPersonIdentity(
      person,
      profile?.full_name,
      person.user_id ? emailMap.get(person.user_id) ?? null : null,
    );
    if (person.group_id === targetGroupId) {
      alreadyInTarget.push(identity);
    } else {
      candidates.push(identity);
    }
  }

  return buildReusablePeopleDirectory(candidates, {
    excludeUserId: userId,
    excludePeople: alreadyInTarget,
    includeUserId,
  });
}

async function createInvitation(
  supabase: Awaited<ReturnType<typeof verifyAuth>>["supabase"],
  groupId: string,
  email: string,
  invitedBy: string,
): Promise<{ id: string } | null> {
  const normalizedEmail = email.toLowerCase().trim();

  const { data: existingInvitation } = await supabase
    .from("group_invitations")
    .select("id")
    .eq("group_id", groupId)
    .eq("email", normalizedEmail)
    .eq("status", "pending")
    .maybeSingle();

  if (existingInvitation) {
    return null;
  }

  const tokenArray = new Uint8Array(32);
  crypto.getRandomValues(tokenArray);
  const token = Array.from(tokenArray)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const { data: invitation, error: inviteError } = await supabase
    .from("group_invitations")
    .insert({
      group_id: groupId,
      email: normalizedEmail,
      invited_by: invitedBy,
      token,
      status: "pending",
    })
    .select("id")
    .single();

  if (inviteError) {
    throw inviteError;
  }

  return invitation as { id: string };
}

Deno.serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === "OPTIONS") {
    return createEmptyResponse(200, req);
  }

  try {
    const authResult = await verifyAuth(req);
    const { user, supabase } = authResult;

    const url = new URL(req.url);
    const pathParts = url.pathname.split("/").filter(Boolean);
    const participantId = pathParts[pathParts.length - 2] === "participants"
      ? pathParts[pathParts.length - 1]
      : null;
    const action = participantId ? null : pathParts[pathParts.length - 1];
    const actionParticipantId = action === "invite" || action === "connect"
      ? pathParts[pathParts.length - 2]
      : null;
    if ((action === "invite" || action === "connect") && authResult.isAnonymous) {
      return guestSignInRequiredResponse(req);
    }
    const httpMethod = req.method;

    if (httpMethod !== "GET") {
      const bodyText = await req.text().catch(() => null);
      const bodySizeValidation = validateBodySize(bodyText);
      if (!bodySizeValidation.valid) {
        return createErrorResponse(
          413,
          bodySizeValidation.error || "Request body too large",
          "VALIDATION_ERROR",
          undefined,
          req,
        );
      }

      let requestData: CreateParticipantRequest | UpdateParticipantRequest;
      try {
        requestData = bodyText ? JSON.parse(bodyText) : {};
      } catch {
        return createErrorResponse(
          400,
          "Invalid JSON in request body",
          "VALIDATION_ERROR",
          undefined,
          req,
        );
      }

      if (httpMethod === "POST" && !actionParticipantId) {
        const createData = requestData as CreateParticipantRequest;
        const groupId = createData.group_id;

        if (!groupId || !isValidUUID(groupId)) {
          return createErrorResponse(
            400,
            "Invalid group_id format. Expected UUID.",
            "VALIDATION_ERROR",
            undefined,
            req,
          );
        }

        const canManage = await requireCanManageParticipants(
          supabase,
          groupId,
          user.id,
        );
        if (!canManage) {
          return createErrorResponse(
            403,
            "You must be an active group member to add people",
            "PERMISSION_DENIED",
            undefined,
            req,
          );
        }

        if (createData.source_participant_id !== undefined) {
          if (!isValidUUID(createData.source_participant_id)) {
            return createErrorResponse(
              400,
              "Invalid source_participant_id format. Expected UUID.",
              "VALIDATION_ERROR",
              undefined,
              req,
            );
          }

          const source = await fetchParticipantById(
            supabase,
            createData.source_participant_id,
          );
          if (
            !source ||
            !isReusableParticipantType(source.type) ||
            source.group_id === groupId
          ) {
            return createErrorResponse(
              404,
              "That person is not available to reuse",
              "NOT_FOUND",
              undefined,
              req,
            );
          }

          const canAccessSource = await hasBeenGroupedIn(
            supabase,
            source.group_id,
            user.id,
          );
          if (!canAccessSource) {
            return createErrorResponse(
              403,
              "You do not have access to that person",
              "PERMISSION_DENIED",
              undefined,
              req,
            );
          }

          const profileMap = source.user_id
            ? await fetchUserProfiles(supabase, [source.user_id])
            : new Map();
          const sourceProfile = source.user_id
            ? profileMap.get(source.user_id)
            : null;
          // Resolve the name the same way the "add from existing" directory
          // does: participant name, then profile name, then email local part.
          // Otherwise people the picker offers (e.g. linked accounts with a
          // blank cached name) are rejected here. See Sentry REACT-NATIVE-22.
          const knownName = (source.full_name || "").trim() ||
            (sourceProfile?.full_name || "").trim();
          const sourceEmail = source.email ||
            (!knownName && source.user_id
              ? (await fetchUserEmails(
                [source.user_id],
                user.id,
                user.email ?? null,
              )).get(source.user_id) ?? null
              : null);
          const fullName = normalizeName(
            resolveReuseSourceName(knownName, sourceEmail),
          );

          if (!fullName) {
            return createErrorResponse(
              400,
              "This person needs a name before they can be reused",
              "VALIDATION_ERROR",
              undefined,
              req,
            );
          }

          if (source.user_id) {
            const { data: existingByUser, error: existingUserError } =
              await supabase
                .from("participants")
                .select("*")
                .eq("group_id", groupId)
                .eq("user_id", source.user_id)
                .maybeSingle();

            if (existingUserError) {
              return handleError(
                existingUserError,
                "checking existing person",
                req,
              );
            }
            if (existingByUser) {
              return createSuccessResponse(existingByUser, 200, 0, req);
            }

            // Caller check first (link rule), then the account rule (no
            // guest account, no block either way; a failed lookup refuses),
            // both before the placeholder insert.
            const added = await addExistingAccountParticipant(supabase, {
              groupId,
              accountUserId: source.user_id,
              fullName,
              avatarUrl: source.avatar_url || sourceProfile?.avatar_url ||
                null,
              joinedAt: new Date().toISOString(),
              accountAllowed: () =>
                reuseAccountAllowed(
                  { isGuestAccount, isMutuallyBlocked },
                  user.id,
                  source.user_id as string,
                ),
            });

            if (!added.ok && added.reason === "not_allowed") {
              return createErrorResponse(
                403,
                "You must be an active group member to add an existing account",
                "PERMISSION_DENIED",
                undefined,
                req,
              );
            }
            if (!added.ok && added.reason === "account_refused") {
              return createErrorResponse(
                403,
                ACCOUNT_NOT_CONNECTABLE_MESSAGE,
                "PERMISSION_DENIED",
                undefined,
                req,
              );
            }
            if (!added.ok) {
              return handleError(
                added.error,
                addExistingAccountErrorContext[added.stage],
                req,
              );
            }
            const canonicalParticipantId = added.participantId;
            const connectedParticipant = await fetchParticipantById(
              supabase,
              canonicalParticipantId as string,
            );
            return createSuccessResponse(connectedParticipant, 201, 0, req);
          }

          const email = normalizeOptionalEmail(source.email);
          if (email) {
            const { data: existingByEmail, error: existingEmailError } =
              await supabase
                .from("participants")
                .select("*")
                .eq("group_id", groupId)
                .eq("email", email)
                .maybeSingle();

            if (existingEmailError) {
              return handleError(
                existingEmailError,
                "checking existing person",
                req,
              );
            }
            if (existingByEmail) {
              return createSuccessResponse(existingByEmail, 200, 0, req);
            }
          }

          const { data: participant, error: insertError } = await supabase
            .from("participants")
            .insert({
              group_id: groupId,
              email,
              type: "member",
              role: "member",
              full_name: fullName,
              avatar_url: source.avatar_url || null,
              joined_at: new Date().toISOString(),
            })
            .select()
            .single();

          if (insertError) {
            return handleError(insertError, "reusing person", req);
          }
          return createSuccessResponse(participant, 201, 0, req);
        }

        const fullName = normalizeName(createData.full_name);
        const email = normalizeOptionalEmail(createData.email);

        if (!fullName) {
          return createErrorResponse(
            400,
            "Name is required and must be 255 characters or fewer",
            "VALIDATION_ERROR",
            undefined,
            req,
          );
        }

        if (
          createData.email !== undefined &&
          createData.email !== null &&
          typeof createData.email !== "string"
        ) {
          return createErrorResponse(
            400,
            EMAIL_FORMAT_ERROR,
            CONNECT_CODES.INVALID_EMAIL,
            undefined,
            req,
          );
        }

        if (email && !isValidEmail(email)) {
          return createErrorResponse(
            400,
            EMAIL_FORMAT_ERROR,
            "VALIDATION_ERROR",
            undefined,
            req,
          );
        }

        if (email) {
          const { data: existingByEmail, error: existingError } = await supabase
            .from("participants")
            .select("*")
            .eq("group_id", groupId)
            .eq("email", email)
            .maybeSingle();

          if (existingError) {
            return handleError(
              existingError,
              "checking existing participant",
              req,
            );
          }

          if (existingByEmail) {
            const { data: updatedParticipant, error: updateError } =
              await supabase
                .from("participants")
                .update({
                  full_name: fullName,
                  type: "member",
                  role: (existingByEmail as Participant).role || "member",
                  updated_at: new Date().toISOString(),
                })
                .eq("id", (existingByEmail as Participant).id)
                .select()
                .single();

            if (updateError) {
              return handleError(
                updateError,
                "updating existing participant",
                req,
              );
            }

            return createSuccessResponse(updatedParticipant, 200, 0, req);
          }
        }

        const { data: participant, error: insertError } = await supabase
          .from("participants")
          .insert({
            group_id: groupId,
            email,
            type: "member",
            role: "member",
            full_name: fullName,
            joined_at: new Date().toISOString(),
          })
          .select()
          .single();

        if (insertError) {
          return handleError(insertError, "creating participant", req);
        }

        return createSuccessResponse(participant, 201, 0, req);
      }

      if (
        httpMethod === "DELETE" && participantId && isValidUUID(participantId)
      ) {
        const participant = await fetchParticipantById(supabase, participantId);
        if (!participant) {
          return createErrorResponse(
            404,
            "Person not found",
            "NOT_FOUND",
            undefined,
            req,
          );
        }

        if (participant.type !== "member") {
          return createErrorResponse(
            400,
            "Only active people can be removed from a group",
            "VALIDATION_ERROR",
            undefined,
            req,
          );
        }

        const isSelf = participant.user_id === user.id;
        const canManage = await requireCanManageParticipants(
          supabase,
          participant.group_id,
          user.id,
        );
        if (!canManage && !isSelf) {
          return createErrorResponse(
            403,
            "You must be an active group member to remove people",
            "PERMISSION_DENIED",
            undefined,
            req,
          );
        }

        const [splitResult, payerResult, multiPayerResult, settlementResult] = await Promise.all([
          supabase
            .from("transaction_splits")
            .select("id")
            .eq("participant_id", participant.id)
            .limit(1),
          supabase
            .from("transactions")
            .select("id")
            .eq("paid_by_participant_id", participant.id)
            .limit(1),
          supabase
            .from("transaction_payers")
            .select("id")
            .eq("participant_id", participant.id)
            .limit(1),
          supabase
            .from("settlements")
            .select("id")
            .or(
              `from_participant_id.eq.${participant.id},to_participant_id.eq.${participant.id}`,
            )
            .limit(1),
        ]);

        if (splitResult.error) return handleError(splitResult.error, "checking expense history", req);
        if (payerResult.error) return handleError(payerResult.error, "checking expense history", req);
        if (multiPayerResult.error) return handleError(multiPayerResult.error, "checking expense history", req);
        if (settlementResult.error) return handleError(settlementResult.error, "checking settlement history", req);

        const hasHistory =
          (splitResult.data?.length || 0) > 0 ||
          (payerResult.data?.length || 0) > 0 ||
          (multiPayerResult.data?.length || 0) > 0 ||
          (settlementResult.data?.length || 0) > 0;
        const plan = planPersonRemoval(participant, hasHistory);

        if (plan.action === "reject") {
          return createErrorResponse(
            400,
            "Only active people can be removed from a group",
            "VALIDATION_ERROR",
            undefined,
            req,
          );
        }

        if (plan.action === "mark_former" && plan.leaveMembership && participant.user_id) {
          const { error: rpcError } = await supabase.rpc("remove_group_member", {
            p_group_id: participant.group_id,
            p_user_id: participant.user_id,
          });

          if (rpcError && !isMissingTargetMembershipError(rpcError.message)) {
            const errorMessage = rpcError.message || "Failed to remove member";
            if (
              errorMessage.includes("not authenticated") ||
              errorMessage.includes("Unauthorized")
            ) {
              return createErrorResponse(401, "Unauthorized", "AUTH_ERROR", undefined, req);
            }
            if (errorMessage.includes("active member of the group")) {
              return createErrorResponse(
                403,
                "You must be an active group member to remove people",
                "PERMISSION_DENIED",
                undefined,
                req,
              );
            }
            return handleError(rpcError, "removing member", req);
          }

          if (!rpcError) {
            return createSuccessResponse({ success: true, former: true }, 200, 0, req);
          }
        }

        if (plan.action === "hard_delete") {
          const { data: deleted, error: deleteError } = await supabase
            .from("participants")
            .delete()
            .eq("id", participant.id)
            .select("id");

          if (deleteError) {
            return handleError(deleteError, "removing person", req);
          }

          if (!deleted?.length) {
            return createErrorResponse(
              403,
              "You must be an active group member to remove people",
              "PERMISSION_DENIED",
              undefined,
              req,
            );
          }

          return createSuccessResponse({ success: true, deleted: true }, 200, 0, req);
        }

        const { data: updated, error: updateError } = await supabase
          .from("participants")
          .update({
            type: "former",
            left_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", participant.id)
          .eq("type", "member")
          .select("id");

        if (updateError) {
          return handleError(updateError, "removing person", req);
        }

        if (!updated?.length) {
          return createErrorResponse(
            409,
            "This person could not be removed from the group",
            "CONFLICT",
            undefined,
            req,
          );
        }

        return createSuccessResponse({ success: true, former: true }, 200, 0, req);
      }

      if (
        httpMethod === "PATCH" && participantId && isValidUUID(participantId)
      ) {
        const participant = await fetchParticipantById(supabase, participantId);
        if (!participant) {
          return createErrorResponse(
            404,
            "Person not found",
            "NOT_FOUND",
            undefined,
            req,
          );
        }

        const canManage = await requireCanManageParticipants(
          supabase,
          participant.group_id,
          user.id,
        );
        if (!canManage) {
          return createErrorResponse(
            403,
            "You must be an active group member to edit people",
            "PERMISSION_DENIED",
            undefined,
            req,
          );
        }

        const updateData = requestData as UpdateParticipantRequest;
        const fullName = updateData.full_name === undefined
          ? undefined
          : normalizeName(updateData.full_name);
        const email = updateData.email === undefined
          ? undefined
          : normalizeOptionalEmail(updateData.email);
        const phoneNormalized = normalizeOptionalPhoneInput(
          updateData.phone,
          updateData.country_code,
        );

        if (updateData.full_name !== undefined && !fullName) {
          return createErrorResponse(
            400,
            "Name must be 255 characters or fewer",
            "VALIDATION_ERROR",
            undefined,
            req,
          );
        }

        if (
          updateData.email !== undefined &&
          updateData.email !== null &&
          typeof updateData.email !== "string"
        ) {
          return createErrorResponse(
            400,
            EMAIL_FORMAT_ERROR,
            CONNECT_CODES.INVALID_EMAIL,
            undefined,
            req,
          );
        }

        if (email && !isValidEmail(email)) {
          return createErrorResponse(
            400,
            EMAIL_FORMAT_ERROR,
            CONNECT_CODES.INVALID_EMAIL,
            undefined,
            req,
          );
        }

        if (phoneNormalized.kind === "invalid") {
          return createErrorResponse(
            400,
            PHONE_FORMAT_ERROR,
            CONNECT_CODES.INVALID_PHONE,
            undefined,
            req,
          );
        }

        if (
          participant.user_id &&
          (updateData.email !== undefined || updateData.phone !== undefined)
        ) {
          return createErrorResponse(
            400,
            "Linked members manage their own contact details.",
            "VALIDATION_ERROR",
            undefined,
            req,
          );
        }

        const nextEmail = email !== undefined
          ? email
          : participant.email ?? null;
        const nextPhone = phoneNormalized.kind === "value"
          ? (phoneNormalized.value === "" ? null : phoneNormalized.value)
          : participant.phone ?? null;

        if (participant.type === "invited" && !nextEmail && !nextPhone) {
          return createErrorResponse(
            400,
            "An invited person needs an email or phone number.",
            CONNECT_CODES.MEMBER_MISSING_CONTACT,
            undefined,
            req,
          );
        }

        const patch: Record<string, string | null> = {
          updated_at: new Date().toISOString(),
        };

        if (fullName !== undefined) patch.full_name = fullName;
        if (email !== undefined && !participant.user_id) patch.email = email;
        if (phoneNormalized.kind === "value" && !participant.user_id) {
          patch.phone = phoneNormalized.value === "" ? null : phoneNormalized.value;
        }

        const { data: updatedParticipant, error: updateError } = await supabase
          .from("participants")
          .update(patch)
          .eq("id", participant.id)
          .select()
          .single();

        if (updateError) {
          if (isUniqueViolation(updateError)) {
            const field = uniqueViolationField(updateError);
            if (field === "phone") {
              return createErrorResponse(
                409,
                "Another person in this group already has that phone number.",
                CONNECT_CODES.PHONE_IN_USE,
                undefined,
                req,
              );
            }
            if (field === "email") {
              return createErrorResponse(
                409,
                "Another person in this group already has that email address.",
                CONNECT_CODES.EMAIL_IN_USE,
                undefined,
                req,
              );
            }
          }
          return handleError(updateError, "updating participant", req);
        }

        return createSuccessResponse(updatedParticipant, 200, 0, req);
      }

      if (
        httpMethod === "POST" && actionParticipantId &&
        isValidUUID(actionParticipantId)
      ) {
        const participant = await fetchParticipantById(
          supabase,
          actionParticipantId,
        );
        if (!participant) {
          return createErrorResponse(
            404,
            "Person not found",
            "NOT_FOUND",
            undefined,
            req,
          );
        }

        const canManage = await requireCanManageParticipants(
          supabase,
          participant.group_id,
          user.id,
        );
        if (!canManage) {
          return createErrorResponse(
            403,
            "You must be an active group member to manage people",
            "PERMISSION_DENIED",
            undefined,
            req,
          );
        }

        const connectBody = requestData as UpdateParticipantRequest;

        if (action === "invite") {
          const emailFromBody = normalizeOptionalEmail(connectBody.email);
          const email = emailFromBody || participant.email;

          if (!email) {
            return createErrorResponse(
              400,
              "Add an email address before inviting.",
              "VALIDATION_ERROR",
              undefined,
              req,
            );
          }

          if (!isValidEmail(email)) {
            return createErrorResponse(
              400,
              EMAIL_FORMAT_ERROR,
              "VALIDATION_ERROR",
              undefined,
              req,
            );
          }

          try {
            const invitation = await createInvitation(
              supabase,
              participant.group_id,
              email,
              user.id,
            );

            return createSuccessResponse(
              {
                invitation: true,
                email,
                invitation_id: invitation?.id ?? null,
                message: invitation
                  ? "Invitation sent successfully."
                  : "An invitation has already been sent to this email address.",
              },
              invitation ? 201 : 200,
              0,
              req,
            );
          } catch (error: unknown) {
            return handleError(error, "creating participant invitation", req);
          }
        }

        if (action === "connect") {
          if (!SUPABASE_SERVICE_ROLE_KEY) {
            return createErrorResponse(
              500,
              "Server configuration error: Service role key not configured.",
              "CONFIGURATION_ERROR",
              undefined,
              req,
            );
          }

          const hasBodyEmail =
            typeof connectBody.email === "string" &&
            connectBody.email.trim().length > 0;
          const hasBodyPhone =
            typeof connectBody.phone === "string" &&
            connectBody.phone.trim().length > 0;
          if (participant.user_id && !hasBodyEmail && !hasBodyPhone) {
            return createSuccessResponse(
              {
                participant,
                connected: true,
                already_connected: true,
                code: CONNECT_CODES.ALREADY_CONNECTED,
                message: "This person is already connected to that account.",
              },
              200,
              0,
              req,
            );
          }

          const candidatesResult = resolveConnectCandidates({
            bodyEmail: connectBody.email,
            bodyPhone: connectBody.phone,
            bodyCountryCode: connectBody.country_code,
            storedEmail: participant.email,
            storedPhone: participant.phone,
          });

          if (candidatesResult.error || candidatesResult.candidates.length === 0) {
            const err = candidatesResult.error!;
            return createErrorResponse(
              err.status,
              err.message,
              err.code,
              undefined,
              req,
            );
          }

          const candidates = candidatesResult.candidates;
          const primaryIdentity = candidates[0];

          let targetUserId: string | null = null;
          // The contact that found the account; sent to the RPC so it can
          // check the account against the same contact.
          let matchedIdentity: (typeof candidates)[number] | null = null;
          try {
            for (const candidate of candidates) {
              const foundUserId = candidate.kind === "email"
                ? await findUserIdByEmail(candidate.value)
                : await findUserIdByPhone(candidate.value);
              if (!foundUserId) continue;

              if (await isMutuallyBlocked(user.id, foundUserId)) {
                // Neutral: do not reveal the block to either side, and do not
                // fall through to a second contact identifier on a blocked match.
                targetUserId = null;
                break;
              }
              targetUserId = foundUserId;
              matchedIdentity = candidate;
              break;
            }
          } catch (error: unknown) {
            return handleError(error, "searching for user", req);
          }

          if (!targetUserId) {
            return createErrorResponse(
              404,
              primaryIdentity.kind === "email"
                ? "No SharedMoney account was found for this email yet."
                : "No SharedMoney account was found for this phone number yet.",
              noAccountCodeFor(primaryIdentity.kind),
              undefined,
              req,
            );
          }

          // Idempotent success when this participant is already the target.
          if (participant.user_id && participant.user_id === targetUserId) {
            return createSuccessResponse(
              {
                participant,
                connected: true,
                already_connected: true,
                code: CONNECT_CODES.ALREADY_CONNECTED,
                message: "This person is already connected to that account.",
              },
              200,
              0,
              req,
            );
          }

          if (participant.user_id && participant.user_id !== targetUserId) {
            return createErrorResponse(
              409,
              "This person is already connected to another account.",
              "CONFLICT",
              undefined,
              req,
            );
          }

          const { data: existingTargetParticipant, error: existingTargetError } =
            await supabase
              .from("participants")
              .select("id")
              .eq("group_id", participant.group_id)
              .eq("user_id", targetUserId)
              .maybeSingle();

          if (existingTargetError) {
            return handleError(
              existingTargetError,
              "checking existing group member",
              req,
            );
          }

          const { data: canonicalParticipantId, error: connectError } =
            await supabase.rpc("connect_group_participant", {
              p_participant_id: participant.id,
              p_user_id: targetUserId,
              p_role: "member",
              p_contact_email: matchedIdentity?.kind === "email"
                ? matchedIdentity.value
                : null,
              p_contact_phone: matchedIdentity?.kind === "phone"
                ? matchedIdentity.value
                : null,
            });

          if (connectError) {
            return handleError(connectError, "connecting participant", req);
          }

          const connectedParticipant = await fetchParticipantById(
            supabase,
            canonicalParticipantId as string,
          );
          const merged = Boolean(
            existingTargetParticipant &&
              existingTargetParticipant.id !== participant.id,
          );
          return createSuccessResponse(
            {
              participant: connectedParticipant,
              connected: true,
              merged,
              message: merged
                ? "Their history was merged into their existing account in this group."
                : "Their history is now connected to their account.",
            },
            200,
            0,
            req,
          );
        }
      }

      return createErrorResponse(
        405,
        "Method not allowed",
        "METHOD_NOT_ALLOWED",
        undefined,
        req,
      );
    }

    // One-time bill creation reuses the same known-people directory without a
    // target group. The source groups remain scoped to the authenticated user.
    // `with_accounts=1` (sent only by the Split fast path) adds each person's
    // account id so a known person is added as themselves, not as a new name.
    // Without it the response is unchanged for existing clients.
    if (url.searchParams.get("directory") === "true") {
      const people = await fetchReusablePeople(
        supabase,
        null,
        user.id,
        user.email,
        directoryWantsAccounts(url.searchParams),
      );
      return createSuccessResponse(people, 200, 0, req);
    }

    const reusableForGroupId = url.searchParams.get("available_for_group_id");
    if (reusableForGroupId) {
      if (!isValidUUID(reusableForGroupId)) {
        return createErrorResponse(
          400,
          "Invalid available_for_group_id format. Expected UUID.",
          "VALIDATION_ERROR",
          undefined,
          req,
        );
      }

      const canManage = await requireCanManageParticipants(
        supabase,
        reusableForGroupId,
        user.id,
      );
      if (!canManage) {
        return createErrorResponse(
          403,
          "You must be an active group member to view reusable people",
          "PERMISSION_DENIED",
          undefined,
          req,
        );
      }

      const people = await fetchReusablePeople(
        supabase,
        reusableForGroupId,
        user.id,
        user.email,
      );
      return createSuccessResponse(people, 200, 0, req);
    }

    const groupId = url.searchParams.get("group_id");

    if (!groupId) {
      return createErrorResponse(
        400,
        "group_id query parameter is required",
        "VALIDATION_ERROR",
        undefined,
        req,
      );
    }

    if (!isValidUUID(groupId)) {
      return createErrorResponse(
        400,
        "Invalid group_id format. Expected UUID.",
        "VALIDATION_ERROR",
        undefined,
        req,
      );
    }

    // Verify user is a member of the group or is the group owner
    const { data: membership, error: membershipError } = await supabase
      .from("group_members")
      .select("id")
      .eq("group_id", groupId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (membershipError || !membership) {
      // Also check if user is the group owner
      const { data: group, error: groupError } = await supabase
        .from("groups")
        .select("created_by")
        .eq("id", groupId)
        .single();

      const owner = group as { created_by: string } | null;
      if (groupError || !owner || owner.created_by !== user.id) {
        return createErrorResponse(
          403,
          "You must be a member of the group to view participants",
          "PERMISSION_DENIED",
          undefined,
          req,
        );
      }
    }

    // Fetch all participants for the group
    const { data: participantsRaw, error: participantsError } = await supabase
      .from("participants")
      .select("*")
      .eq("group_id", groupId)
      .order("created_at", { ascending: true });

    if (participantsError) {
      return handleError(participantsError, "fetching participants", req);
    }

    let participants: Participant[] =
      (participantsRaw as Participant[] | null) ?? [];

    // Enrich participants with profile data and emails
    if (participants.length > 0) {
      // Collect all user_ids from participants (members and former members)
      const userIds: string[] = [];
      participants.forEach((p: Participant) => {
        if (p.user_id) {
          userIds.push(p.user_id);
        }
      });

      // Fetch profile data and emails for members
      const currentUserEmail = user.email || null;
      const [emailMap, profileMap] = await Promise.all([
        fetchUserEmails(userIds, user.id, currentUserEmail),
        fetchUserProfiles(supabase, userIds),
      ]);

      // Enrich participants with profile data
      participants = participants.map((p: Participant) => {
        if (p.user_id) {
          const profile = profileMap.get(p.user_id);
          const email = emailMap.get(p.user_id);

          return {
            ...p,
            full_name: p.full_name || profile?.full_name || null,
            avatar_url: p.avatar_url || profile?.avatar_url || null,
            email: p.email || email || null,
          };
        }
        return p;
      });
    }

    return createSuccessResponse(participants || [], 200, 0, req);
  } catch (error: unknown) {
    return handleError(error, "participants handler", req);
  }
});
