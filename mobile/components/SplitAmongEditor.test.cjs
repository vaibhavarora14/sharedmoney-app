const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const React = require("react");

function loadUtility(name) {
  const filename = path.resolve(__dirname, "../utils", `${name}.ts`);
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function("require", "exports", code)((id) => {
    if (id.startsWith("./")) return loadUtility(id.slice(2));
    return require(id);
  }, module.exports);
  return module.exports;
}

// Shallow component harness: native/Paper views are opaque boundaries. Execute
// the real editor and split/currency helpers without requiring a native runtime.
function createEditor(overrides = {}) {
  const state = [];
  let cursor = 0;
  const calls = [];
  const props = {
    participants: [
      { id: "a", full_name: "Alice", email: "alice@example.com", type: "member" },
      { id: "b", full_name: "Bob", email: "bob@example.com", type: "member" },
    ],
    selectedIds: ["a", "b"], amounts: {}, shares: {}, mode: "equal",
    totalAmount: 100, currency: "USD", areAllSelected: true,
    onToggleMember: (id) => calls.push(["member", id]),
    onToggleAll: () => calls.push(["all"]),
    onModeChange: (mode) => { props.mode = mode; calls.push(["mode", mode]); },
    onAmountChange: (id, value) => calls.push(["amount", id, value]),
    onShareChange: (id, value) => calls.push(["share", id, value]),
    onSplitRemaining: () => calls.push(["remaining"]),
    ...overrides,
  };
  const paper = Object.fromEntries(
    ["Avatar", "Button", "Chip", "IconButton", "SegmentedButtons", "Text", "TextInput", "TouchableRipple"]
      .map((name) => [name, name]),
  );
  paper.Avatar = { Text: "Avatar.Text" };
  paper.Menu = Object.assign(() => {}, { Item: "Menu.Item" });
  paper.useTheme = () => ({ colors: {} });
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const code = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const localRequire = (id) => {
      if (id === "react") return {
        ...React,
        useMemo: (compute) => compute(),
        useState: (initial) => {
          const index = cursor++;
          if (!(index in state)) state[index] = initial;
          return [state[index], (value) => { state[index] = value; }];
        },
      };
      if (id === "react-native") return { View: "View", StyleSheet: { create: (styles) => styles } };
      if (id === "react-native-paper") return paper;
      if (id.startsWith(".")) {
        const resolved = path.resolve(path.dirname(filename), id);
        const hit = [resolved, `${resolved}.tsx`, `${resolved}.ts`].find((candidate) => existsSync(candidate));
        return load(hit || `${resolved}.ts`);
      }
      return require(id);
    };
    new Function("require", "module", "exports", code)(localRequire, module, module.exports);
    return module.exports;
  }
  const { SplitAmongEditor } = load(path.join(__dirname, "SplitAmongEditor.tsx"));
  return {
    props, calls,
    render() { cursor = 0; return SplitAmongEditor(props); },
  };
}

// Execute the form's real split handlers, validation, readiness and save payload
// with an in-memory onSave boundary (never a backend write).
const drafts = loadUtility("expenseDraft");
function createForm(overrides = {}) {
  const source = readFileSync(path.join(__dirname, "../screens/TransactionFormScreen.tsx"), "utf8");
  const block = source.slice(source.indexOf("  const parsedTotalAmount ="), source.indexOf("  const filteredCurrencies ="));
  const compile = (source) => ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
  }).outputText;
  const module = { exports: {} };
  new Function("exports", compile(readFileSync(path.join(__dirname, "../utils/splits.ts"), "utf8")))(module.exports);
  const saved = [];
  const scope = {
    ...drafts, ...module.exports, useMemo: (fn) => fn(), useCallback: (fn) => fn,
    ...loadUtility("groupSplit"), ...loadUtility("expenseSaveSummary"),
    useEffect: (fn) => fn(),
    groupDefaultQuery: { isFetched: true, data: { default_split_mode: "equal" } },
    lastExpenseSplitQuery: { isFetched: true, data: ["a"] },
    defaultSplitAmong: ["a"], effectiveGroupId: "group", savedSummary: null,
    Keyboard: { dismiss() {} },
    transaction: undefined, earlySelection:{current:false}, automaticChange:{current:null}, didDefaultSplitRef: {}, isPresetCategory: () => false,
    amount: "100", splitAmong: ["a"], allParticipantIds: ["a", "b"],
    splitMode: "equal", splitAmounts: {}, splitShares: {}, splitAmongError: "",
    description: "Dinner", date: "2026-09-16", type: "expense", category: "",
    currency: "USD", effectiveDefaultCurrency: "USD", paidBy: "a", loading: false,
    isGroupExpense: true, areAllParticipantsSelected: false,
    isGlobalAddExpense: false, pickedGroupId: undefined,
    setGroupPickError() {}, setShowGroupPicker() {},
    payerMode: "single", paidAmong: [], payerSplitMode: "unequal",
    payerAmounts: {}, payerShares: {}, areAllPayersSelected: false,
    availableParticipants: [], user: { id: "user-a" }, session: {},
    guideToError() {},
    reportExpenseSaveValidationFailure() {},
    Alert: { alert() {} }, onDismiss() {},
    getUserFriendlyErrorMessage: (error) => String(error),
    receiptDrafts: [], removedReceiptIds: [],
    setReceiptDrafts() {}, setRemovedReceiptIds() {},
    accountError:null,participantsError:null, fetchParticipants:async()=>scope.allParticipantIds.map(id=>({id,type:"member"})),
    queryKeys:{participants:id=>[id],transactionsFeed:id=>[id]},setExpanded(){},currentExpenseReceipts:async()=>[],queryClient: {}, commitExpenseReceiptsToCache:async()=>{},
    initialDraftRef: { current: undefined },
    restoring:{current:false}, attempted:{current:false}, confirmedBill:{current:undefined}, stillCurrent:{current:true},submitting:{current:false}, receiptRetry:null, others:[], needsGroup:false, solo:false,
    editorOwner:{current:"user-a"}, discarded:{current:false}, pendingCreation:{current:null}, participants:[], mapping:{current:null}, ledgerRef:{current:undefined}, baseline:{current:null}, fingerprint:"initial",
    setProblem:value=>{scope.problem=value;}, setKept:value=>{scope.kept=value;},
    setReceiptRetry:value=>{scope.receiptRetry=value;}, fastPathFailureKind:e=>e.message==="offline"?"offline":"failed",
    requestId:overrides.initialDraftRef?.current?.clientRequestId ?? "new-request",
    persistExpense: async d=>{scope.keptDraft=d;return d;}, forgetExpense:async()=>{}, AsyncStorage:{},
    onlineManager:{isOnline:()=>true}, releaseExpensePhotos:async()=>{}, isLoadingParticipants:false,
    normalizeTransactionReceipts: () => [],
    resolveExpensePayers: (tx) => {
      if (tx.payers?.length) return tx.payers;
      if (tx.transaction_payers?.length) return tx.transaction_payers;
      if (tx.paid_by_participant_id) {
        return [{ participant_id: tx.paid_by_participant_id, amount: tx.amount }];
      }
      return [];
    },
    storedExpenseSplitState: (tx) => {
      const splits = Array.isArray(tx.splits) ? tx.splits : [];
      if (splits.length > 0) {
        const selectedIds = splits.map((split) => split.participant_id).filter(Boolean);
        const amounts = {};
        for (const split of splits) {
          if (split.participant_id) amounts[split.participant_id] = module.exports.formatAmountInput(split.amount);
        }
        return {
          mode: "unequal",
          selectedIds,
          amounts,
          shares: module.exports.defaultShareMap(selectedIds),
        };
      }
      return {
        mode: "equal",
        selectedIds: tx.split_among_participant_ids || [],
        shares: {},
        amounts: {},
      };
    },
    onSaveConfirmed() {},
    onSave: async (payload) => saved.push(payload),
    ...overrides,
  };
  for (const key of ["description", "amount", "date", "selectedDate", "type", "category", "useCustomCategoryInput", "currency", "paidBy", "splitMode", "splitAmong", "splitAmounts", "splitShares", "splitAmongError", "descriptionError", "amountError", "dateError", "paidByError", "loading", "payerMode", "paidAmong", "payerSplitMode", "payerAmounts", "payerShares"]) {
    scope[`set${key[0].toUpperCase()}${key.slice(1)}`] = (value) => {
      scope[key] = typeof value === "function" ? value(scope[key]) : value;
    };
  }
  const render = new Function("scope", `with (scope) { ${compile(block)}; return { handleToggleSplitMember, handleToggleAllMembers, handleSplitModeChange, handleSplitAmountChange, handleShareChange, handleSplitRemaining, handlePayerRemaining, handlePayerAmountChange, handleSave, isSaveDisabled }; }`);
  const interruption = source.slice(source.indexOf("  const selectionRef ="), source.indexOf("  const expireSolo="));
  const interrupt = new Function("scope", `with (scope) { ${compile(block + interruption + source.slice(source.indexOf("  const cancelPicker ="),source.indexOf("  const handleBack = ()=>requestLeave")))}; return {selectionRef, discarded, cancelPicker}; }`);
  const loadBlock = source.slice(source.indexOf("  const loadTransactionData ="), source.indexOf("  // Handle loading transaction data for editing"));
  const load = new Function("scope", `with (scope) { ${compile(loadBlock)}; loadTransactionData(transaction); }`);
  if (scope.transaction) load(scope);
  const defaultBlock = source.slice(source.indexOf("  useEffect(() => {\n    if (transaction) return;"), source.indexOf("  const formatDateForInput ="));
  const initialize = new Function("scope", `with (scope) { ${compile(defaultBlock)} }`);
  const peopleBlock = source.slice(source.indexOf("  const activeParticipants ="), source.indexOf("  const areAllParticipantsSelected ="));
  const people = new Function("scope", `with (scope) { ${compile(peopleBlock)}; return { availableParticipants, allParticipantIds }; }`);
  scope.onExpenseSaved = overrides.onExpenseSaved ?? ((summary) => { scope.savedSummary = summary; });
  return {
    scope, saved, render: () => render({ ...scope }),
    mountForInterruption() {
      let unmount;
      const refs = interrupt({
        editorOwner: {current:scope.user.id}, showGroupPicker:false, earlyChanges:true,
        useRef: current => ({current}),
        React:{useLayoutEffect(fn) {unmount = fn();}},
        ...scope,
      });
      return {...refs, unmount};
    },
    initialize(participants) {
      if (participants) Object.assign(scope, {participants}, people({ ...scope, participants }));
      initialize({ ...scope });
    },
  };
}

