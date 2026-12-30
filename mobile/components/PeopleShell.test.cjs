const assert = require('node:assert/strict');
const { readFileSync, existsSync, readdirSync, statSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');

// People shell (redesign slice 4): floating nav, People home, Activity
// placeholder and the flag-off contract in App.tsx. Real components run with
// native views as opaque strings; nested function components are expanded.

const flatten = value => Object.assign({}, ...[value].flat(Infinity).filter(Boolean));
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}
function text(tree) {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  return React.Children.toArray(tree?.props?.children).map(text).join('');
}
const byTestId = (tree, id) => nodes(tree).find(n => n.props?.testID === id);

// Any export of a stubbed module: hooks return {}, components render as their name, the rest are no-ops.
function stubModule() {
  return new Proxy({}, {
    get(_, key) {
      if (key === '__esModule') return true;
      if (typeof key !== 'string') return undefined;
      if (/^use[A-Z]/.test(key)) return () => ({});
      if (/^[A-Z]/.test(key)) return key;
      return () => undefined;
    },
  });
}

function harness({ platform = 'android', width = 393, fontScale = 1, dark = false, extraOverrides = {}, stub = () => false, effects = false } = {}) {
  let stateIndex = 0;
  const state = [];

  const paper = Object.fromEntries(
    ['ActivityIndicator', 'Button', 'Icon', 'IconButton', 'Portal', 'Surface', 'Text', 'TouchableRipple'].map(key => [key, key]),
  );
  Object.assign(paper, {
    MD3LightTheme: { dark: false, colors: {} },
    MD3DarkTheme: { dark: true, colors: {} },
    configureFonts: () => ({}),
    Appbar: { Header: 'Appbar.Header', Content: 'Appbar.Content', BackAction: 'Appbar.BackAction' },
    Avatar: { Text: 'Avatar.Text', Image: 'Avatar.Image' },
    Dialog: Object.assign(function Dialog(props) { return React.createElement('Dialog', props); }, {
      Title: 'Dialog.Title', Content: 'Dialog.Content', Actions: 'Dialog.Actions',
    }),
  });
  const overrides = {
    '../hooks/useGroups': { useGroups: () => ({ data: [] }) },
    '../hooks/usePeopleSettlements': { usePeopleSettlements: () => ({ people: [], isLoading: false, refetch: async () => {} }) },
    '../components/DenseListCard': { DenseListCard: 'DenseListCard' },
    '../components/PersonAvatar': { PersonAvatar: 'PersonAvatar' },
    './CreateGroupScreen': { CreateGroupScreen: 'CreateGroupScreen' },
    // Slice 10: the card's Pay hands off through PeopleSettleForm.
    './SettlementFormScreen': { SettlementFormScreen: 'SettlementFormScreen' },
    '../hooks/useUserProfiles': { useUserProfiles: () => ({ data: new Map(), isLoading: false, error: null }) },
    '../hooks/useSettlements': { useCreateSettlement: () => ({ mutate: async () => {} }) },
    '../contexts/AuthContext': { useAuth: () => ({ user: { id: 'me', email: 'me@example.com' } }) },
    ...extraOverrides,
  };
  const cache = new Map();
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const module = { exports: {} };
    cache.set(filename, module.exports);
    const code = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    }}).outputText;
    new Function('require', 'module', 'exports', code)(id => {
      // effects: run each effect once per render (errors from stubbed data are ignored).
      if (id === 'react') return { ...React, useEffect: effects ? fn => { try { fn(); } catch {} } : () => {}, useMemo: fn => fn(), useRef: v => ({ current: v }), useState: initial => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      }};
      if (id === 'react-native') return {
        Image: 'Image', View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable', Modal: 'Modal', TouchableOpacity: 'TouchableOpacity',
        RefreshControl: 'RefreshControl', FlatList: 'FlatList', ActivityIndicator: 'ActivityIndicator',
        Platform: { OS: platform, select: o => o[platform] ?? o.default },
        useWindowDimensions: () => ({ width, height: 800, fontScale }),
        StyleSheet: { create: x => x, flatten, hairlineWidth: 1 },
      };
      if (id === 'react-native-paper') return paper;
      if (id in overrides) return overrides[id];
      if (stub(id)) return stubModule();
      if (id.startsWith('.')) {
        const resolved = path.resolve(path.dirname(filename), id);
        const hit = [resolved, `${resolved}.tsx`, `${resolved}.ts`].find(candidate => existsSync(candidate) && statSync(candidate).isFile());
        return load(hit || `${resolved}.ts`);
      }
      return require(id);
    }, module, module.exports);
    cache.set(filename, module.exports);
    return module.exports;
  }
  const themeModule = load(path.join(__dirname, '..', 'theme.ts'));
  const theme = dark ? themeModule.darkTheme : themeModule.lightTheme;
  paper.useTheme = () => theme;

  // Calls function components (our own sub-components) so their output is inspectable.
  function expand(element) {
    if (Array.isArray(element)) return element.map(expand);
    if (!element || typeof element !== 'object' || !element.props) return element;
    if (typeof element.type === 'function') return expand(element.type(element.props));
    const children = element.props.children;
    if (children === undefined) return element;
    const next = Array.isArray(children) ? children.map(expand) : expand(children);
    return { ...element, props: { ...element.props, children: next } };
  }
  return {
    theme,
    themeModule,
    load: file => load(path.join(__dirname, '..', file)),
    render(file, name, props = {}) {
      stateIndex = 0;
      return expand(React.createElement(load(path.join(__dirname, '..', file))[name], props));
    },
  };
}

function person(key, name, currencies, groups = [{ groupId: `g-${key}`, groupName: `${name}'s flat` }]) {
  return {
    key,
    displayName: name,
    email: null,
    avatarUrl: null,
    userId: null,
    currencies: currencies.map(([currency, amount]) => ({
      currency,
      amount,
      direction: amount > 0.005 ? 'receive' : amount < -0.005 ? 'pay' : 'settled',
    })),
    groups: groups.map(group => ({ ...group, kind: 'standard', currencies: [], lines: [] })),
  };
}

const PEOPLE = [
  person('user:priya', 'Priya Sharma', [['INR', -1050]]),
  person('user:arjun', 'Arjun', [['INR', 150000], ['USD', 40]], [
    { groupId: 'goa', groupName: 'Goa trip' },
    { groupId: 'nyc', groupName: 'NYC weekend' },
  ]),
  person('user:meera', 'Meera', [['INR', 431.2]]),
];

function viewProps(overrides = {}) {
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  return {
    calls,
    props: {
      people: PEOPLE,
      preferredCurrency: 'INR',
      loading: false,
      refreshFailed: false,
      hasActiveGroups: true,
      onRetry: record('retry'),
      onSettleUp: record('settle'),
      onSplitPress: record('split'),
      onCreateGroup: record('create'),
      onOpenGroup: record('open'),
      ...overrides,
    },
  };
}

// --- Floating nav ---------------------------------------------------------

test('floating nav routes each tab and Split, with roles, names and selection', () => {
  const app = harness();
  const pressed = [];
  let split = 0;
  const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'groups', onTabPress: tab => pressed.push(tab), onSplitPress: () => { split += 1; },
  });
  for (const [key, label] of [['people', 'People'], ['groups', 'Groups'], ['activity', 'Activity']]) {
    const tab = byTestId(tree, `nav-tab-${key}`);
    assert.ok(tab, key);
    assert.equal(tab.props.accessibilityRole, 'tab');
    assert.equal(tab.props.accessibilityLabel, label);
    assert.equal(tab.props.accessibilityState.selected, key === 'groups');
    assert.ok(flatten(tab.props.style).minHeight >= 48, 'tab is a 48dp touch target');
    tab.props.onPress();
  }
  assert.deepEqual(pressed, ['people', 'groups', 'activity']);
  const splitButton = byTestId(tree, 'nav-split');
  assert.equal(splitButton.props.accessibilityRole, 'button');
  assert.equal(splitButton.props.accessibilityLabel, 'Split a bill');
  splitButton.props.onPress();
  assert.equal(split, 1);
  assert.equal(nodes(tree).filter(n => n.props?.accessibilityRole === 'tablist').length, 1);
});

test('floating nav sits in the layout by default and floats only when asked (tab screens)', () => {
  const app = harness();
  const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
  });
  for (const node of nodes(tree)) {
    assert.notEqual(flatten(node.props?.style).position, 'absolute', `${node.props?.testID ?? node.type} must not overlay content`);
  }
  const heights = [];
  const floating = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {}, overlay: true, onHeightChange: h => heights.push(h),
  });
  const bar = byTestId(floating, 'floating-nav');
  assert.equal(flatten(bar.props.style).position, 'absolute');
  assert.equal(flatten(bar.props.style).bottom, 0);
  assert.equal(flatten(bar.props.style).backgroundColor, 'transparent');
  assert.equal(bar.props.pointerEvents, 'box-none', 'rows beside the pill and Split stay tappable');
  bar.props.onLayout({ nativeEvent: { layout: { height: 132 } } });
  assert.deepEqual(heights, [132], 'a taller bar at large text reports its height');
  assert.equal(byTestId(app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {},
  }), 'nav-split'), undefined, 'no Split without a handler');
});

test('floating nav at 320 px and at 200% text keeps every label; Split keeps its name (word where it fits)', () => {
  for (const options of [{ width: 320 }, { fontScale: 2 }]) {
    const app = harness(options);
    const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
      activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
    });
    const split = byTestId(tree, 'nav-split');
    // 320 px at default text drops the word (as before); 393 px at 200% has room
    // for the capped word (see floatingNavLayout).
    assert.equal(text(split), options.width === 320 ? '' : 'Split');
    assert.equal(split.props.accessibilityLabel, 'Split a bill');
    const splitStyle = flatten(split.props.style);
    assert.ok((splitStyle.width ?? splitStyle.minWidth) >= 48);
    for (const label of nodes(tree).filter(n => n.type === 'Text')) {
      assert.equal(label.props.numberOfLines, undefined, 'labels wrap instead of clipping');
      assert.notEqual(label.props.allowFontScaling, false);
      assert.equal(flatten(label.props.style).height, undefined);
    }
    assert.deepEqual(nodes(byTestId(tree, 'floating-nav-tabs')).filter(n => n.type === 'Text').map(text), ['People', 'Groups', 'Activity']);
  }
  const wide = harness({ width: 393 }).render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
  });
  assert.equal(text(byTestId(wide, 'nav-split')), 'Split');
});

test('floating nav uses theme tokens in dark mode with readable active and Split ink', () => {
  const { contrastRatio } = harness().load('utils/colorContrast.ts');
  for (const dark of [false, true]) {
    const app = harness({ dark });
    const colors = app.theme.colors;
    const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
      activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
    });
    assert.equal(flatten(byTestId(tree, 'floating-nav').props.style).backgroundColor, colors.background);
    assert.equal(flatten(byTestId(tree, 'nav-tab-people').props.style).backgroundColor, colors.primaryContainer);
    assert.equal(flatten(byTestId(tree, 'nav-split').props.style).backgroundColor, colors.primary);
    assert.ok(contrastRatio(colors.onPrimaryContainer, colors.primaryContainer) >= 4.5);
    assert.ok(contrastRatio(colors.onPrimary, colors.primary) >= 4.5);
    const pill = nodes(tree).find(n => n.type === 'Surface');
    assert.equal(flatten(pill.props.style).backgroundColor, dark ? colors.elevation.level2 : colors.surface);
  }
});

// --- People home ----------------------------------------------------------

test('People home shows one row per person with each currency on its own line', () => {
  const app = harness();
  const { props } = viewProps();
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', props);
  const rows = nodes(tree).filter(n => String(n.props?.testID).startsWith('person-row-'));
  assert.deepEqual(rows.map(r => r.props.testID), ['person-row-user:priya', 'person-row-user:arjun', 'person-row-user:meera']);
  const arjun = byTestId(tree, 'person-amounts-user:arjun');
  assert.equal(text(byTestId(arjun, 'person-amount-user:arjun-INR')), '₹1,50,000');
  assert.equal(text(byTestId(arjun, 'person-amount-user:arjun-USD')), '$40', 'existing app symbol for USD');
  assert.doesNotMatch(text(tree), /1,50,040|150040/, 'currencies are never added together');
  assert.equal(text(byTestId(tree, 'person-amount-user:meera-INR')), '₹431.20', 'paise kept');
  assert.match(text(byTestId(tree, 'people-section-needs-you')), /Needs you · 1/);
  assert.match(text(byTestId(tree, 'people-section-needs-you')), /Priya Sharma/);
  assert.match(text(byTestId(tree, 'people-section-everyone-else')), /Everyone else/);
  assert.match(byTestId(tree, 'person-row-user:arjun').props.accessibilityLabel, /Arjun, Name only, Goa trip, NYC weekend, owes you ₹1,50,000, owes you \$40/);
});

test('balance card totals one currency only and keeps other currencies separate', () => {
  const app = harness();
  const { props, calls } = viewProps();
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', props);
  const card = byTestId(tree, 'people-balance-card');
  assert.equal(text(byTestId(card, 'people-balance-net')), '₹1,49,381.20');
  assert.match(text(card), /Overall, you're owed/);
  assert.match(text(card), /Owed to you₹1,50,431.20/);
  assert.match(text(card), /You owe₹1,050/);
  assert.match(text(byTestId(card, 'people-kept-separate')), /Kept separate\$40 owed/);
  const settle = byTestId(card, 'people-settle-up');
  assert.equal(settle.props.accessibilityLabel, 'Settle up');
  settle.props.onPress();
  assert.deepEqual(calls, [['settle']]);
});

test('tapping a person opens their only group, or asks which group when there are several', () => {
  const app = harness();
  const { props, calls } = viewProps();
  let tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', props);
  byTestId(tree, 'person-row-user:priya').props.onPress();
  assert.deepEqual(calls.pop(), ['open', 'g-user:priya']);
  byTestId(tree, 'person-row-user:arjun').props.onPress();
  tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', props);
  const chooser = nodes(tree).find(n => n.type === 'Dialog');
  assert.equal(chooser.props.visible, true);
  const nyc = byTestId(tree, 'person-group-nyc');
  assert.equal(nyc.props.accessibilityLabel, 'Open NYC weekend');
  nyc.props.onPress();
  assert.deepEqual(calls.pop(), ['open', 'nyc']);
});

test('People empty state follows 02-people-empty and its buttons reach the existing flows', () => {
  const app = harness();
  const { props, calls } = viewProps({ people: [], hasActiveGroups: false });
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', props);
  const empty = byTestId(tree, 'people-empty-state');
  assert.ok(empty);
  assert.match(text(empty), /Who do you split with\?/);
  assert.match(text(empty), /They don't need the app\./);
  assert.match(text(empty), /1 · Who was there.*2 · The amount.*3 · Send links/);
  assert.equal(byTestId(tree, 'people-balance-card'), undefined);
  byTestId(empty, 'people-empty-split').props.onPress();
  byTestId(empty, 'people-empty-new-group').props.onPress();
  assert.deepEqual(calls, [['split'], ['create']]);
  assert.equal(byTestId(empty, 'people-empty-new-group').props.accessibilityLabel, 'Start a group for a trip or flat');

  const even = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: [], hasActiveGroups: true }).props);
  assert.ok(byTestId(even, 'people-all-even'));
  assert.equal(byTestId(even, 'people-empty-state'), undefined);
});

test('People home shows a retry line when balances fail to load', () => {
  const app = harness();
  const { props, calls } = viewProps({ refreshFailed: true });
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', props);
  assert.match(text(byTestId(tree, 'people-refresh-error')), /Showing the last balances/);
  byTestId(tree, 'people-refresh-retry').props.onPress();
  assert.deepEqual(calls, [['retry']]);
  assert.ok(byTestId(tree, 'person-row-user:priya'), 'saved rows stay on screen');
});

test('People home at large text stacks rows and never clamps names or amounts', () => {
  const app = harness({ fontScale: 2, width: 320 });
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
  // Status chips are the one exception: one line by design (Design r2 #3).
  const isChipLabel = n => /^person-status-.*-label$/.test(String(n.props?.testID));
  // One-word names with no . _ @ are one line with "…" (Design r2 #6), full name spoken.
  const isOneWordName = n => /^person-name-/.test(String(n.props?.testID)) && !/[\s._@]/.test(n.props.accessibilityLabel);
  for (const name of nodes(tree).filter(n => n.type === 'Text' && isOneWordName(n))) {
    assert.equal(name.props.numberOfLines, 1);
    assert.equal(name.props.ellipsizeMode, 'tail');
    assert.equal(text(name), name.props.accessibilityLabel);
  }
  // The hero amount is the other exception: one line that shrinks to fit, so it
  // never splits mid-number ("₹1,4" / "50"); asserted below.
  const isHeroAmount = n => n.props?.testID === 'people-balance-net';
  // The one-word large title ("People") is one line that shrinks to fit in its
  // full-width row, so it never breaks mid-word (#724); asserted here and in the
  // #724 shell header test.
  const isShellTitle = n => n.props?.testID === 'shell-header-title';
  const shellTitle = nodes(tree).find(isShellTitle);
  assert.equal(text(shellTitle), 'People');
  assert.equal(shellTitle.props.adjustsFontSizeToFit, true);
  assert.equal(shellTitle.props.maxFontSizeMultiplier, undefined);
  for (const label of nodes(tree).filter(n => n.type === 'Text' && !isChipLabel(n) && !isOneWordName(n) && !isHeroAmount(n) && !isShellTitle(n))) {
    assert.equal(label.props.numberOfLines, undefined, `${text(label)} must wrap`);
    assert.notEqual(label.props.allowFontScaling, false);
    assert.equal(flatten(label.props.style).height, undefined);
  }
  const row = byTestId(tree, 'person-row-user:arjun');
  const body = nodes(row).find(n => n.type === 'View' && flatten(n.props.style).flexDirection === 'column');
  assert.ok(body, 'name and amounts stack at large text');
  const columns = nodes(byTestId(tree, 'people-balance-card')).filter(n => flatten(n.props?.style).flexWrap === 'wrap');
  assert.ok(columns.length >= 2, 'card header and columns wrap on narrow screens');
  const settle = byTestId(tree, 'people-settle-up');
  assert.ok(flatten(settle.props.contentStyle).minHeight >= 48);
  const hero = byTestId(tree, 'people-balance-net');
  assert.equal(hero.props.numberOfLines, 1, 'hero amount: one line, shrunk rather than split');
  assert.equal(hero.props.adjustsFontSizeToFit, true);
});

