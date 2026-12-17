// Quick settle "settle these" button: real amount, never a placeholder.
// Renders QuickSettleSheet with stubbed hooks and the real pure utils.
const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const React = require("react");
const jsxRuntime = require("react/jsx-runtime");

const THEME = {
  dark: false,
  colors: new Proxy({}, { get: (_target, key) => (typeof key === "string" ? `#${key}` : undefined) }),
};

function line(groupId, groupName, signedAmount, currency, kind = "standard") {
  return {
    groupId,
    groupName,
    kind,
    amount: Math.abs(signedAmount),
    currency,
    direction: signedAmount < 0 ? "pay" : "receive",
    signedAmount,
    you: { user_id: "me", participant_id: `me-${groupId}`, amount: signedAmount, currency },
    other: { user_id: "asha", participant_id: `asha-${groupId}`, amount: -signedAmount, currency, full_name: "Asha" },
    originalParts: [],
  };
}

function person(lines) {
  const netsByCurrency = {};
  for (const item of lines) {
    netsByCurrency[item.currency] = (netsByCurrency[item.currency] || 0) + item.signedAmount;
  }
  return { key: "asha", displayName: "Asha", email: null, avatarUrl: null, userId: "asha", lines, netsByCurrency };
}

function loadHarness(peopleQuery) {
  const cache = new Map();
  const state = [];
  const memos = [];
  let stateCursor = 0;
  let memoCursor = 0;
  const mutations = [];

  const reactMock = {
    ...React,
    useState: (initial) => {
      const i = stateCursor++;
      if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
      return [state[i], (value) => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
    },
    useMemo: (fn, deps) => {
      const i = memoCursor++;
      const prev = memos[i];
      if (!prev || !deps || deps.some((d, idx) => !Object.is(d, prev.deps[idx]))) {
        memos[i] = { deps: deps ? [...deps] : undefined, value: fn() };
      }
      return memos[i].value;
    },
    useRef: (initial) => ({ current: initial }),
    useEffect: () => {},
  };

  const stubs = {
    react: reactMock,
    "react/jsx-runtime": jsxRuntime,
    "react-native": {
      Alert: { alert: () => {} },
      Modal: "Modal",
      Platform: { OS: "ios" },
      Pressable: "Pressable",
      ScrollView: "ScrollView",
      StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
      TextInput: "TextInput",
      View: "View",
    },
    "react-native-safe-area-context": { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    "react-native-paper": { ActivityIndicator: "ActivityIndicator", Text: "Text", useTheme: () => THEME },
    "@tanstack/react-query": { useQueryClient: () => ({ invalidateQueries: async () => {} }) },
    "@expo/vector-icons/MaterialCommunityIcons": "MaterialCommunityIcons",
    "@react-native-community/datetimepicker": "DateTimePicker",
    "../contexts/AuthContext": { useAuth: () => ({ user: { id: "me" } }) },
    "../hooks/queryKeys": { queryKeys: { groups: ["groups"] } },
    "../hooks/useProfile": { useProfile: () => ({ data: { preferred_currency: "INR" } }) },
    "../hooks/usePeopleSettlements": { usePeopleSettlements: () => peopleQuery },
    "../hooks/useSettlements": {
      useCreateSettlement: () => ({ mutate: async () => ({}) }),
      useCreateSettlements: () => ({
        mutate: async (rows) => {
          mutations.push(rows);
          return rows.map((row, i) => ({ id: `s${i}`, group_id: row.group_id }));
        },
      }),
      useDeleteSettlement: () => ({ mutate: async () => ({}) }),
    },
    "../hooks/useTransactions": {
      useCreateTransaction: () => ({ mutate: async () => ({}) }),
      useDeleteTransaction: () => ({ mutate: async () => ({}) }),
    },
    "../utils/directGroup": { createOrGetDirectGroup: async () => ({}) },
    "../utils/posthogAnalytics": { captureIdentifiedAnalyticsEvent: () => {} },
    "../utils/posthogEvents": { ANALYTICS_EVENTS: new Proxy({}, { get: (_t, key) => key }) },
    "../utils/shareSettleDraft": { shareSettleDraft: async () => {} },
    "../utils/errorMessages": { getUserFriendlyErrorMessage: (err) => String(err) },
    "../utils/settlementMembership": {
      isSettlementMembershipError: () => false,
      hasActiveSettlementMembership: () => true,
    },
  };

  function resolveFile(from, id) {
    const base = path.resolve(path.dirname(from), id);
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
      if (existsSync(candidate)) return candidate;
    }
    throw new Error(`cannot resolve ${id} from ${from}`);
  }

  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const code = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    const localRequire = (id) => {
      if (id in stubs) return stubs[id];
      if (id.startsWith(".")) return load(resolveFile(filename, id));
      return require(id);
    };
    new Function("require", "module", "exports", code)(localRequire, module, module.exports);
    return module.exports;
  }

  const { QuickSettleSheet } = load(path.join(__dirname, "QuickSettleSheet.tsx"));
  const props = { visible: true, source: "home_header", onDismiss: () => {} };
  const render = () => {
    stateCursor = 0;
    memoCursor = 0;
    return QuickSettleSheet(props);
  };
  return { render, mutations };
}