const groupPeople = [
  { id: "a", user_id: "user-a", full_name: "Alice", type: "member" },
  { id: "b", full_name: "Asha", type: "member" },
  { id: "former", full_name: "Former", type: "former" },
];

test("new group expense defaults to all active people despite payer-only history", () => {
  const form = createForm({ splitAmong: [], paidBy: "" });
  form.initialize(groupPeople);
  assert.deepEqual(form.scope.splitAmong, ["a", "b"]);
  assert.equal(form.scope.paidBy, "a");
});

test("defaults wait for participants and group weights, then preserve deselections on refetch", () => {
  const form = createForm({ splitAmong: [], isGroupExpense: false, groupDefaultQuery: { isFetched: false } });
  form.initialize([]);
  assert.deepEqual(form.scope.splitAmong, []);
  form.scope.isGroupExpense = true;
  form.initialize(groupPeople);
  assert.deepEqual(form.scope.splitAmong, []);
  form.scope.groupDefaultQuery = { isFetched: true, data: {
    default_split_mode: "weights", default_split_weights: { a: 2, b: 1 },
  } };
  form.initialize(groupPeople);
  assert.deepEqual(form.scope.splitAmong, ["a", "b"]);
  assert.deepEqual(form.scope.splitShares, { a: 2, b: 1 });
  assert.equal(form.scope.splitMode, "shares");
  form.render().handleToggleSplitMember("b");
  form.initialize([...groupPeople]);
  assert.deepEqual(form.scope.splitAmong, ["a"]);
  form.render().handleToggleSplitMember("a");
  form.initialize([...groupPeople]);
  assert.deepEqual(form.scope.splitAmong, []);
});

test("an explicit selection made before group defaults load is retained", () => {
  const form = createForm({ splitAmong: [], groupDefaultQuery: { isFetched: false } });
  form.initialize(groupPeople);
  form.render().handleToggleSplitMember("b");
  form.render().handleToggleSplitMember("b");
  form.scope.groupDefaultQuery = { isFetched: true };
  form.initialize(groupPeople);
  assert.deepEqual(form.scope.splitAmong, []);
});

test("failed group-default query falls back to all people and solo default does not wait", () => {
  const form = createForm({ splitAmong: [], groupDefaultQuery: { error: new Error("offline") } });
  form.initialize(groupPeople);
  assert.deepEqual(form.scope.splitAmong, ["a", "b"]);
  const solo = createForm({ splitAmong: [], groupDefaultQuery: { isFetched: false } });
  solo.initialize([groupPeople[0]]);
  assert.deepEqual(solo.scope.splitAmong, ["a"]);
});

test("editing keeps saved subset, amounts and former participants", () => {
  const form = createForm({ transaction: {
    id: 10, amount: 100, date: "2026-12-01", description: "Old dinner",
    paid_by_participant_id: "a",
    splits: [{ participant_id: "a", amount: 40 }, { participant_id: "former", amount: 60 }],
  } });
  form.initialize(groupPeople);
  assert.deepEqual(form.scope.splitAmong, ["a", "former"]);
  assert.deepEqual(form.scope.splitAmounts, { a: "40.00", former: "60.00" });
  assert.equal(form.scope.splitMode, "unequal");
  assert.ok(form.scope.availableParticipants.some((person) => person.id === "former"));
});

test("People shell requires someone else or a group, then saves into the picked group", async () => {
  const events = [];
  const form = createForm({
    isGlobalAddExpense: true, effectiveGroupId:undefined, pickedGroupId: undefined,
    setGroupPickError: (message) => events.push(["error", message]),
    setShowGroupPicker: (open) => events.push(["picker", open]),
    onDismiss: () => events.push("dismiss"),
  });
  await form.render().handleSave();
  assert.deepEqual(events, [["error", "A split needs at least one more person. Add who shared it."]]);
  assert.equal(form.saved.length, 0, "nothing is saved without a group");

  form.scope.effectiveGroupId = form.scope.pickedGroupId = "goa";
  events.length = 0;
  await form.render().handleSave();
  assert.equal(form.saved.length, 1);
  assert.equal(form.saved[0].group_id, "goa");
  assert.deepEqual(events.at(-1), "dismiss");

  const inGroup = createForm({});
  await inGroup.render().handleSave();
  assert.equal("group_id" in inGroup.saved[0], false, "in-group saves keep today's payload");
});

test("All new bills send a stable request ID, including old Split drafts", async () => {
  const carried = createForm({
    isGlobalAddExpense: true, pickedGroupId: "goa",
    initialDraftRef: { current: { amount: "100", clientRequestId: "11111111-1111-4111-8111-111111111111" } },
  });
  await carried.render().handleSave();
  assert.equal(carried.saved[0].client_request_id, "11111111-1111-4111-8111-111111111111");
  assert.equal(carried.saved[0].group_id, "goa");

  const plain = createForm({ isGlobalAddExpense: true, pickedGroupId: "goa" });
  await plain.render().handleSave();
  assert.equal(plain.saved[0].client_request_id,"new-request");
});

test("successful save hands persisted debt feedback to group details and dismisses immediately", async () => {
  const events = [];
  const form = createForm({
    amount: "500", currency: "INR", splitAmong: ["a", "b"], availableParticipants: groupPeople,
    onExpenseSaved: (summary) => events.push(summary),
    onDismiss: () => events.push("dismiss"),
    onSave: async (payload) => {
      assert.equal(form.scope.savedSummary, null);
      return { ...payload, id: 12, splits: [{ participant_id: "a", amount: 200 }, { participant_id: "b", amount: 300 }] };
    },
  });
  await form.render().handleSave();
  assert.deepEqual(events, [{ named: "Saved · Asha owes you ₹300", aggregate: "Saved · you’re owed ₹300" }, "dismiss"]);
});

test("save confirmation stays hidden until the save finishes, including empty success responses", async () => {
  let resolveSave;
  const form = createForm({
    amount: "500", currency: "INR", splitAmong: ["a", "b"], availableParticipants: groupPeople,
    onSave: () => new Promise((resolve) => { resolveSave = resolve; }),
  });
  const saving = form.render().handleSave();
  assert.equal(form.scope.savedSummary, null);
  await form.render().handleSave(); // Loading prevents a duplicate save.
  assert.equal(form.render().isSaveDisabled, true);
  await new Promise(resolve=>setImmediate(resolve));
  resolveSave(null);
  await saving;
  assert.deepEqual(form.scope.savedSummary, { named: "Saved · Asha owes you ₹250", aggregate: "Saved · you’re owed ₹250" });
});

test("receipt upload and cache work complete before feedback and dismissal", async () => {
  const events = [];
  let resolveReceipts;
  let resolveCache;
  const form = createForm({
    splitAmong: ["a", "b"], availableParticipants: groupPeople, receiptDrafts: [{}],
    onSave: async (payload) => ({ ...payload, id: 12, group_id: "group" }),
    syncExpenseReceipts: () => new Promise((resolve) => { resolveReceipts = resolve; }),
    commitExpenseReceiptsToCache: () => new Promise((resolve) => { resolveCache = resolve; }),
    onExpenseSaved: () => events.push("feedback"), onDismiss: () => events.push("dismiss"),
  });
  const saving = form.render().handleSave();
  await Promise.resolve();
  assert.deepEqual(events, []);
  await new Promise(resolve=>setImmediate(resolve));
  resolveReceipts([]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events, []);
  assert.equal(form.scope.loading, true);
  resolveCache();
  await saving;
  assert.deepEqual(events, ["feedback", "dismiss"]);
});

test("a basic saved row without joined splits retains the submitted payer and split amounts", async () => {
  const form = createForm({
    amount: "500", currency: "INR", splitAmong: ["a", "b"], availableParticipants: groupPeople,
    splitMode: "unequal", splitAmounts: { a: "100", b: "400" },
    payerMode: "multiple", paidAmong: ["a", "b"], payerAmounts: { a: "200", b: "300" },
    onSave: async () => ({ id: 10, amount: 500, currency: "INR", type: "expense", paid_by_participant_id: "a" }),
  });
  await form.render().handleSave();
  assert.deepEqual(form.scope.savedSummary, { named: "Saved · Asha owes you ₹100", aggregate: "Saved · you’re owed ₹100" });
});

test("a failed save keeps the form open without a success summary", async () => {
  let dismissals = 0;
  const errors = [];
  const form = createForm({
    onSave: async () => { throw new Error("offline"); },
    onDismiss: () => dismissals++, Alert: { alert: (...args) => errors.push(args) },
  });
  await form.render().handleSave();
  assert.equal(form.scope.savedSummary, null);
  assert.equal(dismissals, 0);
  assert.equal(errors.length, 0);
  assert.equal(form.scope.kept,true);
  assert.match(form.scope.problem,/kept on this phone/);
});

test("successful edits, income and solo expenses retain immediate dismissal", async () => {
  for (const overrides of [
    { allParticipantIds: ["a"] },
    { type: "income" },
    { isGroupExpense: false, type:"income" },
    { transaction: { id: 10, description: "Lunch", date: "2026-12-01", amount: 100, paid_by_participant_id: "a", split_among_participant_ids: ["a"] } },
  ]) {
    let dismissals = 0;
    const form = createForm({ ...overrides, onSave: async () => null, onDismiss: () => dismissals++ });
    await form.render().handleSave();
    assert.equal(form.scope.savedSummary, null);
    assert.equal(dismissals, 1);
  }
});

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}
function byId(tree, id) {
  const node = nodes(tree).find((node) => node.props.testID === id);
  assert.ok(node, `Expected visible ${id}`);
  return node;
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  return React.Children.toArray(tree?.props?.children).map(text).join("");
}