test('People home in dark mode keeps card and row ink readable', () => {
  const { contrastRatio } = harness().load('utils/colorContrast.ts');
  for (const dark of [false, true]) {
    const app = harness({ dark });
    const { BALANCE_CARD_COLORS } = app.load('screens/PeopleHomeScreen.tsx');
    const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
    const card = byTestId(tree, 'people-balance-card');
    const background = flatten(card.props.style).backgroundColor;
    assert.equal(background, dark ? app.theme.colors.elevation.level3 : app.theme.colors.onSurface);
    for (const ink of [BALANCE_CARD_COLORS.number, BALANCE_CARD_COLORS.owed, BALANCE_CARD_COLORS.owe, BALANCE_CARD_COLORS.label]) {
      assert.ok(contrastRatio(ink, background) >= 4.5, `${ink} on ${background}`);
    }
    assert.ok(contrastRatio(BALANCE_CARD_COLORS.settleInk, BALANCE_CARD_COLORS.settleBackground) >= 4.5);
    const screenBg = flatten(byTestId(tree, 'people-home').props.style).backgroundColor;
    assert.equal(screenBg, app.theme.colors.background);
    const priya = byTestId(tree, 'person-amount-user:priya-INR');
    const owe = flatten(priya.props.style).color;
    assert.equal(owe, dark ? app.theme.colors.secondary : app.theme.colors.onSecondaryContainer);
    assert.ok(contrastRatio(owe, app.theme.colors.surface) >= 4.5);
    const arjun = flatten(byTestId(tree, 'person-amount-user:arjun-INR').props.style).color;
    assert.equal(arjun, app.theme.colors.tertiary);
  }
});

test('Activity tab is the cross-group feed now, not the placeholder (slice 6)', () => {
  const app = harness({ stub: id => [
    '../contexts/AuthContext', '../hooks/useMyActivity',
    '../hooks/useModeration', '../components/SafetyActionModal',
  ].includes(id) });
  const tree = app.render('screens/PeopleActivityScreen.tsx', 'PeopleActivityView', {
    kind: 'all', onKindChange: () => {}, activities: [], loading: true, loadFailed: false, refreshFailed: false,
    refreshing: false, loadingMore: false, loadMoreFailed: false, hasMore: false,
    onRefresh: () => {}, onRetry: () => {}, onLoadMore: () => {}, onOpenActivity: () => {},
  });
  assert.ok(byTestId(tree, 'people-activity'));
  assert.doesNotMatch(text(tree), /coming soon/i);
  // Full coverage lives in screens/PeopleActivityScreen.test.cjs.
});

// --- Design round 1 -------------------------------------------------------

test('People tab carries the old Settle badge: count, 9+ cap and a spoken count', () => {
  const app = harness();
  const render = badges => app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'groups', onTabPress: () => {}, onSplitPress: () => {}, badges,
  });
  let tree = render({ people: 7 });
  assert.equal(text(byTestId(tree, 'nav-tab-people-badge')), '7');
  assert.equal(byTestId(tree, 'nav-tab-people').props.accessibilityLabel, 'People, 7 need you');
  assert.equal(byTestId(tree, 'nav-tab-groups-badge'), undefined);
  tree = render({ people: 12 });
  assert.equal(text(byTestId(tree, 'nav-tab-people-badge')), '9+');
  tree = render({ people: 1 });
  assert.equal(byTestId(tree, 'nav-tab-people').props.accessibilityLabel, 'People, 1 needs you');
  tree = render(undefined);
  assert.equal(byTestId(tree, 'nav-tab-people-badge'), undefined);
  assert.equal(byTestId(tree, 'nav-tab-people').props.accessibilityLabel, 'People');
});

test('App feeds the People badge from the People rows (Needs you) on every shell nav', () => {
  const source = readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
  const helper = source.slice(source.indexOf('const renderPeopleShellNav = ('), source.indexOf('const peopleShellExpenseForm'));
  assert.ok(helper.length > 0);
  assert.match(source, /const peopleTabBadge = useMemo\(\s*\(\) => peopleTabBadgeCount\(peopleBalancesByCurrency\(peopleSettlements\.people, \{ groups: homeGroups \}\)\),/,
    'memoised and always computed: there is no flag');
  assert.ok(source.indexOf('const peopleTabBadge = useMemo(') < source.indexOf('const renderPeopleShellNav = ('), 'hook sits before any early return');
  assert.match(helper, /const peopleBadge = peopleTabBadge;/);
  assert.match(helper, /badges=\{peopleBadge > 0 \? \{ people: peopleBadge \} : undefined\}/);
});

test('App startup asks no flag: a neutral spinner, then the people shell or sign-in', () => {
  const source = readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
  assert.doesNotMatch(source, /useRemoteFlagsBoot|flagsBoot|flagsPending|predictedPeopleHome/);
  assert.doesNotMatch(source, /useRemoteFlag(State)?\(\s*["'](people_home|split_fast_path|solo_guard|invite_claim)["']/);
  const call = source.slice(source.indexOf('const startupChrome = resolveAppStartupChrome('), source.indexOf('});', source.indexOf('const startupChrome = resolveAppStartupChrome(')));
  assert.ok(call.length > 0);
  assert.doesNotMatch(call, /peopleShell|flags/);
  assert.doesNotMatch(source, /ProfileBootSkeleton|startupChrome === "(groups|profile)-skeleton"/, 'no layout-guessing placeholder at startup');
  const spinner = source.slice(source.indexOf('if (startupChrome === "spinner") {'), source.indexOf('if (startupChrome === "auth") {'));
  assert.match(spinner, /<ActivityIndicator/);
  assert.doesNotMatch(spinner, /Skeleton|BottomNavBar|GroupsListScreen/, 'the wait shows neither shell');
});

test('People badge equals the Needs you count on People home, and is hidden at 0', () => {
  const app = harness();
  const { peopleBalancesByCurrency } = app.load('utils/peopleBalances.ts');
  const { peopleTabBadgeCount } = app.load('utils/peopleHome.ts');
  const groups = ['goa', 'flat', 'trip'].map(id => ({ id, user_status: 'active' }));
  const settlements = [
    { lines: [settlementLine('goa', 'Goa trip', { id: 'asha', name: 'Asha' }, 'INR', 1200)] },
    { lines: [settlementLine('flat', 'Flat 4B', { id: 'rohan', name: 'Rohan' }, 'INR', -1050)] },
    { lines: [settlementLine('trip', 'Trip', { id: 'meera', name: 'Meera' }, 'USD', -40)] },
    { lines: [settlementLine('trip', 'Trip', { id: 'bob', name: 'Bob' }, 'USD', 15)] },
    { lines: [settlementLine('flat', 'Flat 4B', { id: 'kiran', name: 'Kiran' }, 'INR', 300)] },
  ];
  const renderNav = count => app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
    badges: count > 0 ? { people: count } : undefined,
  });

  const people = peopleBalancesByCurrency(settlements, { groups });
  const home = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people }).props);
  const header = text(byTestId(home, 'people-section-needs-you')).match(/Needs you · (\d+)/);
  assert.ok(header, 'Needs you header shown');
  const count = peopleTabBadgeCount(people);
  assert.equal(count, Number(header[1]));
  assert.equal(count, 2);
  assert.equal(text(byTestId(renderNav(count), 'nav-tab-people-badge')), header[1], 'badge text matches the header');

  // Only people who owe you: open rows, but nobody Needs you, so no badge.
  const owedOnly = peopleBalancesByCurrency([settlements[0], settlements[3], settlements[4]], { groups });
  const calm = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: owedOnly }).props);
  assert.equal(byTestId(calm, 'people-section-needs-you'), undefined, 'no Needs you section');
  assert.equal(peopleTabBadgeCount(owedOnly), 0);
  const nav = renderNav(peopleTabBadgeCount(owedOnly));
  assert.equal(byTestId(nav, 'nav-tab-people-badge'), undefined, 'no badge at 0');
  assert.equal(byTestId(nav, 'nav-tab-people').props.accessibilityLabel, 'People');
});

test('person rows share one card per section with dividers between them', () => {
  const app = harness();
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
  const card = byTestId(tree, 'people-section-everyone-else-card');
  assert.equal(card.type, 'Surface');
  const rows = nodes(card).filter(n => String(n.props?.testID).startsWith('person-row-'));
  assert.deepEqual(rows.map(r => r.props.testID), ['person-row-user:arjun', 'person-row-user:meera']);
  assert.equal(byTestId(card, 'person-divider-user:arjun'), undefined, 'no divider above the first row');
  const divider = byTestId(card, 'person-divider-user:meera');
  assert.ok(divider, 'divider between rows');
  assert.ok(flatten(divider.props.style).height <= 1);
  assert.ok(byTestId(tree, 'people-section-needs-you-card'));
  assert.equal(nodes(tree).filter(n => n.type === 'DenseListCard').length, 0, 'no card per person');
  assert.equal(rows[0].props.accessibilityRole, 'button');
});

test('names wrap to two lines; the group line is "first group +N" on one line', () => {
  const app = harness({ width: 320 });
  const long = person('user:long', 'Christopher Fernandes-Venkataraman', [['INR', 3000]], [
    { groupId: 'mr', groupName: 'Mixed Roomies' },
    { groupId: 'me', groupName: 'Multi Empty Audit' },
    { groupId: 'wd', groupName: 'Weekly Dinner Club' },
  ]);
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: [long, ...PEOPLE] }).props);
  const name = byTestId(tree, 'person-name-user:long');
  assert.equal(text(name), 'Christopher Fernandes-Venkataraman');
  assert.equal(name.props.numberOfLines, 2);
  const groups = byTestId(tree, 'person-groups-user:long');
  assert.equal(text(groups), 'Mixed Roomies\u00A0+2');
  assert.equal(byTestId(groups, 'person-group-name-user:long').props.numberOfLines, 1);
  assert.equal(text(byTestId(tree, 'person-groups-user:arjun')), 'Goa trip\u00A0+1');
  assert.equal(text(byTestId(tree, 'person-groups-user:priya')), "Priya Sharma's flat");
  assert.match(byTestId(tree, 'person-row-user:long').props.accessibilityLabel, /Mixed Roomies, Multi Empty Audit, Weekly Dinner Club/, 'screen readers still hear every group');
});

// --- Status chips (slice 5): Joined / Invited / Name only -------------------
// Balances response shape: a person with no account has user_id equal to their
// participant_id and no profile, so userId alone must not read as Joined.

const RAVI_PID = 'e2222222-2222-2222-2222-222222222222';
function withLine(base, other) {
  return {
    ...base,
    groups: base.groups.map(group => ({
      ...group,
      lines: [{ groupId: group.groupId, other: { full_name: base.displayName, amount: 0, currency: 'INR', ...other } }],
    })),
  };
}
const STATUS_PEOPLE = [
  withLine(
    { ...person('user:asha', 'Asha Rao', [['INR', 1200]]), userId: 'u-asha' },
    { user_id: 'u-asha', participant_id: 'p-asha' },
  ),
  withLine(
    { ...person(`participant:demo:${RAVI_PID}`, 'Ravi', [['INR', -500]], [{ groupId: 'demo', groupName: 'You Owe Demo' }]), userId: RAVI_PID },
    { user_id: RAVI_PID, participant_id: RAVI_PID },
  ),
  withLine(
    { ...person('email:neha@example.test', 'Neha', [['INR', 300]]), email: 'neha@example.test', userId: 'p-neha' },
    { user_id: 'p-neha', participant_id: 'p-neha' },
  ),
];

test('each People row shows its status chip with an icon and text, read with the row', () => {
  for (const dark of [false, true]) {
    const app = harness({ dark });
    const colors = app.theme.colors;
    const { contrastRatio } = app.load('utils/colorContrast.ts');
    const rowSurface = dark ? colors.elevation.level2 : colors.surface;
    const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: STATUS_PEOPLE }).props);
    const expected = [
      ['user:asha', 'Joined', 'account-check-outline', 'Asha Rao, Joined, '],
      [`participant:demo:${RAVI_PID}`, 'Name only', 'account-outline', 'Ravi, Name only, You Owe Demo, '],
      ['email:neha@example.test', 'Invited', 'email-outline', 'Neha, Invited, '],
    ];
    for (const [key, label, icon, spoken] of expected) {
      const chip = byTestId(tree, `person-status-${key}`);
      assert.ok(chip, `${label} chip on the row`);
      assert.equal(text(chip), label);
      assert.equal(nodes(chip).find(n => n.type === 'Icon').props.source, icon, `${label} has an icon, not colour alone`);
      assert.equal(byTestId(chip, `person-status-${key}-label`).props.numberOfLines, 1, 'one line, never wraps');
      const ink = nodes(chip).find(n => n.type === 'Icon').props.color;
      const style = flatten(chip.props.style);
      const behind = style.backgroundColor === 'transparent' ? rowSurface : style.backgroundColor;
      assert.ok(contrastRatio(ink, behind) >= 4.5, `${label} ink in ${dark ? 'dark' : 'light'}`);
      assert.ok(byTestId(tree, `person-row-${key}`).props.accessibilityLabel.startsWith(spoken), `${label} is read with the row`);
    }
    // Joined: ~20% primary over the card, no visible border.
    const { compositeHex } = app.load('utils/colorContrast.ts');
    const joined = flatten(byTestId(tree, 'person-status-user:asha').props.style);
    assert.equal(joined.backgroundColor, compositeHex(colors.primary, 0.2, rowSurface));
    assert.equal(joined.borderColor, joined.backgroundColor, 'no border on Joined');
    assert.ok(contrastRatio(joined.backgroundColor, rowSurface) > 1.2, `Joined fill visible on the ${dark ? 'dark' : 'light'} card`);
    // Name only / Invited: outlined, border at least 3:1 against the card.
    for (const key of [`participant:demo:${RAVI_PID}`, 'email:neha@example.test']) {
      const outlined = flatten(byTestId(tree, `person-status-${key}`).props.style);
      assert.equal(outlined.backgroundColor, 'transparent');
      assert.ok(contrastRatio(outlined.borderColor, rowSurface) >= 3, `${key} border 3:1 in ${dark ? 'dark' : 'light'}`);
    }
  }
});

test('at 305 and 320 px the chip sits on its own line and never shortens the name or amount', () => {
  for (const width of [305, 320]) {
    const app = harness({ width });
    const long = withLine(
      { ...person(`participant:demo:${RAVI_PID}`, 'Ravindranath Subramaniam-Iyer', [['INR', -150000.5]], [{ groupId: 'demo', groupName: 'You Owe Demo' }]), userId: RAVI_PID },
      { user_id: RAVI_PID, participant_id: RAVI_PID },
    );
    const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: [long] }).props);
    const key = `participant:demo:${RAVI_PID}`;
    assert.equal(text(byTestId(tree, `person-name-${key}`)), 'Ravindranath Subramaniam-Iyer');
    assert.equal(text(byTestId(tree, `person-amount-${key}-INR`)), '₹1,50,000.50');
    const chip = byTestId(tree, `person-status-${key}`);
    assert.equal(text(chip), 'Name only');
    assert.equal(flatten(chip.props.style).height, undefined, 'grows with text instead of clipping');
    assert.equal(flatten(chip.props.style).maxWidth, '100%');
    assert.equal(flatten(chip.props.style).flexShrink, 0, 'the chip hugs its label');
    assert.equal(byTestId(chip, `person-status-${key}-label`).props.numberOfLines, 1, `${width}px: "Name only" on one line`);
    // The chip line is a sibling of name + amounts, so it spans the full text column (under the amount too).
    const line = byTestId(tree, `person-status-line-${key}`);
    assert.ok(byTestId(line, `person-status-${key}`));
    const main = nodes(byTestId(tree, `person-row-${key}`)).find(n => n.type === 'View'
      && React.Children.toArray(n.props.children).some(c => c.props?.testID === `person-status-line-${key}`));
    assert.ok(main, 'chip line sits under the name/amount row');
    assert.ok(byTestId(main, `person-amounts-${key}`), 'same parent as the amount column');
    assert.equal(byTestId(byTestId(main, `person-amounts-${key}`), `person-status-${key}`), undefined);
  }
});

