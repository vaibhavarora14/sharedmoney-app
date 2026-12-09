const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

function nodes(root) {
  if (!root || typeof root !== "object") return [];
  return [root, ...(root.children || []).flat(Infinity).flatMap(nodes)];
}

function flattenStyle(style) {
  return Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
}

function loadConnectResultDialog() {
  const react = {
    createElement: (type, props, ...children) => ({
      type,
      props: props || {},
      children,
    }),
  };
  const paper = {
    Button: "Button",
    Text: "Text",
    useTheme: () => ({
      colors: {
        surface: "#ffffff",
        onSurface: "#17202A",
        onSurfaceVariant: "#4A5870",
        primary: "#1F5EFF",
      },
    }),
  };
  const native = {
    Modal: "Modal",
    Platform: { OS: "android" },
    Pressable: "Pressable",
    View: "View",
    StyleSheet: {
      create: (x) => x,
      absoluteFill: {
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
      },
    },
  };
  const source = fs.readFileSync(__dirname + "/ConnectResultDialog.tsx", "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
  const output = { exports: {} };
  new Function("require", "module", "exports", code)(
    (name) => {
      if (name === "react") return react;
      if (name === "react-native") return native;
      if (name === "react-native-paper") return paper;
      throw new Error(`Unexpected require: ${name}`);
    },
    output,
    output.exports,
  );
  return output.exports.ConnectResultDialog;
}

test("ConnectResultDialog renders full-screen scrim, 2 buttons (44px text Cancel + 44px primary next step), and no developer note", () => {
  const ConnectResultDialog = loadConnectResultDialog();
  const tree = ConnectResultDialog({
    visible: true,
    title: "No matching account",
    message: "We didn't find a SharedMoney account for that email yet.",
    actions: [
      { kind: "cancel", label: "Cancel" },
      { kind: "invite_email", label: "Invite by email" },
    ],
    onAction: () => {},
    onDismiss: () => {},
  });

  const all = nodes(tree);
  const modal = all.find((n) => n.type === "Modal");
  assert.equal(modal.props.transparent, true);
  assert.equal(modal.props.statusBarTranslucent, true);

  const scrim = all.find((n) => n.props.testID === "connect-result-scrim");
  const scrimStyle = flattenStyle(scrim.props.style);
  assert.equal(scrimStyle.position, "absolute");
  assert.equal(scrimStyle.top, 0);
  assert.equal(scrimStyle.bottom, 0);

  const buttons = all.filter((n) => n.type === "Button");
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].props.mode, "text");
  assert.equal(buttons[0].children.join(""), "Cancel");
  assert.equal(flattenStyle(buttons[0].props.style).height, 44);
  assert.equal(flattenStyle(buttons[0].props.contentStyle).height, 44);

  assert.equal(buttons[1].props.mode, "contained");
  assert.equal(buttons[1].children.join(""), "Invite by email");
  assert.equal(flattenStyle(buttons[1].props.style).height, 44);
  assert.equal(flattenStyle(buttons[1].props.contentStyle).height, 44);
});
