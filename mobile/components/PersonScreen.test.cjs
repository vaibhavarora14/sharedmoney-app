const assert = require('node:assert/strict');
const { readFileSync, existsSync, statSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');

// Person screen (redesign slice 5): the People row hook-in,
// the screen itself, its hand-off to the existing settle form, and the
// App.tsx wiring. Same harness as PeopleShell.test.cjs.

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
const byType = (tree, type) => nodes(tree).filter(n => n.type === type);

function harness({ width = 393, fontScale = 1, dark = false, hooks = {} } = {}) {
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
    '../hooks/useSettlements': { useSettlements: () => ({}), useCreateSettlement: () => ({}) },
    '../hooks/useTransactions': { useTransactions: () => ({}) },
    '../hooks/useUserProfiles': { useUserProfiles: () => ({}) },
    '../contexts/AuthContext': { useAuth: () => ({}) },
    '../components/DenseListCard': { DenseListCard: 'DenseListCard' },
    '../components/PersonAvatar': { PersonAvatar: 'PersonAvatar' },
    '../components/SendClaimLinkSheet': { SendClaimLinkSheet: 'SendClaimLinkSheet' },
    '../hooks/useRemoteFlag': { useRemoteFlag: () => false },
    '../hooks/useServerSwitch': { useServerSwitch: () => false },
    '../hooks/useParticipants': { useParticipants: () => ({ data: [] }) },
    '../hooks/useGroupInvitations': { useGroupInvitations: () => ({ data: [] }) },
    './CreateGroupScreen': { CreateGroupScreen: 'CreateGroupScreen' },
    './SettlementFormScreen': { SettlementFormScreen: 'SettlementFormScreen' },
    '../utils/errorHandling': { showErrorAlert: () => {} },
    '../utils/inviteLinks': { getGroupLinkUrl: id => `https://example.test/g/${id}` },
    '../utils/openSettleRemind': {
      openSettleRemind: async () => {},
      settleRemindLabel: (_channel, first) => (first ? `Remind ${first}` : 'Remind'),
    },
    './themeTokens': { darkThemeTokens: { primary: '#8FB0FF', onPrimary: '#0B1F57', background: '#0F1720', surface: '#141D27', surfaceElevated: '#1D2935' } },
    ...hooks,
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
        BackHandler: { addEventListener: () => ({ remove: () => {} }) },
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
    load: file => load(path.join(__dirname, '..', file)),
    render(file, name, props = {}) {
      stateIndex = 0;
      return expand(React.createElement(load(path.join(__dirname, '..', file))[name], props));
    },
  };
}

// --- Fixtures -------------------------------------------------------------

const YOU = 'u-you';

function line(groupId, groupName, currency, signedAmount, other) {
  return {
    groupId,
    groupName,
    kind: 'standard',
    amount: Math.abs(signedAmount),
    currency,
    direction: signedAmount < 0 ? 'pay' : 'receive',
    signedAmount,
    you: { user_id: YOU, participant_id: `p-you-${groupId}`, full_name: 'You', amount: -signedAmount, currency },
    other: { participant_id: `${other.participant}-${groupId}`, full_name: other.name, amount: signedAmount, currency, user_id: other.userId },
    originalParts: [],
  };
}

function personWith(key, name, userId, entries) {
  const other = { participant: `p-${key}`, name, userId };
  const byGroup = new Map();
  for (const [groupId, groupName, currency, amount] of entries) {
    const group = byGroup.get(groupId) ?? { groupId, groupName, kind: 'standard', currencies: [], lines: [] };
    group.currencies.push({ currency, amount, direction: amount < 0 ? 'pay' : 'receive' });
    group.lines.push(line(groupId, groupName, currency, amount, other));
    byGroup.set(groupId, group);
  }
  return {
    key,
    displayName: name,
    email: null,
    avatarUrl: null,
    userId: userId || null,
    currencies: [],
    groups: [...byGroup.values()],
  };
}

// Asha has an account; Goa trip in rupees, NYC weekend in both rupees and dollars.
const ASHA = personWith('user:u-asha', 'Asha Rao', 'u-asha', [
  ['goa', 'Goa trip', 'INR', 1200],
  ['nyc', 'NYC weekend', 'INR', -250],
  ['nyc', 'NYC weekend', 'USD', 40],
]);
// Rohan is a name only: no account, so never a UPI ID.
const ROHAN = personWith('participant:flat:p-rohan', 'Rohan', undefined, [['flat', 'Flat 4B', 'INR', -431.2]]);

function viewProps(app, person, overrides = {}) {
  const { personBalanceTabs } = app.load('utils/personScreen.ts');
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  const tabs = personBalanceTabs(person);
  return {
    calls,
    tabs,
    props: {
      person,
      fallbackName: person?.displayName ?? 'Asha Rao',
      loading: false,
      failed: false,
      onRetryBalances: record('retryBalances'),
      tabs,
      selectedTabId: tabs[0]?.id ?? null,
      onSelectTab: record('tab'),
      history: {
        lines: [],
        loading: false,
        failed: false,
        hasMore: false,
        loadingMore: false,
        onRetry: record('retry'),
        onLoadMore: record('more'),
      },
      currentUserId: YOU,
      now: new Date(2026, 11, 17, 12),
      onBack: record('back'),
      onOpenGroup: record('open'),
      onRecordSettlement: async data => { calls.push(['save', data]); },
      onRemind: record('remind'),
      ...overrides,
    },
  };
}

