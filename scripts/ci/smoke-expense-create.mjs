#!/usr/bin/env node
/**
 * Post-deploy API smoke test for expense create, edit, and delete (#614).
 *
 * Signs in as the marked CI test account, creates a tiny expense (amount=1) in
 * a dedicated solo smoke group (reusing an existing one or creating + archiving
 * a throwaway group), edits the expense amount (1 -> 2, exercising payer
 * rescaling), and always deletes the created expense in a `finally` block.
 *
 * Skips cleanly (exit 0) when credentials or API configuration are absent.
 * Never logs emails, passwords, tokens, keys, or raw auth payloads.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SMOKE_GROUP_NAME = "CI Smoke Expense Group";
const DEFAULT_TIMEOUT_MS = 20_000;
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

function trimEnv(value) {
  return typeof value === "string" ? value.trim() : "";
}

function stripTrailingSlash(url) {
  return url.replace(/\/+$/, "");
}

function defaultAppVersion() {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const versionFile = path.resolve(here, "../../mobile/version.json");
    if (existsSync(versionFile)) {
      const parsed = JSON.parse(readFileSync(versionFile, "utf8"));
      if (typeof parsed?.version === "string" && parsed.version.trim()) {
        return parsed.version.trim();
      }
    }
  } catch {
    // Optional metadata header only.
  }
  return undefined;
}

export function resolveSmokeConfig(env = process.env) {
  const email = trimEnv(env.SM_TEST_EMAIL);
  const password = trimEnv(env.SM_TEST_PASSWORD);
  const supabaseUrl = stripTrailingSlash(
    trimEnv(env.SM_SUPABASE_URL) || trimEnv(env.EXPO_PUBLIC_SUPABASE_URL),
  );
  const anonKey =
    trimEnv(env.SM_SUPABASE_ANON_KEY) ||
    trimEnv(env.EXPO_PUBLIC_SUPABASE_ANON_KEY);
  const explicitApiUrl = stripTrailingSlash(
    trimEnv(env.SM_API_URL) || trimEnv(env.EXPO_PUBLIC_API_URL),
  );
  const apiUrl =
    explicitApiUrl || (supabaseUrl ? `${supabaseUrl}/functions/v1` : "");
  const smokeGroupId = trimEnv(env.SM_SMOKE_GROUP_ID) || undefined;
  const appVersion = trimEnv(env.SM_APP_VERSION) || defaultAppVersion();

  const missing = [];
  if (!email) missing.push("SM_TEST_EMAIL");
  if (!password) missing.push("SM_TEST_PASSWORD");
  if (!supabaseUrl) missing.push("SM_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_URL");
  if (!anonKey) {
    missing.push("SM_SUPABASE_ANON_KEY / EXPO_PUBLIC_SUPABASE_ANON_KEY");
  }

  return {
    ready: missing.length === 0,
    missing,
    email,
    password,
    supabaseUrl,
    anonKey,
    apiUrl,
    smokeGroupId,
    appVersion,
  };
}

export function redactSecrets(text, secrets) {
  let output = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length > 0) {
      output = output.split(secret).join("[REDACTED]");
    }
  }
  return output;
}

async function readResponseJson(response) {
  const raw = await response.text().catch(() => "");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function extractSafeErrorLabel(status, body) {
  const rawCode =
    body && typeof body === "object" && typeof body.code === "string"
      ? body.code.trim()
      : "";
  const code = SAFE_CODE_RE.test(rawCode) ? rawCode : undefined;
  return code ? `HTTP ${status} (${code})` : `HTTP ${status}`;
}

function appendStepSummary(env, lines) {
  const summaryPath = trimEnv(env.GITHUB_STEP_SUMMARY);
  if (!summaryPath) return;
  try {
    appendFileSync(summaryPath, `${lines.join("\n")}\n`);
  } catch {
    // Summary output is best-effort.
  }
}

function todayUtcDate() {
  return new Date().toISOString().slice(0, 10);
}

function unwrapData(payload) {
  if (
    payload &&
    typeof payload === "object" &&
    !Array.isArray(payload) &&
    "data" in payload &&
    Object.keys(payload).length <= 3
  ) {
    return payload.data;
  }
  return payload;
}

function isSoloOwnedSmokeGroup(groupDetail, userId) {
  if (!groupDetail || typeof groupDetail !== "object") return false;
  const members = Array.isArray(groupDetail.members) ? groupDetail.members : [];
  if (members.length === 0) return groupDetail.created_by === userId;
  return members.every(
    (member) =>
      member &&
      member.user_id === userId &&
      (member.status === undefined || member.status === "active"),
  );
}

export async function runSmokeExpenseCheck({
  env = process.env,
  fetchImpl = fetch,
  log = console.log,
  warn = console.warn,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  uuid = randomUUID,
} = {}) {
  const config = resolveSmokeConfig(env);
  if (!config.ready) {
    const reason = `Skipping post-deploy expense smoke: missing ${config.missing.join(", ")}`;
    log(`::notice::${reason}`);
    appendStepSummary(env, [
      "### Post-deploy expense smoke",
      "",
      `- Status: **skipped** (missing: \`${config.missing.join("`, `")}\`)`,
      "",
    ]);
    return { status: "skipped", missing: config.missing };
  }

  const secretValues = [
    config.email,
    config.password,
    config.anonKey,
  ];

  const requestWithTimeout = async (url, init = {}) => {
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    return await fetchImpl(url, {
      ...init,
      ...(signal ? { signal } : {}),
    });
  };

  let accessToken = "";
  let userId = "";

  const authResponse = await requestWithTimeout(
    `${config.supabaseUrl}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: {
        apikey: config.anonKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: config.email,
        password: config.password,
      }),
    },
  );

  const authBody = await readResponseJson(authResponse);
  if (!authResponse.ok) {
    throw new Error(
      `Sign-in failed: ${extractSafeErrorLabel(authResponse.status, authBody)}`,
    );
  }

  accessToken =
    authBody && typeof authBody.access_token === "string"
      ? authBody.access_token
      : "";
  userId =
    authBody &&
    authBody.user &&
    typeof authBody.user.id === "string"
      ? authBody.user.id
      : "";

  if (!accessToken || !userId) {
    throw new Error("Sign-in succeeded without access_token or user.id");
  }

  secretValues.push(accessToken);
  log("signed in");

  const apiCall = async (endpoint, init = {}) => {
    const headers = {
      apikey: config.anonKey,
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(config.appVersion ? { "X-App-Version": config.appVersion } : {}),
      ...(init.headers ?? {}),
    };
    const response = await requestWithTimeout(`${config.apiUrl}${endpoint}`, {
      ...init,
      headers,
    });
    const body = await readResponseJson(response);
    return { ok: response.ok, status: response.status, body };
  };

  let groupId = config.smokeGroupId;
  let createdSmokeGroup = false;
  let createdTransactionId = null;
  let mainError = null;
  const cleanupErrors = [];

  try {
    if (groupId) {
      const detail = await apiCall(`/groups/${groupId}`);
      if (!detail.ok) {
        throw new Error(
          `Fetch configured smoke group failed: ${extractSafeErrorLabel(detail.status, detail.body)}`,
        );
      }
      log("using configured smoke group");
    } else {
      const groupsRes = await apiCall("/groups");
      if (!groupsRes.ok) {
        throw new Error(
          `List groups failed: ${extractSafeErrorLabel(groupsRes.status, groupsRes.body)}`,
        );
      }
      const listed = unwrapData(groupsRes.body);
      const candidates = Array.isArray(listed)
        ? listed.filter(
            (g) =>
              g &&
              g.name === SMOKE_GROUP_NAME &&
              g.created_by === userId &&
              g.user_status === "active",
          )
        : [];

      for (const candidate of candidates) {
        const detail = await apiCall(`/groups/${candidate.id}`);
        if (!detail.ok) continue;
        const groupDetail = unwrapData(detail.body);
        if (isSoloOwnedSmokeGroup(groupDetail, userId)) {
          groupId = candidate.id;
          break;
        }
      }

      if (groupId) {
        log("using smoke group");
      } else {
        const createdGroupRes = await apiCall("/groups", {
          method: "POST",
          body: JSON.stringify({
            name: SMOKE_GROUP_NAME,
            description: "Automated post-deploy expense smoke group",
          }),
        });
        if (!createdGroupRes.ok) {
          throw new Error(
            `Create smoke group failed: ${extractSafeErrorLabel(createdGroupRes.status, createdGroupRes.body)}`,
          );
        }
        const createdGroup = unwrapData(createdGroupRes.body);
        if (!createdGroup?.id) {
          throw new Error("Create smoke group succeeded without group id");
        }
        groupId = createdGroup.id;
        createdSmokeGroup = true;
        log("created smoke group");
      }
    }

    const participantsRes = await apiCall(`/participants?group_id=${groupId}`);
    if (!participantsRes.ok) {
      throw new Error(
        `Fetch participants failed: ${extractSafeErrorLabel(participantsRes.status, participantsRes.body)}`,
      );
    }
    const participantsRaw = unwrapData(participantsRes.body);
    const participantsList = Array.isArray(participantsRaw)
      ? participantsRaw
      : Array.isArray(participantsRaw?.participants)
        ? participantsRaw.participants
        : [];
    const selfParticipant =
      participantsList.find((p) => p?.user_id === userId && p?.type === "member") ??
      participantsList.find((p) => p?.user_id === userId);

    if (!selfParticipant?.id) {
      throw new Error("Could not find active self participant in smoke group");
    }

    const runTag = uuid().slice(0, 8);
    const createRes = await apiCall("/transactions", {
      method: "POST",
      body: JSON.stringify({
        group_id: groupId,
        amount: 1,
        description: `[CI Smoke] ${runTag}`,
        date: todayUtcDate(),
        type: "expense",
        currency: "USD",
        paid_by_participant_id: selfParticipant.id,
        payers: [{ participant_id: selfParticipant.id, amount: 1 }],
        split_among_participant_ids: [selfParticipant.id],
        client_request_id: uuid(),
      }),
    });
    if (!createRes.ok) {
      throw new Error(
        `Create expense failed: ${extractSafeErrorLabel(createRes.status, createRes.body)}`,
      );
    }
    const createdTx = unwrapData(createRes.body);
    if (createdTx?.id == null) {
      throw new Error("Create expense succeeded without transaction id");
    }
    createdTransactionId = createdTx.id;
    if (Number(createdTx.amount) !== 1) {
      throw new Error(
        `Created expense amount mismatch: expected 1, got ${createdTx.amount}`,
      );
    }
    log(`created expense id=${createdTransactionId}`);

    const editRes = await apiCall("/transactions", {
      method: "PUT",
      body: JSON.stringify({
        id: createdTransactionId,
        group_id: groupId,
        amount: 2,
        description: `[CI Smoke] ${runTag} (edited)`,
      }),
    });
    if (!editRes.ok) {
      throw new Error(
        `Edit expense failed: ${extractSafeErrorLabel(editRes.status, editRes.body)}`,
      );
    }
    const updatedTx = unwrapData(editRes.body);
    if (Number(updatedTx?.amount) !== 2) {
      throw new Error(
        `Edited expense amount mismatch: expected 2, got ${updatedTx?.amount}`,
      );
    }
    if (Array.isArray(updatedTx?.payers) && updatedTx.payers.length > 0) {
      const payerTotal = updatedTx.payers.reduce(
        (sum, row) => sum + Number(row?.amount ?? 0),
        0,
      );
      if (Math.abs(payerTotal - 2) > 0.01) {
        throw new Error(
          `Edited expense payer total mismatch: expected 2, got ${payerTotal}`,
        );
      }
    }
    log(`edited expense id=${createdTransactionId}`);
  } catch (error) {
    mainError = error instanceof Error ? error : new Error(String(error));
  } finally {
    if (createdTransactionId !== null) {
      try {
        const delRes = await apiCall(
          `/transactions?id=${encodeURIComponent(String(createdTransactionId))}`,
          { method: "DELETE" },
        );
        if (!delRes.ok) {
          cleanupErrors.push(
            `Delete expense id=${createdTransactionId} failed: ${extractSafeErrorLabel(delRes.status, delRes.body)}`,
          );
        } else {
          log(`deleted expense id=${createdTransactionId}`);
        }
      } catch (err) {
        cleanupErrors.push(
          `Delete expense id=${createdTransactionId} failed: ${redactSecrets(err instanceof Error ? err.message : String(err), secretValues)}`,
        );
      }
    }

    if (createdSmokeGroup && groupId) {
      try {
        const archiveRes = await apiCall(`/groups/${groupId}/archive`, {
          method: "POST",
        });
        if (!archiveRes.ok) {
          cleanupErrors.push(
            `Archive smoke group failed: ${extractSafeErrorLabel(archiveRes.status, archiveRes.body)}`,
          );
        } else {
          log("archived smoke group");
        }
      } catch (err) {
        cleanupErrors.push(
          `Archive smoke group failed: ${redactSecrets(err instanceof Error ? err.message : String(err), secretValues)}`,
        );
      }
    }

    if (cleanupErrors.length === 0) {
      log("cleaned up");
    } else {
      for (const message of cleanupErrors) {
        warn(redactSecrets(message, secretValues));
      }
    }
  }

  if (mainError) {
    const safeMsg = redactSecrets(mainError.message, secretValues);
    appendStepSummary(env, [
      "### Post-deploy expense smoke",
      "",
      `- Status: **failed** (\`${safeMsg}\`)`,
      "",
    ]);
    throw new Error(safeMsg);
  }

  if (cleanupErrors.length > 0) {
    const safeMsg = redactSecrets(cleanupErrors.join("; "), secretValues);
    appendStepSummary(env, [
      "### Post-deploy expense smoke",
      "",
      `- Status: **cleanup failed** (\`${safeMsg}\`)`,
      "",
    ]);
    throw new Error(safeMsg);
  }

  appendStepSummary(env, [
    "### Post-deploy expense smoke",
    "",
    `- Status: **passed** (created, edited, and deleted expense id=\`${createdTransactionId}\`)`,
    "",
  ]);

  return {
    status: "passed",
    transactionId: createdTransactionId,
    groupId,
    createdSmokeGroup,
  };
}

const isDirectRun =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  runSmokeExpenseCheck().catch((error) => {
    console.error(
      `::error::Post-deploy expense smoke failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
