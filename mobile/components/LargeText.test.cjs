const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');

// Execute real components/styles with native views and network hooks as opaque
// boundaries. These are layout contracts, NOT Android text measurement tests.
const flatten = value => Object.assign({}, ...[value].flat(Infinity).filter(Boolean));
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(nodes)];
}
function text(tree) {
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  return React.Children.toArray(tree?.props?.children).map(text).join('');
}
function harness(fontScale = 1) {
  let stateIndex = 0;
  const state = [];
  const theme = { colors: {}, fonts: {} };
  const group = { id: 'g', name: 'Weekend trip with friends', description: 'A long description that should reflow', user_status: 'active' };
  const paper = Object.fromEntries(['ActivityIndicator', 'Button', 'FAB', 'Icon', 'IconButton', 'Surface', 'Text', 'TouchableRipple'].map(key => [key, key]));
  Object.assign(paper, {
    useTheme: () => theme,
    Appbar: { Header: 'Header', Content: 'Content' },
    Avatar: { Text: 'Avatar.Text', Image: 'Avatar.Image', Icon: 'Avatar.Icon' },
  });
  const overrides = {
    '@tanstack/react-query': { useQueryClient: () => ({}) },
    '../contexts/AuthContext': { useAuth: () => ({ user: { id: 'me' } }) },
    '../hooks/useGroups': { useGroups: () => ({ data: [group], isLoading: false }) },
    '../hooks/useBalances': { useBalances: () => ({ data: { group_balances: [] }, hasData: true, isLoading: false }) },
    '../hooks/useCurrencyPreferences': { useCurrencyPreferences: () => ({ rateBook: {} }) },
    '../hooks/useNotifications': { useNotifications: () => ({}), useUpdateNotificationPreference: () => ({}) },
    '../utils/featureFlags': { isTransactionNotificationsEnabled: () => false },
    '../utils/seenGroups': {},
    '../services/pushNotifications': {},
    '../utils/errorHandling': {},
    '../utils/errorMessages': {},
    '../utils/logger': {},
    '../utils/notificationPermission': {},
    '../utils/groupListSections': { partitionGroupsBySection: (groups) => ({ activeGroups: groups, archivedGroups: [], formerGroups: [] }) },
    '../utils/sentryTelemetry': { recordSentryListCounts: () => {} },
    '../utils/groupListPerfTelemetry': {},
    '../utils/posthogAnalytics': { captureIdentifiedAnalyticsEvent: () => {} },
    '../utils/posthogEvents': { ANALYTICS_EVENTS: {} },
    '../utils/recentBillSplits': {
      listRecentBillSplits: async () => [],
      summarizeUnsettledOneTimeBills: () => null,
      RECENT_BILLS_PREVIEW_COUNT: 3,
      formatRecentBillAmount: () => '$0.00',
      relativeBillDate: () => 'Today',
    },
    '../components/NotificationBell': { NotificationBell: 'NotificationBell' },
    '../components/GroupBalanceBadge': { GroupBalanceBadge: 'GroupBalanceBadge' },
    '../components/GroupDenseCard': {
      GroupDenseCard: (props) => React.createElement(
        'View',
        {
          testID: `group-card-${props.group.id}`,
          style: { flexDirection: props.expandedText ? 'column' : 'row' },
        },
        React.createElement('Text', { numberOfLines: props.expandedText ? undefined : 1 }, props.group.name),
        React.createElement('GroupBalanceBadge', {
          ...props,
          style: props.expandedText ? { alignSelf: 'flex-start' } : undefined,
        }),
      ),
    },
    '../components/SettledFoldRow': { SettledFoldRow: 'SettledFoldRow' },
    '../components/DenseListCard': { DenseListCard: 'DenseListCard' },
    '../components/PersonAvatar': { PersonAvatar: 'PersonAvatar' },
    '../utils/groupListBalanceDisplay': {
      partitionActiveGroupsBySettlement: (groups) => ({ openGroups: groups, settledGroups: [] }),
    },
    '../utils/homePosition': {
      homePosition: () => ({ kind: 'amount', label: "You're owed", numberText: '₹0', mutedLine: 'Across 1 group' }),
      countGroupsWithViewerBalance: () => 1,
      viewerOverallBalances: () => [],
      homeBothPartsMutedLine: () => null,
      homeDirectionParts: () => null,
    },
    '../utils/quickSettle': {
      buildDirectHomeRows: () => [],
      directPeopleForHome: () => undefined,
    },
    '../utils/denseListPeople': {
      fallbackDensePerson: (key, name) => ({ key, name, avatarUrl: null }),
    },
    '../utils/denseListTokens': { DENSE_AVATAR_SIZE: 40 },
    '../components/guest/GuestChrome': {
      GuestCleanupBanner: 'GuestCleanupBanner',
      GuestDeviceLine: 'GuestDeviceLine',
      GuestSaveChip: 'GuestSaveChip',
      GuestSnackbar: 'GuestSnackbar',
    },
    '../components/QuickSettleSheet': { QuickSettleSheet: 'QuickSettleSheet' },
    '../hooks/useGuestFlags': { useGuestFlags: () => ({ cleanupEnabled: false }) },
    '../hooks/useProfile': { useProfile: () => ({ data: null }) },
    '../supabase': { supabase: { from: () => ({ select: () => ({ eq: async () => ({ count: 0 }) }) }) } },
    '../components/Skeleton': { Skeleton: 'Skeleton', SkeletonGroup: 'SkeletonGroup' },
    './Skeleton': { Skeleton: 'Skeleton', SkeletonGroup: 'SkeletonGroup' },
    './SplitBillScreen': { SplitBillScreen: 'SplitBillScreen' },
    './CreateGroupScreen': { CreateGroupScreen: 'CreateGroupScreen' },
    './ProfileIcon': { ProfileIcon: 'ProfileIcon' },
  };
  function load(filename) {
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
    }}).outputText;
    new Function('require', 'module', 'exports', code)(id => {
      if (id === 'react') return { ...React, useEffect: () => {}, useRef: v => ({ current: v }), useState: initial => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = initial;
        return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      }};
      if (id === 'react-native') return {
        View: 'View', ScrollView: 'ScrollView', TouchableOpacity: 'TouchableOpacity',
        InteractionManager: { runAfterInteractions: cb => { cb(); return { cancel: () => {} }; } },
        Platform: { OS: 'android' },
        Pressable: 'Pressable',
        useWindowDimensions: () => ({ width: 393, height: 851, fontScale }),
        StyleSheet: { create: x => x, flatten, hairlineWidth: 1 },
      };
      if (id === 'react-native-paper') return paper;
      if (id in overrides) return overrides[id];
      if (id.startsWith('.')) {
        const resolved = path.resolve(path.dirname(filename), id);
        const hit = [resolved, `${resolved}.tsx`, `${resolved}.ts`].find((candidate) => existsSync(candidate));
        return load(hit || `${resolved}.ts`);
      }
      return require(id);
    }, module, module.exports);
    return module.exports;
  }
  return {
    group,
    render(file, name, props = {}) {
      stateIndex = 0;
      return load(path.join(__dirname, '..', file))[name](props);
    },
  };
}