function history(app) {
  const { personHistoryLines } = app.load('utils/personScreen.ts');
  return personHistoryLines({
    transactions: [{
      id: 1, amount: 3600, description: 'Dinner at Thalassa', date: '2026-12-12', type: 'expense', group_id: 'goa', currency: 'INR',
      paid_by_participant_id: 'p-you-goa',
      splits: [
        { participant_id: 'p-you-goa', amount: 1200 },
        { participant_id: 'p-user:u-asha-goa', amount: 1200 },
        { participant_id: 'p-ravi', amount: 1200 },
      ],
    }],
    settlements: [{
      id: 's1', group_id: 'goa', from_user_id: 'u-asha', to_user_id: YOU,
      from_participant_id: 'p-user:u-asha-goa', to_participant_id: 'p-you-goa',
      amount: 300, currency: 'INR', notes: 'UPI · for Dinner', created_by: YOU, created_at: '2026-12-12T18:00:00',
    }],
    groupId: 'goa',
    currency: 'INR',
    you: { participantId: 'p-you-goa', userId: YOU },
    them: { participantId: 'p-user:u-asha-goa', userId: 'u-asha', name: 'Asha Rao' },
  });
}

// --- People row hook-in ---------------------------------------------------

test('with the Person screen wired, a People row opens that person', () => {
  const app = harness();
  const opened = [];
  const groups = [];
  const people = [ASHA, ROHAN];
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', {
    people, preferredCurrency: 'INR', loading: false, refreshFailed: false, hasActiveGroups: true,
    onRetry() {}, onSettleUp() {}, onSplitPress() {}, onCreateGroup() {},
    onOpenGroup: id => groups.push(id),
    onOpenPerson: person => opened.push(person.key),
  });
  const row = byTestId(tree, 'person-row-user:u-asha');
  assert.equal(row.props.accessibilityHint, 'Opens their balances and history');
  row.props.onPress();
  byTestId(tree, 'person-row-participant:flat:p-rohan').props.onPress();
  assert.deepEqual(opened, ['user:u-asha', 'participant:flat:p-rohan']);
  assert.deepEqual(groups, [], 'no group opens and no chooser instead');
  assert.equal(nodes(tree).find(n => n.type === 'Dialog').props.visible, false);
});

test('without onOpenPerson a People row keeps the old group route', () => {
  const app = harness();
  const groups = [];
  const tree = app.render('screens/PeopleHomeScreen.tsx', 'PeopleHomeView', {
    people: [ROHAN], preferredCurrency: 'INR', loading: false, refreshFailed: false, hasActiveGroups: true,
    onRetry() {}, onSettleUp() {}, onSplitPress() {}, onCreateGroup() {},
    onOpenGroup: id => groups.push(id),
  });
  const row = byTestId(tree, 'person-row-participant:flat:p-rohan');
  assert.equal(row.props.accessibilityHint, 'Opens the group');
  row.props.onPress();
  assert.deepEqual(groups, ['flat']);
});

// --- Person screen --------------------------------------------------------

test('Person screen shows one tab per group and currency and never adds currencies', () => {
  const app = harness();
  const { props, calls } = viewProps(app, ASHA);
  const tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  assert.equal(text(byTestId(tree, 'person-name')), 'Asha Rao');
  assert.equal(text(byTestId(tree, 'person-status')), 'Joined · On SharedMoney');
  const tabs = nodes(byTestId(tree, 'person-tabs')).filter(n => n.props?.accessibilityRole === 'tab');
  assert.deepEqual(tabs.map(t => t.props.testID), ['person-tab-goa:INR', 'person-tab-nyc:INR', 'person-tab-nyc:USD']);
  assert.deepEqual(tabs.map(t => text(t)), ['Goa trip₹1,200', 'NYC weekend₹250', 'NYC weekend$40']);
  assert.deepEqual(tabs.map(t => t.props.accessibilityState.selected), [true, false, false]);
  assert.equal(tabs[2].props.accessibilityLabel, 'NYC weekend, USD, Asha owes you $40');
  assert.doesNotMatch(text(tree), /1,240|1,490|950/, 'no cross-currency or cross-group total');
  assert.equal(text(byTestId(tree, 'person-hero')).startsWith('Asha owes you in Goa trip₹1,200'), true);
  tabs[2].props.onPress();
  assert.deepEqual(calls, [['tab', 'nyc:USD']]);

  const usd = app.render('screens/PersonScreen.tsx', 'PersonView', { ...props, selectedTabId: 'nyc:USD' });
  assert.equal(text(byTestId(usd, 'person-hero-amount')), '$40');
  assert.match(text(usd), /History · NYC weekend · USD/);
});

