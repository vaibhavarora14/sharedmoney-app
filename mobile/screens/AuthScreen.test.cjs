const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const React = require("react");

// Shallow harness in the style of SplitBillScreen.test.cjs (#804 step 3).

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}

function byId(tree, id) {
  const node = nodes(tree).find((node) => node.props?.testID === id);
  assert.ok(node, `Expected ${id}`);
  return node;
}

function textOf(node) {
  return allText(node).split("|").join("");
}

function allText(tree) {
  const out = [];
  const walk = (node) => {
    if (node == null || typeof node === "boolean") return;
    if (typeof node === "string" || typeof node === "number") {
      out.push(String(node));
      return;
    }
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node === "object") walk(node.props?.children);
  };
  walk(tree);
  return out.join("|");
}

function flatStyle(style) {
  return Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function loadScreen(overrides = {}) {
  const state = [];
  let cursor = 0;
  let effectsEnabled = true;
  const alerts = [];
  const analytics = [];
  const calls = { google: 0, apple: 0, guest: 0 };
  const platform = overrides.platform ?? "ios";
  const theme = {
    colors: {
      background: "#fff",
      onBackground: "#111",
      surface: "#fff",
      surfaceVariant: "#eee",
      onSurface: "#111",
      onSurfaceVariant: "#666",
      onSurfaceDisabled: "#999",
      primary: "#1F5EFF",
      error: "#B00",
      outline: "#ccc",
    },
    fonts: { labelLarge: { lineHeight: 16 } },
  };
  const paper = {
    Button: "Button",
    Surface: "Surface",
    Text: "Text",
    TextInput: Object.assign(() => null, { Icon: "TextInput.Icon", Affix: "TextInput.Affix" }),
    ActivityIndicator: "ActivityIndicator",
    useTheme: () => theme,
  };
  const auth = {
    signIn: async () => ({ error: null }),
    signUp: async () => ({ error: null }),
    signInWithGoogle: async () => {
      calls.google++;
      return overrides.googleResult ?? { error: new Error("Failed to sign in with Google") };
    },
    signInWithApple: async () => {
      calls.apple++;
      return { error: null };
    },
    completeAppleSignIn: async () => ({ error: null }),
    signInWithWhatsAppOtp: async () => ({ error: null }),
    signInAnonymously: async () => {
      calls.guest++;
      return overrides.guestResult ?? {
        error: new Error("Could not start a guest session. Try again."),
      };
    },
  };

  const cache = new Map();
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
      if (id === "react") {
        return {
          ...React,
          useRef: (value) => ({ current: value }),
          useEffect: (fn) => {
            if (effectsEnabled) fn();
          },
          useCallback: (fn) => fn,
          useMemo: (fn) => fn(),
          useState: (initial) => {
            const index = cursor++;
            if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
            return [state[index], (value) => {
              state[index] = typeof value === "function" ? value(state[index]) : value;
            }];
          },
        };
      }
      if (id === "react/jsx-runtime") return require("react/jsx-runtime");
      if (id === "react-native") {
        return {
          Alert: { alert: (...args) => alerts.push(args) },
          Image: "Image",
          Keyboard: { dismiss: () => {} },
          KeyboardAvoidingView: "KeyboardAvoidingView",
          Platform: { OS: platform, select: (o) => o[platform] ?? o.default },
          Pressable: "Pressable",
          ScrollView: "ScrollView",
          StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
          TextInput: "RNTextInput",
          useWindowDimensions: () => ({ width: 390, height: 844 }),
          View: "View",
        };
      }
      if (id === "react-native-paper") return paper;
      if (id === "react-native-safe-area-context") return { SafeAreaView: "SafeAreaView" };
      if (id === "expo-apple-authentication") {
        return {
          isAvailableAsync: async () => true,
          signInAsync: async () => ({}),
          AppleAuthenticationButton: "AppleAuthenticationButton",
          AppleAuthenticationButtonType: { CONTINUE: 1 },
          AppleAuthenticationButtonStyle: { BLACK: 2 },
          AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
        };
      }
      if (id === "expo-crypto") return { randomUUID: () => "uuid" };
      if (id === "../components/CountryCodePicker") return { CountryCodePicker: "CountryCodePicker" };
      if (id === "../constants/layout") return { isAuthDesktopWebViewport: () => false };
      if (id === "../contexts/AuthContext") {
        return {
          useAuth: () => auth,
          prefetchAppleAuthNonce: async () => {},
          handleSocialAuthFailure: () => ({ error: null }),
        };
      }
      if (id === "../hooks/useGuestFlags") return { useGuestFlags: () => ({ entryEnabled: true }) };
      if (id === "../utils/appleAuth") {
        return {
          appleSignInRequestFromNonce: () => ({ nonce: "n" }),
          takePreparedAppleNonce: () => null,
        };
      }
      if (id === "../utils/countryCodes") {
        const india = { code: "IN", dialCode: "+91", name: "India" };
        return { countryCodes: [india], getCountryByCode: () => india };
      }
      if (id === "../utils/phoneValidation") {
        return { DEFAULT_PHONE_COUNTRY_CODE: "IN", normalizePhoneToE164: () => null };
      }
      if (id === "../utils/whatsappOtpApi") {
        return { sendWhatsAppOtp: async () => ({}), WhatsAppOtpApiError: class extends Error {} };
      }
      if (id === "../utils/whatsappOtpErrors") return { userMessageForWhatsAppOtpError: () => "" };
      if (id === "../utils/whatsappOtpTelemetry") return { recordWhatsAppOtpFailure: () => {} };
      if (id === "../utils/whatsappOtpLogin") return { isWhatsAppOtpLoginEnabled: () => false };
      if (id === "../utils/authFunnelEvents") return { mapAuthFailureReason: () => "unknown" };
      if (id === "../utils/posthogAnalytics") {
        return {
          captureAnalyticsEvent: (...event) => analytics.push(event),
          captureAuthFailed: () => {},
          captureAuthMethodSelected: () => {},
          captureAuthScreenViewed: () => {},
        };
      }
      if (id === "../utils/webAuthShell") {
        return {
          dismissWebAuthShell: () => {},
          isWebAuthShellActive: () => false,
          WEB_AUTH_SHELL_HEADER_HEIGHT: 100,
          WEB_AUTH_SHELL_LOGO_GAP_PX: 16,
          WEB_AUTH_SHELL_LOGO_PX: 56,
          WEB_AUTH_SHELL_TOP_PX: 40,
        };
      }
      if (id.endsWith(".png")) return 1;
      if (id.startsWith(".")) {
        const resolved = path.resolve(path.dirname(filename), id.endsWith(".ts") || id.endsWith(".tsx") ? id : `${id}.ts`);
        try {
          return load(resolved);
        } catch (error) {
          if (error && error.code !== "ENOENT") throw error;
          return load(`${resolved}x`);
        }
      }
      return require(id);
    };
    new Function("require", "module", "exports", "process", "__DEV__", code)(
      localRequire,
      module,
      module.exports,
      process,
      false,
    );
    return module.exports;
  }

  const { AuthScreen } = load(path.join(__dirname, "AuthScreen.tsx"));

  return {
    alerts,
    analytics,
    calls,
    render() {
      cursor = 0;
      // Guest start needs a Turnstile site key (read at render time).
      const previousSiteKey = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY;
      process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY = "site-key";
      try {
        return AuthScreen({ onToggleMode: () => {}, isSignUp: false });
      } finally {
        effectsEnabled = false;
        if (previousSiteKey === undefined) delete process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY;
        else process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY = previousSiteKey;
      }
    },
  };
}