test('the last row clears the floating nav: list padding is nav height + 16', () => {
  const app = harness();
  const { floatingNavListClearance, FLOATING_NAV_HEIGHT } = app.load('components/FloatingNavBar.tsx');
  assert.equal(FLOATING_NAV_HEIGHT, 84);
  assert.equal(floatingNavListClearance(), 100);
  assert.equal(floatingNavListClearance(132), 148, 'a taller bar at large text pads more');
  assert.equal(floatingNavListClearance(0), 100, 'never less than the default bar');
  let tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
  assert.equal(flatten(byTestId(tree, 'people-list-clearance').props.style).height, 100);
  tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ listBottomPadding: 148 }).props);
  assert.equal(flatten(byTestId(tree, 'people-list-clearance').props.style).height, 148);
  const source = readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
  const start = source.indexOf('const shellListPadding = floatingNavListClearance(peopleNavHeight);');
  assert.ok(start > 0);
  const shell = source.slice(start, source.indexOf('{peopleShellExpenseForm}', start));
  assert.equal((shell.match(/listBottomPadding=\{shellListPadding\}/g) || []).length, 3, 'People, Activity and Groups all pad');
  assert.match(shell, /overlay: true/);
});

function settlementLine(groupId, groupName, other, currency, signedAmount) {
  return {
    groupId, groupName, kind: 'standard', currency, signedAmount,
    amount: Math.abs(signedAmount), direction: signedAmount > 0 ? 'receive' : 'pay',
    other: { user_id: other.id, full_name: other.name, email: null, avatar_url: null, participant_id: `p-${other.id}` },
  };
}

test('multi-currency balances show a Kept separate column and never add currencies', () => {
  const app = harness();
  const { peopleBalancesByCurrency } = app.load('utils/peopleBalances.ts');
  const { peopleTabBadgeCount } = app.load('utils/peopleHome.ts');
  const asha = { id: 'asha', name: 'Asha Fernandes' };
  const rohan = { id: 'rohan', name: 'Rohan' };
  const settlements = [
    { lines: [settlementLine('goa', 'Goa trip', asha, 'INR', 1200), settlementLine('nyc', 'NYC weekend', asha, 'USD', 40)] },
    { lines: [settlementLine('flat', 'Flat 4B', rohan, 'INR', -1050)] },
  ];
  const groups = ['goa', 'nyc', 'flat'].map(id => ({ id, user_status: 'active' }));
  const people = peopleBalancesByCurrency(settlements, { groups });
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people }).props);
  const card = byTestId(tree, 'people-balance-card');
  assert.equal(text(byTestId(card, 'people-balance-net')), '₹150');
  assert.match(text(card), /Owed to you₹1,200/);
  assert.match(text(card), /You owe₹1,050/);
  assert.equal(text(byTestId(card, 'people-kept-separate')), 'Kept separate$40 owed');
  assert.doesNotMatch(text(card), /1,240|1,160|₹190|₹110/, 'no INR + USD sum on the card');
  assert.equal(text(byTestId(tree, 'person-amount-user:asha-INR')), '₹1,200');
  assert.equal(text(byTestId(tree, 'person-amount-user:asha-USD')), '$40');
  assert.equal(text(byTestId(tree, 'person-groups-user:asha')), 'Goa trip\u00A0+1');
  assert.equal(peopleTabBadgeCount(people), 1, 'badge counts Needs you (Rohan), not every row');

  const inrOnly = peopleBalancesByCurrency([settlements[1]], { groups });
  const single = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: inrOnly }).props);
  assert.equal(byTestId(single, 'people-kept-separate'), undefined, 'one currency: no Kept separate column');

  // A left group's US$ balance never reaches the card.
  const afterLeaving = peopleBalancesByCurrency(settlements, { groups: groups.map(g => (g.id === 'nyc' ? { ...g, user_status: 'left' } : g)) });
  const leftTree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: afterLeaving }).props);
  assert.equal(byTestId(leftTree, 'people-kept-separate'), undefined);
  assert.equal(text(byTestId(leftTree, 'person-groups-user:asha')), 'Goa trip');
});

// Groups tab (13-groups). GroupsListScreen runs for real; its data hooks and
// heavy children are stubbed.
const SHELL_GROUPS = [
  { id: 'goa', name: 'Goa trip', user_status: 'active', archived_at: null, members: [] },
  { id: 'flat', name: 'Flat 4B', user_status: 'active', archived_at: null, members: [] },
  { id: 'reunion', name: 'College reunion', user_status: 'left', archived_at: null, members: [] },
  { id: 'diwali', name: 'Diwali party', user_status: 'left', archived_at: null, members: [] },
];

const realFloatingNav = harness().load('components/FloatingNavBar.tsx');

function groupsHarness({ user = { id: 'me', email: 'me@example.com' }, groups = SHELL_GROUPS, overrides = {}, balanceRows = {}, balancesReady, ...options } = {}) {
  const balances = {
    group_balances: groups.map(g => ({ group_id: g.id, group_name: g.name, balances: balanceRows[g.id] ?? [] })),
    overall_balances: [],
  };
  return harness({
    ...options,
    stub: id => /^(@tanstack\/|@react-native-async-storage\/|\.\.\/(components|contexts|services|hooks)\/|\.\.\/supabase$|\.\/(SettlementFormScreen|SplitBillScreen)$|\.\.\/utils\/(posthogAnalytics|sentryTelemetry|logger|notificationPermission|recentBillSplits|seenGroups|groupOpenCache|errorHandling|guestGate)$)/.test(id),
    extraOverrides: {
      '../hooks/useGroups': { useGroups: () => ({ data: groups, isLoading: false, error: null, refetch: async () => {} }) },
      '../hooks/useBalances': { useBalances: () => ({ data: balances, hasData: balancesReady, isLoading: false, refetch: async () => {} }) },
      '../hooks/useSettlements': { useBlockedSettlementGroups: () => [], useCreateSettlement: () => ({ mutateAsync: async () => {} }) },
      '../contexts/AuthContext': { useAuth: () => ({ user }) },
      '../components/FloatingNavBar': realFloatingNav,
      '../components/DenseListCard': { DenseListCard: 'DenseListCard' },
      '../components/guest/GuestChrome': new Proxy({}, {
        get: (_, key) => (key === 'useGuestCleanupBannerDismiss' ? () => [true, () => {}] : typeof key === 'string' && /^[A-Z]/.test(key) ? key : undefined),
      }),
      ...overrides,
    },
  });
}

function groupsProps(extra = {}) {
  return { onGroupPress: () => {}, onCreateGroup: async () => {}, ...extra };
}

test('Groups tab: subtitle and the list, no balance header or Settle up', () => {
  const app = groupsHarness();
  const tree = app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps({ listBottomPadding: 100 }));
  assert.equal(text(byTestId(tree, 'groups-shell-subtitle')), 'Trips, flats and teams. Each group keeps its own balances and currency.');
  assert.equal(byTestId(tree, 'home-settle-pill'), undefined, 'Settle up lives on the People card');
  assert.equal(nodes(tree).filter(n => n.type === 'HomePositionView' || n.props?.position).length, 0, 'no overall balance header');
  assert.equal(nodes(tree).filter(n => n.type === 'Button' && /Settle up/.test(text(n))).length, 0, 'no Settle up button');
  const listed = nodes(tree).filter(n => n.type === 'GroupDenseCard').map(n => n.props.group.id);
  const fold = nodes(tree).find(n => n.type === 'SettledFoldRow');
  assert.equal(listed.length + (fold?.props.count ?? 0), 2, 'both active groups are in the list');
  assert.ok(!listed.includes('reunion') && !listed.includes('diwali'), 'former groups are not active rows');
  assert.equal(flatten(byTestId(tree, 'home-list-clearance').props.style).height, 100);
});

test('Groups tab keeps New group and a Former groups section outside Settle up', () => {
  const app = groupsHarness({ width: 320 });
  const props = groupsProps();
  let tree = app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', props);
  const newGroup = byTestId(tree, 'groups-new-group-card');
  assert.match(text(newGroup), /New group/);
  assert.match(text(newGroup), /Add people first, then bills/);
  assert.equal(newGroup.props.accessibilityLabel, 'New group. Add people first, then bills');

  const former = byTestId(tree, 'former-groups-section');
  assert.match(text(former), /Former groups · 2/);
  assert.match(text(former), /College reunion, Diwali party/);
  assert.match(text(former), /You left these groups\. Not in Settle up\./);
  assert.equal(byTestId(tree, 'group-card-reunion'), undefined, 'former groups stay out of the main list until opened');
  assert.deepEqual(byTestId(tree, 'former-groups-row').props.accessibilityState, { expanded: false });
  assert.equal(byTestId(tree, 'new-group-action'), undefined, 'the footer link is replaced by the card');
  assert.equal(byTestId(tree, 'former-groups-accordion'), undefined);

  byTestId(tree, 'former-groups-row').props.onPress();
  tree = app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', props);
  assert.ok(byTestId(tree, 'group-card-reunion'));
  assert.ok(byTestId(tree, 'group-card-diwali'));
  assert.deepEqual(byTestId(tree, 'former-groups-row').props.accessibilityState, { expanded: true });

  byTestId(tree, 'groups-new-group-card').props.onPress();
  tree = app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', props);
  assert.equal(nodes(tree).find(n => n.type === 'CreateGroupScreen').props.visible, true, 'opens the existing create form');

  const { formerGroupsSubline } = app.load('screens/GroupsListScreen.tsx');
  assert.equal(formerGroupsSubline(1), 'You left this group. Not in Settle up.');
});

// Fix round 2: the guest warning, the direct row and the Archived link in the shell.

async function guestGroupsTree(props) {
  const stored = new Map();
  const app = groupsHarness({
    effects: true,
    user: { id: 'guest-1', is_anonymous: true },
    overrides: {
      '@react-native-async-storage/async-storage': {
        __esModule: true,
        default: { getItem: async key => stored.get(key) ?? null, setItem: async (key, value) => { stored.set(key, value); } },
      },
    },
  });
  app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', props);
  await new Promise(resolve => setImmediate(resolve));
  return { tree: app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', props), stored };
}

test('guest "Saved on this phone only" warning sits fully above the floating nav, with Sign in tappable', async () => {
  const { FLOATING_NAV_HEIGHT, floatingNavListClearance } = realFloatingNav;
  for (const navHeight of [FLOATING_NAV_HEIGHT, 132]) {
    const { tree, stored } = await guestGroupsTree(groupsProps({ listBottomPadding: floatingNavListClearance(navHeight) }));
    assert.equal(stored.get('guest-device-warning-shown:guest-1'), '1', 'the one-time warning was shown');
    const slot = byTestId(tree, 'guest-snackbar-shell-slot');
    assert.ok(slot, 'the shell lifts the snackbar');
    const snack = slot.props.children;
    assert.equal(snack.type, 'GuestSnackbar');
    assert.equal(snack.props.actionLabel, 'Sign in');
    assert.equal(typeof snack.props.onAction, 'function');
    // The slot is the last thing in the screen column, which runs under the
    // nav (overlay at bottom: 0). The snackbar's own 12 px margin then sits
    // between its bottom edge and the top of the nav.
    const root = tree.props.children.filter(Boolean);
    const lastInColumn = root.filter(n => !['Modal', 'CreateGroupScreen', 'SplitBillScreen'].includes(n.type)).at(-1);
    assert.equal(lastInColumn.props.testID, 'guest-snackbar-shell-slot', 'nothing below the slot in the column');
    const lift = flatten(slot.props.style).marginBottom;
    assert.ok(lift >= navHeight, `snackbar bottom ${lift}px clears the ${navHeight}px nav`);
    assert.notEqual(slot.props.pointerEvents, 'none', 'Sign in stays tappable');
  }
});

test('guest warning always sits in the shell slot: no prop or flag picks the layout', async () => {
  const { tree } = await guestGroupsTree(groupsProps());
  const slot = byTestId(tree, 'guest-snackbar-shell-slot');
  assert.ok(slot);
  assert.equal(slot.props.children.type, 'GuestSnackbar');
  assert.equal(slot.props.children.props.actionLabel, 'Sign in');
});

function groupedDirectHarness(calls) {
  const quickSettle = harness().load('utils/quickSettle.ts');
  return groupsHarness({
    overrides: {
      '../utils/quickSettle': {
        ...quickSettle,
        buildDirectHomeRows: () => [{
          kind: 'grouped', groupIds: ['d1', 'd2', 'd3', 'd4'], title: 'Direct · 4 people', name: '4 people',
          count: 4, subtitle: '', amount: 500, currency: 'INR', tone: 'owed',
        }],
      },
    },
  });
}

test('the grouped direct row opens the People Settle up entry; there is no QuickSettle sheet', () => {
  const calls = [];
  const app = groupedDirectHarness(calls);
  const props = groupsProps({ onSettleUp: () => calls.push('settle') });
  let tree = app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', props);
  byTestId(tree, 'direct-grouped-row').props.onPress();
  tree = app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', props);
  assert.deepEqual(calls, ['settle']);
  assert.match(appSource().getText(), /listBottomPadding=\{shellListPadding\}\s+onSettleUp=\{goToSettlements\}/, 'App wires it to the same screen as the People card');
});

test('the Archived link is a 44 pt button', () => {
  const groups = [...SHELL_GROUPS, { id: 'old', name: 'Old trip', user_status: 'active', archived_at: '2026-01-01', members: [] }];
  const on = groupsHarness({ groups }).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
  const link = byTestId(on, 'archived-groups-accordion');
  assert.equal(text(link), 'Archived 1');
  assert.equal(link.props.accessibilityRole, 'button');
  const style = flatten(link.props.style);
  assert.ok(style.minHeight >= 44 && style.minWidth >= 44);
  assert.ok(style.lineHeight + 2 * style.paddingVertical >= 44);
});

// --- One design: the people shell is the only navigation ------------------

function appSource() {
  const file = path.join(__dirname, '../App.tsx');
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

test('no route renders BottomNavBar or a design-review *PreviewScreen; the old shell files are gone', () => {
  const source = appSource();
  const tags = [];
  (function visit(node) {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) tags.push(node.tagName.getText(source));
    ts.forEachChild(node, visit);
  })(source);
  assert.ok(tags.includes('FloatingNavBar'), 'the shell nav is rendered');
  assert.deepEqual(tags.filter(name => name === 'BottomNavBar' || /PreviewScreen$/.test(name)), []);
  const text = source.getFullText();
  assert.doesNotMatch(text, /components\/BottomNavBar"|PreviewScreen"/, 'no import of the old bar or a preview screen');
  assert.doesNotMatch(text, /previewParam|(?<!utils\/)\bpeopleHome\b|useRemoteFlag\("people_home"\)/);
  assert.doesNotMatch(text, /\/\/ Show groups list \(with bottom nav\)/, 'the old Groups home return is gone');
  for (const gone of [
    'components/BottomNavBar.tsx', 'components/HomeSettleUpList.tsx', 'components/QuickSettleSheet.tsx',
    'components/UnifiedBalanceHero.tsx', 'components/UnifyPromptCard.tsx', 'components/ProfileIcon.tsx',
  ]) assert.equal(existsSync(path.join(__dirname, '..', gone)), false, gone);
  const previews = readdirSync(path.join(__dirname, '../screens')).filter(name => /PreviewScreen\.tsx$/.test(name));
  assert.deepEqual(previews, ['WhatsAppOtpPreviewScreen.tsx'], 'only the env-gated WhatsApp OTP preview stays');
});

test('the shell is the final, unconditional render: no flag decides it', () => {
  const text = appSource().getFullText();
  const from = text.indexOf('// The people shell: People, Activity and Groups tabs under the floating nav.');
  assert.ok(from > 0);
  const tail = text.slice(from);
  const shellReturn = tail.slice(tail.indexOf('  return (\n    <View style={styles.container}>'));
  assert.match(shellReturn, /<PeopleHomeScreen/);
  assert.match(shellReturn, /<PeopleActivityScreen/);
  assert.match(shellReturn, /<GroupsListScreen/);
  assert.match(shellReturn, /renderPeopleShellNav\(peopleTab,/);
});

test('only the shell Split opens the expense form without a group', () => {
  const source = appSource();
  const forms = [];
  (function visit(node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'TransactionFormScreen') forms.push(node);
    ts.forEachChild(node, visit);
  })(source);
  const withoutGroup = forms.filter(form => !form.attributes.properties.some(p => p.name?.getText(source) === 'groupId'));
  assert.equal(withoutGroup.length, 1, 'only the shell Split opens the form in pick-a-group mode');
  let owner = withoutGroup[0];
  while (owner && !(ts.isVariableDeclaration(owner) && owner.name.getText(source) === 'peopleShellExpenseForm')) owner = owner.parent;
  assert.ok(owner, 'that form lives in peopleShellExpenseForm');
});

// --- Design round 2 -------------------------------------------------------

test('group line at 320 px: only the group name is cut, "+N" is pinned after it', () => {
  const app = harness({ width: 320 });
  const long = person('user:long', 'Charlie', [['INR', 3000]], [
    { groupId: 'a', groupName: 'Our very long annual Himalayan trekking expedition group 2026' },
    { groupId: 'b', groupName: 'Flat 4B' },
    { groupId: 'c', groupName: 'Office lunch' },
  ]);
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: [long, ...PEOPLE] }).props);
  const line = byTestId(tree, 'person-groups-user:long');
  assert.equal(line.type, 'View');
  assert.equal(flatten(line.props.style).flexDirection, 'row', 'name and +N sit side by side');
  const name = byTestId(line, 'person-group-name-user:long');
  const more = byTestId(line, 'person-groups-more-user:long');
  assert.equal(name.props.numberOfLines, 1, 'the group name truncates');
  assert.equal(flatten(name.props.style).flexShrink, 1, 'the group name gives up width first');
  assert.equal(flatten(more.props.style).flexShrink, 0, '+N never shrinks, so it is never cut');
  assert.equal(text(more).trim(), '+2');
  assert.deepEqual(nodes(line).filter(n => n.type === 'Text').map(n => n.props.testID), ['person-group-name-user:long', 'person-groups-more-user:long'], '+N comes after the name');
  assert.match(byTestId(tree, 'person-row-user:long').props.accessibilityLabel, /Himalayan trekking expedition group 2026, Flat 4B, Office lunch/);
  // One group: no +N part.
  assert.equal(byTestId(tree, 'person-groups-more-user:priya'), undefined);
  assert.equal(text(byTestId(tree, 'person-groups-user:priya')), "Priya Sharma's flat");
  // Large text: nothing is clamped; name and +N wrap as one Text.
  const big = harness({ width: 320, fontScale: 2 }).render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: [long] }).props);
  const bigLine = byTestId(big, 'person-groups-user:long');
  assert.equal(byTestId(bigLine, 'person-group-name-user:long').props.numberOfLines, undefined);
});

