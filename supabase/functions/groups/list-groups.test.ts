import { assertEquals } from "jsr:@std/assert@1";
import {
  lastActivityByGroup,
  type HistoryActivityRow,
} from "../_shared/groupLastActivity.ts";
import { isHiddenLedger } from "../_shared/groupKind.ts";
import {
  applyBalanceNudgeMutes,
  flattenListedGroups,
  listedGroupKinds,
  loadGroupsListFromTables,
  visibleMemberships,
  type GroupMembershipRow,
} from "./list-groups.ts";

const AISHA = "22222222-2222-2222-2222-222222222222";
const VIEWER = "11111111-1111-1111-1111-111111111111";

Deno.test("hidden memberships are omitted and left groups sort last", () => {
  const memberships: GroupMembershipRow[] = [
    { group_id: "left", status: "left", archived_at: null, hidden_at: null },
    { group_id: "hidden", status: "active", archived_at: null, hidden_at: "2026-11-01T00:00:00Z" },
    { group_id: "live", status: "active", archived_at: null, hidden_at: null },
    { group_id: "archived", status: "active", archived_at: "2026-10-01T00:00:00Z", hidden_at: null },
  ];
  const visible = visibleMemberships(memberships);
  assertEquals(visible.map((row) => row.group_id).sort(), ["archived", "left", "live"]);

  const flattened = flattenListedGroups(
    [
      { id: "left", name: "Old", people: [{ count: 5 }] },
      { id: "live", name: "Trip" },
      { id: "archived", name: "Archive" },
    ],
    new Map(visible.map((row) => [row.group_id, row])),
  );
  assertEquals(flattened.map((group) => group.id), ["live", "archived", "left"]);
  assertEquals(flattened.map((group) => group.hidden_at), [null, null, null]);
  assertEquals("people_count" in flattened[2], false);
  assertEquals("people" in flattened[2], false);
});

Deno.test("groups list recency and mute flags stay backward compatible", () => {
  const groups = applyBalanceNudgeMutes(
    [{ id: "g1", name: "Trip" }, { id: "g2", name: "Home" }],
    ["g2"],
  );
  assertEquals(groups[0].balance_nudge_muted, false);
  assertEquals(groups[1].balance_nudge_muted, true);

  const rows: HistoryActivityRow[] = [
    {
      group_id: "g1",
      action: "created",
      activity_type: "transaction",
      changed_by: AISHA,
      changed_at: "2026-11-13 02:00:00",
      changes: { action: "created", transaction: { description: "Dinner" } },
      snapshot: { description: "Dinner" },
    },
  ];
  const mapped = lastActivityByGroup(
    rows,
    new Map([[AISHA, "Aisha Kapoor"]]),
    VIEWER,
  );
  assertEquals(mapped.get("g1"), {
    actor: "Aisha",
    action: "added",
    subject: "Dinner",
    at: "2026-11-13T02:00:00.000Z",
  });
});

Deno.test("loadGroupsListFromTables loads memberships then groups, mutes, and activity", async () => {
  const groupId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const started: string[] = [];
  const chain = (data: unknown) => {
    const builder: Record<string, unknown> = {};
    const self = () => builder;
    const result = Promise.resolve({ data, error: null });
    builder.select = () => self();
    builder.is = () => builder;
    builder.eq = () => self();
    builder.in = () => self();
    builder.neq = () => self();
    builder.order = () => self();
    builder.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => result.then(onFulfilled, onRejected);
    return builder;
  };

  const tableClient = {
    from(table: string) {
      started.push(table);
      if (table === "group_members") {
        return chain([
          { group_id: groupId, status: "active", archived_at: null, hidden_at: null },
        ]);
      }
      if (table === "groups") return chain([{ id: groupId, name: "Trip", people: [{count: 4}] }]);
      if (table === "group_balance_nudge_mutes") return chain([]);
      if (table === "profiles") return chain([]);
      if (table === "participants") return chain([]);
      throw new Error(`unexpected table ${table}`);
    },
    rpc(fn: string) {
      if (fn !== "latest_group_activity") throw new Error(fn);
      started.push("activity");
      return Promise.resolve({ data: [], error: null });
    },
  };

  const listed = await loadGroupsListFromTables(tableClient, VIEWER, true);
  assertEquals(listed[0].id, groupId);
  assertEquals(listed[0].people_count, 4);
  assertEquals("people" in listed[0], false);
  assertEquals(listed[0].balance_nudge_muted, false);
  assertEquals(listed[0].last_activity, null);
  assertEquals(started[0], "group_members");
  const parallel = started.slice(1, 4).sort();
  assertEquals(parallel, ["activity", "group_balance_nudge_mutes", "groups"]);
});