test("bill editor keeps the creator included while reusing all expense modes", () => {
  for (const mode of ["equal", "shares", "unequal"]) {
    const editor = createEditor({ mode, requiredIds: ["a"], modeTestID: "split-bill-mode", showEqualSummary: false });
    const tree = editor.render();
    assert.equal(byId(tree, "split-mode-menu").props.anchor.props.testID, "split-bill-mode");
    const youChip = byId(tree, "split-among-chip-alice@example.com");
    assert.ok(!youChip.props.disabled);
    assert.equal(youChip.props.selected, true);
    assert.equal(youChip.props.showSelectedCheck, false);
    assert.match(text(youChip), /^You$/);
    assert.ok(!byId(tree, "split-among-chip-bob@example.com").props.disabled);
    if (mode !== "equal") assert.equal(byId(tree, "split-remove-alice@example.com").props.disabled, true);
    if (mode === "shares") assert.equal(byId(tree, "split-share-minus-alice@example.com").props.disabled, true);
    if (mode === "equal") assert.equal(text(tree).includes("Each person pays:"), false);
  }
});

test("busy form drops the check on non-required chips but keeps You checked", () => {
  const editor = createEditor({
    requiredIds: ["a"],
    disabled: true,
    selectedIds: ["a", "b"],
    modeTestID: "split-bill-mode",
    showEqualSummary: false,
  });
  const tree = editor.render();
  const you = byId(tree, "split-among-chip-alice@example.com");
  const other = byId(tree, "split-among-chip-bob@example.com");
  assert.equal(you.props.selected, true);
  assert.equal(you.props.showSelectedCheck, false);
  assert.match(text(you), /^You$/);
  assert.equal(other.props.showSelectedCheck, false);
  assert.doesNotMatch(text(other), /You/);
});

test("split trigger puts expanded state on the actionable ripple, and options expose selection", () => {
  const editor = createEditor();
  let menu = byId(editor.render(), "split-mode-menu");
  assert.equal(menu.props.nativeModal, true, "split menu opts into Android accessibility isolation");
  assert.equal(menu.props.anchor.type, "TouchableRipple", "Paper Button drops expanded state on its Surface");
  assert.equal(menu.props.anchor.props.accessibilityRole, "button");
  assert.deepEqual(menu.props.anchor.props.accessibilityState, { expanded: false, disabled: false });
  menu.props.anchor.props.onPress();
  menu = byId(editor.render(), "split-mode-menu");
  assert.equal(menu.props.anchor.props.accessibilityState.expanded, true);
  assert.equal(byId(menu, "split-mode-equal").props.accessibilityState.selected, true);
  assert.equal(byId(menu, "split-mode-shares").props.accessibilityState.selected, false);
  byId(menu, "split-mode-shares").props.onPress();
  menu = byId(editor.render(), "split-mode-menu");
  assert.equal(menu.props.anchor.props.accessibilityState.expanded, false);
  assert.equal(byId(menu, "split-mode-shares").props.accessibilityState.selected, true);
});

test("header dropdown switches modes without hiding participants and dismisses on selection", () => {
  const editor = createEditor();
  for (const [mode, label] of [["unequal", "Amounts"], ["shares", "Shares"], ["equal", "Equal"]]) {
    let menu = byId(editor.render(), "split-mode-menu");
    assert.equal(menu.props.visible, false);
    menu.props.anchor.props.onPress();
    menu = byId(editor.render(), "split-mode-menu");
    assert.equal(menu.props.visible, true);
    assert.deepEqual(nodes(menu).filter((node) => node.type === "Menu.Item").map((node) => node.props.title), ["Equal", "Amounts", "Shares"]);
    byId(menu, `split-mode-${mode}`).props.onPress();
    const tree = editor.render();
    menu = byId(tree, "split-mode-menu");
    assert.equal(menu.props.visible, false);
    assert.equal(text(menu.props.anchor), label);
    assert.deepEqual(editor.calls.at(-1), ["mode", mode]);
    assert.equal(byId(menu, `split-mode-${mode}`).props.trailingIcon, "check");
    assert.equal(nodes(tree).some((node) => node.type === "Chip"), true, "selection chips stay visible in every mode");
    assert.equal(nodes(tree).some((node) => node.type === "Button" && /^(All|None|Select all)$/.test(text(node))), false);
    const inputs = nodes(tree).filter((node) => node.type === "TextInput");
    const steppers = nodes(tree).filter((node) => node.props.icon === "plus");
    assert.equal(inputs.length, mode === "unequal" ? 2 : 0);
    assert.equal(steppers.length, mode === "shares" ? 2 : 0);
  }
  let menu = byId(editor.render(), "split-mode-menu");
  menu.props.anchor.props.onPress();
  menu = byId(editor.render(), "split-mode-menu");
  menu.props.onDismiss();
  assert.equal(byId(editor.render(), "split-mode-menu").props.visible, false);
});

test("amount rows expose person and currency purpose for selected people", () => {
  const editor = createEditor({ mode: "unequal", selectedIds: ["a"], areAllSelected: false, amounts: { a: "100" } });
  const tree = editor.render();
  assert.equal(byId(tree, "split-amount-input-alice@example.com").props.accessibilityLabel, "Amount for Alice, USD");
  assert.equal(nodes(tree).some((node) => node.props.testID === "split-amount-input-bob@example.com"), false);
  assert.equal(byId(tree, "split-among-chip-bob@example.com").props.selected, false);
});

test("Amounts only includes currently selected people and preserves Equal deselection", () => {
  const editor = createEditor({
    mode: "unequal",
    selectedIds: ["a"],
    areAllSelected: false,
    amounts: { a: "20", b: "10" },
  });
  const tree = editor.render();
  assert.equal(nodes(tree).filter((node) => node.type === "TextInput").length, 1);
  assert.match(text(byId(tree, "split-remaining-label")), /Left to assign: \$80/);
  const input = byId(tree, "split-amount-input-alice@example.com");
  input.props.onChangeText("$12.34");
  input.props.onChangeText("12.345");
  assert.deepEqual(editor.calls, [["amount", "a", "12.34"]]);
  byId(tree, "split-leftover-button").props.onPress();
  assert.deepEqual(editor.calls.at(-1), ["remaining"]);
  editor.props.amounts = { a: "100" };
  const updated = editor.render();
  assert.equal(nodes(updated).filter((node) => node.type === "TextInput").length, 1);
  assert.match(text(byId(updated, "split-remaining-label")), /Splits add up/);
  assert.equal(nodes(updated).some((node) => node.props.testID === "split-leftover-button"), false);
  editor.props.amounts.a = "110";
  assert.match(text(byId(editor.render(), "split-remaining-label")), /Over by: \$10/);
});

test("share changes expose live resulting count and allocation while preserving limits", () => {
  const editor = createEditor({ mode: "shares", shares: { a: 3, b: 1 } });
  editor.props.onShareChange = (id, value) => { editor.props.shares[id] = value; };
  let tree = editor.render();
  const plus = nodes(tree).find(node => node.props.accessibilityLabel === "More shares for Bob");
  assert.equal(plus.props.accessibilityValue?.now, 1);
  plus.props.onPress();
  tree = editor.render();
  const live = nodes(tree).find(node => node.props.accessibilityLiveRegion === "polite" && node.props.accessibilityLabel?.startsWith("Bob,"));
  assert.ok(live);
  assert.equal(text(live), "2");
  assert.match(live.props.accessibilityLabel, /Bob, 2 shares, \$40/);
  const minus = nodes(tree).find(node => node.props.accessibilityLabel === "Fewer shares for Bob");
  assert.equal(minus.props.accessibilityValue.now, 2);
  assert.equal(minus.props.accessibilityValue.min, 1);
});

test("shares only allocate among selected people and keep stepper limits", () => {
  const editor = createEditor({
    mode: "shares",
    selectedIds: ["a"],
    areAllSelected: false,
    shares: { a: 3 },
  });
  const tree = editor.render();
  assert.match(text(tree), /\$100/);
  assert.doesNotMatch(text(tree), /25% · \$25/);
  assert.doesNotMatch(text(tree), /100%/);
  assert.equal(nodes(tree).some((node) => node.props.accessibilityLabel === "Fewer shares for Bob"), false);
  const control = (tree, label) => nodes(tree).find((node) => node.props.accessibilityLabel === label);
  control(tree, "Fewer shares for Alice").props.onPress();
  assert.deepEqual(editor.calls, [["share", "a", 2]]);
  editor.props.shares.a = 999999;
  assert.equal(control(editor.render(), "More shares for Alice").props.disabled, true);
});

test("Shares minus at 1 share removes the person from the split", () => {
  const editor = createEditor({
    mode: "shares",
    selectedIds: ["a", "b"],
    areAllSelected: true,
    shares: { a: 1, b: 2 },
  });
  const tree = editor.render();
  const removeAlice = byId(tree, "split-share-minus-alice@example.com");
  assert.equal(removeAlice.props.disabled, false);
  assert.equal(removeAlice.props.icon, "close");
  assert.equal(removeAlice.props.accessibilityLabel, "Remove Alice from split");
  removeAlice.props.onPress();
  assert.deepEqual(editor.calls, [["member", "a"]]);
});

test("Shares minus when shareCount > 1 still decrements shares", () => {
  const editor = createEditor({
    mode: "shares",
    selectedIds: ["a", "b"],
    areAllSelected: true,
    shares: { a: 1, b: 3 },
  });
  const tree = editor.render();
  const fewerBob = byId(tree, "split-share-minus-bob@example.com");
  assert.equal(fewerBob.props.icon, "minus");
  assert.equal(fewerBob.props.accessibilityLabel, "Fewer shares for Bob");
  assert.equal(fewerBob.props.disabled, false);
  fewerBob.props.onPress();
  assert.deepEqual(editor.calls, [["share", "b", 2]]);
});

test("Shares and Amounts detail rows expose a trailing remove control", () => {
  for (const mode of ["shares", "unequal"]) {
    const editor = createEditor({
      mode,
      selectedIds: ["a", "b"],
      amounts: { a: "60", b: "40" },
      shares: { a: 1, b: 1 },
    });
    const tree = editor.render();
    const removeBob = byId(tree, "split-remove-bob@example.com");
    assert.equal(removeBob.props.icon, "account-remove");
    assert.equal(removeBob.props.accessibilityLabel, "Remove Bob from split");
    removeBob.props.onPress();
    assert.deepEqual(editor.calls.at(-1), ["member", "b"]);
  }
  const equal = createEditor({ mode: "equal" }).render();
  assert.equal(nodes(equal).some((node) => node.props.testID?.startsWith("split-remove-")), false);
});

