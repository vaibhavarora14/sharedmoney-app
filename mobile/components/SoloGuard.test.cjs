// Solo-bill guard, design round 1: notice placement, the
// "Add who shared it" sheet, the return state after adding someone, the dark
// tint and accessibility. Shallow harness: native and Paper views are opaque
// strings, child components are not invoked, and nothing touches a backend.
const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const React = require("react");

const mobileRoot = path.join(__dirname, "..");

function compile(source, filename = "file.tsx") {
  return ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
}

// Minimal hook runner: state persists across renders; effects run after a
// render when their dependencies change.
function hookRunner() {
  const slots = [];
  const pending = [];
  let cursor = 0;
  const react = {
    ...React,
    useState: (initial) => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => {
        slots[index] = typeof value === "function" ? value(slots[index]) : value;
      }];
    },
    useRef: (initial) => {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useMemo: (compute) => compute(),
    useCallback: (fn) => fn,
    useEffect: (effect, deps) => {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || !deps || deps.length !== previous.length || deps.some((dep, i) => !Object.is(dep, previous[i]))) {
        slots[index] = deps ?? [];
        pending.push(effect);
      }
    },
  };
  return {
    react,
    render(fn) {
      cursor = 0;
      const out = fn();
      for (const effect of pending.splice(0)) effect();
      return out;
    },
  };
}

function loadModule(filename, mocks, react) {
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const code = compile(readFileSync(file, "utf8"), file);
    const localRequire = (id) => {
      if (id === "react") return react;
      if (Object.hasOwn(mocks, id)) return mocks[id];
      if (id.startsWith(".")) {
        const resolved = path.resolve(path.dirname(file), id);
        const hit = [`${resolved}.tsx`, `${resolved}.ts`, resolved].find((candidate) => existsSync(candidate));
        return load(hit);
      }
      return require(id);
    };
    new Function("require", "module", "exports", code)(localRequire, module, module.exports);
    return module.exports;
  }
  return load(filename);
}

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}
function byId(tree, id) {
  const node = nodes(tree).find((candidate) => candidate.props?.testID === id);
  assert.ok(node, `Expected visible ${id}`);
  return node;
}
function hasId(tree, id) {
  return nodes(tree).some((candidate) => candidate.props?.testID === id);
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  return React.Children.toArray(tree?.props?.children).map(text).join("");
}

