import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  emailLocalPart,
  INVITED_MEMBER_FALLBACK,
  personDisplayName,
  resolveParticipantDisplayName,
  resolveParticipantNameString,
} from "./memberDisplayName.ts";

Deno.test("member display name keeps the member's own name", () => {
  assertEquals(
    personDisplayName({ full_name: "  Asha Rao ", email: "a@example.com" }),
    "Asha Rao",
  );
});

Deno.test("member without a name shows the part before the @", () => {
  for (const full_name of [undefined, null, "", "   "]) {
    assertEquals(
      personDisplayName({ full_name, email: "paisewisetest@gmail.com" }),
      "paisewisetest",
    );
  }
});

Deno.test("an email stored as the name is shortened too", () => {
  assertEquals(
    personDisplayName({ full_name: "paisewisetest@gmail.com" }),
    "paisewisetest",
  );
  assertEquals(
    personDisplayName({
      full_name: "paisewisetest@gmail.com",
      email: "paisewisetest@gmail.com",
    }),
    "paisewisetest",
  );
});

Deno.test("a name that only contains an @ is left alone", () => {
  assertEquals(personDisplayName({ full_name: "Sam @ Work" }), "Sam @ Work");
});

Deno.test("member display name falls back when there is nothing to show", () => {
  assertEquals(personDisplayName({}), "Someone");
  assertEquals(personDisplayName({ email: "@example.com" }), "Someone");
  assertEquals(personDisplayName({ full_name: " " }, "Person 1234"), "Person 1234");
});

Deno.test("email fallback drops the +tag in the local part (#589)", () => {
  assertEquals(emailLocalPart("rentalscout+tag@example.com"), "rentalscout");
  assertEquals(emailLocalPart("plain@example.com"), "plain");
  assertEquals(emailLocalPart(null), "");
  assertEquals(emailLocalPart("+tag@example.com"), "");
  assertEquals(
    personDisplayName({ full_name: "", email: "rentalscout+tag@example.com" }),
    "rentalscout",
  );
  assertEquals(
    personDisplayName({ full_name: "rentalscout+tag@example.com" }),
    "rentalscout",
  );
});

const viewer = "user-me";

Deno.test("resolver labels a joined member by profile name", () => {
  const resolved = resolveParticipantDisplayName({
    currentUserId: viewer,
    participantId: "p-maya",
    participants: [{
      id: "p-maya",
      user_id: "user-maya",
      type: "member",
      full_name: "Maya Patel",
      email: "maya@example.com",
    }],
  });
  assertEquals(resolved.name, "Maya Patel");
  assertEquals(resolved.hint, null);
  assertEquals(resolved.isViewer, false);
});

Deno.test("resolver uses a pending invitee's invited name and Invited hint", () => {
  const resolved = resolveParticipantDisplayName({
    currentUserId: viewer,
    currentParticipantId: "p-me",
    participantId: "p-amit",
    participants: [{
      id: "p-amit",
      user_id: null,
      type: "invited",
      full_name: "Amit",
      email: "amit@example.com",
    }],
  });
  assertEquals(resolved.name, "Amit");
  assertEquals(resolved.hint, "Invited");
  assertEquals(resolved.isViewer, false);
});

Deno.test("resolver falls back to the email local part and drops a +tag", () => {
  const resolved = resolveParticipantDisplayName({
    currentUserId: viewer,
    participantId: "p-invite",
    participants: [{
      id: "p-invite",
      user_id: null,
      type: "invited",
      full_name: "",
      email: "rentalscout+tag@example.com",
    }],
  });
  assertEquals(resolved.name, "rentalscout");
  assertEquals(resolved.hint, "Invited");
});

Deno.test("resolver appends (Former) for a former member", () => {
  assertEquals(
    resolveParticipantNameString({
      currentUserId: viewer,
      participantId: "p-dev",
      participants: [{
        id: "p-dev",
        user_id: "user-dev",
        type: "former",
        full_name: "Dev Sharma",
      }],
    }),
    "Dev Sharma (Former)",
  );
  assertEquals(
    resolveParticipantNameString({
      currentUserId: viewer,
      participantId: "p-left",
      members: [{
        id: "p-left",
        user_id: "user-left",
        status: "left",
        full_name: "Priya Nair",
      }],
    }),
    "Priya Nair (Former)",
  );
});

Deno.test("resolver uses split/row name when the roster lookup misses", () => {
  const resolved = resolveParticipantDisplayName({
    currentUserId: viewer,
    participantId: "p-amit",
    participants: [],
    members: [],
    row: {
      participant_id: "p-amit",
      full_name: "Amit",
      email: "amit@example.com",
      type: "invited",
    },
  });
  assertEquals(resolved.name, "Amit");
  assertEquals(resolved.hint, "Invited");
});

Deno.test("resolver uses row email when the person is missing from lists", () => {
  assertEquals(
    resolveParticipantNameString({
      currentUserId: viewer,
      participantId: "p-missing",
      userId: null,
      row: { email: "amit+home@example.com" },
    }),
    "amit",
  );
});

Deno.test("resolver never returns Unknown for an empty or phone-only invitee", () => {
  const resolved = resolveParticipantDisplayName({
    currentUserId: viewer,
    participantId: "p-phone",
    participants: [{
      id: "p-phone",
      user_id: null,
      type: "invited",
      phone: "+15555550100",
    }],
  });
  assertEquals(resolved.name, INVITED_MEMBER_FALLBACK);
  assertEquals(resolved.hint, "Invited");
  assertEquals(
    resolveParticipantNameString({
      participantId: "p-gone",
      participants: [],
      members: [],
    }),
    INVITED_MEMBER_FALLBACK,
  );
});

Deno.test("resolver labels the viewer You, including former", () => {
  assertEquals(
    resolveParticipantNameString({
      currentUserId: viewer,
      currentParticipantId: "p-me",
      participantId: "p-me",
      participants: [{
        id: "p-me",
        user_id: viewer,
        type: "member",
        full_name: "Vaibhav",
      }],
    }),
    "You",
  );
  assertEquals(
    resolveParticipantNameString({
      currentUserId: viewer,
      participantId: "p-me",
      userId: viewer,
      participants: [{
        id: "p-me",
        user_id: viewer,
        type: "former",
        full_name: "Vaibhav",
      }],
    }),
    "You (Former)",
  );
});