test("empty selection hides Amounts fields and shows shared guidance", () => {
  const editor = createEditor({ selectedIds: [], mode: "unequal", areAllSelected: false });
  const tree = editor.render();
  assert.match(text(tree), /Select at least one person/);
  assert.equal(nodes(tree).filter((node) => node.type === "TextInput").length, 0);
  assert.equal(nodes(tree).some((node) => node.props.testID === "split-remaining-label"), false);
  assert.equal(nodes(tree).some((node) => node.type === "Chip"), true);
  byId(tree, "split-select-all").props.onPress();
  assert.deepEqual(editor.calls, [["all"]]);
  editor.props.mode = "equal";
  editor.props.totalAmount = null;
  assert.doesNotMatch(text(editor.render()), /Each person pays/);
});

test("disabled editor disables participants, dropdown, menu choices and amount controls", () => {
  const editor = createEditor({ disabled: true, mode: "unequal" });
  const tree = editor.render();
  const menu = byId(tree, "split-mode-menu");
  assert.equal(menu.props.visible, false);
  assert.equal(menu.props.anchor.props.disabled, true);
  for (const node of nodes(tree).filter((node) => ["Chip", "Button", "Menu.Item", "TextInput"].includes(node.type))) {
    assert.equal(node.props.disabled, true);
  }
});

test("mode switch to Amounts seeds only the Equal selection, not the full group", async () => {
  const form = createForm({ splitAmong: ["a"] });
  form.render().handleSplitModeChange("unequal");
  assert.deepEqual(form.scope.splitAmounts, { a: "100.00" });
  assert.deepEqual(form.scope.splitAmong, ["a"]);
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.deepEqual(form.saved[0].split_among_participant_ids, ["a"]);
  assert.deepEqual(form.saved[0].splits, [{ participant_id: "a", amount: 100 }]);
});

test("pressing Save with visible field errors reports one validation failure", async () => {
  const failures = [];
  const form = createForm({
    description: "",
    date: "",
    reportExpenseSaveValidationFailure: ({ operation, errorCode }) => {
      failures.push({ operation, errorCode });
    },
  });
  assert.equal(form.render().isSaveDisabled, false);
  assert.deepEqual(failures, []);
  await form.render().handleSave();
  assert.equal(form.scope.descriptionError, "Please enter a description");
  assert.equal(form.scope.dateError, "Please enter a date");
  assert.deepEqual(failures, [{ operation: "create", errorCode: "DESCRIPTION_INVALID" }]);
  assert.deepEqual(form.saved, []);
});

test("a rejected transaction mutation reports once before the form shows the alert", async () => {
  const { MutationObserver, QueryClient } = require("@tanstack/react-query");
  const queryClient = new QueryClient({ defaultOptions: { mutations: { gcTime: Infinity } } });
  const captures = [];
  const requests = [];
  const alerts = [];
  const sharedError = new Error("Write failed");
  const analytics = {
    captureIdentifiedAnalyticsEvent: (_userId, event, props) => captures.push([event, props.operation]),
  };
  const mocks = {
    "@tanstack/react-query": {
      useQueryClient: () => queryClient,
      useMutation: (options) => {
        const observer = new MutationObserver(queryClient, options);
        return { mutateAsync: observer.mutate };
      },
    },
    "../contexts/AuthContext": { useAuth: () => ({ user: { id: "user-a" } }) },
    "../utils/api": {
      fetchWithAuth: async (_endpoint, options) => {
        requests.push(options);
        throw sharedError;
      },
    },
    "../utils/groupCurrency": { normalizeGroupCurrency: () => undefined },
    "../utils/groupSplit": { extractSplitAmongParticipantIds: () => [] },
    "../utils/posthogAnalytics": analytics,
    "./posthogAnalytics": analytics,
    "expo-updates": {},
    "react-native": { Platform: { OS: "ios" } },
  };
  const modules = new Set([
    "../utils/expenseFailureAnalytics", "../utils/expenseSaveFailedEvent",
    "../utils/posthogEvents", "../utils/transactionOptimisticCache",
    "./expenseFailureAnalytics", "./posthogEvents",
    "./queryKeys", "../hooks/queryKeys", "../constants/version",
  ]);
  function load(file) {
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const localRequire = (id) => {
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (modules.has(id)) return load(path.resolve(path.dirname(file), `${id}.ts`));
      if (id === "../version.json") return require(id);
      return {};
    };
    new Function("require", "module", "exports", code)(localRequire, module, module.exports);
    return module.exports;
  }
  const { useCreateTransaction, useUpdateTransaction } =
    load(path.join(__dirname, "../hooks/useTransactions.ts"));
  try {
    for (const [operation, mutate, transaction] of [
      ["create", useCreateTransaction().mutate, undefined],
      ["edit", useUpdateTransaction().mutate, { id: 1, group_id: "group-a" }],
    ]) {
      const form = createForm({
        onSave: (payload) => mutate({ ...payload, ...transaction, group_id: "group-a" }),
        Alert: { alert: (...args) => {
          assert.deepEqual(captures, [["expense_save_failed", operation]]);
          alerts.push(args);
        } },
      });
      if (transaction) form.scope.transaction = transaction;
      await form.render().handleSave();
      assert.deepEqual(captures, [["expense_save_failed", operation]]);
      assert.deepEqual(alerts, []);
      assert.match(form.scope.problem,operation==="edit"?/Write failed/:/kept on this phone/);
      assert.equal(!!form.scope.kept,operation==="create");
      captures.length = 0;
      alerts.length = 0;
    }
    assert.deepEqual(requests.map(({ method }) => method), ["POST", "PUT"]);
    assert.ok(requests.every(({ body }) => !("analytics" in JSON.parse(body))));
  } finally {
    queryClient.clear();
  }
});

test("receipt sync failure still shows the error after the expense saves", async () => {
  const alerts = [];
  let saved = false;
  let saves=0,uploads=0;
  const form = createForm({
    effectiveGroupId:"group-a", receiptDrafts: [{}],
    onSave: async () => {
      saves++;saved = true;
      return { id: 1, group_id: "group-a" };
    },
    syncExpenseReceipts: async () => {
      assert.equal(saved, true);
      uploads++;throw new Error("Receipt upload failed");
    },
    Alert: { alert: (...args) => alerts.push(args) },
    reportExpenseSaveValidationFailure: () => assert.fail("Receipt failure reported as a save failure"),
    onExpenseSaved: () => assert.fail("Receipt failure must not show success"),
    onDismiss: () => assert.fail("Receipt failure must keep form open"),
  });
  await form.render().handleSave();
  assert.deepEqual(alerts, []);
  assert.ok(form.scope.receiptRetry);
  await form.scope.receiptRetry.retry();
  assert.equal(uploads,2);
  assert.equal(saves,1);
  assert.equal(form.scope.loading, false);
});

test("deselecting someone in Amounts excludes them from save on create", async () => {
  const form = createForm({ splitAmong: ["a", "b"], splitMode: "unequal", splitAmounts: { a: "60", b: "40" } });
  form.render().handleToggleSplitMember("b");
  assert.deepEqual(form.scope.splitAmong, ["a"]);
  form.render().handleSplitAmountChange("a", "100");
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.deepEqual(form.saved[0].split_among_participant_ids, ["a"]);
  assert.deepEqual(form.saved[0].splits, [{ participant_id: "a", amount: 100 }]);
});

test("mode switch preserves selection across Equal → Amounts → Shares", async () => {
  const form = createForm({ splitAmong: ["a"] });
  form.render().handleSplitModeChange("unequal");
  assert.deepEqual(form.scope.splitAmong, ["a"]);
  assert.deepEqual(form.scope.splitAmounts, { a: "100.00" });
  form.render().handleSplitModeChange("shares");
  assert.deepEqual(form.scope.splitAmong, ["a"]);
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.deepEqual(form.saved[0].split_among_participant_ids, ["a"]);
  assert.equal(form.saved[0].splits, undefined);
  form.render().handleSplitModeChange("equal");
  assert.deepEqual(form.scope.splitAmong, ["a"]);
});

test("form converts selected Shares weights to Amounts without re-expanding the group", async () => {
  const form = createForm({ splitAmong: ["a"], splitShares: { a: 3 } });
  form.render().handleSplitModeChange("shares");
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.deepEqual(form.saved[0].split_among_participant_ids, ["a"]);
  assert.equal(form.saved[0].splits, undefined);
  form.render().handleSplitModeChange("unequal");
  assert.deepEqual(form.scope.splitAmounts, { a: "100.00" });
  form.render().handleToggleSplitMember("a");
  assert.deepEqual(form.scope.splitAmong, []);
  assert.equal(form.render().isSaveDisabled, false);
});

test("empty selection after Equal None does not expand when switching to Shares", async () => {
  const form = createForm({ splitAmong: [], splitShares: { a: 3 } });
  form.render().handleSplitModeChange("shares");
  assert.deepEqual(form.scope.splitAmong, []);
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.equal(form.saved.length, 0);
});

test("form rejects blank or zero amounts for selected people rather than silently omitting them", async () => {
  for (const b of ["", "0", "0.00", "."]) {
    const form = createForm({
      splitAmong: ["a", "b"],
      splitMode: "unequal",
      splitAmounts: { a: "100", b },
    });
    assert.equal(form.render().isSaveDisabled, false);
    await form.render().handleSave();
    assert.equal(form.saved.length, 0);
  }
});

test("form splits leftover across selected rows only, ignoring deselected drafts", async () => {
  const form = createForm({
    splitMode: "unequal",
    splitAmong: ["a", "b"],
    splitAmounts: { a: "20", b: "10", stale: "900" },
  });
  form.render().handleSplitRemaining();
  assert.deepEqual(form.scope.splitAmounts, { a: "55.00", b: "45.00", stale: "900" });
  form.render().handleToggleSplitMember("b");
  form.render().handleSplitAmountChange("a", "20");
  form.render().handleSplitRemaining();
  assert.deepEqual(form.scope.splitAmounts.a, "100.00");
  assert.deepEqual(form.scope.splitAmounts.b, "45.00");
  await form.render().handleSave();
  assert.deepEqual(form.saved[0].splits, [{ participant_id: "a", amount: 100 }]);
  assert.deepEqual(form.saved[0].split_among_participant_ids, ["a"]);
});

const subsetTransaction = {
  id: 1, description: "Dinner", amount: 100, date: "2026-09-16", type: "expense",
  currency: "USD", paid_by_participant_id: "a",
  splits: [{ participant_id: "a", amount: 30 }, { participant_id: "b", amount: 70 }],
};

