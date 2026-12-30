const assert = require("node:assert/strict");
const { readFileSync, existsSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");
const React = require("react");

function nodes(tree) {
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}

function byId(tree, id) {
  const node = nodes(tree).find((node) => node.props?.testID === id);
  assert.ok(node, `Expected ${id}`);
  return node;
}

function loadScreen(overrides = {}) {
  const state = [];
  let cursor = 0;
  const theme = {
    colors: {
      background: "#fff",
      surface: "#fff",
      surfaceVariant: "#eee",
      onSurface: "#111",
      onSurfaceVariant: "#666",
      primary: "#1F5EFF",
      error: "#B00",
      outline: "#ccc",
    },
    fonts: { labelLarge: { lineHeight: 16 } },
  };
  const paper = Object.fromEntries(
    ["Appbar", "Button", "Icon", "List", "Portal", "Surface", "Text", "TextInput"].map((name) => [name, name]),
  );
  paper.Appbar = { Header: "Header", BackAction: "Back", Content: "Content" };
  paper.List = { Item: "List.Item", Icon: "List.Icon" };
  paper.Portal = Object.assign(function Portal({ children }) {
    return React.createElement("Portal", null, children);
  }, { Host: "Portal.Host" });
  paper.Modal = "PaperModal";
  paper.useTheme = () => theme;
  paper.TextInput = "TextInput";
  paper.Button = "Button";
  paper.Surface = "Surface";
  paper.Text = "Text";
  paper.Icon = "Icon";

  const directory = {
    isLoading: true,
    isError: false,
    data: [],
    refetch: () => {},
    ...overrides.directory,
  };
  const sessionQuery = {
    isPending: !!overrides.token,
    isError: false,
    data: overrides.session ?? null,
    refetch: () => {},
    ...overrides.sessionQuery,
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
          useEffect: () => {},
          useState: (initial) => {
            const index = cursor++;
            if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
            return [state[index], (value) => {
              state[index] = typeof value === "function" ? value(state[index]) : value;
            }];
          },
          useMemo: (fn) => fn(),
        };
      }
      if (id === "react-native") {
        return {
          useWindowDimensions: () => ({ width: 320, fontScale: 1 }),
          ActivityIndicator: "ActivityIndicator",
          View: "View",
          ScrollView: "ScrollView",
          Modal: "Modal",
          Pressable: "Pressable",
          KeyboardAvoidingView: "KeyboardAvoidingView",
          Platform: { OS: overrides.platform ?? "web" },
          Share: { share: async () => {} },
          StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
        };
      }
      if (id === "react-native-paper") return paper;
      if (id === "react-native-safe-area-context") {
        return { SafeAreaView: "SafeAreaView" };
      }
      if (id === "@tanstack/react-query") {
        return {
          useQuery: overrides.useQuery ?? (() => sessionQuery),
          useQueryClient: () => overrides.queryClient ?? ({ getQueryState: () => undefined, cancelQueries: async () => {}, setQueryData: () => {} }),
        };
      }
      if (id === "../contexts/AuthContext") return { useAuth: () => ({ user: { id: "me" } }) };
      if (id === "../hooks/useProfile") return { useProfile: () => ({ data: { full_name: "Alex", preferred_currency: "USD" } }) };
      if (id === "../hooks/useBillSplit") {
        class BillSplitNetworkError extends Error {
          constructor(message = "You're offline") {
            super(message);
            this.name = "BillSplitNetworkError";
          }
        }
        return {
          BillSplitNetworkError,
          useBillSplitPeople: () => directory,
          createBillSplit: async () => "a".repeat(64),
          readBillSplit: overrides.readBillSplit ?? (async () => null),
          confirmBillSplit: async () => null,
        };
      }
      if (id === "../utils/networkErrors") {
        return {
          isBenignConnectivityError: (error) =>
            Boolean(
              error &&
                (error.name === "BillSplitNetworkError" ||
                  /network|offline|Failed to fetch/i.test(String(error.message ?? ""))),
            ),
        };
      }
      if (id === "../components/Skeleton") {
        return { Skeleton: "Skeleton", SkeletonGroup: "SkeletonGroup" };
      }
      if (id === "../components/SplitAmongEditor") {
        return {
          SplitAmongEditor: (props) =>
            React.createElement("SplitAmongEditor", {
              ...props,
              testID: "split-among-editor",
              children: null,
            }),
        };
      }
      if (id === "../constants/layout") return { WEB_MAX_WIDTH: 720 };
      if (id === "../utils/billSplit") {
        return {
          allocateBillSplit: () => [500, 500],
          billAmountMinor: (text) => (text ? Math.round(Number(text) * 100) : null),
          billSplitUrl: (token) => `https://sharedmoney.app/split/${token}`,
          formatBillAmount: (minor, currency) => `${currency} ${(minor / 100).toFixed(2)}`,
        };
      }
      if (id === "../utils/currency") {
        return {
          CURRENCIES: [
            { code: "USD", symbol: "$", name: "US Dollar" },
            { code: "EUR", symbol: "€", name: "Euro" },
            { code: "INR", symbol: "₹", name: "Indian Rupee" },
          ],
          formatCurrency: (amount, currency) => {
            const symbol = currency === "EUR" ? "€" : currency === "INR" ? "₹" : "$";
            return `${symbol}${Number(amount).toFixed(2)}`;
          },
          getCurrencyName: (code) => code,
          getDefaultCurrency: () => "USD",
          getLocaleCurrencyCode: () => "USD",
        };
      }
      if (id === "../utils/peoplePicker") {
        return {
          existingPersonLabel: (person) => person.full_name || person.email,
          filterAndSortExistingPeople: (people) => people,
        };
      }
      if (id === "../utils/recentBillSplits") {
        return {
          rememberRecentBillSplit: async () => [],
          readLastBillSplitCurrency: async () => null,
          writeLastBillSplitCurrency: async () => {},
        };
      }
      if (id === "../utils/splits") {
        return {
          distributeRemaining: (amounts) => amounts,
          sanitizeAmountInput: (text) => text,
        };
      }
      if (id.startsWith(".")) {
        const resolved = path.resolve(path.dirname(filename), id.endsWith(".ts") || id.endsWith(".tsx") ? id : `${id}.ts`);
        try {
          return load(resolved);
        } catch {
          return load(`${resolved}x`);
        }
      }
      return require(id);
    };
    new Function("require", "module", "exports", code)(localRequire, module, module.exports);
    return module.exports;
  }

  const screenModule = load(path.join(__dirname, "SplitBillScreen.tsx"));
  const { SplitBillScreen, billLinkGoHomeLabel } = screenModule;
  return {
    billLinkGoHomeLabel,
    sessionQuery,
    render(token) {
      cursor = 0;
      return SplitBillScreen({
        token,
        onDismiss: () => {},
        forceStatus: overrides.forceStatus,
        presentation: overrides.presentation,
      });
    },
    openModeMenu(tree) {
      const editor = nodes(tree).find((node) => node.type === "SplitAmongEditor");
      assert.ok(editor, "expected SplitAmongEditor");
      return editor;
    },
  };
}