// --- Design round 3 -------------------------------------------------------

test('group line reads "SF trip +1" with a no-break space, at 393, 320 and large text', () => {
  const sf = person('user:sf', 'Sam', [['INR', 500]], [
    { groupId: 'sf', groupName: 'SF trip' },
    { groupId: 'tahoe', groupName: 'Tahoe' },
  ]);
  const summer = person('user:summer', 'Riya', [['INR', 900]], [
    { groupId: 'sv', groupName: 'Summer Vacation 2024' },
    { groupId: 'x', groupName: 'Flat' },
  ]);
  for (const env of [{ width: 393 }, { width: 320 }]) {
    const tree = harness(env).render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: [sf, summer] }).props);
    assert.equal(text(byTestId(tree, 'person-groups-user:sf')), 'SF trip\u00A0+1', `${env.width}: visible gap before +1`);
    assert.equal(text(byTestId(tree, 'person-groups-user:summer')), 'Summer Vacation 2024\u00A0+1');
    const more = byTestId(tree, 'person-groups-more-user:sf');
    assert.equal(text(more), '\u00A0+1', 'the gap is a no-break space, not a plain space that web collapses');
    // +N is still its own unshrinkable item pinned after the truncated name.
    assert.equal(flatten(more.props.style).flexShrink, 0);
    assert.equal(byTestId(tree, 'person-group-name-user:sf').props.numberOfLines, 1);
  }
  // Large text: +N is nested inside the name Text (one wrapping run), so the
  // no-break space keeps "+1" with "trip" and it never wraps onto a line alone.
  const big = harness({ width: 320, fontScale: 2 }).render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: [sf] }).props);
  const line = byTestId(big, 'person-groups-user:sf');
  const name = byTestId(line, 'person-group-name-user:sf');
  assert.equal(text(line), 'SF trip\u00A0+1');
  assert.ok(byTestId(name, 'person-groups-more-user:sf'), '+N lives inside the name Text');
  assert.equal(React.Children.toArray(line.props.children).filter(child => typeof child === 'object').length, 1, 'no separate +N flex item to wrap alone');
});

test('mixed-currency rows use the single-currency style: small label, same amount size and weight', () => {
  const app = harness();
  const one = person('user:one', 'Priya', [['INR', 1200]]);
  const split = person('user:split', 'Meera', [['INR', -431.2], ['USD', 5]]);
  const same = person('user:same', 'Arjun', [['INR', 150000], ['USD', 40]]);
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people: [one, split, same] }).props);
  const style = id => flatten(byTestId(tree, id).props.style);
  const variant = id => byTestId(tree, id).props.variant;
  const base = { variant: variant('person-amount-user:one-INR'), weight: style('person-amount-user:one-INR').fontWeight };
  for (const id of ['person-amount-user:split-INR', 'person-amount-user:split-USD', 'person-amount-user:same-INR', 'person-amount-user:same-USD']) {
    assert.deepEqual({ variant: variant(id), weight: style(id).fontWeight }, base, id);
  }
  // Amount lines carry only the amount; the words sit in the small label above.
  assert.equal(text(byTestId(tree, 'person-amount-user:split-INR')), '₹431.20');
  assert.equal(text(byTestId(tree, 'person-amount-user:split-USD')), '$5');
  assert.equal(text(byTestId(tree, 'person-amount-label-user:split-INR')), 'you owe');
  assert.equal(text(byTestId(tree, 'person-amount-label-user:split-USD')), 'owes you');
  assert.equal(variant('person-amount-label-user:split-INR'), variant('person-amount-label-user:one-INR'));
  assert.equal(variant('person-amount-label-user:one-INR'), 'bodySmall');
  // Stacked: label, amount, label, amount, in currency order.
  const order = nodes(byTestId(tree, 'person-amounts-user:split')).filter(n => n.type === 'Text').map(n => n.props.testID);
  assert.deepEqual(order, ['person-amount-label-user:split-INR', 'person-amount-user:split-INR', 'person-amount-label-user:split-USD', 'person-amount-user:split-USD']);
  // Same direction: one shared label, amounts stacked under it.
  const sameOrder = nodes(byTestId(tree, 'person-amounts-user:same')).filter(n => n.type === 'Text').map(n => n.props.testID);
  assert.deepEqual(sameOrder, ['person-amount-label-user:same-INR', 'person-amount-user:same-INR', 'person-amount-user:same-USD']);
  // Display only: amounts and spoken label are unchanged (the label carries the
  // person status from the shared status chip, here "Name only").
  assert.equal(byTestId(tree, 'person-row-user:split').props.accessibilityLabel, "Meera, Name only, Meera's flat, you owe ₹431.20, owes you $5");
});

test('People badge has a 2 px ring in the pill surface colour (light and dark)', () => {
  for (const dark of [false, true]) {
    const app = harness({ dark });
    const colors = app.theme.colors;
    const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
      activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {}, badges: { people: 3 },
    });
    const badge = flatten(byTestId(tree, 'nav-tab-people-badge').props.style);
    assert.equal(badge.borderWidth, 2);
    assert.equal(badge.borderColor, dark ? colors.elevation.level2 : colors.surface);
    assert.equal(badge.minWidth - 2 * badge.borderWidth, 16, 'badge face stays 16 px');
  }
});

test('People badge uses the accent (not error red) with readable ink in light and dark', () => {
  const { contrastRatio } = harness().load('utils/colorContrast.ts');
  for (const dark of [false, true]) {
    const app = harness({ dark });
    const colors = app.theme.colors;
    const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
      activeTab: 'groups', onTabPress: () => {}, onSplitPress: () => {}, badges: { people: 3 },
    });
    const badge = byTestId(tree, 'nav-tab-people-badge');
    const background = flatten(badge.props.style).backgroundColor;
    const ink = flatten(nodes(badge).find(n => n.type === 'Text').props.style).color;
    assert.equal(background, colors.primary);
    assert.equal(ink, colors.onPrimary);
    assert.notEqual(background, colors.error, 'red means "you owe"');
    assert.ok(contrastRatio(ink, background) >= 4.5, `${ink} on ${background} (${dark ? 'dark' : 'light'})`);
    assert.ok(contrastRatio(background, dark ? colors.elevation.level2 : colors.surface) >= 3, 'badge stands out from the pill');
  }
});

test('People badge counts 1-9 then 9+, and the tab says how many need you', () => {
  const app = harness();
  const { floatingNavBadgeText, floatingNavTabLabel } = app.load('components/FloatingNavBar.tsx');
  assert.deepEqual([1, 3, 9, 10, 42].map(floatingNavBadgeText), ['1', '3', '9', '9+', '9+']);
  for (const [count, badgeText, label] of [[3, '3', 'People, 3 need you'], [10, '9+', 'People, 10 need you'], [1, '1', 'People, 1 needs you']]) {
    const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
      activeTab: 'people', onTabPress: () => {}, badges: { people: count },
    });
    assert.equal(text(byTestId(tree, 'nav-tab-people-badge')), badgeText);
    assert.equal(byTestId(tree, 'nav-tab-people').props.accessibilityLabel, label);
    assert.equal(byTestId(tree, 'nav-tab-people-badge').props.importantForAccessibility, 'no-hide-descendants', 'count is spoken once, in the tab label');
  }
  assert.equal(floatingNavTabLabel('People', 0), 'People');
});

function appBranch(start, end) {
  const source = readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
  const from = source.indexOf(start);
  assert.ok(from > 0, start);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, end);
  return source.slice(from, to);
}

test('pushed screens with a back arrow hide the floating nav and Split; tab roots keep them', () => {
  const settle = appBranch('if (currentRoute === "settlements") {', 'if (currentRoute === "person"');
  assert.match(settle, /<AllSettlementsScreen [^>]*onBack=\{goToGroups\}/, 'Settle up has its back arrow');
  assert.doesNotMatch(settle, /renderPeopleShellNav|FloatingNavBar|openGlobalExpense|peopleShellExpenseForm/, 'no nav or Split on Settle up');

  const group = appBranch('<GroupDetailsScreen', '{showAddMember && selectedGroup && (');
  assert.match(group, /onBack=\{/);
  assert.doesNotMatch(group, /renderPeopleShellNav/, 'no nav or Split inside a group');
  assert.doesNotMatch(group, /BottomNavBar/, 'no old bar in a group either');

  const tabs = appBranch('const shellListPadding = floatingNavListClearance(peopleNavHeight);', '{peopleShellExpenseForm}');
  assert.match(tabs, /\{renderPeopleShellNav\(peopleTab, \{[^}]*overlay: true,\s*\}\)\}/, 'nav is back on the tab root');
  assert.match(tabs, /onSettleUp=\{goToSettlements\}/, 'Settle up is opened from the tab root');

  const profile = appBranch('if (currentRoute === "profile") {', '// Show Splitwise import screen');
  assert.doesNotMatch(profile, /onBack=/, 'Profile has no back arrow, so it keeps the nav as its way back');
  assert.match(profile, /renderPeopleShellNav\(null\)/);
});

test('the guest sees the snackbar or the "Save your data" pill, never both', async () => {
  const shell = await guestGroupsTree(groupsProps({ listBottomPadding: 100 }));
  assert.ok(byTestId(shell.tree, 'guest-snackbar-shell-slot'), 'snackbar is showing');
  assert.equal(nodes(shell.tree).filter(n => n.type === 'GuestSaveChip').length, 0, 'no pill while the snackbar shows');
});

// Slice 4b (Design Q5): a group with no bills is new, not settled.
const ACTIVITY = { actor: 'Asha', action: 'added', subject: 'Dinner', at: '2026-12-01T10:00:00Z' };
const Q5_GROUPS = [
  { id: 'fresh', name: 'Fresh flat', user_status: 'active', archived_at: null, members: [], last_activity: null },
  { id: 'even', name: 'Goa trip', user_status: 'active', archived_at: null, members: [], last_activity: ACTIVITY },
  { id: 'owed', name: 'Office lunch', user_status: 'active', archived_at: null, members: [], last_activity: ACTIVITY },
];
const Q5_BALANCES = {
  fresh: [],
  even: [{ user_id: 'me', participant_id: 'p-me', amount: 0, currency: 'INR' }],
  owed: [{ user_id: 'me', participant_id: 'p-me', amount: 250, currency: 'INR' }],
};

function q5Tree(props, options = {}) {
  const app = groupsHarness({ groups: Q5_GROUPS, balanceRows: Q5_BALANCES, balancesReady: true, ...options });
  return { app, tree: app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen', props) };
}

test('an empty group is active with "Add the first bill"; only groups with bills fold under Settled', () => {
  const opened = [];
  const added = [];
  const { tree } = q5Tree(groupsProps({
    onGroupPress: g => opened.push(g.id),
    onAddFirstBill: g => added.push(g.id),
  }));
  const cards = nodes(tree).filter(n => n.type === 'GroupDenseCard');
  assert.deepEqual(cards.map(n => n.props.group.id), ['fresh', 'owed'], 'empty group and open balance are active; settled is folded');
  const fold = nodes(tree).find(n => n.type === 'SettledFoldRow');
  assert.equal(fold.props.count, 1, 'Settled · 1 is the settled group with bills');

  const fresh = cards.find(n => n.props.group.id === 'fresh');
  const owed = cards.find(n => n.props.group.id === 'owed');
  assert.equal(typeof fresh.props.onAddFirstBill, 'function');
  assert.equal(owed.props.onAddFirstBill, undefined, 'a group with an open balance keeps its balance row');
  fresh.props.onAddFirstBill();
  assert.deepEqual(added, ['fresh'], 'opens the add-expense flow for that group');
  assert.deepEqual(opened, [], 'not just the group page');
});

test('before balances load, an empty group already reads "No bills yet"', () => {
  const { tree } = q5Tree(groupsProps(), { balancesReady: false });
  const cards = nodes(tree).filter(n => n.type === 'GroupDenseCard');
  assert.deepEqual(cards.map(n => n.props.group.id), ['fresh', 'even', 'owed']);
  assert.equal(typeof cards[0].props.onAddFirstBill, 'function');
  assert.equal(cards[1].props.onAddFirstBill, undefined);
  assert.equal(nodes(tree).find(n => n.type === 'SettledFoldRow'), undefined);
});

function denseCardHarness(display, options = {}) {
  return harness({
    ...options,
    extraOverrides: {
      './DenseListCard': { DenseListCard: 'DenseListCard' },
      './AvatarStack': { AvatarStack: 'AvatarStack', DenseAvatarSlot: 'DenseAvatarSlot' },
      './Skeleton': { Skeleton: 'Skeleton' },
      './GroupBalanceBadge': { GroupListBalanceBits: ({ children }) => children(display) },
    },
  });
}

test('empty group row: "No bills yet", no amount, and a 48 pt "Add the first bill" button on the name column, outside the row tap', () => {
  for (const [width, dark] of [[320, false], [393, true]]) {
    const app = denseCardHarness({ kind: 'even' }, { width, dark });
    let added = 0;
    let opened = 0;
    const tree = app.render('components/GroupDenseCard.tsx', 'GroupDenseCard', {
      group: Q5_GROUPS[0], currentUserId: 'me', balances: [], loading: false,
      onPress: () => { opened += 1; }, onAddFirstBill: () => { added += 1; },
    });
    const card = nodes(tree).find(n => n.type === 'DenseListCard');
    assert.equal(text(byTestId(tree, 'group-subline-fresh')), 'No bills yet');
    assert.doesNotMatch(text(card), /Settled/);
    assert.match(card.props.accessibilityLabel, /^Fresh flat, No bills yet/);
    const footer = card.props.footer;
    const button = byTestId(footer, 'add-first-bill-fresh');
    assert.equal(button.type, 'Pressable');
    assert.equal(text(button), 'Add the first bill');
    assert.equal(button.props.accessibilityRole, 'button');
    assert.equal(button.props.accessibilityLabel, 'Add the first bill to Fresh flat');
    const target = flatten(button.props.style({ pressed: false }));
    assert.ok(target.minHeight >= 48, '48 dp / 44 pt touch target');
    assert.equal(target.alignItems, 'center', 'the label is centred in the target');
    // One text column: footer inset == card padding + reserved avatar column + gap == the name's x.
    const footerStyle = flatten(footer.props.style);
    assert.equal(footerStyle.paddingLeft, 16 + (36 + 26) + 12);
    const label = nodes(button).find(n => n.type === 'Text');
    assert.equal(flatten(label.props.style).fontSize, undefined, 'the text is not enlarged');
    const icon = nodes(button).find(n => n.type === 'Icon');
    assert.equal(icon.props.source, 'plus');
    assert.equal(flatten(nodes(button).find(n => n.type === 'View' && nodes(n).some(c => c.type === 'Icon'))?.props.style).marginLeft, -4, 'the + glyph ink starts on the name column');
    assert.equal(nodes(card.props.children).filter(n => n.props?.testID === 'add-first-bill-fresh').length, 0, 'the button is not nested in the row tap target');
    button.props.onPress();
    card.props.onPress();
    assert.deepEqual([added, opened], [1, 1]);
  }

  // Loading balances: the empty row shows its state, not a skeleton.
  const loadingTree = denseCardHarness({ kind: 'loading' }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', {
    group: Q5_GROUPS[0], loading: true, onPress: () => {}, onAddFirstBill: () => {},
  });
  assert.equal(nodes(loadingTree).filter(n => n.type === 'Skeleton').length, 0);

  // A normal settled row is unchanged.
  const settledTree = denseCardHarness({ kind: 'even' }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', {
    group: Q5_GROUPS[1], loading: false, onPress: () => {},
  });
  assert.equal(text(byTestId(settledTree, 'group-subline-even')), 'Settled');
  assert.equal(nodes(settledTree).find(n => n.type === 'DenseListCard').props.footer, undefined);
});

test('App: "Add the first bill" opens the group\'s own add-expense form', () => {
  const helper = appBranch('const openFirstBillForGroup = (group: Group) => {', '};');
  assert.match(helper, /handleGroupPress\(group\)/);
  assert.match(helper, /setEditingTransaction\(null\)/);
  assert.match(helper, /setTransactionReturnRoute\("group-details"\)/);
  assert.match(helper, /setCurrentRoute\("transaction-form"\)/);
  const tabs = appBranch('const shellListPadding = floatingNavListClearance(peopleNavHeight);', '{peopleShellExpenseForm}');
  assert.match(tabs, /onAddFirstBill=\{openFirstBillForGroup\}/);
});

// --- Slice 10: "Pay {first}" on the balance card ---------------------------

const PAY_YOU = 'u-you';