function walk(node, visit) {
  if (node == null || typeof node === "boolean") return;
  if (Array.isArray(node)) {
    node.forEach((child) => walk(child, visit));
    return;
  }
  if (typeof node !== "object") return;
  visit(node);
  walk(node.props?.children, visit);
}

function byTestId(tree, testID) {
  let found = null;
  walk(tree, (node) => {
    if (node.props?.testID === testID) found = node;
  });
  assert.ok(found, `missing ${testID}`);
  return found;
}

function text(node) {
  const parts = [];
  const collect = (value) => {
    if (value == null || typeof value === "boolean") return;
    if (Array.isArray(value)) return value.forEach(collect);
    if (typeof value === "string" || typeof value === "number") return parts.push(String(value));
    collect(value.props?.children);
  };
  collect(node);
  return parts.join("");
}

// 1 USD = 85 INR, so $40 is ₹3,400.
const BOOK = { usdRates: { USD: 1, INR: 85 }, overrides: {} };

function openOffer(asha, rateBook = BOOK) {
  const harness = loadHarness({
    people: [asha],
    isLoading: false,
    preferredCurrency: "INR",
    rateBook,
  });
  byTestId(harness.render(), "quick-settle-person-asha").props.onPress();
  const tree = harness.render();
  return { ...harness, tree, button: byTestId(tree, "quick-settle-these") };
}

function findTestId(tree, testID) {
  let found = null;
  walk(tree, (node) => {
    if (node.props?.testID === testID) found = node;
  });
  return found;
}

test("Quick settle: two currencies show the single converted amount, not a placeholder", async () => {
  const asha = person([line("goa", "Goa trip", 1000, "INR"), line("nyc", "NYC", 40, "USD")]);
  const { tree, button, mutations } = openOffer(asha);
  const label = text(button);
  assert.equal(label, "Record ₹4,400");
  assert.ok(!label.includes("1,250"), label);

  // The converted figure is explained with the Settle tab's own breakdown text.
  const breakdown = text(byTestId(tree, "quick-settle-breakdown"));
  assert.equal(breakdown, "from ₹1,000 + $40");
  assert.equal(button.props.accessibilityRole, "button");
  assert.equal(button.props.accessibilityLabel, `Record ₹4,400, ${breakdown}`);

  // Tapping still records one row per line, in its own currency, at the real amount.
  await button.props.onPress();
  assert.equal(mutations.length, 1);
  assert.deepEqual(
    mutations[0].map((row) => [row.group_id, row.amount, row.currency, row.direction, row.from_participant_id, row.to_participant_id]),
    [
      ["goa", 1000, "INR", "receive", "asha-goa", "me-goa"],
      ["nyc", 40, "USD", "receive", "asha-nyc", "me-nyc"],
    ],
  );
});