test("editing an older unequal subset preserves A30/B70 with C blank on description save", async () => {
  const form = createForm({ transaction: subsetTransaction, allParticipantIds: ["a", "b", "c"] });
  assert.equal(form.scope.splitMode, "unequal");
  assert.deepEqual(form.scope.splitAmounts, { a: "30.00", b: "70.00" });
  assert.deepEqual(form.scope.splitAmong, ["a", "b"]);
  form.scope.description = "Dinner updated";
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.equal(form.saved[0].description, "Dinner updated");
  assert.deepEqual(form.saved[0].splits, subsetTransaction.splits);
  assert.deepEqual(form.saved[0].split_among_participant_ids, ["a", "b"]);
});

test("an added participant can join an edited subset after being selected with a positive amount", async () => {
  const form = createForm({ transaction: subsetTransaction, allParticipantIds: ["a", "b", "c", "d"] });
  form.render().handleToggleSplitMember("c");
  form.render().handleSplitAmountChange("b", "60");
  form.render().handleSplitAmountChange("c", "10");
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.deepEqual(form.saved[0].splits, [
    { participant_id: "a", amount: 30 }, { participant_id: "b", amount: 60 }, { participant_id: "c", amount: 10 },
  ]);
  assert.deepEqual(form.saved[0].split_among_participant_ids, ["a", "b", "c"]);
});

test("edit never silently omits blank, zero or invalid amounts for original participants", async () => {
  for (const b of ["", "0", "0.00", ".", "NaN", "-1"]) {
    const form = createForm({ transaction: subsetTransaction, allParticipantIds: ["a", "b", "c"] });
    form.scope.splitAmounts = { a: "100", b };
    assert.equal(form.render().isSaveDisabled, false, `b=${b}`);
    await form.render().handleSave();
    assert.equal(form.saved.length, 0, `b=${b}`);
  }
  for (const amount of [0, NaN, -1]) {
    const form = createForm({ transaction: { ...subsetTransaction, splits: [{ participant_id: "a", amount: 100 }, { participant_id: "b", amount }] } });
    assert.equal(form.render().isSaveDisabled, false);
    await form.render().handleSave();
    assert.equal(form.saved.length, 0);
  }
});

test("nonblank invalid amounts for previously excluded people also block edits once selected", async () => {
  for (const c of ["0", "0.00", ".", "NaN", "-1"]) {
    const form = createForm({ transaction: subsetTransaction, allParticipantIds: ["a", "b", "c"] });
    form.render().handleToggleSplitMember("c");
    form.scope.splitAmounts.c = c;
    assert.equal(form.render().isSaveDisabled, false);
    await form.render().handleSave();
    assert.equal(form.saved.length, 0);
  }
});

test("deselected people stay out of Amounts rows while chips remain available", () => {
  const editor = createEditor({
    mode: "unequal",
    selectedIds: ["a"],
    areAllSelected: false,
    amounts: { a: "100" },
  });
  const tree = editor.render();
  assert.equal(nodes(tree).filter((node) => node.type === "TextInput").length, 1);
  assert.equal(byId(tree, "split-among-chip-alice@example.com").props.selected, true);
  assert.equal(byId(tree, "split-among-chip-bob@example.com").props.selected, false);
  byId(tree, "split-among-chip-bob@example.com").props.onPress();
  assert.deepEqual(editor.calls, [["member", "b"]]);
});

test("invalid rounded Equal and Shares allocations explain invalid allocations immediately in a live region", () => {
  for (const mode of ["equal", "shares"]) {
    const form = createForm({ amount: "0.01", splitAmong: ["a", "b"], splitMode: mode, splitShares: { a: 3, b: 1 } });
    const editor = createEditor({ totalAmount: Number(form.scope.amount), selectedIds: form.scope.splitAmong, mode: form.scope.splitMode, shares: form.scope.splitShares });
    assert.equal(form.render().isSaveDisabled, false);
    assert.equal(form.scope.splitAmongError, "", "no blocked handler was invoked");
    const live = nodes(editor.render()).find(node => node.props.accessibilityLiveRegion === "polite" && /greater than 0/.test(text(node)));
    assert.ok(live, `${mode} rounding explanation must be immediately reachable`);
    assert.match(text(live), /Increase the amount/);
    editor.props.totalAmount = 1;
    assert.doesNotMatch(text(editor.render()), /greater than 0/);
    form.scope.amount = "1";
    assert.equal(form.render().isSaveDisabled, false);
  }
});

test("Equal allows validation when one cent leaves a selected person with a rounded zero allocation", () => {
  const form = createForm({ amount: "0.01", splitAmong: ["a", "b"] });
  assert.equal(form.render().isSaveDisabled, false);
});

test("Equal validation blocks a rounded zero allocation even when Save is invoked directly", async () => {
  const form = createForm({ amount: "0.01", splitAmong: ["a", "b"] });
  await form.render().handleSave();
  assert.equal(form.saved.length, 0);
  assert.match(form.scope.splitAmongError, /greater than 0/);
  assert.match(form.scope.splitAmongError, /Increase the amount or select fewer people/);
});

for (const [amount, splitAmong] of [["0.02", ["a", "b"]], ["0.01", ["a"]]]) {
  test(`Equal saves ${amount} for ${splitAmong.length} selected people without custom splits`, async () => {
    const form = createForm({ amount, splitAmong });
    assert.equal(form.render().isSaveDisabled, false);
    await form.render().handleSave();
    assert.equal(form.saved.length, 1);
    assert.equal(form.scope.splitAmongError, "");
    assert.equal(form.saved[0].amount, Number(amount));
    assert.deepEqual(form.saved[0].split_among_participant_ids, splitAmong);
    assert.equal(form.saved[0].splits, undefined);
  });
}

test("Shares blocks a rounded zero allocation instead of sending an invalid backend split", async () => {
  const form = createForm({ amount: "0.01", splitMode: "shares", splitAmong: ["a", "b"], splitShares: { a: 3, b: 1 } });
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.equal(form.saved.length, 0);
  assert.match(form.scope.splitAmongError, /greater than 0/);
});

test("Equal inclusion edits preserve the other modes' visible drafts", () => {
  const form = createForm({ splitAmong: ["a", "b"], splitAmounts: { a: "30", b: "70" }, splitShares: { a: 3, b: 1 }, areAllParticipantsSelected: true });
  form.render().handleToggleSplitMember("b");
  assert.deepEqual(form.scope.splitAmounts, { a: "30", b: "70" });
  assert.deepEqual(form.scope.splitShares, { a: 3, b: 1 });
  form.scope.areAllParticipantsSelected = false;
  form.render().handleToggleAllMembers();
  assert.deepEqual(form.scope.splitAmong, ["a", "b"]);
  form.scope.areAllParticipantsSelected = true;
  form.render().handleToggleAllMembers();
  assert.deepEqual(form.scope.splitAmong, []);
  form.render().handleSplitModeChange("unequal");
  assert.deepEqual(form.scope.splitAmounts, { a: "30", b: "70" });
});

test("empty Equal selection has immediate guidance and Select all recovery in every mode", () => {
  const editor = createEditor({ selectedIds: [], areAllSelected: false });
  const tree = editor.render();
  assert.match(text(tree), /Select at least one person/);
  assert.doesNotMatch(text(tree), /None|Each person pays/);
  byId(tree, "split-select-all").props.onPress();
  assert.deepEqual(editor.calls, [["all"]]);
  for (const mode of ["unequal", "shares"]) {
    editor.props.mode = mode;
    const other = editor.render();
    assert.match(text(other), /Select at least one person/);
    assert.ok(byId(other, "split-select-all"));
  }
});

test("equal split exposes participant inclusion/removal immediately", () => {
  const editor = createEditor();
  const tree = editor.render();
  for (const email of ["alice@example.com", "bob@example.com"]) {
    const chip = byId(tree, `split-among-chip-${email}`);
    assert.equal(chip.props.selected, true);
    chip.props.onPress();
  }
  assert.deepEqual(editor.calls, [["member", "a"], ["member", "b"]]);
  assert.match(text(tree), /\$50 each/);
  assert.doesNotMatch(text(tree), /Each person pays/);
  assert.doesNotMatch(text(tree), /Adjust split|Hide options/);
  editor.props.selectedIds = ["a"];
  editor.props.areAllSelected = false;
  const updated = editor.render();
  assert.equal(byId(updated, "split-among-chip-bob@example.com").props.selected, false);
  assert.match(text(updated), /\$100 each/);
  const all = nodes(updated).find((node) => node.type === "Button" && text(node) === "Select all");
  assert.ok(all);
  all.props.onPress();
  assert.deepEqual(editor.calls.at(-1), ["all"]);
});

test("Amounts and Shares expose the same selection chips as Equal", () => {
  for (const mode of ["unequal", "shares"]) {
    const editor = createEditor({ mode, selectedIds: ["a"], areAllSelected: false });
    const tree = editor.render();
    assert.equal(byId(tree, "split-among-chip-alice@example.com").props.selected, true);
    assert.equal(byId(tree, "split-among-chip-bob@example.com").props.selected, false);
    byId(tree, "split-among-chip-bob@example.com").props.onPress();
    assert.deepEqual(editor.calls.at(-1), ["member", "b"]);
  }
});

test("Save stays disabled until multiple payer amounts add up, leftover split enables it", async () => {
  const form = createForm({
    amount: "100",
    splitAmong: ["a"],
    payerMode: "multiple",
    payerSplitMode: "unequal",
    paidAmong: ["a", "b"],
    payerAmounts: { a: "60", b: "" },
  });
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.equal(form.saved.length, 0);
  form.render().handlePayerRemaining();
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.equal(form.saved.length, 1);
  assert.deepEqual(form.saved[0].payers, [
    { participant_id: "a", amount: 80 },
    { participant_id: "b", amount: 20 },
  ]);
});

test("Paid by labels the current user You without locking the chip", () => {
  const editor = createEditor({
    youIds: ["a"],
    hideSelectAll: true,
    hideRowRemove: true,
    quietSummary: true,
    hideEqual: true,
    mode: "unequal",
    amounts: { a: "60", b: "40" },
    chipTestIDPrefix: "paid-by-chip",
  });
  const tree = editor.render();
  const you = byId(tree, "paid-by-chip-alice@example.com");
  assert.match(text(you), /^You$/);
  assert.ok(!you.props.disabled);
  assert.equal(you.props.selected, true);
  you.props.onPress();
  assert.deepEqual(editor.calls.at(-1), ["member", "a"]);
  assert.equal(nodes(tree).some((node) => node.props.testID?.startsWith("split-remove-")), false);
  assert.equal(nodes(tree).some((node) => node.props.testID === "split-select-all"), false);
});

