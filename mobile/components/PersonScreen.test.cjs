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
      ScrollArea:'Dialog.ScrollArea', Title: 'Dialog.Title', Content: 'Dialog.Content', Actions: 'Dialog.Actions',
    }),
  });
  const overrides = {
    '../hooks/useBalances': { useBalances: () => ({ data: { group_balances: [] } }) },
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
    currencies: [...new Set(entries.map(e => e[2]))].map(currency => {
      const amount = entries.reduce((sum,e) => sum + (e[2] === currency ? e[3] : 0),0);
      return {currency, amount, direction: amount > 0 ? 'receive' : amount < 0 ? 'pay' : 'settled'};
    }),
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

test('Person shows the net, other currencies, and the destination of every open balance', () => {
  for (const [width,fontScale,dark] of [[393,1,false],[320,1,true],[305,2,false]]) {
    const app = harness({width,fontScale,dark});
    const {props,calls,tabs} = viewProps(app,ASHA,{payeeUpiId:'test@upi'});
    const tree = app.render('screens/PersonScreen.tsx','PersonView',props);
    assert.equal(text(byTestId(tree,'person-hero-amount')),'₹950');
    assert.match(text(tree),/Asha also owes you \$40, kept in USD/);
    assert.equal(byTestId(tree,'person-tabs'),undefined);
    assert.equal(byTestId(tree,'person-pay'),undefined);
    assert.equal(byTestId(tree,'person-status'),undefined);
    assert.equal(text(byTestId(tree,'person-record')),'Record payment');
    for (const tab of tabs) byTestId(tree,'person-balance-'+tab.id).props.onPress();
    assert.deepEqual(calls,[['open','goa'],['open','nyc'],['open','nyc']]);
  }
});

test('Recent shows dates, signed shares and unsigned payments even during partial failure', () => {
  const app = harness();
  const {props,calls} = viewProps(app,ASHA);
  const tree = app.render('screens/PersonScreen.tsx','PersonView',{...props,
    history:{...props.history,lines:history(app),failed:true,hasMore:true}});
  assert.match(text(byTestId(tree,'person-history-bill:1')),/You paid ₹3,600 · 12 Dec\+₹1,200/);
  assert.match(text(byTestId(tree,'person-history-payment:s1')),/Recorded by you · 12 Dec₹300/);
  assert.match(text(tree),/Some history couldn’t load/);
  byTestId(tree,'person-history-more').props.onPress();
  byTestId(tree,'person-history-retry').props.onPress();
  assert.deepEqual(calls,[['more'],['retry']]);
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
  record.props.onPress();
  tree = app.render('screens/PersonScreen.tsx', 'PersonView', props);
  assert.equal(settleForm(tree), undefined);
  const dialog = byType(tree,'Dialog')[0];
  assert.match(text(dialog),/Which balance/);
  assert.equal(byType(dialog,'Pressable').length,3);
  assert.deepEqual(calls,[]);
  byTestId(dialog,'person-balance-goa:INR').props.onPress();
  tree = app.render('screens/PersonScreen.tsx','PersonView',props);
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
  const remind = byType(tree,'Dialog')[0];
  assert.equal(byTestId(remind,'person-balance-nyc:INR'),undefined);
  byTestId(remind,'person-balance-nyc:USD').props.onPress();
  const [intent,line] = calls.pop();
  assert.equal(intent,'remind');
  assert.equal(line.currency,'USD');
  assert.equal(line.groupId,'nyc');
  assert.equal(settleForm(app.render('screens/PersonScreen.tsx','PersonView',props)),undefined);
});

test('balance selection updates while open and cancels without a write', () => {
  const app = harness();
  const {props,calls} = viewProps(app,ASHA);
  const draw = p => app.render('screens/PersonScreen.tsx','PersonView',p);
  byTestId(draw(props),'person-record').props.onPress();
  const dialog = byType(draw({...props,tabs:props.tabs.slice(1)}),'Dialog')[0];
  assert.equal(byTestId(dialog,'person-balance-goa:INR'),undefined);
  dialog.props.onDismiss();
  assert.equal(byType(draw(props),'Dialog').length,0);
  byTestId(draw(props),'person-record').props.onPress();
  const settled = draw({...props,person:null,tabs:[]});
  assert.ok(byTestId(settled,'person-settled'));
  assert.equal(byType(settled,'Dialog').length,0);
  assert.deepEqual(calls,[]);
});

test('single debt offers Pay only for INR with a known UPI ID, retaining confirm and payment direction', () => {
  for (const [currency,id,hint] of [['INR','test@upi','Opens your UPI app. When you come back, we ask if it went through.'],
    ['INR',undefined,''],['INR',null,"Asha hasn't added a UPI ID."],['USD',null,'UPI works in rupees only.']]) {
    const app = harness();
    const person = personWith('user:u-asha','Asha Rao','u-asha',[['nyc','NYC weekend',currency,-250]]);
    const {props,calls} = viewProps(app,person,{payeeUpiId:id});
    const draw = p => app.render('screens/PersonScreen.tsx','PersonView',p);
    const tree = draw(props);
    assert.equal(text(byTestId(tree,'person-pay-hint')),hint);
    assert.equal(byTestId(tree,'person-remind'),undefined);
    const button = byTestId(tree,id ? 'person-pay' : 'person-record');
    assert.equal(text(button),id ? 'Pay Asha' : 'Record payment');
    button.props.onPress();
    const next = draw({...props,payeeUpiId:'new@upi'});
    assert.equal(text(byTestId(next,id ? 'person-pay' : 'person-record')),text(button));
    const form = settleForm(next);
    assert.equal(form.props.groupId,'nyc');
    assert.equal(form.props.initialCurrency,currency);
    assert.equal(form.props.initialAmount,250);
    assert.equal(form.props.fromParticipantId,'p-you-nyc');
    assert.equal(form.props.toParticipantId,'p-user:u-asha-nyc');
    assert.deepEqual(calls,[]);
  }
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

test('a name-only person from the real balances response shows Not on SharedMoney and no UPI lookup', () => {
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
  assert.equal(text(byTestId(tree, 'person-status')), 'Not on SharedMoney');
  assert.equal(byTestId(tree,'person-pay-hint'),undefined);
  assert.ok(profileLookups.length > 0);
  assert.ok(profileLookups.every(ids => ids.length === 0), 'no profile / UPI ID lookup for a name-only person');
  byTestId(tree, 'person-record').props.onPress();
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
  assert.equal(text(byTestId(tree, 'person-status')), "Invited, hasn't joined yet");
  assert.ok(profileLookups.every(ids => ids.length === 0));
});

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
  assert.match(source, /personHistoryOpenTarget\(line, source.transactions, source.settlements\)/);
  assert.match(source, /onOpenBill\(entry.groupId, target\)/);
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

test('offsetting debts are even overall unless another currency remains', () => {
  for (const extra of [[],[['b','Trip','USD',40]]]) {
    const app = harness();
    const person = personWith('user:a','Asha','a',[['a','Rent','INR',120],['b','Trip','INR',-120],...extra]);
    const {props} = viewProps(app,person,{primaryCurrency:'INR'});
    const tree = app.render('screens/PersonScreen.tsx','PersonView',props);
    assert.match(text(byTestId(tree,'person-hero')),extra.length ? /even in INR/ : /even overall/);
  }
});

test('a stale picker row cannot proceed to a settlement or reminder', async () => {
  for (const action of ['record','remind']) {
    const app = harness();
    const {props,calls} = viewProps(app,ASHA,{refreshChoice:async () => false});
    const draw = () => app.render('screens/PersonScreen.tsx','PersonView',props);
    byTestId(draw(),'person-'+action).props.onPress();
    const dialog = byType(draw(),'Dialog')[0];
    await byTestId(dialog,'person-balance-goa:INR').props.onPress();
    assert.equal(!!settleForm(draw()),false);
    assert.deepEqual(calls,[]);
    assert.equal(byType(draw(),'Dialog').length,1);
    assert.match(text(byType(draw(),'Dialog')[0]), /try again/i);
  }
});

test('offline history with saved balances never claims there are no bills', () => {
  const app = harness();
  const {props,calls} = viewProps(app,ASHA);
  for (const lines of [[],history(app)]) {
    const tree = app.render('screens/PersonScreen.tsx','PersonView',{
      ...props,offline:true,failed:true,history:{...props.history,lines},
    });
    assert.equal(byTestId(tree,'person-history-empty'),undefined);
    if (lines.length) assert.ok(byTestId(tree,'person-history-bill:1'));
    byTestId(tree,'person-history-retry').props.onPress();
  }
  assert.deepEqual(calls,[['retry'],['retry']]);
});