test('history is grouped by day with bills and payments for the selected tab', () => {
  const app = harness();
  const { props, calls } = viewProps(app, ASHA);
  const tree = app.render('screens/PersonScreen.tsx', 'PersonView', {
    ...props,
    history: { ...props.history, lines: history(app), hasMore: true },
  });
  assert.match(text(tree), /SAT 12 DEC/);
  const bill = byTestId(tree, 'person-history-bill:1');
  assert.equal(bill.props.accessibilityLabel, "Dinner at Thalassa, You paid ₹3,600 · 3 ways, Asha's share ₹1,200");
  assert.match(text(bill), /Their share₹1,200/);
  assert.doesNotMatch(text(bill), /Asha's share/, 'visible label never carries the name');
  const paid = byTestId(tree, 'person-history-payment:s1');
  assert.match(text(paid), /Asha paid you.*UPI · for Dinner.*Recorded by you.*received₹300/);
  byTestId(tree, 'person-history-more').props.onPress();
  byTestId(tree, 'person-open-group').props.onPress();
  byTestId(tree, 'person-back').props.onPress();
  assert.deepEqual(calls, [['more'], ['open', 'goa'], ['back']]);
  assert.equal(byTestId(tree, 'person-open-group').props.accessibilityLabel, 'Open Goa trip');
});

test('history loading, failure and empty states each say what happened', () => {
  const app = harness();
  const { props, calls } = viewProps(app, ASHA);
  const loading = app.render('screens/PersonScreen.tsx', 'PersonView', { ...props, history: { ...props.history, loading: true } });
  assert.ok(byTestId(loading, 'person-history-loading'));
  const failed = app.render('screens/PersonScreen.tsx', 'PersonView', { ...props, history: { ...props.history, failed: true } });
  byTestId(failed, 'person-history-retry').props.onPress();
  assert.deepEqual(calls, [['retry']]);
  const empty = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  assert.match(text(byTestId(empty, 'person-history-empty')), /No bills or payments with them here yet/);
  const settled = app.render('screens/PersonScreen.tsx', 'PersonView', { ...props, person: null, tabs: [], selectedTabId: null });
  assert.match(text(byTestId(settled, 'person-settled')), /You're even with Asha/);
  assert.equal(text(byTestId(settled, 'person-name')), 'Asha Rao', 'last known name stays');
  const offline = app.render('screens/PersonScreen.tsx', 'PersonView', { ...props, person: null, tabs: [], selectedTabId: null, failed: true });
  assert.equal(byTestId(offline, 'person-settled'), undefined, 'a failed load is never shown as even');
  byTestId(offline, 'person-balances-retry').props.onPress();
  assert.deepEqual(calls.pop(), ['retryBalances']);
});

function settleForm(tree) {
  const forms = byType(tree, 'SettlementFormScreen');
  assert.ok(forms.length <= 1);
  return forms[0];
}

test('Record and Remind open the existing settle form for that group and currency', async () => {
  const app = harness();
  const { props, calls } = viewProps(app, ASHA);
  let tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  assert.equal(settleForm(tree), undefined);
  const record = byTestId(tree, 'person-record');
  assert.equal(record.props.accessibilityLabel, 'Record a payment from Asha');
  record.props.onPress();
  tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  let form = settleForm(tree);
  assert.equal(form.props.visible, true);
  assert.equal(form.props.groupId, 'goa');
  assert.equal(form.props.groupName, 'Goa trip');
  assert.equal(form.props.initialCurrency, 'INR');
  assert.equal(form.props.initialAmount, 1200);
  assert.equal(form.props.fromParticipantId, 'p-user:u-asha-goa', 'they pay you');
  assert.equal(form.props.toParticipantId, 'p-you-goa');
  assert.equal(form.props.settlement, null);
  assert.equal(form.props.currentUserId, YOU);
  assert.deepEqual(form.props.groupMembers.map(m => m.participant_id), ['p-you-goa', 'p-user:u-asha-goa']);
  assert.equal(form.props.remindLabel, 'Remind Asha');
  form.props.onRemindPress();
  assert.equal(calls.pop()[1].groupId, 'goa');
  // Saving goes through the form's own "Yes, record it" step, then the existing create call.
  await form.props.onSave({ group_id: 'goa', from_participant_id: 'p-user:u-asha-goa', to_participant_id: 'p-you-goa', amount: 1200, currency: 'INR' });
  assert.deepEqual(calls.pop(), ['save', { group_id: 'goa', from_participant_id: 'p-user:u-asha-goa', to_participant_id: 'p-you-goa', amount: 1200, currency: 'INR' }]);
  tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  assert.equal(settleForm(tree), undefined, 'form closes after a save');

  byTestId(tree, 'person-remind').props.onPress();
  tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  form = settleForm(tree);
  assert.equal(form.props.groupId, 'goa');
  assert.equal(form.props.initialCurrency, 'INR');
  assert.equal(form.props.remindLabel, 'Remind Asha');
  form.props.onDismiss();
  assert.equal(settleForm(app.render('screens/PersonScreen.tsx', 'PersonView', props)), undefined);
});

test('Pay opens the settle form for the selected group and currency, never another', () => {
  const app = harness();
  const { props } = viewProps(app, ASHA, { selectedTabId: 'nyc:INR', payeeUpiId: 'asha@upi' });
  let tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  assert.equal(byTestId(tree, 'person-record'), undefined, 'you owe: Pay instead of Record');
  const pay = byTestId(tree, 'person-pay');
  assert.equal(text(pay), 'Pay Asha');
  assert.equal(pay.props.accessibilityLabel, 'Pay Asha ₹250');
  assert.equal(text(byTestId(tree, 'person-pay-hint')), 'Pay ₹250 to Asha with your UPI app on the next screen. When you come back, we ask if it went through.');
  assert.equal(pay.props.accessibilityHint, text(byTestId(tree, 'person-pay-hint')));
  pay.props.onPress();
  tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  const form = settleForm(tree);
  assert.equal(form.props.groupId, 'nyc');
  assert.equal(form.props.initialCurrency, 'INR');
  assert.equal(form.props.initialAmount, 250);
  assert.equal(form.props.fromParticipantId, 'p-you-nyc', 'you pay them');
  assert.equal(form.props.toParticipantId, 'p-user:u-asha-nyc');
  assert.equal(form.props.balance.user_id, 'u-asha', 'the form looks up the payee UPI ID itself');
  assert.equal(form.props.remindLabel, undefined, 'no Remind when you owe');
  // Slice 10: the shared hand-off gives the form the Person screen's no-UPI-ID wording,
  // shown by the form only if the lookup answers "none".
  assert.equal(form.props.noPayeeUpiIdNote, "Asha hasn't added a UPI ID. Record cash or another way.");
});

test('name-only and non-INR payees get no UPI promise; the form gets no account to pay', () => {
  const app = harness();
  const rohan = viewProps(app, ROHAN);
  let tree = app.render('screens/PersonScreen.tsx', 'PersonView', rohan.props);
  assert.equal(text(byTestId(tree, 'person-status')), 'Name only · Not on SharedMoney');
  assert.equal(byTestId(tree, 'person-tabs'), undefined, 'one balance: no tab strip');
  assert.equal(text(byTestId(tree, 'person-hero-amount')), '₹431.20', 'paise kept');
  const hint = text(byTestId(tree, 'person-pay-hint'));
  assert.match(hint, /Rohan isn't on SharedMoney, so there's no UPI ID to pay/);
  assert.doesNotMatch(hint, /Opens your UPI app/);
  byTestId(tree, 'person-pay').props.onPress();
  tree = app.render('screens/PersonScreen.tsx', 'PersonView', rohan.props);
  const form = settleForm(tree);
  assert.equal(form.props.groupId, 'flat');
  assert.ok(!form.props.balance.user_id, 'no account means the existing form hides UPI');

  const usdDebt = personWith('user:u-sam', 'Sam', 'u-sam', [['nyc', 'NYC weekend', 'USD', -40]]);
  const usd = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, usdDebt, { payeeUpiId: 'sam@upi' }).props);
  assert.equal(text(byTestId(usd, 'person-pay-hint')), 'UPI works in rupees only. Record how you paid in USD.');

  // UPI ID still loading or failed to load: no UPI promise.
  const unknown = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, ASHA, { selectedTabId: 'nyc:INR' }).props);
  assert.equal(text(byTestId(unknown, 'person-pay-hint')), 'Choose how you paid on the next screen.');
});