test("quiet payer summary shows leftover with Split leftover, then Adds up to", () => {
  const editor = createEditor({
    quietSummary: true,
    hideEqual: true,
    hideRowRemove: true,
    hideSelectAll: true,
    mode: "unequal",
    selectedIds: ["a", "b"],
    amounts: { a: "3000", b: "" },
    totalAmount: 4800,
    currency: "INR",
    remainingTestID: "paid-by-remaining-label",
    leftoverTestID: "paid-by-leftover-button",
    amountTestIDPrefix: "paid-by-amount-input",
  });
  const tree = editor.render();
  assert.match(text(byId(tree, "paid-by-remaining-label")), /₹1,800 left/);
  assert.doesNotMatch(text(tree), /Left to assign|of ₹4,800|0%|₹0/);
  assert.equal(byId(tree, "paid-by-amount-input-alice@example.com").props.value, "3,000");
  assert.equal(byId(tree, "paid-by-amount-input-bob@example.com").props.value, "");
  byId(tree, "paid-by-leftover-button").props.onPress();
  assert.deepEqual(editor.calls.at(-1), ["remaining"]);
  editor.props.amounts = { a: "3000", b: "1800" };
  const balanced = editor.render();
  assert.match(text(byId(balanced, "paid-by-remaining-label")), /Adds up to ₹4,800/);
  assert.equal(nodes(balanced).some((node) => node.props.testID === "paid-by-leftover-button"), false);
  assert.equal(byId(balanced, "paid-by-amount-input-bob@example.com").props.value, "1,800");
  // #559: balanced reads as quiet secondary text with a check, not link-blue.
  const hasCheck = (tree) => nodes(byId(tree, "paid-by-remaining-label")).some((node) => node.props.source === "check");
  assert.equal(hasCheck(balanced), true);
  assert.equal(hasCheck(tree), false);
});

test("shares mode keeps the rupee subline and uses × at one share", () => {
  const editor = createEditor({
    quietSummary: true,
    hideEqual: true,
    hideRowRemove: true,
    mode: "shares",
    selectedIds: ["a", "b"],
    shares: { a: 2, b: 1 },
    totalAmount: 4800,
    currency: "INR",
  });
  const tree = editor.render();
  assert.match(text(tree), /₹3,200/);
  assert.match(text(tree), /₹1,600/);
  assert.doesNotMatch(text(tree), /67%|33%/);
  assert.equal(byId(tree, "split-share-minus-bob@example.com").props.icon, "close");
  assert.match(text(byId(tree, "split-remaining-label")), /Adds up to ₹4,800/);
});

test("mode menu can switch back to one person", () => {
  const calls = [];
  const editor = createEditor({
    hideEqual: true,
    hideSelectAll: true,
    onSwitchToSingle: () => calls.push("single"),
    mode: "unequal",
  });
  let menu = byId(editor.render(), "split-mode-menu");
  menu.props.anchor.props.onPress();
  menu = byId(editor.render(), "split-mode-menu");
  assert.deepEqual(
    nodes(menu).filter((node) => node.type === "Menu.Item").map((node) => node.props.title),
    ["Amounts", "Shares", "One person"],
  );
  byId(menu, "split-mode-single").props.onPress();
  assert.deepEqual(calls, ["single"]);
});

test("solo 1-member group shows You selected, invite hint, Full amount summary, and hides mode menu", () => {
  const soloHint = "Just you for now. You can invite people after saving.";
  const editor = createEditor({
    participants: [
      { id: "you", full_name: "You", user_id: "u1", type: "member" },
    ],
    selectedIds: ["you"],
    youIds: ["you"],
    totalAmount: 500,
    currency: "INR",
    soloHint,
  });
  const tree = editor.render();
  const youChip = byId(tree, "split-among-chip-you");
  assert.equal(youChip.props.selected, true);
  assert.equal(youChip.props.showSelectedCheck, true);
  assert.match(text(youChip), /^You$/);
  assert.equal(nodes(tree).some((node) => node.props.testID === "split-mode-menu"), false);
  assert.equal(text(byId(tree, "split-solo-invite-hint")), soloHint);
  assert.match(text(tree), /Full amount:\s*₹500/);
  assert.doesNotMatch(text(tree), /each/);

  editor.props.totalAmount = null;
  const emptyAmountTree = editor.render();
  assert.equal(text(byId(emptyAmountTree, "split-solo-invite-hint")), soloHint);
  assert.doesNotMatch(text(emptyAmountTree), /Full amount/);
});

test("1-member group leaves Save enabled with You selected and cannot deselect the solo member", async () => {
  const form = createForm({
    allParticipantIds: ["you"],
    splitAmong: ["you"],
    paidBy: "you",
    amount: "500",
    currency: "INR",
  });
  assert.equal(form.render().isSaveDisabled, false);
  form.render().handleToggleSplitMember("you");
  assert.deepEqual(form.scope.splitAmong, ["you"]);
  assert.equal(form.render().isSaveDisabled, false);
  await form.render().handleSave();
  assert.equal(form.saved.length, 1);
  assert.equal(form.saved[0].amount, 500);
  assert.equal(form.saved[0].paid_by_participant_id, "you");
  assert.deepEqual(form.saved[0].split_among_participant_ids, ["you"]);
});

test("save tags intentional_solo only when the solo-guard choice passes it", async () => {
  for (const [arg, expected] of [
    [undefined, { split_type: "equal" }],
    [true, { split_type: "equal", intentional_solo: true }],
    [false, { split_type: "equal", intentional_solo: false }],
  ]) {
    const form = createForm({ amount: "500", currency: "INR", splitAmong: ["a"], paidBy: "a", availableParticipants: groupPeople });
    await form.render().handleSave(arg);
    assert.equal(form.saved.length, 1);
    assert.deepEqual(form.saved[0].analytics, expected);
  }
});

test("Save guides to visual first error, retains analytics priority and never sends invalid drafts", async () => {
  for (const [draft, target, analytics = target] of [
    [{ amount: "", description: "" }, "AMOUNT_INVALID", "DESCRIPTION_INVALID"],
    [{ amount: "10." }, "AMOUNT_INVALID"],
    [{ amount: "0" }, "AMOUNT_INVALID"],
    [{ description: "  ", receiptDrafts: [{ id: "draft" }] }, "DESCRIPTION_INVALID"],
    [{ date: "", paidBy: "" }, "DATE_INVALID"],
    [{ paidBy: "", splitAmong: [] }, "PAYERS_INVALID"],
    [{ payerMode: "multiple", paidAmong: ["a"], payerAmounts: {a: "70"} }, "PAYERS_INVALID"],
    [{ splitAmong: [] }, "SPLITS_INVALID"],
    [{ splitMode: "unequal", splitAmounts: { a: "20" } }, "SPLITS_INVALID"],
  ]) {
    const guided = [], events = [];
    const form = createForm({ ...draft, guideToError: code => guided.push(code),
      reportExpenseSaveValidationFailure: e => events.push(e.errorCode) });
    assert.equal(form.render().isSaveDisabled, false, JSON.stringify(draft));
    await form.render().handleSave(true);
    await form.render().handleSave();
    assert.deepEqual(guided, [target, target]);
    assert.deepEqual(events, [analytics, analytics]);
    assert.equal(form.saved.length, 0);
    for (const key of Object.keys(draft)) assert.deepEqual(form.scope[key], draft[key]);
  }
});

test("invalid total defers both allocation checks until corrected", async () => {
  for (const amount of ["", "0", "10."]) {
    const form = createForm({ amount, payerMode: "multiple", paidAmong: ["a"],
      payerAmounts: { a: "5" }, splitMode: "unequal", splitAmounts: { a: "6" } });
    await form.render().handleSave();
    assert.equal(form.scope.paidByError, "");
    assert.equal(form.scope.splitAmongError, "");
    form.scope.amount = "12";
    await form.render().handleSave();
    assert.match(form.scope.paidByError, /add up/);
    assert.match(form.scope.splitAmongError, /add up/);
    assert.equal(form.saved.length, 0);
  }
});

test("expense editor owns a single message without changing standalone Split", () => {
  const form = createEditor({ selectedIds: [], validationMessage: null });
  assert.doesNotMatch(text(form.render()), /Select at least one person/);
  form.props.validationMessage = "Please select at least one person who paid";
  assert.equal(text(form.render()).match(/Please select at least one person who paid/g)?.length, 1);
  delete form.props.validationMessage;
  assert.match(text(form.render()), /Select at least one person/);
});

