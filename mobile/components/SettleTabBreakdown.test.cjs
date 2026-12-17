// Settle tab "from …" breakdown line: signs relative to the headline and the
// row amount format. Renders PeopleSettlementsList with real headline utils.
const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const jsxRuntime = require("react/jsx-runtime");
const React = require("react");

const THEME = {
  dark: false,
  colors: new Proxy({}, { get: (_target, key) => (typeof key === "string" ? `#${key}` : undefined) }),
};

// 1 USD = 85 INR.
const BOOK = { usdRates: { USD: 1, INR: 85 }, overrides: {} };

function loader() {
  const cache = new Map();
  const stubs = {
    react: React,
    "react/jsx-runtime": jsxRuntime,
    "react-native": {
      Platform: { OS: "ios" },
      Pressable: "Pressable",
      StyleSheet: { create: (styles) => styles },
      View: "View",
    },
    "react-native-paper": {
      Button: "Button",
      Surface: "Surface",
      Text: "Text",
      TouchableRipple: "TouchableRipple",
      useTheme: () => THEME,
    },
    "../hooks/usePeopleSettlements": {},
    "./PersonAvatar": { PersonAvatar: "PersonAvatar" },
    "./settlementMembership": { hasActiveSettlementMembership: () => true },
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
  return load;
}

const load = loader();
const { PeopleSettlementsList } = load(path.join(__dirname, "PeopleSettlementsList.tsx"));
const { personSettlementHeadline } = load(path.join(__dirname, "../utils/peopleSettlements.ts"));

function line(groupId, signedAmount, currency) {
  return {
    groupId,
    groupName: groupId,
    kind: "standard",
    amount: Math.abs(signedAmount),
    currency,
    direction: signedAmount < 0 ? "pay" : "receive",
    signedAmount,
    you: { user_id: "me", participant_id: `me-${groupId}`, amount: signedAmount, currency },
    other: { user_id: "asha", participant_id: `asha-${groupId}`, amount: -signedAmount, currency },
    originalParts: [],
  };
}

function personView(lines) {
  const netsByCurrency = {};
  for (const item of lines) {
    netsByCurrency[item.currency] = (netsByCurrency[item.currency] || 0) + item.signedAmount;
  }
  const person = { key: "asha", displayName: "Asha", email: null, avatarUrl: null, userId: "asha", lines, netsByCurrency };
  return { ...person, headline: personSettlementHeadline(person, "INR", BOOK) };
}

// Expand function components so their output can be searched.
function render(node) {
  if (node == null || typeof node === "boolean") return node;
  if (Array.isArray(node)) return node.map(render);
  if (typeof node !== "object") return node;
  if (typeof node.type === "function") return render(node.type(node.props));
  return { ...node, props: { ...node.props, children: render(node.props?.children) } };
}

function texts(tree) {
  const out = [];
  const walk = (node) => {
    if (node == null || typeof node === "boolean") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== "object") return;
    if (node.type === "Text") {
      const parts = [];
      const collect = (value) => {
        if (value == null || typeof value === "boolean") return;
        if (Array.isArray(value)) return value.forEach(collect);
        if (typeof value === "string" || typeof value === "number") return parts.push(String(value));
        collect(value.props?.children);
      };
      collect(node.props.children);
      out.push(parts.join(""));
    }
    walk(node.props?.children);
  };
  walk(tree);
  return out;
}

function settleTabTexts(lines) {
  const view = personView(lines);
  const tree = render(React.createElement(PeopleSettlementsList, {
    people: [view],
    confirmingPerson: null,
    onSettlePerson: () => {},
    onConfirmPerson: () => {},
    onCancelPerson: () => {},
  }));
  return { view, all: texts(tree) };
}

test("Settle tab: same-direction currencies join with + and whole amounts drop .00", () => {
  const { view, all } = settleTabTexts([line("goa", 2000, "INR"), line("nyc", 40, "USD")]);
  assert.equal(view.headline.headline, "₹5,400");
  assert.ok(all.includes("from ₹2,000 + $40"), JSON.stringify(all));
});

test("Settle tab: opposite directions show a minus, headline amount unchanged", () => {
  const { view, all } = settleTabTexts([line("goa", 5000, "INR"), line("nyc", -40, "USD")]);
  assert.equal(view.headline.verb, "receive");
  assert.equal(view.headline.headline, "₹1,600");
  assert.ok(all.includes("from ₹5,000 − $40"), JSON.stringify(all));
  assert.ok(!all.some((value) => value.startsWith("from") && value.includes("+")), JSON.stringify(all));
});

test("Settle tab: real decimals are kept in the breakdown", () => {
  const { all } = settleTabTexts([line("goa", 2000, "INR"), line("nyc", 40.5, "USD")]);
  assert.ok(all.includes("from ₹2,000 + $40.50"), JSON.stringify(all));
});

test("Settle tab: one currency has no breakdown line", () => {
  const { view, all } = settleTabTexts([line("goa", 1600, "INR"), line("flat", -350, "INR")]);
  assert.equal(view.headline.breakdown, "");
  assert.ok(!all.some((value) => value.startsWith("from")), JSON.stringify(all));
});
