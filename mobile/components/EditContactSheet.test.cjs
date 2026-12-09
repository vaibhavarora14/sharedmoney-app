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

function loadEditContactSheet({
  insetsBottom = 24,
  insetsTop = 48,
  keyboardHeight = 0,
  keyboardScreenY = null,
  windowHeight = 844,
} = {}) {
  const state = [];
  let cursor = 0;
  const react = {
    Fragment: Symbol("Fragment"),
    createElement: (type, props, ...children) => ({
      type,
      props: props || {},
      children,
    }),
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
    useState: (initial) => {
      const i = cursor++;
      if (!(i in state)) {
        state[i] = typeof initial === "function" ? initial() : initial;
      }
      return [state[i], (val) => {
        state[i] = typeof val === "function" ? val(state[i]) : val;
      }];
    },
  };
  const paper = {
    Button: "Button",
    Text: "Text",
    TextInput: "TextInput",
    useTheme: () => ({
      dark: false,
      colors: {
        surface: "#ffffff",
        background: "#F7F9FC",
        onSurface: "#17202A",
        onSurfaceVariant: "#4A5870",
        outline: "#74859B",
        surfaceVariant: "#EEF2F7",
        error: "#B42318",
      },
    }),
  };
  const native = {
    Modal: "Modal",
    Platform: { OS: "android" },
    Pressable: "Pressable",
    ScrollView: "ScrollView",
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
  const source = fs.readFileSync(__dirname + "/EditContactSheet.tsx", "utf8");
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
      if (name === "react-native-safe-area-context") {
        return {
          useSafeAreaInsets: () => ({
            top: insetsTop,
            bottom: insetsBottom,
            left: 0,
            right: 0,
          }),
        };
      }
      if (name === "../constants/layout") return { WEB_MAX_WIDTH: 800 };
      if (name === "../hooks/useKeyboardOverlap") {
        return {
          useKeyboardOverlap: () => ({
            frame: { height: keyboardHeight, screenY: keyboardScreenY },
            windowHeight,
            restingWindowHeight: windowHeight,
          }),
        };
      }
      if (name === "./CountryCodePicker") {
        return { CountryCodePicker: "CountryCodePicker" };
      }
      if (name === "../utils/addMemberSheetLayout") {
        const tsSource = fs.readFileSync(
          __dirname + "/../utils/addMemberSheetLayout.ts",
          "utf8",
        );
        const compiled = ts.transpileModule(tsSource, {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2020,
            esModuleInterop: true,
          },
        }).outputText;
        const mod = { exports: {} };
        new Function("require", "module", "exports", compiled)(
          () => ({}),
          mod,
          mod.exports,
        );
        return mod.exports;
      }
      if (name === "../utils/countryCodes") {
        return {
          getCountryByCode: () => ({
            code: "IN",
            dialCode: "+91",
            name: "India",
            flag: "🇮🇳",
          }),
          parsePhoneNumber: () => ({ countryCode: "+91", possibleCountries: [], number: "" }),
        };
      }
      if (name === "../utils/emailValidation") {
        return { getOptionalEmailFormatError: () => null };
      }
      if (name === "../utils/phoneValidation") {
        return {
          DEFAULT_PHONE_COUNTRY_CODE: "IN",
          getOptionalPhoneFormatError: () => null,
          normalizePhoneToE164: (p) => p,
        };
      }
      throw new Error(`Unexpected require: ${name}`);
    },
    output,
    output.exports,
  );
  return (props) => {
    cursor = 0;
    return output.exports.EditContactSheet(props);
  };
}