test('group ledger filters grow with text while retaining their compact minimum', () => {
  const file = path.join(__dirname, '../screens/GroupDetailsScreen.tsx');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let style;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'styles' &&
        ts.isCallExpression(node.initializer) && node.initializer.expression.getText(source) === 'StyleSheet.create') {
      style = new Function(`return (${node.initializer.arguments[0].getText(source)});`)().filterChip;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(style, 'exercise the actual shared ledger/activity filter style');
  assert.equal(style.height, undefined, '32dp must not clip scaled Paper labels');
  assert.equal(style.minHeight, 32);
  assert.equal(style.maxHeight, undefined);
});

test('New group is a Groups-header text action with list clearance, not a FAB', () => {
  const app = harness(2);
  const render = () => app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen');
  const tree = render();
  assert.equal(nodes(tree).some(n => n.type === 'FAB'), false);
  assert.equal(nodes(tree).some(n => n.props?.testID === 'new-group-surface'), false);
  const action = nodes(tree).find(n => n.props?.testID === 'new-group-action');
  assert.ok(action);
  assert.equal(action.props.mode, undefined);
  assert.equal(action.props.accessibilityLabel, 'New group');
  assert.match(text(action), /New group/);
  assert.notEqual(action.props.allowFontScaling, false);
  const clearance = nodes(tree).find(n => n.props?.testID === 'home-list-clearance');
  assert.ok(clearance);
  assert.equal(flatten(clearance.props.style).height, 32);
  action.props.onPress();
  assert.equal(nodes(render()).find(n => n.type === 'CreateGroupScreen').props.visible, true);
});