Deno.test("listedGroupKinds leaves one-off ledgers out unless asked", () => {
  // Old requests are unchanged.
  assertEquals(listedGroupKinds(false), ["standard"]);
  assertEquals(listedGroupKinds(true), ["standard", "direct"]);
  assertEquals(listedGroupKinds(true, false), ["standard", "direct"]);
  // The opt-in adds one-off ledgers.
  assertEquals(listedGroupKinds(true, true), ["standard", "direct", "oneoff"]);
  assertEquals(listedGroupKinds(false, true), ["standard", "oneoff"]);
});

Deno.test("loadGroupsListFromTables hides one-off ledgers, and direct ones unless asked", async () => {
  const STANDARD = "aaaaaaaa-0000-4000-8000-000000000001";
  const DIRECT = "aaaaaaaa-0000-4000-8000-000000000002";
  const ONEOFF = "aaaaaaaa-0000-4000-8000-000000000003";
  const rows = [
    { id: STANDARD, name: "Trip", kind: "standard" },
    { id: DIRECT, name: "Asha", kind: "direct" },
    { id: ONEOFF, name: "Asha, Dev +1", kind: "oneoff" },
  ];
  const chain = (data: Record<string, unknown>[]) => {
    let filtered = data;
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.is = () => builder;
    builder.eq = () => builder;
    builder.order = () => builder;
    builder.in = (column: string, values: unknown[]) => {
      filtered = filtered.filter((row) => !(column in row) || values.includes(row[column]));
      return builder;
    };
    builder.neq = (column: string, value: unknown) => {
      filtered = filtered.filter((row) => row[column] !== value);
      return builder;
    };
    builder.then = (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve({ data: filtered, error: null }).then(onFulfilled, onRejected);
    return builder;
  };
  const client = {
    from(table: string) {
      if (table === "group_members") {
        return chain(rows.map((row) => ({
          group_id: row.id,
          status: "active",
          archived_at: null,
          hidden_at: null,
        })));
      }
      if (table === "groups") return chain(rows);
      if (table === "group_balance_nudge_mutes") return chain([]);
      if (table === "profiles") return chain([]);
      if (table === "participants") return chain([]);
      throw new Error(`unexpected table ${table}`);
    },
    rpc() {
      return Promise.resolve({ data: [], error: null });
    },
  };

  const listed = await loadGroupsListFromTables(client, VIEWER, false);
  assertEquals(listed.map((group) => group.id), [STANDARD]);

  const withDirect = await loadGroupsListFromTables(client, VIEWER, true);
  assertEquals(withDirect.map((group) => group.id).sort(), [STANDARD, DIRECT].sort());

  // include_oneoff (new apps only) adds one-off ledgers with their kind, so
  // the app can show their balances and still keep them out of Groups.
  const withOneoff = await loadGroupsListFromTables(client, VIEWER, true, true);
  assertEquals(withOneoff.map((group) => group.id).sort(), [STANDARD, DIRECT, ONEOFF].sort());
  assertEquals(withOneoff.find((group) => group.id === ONEOFF)?.kind, "oneoff");
  const groupsTab = withOneoff.filter((group) => !isHiddenLedger(group.kind as string));
  assertEquals(groupsTab.map((group) => group.id), [STANDARD]);
});

Deno.test("count query starts alongside membership and cannot widen the visible group list", async () => {
  const visible = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const hidden = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const extra = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  let membershipRead = false;
  let startedEarly = false;
  const filters: unknown[] = [];
  const client = {
    from(table: string) {
      const isGroups = table === "groups";
      const chain = {
        select(columns: string) {
          if (isGroups) {
            assertEquals(columns.endsWith("viewer:group_members!inner(),people:participants(count)"),true);
          }
          return chain;
        },
        eq(key: string, value: string) { if (isGroups) filters.push([key,value]); return chain; },
        is(key: string, value: null) { if (isGroups) filters.push([key,value]); return chain; },
        neq(key: string, value: string) { if (isGroups) filters.push([key,value]); return chain; },
        in() { return chain; }, order() { return chain; },
        then(resolve: (result: unknown) => void) {
          if (isGroups) startedEarly = !membershipRead;
          if (table === "group_members") {
            queueMicrotask(() => {
              membershipRead = true;
              resolve({data:[{group_id:visible,status:"active"},{group_id:hidden,status:"active",hidden_at:"2026-12-01"}]});
            });
          } else resolve({data:isGroups ? [visible,hidden,extra].map(id=>({id,people:[{count:4}]})) : []});
        },
      };
      return chain;
    },
    rpc() { return Promise.resolve({data:[],error:null}); },
  };
  const result = await loadGroupsListFromTables(client, VIEWER, false);
  assertEquals(startedEarly,true);
  assertEquals(filters,[["viewer.user_id",VIEWER],["viewer.hidden_at",null],["people.type","former"]]);
  assertEquals(result.map(r=>[r.id,r.people_count]),[[visible,4]]);
});