// Ravi as the balances function returns him: no account, so user_id repeats his participant id.
const RAVI_PID = 'e2222222-2222-2222-2222-222222222222';

function raviPeople(app, extras = {}) {
  const { clubPersonSettlements } = app.load('utils/peopleSettlements.ts');
  const { createPreviewRateBook } = app.load('utils/previewRates.ts');
  return clubPersonSettlements([{
    groupId: 'demo',
    groupName: 'You Owe Demo',
    balances: [
      { user_id: YOU, participant_id: 'p-you-demo', full_name: 'You', amount: -500, currency: 'INR' },
      { user_id: RAVI_PID, participant_id: RAVI_PID, full_name: 'Ravi', avatar_url: null, amount: 500, currency: 'INR', ...extras },
    ],
    unifyEnabled: false,
    settlementCurrency: 'INR',
    rateBook: createPreviewRateBook(),
    defaultCurrency: 'INR',
  }], YOU);
}

test('a name-only person from the real balances response shows Name only and no UPI lookup', () => {
  const profileLookups = [];
  let people = [];
  const hooked = harness({
    hooks: {
      '../hooks/useGroups': { useGroups: () => ({ data: [{ id: 'demo', user_status: 'active' }] }) },
      '../hooks/useUserProfiles': { useUserProfiles: ids => { profileLookups.push(ids); return { data: new Map(), isLoading: false }; } },
      '../hooks/useTransactions': { useTransactions: () => ({ data: [] }) },
      '../hooks/useSettlements': { useSettlements: () => ({ data: { settlements: [] } }), useCreateSettlement: () => ({}) },
      '../contexts/AuthContext': { useAuth: () => ({ user: { id: YOU } }) },
      '../hooks/usePeopleSettlements': { usePeopleSettlements: () => ({ people, isLoading: false, refetch: async () => {} }) },
    },
  });
  people = raviPeople(hooked);
  const [ravi] = people;
  assert.equal(ravi.userId, RAVI_PID, 'the response echoes the participant id as user_id');
  const props = { personKey: ravi.key, fallbackName: 'Ravi', onBack: () => {}, onOpenGroup: () => {} };
  let tree = hooked.render('screens/PersonScreen.tsx', 'PersonScreen', props);
  assert.equal(text(byTestId(tree, 'person-status')), 'Name only · Not on SharedMoney');
  assert.equal(text(byTestId(tree, 'person-pay-hint')), "Ravi isn't on SharedMoney, so there's no UPI ID to pay. Record cash or another way.");
  assert.ok(profileLookups.length > 0);
  assert.ok(profileLookups.every(ids => ids.length === 0), 'no profile / UPI ID lookup for a name-only person');
  byTestId(tree, 'person-pay').props.onPress();
  tree = hooked.render('screens/PersonScreen.tsx', 'PersonScreen', props);
  const form = settleForm(tree);
  assert.equal(form.props.toParticipantId, RAVI_PID, 'still records against his participant');
  assert.ok(!form.props.balance.user_id, 'the settle form gets no account, so it looks up no UPI ID');
  assert.ok(form.props.groupMembers.every(m => m.user_id !== RAVI_PID));
  assert.ok(form.props.participants.every(p => p.user_id !== RAVI_PID));

  // Only an email known: Invited, still no lookup.
  people = raviPeople(hooked, { email: 'ravi@example.test' });
  profileLookups.length = 0;
  tree = hooked.render('screens/PersonScreen.tsx', 'PersonScreen', { ...props, personKey: people[0].key });
  assert.equal(text(byTestId(tree, 'person-status')), "Invited · Hasn't joined yet");
  assert.ok(profileLookups.every(ids => ids.length === 0));
});