test("EditContactSheet matches mock layout: translucent Modal, full-screen scrim, 56px fields + country box, 1-line helper, and stacked Save over Cancel", () => {
  const render = loadEditContactSheet({ insetsBottom: 24, insetsTop: 40 });
  const tree = render({
    visible: true,
    participant: {
      id: "p-1",
      group_id: "g-1",
      type: "invited",
      full_name: "Meera",
      email: null,
      phone: "+919876543210",
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
    },
    onDismiss: () => {},
    onSubmit: async () => {},
  });

  const all = nodes(tree);
  const modal = all.find((n) => n.type === "Modal");
  assert.equal(modal.props.transparent, true);
  assert.equal(modal.props.statusBarTranslucent, true);

  const overlay = all.find((n) => n.props.testID === "edit-contact-sheet");
  const overlayStyle = flattenStyle(overlay.props.style);
  assert.equal(overlayStyle.flex, 1);
  assert.equal(overlayStyle.justifyContent, "flex-end");

  const backdrop = all.find((n) => n.props.testID === "edit-contact-backdrop");
  const backdropStyle = flattenStyle(backdrop.props.style);
  assert.equal(backdropStyle.position, "absolute");
  assert.equal(backdropStyle.top, 0);
  assert.equal(backdropStyle.bottom, 0);

  const handle = all.find((n) => n.props.testID === "edit-contact-handle");
  assert.ok(handle);

  const helper = all.find((n) => n.props.testID === "edit-contact-helper");
  assert.equal(helper.props.numberOfLines, 1);
  assert.equal(
    helper.children.join(""),
    "Add an email or phone to connect them.",
  );

  // Paper TextInput height 54 + 8px labelPaddingTop - 6px outline top = 56px outline box,
  // matching countryButton height 56 with marginTop 6.
  const nameField = all.find((n) => n.props.testID === "edit-contact-name");
  const emailField = all.find((n) => n.props.testID === "edit-contact-email");
  const phoneField = all.find((n) => n.props.testID === "edit-contact-phone");
  const countryBox = all.find((n) => n.props.testID === "edit-contact-country");
  assert.equal(flattenStyle(nameField.props.style).height, 54);
  assert.equal(flattenStyle(emailField.props.style).height, 54);
  assert.equal(flattenStyle(phoneField.props.style).height, 54);
  const countryStyle = flattenStyle(countryBox.props.style({ pressed: false }));
  assert.equal(countryStyle.height, 56);
  assert.equal(countryStyle.marginTop, 6);

  const buttons = all.filter((n) => n.type === "Button");
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].props.testID, "edit-contact-save");
  assert.equal(buttons[0].props.mode, "contained");
  assert.equal(flattenStyle(buttons[0].props.style).width, "100%");
  assert.equal(flattenStyle(buttons[0].props.style).height, 48);
  assert.equal(flattenStyle(buttons[0].props.contentStyle).height, 48);

  assert.equal(buttons[1].props.testID, "edit-contact-cancel");
  assert.equal(buttons[1].props.mode, "text");
  assert.equal(flattenStyle(buttons[1].props.style).width, "100%");
  assert.equal(flattenStyle(buttons[1].props.style).height, 48);
  assert.equal(flattenStyle(buttons[1].props.style).marginTop, 4);
  assert.equal(flattenStyle(buttons[1].props.contentStyle).height, 48);

  const sheet = overlay.children.flat().find(
    (n) => n && n.type === "View" && n.props.testID !== "edit-contact-backdrop",
  );
  const sheetStyle = flattenStyle(sheet.props.style);
  assert.equal(sheetStyle.marginBottom, 0);
  assert.equal(sheetStyle.paddingBottom, 36);
});

test("EditContactSheet lifts directly above the keyboard without bottom safe-area gap", () => {
  const render = loadEditContactSheet({
    insetsBottom: 24,
    insetsTop: 40,
    keyboardHeight: 300,
    keyboardScreenY: 544,
    windowHeight: 844,
  });
  const tree = render({
    visible: true,
    participant: {
      id: "p-1",
      group_id: "g-1",
      type: "invited",
      full_name: "Meera",
      email: null,
      phone: "+919876543210",
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
    },
    onDismiss: () => {},
    onSubmit: async () => {},
  });
  const overlay = nodes(tree).find((n) => n.props.testID === "edit-contact-sheet");
  const sheet = overlay.children.flat().find(
    (n) => n && n.type === "View" && n.props.testID !== "edit-contact-backdrop",
  );
  const sheetStyle = flattenStyle(sheet.props.style);
  assert.equal(sheetStyle.marginBottom, 300);
  assert.equal(sheetStyle.paddingBottom, 12);
});