test("Quick settle: single currency says 'Record ₹X' with no breakdown line", async () => {
  const asha = person([line("goa", "Goa trip", 1600, "INR"), line("flat", "Flat 4B", -350, "INR")]);
  const { tree, button, mutations } = openOffer(asha);
  assert.equal(text(button), "Record ₹1,250");
  assert.equal(findTestId(tree, "quick-settle-breakdown"), null);
  assert.equal(button.props.accessibilityRole, "button");
  assert.equal(button.props.accessibilityLabel, "Record ₹1,250");

  await button.props.onPress();
  assert.deepEqual(
    mutations[0].map((row) => [row.group_id, row.amount, row.currency, row.direction]),
    [["goa", 1600, "INR", "receive"], ["flat", 350, "INR", "pay"]],
  );
});

test("Quick settle: no rate for a currency shows no amount and no breakdown", () => {
  const asha = person([line("goa", "Goa trip", 1000, "INR"), line("nyc", "NYC", 40, "USD")]);
  const { tree, button } = openOffer(asha, { usdRates: { USD: 1 }, overrides: {} });
  const label = text(button);
  assert.equal(label, "Settle these");
  assert.ok(!/\d/.test(label), label);
  assert.equal(findTestId(tree, "quick-settle-breakdown"), null);
  assert.equal(button.props.accessibilityRole, "button");
  assert.equal(button.props.accessibilityLabel, "Settle these");
});

test("Quick settle: a direct balance is left out of the button amount and breakdown", async () => {
  const asha = person([
    line("goa", "Goa trip", 1000, "INR"),
    line("nyc", "NYC", 40, "USD"),
    line("direct", "Asha", 500, "INR", "direct"),
  ]);
  const { tree, button, mutations } = openOffer(asha);
  assert.equal(text(button), "Record ₹4,400");
  assert.equal(text(byTestId(tree, "quick-settle-breakdown")), "from ₹1,000 + $40");

  await button.props.onPress();
  assert.deepEqual(
    mutations[0].map((row) => [row.group_id, row.amount, row.currency]),
    [["goa", 1000, "INR"], ["nyc", 40, "USD"]],
  );
});

test("Quick settle: opposite directions show a minus in the breakdown, rows and amount unchanged", async () => {
  // Asha owes you ₹5,000; you owe Asha $40 (₹3,400). Net: Asha owes you ₹1,600.
  const asha = person([line("goa", "Goa trip", 5000, "INR"), line("nyc", "NYC", -40, "USD")]);
  const { tree, button, mutations } = openOffer(asha);
  assert.equal(text(button), "Record ₹1,600");
  const breakdown = text(byTestId(tree, "quick-settle-breakdown"));
  assert.equal(breakdown, "from ₹5,000 − $40");
  assert.ok(!breakdown.includes("+"), breakdown);
  assert.equal(button.props.accessibilityLabel, `Record ₹1,600, ${breakdown}`);

  await button.props.onPress();
  assert.deepEqual(
    mutations[0].map((row) => [row.group_id, row.amount, row.currency, row.direction]),
    [["goa", 5000, "INR", "receive"], ["nyc", 40, "USD", "pay"]],
  );
});

test("Quick settle: breakdown matches the row format (no .00 on whole amounts, decimals kept)", () => {
  const asha = person([line("goa", "Goa trip", 1000, "INR"), line("nyc", "NYC", 40.5, "USD")]);
  const { tree, button } = openOffer(asha);
  assert.equal(text(byTestId(tree, "quick-settle-breakdown")), "from ₹1,000 + $40.50");
  assert.equal(button.props.accessibilityLabel, `${text(button)}, from ₹1,000 + $40.50`);
});

test("usePeopleSettlements adds rateBook without changing how Settle tab headlines are built", () => {
  const source = readFileSync(path.join(__dirname, "../hooks/usePeopleSettlements.ts"), "utf8");
  assert.match(
    source,
    /headline:\s*personSettlementHeadline\(\s*person,\s*currency\.preferredCurrency,\s*currency\.rateBook\s*\)/,
  );
  assert.match(source, /\n\s*preferredCurrency:\s*currency\.preferredCurrency,/);
  assert.match(source, /\n\s*rateBook:\s*currency\.rateBook,/);
});
