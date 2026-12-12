const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const React = require("react");

const compile = (source) => ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}

// Execute the component with native text measurement and Paper as boundaries.
// Measurement events simulate actual font layout, rather than character counts.
function createSnackbar(summary, os = "ios") {
  let width = 390;
  let fontScale = 1;
  let current;
  let cursor;
  const instances = new Map();
  const announcements = [];
  let dismissals = 0;
  const module = { exports: {} };
  const source = readFileSync(path.join(__dirname, "ExpenseSavedSnackbar.tsx"), "utf8");
  new Function("require", "exports", compile(source))((id) => {
    if (id === "react") return {
      ...React,
      useState(initial) {
        const index = cursor++;
        const state = current;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = typeof value === "function" ? value(state[index]) : value; }];
      },
      useEffect(effect, deps) {
        const index = cursor++;
        if (!current[index] || deps.some((value, i) => value !== current[index][i])) {
          current[index] = deps;
          effect();
        }
      },
    };
    if (id === "react-native") return {
      View: "View", Platform: { OS: os }, StyleSheet: { create: (styles) => styles },
      useWindowDimensions: () => ({ width, fontScale }),
      AccessibilityInfo: { announceForAccessibilityWithOptions: (...args) => announcements.push(args) },
    };
    if (id === "react-native-paper") return {
      Snackbar: "Snackbar", Text: "Text",
      useTheme: () => ({ colors: { inverseOnSurface: "white" }, fonts: { bodyMedium: { lineHeight: 20 } } }),
    };
    if (id === "react-native-safe-area-context") return { useSafeAreaInsets: () => ({ left: 0, right: 0 }) };
    return require(id);
  }, module.exports);
  function renderElement(element) {
    if (!element || typeof element !== "object") return element;
    if (typeof element.type === "function") {
      const key = `${element.type.name}:${element.key}`;
      if (!instances.has(key)) instances.set(key, []);
      current = instances.get(key);
      cursor = 0;
      return renderElement(element.type(element.props));
    }
    return { ...element, props: { ...element.props,
      children: React.Children.toArray(element.props.children).map(renderElement),
    } };
  }
  const render = () => renderElement(React.createElement(module.exports.ExpenseSavedSnackbar, {
    summary, onDismiss: () => dismissals++,
  }));
  function layout(nextWidth = width, nextScale = fontScale) {
    width = nextWidth;
    fontScale = nextScale;
    render().props.onLayout({ nativeEvent: { layout: { width } } });
    return render();
  }
  function measure(fits) {
    for (const node of nodes(render()).filter((node) => node.type === "Text" && node.props.onTextLayout)) {
      const text = node.props.children.join("");
      const lineCount = fits[text] ? 1 : 2;
      if (os === "web") node.props.onLayout({ nativeEvent: { layout: { height: lineCount * 20 * fontScale } } });
      else node.props.onTextLayout({ nativeEvent: { lines: Array.from({ length: lineCount }, () => ({ width: width - 48 })) } });
    }
    return render();
  }
  return { render, layout, measure, announcements, dismissals: () => dismissals };
}
const summary = { named: "Saved · Asha and Dev owe you ₹300 each", aggregate: "Saved · you’re owed ₹600" };
const snackbar = (tree) => nodes(tree).find((node) => node.type === "Snackbar");
const copy = (tree) => nodes(snackbar(tree)).find((node) => node.type === "Text").props.children.join("");

test("equal names fit in one line, announce politely and dismiss after Paper's four-second timeout", () => {
  const ui = createSnackbar(summary);
  assert.equal(snackbar(ui.layout()), undefined);
  const tree = ui.measure({ [summary.named]: true, [summary.aggregate]: true });
  assert.equal(copy(tree), summary.named);
  const toast = snackbar(tree);
  assert.equal(toast.props.visible, true);
  assert.equal(toast.props.duration, 4000);
  assert.equal(toast.props.accessibilityLiveRegion, "polite");
  assert.equal(toast.props.accessibilityLabel, summary.named);
  assert.equal(toast.props.action, undefined);
  assert.equal(nodes(toast).find((node) => node.type === "Text").props.numberOfLines, 1);
  assert.equal(tree.props.pointerEvents, "box-none");
  assert.deepEqual(ui.announcements, [[summary.named, { queue: true }]]);
  ui.render();
  assert.equal(ui.announcements.length, 1);
  toast.props.onDismiss();
  assert.equal(ui.dismissals(), 1);
});

test("narrow widths and larger text use the aggregate without capping font scaling", () => {
  const ui = createSnackbar(summary);
  ui.layout();
  assert.equal(copy(ui.measure({ [summary.named]: true, [summary.aggregate]: true })), summary.named);
  assert.equal(snackbar(ui.layout(320, 1.6)), undefined);
  const tree = ui.measure({ [summary.named]: false, [summary.aggregate]: true });
  assert.equal(copy(tree), summary.aggregate);
  for (const node of nodes(tree).filter((node) => node.type === "Text")) {
    assert.equal(node.props.maxFontSizeMultiplier, undefined);
    assert.equal(node.props.allowFontScaling, undefined);
  }
  const hidden = nodes(tree).find((node) => node.props.accessibilityElementsHidden);
  assert.equal(hidden.props.importantForAccessibility, "no-hide-descendants");
});