// Clubbed settle lines as usePeopleSettlements returns them (before per-currency grouping).
function clubbed(app, contexts) {
  const { clubPersonSettlements } = app.load('utils/peopleSettlements.ts');
  const { createPreviewRateBook } = app.load('utils/previewRates.ts');
  const rateBook = createPreviewRateBook();
  return clubPersonSettlements(contexts.map(([groupId, groupName, balances]) => ({
    groupId, groupName, balances, unifyEnabled: false, settlementCurrency: 'INR', rateBook, defaultCurrency: 'INR',
  })), PAY_YOU);
}
const payYou = (groupId, amount, currency = 'INR') => ({ user_id: PAY_YOU, participant_id: `p-you-${groupId}`, full_name: 'You', amount, currency });
const payRohan = (groupId, amount, currency = 'INR') => ({ user_id: 'u-rohan', participant_id: `p-rohan-${groupId}`, full_name: 'Rohan Mehta', amount, currency });
const payAsha = (groupId, amount, currency = 'INR') => ({ user_id: 'u-asha', participant_id: `p-asha-${groupId}`, full_name: 'Asha Rao', amount, currency });
const ROHAN_ONLY = [['goa', 'Goa trip', [payYou('goa', -1050), payRohan('goa', 1050)]]];
const activeGroups = (...ids) => ids.map(id => ({ id, name: id, user_status: 'active' }));

// The People home container with its real hooks wired to fixtures.
function payHome({ contexts = ROHAN_ONLY, groups = activeGroups('goa'), profiles = { 'u-rohan': 'rohan@okbank' }, profilesState = {}, harnessOptions = {} } = {}) {
  const lookups = [];
  const saved = [];
  let people = [];
  const app = harness({
    ...harnessOptions,
    extraOverrides: {
      '../hooks/useGroups': { useGroups: () => ({ data: groups }) },
      '../hooks/usePeopleSettlements': { usePeopleSettlements: () => ({ people, preferredCurrency: 'INR', isLoading: false, refetch: async () => {} }) },
      '../hooks/useUserProfiles': {
        useUserProfiles: ids => {
          lookups.push(ids);
          const data = new Map(ids.filter(id => id in profiles).map(id => [id, { id, upi_id: profiles[id] }]));
          return { data, isLoading: false, error: null, ...profilesState };
        },
      },
      '../hooks/useSettlements': { useCreateSettlement: () => ({ mutate: async data => { saved.push(data); } }) },
      '../contexts/AuthContext': { useAuth: () => ({ user: { id: PAY_YOU } }) },
      ...(harnessOptions.extraOverrides ?? {}),
    },
  });
  people = clubbed(app, contexts);
  const props = { onCreateGroup: async () => {}, onSettleUp: () => {}, onSplitPress: () => {}, onOpenGroup: () => {}, onOpenPerson: () => {} };
  return { app, lookups, saved, render: () => app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeScreen', props) };
}
const settleForms = tree => nodes(tree).filter(n => n.type === 'SettlementFormScreen');

test('card Pay: one INR payee with a UPI ID shows "Pay Rohan ₹1,050" and opens the existing settle form for that group, INR and amount', async () => {
  const home = payHome();
  let tree = home.render();
  assert.deepEqual(home.lookups.at(-1), ['u-rohan'], 'only the one payee is looked up');
  const card = byTestId(tree, 'people-balance-card');
  const pay = byTestId(card, 'people-card-pay');
  assert.ok(pay, 'Pay is on the balance card');
  assert.equal(text(pay), 'Pay Rohan ₹1,050');
  assert.equal(pay.props.accessibilityRole, 'button');
  assert.equal(pay.props.accessibilityLabel, 'Pay Rohan ₹1,050 with a UPI app');
  assert.equal(pay.props.accessibilityHint, 'Pay ₹1,050 to Rohan with your UPI app on the next screen. When you come back, we ask if it went through.');
  assert.ok(byTestId(card, 'people-settle-up'), 'Settle up stays');
  assert.equal(settleForms(tree).length, 0, 'no form until Pay is tapped');

  pay.props.onPress();
  tree = home.render();
  const [form] = settleForms(tree);
  assert.ok(form, 'Pay opens the existing SettlementFormScreen');
  assert.equal(form.props.visible, true);
  assert.equal(form.props.groupId, 'goa');
  assert.equal(form.props.groupName, 'Goa trip');
  assert.equal(form.props.initialCurrency, 'INR');
  assert.equal(form.props.defaultCurrency, 'INR');
  assert.equal(form.props.initialAmount, 1050);
  assert.equal(form.props.fromParticipantId, 'p-you-goa', 'you pay');
  assert.equal(form.props.toParticipantId, 'p-rohan-goa');
  assert.equal(form.props.balance.user_id, 'u-rohan', 'the form looks the UPI ID up again itself');
  assert.equal(form.props.balance.amount, -1050);
  assert.equal(form.props.currentUserId, PAY_YOU);
  assert.equal(form.props.remindLabel, undefined, 'no Remind when you owe');
  assert.equal(home.saved.length, 0, 'opening the form records nothing');

  // Saving goes through the existing create call, then the form closes.
  await form.props.onSave({ group_id: 'goa', from_participant_id: 'p-you-goa', to_participant_id: 'p-rohan-goa', amount: 1050, currency: 'INR' });
  assert.deepEqual(home.saved.map(s => [s.group_id, s.amount, s.currency]), [['goa', 1050, 'INR']]);
  assert.equal(settleForms(home.render()).length, 0, 'form closes after saving');
});

test('card Pay hides when the payee or the debt cannot take a UPI payment; Settle up still works', () => {
  const ravi = 'e2222222-2222-2222-2222-222222222222';
  const cases = {
    'two INR payees': { contexts: [['goa', 'Goa trip', [payYou('goa', -1550), payRohan('goa', 1050), payAsha('goa', 500)]]], profiles: { 'u-rohan': 'rohan@okbank', 'u-asha': 'asha@okbank' } },
    'USD only': { contexts: [['goa', 'Goa trip', [payYou('goa', -40, 'USD'), payRohan('goa', 40, 'USD')]]] },
    'INR owed to you, USD you owe': { contexts: [['goa', 'Goa trip', [payYou('goa', 1200), payYou('goa', -40, 'USD'), payRohan('goa', -1200), payRohan('goa', 40, 'USD')]]] },
    'INR and USD you owe': { contexts: [['goa', 'Goa trip', [payYou('goa', -250), payYou('goa', -40, 'USD'), payRohan('goa', 250), payRohan('goa', 40, 'USD')]]] },
    'name only': { contexts: [['goa', 'Goa trip', [payYou('goa', -500), { user_id: ravi, participant_id: ravi, full_name: 'Ravi', amount: 500, currency: 'INR' }]]], profiles: { [ravi]: 'ravi@upi' } },
    invited: { contexts: [['goa', 'Goa trip', [payYou('goa', -500), { user_id: ravi, participant_id: ravi, full_name: 'Ravi', email: 'ravi@example.test', amount: 500, currency: 'INR' }]]], profiles: { [ravi]: 'ravi@upi' } },
    'no UPI ID': { profiles: {} },
    'blank UPI ID': { profiles: { 'u-rohan': '   ' } },
    'UPI ID loading': { profilesState: { isLoading: true } },
    'UPI ID failed': { profilesState: { error: new Error('offline') } },
    'debt only in a left group': { groups: [{ id: 'goa', name: 'goa', user_status: 'left' }] },
  };
  for (const [name, options] of Object.entries(cases)) {
    const home = payHome(options);
    const settles = [];
    const tree = home.render();
    assert.equal(byTestId(tree, 'people-card-pay'), undefined, `${name}: no Pay`);
    assert.doesNotMatch(text(tree), /UPI/, `${name}: no UPI promise`);
    if (['USD only', 'INR owed to you, USD you owe', 'name only', 'invited', 'debt only in a left group'].includes(name)) {
      assert.deepEqual(home.lookups.at(-1), [], `${name}: no UPI ID lookup`);
    }
    const settle = byTestId(tree, 'people-settle-up');
    if (settle) {
      // The view's Settle up is the container prop, untouched by slice 10.
      const view = harness().render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ onSettleUp: () => settles.push(name) }).props);
      byTestId(view, 'people-settle-up').props.onPress();
      assert.deepEqual(settles, [name]);
    }
  }
});

test('card Pay needs the signed-in user and a save handler; without them the view shows no Pay', () => {
  const app = harness();
  const { peopleCardPay, peopleCardPayCandidate } = app.load('utils/peopleCardPay.ts');
  const { peopleBalancesByCurrency } = app.load('utils/peopleBalances.ts');
  const people = peopleBalancesByCurrency(clubbed(app, ROHAN_ONLY), { groups: activeGroups('goa') });
  const cardPay = peopleCardPay(peopleCardPayCandidate(people, { groups: activeGroups('goa') }), 'rohan@okbank');
  assert.ok(cardPay);
  // A fresh harness per render: hook state is positional.
  const view = props => harness().render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ people, ...props }).props);
  assert.ok(byTestId(view({ cardPay, currentUserId: PAY_YOU, onRecordSettlement: async () => {} }), 'people-card-pay'));
  assert.equal(byTestId(view({ cardPay, onRecordSettlement: async () => {} }), 'people-card-pay'), undefined);
  assert.equal(byTestId(view({ cardPay, currentUserId: PAY_YOU }), 'people-card-pay'), undefined);
  assert.equal(byTestId(view({ currentUserId: PAY_YOU, onRecordSettlement: async () => {} }), 'people-card-pay'), undefined);
});

test('card Pay at 320 px, 200% text and in dark mode: full-width row, 48dp, wraps, readable', () => {
  const { contrastRatio } = harness().load('utils/colorContrast.ts');
  for (const harnessOptions of [{ width: 320 }, { fontScale: 2 }, { width: 320, fontScale: 2 }, { dark: true }, { dark: true, width: 320, fontScale: 2 }]) {
    const home = payHome({ harnessOptions, contexts: [['goa', 'Goa trip', [payYou('goa', -105000.5), { ...payRohan('goa', 105000.5), full_name: 'Venkataraghavan Subramaniam' }]]] });
    const tree = home.render();
    const { BALANCE_CARD_COLORS } = home.app.load('screens/PeopleHomeScreen.tsx');
    const card = byTestId(tree, 'people-balance-card');
    const pay = byTestId(card, 'people-card-pay');
    assert.ok(pay, JSON.stringify(harnessOptions));
    assert.equal(pay.props.accessibilityLabel, 'Pay Venkataraghavan ₹1,05,000.50 with a UPI app');
    const style = flatten(pay.props.style);
    assert.equal(style.alignSelf, 'stretch', 'its own full-width row below the figures');
    assert.ok(style.minHeight >= 48);
    assert.equal(style.height, undefined);
    assert.equal(style.width, undefined);
    // It is a direct child of the card, after the figures, never beside Settle up.
    const cardChildren = React.Children.toArray(card.props.children);
    assert.equal(cardChildren.at(-1).props.testID, 'people-card-pay');
    assert.ok(!nodes(cardChildren.at(-1)).some(n => n.props?.testID === 'people-settle-up'));
    const label = nodes(pay).find(n => n.type === 'Text');
    assert.equal(text(label), 'Pay Venkataraghavan ₹1,05,000.50');
    assert.equal(label.props.numberOfLines, undefined, 'wraps, never truncates');
    assert.notEqual(label.props.allowFontScaling, false);
    assert.equal(flatten(label.props.style).flexShrink, 1);
    const background = flatten(card.props.style).backgroundColor;
    assert.equal(flatten(label.props.style).color, BALANCE_CARD_COLORS.payInk);
    assert.ok(contrastRatio(BALANCE_CARD_COLORS.payInk, background) >= 4.5, `label on ${background}`);
    assert.ok(contrastRatio(style.borderColor, background) >= 3, `outline ${style.borderColor} on ${background}`);
    const icon = nodes(pay).find(n => n.type === 'Icon');
    assert.equal(icon.props.color, BALANCE_CARD_COLORS.payInk);
  }
});