function themes() {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(path.join(mobileRoot, "theme.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const tokens = { exports: {} };
  new Function("exports", ts.transpileModule(readFileSync(path.join(mobileRoot, "themeTokens.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText)(tokens.exports);
  new Function("require", "exports", code)((name) => {
    if (name === "react-native") return { Platform: { select: (options) => options.default } };
    if (name === "./themeTokens") return tokens.exports;
    return { MD3LightTheme: { dark: false, colors: {} }, MD3DarkTheme: { dark: true, colors: {} }, configureFonts: () => ({}) };
  }, module.exports);
  return { light: module.exports.lightTheme, dark: module.exports.darkTheme };
}

function contrast(foreground, background) {
  const rgb = (hex) => hex.slice(1).match(/../g).map((x) => parseInt(x, 16));
  const luminance = (values) => values.map((x) => x / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
    .reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
  const [hi, lo] = [luminance(rgb(foreground)), luminance(rgb(background))].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

const paperNames = ["ActivityIndicator", "Avatar", "Button", "Chip", "Divider", "Icon", "IconButton", "SegmentedButtons", "Text", "TextInput", "TouchableRipple"];
function paperMock(theme = { dark: false, colors: {} }) {
  const paper = Object.fromEntries(paperNames.map((name) => [name, name]));
  paper.Avatar = { Text: "Avatar.Text" };
  paper.Menu = Object.assign(() => {}, { Item: "Menu.Item" });
  paper.Appbar = { Header: "Appbar.Header", Content: "Appbar.Content", Action: "Appbar.Action", BackAction: "Appbar.BackAction" };
  paper.TextInput = Object.assign(() => {}, { Icon: "TextInput.Icon" });
  paper.useTheme = () => theme;
  return paper;
}

function renderEditor(props, runner = hookRunner()) {
  const { SplitAmongEditor } = loadModule(path.join(__dirname, "SplitAmongEditor.tsx"), {
    "react-native": { View: "View", StyleSheet: { create: (styles) => styles } },
    "react-native-paper": paperMock(),
  }, runner.react);
  return runner.render(() => SplitAmongEditor({
    amounts: {}, shares: {}, mode: "equal", totalAmount: 1200, currency: "INR", areAllSelected: false,
    onToggleMember() {}, onToggleAll() {}, onModeChange() {}, onAmountChange() {}, onShareChange() {}, onSplitRemaining() {},
    ...props,
  }));
}

function loadNotice({ os = "ios", theme = themes().light } = {}) {
  const announcements = [];
  const runner = hookRunner();
  const { SoloGuardNotice } = loadModule(path.join(__dirname, "SoloGuardNotice.tsx"), {
    "react-native": {
      View: "View", StyleSheet: { create: (styles) => styles }, Platform: { OS: os },
      AccessibilityInfo: { announceForAccessibilityWithOptions: (...args) => announcements.push(args) },
    },
    "react-native-paper": paperMock(theme),
  }, runner.react);
  return { announcements, render: () => runner.render(() => SoloGuardNotice()) };
}

function renderActions(props) {
  const runner = hookRunner();
  const { ExpenseSaveActions, SOLO_JUST_MINE_MIN_HEIGHT } = loadModule(path.join(__dirname, "ExpenseSaveActions.tsx"), {
    "react-native": { Pressable: "Pressable", View: "View", StyleSheet: { create: (styles) => styles } },
    "react-native-paper": paperMock({
      dark: false,
      colors: { primary: "#1F5EFF", onPrimary: "#FFFFFF", primaryContainer: "#DCE1FF", surfaceDisabled: "#1C1B1F1F", onSurfaceDisabled: "#1C1B1F61" },
    }),
  }, runner.react);
  const calls = [];
  const tree = runner.render(() => ExpenseSaveActions({
    soloGuardActive: true, isEditing: false, loading: false, isSaveDisabled: false, largeText: false,
    saveIntentionalSolo: false,
    onSave: (value) => calls.push(["save", value]),
    onAddWhoShared: () => calls.push(["add"]),
    ...props,
  }));
  return { tree, calls, minHeight: SOLO_JUST_MINE_MIN_HEIGHT };
}

const me = { id: "me", user_id: "user-me", full_name: "Vaibhav", type: "member" };
const asha = { id: "asha", full_name: "Asha", email: "asha@example.com", type: "member" };

// ---------------------------------------------------------------- Item 1

test("solo notice sits in the Split among card, under the You chip, replacing the helper line", () => {
  const notice = React.createElement("SoloGuardNotice", { testID: "solo-guard-notice" });
  const tree = renderEditor({
    participants: [me], selectedIds: ["me"], youIds: ["me"],
    soloHint: "Just you for now. You can invite people after saving.",
    notice,
  });
  const children = React.Children.toArray(tree.props.children);
  const chipsIndex = children.findIndex((child) => nodes(child).some((node) => node.props?.testID === "split-among-chip-me"));
  const noticeIndex = children.findIndex((child) => child.props?.testID === "solo-guard-notice");
  assert.ok(chipsIndex >= 0 && noticeIndex === chipsIndex + 1, "notice follows the chip row directly");
  assert.equal(hasId(tree, "split-solo-invite-hint"), false, "the old helper line is replaced, not stacked");

  // Flag off (no notice): the helper line renders exactly as before.
  const before = renderEditor({
    participants: [me], selectedIds: ["me"], youIds: ["me"],
    soloHint: "Just you for now. You can invite people after saving.",
  });
  assert.equal(hasId(before, "solo-guard-notice"), false);
  assert.equal(text(byId(before, "split-solo-invite-hint")), "Just you for now. You can invite people after saving.");
});

test("the form passes the notice only while the guard is active and pads scroll content by footer height + 16", () => {
  const source = readFileSync(path.join(mobileRoot, "screens/TransactionFormScreen.tsx"), "utf8");
  assert.match(source, /notice=\{soloGuardActive \? <SoloGuardNotice \/> : undefined\}/);
  assert.equal(source.includes('testID="solo-guard-notice"'), false, "no second notice outside the card");
  assert.match(source, /\{ paddingBottom: getStickyBarScrollInset\(guidance\.inset\) \}/);
  assert.match(source, /setBottomBarHeight\(\(prev\) => \(prev === nextHeight \? prev : nextHeight\)\)/);
  const { getStickyBarScrollInset } = loadModule(path.join(mobileRoot, "utils/formScrollReveal.ts"), {}, React);
  for (const footer of [0, 120, 164, 236]) assert.equal(getStickyBarScrollInset(footer), footer + 16);
});

// ---------------------------------------------------------------- Item 2

function createAddMemberSheet({ existingPeople = [], soloGuardEntry, addResult = { id: "asha" } } = {}) {
  const runner = hookRunner();
  const shares = [];
  const alerts = [];
  const added = [];
  const existingQueries = [];
  let dismissals = 0;
  const mocks = {
    "react-native": {
      Alert: { alert: (...args) => alerts.push(args) },
      Animated: {
        Value: class { interpolate() { return 0; } },
        spring: () => ({ start() {} }),
        View: "Animated.View",
      },
      Keyboard: { dismiss() {} },
      Modal: "Modal", Pressable: "Pressable", ScrollView: "ScrollView", View: "View",
      Platform: { OS: "ios", select: (options) => options.ios ?? options.default },
      StyleSheet: { create: (styles) => styles, absoluteFill: {} },
    },
    "react-native-paper": paperMock({ dark: false, colors: {} }),
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    "../constants/layout": { WEB_MAX_WIDTH: 600 },
    "../hooks/useKeyboardOverlap": {
      useKeyboardOverlap: () => ({ windowHeight: 800, restingWindowHeight: 800, frame: { height: 0, screenY: 800 } }),
    },
    "../components/CountryCodePicker": { CountryCodePicker: "CountryCodePicker" },
    "../contexts/AuthContext": { useAuth: () => ({ user: { id: "user-me" }, signOut() {} }) },
    "../utils/guestGate": { requestGuestSignIn() {} },
    "../utils/guestMode": { guestSignInCopy: () => "", isGuestUser: () => false },
    "../hooks/useGroupInvitations": { useCreateGroupShareLink: () => ({ mutateAsync: async () => "group-token", isPending: false }) },
    "../hooks/useParticipants": {
      useExistingPeople: (_groupId, enabled) => {
        existingQueries.push(enabled);
        return { data: enabled ? existingPeople : [], isLoading: false };
      },
    },
    "../hooks/useProfile": { useProfile: () => ({ data: null }) },
    "../utils/inviteLinks": { getInviteLinkUrl: (token) => `https://sharedmoney.app/join/${token}` },
    "../utils/inviteShare": { INVITE_LINK_MAX_USES: 10, INVITE_LINK_VALID_DAYS: 30 },
    "../utils/inviteShareAction": { shareInviteLink: async (...args) => { shares.push(args); return "shared"; } },
    "../utils/errorHandling": { showErrorAlert: (error) => { throw error; } },
    "../utils/countryCodes": { getCountryByCode: () => ({ code: "IN", dialCode: "+91", name: "India", flag: "" }) },
    "../utils/peoplePicker": { existingPersonLabel: (person) => person.full_name, filterAndSortExistingPeople: (people) => people },
    "../utils/personInitials": { personInitials: () => "A" },
    "../utils/emailValidation": { getOptionalEmailFormatError: () => null },
    "../utils/phoneValidation": {
      DEFAULT_PHONE_COUNTRY_CODE: "IN",
      getOptionalPhoneFormatError: () => null,
      normalizePhoneToE164: (phone) => `+91${phone}`,
    },
    "../utils/posthogAnalytics": { captureIdentifiedAnalyticsEvent() {} },
    "../utils/posthogEvents": { ANALYTICS_EVENTS: {} },
    "../utils/addMemberSheetLayout": {
      addMemberModeDismissesKeyboard: (mode) => mode === "chooser",
      getAddMemberSheetFrame: () => ({ height: 600, keyboardOpen: false, marginBottom: 0 }),
      keyboardHeightForAddMemberMode: () => 0,
      revealAddMemberField: () => ({ offset: 0, gap: 0 }),
    },
  };
  const { AddMemberScreen } = loadModule(path.join(mobileRoot, "screens/AddMemberScreen.tsx"), mocks, runner.react);
  const props = {
    visible: true, groupId: "group", groupName: "Weekend dinner",
    onAddMember: async (person) => { added.push(person); return addResult; },
    onDismiss: () => { dismissals += 1; },
    ...(soloGuardEntry ? { soloGuardEntry: true } : {}),
  };
  return {
    shares, alerts, added, existingQueries,
    dismissals: () => dismissals,
    render: () => runner.render(() => AddMemberScreen(props)),
  };
}

function choiceTitles(tree) {
  return nodes(tree)
    .filter((node) => typeof node.type === "function" && node.type.name === "ChoiceCard")
    .map((node) => [node.props.title, !!node.props.primary]);
}

test("from the solo guard, an empty people list is never offered: Create new person leads", () => {
  const sheet = createAddMemberSheet({ soloGuardEntry: true, existingPeople: [] });
  const tree = sheet.render();
  assert.deepEqual(choiceTitles(tree), [["Create new person", true]]);
  assert.equal(hasId(tree, "add-member-existing-choice"), false);
  assert.match(text(tree), /Add who shared it\. A name is enough\./);
  assert.ok(sheet.existingQueries.every(Boolean), "the guard entry checks the list before offering it");
});

test("from the solo guard with people to pick, Create new person still leads and Choose existing follows", () => {
  const sheet = createAddMemberSheet({ soloGuardEntry: true, existingPeople: [asha] });
  assert.deepEqual(choiceTitles(sheet.render()), [["Create new person", true], ["Choose existing person", false]]);
});

test("without the solo-guard entry the Add people sheet is unchanged", () => {
  const sheet = createAddMemberSheet({ existingPeople: [] });
  const tree = sheet.render();
  assert.deepEqual(choiceTitles(tree), [["Choose existing person", true], ["Create new person", false]]);
  assert.match(text(tree), /Pick someone you’ve shared a group with, or create someone new\./);
  assert.ok(sheet.existingQueries.every((enabled) => enabled === false), "list loads only when opened, as today");
});

// ---------------------------------------------------------------- Q3

test("Create new person is name-only by default and the guard sheet never promises 'Nothing is sent'", async () => {
  const sheet = createAddMemberSheet({ soloGuardEntry: true });
  byId(sheet.render(), "add-member-create-choice").props.onPress();
  let tree = sheet.render();
  assert.equal(byId(tree, "person-email-input").props.value, "");
  assert.equal(byId(tree, "person-phone-input").props.value, "");
  assert.match(byId(tree, "person-email-input").props.label, /optional/);
  assert.match(byId(tree, "person-phone-input").props.label, /optional/);
  assert.doesNotMatch(text(tree), /Nothing is sent/);
  byId(tree, "person-name-input").props.onChangeText("Asha");
  tree = sheet.render();
  await byId(tree, "add-member-submit-button").props.onPress();
  assert.deepEqual(sheet.added, [{ fullName: "Asha", email: null, phone: null, countryCode: "IN" }]);
  assert.deepEqual(sheet.shares, [], "a name-only add sends and shares nothing");
  assert.deepEqual(sheet.alerts, [], "no blocking alert: the bill behind the sheet is the confirmation");
  assert.equal(sheet.dismissals(), 1);
});

test("a phone invite from the guard opens the share sheet only after a separate, labelled Share invite tap", async () => {
  const sheet = createAddMemberSheet({ soloGuardEntry: true, addResult: { token: "invite-token" } });
  byId(sheet.render(), "add-member-create-choice").props.onPress();
  let tree = sheet.render();
  byId(tree, "person-name-input").props.onChangeText("Asha");
  byId(tree, "person-phone-input").props.onChangeText("9876543210");
  tree = sheet.render();
  await byId(tree, "add-member-submit-button").props.onPress();
  assert.deepEqual(sheet.shares, [], "adding never opens the share sheet by itself");
  tree = sheet.render();
  const share = byId(tree, "add-member-share-invite-button");
  assert.equal(text(share), "Share invite");
  assert.doesNotMatch(text(tree), /Nothing is sent/);
  await share.props.onPress();
  assert.equal(sheet.shares.length, 1);
  assert.equal(sheet.shares[0][0], "https://sharedmoney.app/join/invite-token");
  assert.equal(sheet.dismissals(), 0, "the sheet stays until Done");
  byId(sheet.render(), "add-member-invite-done-button").props.onPress();
  assert.equal(sheet.dismissals(), 1);
});

// ---------------------------------------------------------------- Item 3

test("return state: after adding someone they show selected, the notice is gone and Save is back", async () => {
  const source = readFileSync(path.join(mobileRoot, "screens/TransactionFormScreen.tsx"), "utf8");
  const block = source.slice(source.indexOf("  const solo = isGroupExpense"), source.indexOf("  const fingerprint ="));
  const guard = loadModule(path.join(mobileRoot, "utils/soloGuard.ts"), {}, React);
  const runner = hookRunner();
  const scope = {
    ...guard,
    useEffect: runner.react.useEffect,
    Platform: { OS: "web" }, Keyboard: { dismiss() {} },
    isGroupExpense: true, showSolo:true, soloGuardFlag: true, transaction: undefined, loading: false,
    splitAmong: ["me"], payerMode: "single", paidBy: "me", paidAmong: [],
    currentUserParticipantId: "me", activeParticipants: [me], effectiveGroupId: "group",
    soloPendingAddIds: [], splitAmongError: "", showSoloPeoplePicker: false, showSoloAddPeople: false,
    didDefaultSplitRef: { current: true }, soloAddAfterPickerRef: { current: false },
    refreshParticipants:async()=>{},onlineManager:{isOnline:()=>false},
    addMember: { mutate: async () => ({ id: "asha", full_name: "Asha" }) },
  };
  for (const key of ["splitAmong", "splitAmongError", "soloPendingAddIds", "showSoloPeoplePicker", "showSoloAddPeople"]) {
    scope[`set${key[0].toUpperCase()}${key.slice(1)}`] = (value) => {
      scope[key] = typeof value === "function" ? value(scope[key]) : value;
    };
  }
  const run = new Function("scope", `with (scope) { ${ts.transpileModule(block, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText}; return { soloGuardActive, saveIntentionalSolo, handleAddWhoShared, handleSoloAddMember }; }`);
  const render = () => runner.render(() => run(scope));

  let form = render();
  assert.equal(form.soloGuardActive, true);
  form.handleAddWhoShared();
  assert.equal(scope.showSoloAddPeople, true, "with nobody else in the group, Add who shared it opens Create / Add people");

  await assert.rejects(form.handleSoloAddMember({fullName:"Asha"}),/internet connection/);
  scope.onlineManager.isOnline=()=>true;
  await form.handleSoloAddMember({ fullName: "Asha", email: null, phone: null, countryCode: "IN" });
  form = render();
  assert.equal(form.soloGuardActive, true, "still waiting for the participants list to refresh");

  scope.activeParticipants = [me, asha]; // participants query refetch after the add
  render();
  form = render();
  assert.deepEqual(scope.splitAmong, ["me", "asha"]);
  assert.deepEqual(scope.soloPendingAddIds, []);
  assert.equal(form.soloGuardActive, false);

  const editor = renderEditor({
    participants: [me, asha], selectedIds: scope.splitAmong, youIds: ["me"],
    notice: form.soloGuardActive ? React.createElement("SoloGuardNotice", { testID: "solo-guard-notice" }) : undefined,
  });
  assert.equal(byId(editor, "split-among-chip-asha@example.com").props.selected, true);
  assert.equal(byId(editor, "split-among-chip-me").props.selected, true);
  assert.equal(hasId(editor, "solo-guard-notice"), false);

  const footer = renderActions({ soloGuardActive: form.soloGuardActive, saveIntentionalSolo: form.saveIntentionalSolo });
  assert.equal(text(byId(footer.tree, "save-expense-button")), "Save");
  assert.equal(hasId(footer.tree, "solo-guard-add-people-button"), false);
  assert.equal(hasId(footer.tree, "solo-guard-just-mine-button"), false);
  byId(footer.tree, "save-expense-button").props.onPress();
  assert.deepEqual(footer.calls, [["save", false]], "a normal save is tagged intentional_solo: false");
});

// ---------------------------------------------------------------- Items 4–6

test("dark notice uses a low accent tint on the card surface with readable text", () => {
  const { light, dark } = themes();
  const darkNotice = loadNotice({ theme: dark }).render();
  const darkBackground = darkNotice.props.style[1].backgroundColor;
  assert.notEqual(darkBackground, dark.colors.primaryContainer, "not the saturated container");
  assert.ok(contrast(darkBackground, dark.colors.surface) < 1.6, "a tint close to the surface, not a block");
  const darkTexts = nodes(darkNotice).filter((node) => node.type === "Text");
  for (const node of darkTexts) assert.ok(contrast([node.props.style].flat().at(-1).color, darkBackground) >= 4.5);

  const lightNotice = loadNotice({ theme: light }).render();
  assert.equal(lightNotice.props.style[1].backgroundColor, light.colors.primaryContainer, "light keeps its weight");
  for (const node of nodes(lightNotice).filter((n) => n.type === "Text")) {
    assert.ok(contrast([node.props.style].flat().at(-1).color, light.colors.primaryContainer) >= 4.5);
  }
});

test("It's just mine is a full-width target at least 44 pt tall", () => {
  const { tree, calls, minHeight } = renderActions({});
  const justMine = byId(tree, "solo-guard-just-mine-button");
  const style = justMine.props.style({ pressed: false })[0];
  assert.ok(minHeight >= 44 && style.minHeight >= 44);
  assert.equal(style.alignSelf, "stretch");
  assert.equal(justMine.props.accessibilityRole, "button");
  justMine.props.onPress();
  assert.deepEqual(calls, [["save", true]]);
});

test("#704: at the largest text the primary label wraps, keeps its spoken label, role and a 48 pt target", () => {
  const { tree, calls } = renderActions({ largeText: true });
  const primary = byId(tree, "solo-guard-add-people-button");
  assert.equal(primary.type, "Pressable", "not Paper's Button, which keeps its label to one line");
  assert.equal(primary.props.accessibilityRole, "button");
  assert.equal(primary.props.accessibilityLabel, "Add who shared it");
  assert.deepEqual(primary.props.accessibilityState, { disabled: false });
  const style = primary.props.style({ pressed: false })[0];
  assert.ok(style.minHeight >= 48, "at least a 48 pt target");
  assert.equal(style.height, undefined, "grows with the label, never a fixed height");
  assert.equal(style.overflow, "hidden", "the Android ripple stays inside the rounded corners");
  const ripple = primary.props.android_ripple;
  assert.equal(ripple?.color, "#DCE1FF", "Android press ripple uses the primaryContainer theme token");
  assert.equal(primary.props.style({ pressed: true })[1].opacity, 0.85, "pressed state kept alongside the ripple");
  const label = nodes(primary).find((node) => node.type === "Text");
  assert.equal(text(label), "Add who shared it");
  assert.equal(label.props.numberOfLines, undefined, "no line limit, so it wraps instead of \u2026");
  assert.equal(label.props.maxFontSizeMultiplier, undefined, "scales with the user's text size");
  assert.notEqual(label.props.allowFontScaling, false);
  assert.ok([label.props.style].flat().some((s) => s && s.flexShrink === 1), "can shrink to the row and wrap");
  assert.equal(nodes(primary).some((node) => node.type === "Icon"), false, "icon dropped at large text");
  primary.props.onPress();
  assert.deepEqual(calls, [["add"]]);

  // Default size keeps the icon; while saving the button is disabled and says so.
  const normal = byId(renderActions({}).tree, "solo-guard-add-people-button");
  assert.equal(nodes(normal).some((node) => node.type === "Icon"), true);
  const busy = byId(renderActions({ loading: true }).tree, "solo-guard-add-people-button");
  assert.equal(busy.props.disabled, true);
  assert.deepEqual(busy.props.accessibilityState, { disabled: true });
});

test("notice is one accessibility stop, announced once; reading order is notice, primary, text button", () => {
  const ios = loadNotice({ os: "ios" });
  let notice = ios.render();
  assert.equal(notice.props.accessible, true);
  assert.equal(notice.props.accessibilityLabel, "Only you are on this bill. A split needs at least one more person. Add who shared it, or keep it as your own.");
  assert.equal(notice.props.accessibilityLiveRegion, "polite");
  notice = ios.render();
  notice = ios.render();
  assert.deepEqual(ios.announcements, [[notice.props.accessibilityLabel, { queue: true }]], "announced once across re-renders");

  const android = loadNotice({ os: "android" });
  android.render();
  assert.deepEqual(android.announcements, [], "Android and web rely on the polite live region alone, so no double announcement");

  const { tree } = renderActions({});
  const order = React.Children.toArray(tree.props.children).map((child) => child.props.testID);
  assert.deepEqual(order, ["solo-guard-add-people-button", "solo-guard-just-mine-button"]);
  const source = readFileSync(path.join(mobileRoot, "screens/TransactionFormScreen.tsx"), "utf8");
  assert.ok(source.indexOf("<SoloGuardNotice />") < source.indexOf("<ExpenseSaveActions"), "notice precedes the footer in the tree");
});