async function settle(screen) {
  screen.render(); // first render runs effects (Apple availability)
  await flush();
  return screen.render();
}

test("failed Google start: countdown on Google only, Apple and email stay usable", async () => {
  const screen = loadScreen({ platform: "ios" });
  let tree = await settle(screen);
  const google = byId(tree, "auth-google-button");
  assert.equal(textOf(google), "Continue with Google");
  assert.equal(google.props.disabled, false);
  assert.ok(byId(tree, "auth-apple-button-container"), "Apple is offered on iOS");

  const pending = google.props.onPress();
  tree = screen.render();
  // While the start is running, the Google button is disabled.
  assert.equal(byId(tree, "auth-google-button").props.disabled, true);
  await pending;
  tree = screen.render();

  // Existing error message, unchanged.
  assert.equal(screen.alerts.length, 1);
  assert.equal(screen.alerts[0][0], "Google Sign In Failed");
  assert.equal(screen.alerts[0][1], "Failed to sign in with Google");

  const after = byId(tree, "auth-google-button");
  assert.equal(after.props.disabled, true);
  assert.equal(textOf(after), "Try again in 0:01");
  // Same size: style, content and label styles are the normal ones.
  assert.deepEqual(flatStyle(after.props.contentStyle), flatStyle(google.props.contentStyle));
  assert.deepEqual(flatStyle(after.props.style), flatStyle(google.props.style));

  assert.equal(byId(tree, "auth-email-button").props.disabled, false);
  const apple = byId(tree, "auth-apple-button-container");
  assert.equal(apple.props.pointerEvents, "auto");
  assert.notEqual(flatStyle(apple.props.style).opacity, 0.6);

  // No automatic retry: Google was asked once.
  assert.equal(screen.calls.google, 1);
});

test("closing the Google sheet yourself does not start a wait", async () => {
  const screen = loadScreen({ platform: "ios", googleResult: { error: null } });
  let tree = await settle(screen);
  await byId(tree, "auth-google-button").props.onPress();
  tree = screen.render();
  const google = byId(tree, "auth-google-button");
  assert.equal(google.props.disabled, false);
  assert.equal(textOf(google), "Continue with Google");
  assert.equal(screen.alerts.length, 0);
});