test('the shared settle hand-off is used by the People card and the Person screen, and App.tsx never sees it', () => {
  const read = file => readFileSync(path.join(__dirname, '..', file), 'utf8');
  const home = read('screens/PeopleHomeScreen.tsx');
  const person = read('screens/PersonScreen.tsx');
  for (const source of [home, person]) {
    assert.match(source, /from "\.\/PeopleSettleForm"/);
    assert.match(source, /<PeopleSettleForm/);
    assert.match(source, /usePayeeUpiId\(/);
    assert.match(source, /usePeopleRecordSettlement\(\)/);
    assert.doesNotMatch(source, /<SettlementFormScreen/, 'no second copy of the hand-off');
    assert.doesNotMatch(source, /useCreateSettlement/);
  }
  const app = read('App.tsx');
  assert.doesNotMatch(app, /PeopleSettleForm|noPayeeUpiIdNote|peopleCardPay/, 'flag-off paths never get the People-only note or card Pay');
  // PeopleHomeScreen itself is rendered only by the shell (covered above); no new App wiring.
  assert.equal((app.match(/<PeopleHomeScreen\b/g) ?? []).length, 1);
});

// --- #717: Groups list direct rows at 320 px -------------------------------

const DIRECT_ROWS = [
  {
    kind: 'person', groupIds: ['d-rohan'], title: 'Direct · Rohan Verma', name: 'Rohan Verma',
    count: 1, subtitle: 'Last bill 3 days ago at the Saturday market', amount: -1234.5, currency: 'INR', tone: 'owe',
  },
  {
    kind: 'grouped', groupIds: ['d1', 'd2', 'd3', 'd4'], title: 'Direct · 4 people', name: '',
    count: 4, subtitle: null, amount: 12345, currency: 'INR', tone: 'owed',
  },
];

function directRowsHarness(env = {}, rows = DIRECT_ROWS) {
  const quickSettle = harness().load('utils/quickSettle.ts');
  return groupsHarness({
    ...env,
    overrides: {
      '../utils/quickSettle': {
        ...quickSettle,
        buildDirectHomeRows: () => rows,
      },
    },
  });
}

test('#717 at 320 px: direct titles wrap to 2 lines, sublines stay on one', () => {
  const tree = directRowsHarness({ width: 320 }).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
  for (const id of ['d-rohan', 'd1']) {
    const title = byTestId(tree, `direct-row-title-${id}`);
    const subline = byTestId(tree, `direct-row-subline-${id}`);
    assert.equal(title.props.numberOfLines, 2, `${id} title wraps to 2 lines like the group cards`);
    assert.equal(title.props.ellipsizeMode, 'tail');
    assert.equal(subline.props.numberOfLines, 1, `${id} subline is one line, not a wrapping column`);
    assert.equal(subline.props.ellipsizeMode, 'tail');
  }
  // #744: at 320 px a long activity with no time no longer tails off into a
  // few letters; only the direction shows. The label keeps the whole subtitle.
  assert.equal(text(byTestId(tree, 'direct-row-subline-d-rohan')), 'You owe');
  assert.equal(text(byTestId(tree, 'direct-row-subline-d1')), "You're owed", 'the grouped row keeps its subline words');
  // The name column keeps the width the amount does not use; the amount is capped at half the row.
  const body = byTestId(tree, 'direct-row-body-d1');
  const [textColumn] = React.Children.toArray(body.props.children);
  assert.equal(flatten(textColumn.props.style).flex, 1);
  assert.equal(flatten(textColumn.props.style).minWidth, 0);
  const amounts = flatten(byTestId(tree, 'direct-row-amounts-d1').props.style);
  assert.equal(amounts.flexShrink, 0);
  assert.equal(amounts.maxWidth, '50%');
  assert.equal(flatten(body.props.style).flexDirection, 'row');
});

test('#717 the right side is only the bold amount, like the group cards', () => {
  const tree = directRowsHarness({ width: 320 }).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
  for (const [id, amount] of [['d-rohan', '₹1,234.50'], ['d1', '₹12,345']]) {
    const texts = nodes(byTestId(tree, `direct-row-amounts-${id}`)).filter(n => n.type === 'Text');
    assert.deepEqual(texts.map(text), [amount], `${id}: no "You owe"/"You're owed" label over the amount`);
    const style = flatten(texts[0].props.style);
    assert.equal(texts[0].props.variant, 'titleSmall');
    assert.equal(style.fontWeight, '700');
    assert.equal(style.textAlign, 'right');
    assert.ok(style.color, 'coloured by direction');
  }
  assert.equal(byTestId(tree, 'direct-row-label-d1'), undefined, 'no separate label Text');
  assert.notEqual(
    flatten(byTestId(tree, 'direct-row-amount-d1').props.style).color,
    flatten(byTestId(tree, 'direct-row-amount-d-rohan').props.style).color,
    'owed and owe use different colours',
  );
  // Screen readers still hear the whole phrase once (label unchanged from main).
  assert.match(byTestId(tree, 'direct-grouped-row').props.accessibilityLabel, /^Direct · 4 people, You're owed ₹12,345$/);
  assert.match(byTestId(tree, 'direct-row-d-rohan').props.accessibilityLabel, /^Direct · Rohan Verma, Last bill 3 days ago at the Saturday market, You owe ₹1,234\.50$/);
});

test('#717 every direct row with an amount says owe/owed in words, not colour alone', () => {
  const rows = [
    { kind: 'person', groupIds: ['d-act-owe'], title: 'Direct · Rohan', name: 'Rohan', count: 1, subtitle: 'Dinner · 2d ago', amount: -500, currency: 'INR', tone: 'owe' },
    { kind: 'person', groupIds: ['d-act-owed'], title: 'Direct · Meera', name: 'Meera', count: 1, subtitle: 'Cab · today', amount: 250, currency: 'INR', tone: 'owed' },
    { kind: 'person', groupIds: ['d-dir'], title: 'Direct · Kabir', name: 'Kabir', count: 1, subtitle: "You're owed", amount: 90, currency: 'INR', tone: 'owed' },
    { kind: 'person', groupIds: ['d-none'], title: 'Direct · Ira', name: 'Ira', count: 1, subtitle: null, amount: -40, currency: 'INR', tone: 'owe' },
    { kind: 'grouped', groupIds: ['d7', 'd8'], title: 'Direct · 2 people', name: '', count: 2, subtitle: null, amount: -75, currency: 'INR', tone: 'owe' },
  ];
  for (const env of [{ width: 320 }, { width: 393 }]) {
    const tree = directRowsHarness(env, rows).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
    for (const row of rows) {
      const id = row.groupIds[0];
      assert.match(text(byTestId(tree, `direct-row-subline-${id}`)), /^(You owe|You're owed)( · |$)/, `${id}: direction leads the subline`);
    }
    // Activity rows: "<direction> · <activity>".
    assert.equal(text(byTestId(tree, 'direct-row-subline-d-act-owe')), 'You owe · Dinner · 2d ago');
    assert.equal(text(byTestId(tree, 'direct-row-subline-d-act-owed')), "You're owed · Cab · today");
    // Subline already is the direction: not repeated.
    assert.equal(text(byTestId(tree, 'direct-row-subline-d-dir')), "You're owed");
    assert.equal(text(byTestId(tree, 'direct-row-subline-d-none')), 'You owe');
    assert.equal(text(byTestId(tree, 'direct-row-subline-d7')), 'You owe');
    // Right side stays the bare amount.
    assert.equal(text(byTestId(tree, 'direct-row-amount-d-act-owe')), '₹500');
    // Labels unchanged from main: the direction appears once, in the words.
    assert.equal(byTestId(tree, 'direct-row-d-act-owe').props.accessibilityLabel, 'Direct · Rohan, Dinner · 2d ago, You owe ₹500');
    assert.equal(byTestId(tree, 'direct-row-d-dir').props.accessibilityLabel, "Direct · Kabir, You're owed, You're owed ₹90");
    assert.equal(byTestId(tree, 'direct-grouped-row').props.accessibilityLabel, 'Direct · 2 people, You owe ₹75');
  }
});

test('#717 rows without an amount show no word twice', () => {
  const rows = [
    { kind: 'person', groupIds: ['d-mix'], title: 'Direct · Asha', name: 'Asha', count: 1, subtitle: 'Last bill today', amount: null, currency: null, tone: 'mixed' },
    { kind: 'grouped', groupIds: ['d5', 'd6'], title: 'Direct · 2 people', name: '', count: 2, subtitle: null, amount: null, currency: null, tone: 'mixed' },
  ];
  const tree = directRowsHarness({ width: 320 }, rows).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
  // Subline already says "Mixed": the right side stays empty, like a settled group card.
  assert.equal(text(byTestId(tree, 'direct-row-subline-d5')), 'Mixed');
  assert.equal(byTestId(tree, 'direct-row-amounts-d5'), undefined);
  // Subline is activity text: the word shows on the right, muted.
  const mixed = byTestId(tree, 'direct-row-amount-d-mix');
  assert.equal(text(mixed), 'Mixed');
  assert.equal(flatten(mixed.props.style).fontWeight, '700');
  assert.match(byTestId(tree, 'direct-grouped-row').props.accessibilityLabel, /, Mixed$/);
});

test('#717 at large text: amounts move below the name instead of breaking a word', () => {
  const tree = directRowsHarness({ width: 320, fontScale: 2 }).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
  const body = flatten(byTestId(tree, 'direct-row-body-d1').props.style);
  assert.equal(body.flexDirection, 'column');
  const amounts = flatten(byTestId(tree, 'direct-row-amounts-d1').props.style);
  assert.equal(amounts.alignItems, 'flex-start');
  assert.equal(amounts.maxWidth, undefined, 'full width below the name');
  assert.equal(byTestId(tree, 'direct-row-subline-d1').props.numberOfLines, 1);
  assert.equal(flatten(byTestId(tree, 'direct-row-amount-d1').props.style).textAlign, 'left');
  // Like GroupDenseCard: no title line limit at large text.
  for (const id of ['d-rohan', 'd1']) {
    assert.equal(byTestId(tree, `direct-row-title-${id}`).props.numberOfLines, undefined, `${id} title is not cut at large text`);
  }
});

test('#717 direct rows use the same column rules as the People rows', () => {
  for (const env of [{ width: 320 }, { width: 320, fontScale: 2 }]) {
    const groupsTree = directRowsHarness(env).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
    const peopleTree = harness(env).render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
    const direct = flatten(byTestId(groupsTree, 'direct-row-amounts-d1').props.style);
    const people = flatten(byTestId(peopleTree, 'person-amounts-user:priya').props.style);
    assert.deepEqual(direct, people, `amount column, fontScale ${env.fontScale ?? 1}`);
  }
  // People rows render as before: the shared layout carries the same values.
  const { BALANCE_ROW_LAYOUT } = harness().load('utils/balanceRowLayout.ts');
  assert.deepEqual(BALANCE_ROW_LAYOUT.rowAmounts, { alignItems: 'flex-end', flexShrink: 0, maxWidth: '50%' });
  assert.deepEqual(BALANCE_ROW_LAYOUT.rowText, { flex: 1, minWidth: 0, gap: 2 });
});

test('#717 the grouped direct row gets the same fix (shared row)', () => {
  const tree = directRowsHarness({ width: 320 }).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
  assert.equal(byTestId(tree, 'direct-row-subline-d1').props.numberOfLines, 1);
  assert.equal(byTestId(tree, 'direct-row-title-d1').props.numberOfLines, 2);
  assert.deepEqual(nodes(byTestId(tree, 'direct-row-amounts-d1')).filter(n => n.type === 'Text').map(text), ['₹12,345']);
});

// --- Largest text size (#724) ----------------------------------------------

test('#724 floating nav at the largest text stays ONE row (tab-bar convention): capped labels, icons, badge, named Split', () => {
  const { FLOATING_NAV_LABEL_MAX_FONT_SCALE, FLOATING_NAV_BADGE_MAX_FONT_SCALE, floatingNavLayout } = harness().load('components/FloatingNavBar.tsx');
  assert.equal(FLOATING_NAV_LABEL_MAX_FONT_SCALE, 1.3);
  // The width arithmetic in FloatingNavBar.tsx, as cases.
  assert.deepEqual(floatingNavLayout(402, 3.1), { labelMaxFontScale: 1.3, showTabLabels: true, showSplitWord: true });
  assert.deepEqual(floatingNavLayout(393, 3.1), { labelMaxFontScale: 1.3, showTabLabels: true, showSplitWord: true });
  assert.deepEqual(floatingNavLayout(375, 3.1), { labelMaxFontScale: 1.3, showTabLabels: true, showSplitWord: false });
  // Review B1: below 360 pt the tabs keep their labels (Android has no large
  // content viewer); the Split word is dropped instead, as at default text.
  assert.deepEqual(floatingNavLayout(359, 3.1), { labelMaxFontScale: 1.3, showTabLabels: true, showSplitWord: false });
  assert.deepEqual(floatingNavLayout(320, 3.1), { labelMaxFontScale: 1.3, showTabLabels: true, showSplitWord: false });
  assert.deepEqual(floatingNavLayout(320, 1.3), { labelMaxFontScale: 1.3, showTabLabels: true, showSplitWord: false });
  // Only narrower than any current phone does a whole label no longer fit its slot.
  assert.deepEqual(floatingNavLayout(305, 3.1), { labelMaxFontScale: 1.3, showTabLabels: false, showSplitWord: false });
  assert.deepEqual(floatingNavLayout(393, 1), { labelMaxFontScale: undefined, showTabLabels: true, showSplitWord: true });
  assert.deepEqual(floatingNavLayout(320, 1), { labelMaxFontScale: undefined, showTabLabels: true, showSplitWord: false });

  for (const [width, fontScale] of [[402, 3.1], [320, 3.1], [320, 1.3]]) {
    const app = harness({ width, fontScale });
    const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
      activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {}, badges: { people: 3 },
    });
    const tabsStyle = flatten(byTestId(tree, 'floating-nav-tabs').props.style);
    assert.equal(tabsStyle.flexDirection, 'row');
    assert.equal(tabsStyle.flexWrap, undefined, `${width}: one row, never stacked rows`);
    const capped = [];
    for (const [key, label] of [['people', 'People'], ['groups', 'Groups'], ['activity', 'Activity']]) {
      const tab = byTestId(tree, `nav-tab-${key}`);
      const style = flatten(tab.props.style);
      assert.equal(style.flex, 1, 'three equal slots');
      assert.ok(style.minHeight >= 48);
      assert.equal(tab.props.accessibilityShowsLargeContentViewer, true, 'iOS large content viewer');
      assert.equal(tab.props.accessibilityLargeContentTitle, label);
      const icon = nodes(tab).find(n => n.type === 'Icon');
      assert.equal(icon.props.allowFontScaling, false, 'the bar icon keeps its size');
      const word = nodes(tab).find(n => n.type === 'Text' && text(n) === label);
      assert.ok(word, `${label} shown at ${width} pt x ${fontScale}`);
      assert.equal(word.props.numberOfLines, undefined);
      assert.notEqual(word.props.allowFontScaling, false);
      assert.equal(word.props.maxFontSizeMultiplier, FLOATING_NAV_LABEL_MAX_FONT_SCALE, 'capped at 1.3, so it fits its slot whole');
      capped.push(word);
    }
    assert.deepEqual(
      nodes(byTestId(tree, 'floating-nav-tabs')).filter(n => n.type === 'Text' && n.props.variant === 'labelMedium').map(text),
      ['People', 'Groups', 'Activity'],
      `${width} pt x ${fontScale}: all three labels`,
    );
    assert.equal(byTestId(tree, 'nav-tab-people').props.accessibilityLabel, 'People, 3 need you', 'spoken label unchanged');
    assert.equal(byTestId(tree, 'nav-tab-groups').props.accessibilityLabel, 'Groups');
    const badge = byTestId(tree, 'nav-tab-people-badge');
    assert.ok(badge, 'badge rendered');
    assert.equal(text(badge), '3');
    const badgeText = nodes(badge).find(n => n.type === 'Text');
    assert.equal(badgeText.props.maxFontSizeMultiplier, FLOATING_NAV_BADGE_MAX_FONT_SCALE);
    const split = byTestId(tree, 'nav-split');
    assert.equal(split.props.accessibilityLabel, 'Split a bill');
    assert.equal(split.props.accessibilityShowsLargeContentViewer, true);
    assert.equal(split.props.accessibilityLargeContentTitle, 'Split');
    const plus = nodes(split).find(n => n.type === 'Icon');
    assert.equal(plus.props.source, 'plus');
    assert.equal(plus.props.allowFontScaling, false);
    const splitWord = nodes(split).find(n => n.type === 'Text');
    if (width === 402) {
      // Room for the capped "Split" word beside the three labels.
      assert.equal(text(splitWord), 'Split');
      assert.equal(splitWord.props.maxFontSizeMultiplier, FLOATING_NAV_LABEL_MAX_FONT_SCALE);
      capped.push(splitWord);
    } else {
      // 320 pt: Split drops its word (icon only, as at default text) and keeps its spoken name.
      assert.equal(splitWord, undefined, `${width} pt x ${fontScale}: Split is icon-only`);
      assert.equal(flatten(split.props.style).width, 64, 'a 64 pt round button');
    }
    capped.push(badgeText);
    // Caps only on the tab and Split labels (plus the existing badge cap).
    const cappedTexts = capped.map(text);
    for (const node of nodes(tree).filter(n => n.type === 'Text')) {
      if (!cappedTexts.includes(text(node))) assert.equal(node.props.maxFontSizeMultiplier, undefined, text(node));
    }
    assert.deepEqual(
      nodes(tree).filter(n => n.type === 'Text' && n.props.maxFontSizeMultiplier !== undefined).map(text).sort(),
      [...cappedTexts].sort(),
    );
  }
  // Default text: three equal tabs, uncapped labels, as before.
  const normal = harness().render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
  });
  assert.equal(flatten(byTestId(normal, 'nav-tab-people').props.style).flex, 1);
  for (const node of nodes(normal).filter(n => n.type === 'Text')) assert.equal(node.props.maxFontSizeMultiplier, undefined);
});

test('#724 People hero amount stays on one line and shrinks to fit at the largest text', () => {
  const app = harness({ width: 393, fontScale: 3.1 });
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
  const hero = byTestId(tree, 'people-balance-net');
  assert.equal(hero.props.numberOfLines, 1, 'never split mid-number');
  assert.equal(hero.props.adjustsFontSizeToFit, true);
  const { PEOPLE_HERO_MIN_FONT_SCALE } = app.load('screens/PeopleHomeScreen.tsx');
  assert.equal(hero.props.minimumFontScale, PEOPLE_HERO_MIN_FONT_SCALE);
  assert.equal(PEOPLE_HERO_MIN_FONT_SCALE, 0.3, 'about body-text size at the largest setting; long amounts shrink, not "…"');
  assert.equal(hero.props.maxFontSizeMultiplier, undefined, 'scales with the user setting first');
  assert.notEqual(hero.props.allowFontScaling, false);
});

test('#724 "+N" on the People row group line uses the group line colour at large text', () => {
  const app = harness({ fontScale: 2 });
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
  const more = byTestId(tree, 'person-groups-more-user:arjun');
  assert.ok(more);
  assert.equal(flatten(more.props.style).color, app.theme.colors.onSurfaceVariant);
  const name = byTestId(tree, 'person-group-name-user:arjun');
  assert.equal(flatten(name.props.style).color, app.theme.colors.onSurfaceVariant, 'same as the line it continues');
});

test('#724 shell header: at large text the title gets its own full-width row below the actions (iOS large title)', () => {
  const app = harness({ fontScale: 3.1 });
  const { shellHeaderStyle, shellHeaderTitle, SHELL_HEADER_MIN_HEIGHT, SHELL_HEADER_LARGE_TITLE_INSET } = app.load('components/ShellHeaderTitle.tsx');
  const bar = shellHeaderStyle('#fff');
  assert.equal(bar.height, 'auto', 'not Paper\'s fixed 64, which clipped the avatar');
  assert.equal(bar.minHeight, SHELL_HEADER_MIN_HEIGHT);
  for (const word of ['People', 'Groups', 'Activity']) {
    const title = shellHeaderTitle(word, '#000');
    assert.equal(text(title), word);
    assert.equal(title.props.accessibilityRole, 'header');
    assert.equal(title.props.numberOfLines, 1, 'a single word never wraps mid-word');
    assert.equal(title.props.adjustsFontSizeToFit, true, 'it shrinks only as far as needed');
    assert.ok(title.props.minimumFontScale >= 0.5);
    assert.equal(title.props.maxFontSizeMultiplier, undefined, 'scales with the user setting');
    assert.notEqual(title.props.allowFontScaling, false);
  }
  const twoWords = shellHeaderTitle('Former groups', '#000');
  assert.equal(twoWords.props.numberOfLines, undefined, 'several words wrap between words');
  assert.notEqual(twoWords.props.adjustsFontSizeToFit, true);

  // People: the bar holds only the actions; the title row sits right below it.
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
  const kids = React.Children.toArray(byTestId(tree, 'people-home').props.children)
    .flatMap(k => (k.type === React.Fragment ? React.Children.toArray(k.props.children) : [k]));
  const headerIndex = kids.findIndex(n => n.type === 'Appbar.Header');
  const header = kids[headerIndex];
  assert.equal(flatten(header.props.style).height, 'auto');
  assert.equal(nodes(header).some(n => n.type === 'Appbar.Content'), false, 'no title inside the bar (it drew nothing on iOS)');
  assert.equal(nodes(header).some(n => n.props?.accessibilityRole === 'header'), false);
  const spacer = React.Children.toArray(header.props.children)[0];
  assert.equal(flatten(spacer.props.style).flex, 1, 'actions stay at the right edge');
  const row = kids[headerIndex + 1];
  assert.equal(row.props.testID, 'shell-header-large-title');
  const rowStyle = flatten(row.props.style);
  assert.equal(rowStyle.alignSelf, 'stretch', 'definite width: the screen column, minus the insets');
  assert.equal(rowStyle.paddingHorizontal, SHELL_HEADER_LARGE_TITLE_INSET);
  assert.equal(rowStyle.backgroundColor, app.theme.colors.background);
  const title = byTestId(row, 'shell-header-title');
  assert.equal(text(title), 'People');
  assert.equal(title.props.accessibilityRole, 'header');
  assert.equal(flatten(title.props.style).color, app.theme.colors.onSurface);

  // Activity with a bell action, rendered directly.
  const activity = app.render('components/ShellHeaderTitle.tsx', 'ShellHeader', {
    title: 'Activity', backgroundColor: '#fff', titleColor: '#111', children: React.createElement('Bell'),
  });
  const parts = React.Children.toArray(activity.props.children);
  assert.equal(parts[0].type, 'Appbar.Header');
  assert.ok(nodes(parts[0]).some(n => n.type === 'Bell'));
  assert.equal(text(byTestId(parts[1], 'shell-header-title')), 'Activity');

  // Default text (and just under 1.3): exactly Paper's bar with the string title, as before.
  for (const fontScale of [1, 1.29]) {
    const normal = harness({ fontScale }).render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps().props);
    const bar1 = nodes(normal).find(n => n.type === 'Appbar.Header');
    assert.deepEqual(flatten(bar1.props.style), { backgroundColor: app.theme.colors.background });
    const content = nodes(bar1).find(n => n.type === 'Appbar.Content');
    assert.equal(content.props.title, 'People');
    assert.deepEqual(content.props.titleStyle, { fontWeight: 'bold' });
    assert.equal(byTestId(normal, 'shell-header-large-title'), undefined);
  }

  // Groups (both header sites) and Activity use the same header, no bespoke app bar.
  const source = file => readFileSync(path.join(__dirname, '..', file), 'utf8');
  for (const file of ['screens/GroupsListScreen.tsx', 'screens/PeopleActivityScreen.tsx', 'screens/PeopleHomeScreen.tsx']) {
    assert.equal(/Appbar\.(Header|Content)/.test(source(file)), false, `${file} uses ShellHeader`);
  }
  assert.equal((source('screens/GroupsListScreen.tsx').match(/<ShellHeader title="Groups"/g) || []).length, 2);
  assert.match(source('screens/PeopleActivityScreen.tsx'), /<ShellHeader title="Activity"/);
});