test('320 px and 200% text stack the actions and never clamp text', () => {
  for (const options of [{ width: 320 }, { fontScale: 2 }, { width: 320, fontScale: 2 }]) {
    const app = harness(options);
    const { props } = viewProps(app, ASHA);
    const tree = app.render('screens/PersonScreen.tsx', 'PersonView', {
      ...props,
      history: { ...props.history, lines: history(app) },
    });
    // The status chip is the one exception: one line by design (Design r2 #3).
    for (const label of byType(tree, 'Text').filter(n => n.props.testID !== 'person-status-label')) {
      assert.equal(label.props.numberOfLines, undefined, `${text(label)} must wrap`);
      assert.notEqual(label.props.allowFontScaling, false);
      assert.equal(flatten(label.props.style).height, undefined);
    }
    const actions = nodes(byTestId(tree, 'person-hero')).find(n => n.type === 'View' && flatten(n.props.style).gap === 10);
    assert.equal(flatten(actions.props.style).flexDirection, 'column', 'Remind and Record stack');
    for (const id of ['person-remind', 'person-record', 'person-open-group']) {
      assert.ok(flatten(byTestId(tree, id).props.style).minHeight >= 48, `${id} is a 48dp target`);
    }
    assert.equal(flatten(byTestId(tree, 'person-tabs').props.style).flexWrap, 'wrap');
    for (const tab of nodes(tree).filter(n => n.props?.accessibilityRole === 'tab')) {
      assert.ok(flatten(tab.props.style).minHeight >= 48);
    }
  }
  const wide = harness().render('screens/PersonScreen.tsx', 'PersonView', viewProps(harness(), ASHA).props);
  const row = nodes(byTestId(wide, 'person-hero')).find(n => n.type === 'View' && flatten(n.props.style).gap === 10);
  assert.equal(flatten(row.props.style).flexDirection, 'row');
});

test('Remind, Record and Pay labels wrap or stack, never truncate, at any width', () => {
  // 360 px is where "Record payment" used to be cut to "Record …"; 305 px is narrower still.
  for (const width of [305, 360, 393, 600]) {
    const app = harness({ width });
    const tree = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, ASHA).props);
    const row = nodes(byTestId(tree, 'person-hero')).find(n => n.type === 'View' && flatten(n.props.style).gap === 10);
    // Wide: side by side only when both fit; otherwise the second button wraps onto its own line.
    // Narrow: an unwrapped column, so each button can stretch to the full content width.
    assert.equal(flatten(row.props.style).flexWrap, width < 360 ? 'nowrap' : 'wrap', `${width}px wrap mode`);
    for (const id of ['person-remind', 'person-record']) {
      const button = byTestId(tree, id);
      assert.equal(button.type, 'TouchableRipple', `${id} is not a one-line Paper Button`);
      const style = flatten(button.props.style);
      assert.notEqual(style.flexShrink, 1, `${id} never shrinks below its label`);
      assert.equal(style.maxWidth, '100%', `${id} wraps its label when alone on a line`);
      const label = byType(button, 'Text')[0];
      assert.equal(label.props.numberOfLines, undefined, `${id} label must wrap`);
      assert.equal(flatten(label.props.style).flexShrink, 1);
    }
    assert.equal(text(byTestId(tree, 'person-record')), 'Record payment');
    assert.equal(byType(tree, 'Button').some(b => /Record|Remind|Pay/.test(text(b))), false);
    const pay = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, ASHA, { selectedTabId: 'nyc:INR' }).props);
    const payButton = byTestId(pay, 'person-pay');
    assert.equal(payButton.type, 'TouchableRipple');
    assert.equal(flatten(payButton.props.style).maxWidth, '100%');
    assert.equal(byType(payButton, 'Text')[0].props.numberOfLines, undefined, 'Pay label must wrap');
  }
});

test('the selected group/currency tab is announced as selected', () => {
  const app = harness();
  const { props } = viewProps(app, ASHA, { selectedTabId: 'nyc:USD' });
  const tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  const tabs = nodes(byTestId(tree, 'person-tabs')).filter(n => n.props?.accessibilityRole === 'tab');
  assert.equal(byTestId(tree, 'person-tabs').props.accessibilityRole, 'tablist');
  // TalkBack / VoiceOver read accessibilityState; web reads aria-selected.
  assert.deepEqual(tabs.map(t => t.props.accessibilityState.selected), [false, false, true]);
  assert.deepEqual(tabs.map(t => t.props['aria-selected']), [false, false, true]);
});

test('every button, tab and history row has an accessible name', () => {
  const app = harness();
  const { props } = viewProps(app, ASHA, { history: { ...viewProps(app, ASHA).props.history, lines: history(app), hasMore: true } });
  const tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  const interactive = nodes(tree).filter(n => n.type === 'Button' || n.type === 'Appbar.BackAction' || ['tab', 'button'].includes(n.props?.accessibilityRole));
  assert.ok(interactive.length >= 7);
  for (const node of interactive) assert.ok(node.props.accessibilityLabel, `${node.props.testID} needs a label`);
  for (const row of nodes(tree).filter(n => String(n.props?.testID).startsWith('person-history-') && n.props.accessible)) {
    assert.ok(row.props.accessibilityLabel);
  }
});

