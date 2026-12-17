const assert = require('node:assert/strict');
const { readFileSync, existsSync, statSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');

// people_home shell (redesign slice 4): floating nav, People home, Activity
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

function harness({ width = 393, fontScale = 1, dark = false } = {}) {
  let stateIndex = 0;
  const state = [];

  const paper = Object.fromEntries(
    ['Button', 'Icon', 'IconButton', 'Portal', 'Surface', 'Text', 'TouchableRipple'].map(key => [key, key]),
  );
  Object.assign(paper, {
    MD3LightTheme: { dark: false, colors: {} },
    MD3DarkTheme: { dark: true, colors: {} },
    configureFonts: () => ({}),
    Appbar: { Header: 'Appbar.Header', Content: 'Appbar.Content', BackAction: 'Appbar.BackAction' },
    Avatar: { Text: 'Avatar.Text' },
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
    './themeTokens': { darkThemeTokens: { primary: '#8FB0FF', onPrimary: '#0B1F57', background: '#0F1720', surface: '#141D27', surfaceElevated: '#1D2935' } },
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
      if (id === 'react') return { ...React, useEffect: () => {}, useMemo: fn => fn(), useRef: v => ({ current: v }), useState: initial => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      }};
      if (id === 'react-native') return {
        View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable',
        Platform: { OS: 'android', select: o => o.default },
        useWindowDimensions: () => ({ width, height: 800, fontScale }),
        StyleSheet: { create: x => x, flatten, hairlineWidth: 1 },
      };
      if (id === 'react-native-paper') return paper;
      if (id in overrides) return overrides[id];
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

test('floating nav sits in the layout, so Split never covers a list row', () => {
  const app = harness();
  const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
  });
  for (const node of nodes(tree)) {
    assert.notEqual(flatten(node.props?.style).position, 'absolute', `${node.props?.testID ?? node.type} must not overlay content`);
  }
  assert.equal(byTestId(app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {},
  }), 'nav-split'), undefined, 'no Split without a handler');
});

test('floating nav at 320 px and at 200% text keeps every label and an icon-only Split with its name', () => {
  for (const options of [{ width: 320 }, { fontScale: 2 }]) {
    const app = harness(options);
    const tree = app.render('components/FloatingNavBar.tsx', 'FloatingNavBar', {
      activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
    });
    const split = byTestId(tree, 'nav-split');
    assert.equal(text(split), '', 'compact Split drops the visible word');
    assert.equal(split.props.accessibilityLabel, 'Split a bill');
    assert.ok(flatten(split.props.style).width >= 48);
    for (const label of nodes(tree).filter(n => n.type === 'Text')) {
      assert.equal(label.props.numberOfLines, undefined, 'labels wrap instead of clipping');
      assert.notEqual(label.props.allowFontScaling, false);
      assert.equal(flatten(label.props.style).height, undefined);
    }
    assert.deepEqual(nodes(tree).filter(n => n.type === 'Text').map(text), ['People', 'Groups', 'Activity']);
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
  assert.match(byTestId(tree, 'person-row-user:arjun').props.accessibilityLabel, /Arjun, Goa trip, NYC weekend, owes you ₹1,50,000, owes you \$40/);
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
  for (const label of nodes(tree).filter(n => n.type === 'Text')) {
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

test('Activity tab is a placeholder that points to Groups and notifications', () => {
  const app = harness();
  const calls = [];
  const tree = app.render('screens/PeopleActivityScreen.tsx', 'PeopleActivityScreen', {
    onOpenGroups: () => calls.push('groups'),
    onOpenNotifications: () => calls.push('notifications'),
  });
  assert.match(text(tree), /Activity across all your groups is coming soon/);
  byTestId(tree, 'activity-open-groups').props.onPress();
  byTestId(tree, 'activity-open-notifications').props.onPress();
  assert.deepEqual(calls, ['groups', 'notifications']);
  const noInbox = app.render('screens/PeopleActivityScreen.tsx', 'PeopleActivityScreen', { onOpenGroups: () => {} });
  assert.equal(byTestId(noInbox, 'activity-open-notifications'), undefined);
});

// --- Flag off = today's navigation ---------------------------------------

function appSource() {
  const file = path.join(__dirname, '../App.tsx');
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

function guardedByFlag(node, source) {
  for (let current = node; current.parent; current = current.parent) {
    const parent = current.parent;
    if (ts.isIfStatement(parent) && parent.thenStatement === current && /\bpeopleHome\b/.test(parent.expression.getText(source))) return true;
    if (ts.isConditionalExpression(parent) && parent.whenTrue === current && /^peopleHome\b/.test(parent.condition.getText(source))) return true;
  }
  return false;
}

test('flag off keeps every old BottomNavBar and never reaches the people shell', () => {
  const source = appSource();
  const shellNames = new Set(['FloatingNavBar', 'PeopleHomeScreen', 'PeopleActivityScreen', 'ProfileAvatarButton']);
  const shellValues = new Set(['renderPeopleShellNav', 'peopleShellExpenseForm', 'peopleShellHeaderRight', 'openGlobalExpense', 'selectPeopleTab']);
  const definitions = new Set();
  const bottomNavs = [];
  const shellUses = [];
  function visit(node) {
    if (ts.isVariableDeclaration(node) && shellValues.has(node.name.getText(source))) {
      definitions.add(node);
      return; // A definition is inert until a guarded branch uses it.
    }
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const name = node.tagName.getText(source);
      if (name === 'BottomNavBar') bottomNavs.push(node);
      if (shellNames.has(name)) shellUses.push(node);
    }
    if (ts.isIdentifier(node) && shellValues.has(node.text) && !ts.isVariableDeclaration(node.parent)) shellUses.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(definitions.size, shellValues.size);
  assert.ok(shellUses.length >= 8);
  // Uses inside other shell definitions (e.g. nav inside the expense form helper) are covered by their own guard.
  const unguarded = shellUses.filter(node => {
    for (let current = node; current; current = current.parent) if (definitions.has(current)) return false;
    return !guardedByFlag(node, source);
  });
  assert.deepEqual(unguarded.map(n => `${n.getText(source).slice(0, 60)} @${source.getLineAndCharacterOfPosition(n.getStart()).line + 1}`), []);

  // Same seven old nav bars as before the shell; none of them is behind the flag.
  assert.equal(bottomNavs.length, 7);
  for (const nav of bottomNavs) assert.equal(guardedByFlag(nav, source), false);
  // Every flag-off branch the shell touches still has its own unguarded copy.
  const text = source.getFullText();
  for (const branch of ['if (currentRoute === "settlements") {', 'if (currentRoute === "profile") {', '// Show groups list (with bottom nav)']) {
    assert.ok(text.includes(branch), branch);
  }
  assert.match(text, /const peopleHome = useRemoteFlag\("people_home"\);/);
});

test('flag off never opens the expense form without a group', () => {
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
  assert.ok(owner, 'that form lives in peopleShellExpenseForm, used only behind the flag');
});