test('#724 avatars: initials are decorative, hidden from screen readers and fit the circle', () => {
  const app = harness({ fontScale: 3.1 });
  const { AVATAR_INITIALS_MAX_FONT_SCALE } = app.load('utils/denseListTokens.ts');
  assert.equal(AVATAR_INITIALS_MAX_FONT_SCALE, 1);
  const initials = app.render('components/PersonAvatar.tsx', 'PersonAvatar', { name: 'Kabir Mehta', size: 56 });
  assert.equal(initials.type, 'Avatar.Text');
  assert.equal(initials.props.maxFontSizeMultiplier, AVATAR_INITIALS_MAX_FONT_SCALE);
  assert.equal(flatten(initials.props.labelStyle).lineHeight, 56, 'line box is the circle');
  for (const avatar of [initials, app.render('components/PersonAvatar.tsx', 'PersonAvatar', { name: 'Kabir Mehta', uri: 'https://example.com/a.png' })]) {
    assert.equal(avatar.props.accessible, false);
    assert.equal(avatar.props.accessibilityElementsHidden, true);
    assert.equal(avatar.props.importantForAccessibility, 'no-hide-descendants');
  }
  // Header avatar: initials capped; the button keeps its spoken name.
  const button = harness({ fontScale: 3.1, extraOverrides: { '../hooks/useProfile': { useProfile: () => ({ data: { full_name: 'Kabir Mehta' } }) } } })
    .render('components/ProfileAvatarButton.tsx', 'ProfileAvatarButton', { onPress: () => {} });
  assert.equal(button.props.accessibilityLabel, 'Profile and settings');
  const face = nodes(button).find(n => n.type === 'Avatar.Text');
  assert.equal(face.props.maxFontSizeMultiplier, AVATAR_INITIALS_MAX_FONT_SCALE);
  assert.equal(flatten(face.props.labelStyle).lineHeight, face.props.size);
});

test('#724 group card at large text: the amount moves under the name, so the name never breaks mid-word', () => {
  const display = { kind: 'amount', headline: "You're owed ₹1,450", signedAmount: 1450, multiCurrency: false };
  const group = { id: 'kora', name: 'Koramangala flat', user_status: 'active', archived_at: null, members: [], last_activity: null };
  const props = { group, currentUserId: 'me', balances: [], loading: false, onPress: () => {} };
  const big = denseCardHarness(display, { fontScale: 3.1 }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', { ...props, expandedText: true });
  const stacked = byTestId(big, 'group-amount-stacked-kora');
  assert.ok(stacked, 'amount sits in the name column');
  const amount = byTestId(stacked, 'group-amount-kora');
  assert.equal(text(amount), "You're owed ₹1,450");
  assert.equal(amount.props.numberOfLines, undefined);
  const card = nodes(big).find(n => n.type === 'DenseListCard');
  assert.equal(nodes(card).filter(n => n.props?.testID === 'group-amount-kora').length, 1, 'no side column too');
  const title = nodes(big).find(n => n.type === 'Text' && text(n) === 'Koramangala flat');
  assert.equal(title.props.numberOfLines, undefined);
  assert.equal(byTestId(big, 'group-subline-kora')?.props.numberOfLines, undefined);
  assert.match(card.props.accessibilityLabel, /Koramangala flat.*You're owed ₹1,450/);
  // B1: the avatar stack is on its own row above the name, so the name column
  // starts at the card padding and has the full card width.
  const column = byTestId(big, 'group-card-expanded-kora');
  assert.ok(column, 'one full-width column inside the card');
  assert.equal(flatten(column.props.style).flex, 1);
  const kids = React.Children.toArray(column.props.children);
  assert.equal(kids[0].props.testID, 'group-avatar-row-kora', 'avatar row comes first');
  assert.equal(nodes(kids[0]).filter(n => n.type === 'DenseAvatarSlot').length, 1);
  assert.equal(nodes(kids[0]).filter(n => n.type === 'Text').length, 0, 'nothing but the avatar on that row');
  assert.ok(nodes(kids[1]).some(n => n.props?.testID === 'group-name-kora'), 'name is in the row below');
  assert.equal(nodes(big).filter(n => n.type === 'DenseAvatarSlot').length, 1, 'no avatar column beside the name');
  // F7 (r4 device: "Koramangal" / "a Flat 4B" / "Household"): one-word and
  // multi-word names use WholeWordsText: no line limit, no OS shrink-to-fit,
  // full row width, spoken as the full name, scales with the user's size first.
  for (const name of ['Koramangala flat', 'Koramangala', 'Koramangala Flat 4B Household']) {
    const tree = denseCardHarness(display, { fontScale: 3.1 }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', {
      ...props, group: { ...group, name }, expandedText: true,
    });
    const t = byTestId(tree, 'group-name-kora');
    assert.equal(t.type, 'Text');
    assert.equal(text(t), name);
    assert.equal(t.props.numberOfLines, undefined, `${name}: no line limit`);
    assert.equal(t.props.adjustsFontSizeToFit, undefined, `${name}: no single-line shrink`);
    assert.equal(t.props.maxFontSizeMultiplier, undefined, `${name}: still scales with the user text size first`);
    assert.equal(t.props.accessibilityLabel, name);
    assert.equal(t.props.accessibilityRole, undefined, 'role unchanged');
    assert.equal(t.props.onTextLayout, undefined, 'r5 device: onTextLayout never shrank it; measured instead');
    assert.equal(typeof t.props.onLayout, 'function', 'reads its own width');
    assert.equal(flatten(t.props.style).width, '100%', 'width does not depend on the font size it shrinks');
    assert.equal(flatten(t.props.style).fontSize, undefined, 'full user-scaled size until measured');
    const box = byTestId(tree, 'whole-words-measure');
    assert.ok(box, `${name}: words measured off-layout`);
    assert.deepEqual(nodes(box).filter(n => n.type === 'Text').map(text), name.split(' '));
  }
  // Empty-group button follows the name to the card padding at large text.
  const emptyBig = denseCardHarness({ kind: 'even' }, { fontScale: 3.1 }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', {
    ...props, expandedText: true, onAddFirstBill: () => {},
  });
  const footer = nodes(emptyBig).find(n => n.type === 'DenseListCard').props.footer;
  assert.equal(flatten(footer.props.style).paddingLeft, 16);
  // Default text keeps the right-hand amount column and the avatar beside the name.
  const normal = denseCardHarness(display).render('components/GroupDenseCard.tsx', 'GroupDenseCard', props);
  assert.equal(byTestId(normal, 'group-amount-stacked-kora'), undefined);
  assert.equal(byTestId(normal, 'group-card-expanded-kora'), undefined);
  assert.equal(byTestId(normal, 'group-avatar-row-kora'), undefined);
  assert.equal(byTestId(normal, 'group-amount-kora').props.numberOfLines, 2);
  const normalTitle = byTestId(normal, 'group-name-kora');
  assert.equal(normalTitle.props.numberOfLines, 2);
  assert.equal(normalTitle.props.adjustsFontSizeToFit, undefined);
  const oneWordNormal = denseCardHarness(display).render('components/GroupDenseCard.tsx', 'GroupDenseCard', {
    ...props, group: { ...group, name: 'Koramangala' },
  });
  assert.equal(byTestId(oneWordNormal, 'group-name-kora').props.numberOfLines, 2, 'default size unchanged for one word');
  assert.equal(byTestId(oneWordNormal, 'group-name-kora').props.adjustsFontSizeToFit, undefined);
  assert.equal(byTestId(oneWordNormal, 'group-name-kora').props.onTextLayout, undefined, 'default size path unchanged');
});

test('#724 Design: the group card stacks only from the shared large-text threshold (1.3)', () => {
  const display = { kind: 'amount', headline: "You're owed ₹1,450", signedAmount: 1450, multiCurrency: false };
  const group = { id: 'kora', name: 'Koramangala flat', user_status: 'active', archived_at: null, members: [], last_activity: null };
  // GroupsListScreen passes expandedText = fontScale > 1, as on main.
  const props = { group, currentUserId: 'me', balances: [], loading: false, onPress: () => {}, expandedText: true };
  const { LARGE_TEXT_LAYOUT_MIN_FONT_SCALE, usesLargeTextLayout } = harness().load('utils/largeTextLayout.ts');
  assert.equal(LARGE_TEXT_LAYOUT_MIN_FONT_SCALE, 1.3);
  assert.equal(usesLargeTextLayout(1.29), false);
  assert.equal(usesLargeTextLayout(1.3), true);
  const { SHELL_HEADER_LARGE_TITLE_FONT_SCALE } = harness().load('components/ShellHeaderTitle.tsx');
  const { FLOATING_NAV_LARGE_TEXT_FONT_SCALE } = harness().load('components/FloatingNavBar.tsx');
  assert.equal(SHELL_HEADER_LARGE_TITLE_FONT_SCALE, LARGE_TEXT_LAYOUT_MIN_FONT_SCALE, 'same threshold as the large header title');
  assert.equal(FLOATING_NAV_LARGE_TEXT_FONT_SCALE, LARGE_TEXT_LAYOUT_MIN_FONT_SCALE, 'same threshold as the nav label cap');
  // Below 1.3: the default row exactly as on main (iOS xLarge 1.12, Android Large 1.15 included).
  for (const fontScale of [1, 1.12, 1.15, 1.29]) {
    const tree = denseCardHarness(display, { fontScale }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', { ...props, expandedText: fontScale > 1 });
    assert.equal(byTestId(tree, 'group-card-expanded-kora'), undefined, `${fontScale}: not stacked`);
    assert.equal(byTestId(tree, 'group-avatar-row-kora'), undefined, `${fontScale}: avatar beside the name`);
    assert.equal(byTestId(tree, 'group-amount-stacked-kora'), undefined, `${fontScale}: amount in the side column`);
    assert.equal(byTestId(tree, 'whole-words-measure'), undefined, `${fontScale}: plain Text name, no WholeWordsText`);
    const title = byTestId(tree, 'group-name-kora');
    assert.equal(title.type, 'Text');
    assert.equal(title.props.numberOfLines, fontScale > 1 ? undefined : 2, `${fontScale}: main's line limit`);
    assert.equal(title.props.ellipsizeMode, 'tail');
    assert.equal(title.props.onLayout, undefined);
    const amount = byTestId(tree, 'group-amount-kora');
    assert.equal(amount.props.numberOfLines, 2);
    assert.equal(amount.props.style.textAlign, 'right');
    assert.equal(byTestId(tree, 'group-subline-kora').props.numberOfLines, 1);
    const card = nodes(tree).find(n => n.type === 'DenseListCard');
    assert.equal(nodes(card).filter(n => n.type === 'DenseAvatarSlot').length, 1);
    const empty = denseCardHarness({ kind: 'even' }, { fontScale }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', {
      ...props, expandedText: fontScale > 1, onAddFirstBill: () => {},
    });
    const footer = nodes(empty).find(n => n.type === 'DenseListCard').props.footer;
    assert.notEqual(flatten(footer.props.style).paddingLeft, 16, `${fontScale}: button on the name column, as on main`);
  }
  // From 1.3: stacked, with the whole-word name.
  for (const fontScale of [1.3, 3.1]) {
    const tree = denseCardHarness(display, { fontScale }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', props);
    assert.ok(byTestId(tree, 'group-card-expanded-kora'), `${fontScale}: stacked`);
    assert.ok(byTestId(tree, 'group-avatar-row-kora'));
    assert.ok(byTestId(byTestId(tree, 'group-amount-stacked-kora'), 'group-amount-kora'));
    assert.ok(byTestId(tree, 'whole-words-measure'), `${fontScale}: WholeWordsText name`);
    assert.equal(typeof byTestId(tree, 'group-name-kora').props.onLayout, 'function');
  }
  // Without expandedText (e.g. the dense-cards preview) the card never stacks.
  const preview = denseCardHarness(display, { fontScale: 3.1 }).render('components/GroupDenseCard.tsx', 'GroupDenseCard', { ...props, expandedText: false });
  assert.equal(byTestId(preview, 'group-card-expanded-kora'), undefined);
});

test('#724 F7 WholeWordsText (r5): measures the widest word off-layout and shrinks once so it fits whole', () => {
  const name = 'Koramangala Flat 4B Household';
  const { GROUP_NAME_MIN_FONT_SCALE } = denseCardHarness({ kind: 'even' }).load('components/GroupDenseCard.tsx');
  assert.equal(GROUP_NAME_MIN_FONT_SCALE, 0.5);
  const setup = (fontScale = 3.1) => {
    const app = harness({ fontScale });
    const props = { variant: 'titleMedium', testID: 'n', minimumScale: 0.5, style: { fontSize: 16, lineHeight: 24, letterSpacing: -0.2, color: '#000', flexShrink: 1 }, children: name };
    const draw = (over = {}) => app.render('components/WholeWordsText.tsx', 'WholeWordsText', Object.assign(props, over));
    return { app, props, draw };
  };
  const shown = tree => byTestId(tree, 'n');
  const words = tree => nodes(byTestId(tree, 'whole-words-measure')).filter(n => n.type === 'Text');
  const layout = (node, width) => node.props.onLayout({ nativeEvent: { layout: { width, height: 0, x: 0, y: 0 } } });
  const measureAll = (tree, widthOf) => { for (const w of words(tree)) layout(w, widthOf(text(w))); };

  const { draw } = setup();
  let tree = draw();
  let t = shown(tree);
  assert.equal(text(t), name);
  assert.equal(t.props.numberOfLines, undefined, 'wraps between words, no line limit');
  assert.equal(t.props.accessibilityLabel, name, 'full name spoken');
  assert.equal(flatten(t.props.style).opacity, 0, 'hidden for the one measuring pass');
  // The measurements: one hidden, unconstrained Text per word, same font setup.
  const box = byTestId(tree, 'whole-words-measure');
  const boxStyle = flatten(box.props.style);
  assert.equal(boxStyle.position, 'absolute');
  assert.ok(boxStyle.width >= 10000, 'never constrains a word');
  assert.equal(boxStyle.opacity, 0);
  assert.equal(box.props.pointerEvents, 'none');
  assert.equal(box.props.importantForAccessibility, 'no-hide-descendants');
  assert.equal(box.props.accessibilityElementsHidden, true);
  assert.deepEqual(words(tree).map(text), ['Koramangala', 'Flat', '4B', 'Household']);
  for (const w of words(tree)) {
    assert.equal(w.props.variant, 'titleMedium');
    assert.equal(flatten(w.props.style).fontSize, 16);
    assert.equal(flatten(w.props.style).letterSpacing, -0.2);
    assert.equal(flatten(w.props.style).color, undefined, 'only the font keys');
    assert.equal(w.props.numberOfLines, undefined);
  }
  // r5 device case: "Koramangala" (400) is wider than the 330 pt name column.
  layout(t, 330);
  measureAll(tree, w => (w === 'Koramangala' ? 400 : 100));
  tree = draw();
  t = shown(tree);
  const scale = Math.floor((330 / 400) * 0.98 * 1000) / 1000;
  assert.equal(flatten(t.props.style).fontSize, 16 * scale, 'one pass straight to the fitting size');
  assert.equal(flatten(t.props.style).lineHeight, 24 * scale);
  assert.equal(flatten(t.props.style).letterSpacing, -0.2 * scale, 'width stays proportional');
  assert.notEqual(flatten(t.props.style).opacity, 0, 'shown once measured');
  // Height changes from the shrink do not measure again.
  layout(t, 330.2);
  assert.equal(flatten(shown(draw()).props.style).fontSize, 16 * scale);
  // A wider column needs no shrink: full user size.
  layout(t, 420);
  tree = draw();
  assert.equal(flatten(shown(tree).props.style).fontSize, 16, 'the given size, unshrunk');
  assert.equal(flatten(shown(tree).props.style).lineHeight, 24);
  assert.notEqual(flatten(shown(tree).props.style).opacity, 0);
  // Floor: never below half.
  layout(t, 100);
  assert.equal(flatten(shown(draw()).props.style).fontSize, 16 * 0.5);

  // New text: the new words are measured (cached ones kept), hidden until then.
  const fresh = setup();
  tree = fresh.draw();
  layout(shown(tree), 330);
  measureAll(tree, w => (w === 'Koramangala' ? 400 : 100));
  tree = fresh.draw({ children: 'Koramangala Indiranagar' });
  assert.equal(flatten(shown(tree).props.style).opacity, 0, 'Indiranagar not measured yet');
  for (const w of words(tree)) if (text(w) === 'Indiranagar') layout(w, 360);
  tree = fresh.draw();
  assert.equal(flatten(shown(tree).props.style).fontSize, 16 * Math.floor((330 / 400) * 0.98 * 1000) / 1000);

  // Text size change: each measurement is remounted (new key), so it reports again.
  const a = setup(3.1).draw();
  const b = setup(2).draw();
  assert.notEqual(words(a)[0].key, words(b)[0].key);
});

test('#724 F7 WholeWordsText never stays hidden when a measurement never arrives', () => {
  const app = harness({ fontScale: 3.1, effects: true });
  const realSetTimeout = global.setTimeout;
  const timers = [];
  global.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return timers.length; };
  try {
    const props = { variant: 'titleMedium', testID: 'n', children: 'Koramangala' };
    let t = byTestId(app.render('components/WholeWordsText.tsx', 'WholeWordsText', props), 'n');
    assert.equal(flatten(t.props.style).opacity, 0);
    const { WHOLE_WORDS_SETTLE_TIMEOUT_MS } = app.load('components/WholeWordsText.tsx');
    assert.ok(timers.some(x => x.ms === WHOLE_WORDS_SETTLE_TIMEOUT_MS));
    timers.find(x => x.ms === WHOLE_WORDS_SETTLE_TIMEOUT_MS).fn();
    t = byTestId(app.render('components/WholeWordsText.tsx', 'WholeWordsText', props), 'n');
    assert.notEqual(flatten(t.props.style).opacity, 0, 'shown at the user size after the timeout');
    assert.equal(flatten(t.props.style).fontSize, undefined);
  } finally {
    global.setTimeout = realSetTimeout;
  }
});