test('Person screen in light and dark mode uses theme tokens with readable ink', () => {
  const { contrastRatio } = harness().load('utils/colorContrast.ts');
  for (const dark of [false, true]) {
    const app = harness({ dark });
    const colors = app.theme.colors;
    const { props } = viewProps(app, ASHA);
    const tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
    assert.equal(flatten(byTestId(tree, 'person-screen').props.style).backgroundColor, colors.background);
    const hero = flatten(byTestId(tree, 'person-hero').props.style).backgroundColor;
    assert.equal(hero, colors.elevation.level2);
    const owed = flatten(byTestId(tree, 'person-hero-amount').props.style).color;
    assert.equal(owed, colors.tertiary);
    assert.ok(contrastRatio(owed, colors.surface) >= 4.5, `owed ink in ${dark ? 'dark' : 'light'}`);
    const selected = flatten(byTestId(tree, 'person-tab-goa:INR').props.style).backgroundColor;
    assert.equal(selected, colors.primaryContainer);
    assert.ok(contrastRatio(colors.onPrimaryContainer, colors.primaryContainer) >= 4.5);
    const pay = app.render('screens/PersonScreen.tsx', 'PersonView', { ...props, selectedTabId: 'nyc:INR' });
    const owe = flatten(byTestId(pay, 'person-hero-amount').props.style).color;
    assert.equal(owe, dark ? colors.secondary : colors.onSecondaryContainer);
    assert.ok(contrastRatio(owe, colors.surface) >= 4.5, `owe ink in ${dark ? 'dark' : 'light'}`);
  }
});

test('Person screen status uses the shared chip: icon plus text, readable in light and dark', () => {
  const { contrastRatio } = harness().load('utils/colorContrast.ts');
  for (const dark of [false, true]) {
    const app = harness({ dark });
    const colors = app.theme.colors;
    const tree = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, ASHA).props);
    const chip = byTestId(tree, 'person-status');
    const icon = nodes(chip).find(n => n.type === 'Icon');
    assert.equal(icon.props.source, 'account-check-outline');
    assert.equal(chip.props.accessibilityLabel, 'Joined, On SharedMoney');
    // Here the chip carries the detail ("Joined · On SharedMoney"), so it wraps
    // rather than ending in "…" at large text (rows keep one-line chips).
    assert.equal(byTestId(chip, 'person-status-label').props.numberOfLines, undefined, 'wraps, never "…"');
    const { compositeHex } = app.load('utils/colorContrast.ts');
    const bg = flatten(chip.props.style).backgroundColor;
    assert.equal(bg, compositeHex(colors.primary, 0.2, colors.background), 'Joined: ~20% primary over the screen');
    assert.equal(flatten(chip.props.style).borderColor, bg, 'no border on Joined');
    assert.ok(contrastRatio(icon.props.color, bg) >= 4.5, `joined ink in ${dark ? 'dark' : 'light'}`);
    assert.ok(contrastRatio(colors.onSurfaceVariant, colors.background) >= 4.5, `outlined ink in ${dark ? 'dark' : 'light'}`);
  }
});

// --- App.tsx wiring ---------------------------------------------------------

function appSource() {
  const file = path.join(__dirname, '../App.tsx');
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

test('App.tsx always wires the Person screen; no flag decides it', () => {
  const source = appSource();
  const uses = [];
  (function visit(node) {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === 'PersonScreen') uses.push(node);
    if (ts.isJsxAttribute(node) && node.name.getText(source) === 'onOpenPerson') uses.push(node);
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'setCurrentRoute' && node.arguments[0]?.getText(source) === '"person"') uses.push(node);
    ts.forEachChild(node, visit);
  })(source);
  assert.equal(uses.length, 3, 'one screen, one row hook, one route change');
  const full = source.getFullText();
  assert.match(full, /if \(currentRoute === "person" && personRoute\) \{/);
  assert.doesNotMatch(full, /(?<!utils\/)\bpeopleHome\b/);
  assert.doesNotMatch(full, /people_home/);
});

// --- Design round 2 -------------------------------------------------------

test('"Pay <name>" only when the next screen opens UPI; otherwise "Record payment" with no tick', () => {
  const app = harness();
  const payOf = (person, overrides) => byTestId(app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, person, overrides).props), 'person-pay');
  const iconOf = button => nodes(button).find(n => n.type === 'Icon').props.source;

  // Ravi as the balances function returns him: name only, no UPI ID.
  const { peopleBalancesByCurrency } = app.load('utils/peopleBalances.ts');
  const [ravi] = peopleBalancesByCurrency(raviPeople(app), { groups: [{ id: 'demo', user_status: 'active' }] });
  assert.equal(ravi.displayName, 'Ravi');
  const raviPay = payOf(ravi);
  assert.equal(text(raviPay), 'Record payment');
  assert.equal(raviPay.props.accessibilityLabel, 'Record a payment to Ravi, ₹500');
  assert.notEqual(iconOf(raviPay), 'check', 'no tick: the app records, it does not move money');
  assert.equal(iconOf(raviPay), 'pencil-outline');
  const raviTree = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, ravi).props);
  assert.doesNotMatch(text(raviTree), /Pay Ravi/);
  assert.match(text(byTestId(raviTree, 'person-pay-hint')), /no UPI ID to pay/);

  // Rohan (name only), USD, no UPI ID and not-yet-known UPI: all Record payment.
  for (const [person, overrides] of [
    [ROHAN, {}],
    [personWith('user:u-sam', 'Sam', 'u-sam', [['nyc', 'NYC weekend', 'USD', -40]]), { payeeUpiId: 'sam@upi' }],
    [ASHA, { selectedTabId: 'nyc:INR', payeeUpiId: '' }],
    [ASHA, { selectedTabId: 'nyc:INR' }],
  ]) {
    const pay = payOf(person, overrides);
    assert.equal(text(pay), 'Record payment', `${person.displayName} ${JSON.stringify(overrides)}`);
    assert.equal(iconOf(pay), 'pencil-outline');
  }
  // Only a real UPI payment keeps "Pay Asha".
  const upi = payOf(ASHA, { selectedTabId: 'nyc:INR', payeeUpiId: 'asha@upi' });
  assert.equal(text(upi), 'Pay Asha');
  assert.equal(upi.props.accessibilityLabel, 'Pay Asha ₹250');
  assert.equal(iconOf(upi), 'cellphone-arrow-down');
  // The receive side's Record payment uses the same no-tick icon.
  const record = byTestId(app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, ASHA).props), 'person-record');
  assert.equal(iconOf(record), 'pencil-outline');
});