test("failed guest start (web): error line and countdown on the guest link only", async () => {
  const screen = loadScreen({ platform: "web" });
  let tree = await settle(screen);
  const guest = byId(tree, "guest-try-without-account");
  assert.match(allText(guest), /Try it without an account/);

  const pending = guest.props.onPress();
  tree = screen.render();
  assert.equal(byId(tree, "guest-try-without-account").props.disabled, true);
  await pending;
  tree = screen.render();

  const error = byId(tree, "guest-start-error");
  assert.equal(textOf(error), "Could not start a guest session. Try again.");
  const after = byId(tree, "guest-try-without-account");
  assert.equal(after.props.disabled, true);
  assert.match(allText(after), /Try again in 0:01/);
  assert.equal(byId(tree, "auth-google-button").props.disabled, false);
  assert.equal(byId(tree, "auth-email-button").props.disabled, false);
  assert.equal(screen.calls.guest, 1);
  const sent = screen.analytics.map(([event, props]) => [event, props?.reason_code]);
  assert.deepEqual(sent.filter(([event]) => event !== "guest_entry_shown"), [
    ["guest_start_tapped", undefined],
    ["guest_start_failed", "GUEST_START_FAILED"],
  ]);
});

const EXISTING_GUEST_MESSAGES = [
  "Guest mode isn't available right now. Sign in to continue.",
  "We couldn't verify this browser. Refresh the page and try again.",
  "Too many guest sessions from this network. Try again later or sign in.",
  "Could not start a guest session. Try again.",
  "Unable to connect. Check your internet connection and try again.",
  "Request timed out. Check your connection and try again.",
];

test("guest start: raw browser check text is never shown, only an existing message", async () => {
  const screen = loadScreen({
    platform: "web",
    guestResult: { error: new Error("Captcha failed to load") },
  });
  let tree = await settle(screen);
  await byId(tree, "guest-try-without-account").props.onPress();
  tree = screen.render();
  const shown = textOf(byId(tree, "guest-start-error"));
  assert.notEqual(shown, "Captcha failed to load");
  assert.ok(EXISTING_GUEST_MESSAGES.includes(shown), `Unexpected guest message: ${shown}`);
});

test("guest start: a tagged browser check failure shows the existing captcha message", async () => {
  const captchaError = Object.assign(new Error("Captcha failed"), { guestStartStage: "captcha" });
  const screen = loadScreen({ platform: "web", guestResult: { error: captchaError } });
  let tree = await settle(screen);
  await byId(tree, "guest-try-without-account").props.onPress();
  tree = screen.render();
  assert.equal(
    textOf(byId(tree, "guest-start-error")),
    "We couldn't verify this browser. Refresh the page and try again.",
  );
});

test("two taps in the same frame start Google, Apple and guest only once", async () => {
  const ios = loadScreen({ platform: "ios", googleResult: { error: null } });
  let tree = await settle(ios);
  const google = byId(tree, "auth-google-button");
  await Promise.all([google.props.onPress(), google.props.onPress()]);
  assert.equal(ios.calls.google, 1);

  const apple = loadScreen({ platform: "ios" });
  tree = await settle(apple);
  const appleButton = nodes(byId(tree, "auth-apple-button-container")).find(
    (node) => node.type === "AppleAuthenticationButton",
  );
  appleButton.props.onPress();
  appleButton.props.onPress();
  await flush();
  assert.equal(apple.calls.apple, 1);

  const web = loadScreen({ platform: "web", guestResult: { error: null } });
  tree = await settle(web);
  const guest = byId(tree, "guest-try-without-account");
  await Promise.all([guest.props.onPress(), guest.props.onPress()]);
  assert.equal(web.calls.guest, 1);
});

test("confirmed shutdown removes only guest entry and keeps the explanation", async () => {
  const screen = loadScreen({ platform: "web", guestResult: {
    error: Object.assign(new Error(), { code: "GUEST_START_UNAVAILABLE", status: 404, confirmedShutdown: true }),
  } });
  await byId(screen.render(), "guest-try-without-account").props.onPress();
  const tree = screen.render();
  assert.equal(nodes(tree).some(n => n.props.testID === "guest-try-without-account"), false);
  assert.equal(textOf(byId(tree, "guest-start-error")), "Guest mode isn't available right now. Sign in to continue.");
  assert.match(allText(tree), /Continue with email/);
});

test("signed-out upgrade response skips the guest countdown", async () => {
  const screen = loadScreen({ platform: "web", guestResult: { error: Object.assign(new Error(), { status: 426 }) } });
  await byId(screen.render(), "guest-try-without-account").props.onPress();
  assert.doesNotMatch(allText(screen.render()), /Try again in/);
});