// Run the real guidance hook against measured blocks. Platform focus and speech
// still need device checks. Effects are flushed after refs have been installed.
function guidanceHarness(android = false) {
  const source = readFileSync(path.join(__dirname, "../screens/TransactionFormScreen.tsx"), "utf8");
  const code = ts.transpileModule(source.slice(source.indexOf("function useSaveGuidance("),
    source.indexOf("export const TransactionFormScreen:")), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const values = [], effects = [], calls = [];
  let index = 0;
  function effect(fn, deps) {
    const slot = index++, previous = values[slot];
    if (!previous || deps.some((x, i) => previous[i] !== x)) effects.push(fn);
    values[slot] = deps;
  }
  const scope = {
    ...loadUtility("formScrollReveal"),
    React: { useLayoutEffect: effect }, useEffect: effect,
    useCallback: fn => fn,
    useRef: initial => values[index++] ??= { current: initial },
    useState(initial) {
      const slot = index++;
      if (!(slot in values)) values[slot] = initial;
      return [values[slot], value => { values[slot] = value; }];
    },
    Platform: { OS: android ? "android" : "ios" }, Keyboard: { isVisible: () => false, dismiss: () => calls.push("dismiss") },
    RNTextInput: { State: { currentlyFocusedInput: () => null } },
    AccessibilityInfo: { sendAccessibilityEvent: node => calls.push(node.name) },
    requestAnimationFrame: fn => fn(),
  };
  const hook = new Function("scope", "with (scope) { " + code + "; return useSaveGuidance; }")(scope);
  const input = name => ({ current: { isFocused: () => android, blur: () => calls.push("blur"), focus: () => calls.push(name) } });
  const amount = input("amount"), description = input("description");
  const scroll = { current: { scrollTo: ({ y }) => calls.push(y) } };
  return { calls, render({ keyboard = true, large = false, solo = false, height = 100 } = {}) {
    index = 0;
    const g = hook(scroll, amount, description, 80, keyboard, large, solo);
    g.content.current = {};
    for (const field of ["DESCRIPTION_INVALID", "PAYERS_INVALID", "DATE_INVALID", "SPLITS_INVALID"]) {
      g.block(field).ref({ measureLayout: (_, done) => done(0, 400, 280, height) });
      g.errorRef(field)({ name: field });
    }
    for (const fn of effects.splice(0)) fn();
    return g;
  }};
}

test("focus once, reveal above footer, stop guidance on typing", () => {
  const h = guidanceHarness();
  const g = h.render();
  g.setViewport(300);
  g.guide("DESCRIPTION_INVALID");
  const focused = h.render();
  assert.deepEqual(h.calls, ["description", 296]);
  focused.cancel();
  focused.setViewport(220);
  h.render();
  assert.deepEqual(h.calls, ["description", 296]);
});

test("picker errors dismiss keyboard and top-align tall sections without opening a picker", () => {
  for (const field of ["PAYERS_INVALID", "DATE_INVALID", "SPLITS_INVALID"]) {
    const h = guidanceHarness();
    const g = h.render();
    g.setViewport(300);
    g.guide(field);
    h.render({ height: 480 });
    assert.deepEqual(h.calls, ["dismiss", field, 384]);
  }
});

test("keyboard hides a large-text, narrow solo or obstructing bar and restores its inset on close", () => {
  const h = guidanceHarness();
  assert.equal(h.render({ large: true }).inset, 0);
  assert.equal(h.render({ solo: true }).inset, 0);
  const g = h.render();
  g.setViewport(160);
  g.guide("DESCRIPTION_INVALID");
  h.render();
  assert.equal(h.render().inset, 0);
  assert.equal(h.render({ keyboard: false, large: true }).inset, 80);
});

test("Android Back leaves focus but Save reopens the keyboard without replay on resize", () => {
  const h = guidanceHarness(true);
  h.render({ keyboard: false }).guide("AMOUNT_INVALID");
  h.render({ keyboard: false });
  h.render({ keyboard: true });
  assert.deepEqual(h.calls, ["blur", "amount"]);
});

test("interacting with a tall section cancels its reveal before row keyboard resize", () => {
  for (const field of ["PAYERS_INVALID", "SPLITS_INVALID"]) {
    const h = guidanceHarness();
    const g = h.render();
    g.setViewport(400);
    g.guide(field);
    const editing = h.render({ height: 600 });
    editing.block(field).onTouchStart?.();
    editing.setViewport(190);
    h.render({ height: 600 });
    assert.deepEqual(h.calls, ["dismiss", field, 384]);
  }
});

test("offline new group bill is durable before POST and retries reuse one ID", async()=>{
  const form=createForm({onlineManager:{isOnline:()=>false},category:"Travel",receiptDrafts:[{kind:"local",id:"photo"}],
    fastPathFailureKind:()=>"offline",splitMode:"shares",splitShares:{a:1,b:2},splitAmong:["a","b"]});
  await form.render().handleSave();
  assert.equal(form.saved.length,0);
  assert.equal(form.scope.keptDraft.groupId,"group");
  assert.equal(form.scope.keptDraft.category,"Travel");
  assert.equal(form.scope.keptDraft.receipts[0].id,"photo");
  assert.deepEqual(form.scope.keptDraft.splitShares,{a:1,b:2});
  assert.match(form.scope.problem,/back online/);
  form.scope.onlineManager.isOnline=()=>true;
  form.scope.onSave=async payload=>{form.saved.push(payload);throw new Error("timeout");};
  await form.render().handleSave();
  await form.render().handleSave();
  assert.deepEqual(form.saved.map(row=>row.client_request_id),["new-request","new-request"]);
});

test("switching accounts during draft persistence cannot submit the previous user's bill",async()=>{
  const form=createForm({persistExpense:async draft=>{form.scope.stillCurrent.current=false;return draft;}});
  await form.render().handleSave();
  assert.deepEqual(form.saved,[]);
});

test("S8 Save first asks before a deliberate solo expense",async()=>{
  const form=createForm({solo:true,setShowSolo:value=>form.scope.confirmSolo=value,setExpanded:()=>{}});
  await form.render().handleSave(false);
  assert.equal(form.scope.confirmSolo,true);
  assert.equal(form.saved.length,0);
  await form.render().handleSave(true);
  assert.equal(form.saved[0].analytics.intentional_solo,true);
});

test("S39: hydrated payer wins over viewer default, including a warm participant cache",()=>{
  const form=createForm({restoring:{current:true},date:"",paidBy:"",splitAmong:[]});
  form.initialize(groupPeople);
  assert.equal(form.scope.paidBy,"");
  form.scope.date="2026-09-16";
  form.scope.paidBy="b";
  form.scope.splitAmong=["a","b"];
  form.initialize(groupPeople);
  form.initialize(groupPeople);
  assert.equal(form.scope.paidBy,"b");
});

test("S17: a replay with a changed split must not clear the draft or send photos",async()=>{
  const calls=[];
  const lookup={select(){return this;},eq(){return this;},single:async()=>({data:{id:123,group_id:"group"}})};
  const form=createForm({attempted:{current:true},receiptDrafts:[{id:"one"}],
    onSave:async()=>({group_id:"group",id:123}),supabase:{from:()=>lookup},
    matchesExpense:()=>false,forgetExpense:async()=>calls.push("removed"),
    syncExpenseReceipts:async()=>calls.push("upload"),onDismiss:()=>calls.push("dismiss")});
  await form.render().handleSave();
  assert.deepEqual(calls,[]);
  assert.match(form.scope.problem,/original bill is saved/);
  assert.equal(form.scope.keptDraft.receipts[0].id,"one");
  assert.equal(form.scope.keptDraft.confirmedBill.id,123);
});

test("S24: Done after a failed receipt reports the missing photo instead of ordinary success",async()=>{
  const events=[];
  const form=createForm({receiptDrafts:[{id:"one"}],
    onSave:async()=>({group_id:"group",id:123}),
    syncExpenseReceipts:async()=>{throw Error("offline")},
    onExpenseSaved:()=>events.push("success"),onReceiptSkipped:()=>events.push("skipped"),
    onDismiss:()=>events.push("dismiss")});
  await form.render().handleSave();
  await form.scope.receiptRetry.done();
  assert.deepEqual(events,["skipped","dismiss"]);
});

test("uncached group offline preserves photos and waits for real participant IDs",async()=>{
  const form=createForm({isGroupExpense:false,onlineManager:{isOnline:()=>false},paidBy:"",splitAmong:[],receiptDrafts:[{id:"r"}]});
  await form.render().handleSave();
  assert.equal(form.scope.keptDraft.awaitingPeople,true);
  assert.equal(form.scope.keptDraft.receipts[0].id,"r");
  assert.equal(form.saved.length,0);
});

test("a native online default cannot bypass persistence when the group has not loaded",async()=>{
  const form=createForm({isGroupExpense:false,onlineManager:{isOnline:()=>true},paidBy:"",splitAmong:[],receiptDrafts:[{id:"r"}]});
  await form.render().handleSave();
  assert.equal(form.scope.keptDraft.awaitingPeople,true);
  assert.equal(form.scope.keptDraft.receipts[0].id,"r");
  assert.equal(form.saved.length,0);
  assert.match(form.scope.problem,/kept on this phone/);
});

test("pending defaults keep the draft while deliberate deselection still blocks Save",async()=>{
  for (const deliberate of [true,false]) {
    const form=createForm({didDefaultSplitRef:{current:deliberate},groupDefaultQuery:{isFetched:false},splitAmong:[]});
    await form.render().handleSave();
    assert.equal(form.saved.length,0);
    if(deliberate) assert.match(form.scope.splitAmongError,/select at least one/);
    else assert.equal(form.scope.keptDraft.awaitingPeople,true);
  }
});
test("permission errors preserve user input and do not present a network error",async()=>{
  for (const metadata of [{status:403},{code:"PERMISSION_DENIED"}]){
    const form=createForm({onSave:async()=>{throw Object.assign(Error("Not a member"),metadata)}});
    await form.render().handleSave();
    assert.equal(form.scope.problem,"You don't have permission to perform this action.");
    assert.equal(form.scope.description,"Dinner");
  }
});

test("denied participant lookup keeps the expense and explains the missing access",async()=>{
  const form=createForm({participantsError:{status:403},isGroupExpense:false,paidBy:"",splitAmong:[]});
  await form.render().handleSave();
  assert.equal(form.saved.length,0);
  assert.equal(form.scope.keptDraft.description,"Dinner");
  assert.equal(form.scope.problem,"You don't have permission to perform this action.");
});
test("a 401 after persistence prompts the original account to sign in",async()=>{
  const form=createForm({onSave:async()=>{throw Object.assign(Error("Unauthorized"),{status:401})}});
  await form.render().handleSave();
  assert.equal(form.scope.keptDraft.userId,"user-a");
  assert.match(form.scope.problem,/Your session has expired. Please sign in again/);
});
test("partial and complete receipt retries always refresh current server attachments",async()=>{
  const commits=[];
  let tries=0;
  const form=createForm({receiptDrafts:[{id:"old"}],onSave:async()=>({id:34,group_id:"group"}),
    syncExpenseReceipts:async()=>{if(!(tries++)) throw Error("lost response");return [{id:"old"}]},
    currentExpenseReceipts:async()=>[{id:"current"}],
    commitExpenseReceiptsToCache:async(_q,_g,_id,list)=>commits.push(list)});
  await form.render().handleSave();
  await form.scope.receiptRetry.retry();
  assert.deepEqual(commits,[[{id:"current"}],[{id:"current"}]]);
});

test("restored expense removes departed people and waits for explicit review",async()=>{
  const form=createForm({attempted:{current:true},queryClient:{setQueryData(){}},splitAmong:["a","b"],paidBy:"b",
    fetchParticipants:async()=>[{id:"a",type:"member"},{id:"b",type:"former"}]});
  await form.render().handleSave();
  assert.equal(form.saved.length,0);
  assert.equal(form.scope.paidBy,"");
  assert.deepEqual(form.scope.splitAmong,["a"]);
  assert.match(form.scope.problem,/Someone left/);
});
test("cache refresh failure after upload cannot trigger another upload",async()=>{
  let done=0;
  const form=createForm({onSave:async()=>({id:42,group_id:"group"}),receiptDrafts:[{kind:"local"}],
    syncExpenseReceipts:async()=>[],currentExpenseReceipts:async()=>{throw Error("offline")},onDismiss:()=>done++});
  await form.render().handleSave();
  assert.equal(done,1);
  assert.equal(form.scope.receiptRetry,null);
});

test("in-place offline retry also rechecks members before POST",async()=>{
  const form=createForm({onlineManager:{isOnline:()=>false},splitAmong:["a","b"],paidBy:"b",
    queryClient:{setQueryData(){}},fetchParticipants:async()=>[{id:"a",type:"member"}]});
  await form.render().handleSave();
  form.scope.onlineManager.isOnline=()=>true;
  await form.render().handleSave();
  assert.equal(form.saved.length,0);
  assert.equal(form.scope.paidBy,"");
  assert.match(form.scope.problem,/Someone left/);
});

test("a failed weights request cannot silently turn into an equal saved split",async()=>{
  const form=createForm({splitAmong:[],groupDefaultQuery:{error:Error("offline"),isFetched:true}});
  form.initialize(groupPeople);
  await form.render().handleSave();
  assert.equal(form.saved.length,0);
  assert.deepEqual(form.scope.keptDraft.splitAmong,[]);
  form.render().handleSplitModeChange("equal");
  await form.render().handleSave();
  assert.equal(form.saved.length,1);
});

test("a refetch without settings cannot authorize equal fallback weights",async()=>{
  const form=createForm({splitAmong:[],groupDefaultQuery:{error:Error("offline"),isFetched:true}});
  form.initialize(groupPeople);
  form.scope.groupDefaultQuery={isFetched:true,isFetching:true,error:null};
  form.initialize(groupPeople);
  await form.render().handleSave();
  assert.equal(form.saved.length,0);
  assert.deepEqual(form.scope.keptDraft.splitAmong,[]);
});
test("a departure before first save requires allocation review",async()=>{
  const form=createForm({queryClient:{setQueryData(){}},splitAmong:["a","b"],paidBy:"b",
    fetchParticipants:async()=>[{id:"a",type:"member"},{id:"b",type:"former"}]});
  await form.render().handleSave();
  assert.equal(form.saved.length,0);
  assert.equal(form.scope.paidBy,"");
  assert.deepEqual(form.scope.splitAmong,["a"]);
});

test("session expiry during background profile refresh keeps the draft before reauthentication",async()=>{
  const form=createForm({accountError:Object.assign(Error("Unauthorized"),{status:401})});
  await form.render().handleSave();
  assert.equal(form.saved.length,0);
  assert.equal(form.scope.keptDraft.description,"Dinner");
  assert.match(form.scope.problem,/session has expired/);
});

test("S29: a background 401 before Save keeps the original account's bill even across immediate sign-in",async()=>{
  const rows=new Map();
  const store={
    getAllKeys:async()=>[...rows.keys()],getItem:async k=>rows.get(k)??null,
    setItem:async(k,v)=>rows.set(k,v),removeItem:async k=>rows.delete(k),
  };
  let finishCopy;
  const copy=new Promise(resolve=>{finishCopy=resolve;});
  const form=createForm({
    amount:"23.45", receiptDrafts:[{kind:"local",id:"photo",uri:"file:///test"}],
    persistExpense:async d=>{await copy;await drafts.keepExpense(store,d);return d;},
  });
  const editor=form.mountForInterruption();
  const response=Promise.resolve({status:401});
  if ((await response).status===401) editor.unmount();
  assert.equal(form.scope.stillCurrent.current,false);
  assert.equal(form.saved.length,0);
  const read=drafts.listExpenses(store,"user-a");
  assert.deepEqual(await drafts.listExpenses(store,"user-b"),[]);
  finishCopy();
  const [bill]=await read;
  assert.equal(bill.amount,"23.45");
  assert.equal(bill.groupId,"group");
  assert.equal(bill.clientRequestId,"new-request");
  assert.deepEqual(bill.receipts,form.scope.receiptDrafts);
  assert.deepEqual(await drafts.listExpenses(store,"user-b"),[]);
});

test("S29: expiry does not recreate saved, discarded, clean or edited expenses",()=>{
  for (const options of [{submitting:{current:true}}, {transaction:{id:10,amount:10,date:"2026-09-16"}}, {baseline:{current:"initial"}}, {receiptRetry:{}}]) {
    const form=createForm(options);
    form.mountForInterruption().unmount();
    assert.equal(form.scope.keptDraft,undefined);
  }
  const form=createForm();
  const editor=form.mountForInterruption();
  editor.discarded.current=true;
  editor.unmount();
  assert.equal(form.scope.keptDraft,undefined);
});

test("S29: background expiry in the picker retains selections and the partially created group",()=>{
  const form=createForm({showGroupPicker:true,effectiveGroupId:undefined,
    pendingCreation:{current:{group:{id:"g",name:"Trip"},ids:new Map([["a","p1"]])}},
    paidBy:"b",splitAmong:["b","a","me"],allParticipantIds:["a","b","me"]});
  const editor=form.mountForInterruption();
  editor.selectionRef.current=[{key:"a",name:"A"},{key:"b",name:"B"}];
  editor.unmount();
  assert.deepEqual(form.scope.keptDraft.pendingCreation.ids,[["a","p1"]]);
  assert.deepEqual(form.scope.keptDraft.splitAmong,["b","a","me"]);
  assert.equal(form.scope.keptDraft.paidBy,"b");
});

test("S29: cancelling a partial picker keeps the original group on session expiry",()=>{
  const form=createForm({showGroupPicker:true,effectiveGroupId:"original",
    pendingCreation:{current:{group:{id:"partial",name:"Trip"},ids:new Map([["a","p1"]])}}});
  const editor=form.mountForInterruption();
  editor.selectionRef.current=[{key:"a",name:"A"},{key:"b",name:"B"}];
  editor.cancelPicker();
  editor.unmount();
  assert.equal(form.scope.keptDraft.groupId,"original");
  assert.equal(form.scope.keptDraft.pendingCreation,undefined);
  assert.deepEqual(form.scope.keptDraft.others,[]);
});

test("S29: a retry lookup 401 offers Sign in and retains the confirmed bill and photos",async()=>{
  for (const result of [{status:401,error:{message:"denied"}},{error:{message:"JWT expired"}}]) {
    const lookup={select(){return this;},eq(){return this;},single:async()=>result};
    const form=createForm({attempted:{current:true},receiptDrafts:[{id:"photo"}],
      onSave:async()=>({group_id:"group",id:123}),supabase:{from:()=>lookup}});
    await form.render().handleSave();
    assert.match(form.scope.problem,/session has expired.*sign in again/i);
    assert.equal(form.scope.keptDraft.confirmedBill.id,123);
    assert.equal(form.scope.keptDraft.receipts[0].id,"photo");
  }
});

test("S29: retrying a confirmed bill after a lookup 401 verifies it, opens its group and never sends it again",async()=>{
  const results=[{status:401,error:{message:"denied"}},{data:{id:123,group_id:"group"}}];
  const lookup={select(){return this;},eq(){return this;},single:async()=>results.shift()};
  const events=[];
  const form=createForm({attempted:{current:true},supabase:{from:()=>lookup},matchesExpense:()=>true,
    availableParticipants:[{id:"a",type:"member",user_id:"user-a",full_name:"Alice"},{id:"b",type:"member",full_name:"Bob"}],
    splitAmong:["a","b"],
    onSave:async()=>{events.push("POST");return {group_id:"group",id:123};},
    onSaveConfirmed:id=>events.push("confirmed "+id),onExpenseSaved:summary=>events.push(summary.named ?? summary.aggregate),
    onDismiss:()=>events.push("dismiss")});
  await form.render().handleSave();
  assert.deepEqual(events,["POST"]);
  await form.render().handleSave();
  assert.deepEqual(events.slice(0,2),["POST","confirmed group"]);
  assert.match(events[2],/Bob/);
  assert.equal(events[3],"dismiss");
});

test("a kept bill without a group asks for its ledger again unless an earlier try saved it",async()=>{
  const ledger=id=>({kind:"oneoff",groupId:id,viewerParticipantId:"a",byKey:{b:"b",c:"c"}});
  for (const [kind,sent,expected] of [["oneoff",null,"fresh"],["oneoff",{id:9},"old"],["direct",null,"old"]]) {
    const lookup={select(){return this;},eq(){return this;},maybeSingle:async()=>({data:sent}),
      single:async()=>({data:{id:123,group_id:expected}})};
    const form=createForm({attempted:{current:true},effectiveGroupId:undefined,isGlobalAddExpense:true,
      others:[{key:"b",name:"Bob"},{key:"c",name:"Cara"}],splitAmong:["me","b"],paidBy:"me",allParticipantIds:["me","b","c"],
      ledgerRef:{current:{...ledger("old"),kind}},supabase:{from:()=>lookup},matchesExpense:()=>true,
      createOrGetDirectGroup(){},createOneoffGroup(){},openFastPathLedger:async()=>ledger("fresh"),
      oneoffAutoName:()=>"Bob, Cara",fetchParticipants:async()=>["a","b","c"].map(id=>({id,type:"member"})),
      onSave:async payload=>{form.saved.push(payload);return {id:123,group_id:payload.group_id};}});
    await form.render().handleSave();
    assert.equal(form.saved[0]?.group_id,expected,kind+" "+JSON.stringify(sent)+" "+form.scope.problem);
    assert.equal(form.scope.keptDraft.ledger.groupId,expected);
  }
});

test("S29: Save cannot move a previous account's draft across a direct switch",async()=>{
  const form=createForm({user:{id:"other"}});
  await form.render().handleSave();
  assert.equal(form.scope.keptDraft,undefined);
  assert.equal(form.saved.length,0);
});

test("S29: a late save cannot rewrite a draft after the next session discarded it",async()=>{
  const writes=[];
  const form=createForm({
    persistExpense:async d=>{writes.push(d);return d;},
    onSave:async()=>{form.scope.stillCurrent.current=false;return {id:123,group_id:"group"};},
  });
  await form.render().handleSave();
  assert.equal(writes.length,1);
  assert.equal(writes[0].confirmedBill,undefined);
});