// --- #744: direct-row activity readable at 320 px ----------------------------

const ACTIVITY_ROWS = [
  {
    kind: 'person', groupIds: ['d-edit'], title: 'Direct · Rohan Verma', name: 'Rohan Verma', count: 1,
    subtitle: 'You edited an expense · now', activityShort: { what: 'You edited', when: 'now' },
    amount: 1234.5, currency: 'INR', tone: 'owed',
  },
  {
    kind: 'person', groupIds: ['d-note'], title: 'Direct · Meera', name: 'Meera', count: 1,
    subtitle: 'Dinner at the Saturday market · 2d', activityShort: { what: 'Dinner at the Saturday market', when: '2d' },
    amount: -500, currency: 'INR', tone: 'owe',
  },
];

test('#744 direct row subline at 320 and 393 px: direction first, short activity or none, never a few letters', () => {
  const expected = {
    320: { 'd-edit': "You're owed · now", 'd-note': 'You owe · 2d' },
    393: { 'd-edit': "You're owed · You edited · now", 'd-note': 'You owe · Dinner at the… · 2d' },
  };
  {
    for (const width of [320, 393]) {
      const tree = directRowsHarness({ width }, ACTIVITY_ROWS)
        .render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
      for (const row of ACTIVITY_ROWS) {
        const id = row.groupIds[0];
        const subline = byTestId(tree, `direct-row-subline-${id}`);
        const visible = text(subline);
        assert.equal(visible, expected[width][id], `${width}px: ${id}`);
        assert.match(visible, /^(You owe|You're owed)( · |$)/, 'the direction leads');
        // Any shortened activity keeps at least 12 characters before its ellipsis.
        for (const piece of visible.split(' · ')) {
          if (piece.endsWith('…')) assert.ok(piece.length - 1 >= 12, `"${piece}" is long enough to read`);
        }
        // Still one line with the tail ellipsis as a backstop.
        assert.equal(subline.props.numberOfLines, 1);
        assert.equal(subline.props.ellipsizeMode, 'tail');
      }
      // Screen readers get the full subtitle, unchanged.
      assert.equal(byTestId(tree, 'direct-row-d-edit').props.accessibilityLabel, "Direct · Rohan Verma, You edited an expense · now, You're owed ₹1,234.50");
      assert.equal(byTestId(tree, 'direct-row-d-note').props.accessibilityLabel, 'Direct · Meera, Dinner at the Saturday market · 2d, You owe ₹500');
      // The amount column is unchanged.
      assert.equal(text(byTestId(tree, 'direct-row-amount-d-edit')), '₹1,234.50');
      assert.equal(text(byTestId(tree, 'direct-row-amount-d-note')), '₹500');
    }
  }
});

// --- #745: a note that starts with the direction words keeps the prefix ------

test("#745 direct row: a note starting with the direction still gets the direction prefix first", () => {
  const rows = [
    {
      kind: 'person', groupIds: ['d-owe'], title: 'Direct · Meera', name: 'Meera', count: 1,
      subtitle: 'You owe me for cab · 2d', activityShort: { what: 'You owe me for cab', when: '2d' },
      amount: -500, currency: 'INR', tone: 'owe',
    },
    {
      kind: 'person', groupIds: ['d-owed'], title: 'Direct · Rohan', name: 'Rohan', count: 1,
      subtitle: "You're owed for cab · 3h", activityShort: { what: "You're owed for cab", when: '3h' },
      amount: 500, currency: 'INR', tone: 'owed',
    },
    // Generated case: no activity gives a null subtitle and shows the bare
    // direction, once (no doubled prefix).
    {
      kind: 'person', groupIds: ['d-none'], title: 'Direct · Asha', name: 'Asha', count: 1,
      subtitle: null, activityShort: null, amount: 80, currency: 'INR', tone: 'owed',
    },
  ];
  const tree = directRowsHarness({ width: 600 }, rows)
    .render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps());
  assert.equal(text(byTestId(tree, 'direct-row-subline-d-owe')), 'You owe · You owe me for cab · 2d');
  assert.equal(text(byTestId(tree, 'direct-row-subline-d-owed')), "You're owed · You're owed for cab · 3h");
  assert.equal(text(byTestId(tree, 'direct-row-subline-d-none')), "You're owed");
  // The accessibility label keeps the full subtitle.
  assert.equal(byTestId(tree, 'direct-row-d-owe').props.accessibilityLabel, 'Direct · Meera, You owe me for cab · 2d, You owe ₹500');
});

test('#761 People and Groups keep a 16 pt gap above the measured bar at 320 px', () => {
  for (const [width, fontScale, height] of [[320, 1, 84], [320, 2, 132], [393, 1, 84]]) {
    const options = { width, fontScale };
    const listBottomPadding = realFloatingNav.floatingNavListClearance(height);
    const people = harness(options).render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', viewProps({ listBottomPadding }).props);
    const groups = groupsHarness(options).render('screens/GroupsListScreen.tsx', 'GroupsListScreen', groupsProps({ listBottomPadding }));
    for (const [tree, id] of [[people, 'people-list-clearance'], [groups, 'home-list-clearance']]) {
      assert.equal(flatten(byTestId(tree, id).props.style).height, height + 16);
    }
  }
});

function foundation(fontScale = 1, dark = false) {
  return harness({ width: 320, fontScale, dark, extraOverrides: {
    './Skeleton': { Skeleton: 'Skeleton', SkeletonGroup: 'SkeletonGroup' },
    './PersonAvatar': { PersonAvatar: 'PersonAvatar' },
    'react-native-safe-area-context': { SafeAreaView: 'SafeAreaView' },
    'expo-constants': { expoConfig: {} },
    '../assets/logo.png': 'logo',
    '../utils/logger': {},
  } });
}

test('#761 opt-in spacing and type scale', () => {
  const { layout, spacing, typography: type } = foundation().load('themeTokens.ts');
  assert.deepEqual(Object.values(spacing), [4, 8, 12, 16, 20, 24, 32, 40]);
  assert.deepEqual([layout.screenMargin, layout.sectionGap, layout.minTarget], [20, 32, 44]);
  assert.deepEqual([type.title, type.rowTitle, type.rowDetail, type.sectionLabel].map(t => [t.fontSize, t.lineHeight]),
    [[28, 34], [17, 22], [14, 20], [13, 18]]);
  assert.equal(type.title.fontWeight, '700');
  assert.deepEqual([type.groupHero, type.hero, type.transactionHero, type.entryHero, type.largeEntryHero].map(t => t.fontSize),
    [34, 40, 48, 56, 64]);
});

const rowFile = 'components/SharedRow.tsx';
const rowProps = { title: 'Bob', detail: 'Goa trip · Joined', amount: '₹1,600', spokenAmount: '1,600 rupees', direction: 'receive', onPress() {} };

test('#761 a row is one target, with direction spoken once and signed only when applicable', () => {
  for (const dark of [false, true]) {
    const app = foundation(1, dark);
    const colors = app.theme.colors;
    for (const [direction, detail, sign, spoken, color] of [
      ['receive', rowProps.detail, '+', 'Goa trip, Joined, owes you 1,600 rupees', colors.tertiary],
      ['pay', rowProps.detail, '−', 'Goa trip, Joined, you owe 1,600 rupees', colors.onSecondaryContainer],
      ['settled', 'Settled', '', 'settled', colors.onSurfaceVariant],
      ['excluded', 'Bob paid. You’re not in it', '', 'Bob paid, you’re not in it, 1,600 rupees', colors.onSurfaceVariant],
    ]) {
      const row = app.render(rowFile, 'SharedRow', { ...rowProps, direction, detail });
      assert.equal(nodes(row).filter(n => n.type === 'Pressable').length, 1);
      assert.equal(row.props.accessibilityLabel, 'Bob, ' + spoken);
      assert.equal(flatten(row.props.style({})).minHeight, 68);
      const value = nodes(row).find(n => n.props.accessibilityLabel === sign + rowProps.amount);
      assert.equal(flatten(value.props.style).color, color);
    }
  }
});

test('#761 loading group reserves three row heights with one announcement', () => {
  const group = foundation().render(rowFile, 'SharedRowSkeletons');
  assert.equal(group.type, 'SkeletonGroup');
  assert.deepEqual(group.props.children.map(n => flatten(n.props.style).minHeight), [68, 68, 68]);
});

test('#761 large amount stacks at 1.3 and the picture moves above at 1.8', () => {
  for (const scale of [1, 1.2, 1.3, 1.79, 1.8, 2, 3.1]) {
    const app = foundation(scale);
    const row = app.render(rowFile, 'SharedRow', { ...rowProps, title: 'Raghunathan Venkataraman', amount: '₹12,34,567.50' });
    assert.equal(flatten(row.props.style({})).flexDirection, scale >= 1.8 ? 'column' : 'row');
    const loading = app.render(rowFile, 'SharedRowSkeletons').props.children[0];
    const placeholder = flatten(loading.props.style);
    assert.equal(placeholder.flexDirection, flatten(row.props.style({})).flexDirection);
    assert.equal(placeholder.minHeight, flatten(row.props.style({})).minHeight);
    assert.equal(placeholder.minHeight, scale < 1.3 ? 68 : 36 + 64 * scale + (scale >= 1.8 ? 52 : 0));
    assert.equal(nodes(loading.props.children[1]).filter(n => n.type === 'Skeleton').length, scale >= 1.3 ? 3 : 2);
    const copy = row.props.children[1];
    assert.equal(text(copy).includes('+₹12,34,567.50'), scale >= 1.3);
    assert.equal(nodes(copy).find(n => n.type === 'Text').props.numberOfLines, scale >= 1.3 ? undefined : 1);
    assert.ok(nodes(row).some(n => n.props.accessibilityLabel === '+₹12,34,567.50'));
  }
});

function checkInk(app, ink, style) {
  const { compositeHex, contrastRatio } = app.load('utils/colorContrast.ts');
  const overCanvas = color => compositeHex(color, style.opacity ?? 1, app.theme.colors.background);
  const ratio = contrastRatio(overCanvas(ink), overCanvas(style.backgroundColor));
  assert.ok(ratio >= 4.5, `${ink} on ${style.backgroundColor} at opacity ${style.opacity ?? 1} gives ${ratio.toFixed(3)}`);
}

function panelButton(app, compact) {
  const panel = app.render('components/StatusPanel.tsx', 'StatusPanel', {
    icon: 'receipt', title: 'No bills yet', action: { compact, label: compact ? 'Add a bill' : 'Retry', onPress() {} },
  });
  return nodes(panel).find(n => n.type === 'Pressable');
}

test('#761 Android status title and Retry use a weight the system font renders bold', () => {
  for (const platform of ['android', 'ios', 'web']) {
    const panel = harness({ platform }).render('components/StatusPanel.tsx', 'StatusPanel', {
      icon: 'alert', title: "Couldn't load this bill", action: { label: 'Retry', onPress() {} },
    });
    const weights = nodes(panel).filter(n => n.type === 'Text').map(n => flatten(n.props.style).fontWeight);
    assert.deepEqual(weights, platform === 'android' ? ['700', '700'] : ['600', '600'], platform);
  }
});

test('#761 compact empty action is centred, bounded and optional, recovery stays full width', () => {
  for (const dark of [false, true]) for (const scale of [1, 1.8, 3.1]) {
    const app = foundation(scale, dark);
    const compact = flatten(panelButton(app, true).props.style({}));
    assert.equal(compact.width, 'auto');
    assert.equal(compact.maxWidth, '100%');
    assert.equal(compact.alignSelf, 'center');
    assert.ok(compact.minWidth >= 44 && compact.minHeight >= 44);
    const recovery = flatten(panelButton(app, undefined).props.style({}));
    assert.equal(recovery.width, '100%');
    assert.ok(recovery.minHeight >= 44);
  }
});

test('#761 enabled compact and recovery actions keep contrast and pressed feedback', () => {
  for (const dark of [false, true]) for (const compact of [true, false]) {
    const app = foundation(1, dark);
    const button = panelButton(app, compact);
    const label = nodes(button).find(n => n.type === 'Text');
    const ink = flatten(label.props.style).color;
    const rest = flatten(button.props.style({ pressed: false }));
    const down = flatten(button.props.style({ pressed: true }));
    checkInk(app, ink, rest);
    checkInk(app, ink, down);
    assert.notDeepEqual(rest, down);
  }
});

test('#761 pressed rows preserve contrast for every direction and have visible feedback', () => {
  for (const dark of [false, true]) for (const scale of [1, 1.8]) {
    const app = foundation(scale, dark);
    for (const direction of ['receive', 'pay', 'settled', 'excluded']) {
      const row = app.render(rowFile, 'SharedRow', { ...rowProps, direction });
      const rest = flatten(row.props.style({ pressed: false }));
      const down = flatten(row.props.style({ pressed: true }));
      const labels = nodes(row).filter(n => n.type === 'Text' && flatten(n.props.style).color);
      assert.ok(labels.length >= 3);
      for (const label of labels) {
        const ink = flatten(label.props.style).color;
        checkInk(app, ink, rest);
        checkInk(app, ink, down);
      }
      assert.notDeepEqual(rest, down);
    }
  }
});

test('#761 empty panel needs neither detail nor action', () => {
  const panel = foundation().render('components/StatusPanel.tsx', 'StatusPanel', { icon: 'bell-outline', title: 'Nothing new' });
  assert.equal(text(panel), 'Nothing new');
  assert.equal(nodes(panel).some(n => n.type === 'Pressable'), false);
});

test('#761 crash content scrolls, hides errors and keeps support only with a reference', () => {
  for (const supportReferenceId of [null, 'SM-7K2Q-91']) {
    const app = foundation(3.1);
    const tree = app.render('components/CrashErrorFallback.tsx', 'CrashErrorFallback', {
      error: new Error('sensitive error'), resetErrorBoundary: () => assert.fail('automatic reset'),
      preview: { supportReferenceId, copiedVisible: !!supportReferenceId },
    });
    assert.doesNotMatch(text(tree), /sensitive error/);
    const scroll = byTestId(tree, 'crash-scroll');
    assert.equal(scroll.type, 'ScrollView');
    assert.equal(byTestId(scroll, 'crash-logo-mark').type, 'Image');
    assert.equal(scroll.props.contentContainerStyle.flexGrow, 1);
    assert.equal(byTestId(scroll, 'crash-reload').props.disabled, false);
    assert.ok(flatten(byTestId(scroll, 'crash-reload').props.style({})).minHeight >= 44);
    for (const id of ['crash-support-reference', 'crash-contact-support']) {
      const control = byTestId(scroll, id);
      assert.equal(!!control, !!supportReferenceId);
      if (control) assert.ok(flatten(control.props.style).minHeight >= 44);
    }
    assert.equal(!!byTestId(tree, 'crash-copied-toast'), !!supportReferenceId);
  }
});

test('#761 a second crash waits for a fresh Reload tap, even after a double tap', () => {
  const previous = globalThis.requestAnimationFrame;
  const frames = [];
  let resets = 0;
  globalThis.requestAnimationFrame = callback => frames.push(callback);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const tree = foundation().render('components/CrashErrorFallback.tsx', 'CrashErrorFallback', {
        error: new Error('test'), resetErrorBoundary: () => { resets++; },
        preview: { supportReferenceId: null },
      });
      const reload = byTestId(tree, 'crash-reload');
      assert.equal(reload.props.disabled, false);
      assert.equal(frames.length, 0);
      assert.equal(resets, attempt);
      reload.props.onPress();
      reload.props.onPress();
      assert.equal(frames.length, 1);
      frames.shift()();
      assert.equal(resets, attempt + 1);
    }
  } finally {
    if (previous === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = previous;
  }
});