function expandScreen(tree, depth = 0) {
  // Shallow harness: invoke nested form/detail/skeleton function components.
  if (!tree || depth > 6) return [];
  return nodes(tree).flatMap((node) => {
    if (typeof node.type === "function" && node.type.name && node.type.name !== "SplitAmongEditor") {
      try {
        const rendered = node.type(node.props || {});
        return [node, ...expandScreen(rendered, depth + 1)];
      } catch {
        return [node];
      }
    }
    return [node];
  });
}

test("split bill modal hosts a Portal layer so the mode menu can paint above it", () => {
  const tree = loadScreen({ directory: { isLoading: false } }).render();
  const host = nodes(tree).find((node) => node.type === "Portal.Host");
  assert.ok(host, "SplitBillScreen must wrap content in Portal.Host for in-modal menus");
  assert.equal(nodes(tree).some((node) => node.type === "Modal"), true);
});

test("the list entry opens only Recent bills, never a new confirmation form", () => {
  const tree = expandScreen(loadScreen({ directory: { isLoading: false } }).render());
  assert.ok(tree.some(n => n.type?.name === "RecentOnly"));
  assert.equal(tree.some(n => n.props?.testID === "split-bill-create"), false);
  assert.equal(tree.some(n => n.type === "TextInput"), false);
});

