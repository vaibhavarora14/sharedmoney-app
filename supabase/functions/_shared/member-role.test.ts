import { assertEquals } from "jsr:@std/assert@1";
import { isActiveOwner, resolveMemberRole } from "./member-role.ts";

const activeOwner = { role: "owner", status: "active" };
const activeMember = { role: "member", status: "active" };
const leftOwner = { role: "owner", status: "left" };

Deno.test("active owner can add someone as owner", () => {
  assertEquals(resolveMemberRole("owner", activeOwner), "owner");
});

Deno.test("active owner defaults to member", () => {
  assertEquals(resolveMemberRole(undefined, activeOwner), "member");
  assertEquals(resolveMemberRole("member", activeOwner), "member");
});

Deno.test("only owners change roles: member request for owner becomes member", () => {
  assertEquals(resolveMemberRole("owner", activeMember), "member");
});

Deno.test("owner who has left cannot choose owner", () => {
  assertEquals(resolveMemberRole("owner", leftOwner), "member");
});

Deno.test("missing membership or unknown role becomes member", () => {
  assertEquals(resolveMemberRole("owner", null), "member");
  assertEquals(resolveMemberRole("admin", activeOwner), "member");
  assertEquals(resolveMemberRole(42, activeOwner), "member");
});

Deno.test("isActiveOwner needs role owner and status active", () => {
  assertEquals(isActiveOwner(activeOwner), true);
  assertEquals(isActiveOwner(activeMember), false);
  assertEquals(isActiveOwner(leftOwner), false);
  assertEquals(isActiveOwner(undefined), false);
});