test('bottom navigation grows with its labels and notification badge instead of fixing their heights', () => {
  const app = harness(2);
  const tree = app.render('components/BottomNavBar.tsx', 'BottomNavBar', { currentRoute: 'groups', settlementsCount: 12 });
  const content = tree.props.children;
  const style = flatten(content.props.style);
  assert.equal(style.height, undefined, '80dp is a minimum, not a ceiling');
  assert.equal(style.minHeight, 80);
  assert.equal(style.paddingVertical, undefined, 'padding belongs inside the touch targets, not around them');
  for (const tab of React.Children.toArray(content.props.children)) {
    assert.equal(flatten(tab.props.children.props.style).paddingVertical, 14, '32dp icon + 4dp gap + 16dp label + padding retains the ordinary 80dp nav');
  }
  for (const label of nodes(tree).filter(n => n.type === 'Text')) {
    assert.equal(label.props.numberOfLines, undefined);
    assert.notEqual(label.props.allowFontScaling, false);
    assert.equal(label.props.maxFontSizeMultiplier, undefined);
    assert.equal(flatten(label.props.style).height, undefined);
  }
  const badge = nodes(tree).find(n => n.props.testID === 'settlements-tab-badge');
  assert.equal(flatten(badge.props.style).height, undefined);
  assert.equal(flatten(badge.props.style).minHeight, 16);
});

// Explicit exceptions to "meaningful labels are never capped". Each is listed
// with its reason and asserted below; nothing else may set maxFontSizeMultiplier
// (checked across all app source by the next test).
const LARGE_TEXT_CAP_EXCEPTIONS = [
  {
    file: 'components/FloatingNavBar.tsx',
    // Bar items follow the platform tab-bar convention: UITabBar does not grow
    // with Dynamic Type; long-press shows the item in the large content viewer
    // (accessibilityShowsLargeContentViewer). The People-first floating nav stays
    // one row; its tab and Split labels stop at 1.3x, the badge (a count that is
    // also spoken) at 1.5x. Spoken labels are unchanged. (#724: three wrapped
    // rows covered half the screen at the largest size.)
    capped: { People: 1.3, Groups: 1.3, Activity: 1.3, Split: 1.3, 3: 1.5 },
    values: ['FLOATING_NAV_BADGE_MAX_FONT_SCALE', 'layout.labelMaxFontScale'],
  },
  // Avatar initials are decorative duplicates of a name that is shown (and
  // spoken) next to them; they are sized from their fixed circle (#724 F4).
  ...['components/AvatarStack.tsx', 'components/PersonAvatar.tsx', 'components/ProfileAvatarButton.tsx'].map(file => ({
    file,
    values: ['AVATAR_INITIALS_MAX_FONT_SCALE'],
  })),
];

test('no source outside the documented exceptions sets maxFontSizeMultiplier', () => {
  const root = path.join(__dirname, '..');
  const skip = new Set(['node_modules', 'ios', 'android', '.expo', 'dist', 'build', 'coverage']);
  const found = {};
  (function walk(dir) {
    for (const entry of require('node:fs').readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(tsx?|jsx?)$/.test(entry.name) || /\.test\.|\.d\.ts$/.test(entry.name)) continue;
      // JSX attribute or style/object key; not a mention in a comment or a string list.
      const values = [...readFileSync(full, 'utf8').matchAll(/\bmaxFontSizeMultiplier\s*(?:=\s*\{([^}]*)\}|:\s*([^,}\n]+))/g)]
        .map(m => (m[1] ?? m[2]).trim());
      if (values.length) found[path.relative(root, full).split(path.sep).join('/')] = values;
    }
  })(root);
  const allowed = Object.fromEntries(LARGE_TEXT_CAP_EXCEPTIONS.map(e => [e.file, e.values]));
  assert.deepEqual(Object.keys(found).sort(), Object.keys(allowed).sort(), 'only the listed files set a cap');
  for (const [file, values] of Object.entries(found)) {
    for (const value of values) assert.ok(allowed[file].includes(value), `${file}: unexpected cap ${value}`);
  }
});