test("bill details loading uses a same-size skeleton instead of a spinner", () => {
  const tree = expandScreen(loadScreen({
    token: "a".repeat(64),
    sessionQuery: { isPending: true, data: null },
  }).render("a".repeat(64)));
  assert.equal(tree.some((node) => node.type === "ActivityIndicator"), false);
  assert.ok(tree.find((node) => node.props?.testID === "split-bill-details-skeleton"));
});

test("dead bill link shows locked copy and Go to Home on native, not Retry", () => {
  const tree = expandScreen(loadScreen({
    token: "a".repeat(64),
    sessionQuery: { isPending: false, isError: false, data: null },
  }).render("a".repeat(64)));
  const panel = tree.find((node) => node.props?.testID === "bill-link-unavailable");
  assert.ok(panel, "expected bill-link-unavailable");
  const text = tree
    .map((node) => (typeof node.props?.children === "string" ? node.props.children : ""))
    .join(" ");
  assert.match(text, /This bill link isn’t working/);
  assert.match(text, /expired or been removed/);
  const goHome = tree.find((node) => node.props?.testID === "bill-link-go-home");
  assert.ok(goHome);
  // Harness defaults Platform.OS to web → “Go to SharedMoney”; native uses “Go to Home”.
  assert.equal(goHome.props.accessibilityLabel, "Go to SharedMoney");
  assert.match(text, /Go to SharedMoney/);
  assert.equal(tree.some((node) => node.props?.testID === "bill-link-retry"), false);
  assert.doesNotMatch(text, /invalid/);
  assert.doesNotMatch(text, /stack/i);
});

test("billLinkGoHomeLabel is Go to Home on native and Go to SharedMoney on web", () => {
  const { billLinkGoHomeLabel } = loadScreen({ directory: { isLoading: false } });
  assert.equal(billLinkGoHomeLabel("ios"), "Go to Home");
  assert.equal(billLinkGoHomeLabel("android"), "Go to Home");
  assert.equal(billLinkGoHomeLabel("web"), "Go to SharedMoney");
});

test("dead/offline forceStatus uses One-time bill header", () => {
  const tree = expandScreen(loadScreen({
    token: "a".repeat(64),
    forceStatus: "dead",
    presentation: "root",
  }).render("a".repeat(64)));
  const header = tree.find((node) => node.props?.testID === "split-bill-header-title");
  assert.ok(header, "expected split-bill-header-title");
  assert.equal(header.props.title.props.children, "One-time bill");
  assert.equal(header.props.title.props.adjustsFontSizeToFit, true);
  const back = tree.find(n => n.props.testID === "split-bill-back");
  assert.deepEqual(back.props.style[0], { width: 44, height: 44 });
});