test("extreme large text preserves the full accessible aggregate when only Saved fits", () => {
  const ui = createSnackbar(summary);
  ui.layout(280, 3);
  const tree = ui.measure({});
  assert.equal(copy(tree), "Saved");
  assert.equal(snackbar(tree).props.accessibilityLabel, summary.aggregate);
});

test("unequal amounts use only aggregate and Android relies on the polite live region", () => {
  const ui = createSnackbar({ aggregate: "Saved · you owe ₹601" }, "android");
  ui.layout();
  const tree = ui.measure({ "Saved · you owe ₹601": true });
  assert.equal(copy(tree), "Saved · you owe ₹601");
  assert.deepEqual(ui.announcements, []);
});

test("web layout events also select the compact aggregate", () => {
  const ui = createSnackbar(summary, "web");
  ui.layout();
  assert.equal(copy(ui.measure({ [summary.named]: false, [summary.aggregate]: true })), summary.aggregate);
});

// Exercise the real App handoff expressions without mounting its network hooks.
const appSource = readFileSync(path.join(__dirname, "../App.tsx"), "utf8");
const app = ts.createSourceFile("App.tsx", appSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function prop(component, name) {
  let found;
  function visit(node) {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(app) === component) {
      const attribute = node.attributes.properties.find((value) => value.name?.getText(app) === name);
      if (attribute?.initializer && ts.isJsxExpression(attribute.initializer)) found = attribute.initializer.expression.getText(app);
    }
    ts.forEachChild(node, visit);
  }
  visit(app);
  assert.ok(found, `${component}.${name}`);
  return (scope) => new Function("scope", `with (scope) { ${compile(`const result = (${found});`)} return result; }`)(scope);
}

test("App publishes feedback only on group details, keeps the return route, and clears on dismissal", () => {
  for (const transactionReturnRoute of ["group-details", "settlements"]) {
    const scope = { expenseSavedFeedback: undefined, transactionReturnRoute, selectedGroup: { id: "g" },
      setExpenseSavedFeedback: (value) => { scope.expenseSavedFeedback = value; },
      setCurrentRoute: (value) => { scope.currentRoute = value; },
      setEditingTransaction: (value) => { scope.editingTransaction = value; },
    };
    prop("TransactionFormScreen", "onExpenseSaved")(scope)(summary);
    prop("TransactionFormScreen", "onDismiss")(scope)();
    assert.equal(scope.currentRoute, transactionReturnRoute);
    assert.equal(scope.editingTransaction, null);
    assert.deepEqual(scope.expenseSavedFeedback, transactionReturnRoute === "group-details" ? { groupId: "g", summary } : undefined);
    Object.assign(scope, { transactionFormVisible: false, groupToDisplay: { id: "g" } });
    assert.deepEqual(prop("GroupDetailsScreen", "expenseSavedSummary")(scope), transactionReturnRoute === "group-details" ? summary : null);
    scope.transactionFormVisible = true;
    assert.equal(prop("GroupDetailsScreen", "expenseSavedSummary")(scope), null);
    scope.transactionFormVisible = false;
    scope.groupToDisplay = { id: "other" };
    assert.equal(prop("GroupDetailsScreen", "expenseSavedSummary")(scope), null);
    prop("GroupDetailsScreen", "onExpenseSavedDismiss")(scope)();
    assert.equal(scope.expenseSavedFeedback, null);
  }
});


test("leaving group details clears feedback so it cannot replay on return", () => {
  let cleanup;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(app) === "useEffect" &&
      node.arguments[0]?.getText(app).includes("expenseSavedFeedback?.groupId")) {
      cleanup = node.arguments[0].getText(app);
    }
    ts.forEachChild(node, visit);
  }
  visit(app);
  assert.ok(cleanup);
  const run = new Function("scope", `with (scope) { ${compile(`const effect = (${cleanup});`)} effect(); }`);
  const scope = { currentRoute: "group-details", selectedGroup: { id: "g" },
    expenseSavedFeedback: { groupId: "g", summary },
    setExpenseSavedFeedback: (value) => { scope.expenseSavedFeedback = value; },
  };
  run(scope);
  assert.ok(scope.expenseSavedFeedback);
  scope.currentRoute = "groups";
  run(scope);
  assert.equal(scope.expenseSavedFeedback, null);
  scope.currentRoute = "group-details";
  run(scope);
  assert.equal(scope.expenseSavedFeedback, null);
  scope.expenseSavedFeedback = { groupId: "other", summary };
  run(scope);
  assert.equal(scope.expenseSavedFeedback, null);
});
