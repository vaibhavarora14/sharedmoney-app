const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const React = require("react");

// Redesign slice 10: the People hand-off (PeopleSettleForm) driving the REAL
// SettlementFormScreen. Proves a payment is recorded only after "Yes, record
// it", never on opening the form or on coming back from the UPI app, and that
// the no-UPI-ID note shows only for the People flow once the lookup answers.

function loadPeopleSettleForm({ profiles = {}, profilesState = {}, platform = "android", width = 393, fontScale = 1 } = {}) {
  const theme = { colors: { primary: "#1F5EFF", primaryContainer: "#DCE6FF", onPrimaryContainer: "#123A99", surfaceVariant: "#EEF2F7", surface: "#fff", onSurface: "#17202A", onSurfaceVariant: "#5B6776", outline: "#C9D2DF", error: "#B42318", onError: "#fff", background: "#fff" } };
  const cache = new Map();
  const paper = Object.fromEntries(["ActivityIndicator", "Button", "Chip", "Divider", "Icon", "Portal", "Surface", "Text", "TouchableRipple"].map(name => [name, name]));
  paper.Appbar = { Header: "Appbar.Header", Content: "Appbar.Content", Action: "Appbar.Action", BackAction: "Appbar.BackAction" };
  paper.Dialog = Object.assign("Dialog", { Title: "Dialog.Title", Content: "Dialog.Content", Actions: "Dialog.Actions" });
  paper.TextInput = Object.assign("TextInput", { Icon: "TextInput.Icon", Affix: "TextInput.Affix" });
  paper.useTheme = () => theme;

  let stateList = [];
  let cursor = 0;
  let effectDeps = [];
  let effectCursor = 0;
  let memoList = [];
  let memoCursor = 0;
  let refList = [];
  let refCursor = 0;
  const opened = [];
  const appStateListeners = [];
  const lookups = [];

  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const code = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const localRequire = (id) => {
      if (id === "react") return {
        ...React,
        useMemo: (fn, deps) => {
          const i = memoCursor++;
          const prev = memoList[i];
          if (!prev || !deps || deps.some((d, idx) => !Object.is(d, prev.deps[idx]))) {
            memoList[i] = { deps: deps ? [...deps] : undefined, value: fn() };
          }
          return memoList[i].value;
        },
        useState: (initial) => {
          const i = cursor++;
          if (!(i in stateList)) stateList[i] = typeof initial === "function" ? initial() : initial;
          return [stateList[i], (val) => { stateList[i] = typeof val === "function" ? val(stateList[i]) : val; }];
        },
        // Stable refs across renders: launchedUpiRef must survive the UPI round trip.
        useRef: (initial) => {
          const i = refCursor++;
          if (!(i in refList)) refList[i] = { current: initial };
          return refList[i];
        },
        useEffect: (fn, deps) => {
          const i = effectCursor++;
          const prev = effectDeps[i];
          if (!prev || !deps || deps.some((d, idx) => !Object.is(d, prev[idx]))) {
            effectDeps[i] = deps ? [...deps] : undefined;
            fn();
          }
        },
      };
      if (id === "react-native") return {
        View: "View", Text: "Text", ScrollView: "ScrollView", Pressable: "Pressable", Modal: "Modal", KeyboardAvoidingView: "KeyboardAvoidingView",
        Platform: { OS: platform },
        useWindowDimensions: () => ({ width, height: 800, fontScale }),
        Alert: { alert: () => {} },
        Clipboard: { setString: () => {} },
        ActionSheetIOS: { showActionSheetWithOptions: () => {} },
        Linking: { openURL: async (url) => { opened.push(url); } },
        AppState: { addEventListener: (_event, fn) => { appStateListeners.push(fn); return { remove: () => {} }; } },
        StyleSheet: { create: styles => styles, hairlineWidth: 1 },
      };
      if (id === "react-native-paper") return paper;
      if (id === "react-native-safe-area-context") return { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) };
      if (id === "@react-native-community/datetimepicker") return "DateTimePicker";
      if (id.endsWith("/Skeleton")) return { Skeleton: "Skeleton", SkeletonGroup: "SkeletonGroup" };
      if (id.endsWith("/UpiQrCode")) return { UpiQrCode: "UpiQrCode" };
      if (id.endsWith("/useUserProfiles")) {
        return {
          useUserProfiles: (ids) => {
            lookups.push(ids);
            const data = new Map(ids.filter(uid => uid in profiles).map(uid => [uid, { id: uid, upi_id: profiles[uid] }]));
            return { data, isLoading: false, error: null, ...profilesState };
          },
        };
      }
      if (id.endsWith("/useSettlements")) return { useCreateSettlement: () => ({ mutate: async () => {} }) };
      if (id.endsWith("/posthogAnalytics")) return { captureIdentifiedAnalyticsEvent: () => {} };
      if (id === "posthog-react-native" || id === "@react-native-async-storage/async-storage") return {};
      if (id.startsWith(".")) {
        const resolved = path.resolve(path.dirname(filename), id);
        const hit = [resolved, `${resolved}.tsx`, `${resolved}.ts`].find(candidate => existsSync(candidate));
        return load(hit || `${resolved}.ts`);
      }
      return require(id);
    };
    new Function("require", "module", "exports", code)(localRequire, module, module.exports);
    return module.exports;
  }

  const { PeopleSettleForm } = load(path.join(__dirname, "../screens/PeopleSettleForm.tsx"));
  const { SettlementFormScreen, upiIdWithBreakBeforeHandle } = load(path.join(__dirname, "../screens/SettlementFormScreen.tsx"));
  const { clubPersonSettlements } = load(path.join(__dirname, "../utils/peopleSettlements.ts"));
  const { createPreviewRateBook } = load(path.join(__dirname, "../utils/previewRates.ts"));
  const { formatPayeeUpiLine } = load(path.join(__dirname, "../utils/upi.ts"));

  // Mount the real screen with the given props and re-render on demand.
  function mount(screenProps) {
    stateList = []; effectDeps = []; memoList = []; refList = [];
    const render = () => {
      cursor = 0; effectCursor = 0; memoCursor = 0; refCursor = 0;
      return SettlementFormScreen(screenProps);
    };
    render();
    let tree = render();
    return {
      props: screenProps,
      get tree() { return tree; },
      render() { tree = render(); return tree; },
    };
  }
  // Open the form the way the card does: PeopleSettleForm hands its props to the real screen.
  function open(formProps) {
    const element = PeopleSettleForm(formProps);
    assert.equal(element.type, SettlementFormScreen, "the existing settle form, not a new one");
    return mount(element.props);
  }
  return { open, mount, opened, appStateListeners, lookups, clubPersonSettlements, createPreviewRateBook, upiIdWithBreakBeforeHandle, formatPayeeUpiLine };
}

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}
function text(tree) {
  if (typeof tree === "string" || typeof tree === "number") return String(tree);
  return React.Children.toArray(tree?.props?.children).map(text).join("");
}
const find = (tree, id) => nodes(tree).find(node => node.props?.testID === id);