test("offline bill link shows You’re offline with Retry", () => {
  const tree = expandScreen(loadScreen({
    token: "a".repeat(64),
    sessionQuery: {
      isPending: false,
      isError: true,
      error: { name: "BillSplitNetworkError", message: "You're offline" },
      data: null,
      refetch: () => {},
    },
  }).render("a".repeat(64)));
  assert.ok(tree.find((node) => node.props?.testID === "bill-link-offline"));
  assert.ok(tree.find((node) => node.props?.testID === "bill-link-retry"));
  const text = tree
    .map((node) => (typeof node.props?.children === "string" ? node.props.children : ""))
    .join(" ");
  assert.match(text, /You’re offline|You're offline/);
});

for (const platform of ["web", "ios", "android"]) {
  test(`#761 retry stays in place while pending, ignores a second tap, and recovers on ${platform}`,
    () => checkRetry(platform));
}

async function checkRetry(platform) {
  const token = "a".repeat(64);
  let finish;
  let requests = 0;
  const app = loadScreen({ token, platform, sessionQuery: {
    isError: true, isPending: false, error: { name: "BillSplitNetworkError" },
    refetch: () => new Promise(resolve => { requests++; finish = resolve; }),
  } });
  const render = () => expandScreen(app.render(token));
  const retry = tree => tree.find(n => n.props.testID === "bill-link-retry");
  const button = retry(render());
  const request = button.props.onPress();
  await button.props.onPress();
  assert.equal(requests, 1);
  Object.assign(app.sessionQuery, { isError: false, isPending: true, error: null });
  const pending = render();
  assert.ok(pending.some(n => n.props.testID === "bill-link-offline"));
  const busy = retry(pending).props;
  assert.deepEqual(busy.accessibilityState, { busy: true, disabled: true });
  if (platform === "web") {
    // The browser blurs a disabled HTML button even if the same node stays mounted.
    const { renderToStaticMarkup } = require("react-dom/server");
    const { Pressable } = require("react-native-web");
    const html = renderToStaticMarkup(React.createElement(Pressable, busy, null));
    assert.doesNotMatch(html, / disabled=/, "Retry must keep keyboard focus during the read");
    assert.match(html, /tabindex="0"/);
    assert.match(html, /aria-busy="true"/);
    assert.equal(busy.onPress, undefined);
  } else {
    assert.equal(busy.disabled, true);
  }
  assert.equal(retry(pending).props.accessibilityLabel, "Retrying");
  assert.ok(pending.some(n => n.type === "ActivityIndicator"));
  Object.assign(app.sessionQuery, { isError: true, isPending: false, error: { name: "BillSplitNetworkError" } });
  finish();
  await request;
  assert.equal(retry(render()).props.disabled, false);
  const again = retry(render()).props.onPress();
  Object.assign(app.sessionQuery, { isError: false, data: { amount_minor: 400, currency: "USD", participants: [] } });
  finish();
  await again;
  const recovered = render();
  assert.equal(retry(recovered), undefined);
  assert.ok(recovered.some(n => n.props.testID === "split-bill-share-link"));
}

test("#761 other failures have the generic message, never the error or expired-link action", () => {
  const tree = expandScreen(loadScreen({ sessionQuery: { isError: true, error: new Error("raw error") } }).render("token"));
  assert.ok(tree.some(n => n.props.testID === "bill-link-load-error"));
  assert.ok(tree.some(n => n.props.testID === "bill-link-retry"));
  assert.ok(tree.some(n => n.props.children === "Couldn’t load this bill"));
  assert.ok(tree.some(n => n.props.children === "Something went wrong loading this link. Try again."));
  assert.ok(!tree.some(n => n.props.testID === "bill-link-go-home" || n.props.children === "raw error"));
});

test("#761 an offline initial read and retry settle before reconnection", async () => {
  const { QueryClient, QueryObserver, onlineManager } = require("@tanstack/react-query");
  const client = new QueryClient();
  const initial = onlineManager.isOnline();
  let observer;
  let reads = 0;
  const token = "b".repeat(64);
  const app = loadScreen({
    token, queryClient: client,
    useQuery(options) {
      if (!observer) observer = new QueryObserver(client, options);
      else observer.setOptions(options);
      return observer.getCurrentResult();
    },
    readBillSplit: async () => {
      reads++;
      if (!onlineManager.isOnline()) throw new TypeError("Failed to fetch");
      return { amount_minor: 400, currency: "USD", participants: [] };
    },
  });
  const render = () => expandScreen(app.render(token));
  const retry = () => render().find(n => n.props.testID === "bill-link-retry");
  try {
    onlineManager.setOnline(false);
    render();
    const first = observer.refetch();
    assert.equal(observer.getCurrentResult().isPaused, false);
    await first;
    assert.ok(render().some(n => n.props.testID === "bill-link-offline"));
    const second = retry().props.onPress();
    assert.equal(observer.getCurrentResult().isPaused, false);
    await second;
    assert.equal(reads, 2);
    assert.equal(retry().props.disabled, false);
    onlineManager.setOnline(true);
    await retry().props.onPress();
    assert.ok(render().some(n => n.props.testID === "split-bill-share-link"));
    assert.equal(reads, 3);
    assert.equal(observer.options.networkMode, "online");
  } finally {
    observer?.destroy();
    client.clear();
    onlineManager.setOnline(initial);
  }
});