test('documented exception: the floating nav bar caps its item labels like a platform tab bar', () => {
  const [exception] = LARGE_TEXT_CAP_EXCEPTIONS;
  const tree = harness(3.1).render(exception.file, 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {}, badges: { people: 3 },
  });
  const texts = nodes(tree).filter(n => n.type === 'Text');
  assert.deepEqual(
    Object.fromEntries(texts.map(n => [text(n), n.props.maxFontSizeMultiplier])),
    exception.capped,
    'only the listed bar labels are capped, at the listed scales',
  );
  for (const label of texts) {
    assert.equal(label.props.numberOfLines, undefined);
    assert.notEqual(label.props.allowFontScaling, false);
  }
  for (const key of ['people', 'groups', 'activity']) {
    const tab = nodes(tree).find(n => n.props?.testID === `nav-tab-${key}`);
    assert.equal(tab.props.accessibilityShowsLargeContentViewer, true, 'large content viewer replaces growth');
    assert.ok(tab.props.accessibilityLargeContentTitle);
  }
  const split = nodes(tree).find(n => n.props?.testID === 'nav-split');
  assert.equal(split.props.accessibilityShowsLargeContentViewer, true);
  assert.equal(split.props.accessibilityLabel, 'Split a bill');
  // At default text nothing in the bar is capped.
  const normal = harness(1).render(exception.file, 'FloatingNavBar', {
    activeTab: 'people', onTabPress: () => {}, onSplitPress: () => {},
  });
  for (const label of nodes(normal).filter(n => n.type === 'Text')) {
    assert.equal(label.props.maxFontSizeMultiplier, undefined);
  }
});

test('group rows retain compact normal layout and reflow enlarged title, description and status', () => {
  for (const fontScale of [1, 2]) {
    const app = harness(fontScale);
    const tree = app.render('screens/GroupsListScreen.tsx', 'GroupsListScreen');
    const card = nodes(tree).find(n => n.props?.testID === 'group-card-g');
    assert.ok(card, 'expected a dense group card');
    const title = nodes(card).find(n => n.type === 'Text' && text(n) === app.group.name);
    const description = nodes(card).find(n => n.type === 'Text' && text(n) === app.group.description);
    assert.equal(flatten(card.props.style).flexDirection, fontScale === 1 ? 'row' : 'column');
    assert.equal(title.props.numberOfLines, fontScale === 1 ? 1 : undefined);
    assert.equal(description, undefined, 'dense cards drop the group description');
    assert.notEqual(title.props.allowFontScaling, false);
    assert.equal(title.props.maxFontSizeMultiplier, undefined);
    const badge = nodes(card).find(n => n.type === 'GroupBalanceBadge');
    if (fontScale === 2) assert.equal(flatten(badge.props.style).alignSelf, 'flex-start');
    for (const balances of [[], [{ user_id: 'me', amount: 123456.78, currency: 'USD' }], [{ user_id: 'me', amount: -42, currency: 'EUR' }]]) {
      const renderedBadge = app.render('components/GroupBalanceBadge.tsx', 'GroupBalanceBadge', {
        ...badge.props, currentUserId: 'me', loading: false, balanceData: { group_id: 'g', balances },
      });
      for (const node of nodes(renderedBadge)) {
        assert.equal(flatten(node.props.style).height, undefined, 'status remains content-sized');
        if (node.props?.numberOfLines != null) {
          assert.ok(node.props.numberOfLines <= 2, 'balance words may wrap once in the slot');
        }
        assert.notEqual(node.props.allowFontScaling, false);
        assert.equal(node.props.maxFontSizeMultiplier, undefined);
      }
      assert.ok(text(renderedBadge).length > 0);
      if (balances.length === 0) {
        assert.match(text(renderedBadge), /Even/);
        assert.doesNotMatch(text(renderedBadge), /Settled/i);
      } else if (balances[0].amount > 0) {
        assert.match(text(renderedBadge), /You're owed/);
      } else {
        assert.match(text(renderedBadge), /You owe/);
      }
    }
  }
});