const YOU = "u-you";
function rohanLine(env, rohan = { user_id: "u-rohan", participant_id: "p-rohan-goa", full_name: "Rohan Mehta" }) {
  const [person] = env.clubPersonSettlements([{
    groupId: "goa", groupName: "Goa trip",
    balances: [
      { user_id: YOU, participant_id: "p-you-goa", full_name: "You", amount: -1050, currency: "INR" },
      { ...rohan, amount: 1050, currency: "INR" },
    ],
    unifyEnabled: false, settlementCurrency: "INR", rateBook: env.createPreviewRateBook(), defaultCurrency: "INR",
  }], YOU);
  return person.lines[0];
}

function formProps(env, overrides = {}) {
  const saved = [];
  let closed = 0;
  return {
    saved,
    closed: () => closed,
    props: {
      line: rohanLine(env),
      name: "Rohan Mehta",
      currentUserId: YOU,
      onRecordSettlement: async (data) => { saved.push(data); },
      onClose: () => { closed += 1; },
      ...overrides,
    },
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test("Pay from People: UPI opens, coming back asks, and only \"Yes, record it\" records", async () => {
  const env = loadPeopleSettleForm({ profiles: { "u-rohan": "rohan@okbank" } });
  const { props, saved, closed } = formProps(env);
  const form = env.open(props);
  assert.deepEqual(env.lookups.at(-1), ["u-rohan"], "the form looks the payee up itself");
  assert.equal(find(form.tree, "settlement-amount-input").props.value, "1,050", "amount prefilled from the line");
  assert.equal(find(form.tree, "settlement-no-upi-id-note"), undefined, "payee has a UPI ID: no note");
  const upi = find(form.tree, "settlement-pay-via-upi-button");
  assert.ok(upi, "the existing Pay via UPI button");
  assert.equal(saved.length, 0, "opening the form records nothing");

  upi.props.onPress();
  await flush();
  form.render();
  assert.equal(env.opened.length, 1, "the UPI app is opened once");
  assert.match(env.opened[0], /^upi:\/\/pay\?/);
  assert.match(env.opened[0], /pa=rohan%40okbank/);
  assert.match(env.opened[0], /am=1050/);
  assert.match(env.opened[0], /cu=INR/);
  assert.equal(saved.length, 0, "launching the UPI app records nothing");

  // Back from the UPI app.
  assert.ok(env.appStateListeners.length > 0);
  env.appStateListeners.at(-1)("active");
  form.render();
  assert.equal(saved.length, 0, "coming back records nothing");
  assert.match(text(find(form.tree, "settlement-upi-confirm-question")), /Did you pay/);
  const yes = find(form.tree, "settlement-upi-confirm-yes");
  assert.equal(text(yes), "Yes, record it");
  assert.equal(yes.props.accessibilityLabel, "Yes, record it");

  await yes.props.onPress();
  assert.deepEqual(
    saved.map(s => [s.group_id, s.from_participant_id, s.to_participant_id, s.amount, s.currency]),
    [["goa", "p-you-goa", "p-rohan-goa", 1050, "INR"]],
  );
  assert.equal(closed(), 1, "the People form closes after saving");
});

test("\"Not yet\" after the UPI app records nothing", async () => {
  const env = loadPeopleSettleForm({ profiles: { "u-rohan": "rohan@okbank" } });
  const { props, saved } = formProps(env);
  const form = env.open(props);
  find(form.tree, "settlement-pay-via-upi-button").props.onPress();
  await flush();
  form.render();
  env.appStateListeners.at(-1)("active");
  form.render();
  find(form.tree, "settlement-upi-confirm-not-yet").props.onPress();
  form.render();
  assert.equal(saved.length, 0);
  assert.ok(find(form.tree, "settlement-pay-via-upi-button"), "back to the Pay choice");
});

test("payee with an account but no UPI ID: plain note in the form from People, never a UPI button", () => {
  for (const profiles of [{}, { "u-rohan": null }, { "u-rohan": "not a upi id" }]) {
    const env = loadPeopleSettleForm({ profiles });
    const { props, saved } = formProps(env);
    const form = env.open(props);
    assert.equal(find(form.tree, "settlement-pay-via-upi-button"), undefined);
    const note = find(form.tree, "settlement-no-upi-id-note");
    assert.ok(note, JSON.stringify(profiles));
    assert.equal(text(note), "Rohan hasn't added a UPI ID. Record cash or another way.");
    assert.ok(find(form.tree, "settlement-save-button"), "Record stays the way to log it");
    assert.equal(saved.length, 0);
  }
});

test("UPI ID loading or failed: no note and no UPI button (no promise either way)", () => {
  for (const profilesState of [{ isLoading: true }, { error: new Error("offline") }]) {
    const env = loadPeopleSettleForm({ profilesState });
    const form = env.open(formProps(env).props);
    assert.equal(find(form.tree, "settlement-no-upi-id-note"), undefined);
    assert.equal(find(form.tree, "settlement-pay-via-upi-button"), undefined);
  }
});

test("name-only payee from People: no lookup, no UPI button, no no-UPI-ID note", () => {
  const env = loadPeopleSettleForm({ profiles: { "e-ravi": "ravi@upi" } });
  const line = rohanLine(env, { user_id: "e-ravi", participant_id: "e-ravi", full_name: "Ravi" });
  // The tab layer blanks a name-only person's echoed user_id before it reaches the form.
  const { props } = formProps(env, { line: { ...line, other: { ...line.other, user_id: "" } }, name: "Ravi" });
  const form = env.open(props);
  assert.equal(find(form.tree, "settlement-pay-via-upi-button"), undefined);
  assert.equal(find(form.tree, "settlement-no-upi-id-note"), undefined);
  assert.ok(env.lookups.every(ids => ids.length === 0), "never looked up");
});

test("owed to you from People: no note and no UPI, Record stays", () => {
  const env = loadPeopleSettleForm({ profiles: { "u-rohan": "rohan@okbank" } });
  const [person] = env.clubPersonSettlements([{
    groupId: "goa", groupName: "Goa trip",
    balances: [
      { user_id: YOU, participant_id: "p-you-goa", full_name: "You", amount: 1050, currency: "INR" },
      { user_id: "u-rohan", participant_id: "p-rohan-goa", full_name: "Rohan Mehta", amount: -1050, currency: "INR" },
    ],
    unifyEnabled: false, settlementCurrency: "INR", rateBook: env.createPreviewRateBook(), defaultCurrency: "INR",
  }], YOU);
  const { props } = formProps(env, { line: person.lines[0] });
  const form = env.open(props);
  assert.equal(form.props.noPayeeUpiIdNote, undefined);
  assert.equal(find(form.tree, "settlement-no-upi-id-note"), undefined);
  assert.equal(find(form.tree, "settlement-pay-via-upi-button"), undefined);
});

test("flag off: the form without the People-only note prop is unchanged (no note)", () => {
  const env = loadPeopleSettleForm({ profiles: {} });
  const peopleForm = env.open(formProps(env).props);
  assert.ok(find(peopleForm.tree, "settlement-no-upi-id-note"), "People flow shows it");
  // Every other caller (group screen, Settle up, flag-off) omits the prop.
  const { noPayeeUpiIdNote, ...otherCallerProps } = peopleForm.props;
  assert.equal(typeof noPayeeUpiIdNote, "string");
  const flagOff = env.mount(otherCallerProps);
  assert.equal(find(flagOff.tree, "settlement-no-upi-id-note"), undefined);
  assert.equal(find(flagOff.tree, "settlement-pay-via-upi-button"), undefined);
  assert.ok(find(flagOff.tree, "settlement-save-button"));
  // And no flag-off caller passes it.
  for (const file of ["App.tsx", "screens/GroupDetailsScreen.tsx"]) {
    const full = path.join(__dirname, "..", file);
    if (existsSync(full)) assert.doesNotMatch(readFileSync(full, "utf8"), /noPayeeUpiIdNote/, file);
  }
});

// --- #730 / #731: the UPI surfaces at 320 px --------------------------------

const flatten = value => Object.assign({}, ...[value].flat(Infinity).filter(Boolean));

// The desktop-web QR surface (preview kind settle-desktop-qr) for a long UPI ID.
function desktopQrForm({ width, fontScale = 1, upiId = "rohan.v@okaxis", platform = "android" } = {}) {
  const env = loadPeopleSettleForm({ profiles: { "u-rohan": upiId }, width, fontScale, platform });
  const base = env.open(formProps(env).props);
  return env.mount({ ...base.props, previewPayeeUpiId: upiId, previewForceDesktopWeb: true });
}

test("#730 QR surface: stacks the QR above the UPI ID below 360 px, beside it at 360 and 393", () => {
  for (const [width, stacked] of [[320, true], [359, true], [360, false], [393, false], [600, false]]) {
    const form = desktopQrForm({ width });
    const block = flatten(find(form.tree, "settlement-upi-desktop-copy").props.style);
    assert.equal(block.flexDirection, stacked ? "column" : "row", `${width} px`);
    assert.equal(Boolean(find(form.tree, "settlement-upi-qr-stacked")), stacked, `${width} px QR wrapper`);
    assert.ok(nodes(form.tree).some(n => n.type === "UpiQrCode"), `${width} px still shows the QR`);
  }
  // Large text stacks too, whatever the width.
  const big = desktopQrForm({ width: 393, fontScale: 2 });
  assert.equal(flatten(find(big.tree, "settlement-upi-desktop-copy").props.style).flexDirection, "column");
});

// Children of a node in order, strings and elements alike.
const kids = node => React.Children.toArray(node.props.children);

test("#730 QR surface (web): one selectable Text, exact ID, a <wbr> only before \"@\"", () => {
  for (const upiId of ["rohan.v@okaxis", "rohan.verma.long@okaxis", "maya@okhdfc", "averyveryverylonglocalpartforaupiid1234@okaxis"]) {
    const form = desktopQrForm({ width: 320, upiId, platform: "web" });
    const id = find(form.tree, "settlement-upi-id-value");
    assert.equal(id.type, "Text", "a single Text, not a row of pieces");
    assert.equal(nodes(id).filter(n => n.type === "Text").length, 1, "no nested Text pieces");
    assert.equal(text(id), upiId, "text content is exactly the ID, nothing added");
    assert.doesNotMatch(text(id), /[\u200B-\u200D\u2060\uFEFF\u00AD\u00A0\n]/, "no invisible characters");
    assert.equal(id.props.selectable, true);
    assert.equal(id.props.variant, "titleMedium");
    const at = upiId.indexOf("@");
    const wbr = k => typeof k === "object" && k.type === "wbr";
    assert.equal(kids(id).filter(wbr).length, 1, `${upiId}: one <wbr>`);
    assert.deepEqual(kids(id).map(k => (wbr(k) ? "<wbr>" : k)), [upiId.slice(0, at), "<wbr>", upiId.slice(at)], `${upiId}: <wbr> right before "@"`);
    const style = flatten(id.props.style);
    assert.equal(style.color, "#17202A", "theme onSurface colour");
    assert.equal(style.wordBreak, "keep-all", "keep-all: the <wbr> before \"@\" stays the preferred break");
    assert.equal(style.overflowWrap, "anywhere", "last resort only: a part too long for the card never overflows it");
    assert.equal(style.wordWrap, "anywhere", "overrides react-native-web's break-word");
  }
  // Copy still copies the whole ID.
  assert.ok(find(desktopQrForm({ width: 320, platform: "web" }).tree, "settlement-upi-copy-button"));
});

test("#730 QR surface (native): plain ID, no <wbr>, no web-only style", () => {
  const form = desktopQrForm({ width: 320, platform: "android" });
  const id = find(form.tree, "settlement-upi-id-value");
  assert.equal(id.type, "Text");
  assert.deepEqual(kids(id), ["rohan.v@okaxis"]);
  assert.equal(id.props.selectable, true);
  assert.equal(id.props.variant, "titleMedium");
  assert.equal(flatten(id.props.style).wordBreak, undefined);
});

test("#730 QR ID helper: an ID with no usable \"@\" comes back unchanged, no <wbr>", () => {
  // The screen only shows valid IDs (one "@"), so check the helper directly.
  const { upiIdWithBreakBeforeHandle } = loadPeopleSettleForm();
  for (const upiId of ["9876543210", "rohan@", "@okaxis"]) {
    for (const os of ["web", "android", "ios"]) {
      assert.equal(upiIdWithBreakBeforeHandle(upiId, os), upiId, `${os} ${upiId}`);
    }
  }
  assert.equal(upiIdWithBreakBeforeHandle("maya@okhdfc", "ios"), "maya@okhdfc");
});

test("#731 QR surface: Record settlement is the filled primary button, like the no-UPI form", () => {
  for (const width of [320, 393]) {
    const form = desktopQrForm({ width });
    const record = find(form.tree, "settlement-save-button");
    assert.equal(record.props.mode, "contained", `${width} px`);
    assert.equal(record.props.icon, "arrow-right");
    assert.equal(flatten(record.props.contentStyle).flexDirection, "row-reverse");
    const style = flatten(record.props.style);
    assert.equal(style.borderRadius, 8);
    assert.equal(style.marginBottom, 4, "styles.saveButton");
    assert.equal(style.alignSelf, undefined, "not the quiet centered link");
    assert.equal(record.props.accessibilityLabel, "Record settlement");
    assert.equal(text(record), "Record settlement");
    assert.equal(record.props.disabled, false, "amount prefilled: enabled");
    assert.equal(find(form.tree, "settlement-pay-via-upi-button"), undefined, "no Pay via UPI on desktop web");
  }
  // Same look as the no-UPI form's Record button.
  const env = loadPeopleSettleForm({ profiles: {} });
  const noUpi = find(env.open(formProps(env).props).tree, "settlement-save-button");
  const qr = find(desktopQrForm({ width: 393 }).tree, "settlement-save-button");
  assert.equal(qr.props.mode, noUpi.props.mode);
  assert.equal(qr.props.icon, noUpi.props.icon);
  assert.deepEqual(flatten(qr.props.style), flatten(noUpi.props.style));
  assert.deepEqual(flatten(qr.props.contentStyle), flatten(noUpi.props.contentStyle));
});

test("#731 scope: the mobile Pay via UPI form keeps Pay via UPI primary and the quiet Record link", () => {
  const env = loadPeopleSettleForm({ profiles: { "u-rohan": "rohan@okbank" }, width: 320 });
  const form = env.open(formProps(env).props);
  assert.equal(find(form.tree, "settlement-pay-via-upi-button").props.mode, "contained");
  const record = find(form.tree, "settlement-save-button");
  assert.equal(record.props.mode, "text");
  assert.equal(flatten(record.props.style).alignSelf, "center", "styles.quietRecordButton");
  assert.equal(record.props.accessibilityLabel, "Record settlement");
  assert.equal(find(form.tree, "settlement-upi-desktop-copy"), undefined);
});

test("#730 Pay via UPI payee line: same words, the ID breaks only before \"@\"", () => {
  const env = loadPeopleSettleForm({ profiles: { "u-rohan": "rohan.verma1990@okaxis" }, width: 320, fontScale: 2 });
  const form = env.open(formProps(env).props);
  const line = find(form.tree, "settlement-payee-upi-line");
  assert.equal(flatten(line.props.style).flexWrap, "wrap");
  const pieces = nodes(line).filter(n => n.type === "Text").map(text);
  assert.deepEqual(pieces.slice(1), ["rohan.verma1990", "@okaxis"]);
  const joined = pieces.join("");
  assert.equal((joined.match(/\u00A0/g) || []).length, 1, "one no-break space after the dot, nothing else added");
  assert.doesNotMatch(joined, /[\u200B-\u200D\u2060\uFEFF\u00AD\n]/, "no invisible characters");
  assert.equal(joined.replace(/\u00A0/g, " "), line.props.accessibilityLabel, "wording unchanged");
  // The label is main's visible wording, character for character.
  assert.equal(line.props.accessibilityLabel, `${pieces[0].replace(/\u00A0$/, " ")}rohan.verma1990@okaxis`);
  assert.doesNotMatch(line.props.accessibilityLabel, /\u00A0/, "the screen reader gets the plain space");
  assert.match(line.props.accessibilityLabel, /^To Rohan.* · rohan\.verma1990@okaxis$/);
});

test("#730 Pay via UPI payee line (web): one Text read as one item, exact wording, <wbr> only before \"@\"", () => {
  for (const upiId of ["rohan.verma1990@okaxis", "maya@okhdfc"]) {
    const env = loadPeopleSettleForm({ profiles: { "u-rohan": upiId }, width: 320, platform: "web" });
    const form = env.open(formProps(env).props);
    const line = find(form.tree, "settlement-payee-upi-line");
    assert.equal(line.type, "Text", "a single Text, not a View of pieces");
    assert.equal(nodes(line).filter(n => n.type === "Text").length, 1, "no nested Text pieces");
    assert.equal(find(form.tree, "settlement-payee-upi-line-part-0"), undefined);
    const expected = env.formatPayeeUpiLine("Rohan Mehta", upiId);
    assert.equal(text(line), expected, "text content is exactly formatPayeeUpiLine");
    assert.match(text(line), /^To Rohan Mehta · /);
    assert.doesNotMatch(text(line), /[ ​-‍⁠﻿­\n]/, "no no-break space or invisible characters");
    const wbr = k => typeof k === "object" && k.type === "wbr";
    const flat = kids(line).map(k => (wbr(k) ? "<wbr>" : k)).join("|");
    assert.equal(kids(line).filter(wbr).length, 1, `${upiId}: one <wbr>`);
    const at = upiId.indexOf("@");
    assert.ok(flat.endsWith(`${upiId.slice(0, at)}|<wbr>|${upiId.slice(at)}`), `${upiId}: <wbr> right before "@" (${flat})`);
    assert.equal(line.props.selectable, undefined, "not selectable, as on main");
    assert.equal(line.props.variant, "bodySmall");
    const style = flatten(line.props.style);
    assert.equal(style.color, "#17202A");
    assert.equal(style.opacity, 0.82);
    assert.equal(style.wordBreak, "keep-all", "the <wbr> before \"@\" stays the preferred break");
    assert.equal(style.overflowWrap, "anywhere", "last resort only, so the line never leaves the card");
    assert.equal(style.wordWrap, "anywhere");
  }
});