test('history rows say "Their share" / "Your share" and keep the amount right-aligned in one column', () => {
  const app = harness({ width: 305 });
  const { personHistoryLines } = app.load('utils/personScreen.ts');
  const meera = { participantId: 'p-meera', userId: null, name: 'meera.invite' };
  const lines = personHistoryLines({
    transactions: [
      { id: 7, amount: 900, description: 'Groceries', date: '2026-12-14', type: 'expense', group_id: 'goa', currency: 'INR',
        paid_by_participant_id: 'p-you-goa', splits: [{ participant_id: 'p-you-goa', amount: 450 }, { participant_id: 'p-meera', amount: 450 }] },
      { id: 8, amount: 600, description: 'Cab', date: '2026-12-13', type: 'expense', group_id: 'goa', currency: 'INR',
        paid_by_participant_id: 'p-meera', splits: [{ participant_id: 'p-you-goa', amount: 300 }, { participant_id: 'p-meera', amount: 300 }] },
    ],
    settlements: [],
    groupId: 'goa',
    currency: 'INR',
    you: { participantId: 'p-you-goa', userId: YOU },
    them: meera,
  });
  const { props } = viewProps(app, ASHA);
  const tree = app.render('screens/PersonScreen.tsx', 'PersonView', { ...props, history: { ...props.history, lines } });
  const groceries = byTestId(tree, 'person-history-bill:7');
  assert.match(text(groceries), /Their share₹450/);
  assert.doesNotMatch(text(groceries), /meera\.invite's share/);
  assert.match(groceries.props.accessibilityLabel, /meera\.invite's share ₹450$/, 'screen readers still hear whose share');
  assert.match(text(byTestId(tree, 'person-history-bill:8')), /Your share₹300/);
  for (const id of ['person-history-bill:7', 'person-history-bill:8']) {
    const row = byTestId(tree, id);
    const rowStyle = typeof row.props.style === 'function' ? row.props.style({ pressed: false }) : row.props.style;
    assert.equal(flatten(rowStyle).flexDirection, 'row');
    assert.equal(flatten(rowStyle).flexWrap, undefined, 'the amount never drops onto its own line');
    const [, body, amount] = React.Children.toArray(row.props.children);
    assert.equal(flatten(body.props.style).minWidth, 0, 'the body wraps, not the row');
    assert.equal(flatten(amount.props.style).alignItems, 'flex-end');
    for (const label of byType(amount, 'Text')) assert.equal(flatten(label.props.style).textAlign, 'right');
  }
});

test('a history row opens its bill or payment (a Pressable, so web clicks and keys work too)', () => {
  const app = harness({ width: 320 });
  const { personHistoryLines } = app.load('utils/personScreen.ts');
  const { personHistoryOpenTarget } = app.load('screens/PersonScreen.tsx');
  const meera = { participantId: 'p-meera', userId: null, name: 'Meera' };
  const groceries = { id: 7, amount: 900, description: 'Groceries', date: '2026-12-14', type: 'expense', group_id: 'goa', currency: 'INR',
    paid_by_participant_id: 'p-you-goa', splits: [{ participant_id: 'p-you-goa', amount: 450 }, { participant_id: 'p-meera', amount: 450 }] };
  const paid = { id: 's-1', group_id: 'goa', amount: 200, currency: 'INR', created_at: '2026-12-15T10:00:00Z',
    from_participant_id: 'p-meera', to_participant_id: 'p-you-goa', from_user_id: null, to_user_id: YOU };
  const lines = personHistoryLines({
    transactions: [groceries], settlements: [paid], groupId: 'goa', currency: 'INR',
    you: { participantId: 'p-you-goa', userId: YOU }, them: meera,
  });
  const opened = [];
  const { props } = viewProps(app, ASHA);
  const tree = app.render('screens/PersonScreen.tsx', 'PersonView', {
    ...props, history: { ...props.history, lines }, onOpenHistoryLine: line => opened.push(line.id),
  });
  const bill = byTestId(tree, 'person-history-bill:7');
  assert.equal(bill.type, 'Pressable');
  assert.equal(bill.props.accessibilityRole, 'button');
  assert.equal(bill.props.accessibilityHint, 'Opens the bill');
  assert.equal(bill.props.disabled, false);
  bill.props.onPress();
  assert.deepEqual(opened, ['bill:7']);

  // The line maps to the bill (with its row as a snapshot) or the payment.
  assert.deepEqual(personHistoryOpenTarget({ kind: 'bill', id: 'bill:7' }, [groceries], []), { kind: 'expense', id: 7, snapshot: groceries });
  assert.deepEqual(personHistoryOpenTarget({ kind: 'payment', id: 'payment:s-1' }, [], [paid]), { kind: 'payment', id: 's-1', snapshot: paid });
  assert.deepEqual(personHistoryOpenTarget({ kind: 'bill', id: 'bill:9' }, [], []), { kind: 'expense', id: 9, snapshot: null });

  // No handler (nothing to open): not a button.
  const still = byTestId(app.render('screens/PersonScreen.tsx', 'PersonView', { ...props, history: { ...props.history, lines } }), 'person-history-bill:7');
  assert.equal(still.props.disabled, true);
  assert.equal(still.props.accessibilityRole, undefined);
});

test('PersonScreen hands the opened line to App as group + bill detail', () => {
  const source = readFileSync(path.join(__dirname, '../screens/PersonScreen.tsx'), 'utf8');
  assert.match(source, /onOpenHistoryLine=\{tab && onOpenBill\s+\? \(line\) => \{\s+const target = personHistoryOpenTarget\(line, transactions\.data, groupSettlements\.data\.settlements\);\s+if \(target\) onOpenBill\(tab\.groupId, target\);/);
});

test('names without spaces break only after . _ @, else one line with "…"; full name is spoken', () => {
  const app = harness({ width: 305 });
  const { personNameLayout } = app.load('utils/peopleHome.ts');
  assert.deepEqual(personNameLayout('Asha Rao'), { text: 'Asha Rao', singleLine: false });
  assert.deepEqual(personNameLayout('meera.invite'), { text: 'meera.​invite', singleLine: false });
  assert.deepEqual(personNameLayout('ravi_k@work'), { text: 'ravi_​k@​work', singleLine: false });
  assert.deepEqual(personNameLayout('meera.'), { text: 'meera.', singleLine: true }, 'no break after a trailing dot');
  assert.deepEqual(personNameLayout('Venkataraghavanmeenakshisundaram'), { text: 'Venkataraghavanmeenakshisundaram', singleLine: true });

  for (const [name, lines] of [['meera.invite', undefined], ['Venkataraghavanmeenakshisundaram', 1]]) {
    const person = personWith('user:u-x', name, 'u-x', [['goa', 'Goa trip', 'INR', 100]]);
    const screen = byTestId(app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, person).props), 'person-name');
    assert.equal(screen.props.accessibilityLabel, name);
    assert.equal(screen.props.numberOfLines, lines, name);
    assert.equal(text(screen).replace(/​/g, ''), name);
  }
});

test('stacked layout: the name column fills the width and actions stack unwrapped', () => {
  const long = personWith('user:u-x', 'Venkataraghavanmeenakshisundaram', 'u-x', [['goa', 'Goa trip', 'INR', 100]]);
  for (const options of [{ width: 305 }, { fontScale: 2 }]) {
    const app = harness(options);
    const tree = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, long).props);
    const column = flatten(byTestId(tree, 'person-identity-text').props.style);
    assert.equal(column.alignSelf, 'stretch', 'text column takes the row width, so the name ellipsizes');
    assert.equal(column.minWidth, 0);
    const name = byTestId(tree, 'person-name');
    assert.equal(name.props.numberOfLines, 1);
    assert.equal(name.props.ellipsizeMode, 'tail');
    assert.equal(name.props.accessibilityLabel, 'Venkataraghavanmeenakshisundaram');
    assert.equal(flatten(name.props.style).maxWidth, '100%');
    const actions = flatten(nodes(byTestId(tree, 'person-hero')).find(n => n.type === 'View' && flatten(n.props.style).gap === 10).props.style);
    assert.equal(actions.flexDirection, 'column');
    assert.equal(actions.flexWrap, 'nowrap');
    assert.equal(actions.alignItems, 'stretch');
  }
  const app = harness({ width: 393 });
  const wide = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, long).props);
  assert.equal(flatten(byTestId(wide, 'person-identity-text').props.style).alignSelf, undefined, 'row layout unchanged');
  const row = flatten(nodes(byTestId(wide, 'person-hero')).find(n => n.type === 'View' && flatten(n.props.style).gap === 10).props.style);
  assert.equal(row.flexDirection, 'row');
  assert.equal(row.flexWrap, 'wrap');
});

test('at 305 px Remind, Record payment and the pay button are full width, one per line', () => {
  for (const width of [305, 320]) {
    const app = harness({ width });
    const tree = app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, ASHA).props);
    const actions = nodes(byTestId(tree, 'person-hero')).find(n => n.type === 'View' && flatten(n.props.style).gap === 10);
    assert.equal(flatten(actions.props.style).flexDirection, 'column');
    assert.equal(flatten(actions.props.style).alignItems, 'stretch');
    assert.equal(flatten(actions.props.style).flexWrap, 'nowrap', `${width}px: a wrapping column would shrink to its widest button`);
    for (const id of ['person-remind', 'person-record']) {
      assert.equal(flatten(byTestId(tree, id).props.style).alignSelf, 'stretch', `${width}px ${id} full width`);
    }
    const pay = byTestId(app.render('screens/PersonScreen.tsx', 'PersonView', viewProps(app, ROHAN).props), 'person-pay');
    assert.equal(flatten(pay.props.style).alignSelf, 'stretch');
  }
});
