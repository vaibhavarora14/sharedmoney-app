const assert = require('node:assert/strict');
const { readFileSync, existsSync, statSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');

// Invite claims a name (redesign slice 9 UI, always on since #759): the
// "Is that you?" join step, the one generic link screen, the "Send <name> a
// link" entry point (Person screen and members list) and its sheet, and the
// claim wiring in App.tsx. Same harness as PersonScreen.test.cjs.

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
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness({ width = 393, fontScale = 1, dark = false, hooks = {} } = {}) {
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
    Avatar: { Text: 'Avatar.Text', Icon: 'Avatar.Icon' },
    Dialog: Object.assign(function Dialog(props) { return React.createElement('Dialog', props); }, {
      Title: 'Dialog.Title', Content: 'Dialog.Content', Actions: 'Dialog.Actions',
    }),
    Menu: Object.assign(function Menu(props) { return React.createElement('Menu', props); }, { Item: 'Menu.Item' }),
  });
  const calls = { rpc: [], share: [], clipboard: [], analytics: [], participants: [], invitations: [] };
  const overrides = {
    '../hooks/useGroups': { useGroups: () => ({ data: [] }) },
    '../hooks/usePeopleSettlements': { usePeopleSettlements: () => ({ people: [], isLoading: false, refetch: async () => {} }) },
    '../hooks/useSettlements': { useSettlements: () => ({}), useCreateSettlement: () => ({}) },
    '../hooks/useTransactions': { useTransactions: () => ({}) },
    '../hooks/useUserProfiles': { useUserProfiles: () => ({}) },
    '../hooks/useRemoteFlag': { useRemoteFlag: () => false },
    // The invite_claim server switch; tests that need it off override this.
    '../hooks/useServerSwitch': { useServerSwitch: () => true },
    '../hooks/useParticipants': {
      useParticipants: (groupId, options) => {
        calls.participants.push([groupId, options?.enabled]);
        return { data: options?.enabled ? [{ id: DEV_PID, type: 'member' }] : [] };
      },
    },
    '../hooks/useGroupInvitations': {
      createParticipantInviteLinkRPC: async id => { calls.rpc.push(id); return 'a'.repeat(64); },
      useGroupInvitations: (groupId, options) => {
        calls.invitations.push([groupId, options?.enabled]);
        return { data: [] };
      },
    },
    '../contexts/AuthContext': { useAuth: () => ({}) },
    '../components/DenseListCard': { DenseListCard: 'DenseListCard' },
    '../components/PersonAvatar': { PersonAvatar: 'PersonAvatar' },
    '../components/SendClaimLinkSheet': { SendClaimLinkSheet: 'SendClaimLinkSheet' },
    './PersonAvatar': { PersonAvatar: 'PersonAvatar' },
    './CreateGroupScreen': { CreateGroupScreen: 'CreateGroupScreen' },
    './SettlementFormScreen': { SettlementFormScreen: 'SettlementFormScreen' },
    '../utils/errorHandling': { showErrorAlert: () => {} },
    '../utils/inviteLinks': {
      getGroupLinkUrl: id => `https://example.test/g/${id}`,
      getInviteLinkUrl: token => `https://example.test/join/${token}`,
    },
    '../utils/inviteShareAction': {
      shareInviteLink: async (url, groupName) => { calls.share.push([url, groupName]); return 'shared'; },
    },
    '../utils/posthogAnalytics': {
      captureIdentifiedAnalyticsEvent: (userId, event, props) => calls.analytics.push([event, props]),
    },
    '../utils/openSettleRemind': {
      openSettleRemind: async () => {},
      settleRemindLabel: (_channel, first) => (first ? `Remind ${first}` : 'Remind'),
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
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
      if (id === 'react') return { ...React, useEffect: () => {}, useMemo: fn => fn(), useRef: initial => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = { current: initial };
        return state[index];
      }, useState: initial => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      }};
      if (id === 'react-native') return {
        View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable', Modal: 'Modal',
        KeyboardAvoidingView: 'KeyboardAvoidingView',
        Clipboard: { setString: value => calls.clipboard.push(value) },
        BackHandler: { addEventListener: () => ({ remove: () => {} }) },
        Platform: { OS: 'android', select: o => o.default },
        useWindowDimensions: () => ({ width, height: 800, fontScale }),
        StyleSheet: { create: x => x, flatten, hairlineWidth: 1, absoluteFill: {} },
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
    calls,
    load: file => load(path.join(__dirname, '..', file)),
    render(file, name, props = {}) {
      stateIndex = 0;
      return expand(React.createElement(load(path.join(__dirname, '..', file))[name], props));
    },
  };
}

const PREVIEW = {
  group_name: 'Goa trip',
  inviter_first_name: 'Mira',
  person_name: 'Dev',
  member_count: 3,
  claimable: true,
  // Extra fields a response must never surface.
  amount: 4321,
  email: 'dev@example.test',
  phone: '+919876543210',
};

function claimModel(app, preview = PREVIEW) {
  return app.load('utils/inviteClaim.ts').inviteClaimViewModel(preview);
}

// --- Join step ------------------------------------------------------------

test('join step shows only group, inviter first name, the placeholder name and member count', () => {
  const app = harness();
  const pressed = [];
  const tree = app.render('components/InviteClaimScreen.tsx', 'InviteClaimView', {
    model: claimModel(app),
    onYes: () => pressed.push('yes'),
    onNotMe: () => pressed.push('not_me'),
    onLater: () => pressed.push('later'),
  });
  assert.equal(text(byTestId(tree, 'invite-claim-title')), 'Mira invited you to Goa trip');
  assert.equal(text(byTestId(tree, 'invite-claim-subtitle')), '3 people so far.');
  assert.equal(text(byTestId(tree, 'invite-claim-question')), 'Mira added someone called Dev. Is that you?');
  assert.equal(text(byTestId(tree, 'invite-claim-placeholder')), 'D?');
  assert.match(text(byTestId(tree, 'invite-claim-footnote')), /only first names/);
  const all = text(tree);
  for (const extra of ['4321', '4,321', 'example.test', '+91', '₹', '$']) {
    assert.ok(!all.includes(extra), `join step must not show ${extra}`);
  }
  const buttons = ['invite-claim-yes', 'invite-claim-not-me', 'invite-claim-later'].map(id => byTestId(tree, id));
  assert.deepEqual(buttons.map(b => text(b)), ["Yes, that's me", "I'm not Dev", 'Later']);
  assert.equal(text(byTestId(tree, 'invite-claim-not-me-note')), "Not Dev? You'll join as yourself, with no bills.");
  for (const button of buttons) {
    assert.equal(button.props.accessibilityRole, 'button');
    assert.ok(button.props.accessibilityLabel, `${button.props.testID} needs a label`);
    button.props.onPress();
  }
  assert.deepEqual(pressed, ['yes', 'not_me', 'later']);
});

test('join step while claiming: buttons are disabled and Yes shows progress', () => {
  const app = harness();
  const tree = app.render('components/InviteClaimScreen.tsx', 'InviteClaimView', {
    model: claimModel(app), busy: true, onYes() {}, onNotMe() {}, onLater() {},
  });
  for (const id of ['invite-claim-yes', 'invite-claim-not-me', 'invite-claim-later']) {
    assert.equal(byTestId(tree, id).props.disabled, true, id);
  }
  assert.equal(byType(byTestId(tree, 'invite-claim-yes'), 'ActivityIndicator').length, 1);
  assert.equal(byTestId(tree, 'invite-claim-yes').props.accessibilityState.busy, true);
});

test('expired, used, cancelled and unknown links render the same generic screen', () => {
  const app = harness();
  const { inviteClaimRefusal } = app.load('utils/inviteClaim.ts');
  const renders = ['expired', 'used', 'cancelled', 'invalid'].map(code => {
    let done = 0;
    const tree = app.render('components/InviteClaimScreen.tsx', 'InviteLinkNoticeView', {
      notice: inviteClaimRefusal(code),
      onDone: () => { done += 1; },
    });
    byTestId(tree, 'invite-link-notice-done').props.onPress();
    assert.equal(done, 1);
    return JSON.stringify(tree);
  });
  assert.equal(new Set(renders).size, 1, 'one identical screen for every unusable link');
  const tree = app.render('components/InviteClaimScreen.tsx', 'InviteLinkNoticeView', {
    notice: inviteClaimRefusal('expired'), onDone() {},
  });
  assert.equal(text(byTestId(tree, 'invite-link-notice-title')), "This link can't be used anymore");
  assert.equal(text(byTestId(tree, 'invite-link-notice-message')), 'Ask for a new one.');
  assert.equal(byTestId(tree, 'invite-link-notice-done').props.accessibilityLabel, 'Go to your groups');
});

test('the host shows the step from the prompt bridge and answers through it', async () => {
  // Each harness has its own module cache, so the host and bridge pair up per harness.
  const idle = harness();
  assert.equal(idle.render('components/InviteClaimScreen.tsx', 'InviteClaimHost'), null, 'nothing until asked');

  const asked = harness();
  const { inviteClaimPrompt } = asked.load('utils/inviteClaimPrompt.ts');
  const answer = inviteClaimPrompt.ask(claimModel(asked));
  const tree = asked.render('components/InviteClaimScreen.tsx', 'InviteClaimHost');
  assert.equal(tree.type, 'Modal');
  assert.ok(byTestId(tree, 'invite-claim-screen'));
  byTestId(tree, 'invite-claim-not-me').props.onPress();
  assert.equal(await answer, 'not_me');
  assert.equal(inviteClaimPrompt.get(), null);

  const later = harness();
  const laterPrompt = later.load('utils/inviteClaimPrompt.ts').inviteClaimPrompt;
  const laterAnswer = laterPrompt.ask(claimModel(later));
  later.render('components/InviteClaimScreen.tsx', 'InviteClaimHost').props.onRequestClose();
  assert.equal(await laterAnswer, 'later', 'back button keeps the token');

  const notice = harness();
  const noticePrompt = notice.load('utils/inviteClaimPrompt.ts').inviteClaimPrompt;
  noticePrompt.notice(notice.load('utils/inviteClaim.ts').INVITE_LINK_UNUSABLE);
  const noticeTree = notice.render('components/InviteClaimScreen.tsx', 'InviteClaimHost');
  assert.ok(byTestId(noticeTree, 'invite-link-notice'));
  byTestId(noticeTree, 'invite-link-notice-done').props.onPress();
  assert.equal(noticePrompt.get(), null);
});

test('320 px, 200% text and dark mode: the join step wraps, stacks and uses theme tokens', () => {
  const { contrastRatio } = harness().load('utils/colorContrast.ts');
  for (const options of [{ width: 320 }, { fontScale: 2 }, { width: 320, fontScale: 2, dark: true }, { dark: true }]) {
    const app = harness(options);
    const colors = app.theme.colors;
    for (const [name, props] of [
      ['InviteClaimView', { model: claimModel(app), onYes() {}, onNotMe() {}, onLater() {} }],
      ['InviteLinkNoticeView', { notice: app.load('utils/inviteClaim.ts').INVITE_LINK_UNUSABLE, onDone() {} }],
    ]) {
      const tree = app.render('components/InviteClaimScreen.tsx', name, props);
      const root = nodes(tree).find(n => n.type === 'View' && flatten(n.props.style).backgroundColor);
      assert.equal(flatten(root.props.style).backgroundColor, colors.background, `${name} background`);
      for (const label of byType(tree, 'Text')) {
        assert.equal(label.props.numberOfLines, undefined, `${text(label)} must wrap`);
        assert.notEqual(label.props.allowFontScaling, false);
      }
      for (const button of nodes(tree).filter(n => n.props?.accessibilityRole === 'button')) {
        const style = flatten(button.props.style);
        assert.ok(style.minHeight >= 48, `${button.props.testID} is a 48dp target`);
        assert.equal(style.alignSelf, 'stretch', `${button.props.testID} is full width`);
        assert.ok(button.props.accessibilityLabel);
      }
      const scroll = byType(tree, 'ScrollView')[0];
      const gutter = flatten(scroll.props.contentContainerStyle).paddingHorizontal;
      assert.equal(gutter, (options.width ?? 393) < 360 ? 16 : 24);
    }
    assert.ok(contrastRatio(colors.onPrimary, colors.primary) >= 4.5, 'Yes label is readable');
    assert.ok(contrastRatio(colors.onSurfaceVariant, colors.background) >= 4.5, 'body text is readable');
  }
});

// --- Send-a-link sheet ----------------------------------------------------

const TARGET = { participantId: 'p-dev', personName: 'Dev Mehta', groupId: 'goa', groupName: 'Goa trip' };

test('send-link sheet: copy, labels, and one link reused for Share and Copy', async () => {
  const app = harness();
  const props = { target: TARGET, userId: 'u-mira', source: 'person_screen', onDismiss() {} };
  let tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  assert.equal(tree.props.visible, true);
  assert.equal(text(byTestId(tree, 'send-claim-link-title')), 'Send Dev a link');
  assert.match(text(byTestId(tree, 'send-claim-link-body')), /Dev isn't on SharedMoney yet/);
  assert.match(text(byTestId(tree, 'send-claim-link-privacy')), /works once and lasts 7 days/);
  assert.equal(app.calls.rpc.length, 0, 'opening the sheet never replaces an older link');
  for (const id of ['send-claim-link-share', 'send-claim-link-copy', 'send-claim-link-close', 'send-claim-link-scrim']) {
    assert.ok(byTestId(tree, id).props.accessibilityLabel, `${id} needs a label`);
  }
  byTestId(tree, 'send-claim-link-share').props.onPress();
  await tick();
  assert.deepEqual(app.calls.rpc, ['p-dev']);
  const url = `https://example.test/join/${'a'.repeat(64)}`;
  assert.deepEqual(app.calls.share, [[url, 'Goa trip']]);
  tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  byTestId(tree, 'send-claim-link-copy').props.onPress();
  await tick();
  assert.deepEqual(app.calls.rpc, ['p-dev'], 'Share and Copy reuse one link');
  assert.deepEqual(app.calls.clipboard, [url]);
  tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  assert.equal(text(byTestId(tree, 'send-claim-link-copied')), 'Link copied');
  // Analytics: enums and the group id only, never names, tokens or links.
  const events = app.calls.analytics.map(([event]) => event);
  assert.deepEqual(events, ['invite_link_created', 'invite_link_shared', 'invite_link_shared']);
  for (const [, properties] of app.calls.analytics) {
    assert.equal(properties.invite_type, 'named_link');
    assert.ok(!JSON.stringify(properties).match(/Dev|aaaa|example\.test/));
  }
});

test('send-link sheet: a refusal shows fixed copy and no link is shared', async () => {
  const app = harness({ hooks: {
    '../hooks/useGroupInvitations': { createParticipantInviteLinkRPC: async () => { throw Object.assign(new Error('not_claimable'), { code: 'P0001' }); } },
  } });
  const props = { target: TARGET, userId: 'u-mira', source: 'members_list', onDismiss() {} };
  let tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  assert.equal(byTestId(tree, 'send-claim-link-new'), undefined, 'no "new link" before any link exists');
  byTestId(tree, 'send-claim-link-share').props.onPress();
  await tick();
  tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  assert.equal(text(byTestId(tree, 'send-claim-link-error')), "This person can't get a link anymore. They may have joined already.");
  assert.deepEqual(app.calls.share, []);
  assert.deepEqual(app.calls.analytics, []);
  const closed = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', { ...props, target: null });
  assert.equal(closed.props.visible, false);
});

test('send-link sheet at 320 px, 200% text and dark mode: stacked full-width buttons, theme surface', () => {
  for (const options of [{ width: 320 }, { fontScale: 2 }, { width: 320, dark: true }]) {
    const app = harness(options);
    const tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', {
      target: TARGET, userId: 'u', source: 'person_screen', onDismiss() {},
    });
    const sheet = byTestId(tree, 'send-claim-link-sheet');
    const style = flatten(sheet.props.style);
    assert.equal(style.backgroundColor, app.theme.dark ? app.theme.colors.elevation.level2 : app.theme.colors.surface);
    if (options.width === 320) assert.equal(style.paddingHorizontal, 16);
    for (const label of byType(tree, 'Text')) assert.equal(label.props.numberOfLines, undefined);
    for (const id of ['send-claim-link-share', 'send-claim-link-copy', 'send-claim-link-close']) {
      const button = flatten(byTestId(tree, id).props.style);
      assert.ok(button.minHeight >= 48);
      assert.equal(button.alignSelf, 'stretch');
    }
  }
});

// --- Entry point: Person screen -------------------------------------------

const YOU = 'u-you';
const DEV_PID = 'e3333333-3333-3333-3333-333333333333';

function devPeople(app, extras = {}) {
  const { clubPersonSettlements } = app.load('utils/peopleSettlements.ts');
  const { createPreviewRateBook } = app.load('utils/previewRates.ts');
  return clubPersonSettlements([{
    groupId: 'goa',
    groupName: 'Goa trip',
    balances: [
      { user_id: YOU, participant_id: 'p-you-goa', full_name: 'You', amount: -500, currency: 'INR' },
      { user_id: DEV_PID, participant_id: DEV_PID, full_name: 'Dev', avatar_url: null, amount: 500, currency: 'INR', ...extras },
    ],
    unifyEnabled: false,
    settlementCurrency: 'INR',
    rateBook: createPreviewRateBook(),
    defaultCurrency: 'INR',
  }], YOU);
}

function personScreen({ user = { id: YOU }, extras = {}, groupStatus = 'active', participants = null, inviteClaimOn = true } = {}) {
  let people = [];
  const app = harness({
    hooks: {
      '../hooks/useServerSwitch': { useServerSwitch: key => (key === 'invite_claim' ? inviteClaimOn : false) },
      ...(participants ? { '../hooks/useParticipants': { useParticipants: (_groupId, options) => ({ data: options?.enabled ? participants : [] }) } } : {}),
      '../hooks/useGroups': { useGroups: () => ({ data: [{ id: 'goa', user_status: groupStatus }] }) },
      '../hooks/useUserProfiles': { useUserProfiles: () => ({ data: new Map(), isLoading: false }) },
      '../hooks/useTransactions': { useTransactions: () => ({ data: [] }) },
      '../hooks/useSettlements': { useSettlements: () => ({ data: { settlements: [] } }), useCreateSettlement: () => ({}) },
      '../contexts/AuthContext': { useAuth: () => ({ user }) },
      '../hooks/usePeopleSettlements': { usePeopleSettlements: () => ({ people, isLoading: false, refetch: async () => {} }) },
    },
  });
  people = devPeople(app, extras);
  const props = { personKey: people[0].key, fallbackName: 'Dev', onBack() {}, onOpenGroup() {} };
  return { app, props, tree: app.render('screens/PersonScreen.tsx', 'PersonScreen', props) };
}

test('Person screen: "Send Dev a link" for Name only and Invited people, with no flag set', () => {
  for (const extras of [{}, { email: 'dev@example.test' }]) {
    const { app, props, tree } = personScreen({ extras });
    const entry = byTestId(tree, 'person-send-link');
    assert.ok(entry, `visible for ${JSON.stringify(extras)}`);
    assert.equal(text(entry), 'Send Dev a link');
    assert.equal(entry.props.accessibilityLabel, 'Send Dev a link to join Goa trip');
    assert.ok(entry.props.accessibilityHint);
    assert.ok(flatten(entry.props.style).minHeight >= 48);
    let sheet = byType(tree, 'SendClaimLinkSheet')[0];
    assert.equal(sheet.props.target, null, 'sheet closed until tapped');
    entry.props.onPress();
    sheet = byType(app.render('screens/PersonScreen.tsx', 'PersonScreen', props), 'SendClaimLinkSheet')[0];
    assert.deepEqual(sheet.props.target, { participantId: DEV_PID, personName: 'Dev', groupId: 'goa', groupName: 'Goa trip' });
    assert.equal(sheet.props.source, 'person_screen');
  }
});

test('Person screen: no "Send Dev a link" while the invite_claim server switch is off (or loading/failed)', () => {
  const { app, tree } = personScreen({ inviteClaimOn: false });
  assert.equal(byTestId(tree, 'person-send-link'), undefined);
  // The group's people are not even fetched for the entry point.
  assert.ok(app.calls.participants.every(([, enabled]) => enabled === false));
});

test('Person screen: no entry point for guests, joined people or a left group', () => {
  assert.equal(byTestId(personScreen({ user: { id: YOU, is_anonymous: true } }).tree, 'person-send-link'), undefined);
  assert.equal(byTestId(personScreen({ extras: { user_id: 'u-dev' } }).tree, 'person-send-link'), undefined, 'joined');
  assert.equal(byTestId(personScreen({ groupStatus: 'left' }).tree, 'person-send-link'), undefined);
});

test('Person screen: never "Send <name> a link" for a former member', () => {
  const former = personScreen({ participants: [{ id: DEV_PID, type: 'former' }] });
  assert.equal(byTestId(former.tree, 'person-send-link'), undefined, 'former member');
  const missing = personScreen({ participants: [{ id: 'someone-else', type: 'member' }] });
  assert.equal(byTestId(missing.tree, 'person-send-link'), undefined, 'not in the group list');
  const current = personScreen({ participants: [{ id: DEV_PID, type: 'member' }] });
  assert.ok(byTestId(current.tree, 'person-send-link'), 'current member still sees it');
});

// --- Entry point: members list --------------------------------------------

const MEMBERS = [
  { id: 'p-you', user_id: YOU, full_name: 'You', type: 'member', email: null },
  { id: 'p-dev', user_id: null, full_name: 'Dev Mehta', type: 'member', email: null },
  { id: 'p-ira', user_id: null, full_name: 'Ira', type: 'member', email: 'ira@example.test' },
  { id: 'p-asha', user_id: 'u-asha', full_name: 'Asha', type: 'member', email: 'asha@example.test' },
  { id: 'p-old', user_id: null, full_name: 'Old', type: 'former', email: null },
];

function membersList({ sendLink, canManageMembers = true } = {}) {
  const app = harness();
  return app.render('components/MembersList.tsx', 'MembersList', {
    people: MEMBERS,
    currentUserId: YOU,
    canManageMembers,
    removingMemberId: null,
    onRemove() {},
    onInvite() {},
    onConnect() {},
    onEditContact() {},
    sendLink,
  });
}

test('members list: "Send <name> a link" only for Name only / Invited people', () => {
  const sent = [];
  const sendLink = {
    viewerIsGuest: false, viewerIsActiveMember: true, groupKind: 'standard', groupName: 'Goa trip',
    onSend: person => sent.push(person.id),
  };
  const tree = membersList({ sendLink });
  const items = byType(tree, 'Menu.Item').filter(n => /a link$/.test(n.props.title));
  assert.deepEqual(items.map(n => n.props.testID), ['member-send-link-p-dev', 'member-send-link-p-ira']);
  assert.deepEqual(items.map(n => n.props.title), ['Send Dev a link', 'Send Ira a link']);
  assert.equal(items[0].props.accessibilityLabel, 'Send Dev a link to join Goa trip');
  items[0].props.onPress();
  assert.deepEqual(sent, ['p-dev']);

  // invite_claim server switch off: GroupDetailsScreen passes no sendLink and the menu is today's.
  const off = membersList();
  assert.equal(byType(off, 'Menu.Item').some(n => /a link$/.test(n.props.title)), false);
  // Guests, non-members and 1:1 ledgers never see it.
  for (const viewer of [{ viewerIsGuest: true }, { viewerIsActiveMember: false }, { groupKind: 'direct' }]) {
    const hidden = membersList({ sendLink: { ...sendLink, ...viewer } });
    assert.equal(byType(hidden, 'Menu.Item').some(n => /a link$/.test(n.props.title)), false, JSON.stringify(viewer));
  }
});

// --- #742: one name for a claimed member ----------------------------------

const CLAIM_MEMBERS = [
  // Claimed "Ravi Kumar" with a link; the account is Ravindra.
  { id: 'p-ravi', user_id: 'u-ravi', full_name: 'Ravi Kumar', type: 'member', email: null, created_at: '2026-12-01T10:00:00Z' },
  // A named person who has not claimed yet.
  { id: 'p-dev', user_id: null, full_name: 'Dev Mehta', type: 'member', email: null, created_at: '2026-12-01T10:00:00Z' },
  // Joined with an account, never a named person.
  { id: 'p-asha', user_id: 'u-asha', full_name: 'Asha', type: 'member', email: null, created_at: '2026-12-01T10:00:00Z' },
];
const CLAIM_INVITES = [
  { id: 'i1', status: 'accepted', target_participant_id: 'p-ravi', claimed_person_name: 'Ravi Kumar', accepted_at: '2026-12-18T09:00:00Z' },
  { id: 'i2', status: 'pending', target_participant_id: 'p-dev', claimed_person_name: 'Dev Mehta', accepted_at: null },
];
const ACCOUNT_NAMES = { 'u-ravi': 'Ravindra Kumar', 'u-asha': 'Asha' };

function claimMembers({ width = 393, people = CLAIM_MEMBERS, accountNames = ACCOUNT_NAMES, claimInvitations = CLAIM_INVITES, currentUserId = YOU } = {}) {
  return harness({ width }).render('components/MembersList.tsx', 'MembersList', {
    people, currentUserId, canManageMembers: false, removingMemberId: null,
    onRemove() {}, onInvite() {}, onConnect() {}, onEditContact() {},
    // null = the prop is not passed (guests, hidden ledgers).
    claimInvitations: claimInvitations ?? undefined, accountNames: accountNames ?? undefined,
  });
}

test('#742: a claimed member is titled with the account name and one "Joined as" line', () => {
  const tree = claimMembers();
  assert.equal(text(byTestId(tree, 'member-name-p-ravi')), 'Ravindra Kumar');
  assert.equal(text(byTestId(tree, 'member-detail-p-ravi')), 'Joined as Ravi Kumar');
  const left = byTestId(tree, 'member-left-p-ravi');
  assert.equal(left.props.accessible, true, 'one stop for the row');
  assert.equal(left.props.accessibilityLabel, 'Ravindra Kumar, joined as Ravi Kumar', 'both full names');
  assert.doesNotMatch(text(tree), /Activity/, 'no Activity line');
});

test('#742: Remove and Block prompts show the account name and target the original participant and user ids', async () => {
  const screen = readFileSync(path.join(__dirname, '../screens/GroupDetailsScreen.tsx'), 'utf8');
  // Run the same two handlers the screen passes to MembersList with both dialog implementations.
  const handlers = [
    screen.slice(screen.indexOf('const openParticipantBlock ='), screen.indexOf('const dismissSafetyAction =')),
    screen.slice(screen.indexOf('const handleRemoveMember ='), screen.indexOf('const handleSettleUp =')),
  ].join('\n');
  const code = ts.transpileModule(handlers, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const OS of ['web', 'android']) {
    const app = harness({ width: 320 });
    let dialog, target, action, removed;
    const context = {
      group: { id: 'group' }, session: { user: { id: YOU } }, Platform: { OS },
      personDisplayName: app.load('utils/memberDisplayName.ts').personDisplayName,
      setConfirmDialog: value => { dialog = value; },
      Alert: { alert: (_, message, buttons) => { dialog = { message, onConfirm: buttons[1].onPress }; } },
      removeParticipant: { mutate: async args => { removed = args; } }, setRemovingMemberId() {},
      setSafetyTarget: value => { target = value; }, setSafetyAction: value => { action = value; },
    };
    const callbacks = new Function(...Object.keys(context),
      code + '\nreturn { onRemove: handleRemoveMember, onBlock: openParticipantBlock };')(...Object.values(context));
    const person = CLAIM_MEMBERS[0];
    const tree = app.render('components/MembersList.tsx', 'MembersList', {
      people: [person], currentUserId: YOU, canManageMembers: true, removingMemberId: null,
      claimInvitations: CLAIM_INVITES, accountNames: { [person.user_id]: 'Bob' },
      sendLink: { viewerIsGuest: false, viewerIsActiveMember: true, groupName: 'Trip' },
      ...callbacks,
    });
    const remove = byType(tree, 'IconButton').find(node => node.props.icon === 'delete-outline');
    assert.equal(remove.props.accessibilityLabel, 'Remove Bob from the group');
    await remove.props.onPress();
    assert.equal(dialog.message, 'Are you sure you want to remove "Bob" from this group?');
    assert.equal(removed, undefined);
    await dialog.onConfirm();
    assert.deepEqual(removed, { groupId: 'group', participantId: 'p-ravi' });
    const menu = byType(tree, 'Menu.Item');
    assert.deepEqual(menu.map(item => item.props.title), ['Block Bob everywhere']);
    menu[0].props.onPress();
    assert.equal(action, 'block');
    assert.deepEqual(target, { targetUserId: 'u-ravi', targetName: 'Bob', contentType: 'profile', contentId: 'u-ravi' });
    const modal = app.render('components/SafetyActionModal.tsx', 'SafetyActionModal', { target, action });
    assert.equal(text(byType(modal, 'Text')[0]), 'Block Bob everywhere?');
    assert.equal(person.full_name, 'Ravi Kumar', 'participant data is unchanged');
  }
});

test('#742: unclaimed named people and never-named members stay exactly as before', () => {
  const withClaims = claimMembers();
  const without = claimMembers({ claimInvitations: null, accountNames: null });
  for (const id of ['p-dev', 'p-asha']) {
    assert.equal(text(byTestId(withClaims, `member-name-${id}`)), text(byTestId(without, `member-name-${id}`)), id);
    assert.equal(text(byTestId(withClaims, `member-detail-${id}`)), text(byTestId(without, `member-detail-${id}`)), id);
    const left = byTestId(withClaims, `member-left-${id}`);
    assert.equal(left.props.accessible, undefined, id);
    assert.equal(left.props.accessibilityLabel, undefined, id);
  }
  assert.equal(text(byTestId(withClaims, 'member-name-p-dev')), 'Dev Mehta');
  assert.equal(text(byTestId(withClaims, 'member-name-p-asha')), 'Asha');
  // Without the invitations (guests, hidden ledgers) the claimed row is today's row too.
  assert.equal(text(byTestId(without, 'member-name-p-ravi')), 'Ravi Kumar');
  // No account name to show: keep today's row rather than an empty title.
  const noName = claimMembers({ accountNames: { 'u-asha': 'Asha' } });
  assert.equal(text(byTestId(noName, 'member-name-p-ravi')), 'Ravi Kumar');
  assert.equal(byTestId(noName, 'member-left-p-ravi').props.accessibilityLabel, undefined);
});

test('#742: avatar initials follow the claimed account even for You, and preserve other names', () => {
  for (const currentUserId of [YOU, 'u-ravi']) {
    const tree = claimMembers({ currentUserId, accountNames: { ...ACCOUNT_NAMES, 'u-ravi': 'Sam Lee' } });
    const avatars = byType(tree, 'PersonAvatar');
    const name = id => avatars.find(node => node.props.personKey === id).props.name;
    assert.equal(name('p-ravi'), 'Sam Lee');
    assert.equal(name('p-dev'), 'Dev Mehta');
    assert.equal(name('p-asha'), 'Asha');
  }
});

test('#742: the viewer who claimed sees "You"; screen readers still hear the claimed name', () => {
  const tree = claimMembers({ currentUserId: 'u-ravi' });
  assert.equal(text(byTestId(tree, 'member-name-p-ravi')), 'You');
  assert.equal(byTestId(tree, 'member-left-p-ravi').props.accessibilityLabel, 'You, Ravindra Kumar, joined as Ravi Kumar');
});

test('#742: long names at 320 px wrap both names without a competing date', () => {
  const long = 'Ravindranath Venkataraman Subramaniam Iyer';
  const tree = claimMembers({
    width: 320,
    accountNames: { ...ACCOUNT_NAMES, 'u-ravi': long },
    claimInvitations: [{ ...CLAIM_INVITES[0], claimed_person_name: 'Ravichandran Balasubramanian' }],
  });
  const title = byTestId(tree, 'member-name-p-ravi');
  assert.equal(text(title), long);
  assert.equal(title.props.numberOfLines, undefined, 'the account name wraps, never clips');
  const detail = byTestId(tree, 'member-detail-p-ravi');
  assert.equal(text(detail), 'Joined as Ravichandran Balasubramanian');
  assert.equal(detail.props.numberOfLines, undefined);
  assert.equal(detail.props.ellipsizeMode, undefined);
  const left = byTestId(tree, 'member-left-p-ravi');
  assert.equal(flatten(left.props.style).minWidth, 0, 'the text column can shrink at 320 px');
  assert.equal(flatten(left.props.style).flex, 1);
  assert.equal(left.props.accessibilityLabel, `${long}, joined as Ravichandran Balasubramanian`);
});

test('#742: GroupDetailsScreen passes the People page invitations and account names, not for guests', () => {
  const source = readFileSync(path.join(__dirname, '../screens/GroupDetailsScreen.tsx'), 'utf8');
  const lists = source.split('<MembersList').slice(1).map(chunk => chunk.slice(0, chunk.indexOf('/>')));
  assert.ok(lists.length > 0);
  for (const list of lists) {
    assert.match(list, /claimInvitations=\{!guest && isActiveMember && !isHiddenLedger\(group\.kind\) \? invitations : undefined\}/);
    assert.match(list, /accountNames=\{!guest \? memberAccountNames : undefined\}/);
  }
});

// --- App.tsx: the claim step is part of every invite handoff --------------

function appSource() {
  const file = path.join(__dirname, '../App.tsx');
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

test('App.tsx: the claim step and its screens are always wired; no flag decides them', () => {
  const source = appSource();
  const full = source.getFullText();
  assert.doesNotMatch(full, /useRemoteFlag(State)?\("invite_claim"\)|(?<!utils\/)\binviteClaim\b|claimEnabled|claimSettingPending/);
  const names = [];
  (function visit(node) {
    if (ts.isPropertyAssignment(node) && ['claimEnabled', 'getClaimPreview', 'askClaim', 'claim', 'onClaimed'].includes(node.name.getText(source))) names.push(node.name.getText(source));
    ts.forEachChild(node, visit);
  })(source);
  assert.deepEqual(names.sort(), ['askClaim', 'claim', 'getClaimPreview', 'onClaimed']);
  assert.match(full, /const claimStep = \{\s*getClaimPreview: getInviteClaimPreviewRPC,/);
  assert.match(full, /void inviteHandoff\.consume\(\{\s*\.\.\.claimStep,/);
  assert.match(full, /<InviteClaimHost \/>/);
  // Expired, used and refused links get the claim screens; other failures keep the banner.
  assert.match(full, /if \(failure\.reason === "expired" \|\| failure\.reason === "invalid"\) \{\s*\/\/[^\n]*\n\s*inviteClaimPrompt\.notice\(INVITE_LINK_UNUSABLE\);/);
  assert.match(full, /\} else \{\s*setBanner\(\{ type: "error", message: failure\.message \}\);/);
});

// --- Review follow-ups -----------------------------------------------------

test('send-link sheet: reopening for the same person reuses the link; only "Make a new link" makes another', async () => {
  const app = harness();
  const props = { target: TARGET, userId: 'u-mira', source: 'person_screen', onDismiss() {} };
  let tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  byTestId(tree, 'send-claim-link-share').props.onPress();
  await tick();
  assert.deepEqual(app.calls.rpc, ['p-dev']);
  tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  const newLink = byTestId(tree, 'send-claim-link-new');
  assert.ok(newLink, '"Make a new link" shows once a link exists');
  assert.equal(text(newLink), 'Make a new link (the old one stops working)');
  assert.ok(flatten(newLink.props.style).minHeight >= 48);
  assert.match(newLink.props.accessibilityLabel, /old link stops working/);
  // Close, then open again for the same person: same link, no new one.
  byTestId(tree, 'send-claim-link-close').props.onPress();
  app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', { ...props, target: null });
  tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  byTestId(tree, 'send-claim-link-share').props.onPress();
  await tick();
  assert.deepEqual(app.calls.rpc, ['p-dev'], 'reopening never replaces the link already sent');
  assert.equal(app.calls.share.length, 2);
  assert.equal(app.calls.share[0][0], app.calls.share[1][0]);
  // Asked for explicitly: a new link.
  tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', props);
  byTestId(tree, 'send-claim-link-new').props.onPress();
  await tick();
  assert.deepEqual(app.calls.rpc, ['p-dev', 'p-dev']);
  // Another person: never reuses Dev's link.
  const ira = { ...TARGET, participantId: 'p-ira', personName: 'Ira' };
  tree = app.render('components/SendClaimLinkSheet.tsx', 'SendClaimLinkSheet', { ...props, target: ira });
  assert.equal(byTestId(tree, 'send-claim-link-new'), undefined);
  byTestId(tree, 'send-claim-link-copy').props.onPress();
  await tick();
  assert.deepEqual(app.calls.rpc, ['p-dev', 'p-dev', 'p-ira']);
});

function flagHook({ env = {}, evaluate }) {
  // Minimal React stand-in: effects run once on the first render; state is kept.
  const state = [];
  let index = 0;
  let effectsRan = false;
  const pendingEffects = [];
  const react = {
    useState: initial => {
      const i = index++;
      if (!(i in state)) state[i] = initial;
      return [state[i], value => { state[i] = typeof value === 'function' ? value(state[i]) : value; }];
    },
    useEffect: fn => { if (!effectsRan) pendingEffects.push(fn); },
  };
  const saved = {};
  for (const key of ['EXPO_PUBLIC_GUEST_MODE', 'EXPO_PUBLIC_POSTHOG_KEY']) {
    saved[key] = process.env[key];
    if (key in env) process.env[key] = env[key]; else delete process.env[key];
  }
  const cache = new Map();
  let store = null;
  // The app's flag store over a PostHog stand-in that answers guest_mode only.
  function flagStore() {
    if (store) return store;
    const { createRemoteFlagStore } = load(path.join(__dirname, '../utils/remoteFlagStore.ts'));
    const { REMOTE_FLAG_WAIT_MS: waitMs } = load(path.join(__dirname, '../utils/remoteFlags.ts'));
    store = createRemoteFlagStore({
      storage: { getItem: async () => null, setItem: async () => {} },
      fetchFlags: () => Promise.resolve(evaluate('guest_mode')).then(enabled => ({ guest_mode: enabled === true }), () => null),
      waitMs,
    });
    return store;
  }
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename);
    const module = { exports: {} };
    cache.set(filename, module.exports);
    const code = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
    }}).outputText;
    new Function('require', 'module', 'exports', 'process', code)(id => {
      if (id === 'react') return react;
      if (id === '../utils/remoteFlagClient') return { remoteFlagStore: flagStore() };
      if (id.startsWith('.')) {
        const resolved = path.resolve(path.dirname(filename), id);
        return load(`${resolved}.ts`);
      }
      return require(id);
    }, module, module.exports, process);
    cache.set(filename, module.exports);
    return module.exports;
  }
  const { useRemoteFlagState } = load(path.join(__dirname, '../hooks/useRemoteFlag.ts'));
  const { REMOTE_FLAG_WAIT_MS } = load(path.join(__dirname, '../utils/remoteFlags.ts'));
  const restore = () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  };
  return {
    render() {
      index = 0;
      const value = useRemoteFlagState('guest_mode');
      if (!effectsRan) { effectsRan = true; for (const fn of pendingEffects.splice(0)) fn(); }
      return value;
    },
    restore,
    waitMs: REMOTE_FLAG_WAIT_MS,
  };
}

test('remote flag setting (guest_mode): an env override is known at once and beats any PostHog answer', async () => {
  // One /flags request serves every flag, so it still goes out for the others;
  // the overridden flag never waits for it and ignores its answer.
  const on = flagHook({ env: { EXPO_PUBLIC_GUEST_MODE: 'true' }, evaluate: async () => false });
  try {
    assert.deepEqual(on.render(), { enabled: true, resolved: true });
    await tick();
    assert.deepEqual(on.render(), { enabled: true, resolved: true });
  } finally { on.restore(); }
  const off = flagHook({ env: { EXPO_PUBLIC_GUEST_MODE: 'false' }, evaluate: async () => true });
  try {
    assert.deepEqual(off.render(), { enabled: false, resolved: true });
    await tick();
    assert.deepEqual(off.render(), { enabled: false, resolved: true });
  } finally { off.restore(); }
});

test('remote flag setting (guest_mode): unknown until PostHog answers, then known (on or off, or failed)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [answer, expected] of [[true, true], [false, false], ['throw', false]]) {
    let settle;
    const hook = flagHook({ evaluate: () => new Promise((resolve, reject) => {
      settle = () => (answer === 'throw' ? reject(new Error('offline')) : resolve(answer));
    }) });
    try {
      assert.deepEqual(hook.render(), { enabled: false, resolved: false }, 'unknown while loading');
      settle();
      await tick();
      assert.deepEqual(hook.render(), { enabled: expected, resolved: true });
    } finally { hook.restore(); }
  }
});

test('remote flag setting (guest_mode): no answer within the wait counts as off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hook = flagHook({ evaluate: () => new Promise(() => {}) });
  const REMOTE_FLAG_WAIT_MS = hook.waitMs;
  try {
    assert.ok(REMOTE_FLAG_WAIT_MS > 0 && REMOTE_FLAG_WAIT_MS <= 5000, 'a few seconds at most');
    assert.deepEqual(hook.render(), { enabled: false, resolved: false });
    t.mock.timers.tick(REMOTE_FLAG_WAIT_MS - 1);
    assert.deepEqual(hook.render(), { enabled: false, resolved: false });
    t.mock.timers.tick(1);
    assert.deepEqual(hook.render(), { enabled: false, resolved: true });
  } finally { hook.restore(); }
});

test('App.tsx: a saved join link never waits for a flag; a claim refreshes only what changed', () => {
  const full = appSource().getFullText();
  assert.doesNotMatch(full, /SettingPending/);
  // The handoff effect reruns only for identity, terms, the URL and the invite.
  assert.match(full, /\}, \[session\?\.user\?\.id, user\?\.is_anonymous, hasAcceptedCurrentTerms,\s*initialUrlProcessed, inviteRevision, openGroupDeepLink, closeFirstRun\]\);/);
  // No blanket refresh after a claim.
  assert.doesNotMatch(full, /invalidateQueries\(\)/);
  assert.match(full, /for \(const queryKey of inviteClaimedQueryKeys\(groupId\)\) \{\s*void queryClientInstance\.invalidateQueries\(\{ queryKey \}\);/);
});

test('GroupDetailsScreen: one memoized send-a-link object, only while the invite_claim server switch is on', () => {
  const full = readFileSync(path.join(__dirname, '../screens/GroupDetailsScreen.tsx'), 'utf8');
  assert.match(full, /const inviteClaimOn = useServerSwitch\(INVITE_CLAIM_SWITCH\);/);
  assert.match(full, /const memberSendLink = useMemo\(\(\) => \(inviteClaimOn\s*\?\s*\{/);
  assert.match(full, /: undefined\), \[inviteClaimOn, guest, canManageMembers, group\.kind, group\.name, group\.id\]\);/);
  assert.doesNotMatch(full, /useRemoteFlag/);
  assert.match(full, /sendLink=\{memberSendLink\}/);
});

test('useServerSwitch: off while loading or after an error; on only for a successful true', () => {
  const app = harness();
  const rpcCalls = [];
  let result;
  const hooks = {
    '@tanstack/react-query': { useQuery: options => { result.options = options; return result.query; } },
    '../supabase': { supabase: { rpc(fn, args) { rpcCalls.push([fn, args]); return Promise.resolve({ data: true, error: null }); } } },
  };
  const file = path.join(__dirname, '../hooks/useServerSwitch.ts');
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  }}).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(id => hooks[id] ?? app.load(`hooks/${id}.ts`), module, module.exports);
  const { useServerSwitch } = module.exports;
  for (const [query, expected] of [
    [{ status: 'pending', data: undefined }, false],
    [{ status: 'error', data: undefined }, false],
    [{ status: 'success', data: false }, false],
    [{ status: 'success', data: true }, true],
  ]) {
    result = { query };
    assert.equal(useServerSwitch('invite_claim'), expected, JSON.stringify(query));
  }
  assert.deepEqual(result.options.queryKey, ['app-feature-flag', 'invite_claim']);
  assert.equal(result.options.staleTime, Infinity, 'read once per session');
  return result.options.queryFn().then(value => {
    assert.equal(value, true);
    assert.deepEqual(rpcCalls, [['is_app_feature_enabled', { p_key: 'invite_claim' }]]);
  });
});

test('pending invitations: a link for one person reads "Link for <name>" with a neutral cancel; other rows are unchanged', () => {
  const app = harness();
  app.load('components/InvitationsList.tsx');
  const future = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
  const named = { id: 'inv-named', group_id: 'g', token: 't1', expires_at: future, max_uses: 1, uses_count: 0, target_participant_id: 'p-dev' };
  const plain = { id: 'inv-plain', group_id: 'g', token: 't2', expires_at: future, max_uses: 5, uses_count: 2 };
  const tree = app.render('components/InvitationsList.tsx', 'InvitationsList', {
    invitations: [named, plain],
    loading: false,
    canManageInvites: true,
    cancellingInvitationId: null,
    onCancel() {},
    participants: [{ id: 'p-dev', full_name: 'Dev Kapoor' }],
  });
  const all = text(tree);
  assert.match(all, /Link for Dev/);
  assert.match(all, /Single use · expires /);
  assert.match(all, /Invite link \(3 uses left\)/);
  const cancels = byType(tree, 'IconButton');
  assert.equal(cancels.length, 2);
  assert.equal(cancels[0].props.accessibilityLabel, 'Cancel the link for Dev');
  assert.equal(cancels[0].props.iconColor, app.theme.colors.onSurfaceVariant);
  assert.equal(cancels[1].props.accessibilityLabel, 'Cancel invitation');
  assert.equal(cancels[1].props.iconColor, app.theme.colors.error, 'regular invitations keep their red cancel');
});

test('pending invitations: without the person list every row stays as before', () => {
  const app = harness();
  const future = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
  const tree = app.render('components/InvitationsList.tsx', 'InvitationsList', {
    invitations: [{ id: 'inv-named', group_id: 'g', token: 't1', expires_at: future, max_uses: 1, uses_count: 0, target_participant_id: 'p-dev' }],
    loading: false,
    canManageInvites: true,
    cancellingInvitationId: null,
    onCancel() {},
  });
  assert.ok(!text(tree).includes('Link for'));
  const [cancel] = byType(tree, 'IconButton');
  assert.equal(cancel.props.accessibilityLabel, 'Cancel invitation');
  assert.equal(cancel.props.iconColor, app.theme.colors.error);
});

// --- Used links for one person (#737) ---------------------------------------

const DAY = 24 * 60 * 60 * 1000;
const USED_PEOPLE = [
  { id: 'p-you', user_id: YOU, full_name: 'You', type: 'member', email: null },
  // After a claim the account's person row keeps the claimed name.
  { id: 'p-ravi', user_id: 'u-bob', full_name: 'Ravi Kumar', type: 'member', email: null },
  { id: 'p-dev', user_id: null, full_name: 'Dev Mehta', type: 'member', email: null },
  { id: 'p-mira', user_id: null, full_name: 'Mira', type: 'member', email: null },
];
function usedLinks(now = Date.now()) {
  const ago = days => new Date(now - days * DAY).toISOString();
  const ahead = new Date(now + 3 * DAY).toISOString();
  return {
    claimed: { id: 'inv-ravi', group_id: 'g', token: 't1', status: 'accepted', expires_at: ahead, accepted_at: ago(1), max_uses: 1, uses_count: 1, target_participant_id: 'p-ravi', claimed_person_name: 'Ravi Kumar' },
    notMe: { id: 'inv-dev', group_id: 'g', token: 't2', status: 'accepted', expires_at: ahead, accepted_at: ago(2), max_uses: 1, uses_count: 1, target_participant_id: 'p-dev', claimed_person_name: null, accepted_by: 'u-charlie' },
    pending: { id: 'inv-mira', group_id: 'g', token: 't3', status: 'pending', expires_at: ahead, max_uses: 1, uses_count: 0, target_participant_id: 'p-mira' },
  };
}
const SEND_LINK = { viewerIsGuest: false, viewerIsActiveMember: true, groupKind: 'standard', groupName: 'Goa trip' };

function invitationsList({ width, fontScale, dark, history = true, sendLink, all } = {}) {
  const app = harness({ width, fontScale, dark });
  const links = usedLinks();
  const invitations = all ?? [links.claimed, links.notMe, links.pending];
  const sent = [];
  const tree = app.render('components/InvitationsList.tsx', 'InvitationsList', {
    invitations: invitations.filter(i => i.status === 'pending'),
    loading: false,
    canManageInvites: true,
    cancellingInvitationId: null,
    onCancel() {},
    participants: USED_PEOPLE,
    historyInvitations: history ? invitations : undefined,
    accountNames: history ? { 'u-bob': 'Bob Sharma', 'u-charlie': 'Charlie Brown', [YOU]: 'You' } : undefined,
    sendLink: sendLink === null ? undefined : { ...SEND_LINK, onSend: person => sent.push(person.id), ...sendLink },
  });
  return { app, tree, sent };
}

test('used links: claimed and "Not me" rows with labels; the pending row is unchanged', () => {
  const { app, tree, sent } = invitationsList();
  const claimed = byTestId(tree, 'invitation-history-inv-ravi');
  assert.match(text(claimed), /^Bob joined as Ravi\d{1,2} [A-Z][a-z]{2}$/);
  const claimedRow = nodes(claimed).find(n => n.props?.accessible);
  assert.match(claimedRow.props.accessibilityLabel, /^Bob joined as Ravi\. \d{1,2} [A-Z][a-z]{2}$/);
  assert.equal(byType(claimed, 'Avatar.Icon')[0].props.icon, 'check');
  assert.equal(byType(claimed, 'Avatar.Icon')[0].props.color, app.theme.colors.onSurfaceVariant);

  const notMe = byTestId(tree, 'invitation-history-inv-dev');
  assert.match(text(notMe), /Link for Dev was used/);
  assert.match(text(notMe), /Charlie joined as themselves · Dev hasn't joined yet/);
  const notMeRow = nodes(notMe).find(n => n.props?.accessible);
  assert.equal(notMeRow.props.accessibilityLabel, "Link for Dev was used. Charlie joined as themselves. Dev hasn't joined yet");
  const button = byTestId(tree, 'invitation-history-send-inv-dev');
  assert.equal(text(button), 'Send a new link');
  assert.equal(button.props.accessibilityLabel, 'Send Dev a new link');
  button.props.onPress();
  assert.deepEqual(sent, ['p-dev'], 'opens the send-a-link sheet for that person');

  // No cancel on used rows: the only IconButton is the pending Mira link.
  const cancels = byType(tree, 'IconButton');
  assert.equal(cancels.length, 1);
  assert.equal(cancels[0].props.accessibilityLabel, 'Cancel the link for Mira');
  assert.match(text(tree), /Link for MiraSingle use · expires /);
  assert.doesNotMatch(text(tree), /@|\+91|₹/);
});

test('used links: "Someone" joined when accepted_by is absent, unknown or not a safe name', () => {
  const links = usedLinks();
  const { accepted_by: _, ...older } = links.notMe;
  for (const notMe of [older, { ...links.notMe, accepted_by: 'u-unknown' }]) {
    const { tree } = invitationsList({ all: [notMe] });
    assert.match(text(byTestId(tree, 'invitation-history-inv-dev')), /Someone joined as themselves · Dev hasn't joined yet/);
  }
  for (const unsafe of ['charlie@example.test', '+91 98765 43210']) {
    const app = harness({});
    const tree = app.render('components/InvitationsList.tsx', 'InvitationsList', {
      invitations: [], loading: false, canManageInvites: true, cancellingInvitationId: null, onCancel() {},
      participants: USED_PEOPLE,
      historyInvitations: [links.notMe],
      accountNames: { 'u-charlie': unsafe },
      sendLink: { ...SEND_LINK, onSend() {} },
    });
    const row = byTestId(tree, 'invitation-history-inv-dev');
    assert.match(text(row), /Someone joined as themselves · Dev hasn't joined yet/);
    assert.doesNotMatch(text(row), /@|\+91|98765/);
    const label = nodes(row).find(n => n.props?.accessible).props.accessibilityLabel;
    assert.equal(label, "Link for Dev was used. Someone joined as themselves. Dev hasn't joined yet");
  }
});

test('used links: no "Send a new link" when a newer link is pending or the viewer may not send one', () => {
  const links = usedLinks();
  const newer = { ...links.pending, id: 'inv-dev-2', target_participant_id: 'p-dev' };
  const withPending = invitationsList({ all: [links.notMe, newer] });
  assert.ok(byTestId(withPending.tree, 'invitation-history-inv-dev'), 'row still shows');
  assert.equal(byTestId(withPending.tree, 'invitation-history-send-inv-dev'), undefined);
  for (const viewer of [{ viewerIsGuest: true }, { viewerIsActiveMember: false }, { groupKind: 'direct' }]) {
    const hidden = invitationsList({ sendLink: viewer });
    assert.equal(byTestId(hidden.tree, 'invitation-history-send-inv-dev'), undefined, JSON.stringify(viewer));
  }
  assert.equal(byTestId(invitationsList({ sendLink: null }).tree, 'invitation-history-send-inv-dev'), undefined);
});

test('used links: with no history passed, only the pending rows render', () => {
  const on = invitationsList({ history: false });
  assert.equal(byTestId(on.tree, 'invitations-history-heading'), undefined);
  assert.doesNotMatch(text(on.tree), /joined|was used/);
  // Only used links and no history: nothing at all.
  const links = usedLinks();
  const empty = invitationsList({ history: false, all: [links.claimed, links.notMe] });
  assert.equal(empty.tree, null);
  // Flag on with only used links: the area shows them without the pending header.
  const onlyUsed = invitationsList({ all: [links.claimed, links.notMe] });
  assert.doesNotMatch(text(onlyUsed.tree), /Pending Invitations/);
  assert.match(text(onlyUsed.tree), /Recently used links/);
});

test('used links at 320 px, 200% text and dark mode: rows wrap and use theme tokens', () => {
  const longPeople = USED_PEOPLE;
  for (const opts of [{ width: 320 }, { fontScale: 2 }, { dark: true }]) {
    const app = harness(opts);
    const links = usedLinks();
    const tree = app.render('components/InvitationsList.tsx', 'InvitationsList', {
      invitations: [], loading: false, canManageInvites: true, cancellingInvitationId: null, onCancel() {},
      participants: longPeople,
      historyInvitations: [{ ...links.claimed, claimed_person_name: 'Ravindranath Venkataraman Iyer' }, links.notMe],
      accountNames: { 'u-bob': 'Bartholomew-Alexander Fitzgerald' },
      sendLink: { ...SEND_LINK, onSend() {} },
    });
    for (const node of byType(tree, 'Text')) {
      assert.equal(node.props.numberOfLines, undefined, `${JSON.stringify(opts)} text wraps`);
    }
    assert.match(text(tree), /Bartholomew-Alexander joined as Ravindranath/);
    for (const icon of byType(tree, 'Avatar.Icon')) {
      assert.equal(flatten(icon.props.style).backgroundColor, app.theme.colors.surfaceVariant);
      assert.equal(icon.props.color, app.theme.colors.onSurfaceVariant);
    }
    const subtitle = byType(byTestId(tree, 'invitation-history-inv-dev'), 'Text')[1];
    assert.equal(flatten(subtitle.props.style).color, app.theme.colors.onSurfaceVariant);
  }
});

test('used links: "Send a new link" sits under the text in the same card column; the claimed row has no button', () => {
  for (const width of [320, 393]) {
    const app = harness({ width });
    const links = usedLinks();
    const tree = app.render('components/InvitationsList.tsx', 'InvitationsList', {
      invitations: [], loading: false, canManageInvites: true, cancellingInvitationId: null, onCancel() {},
      participants: USED_PEOPLE,
      historyInvitations: [links.claimed, links.notMe],
      accountNames: { 'u-bob': 'Bob Sharma' },
      sendLink: { ...SEND_LINK, onSend() {} },
    });
    // Each used link is one card whose row body holds a single column.
    const cards = byType(tree, 'Surface')
      .filter(n => nodes(n).some(c => /^invitation-history-inv-/.test(c.props?.testID ?? '')));
    assert.equal(cards.length, 2, `${width}: one card per used link`);
    for (const card of cards) {
      const column = nodes(card).find(n => /^invitation-history-inv-[a-z]+$/.test(n.props?.testID ?? ''));
      const kids = n => React.Children.toArray(n?.props?.children);
      const body = nodes(card).find(n => kids(n).some(c => c.props?.testID === column.props.testID));
      assert.equal(React.Children.toArray(body.props.children).length, 1, `${width}: the column is the body's only child`);
      const style = flatten(column.props.style);
      assert.equal(style.flexDirection, 'column');
      assert.equal(style.flex, 1);
      assert.equal(style.minWidth, 0);
      const textColumn = nodes(column).find(n => n.type === 'View' && kids(n)[0]?.type === 'Text');
      assert.equal(flatten(textColumn.props.style).flex, 1, `${width}: text column fills`);
      assert.equal(flatten(textColumn.props.style).minWidth, 0, `${width}: text column may shrink and wrap`);
      for (const node of byType(column, 'Text')) assert.equal(node.props.numberOfLines, undefined);
    }
    const notMe = byTestId(tree, 'invitation-history-inv-dev');
    const button = byTestId(notMe, 'invitation-history-send-inv-dev');
    assert.ok(button, `${width}: the button is inside the row's column`);
    const [row, action] = React.Children.toArray(notMe.props.children);
    assert.ok(row.props.accessible, 'row first');
    assert.ok(byTestId(action, 'invitation-history-send-inv-dev'), 'button under the row');
    assert.equal(flatten(action.props.style).paddingLeft, 48, 'lines up with the text');
    const claimed = byTestId(tree, 'invitation-history-inv-ravi');
    assert.equal(byType(claimed, 'Button').length, 0, `${width}: claimed row has no button`);
    assert.equal(React.Children.toArray(claimed.props.children).length, 1);
  }
});

test('GroupDetailsScreen: used links are passed to members, never to guests', () => {
  const full = readFileSync(path.join(__dirname, '../screens/GroupDetailsScreen.tsx'), 'utf8');
  assert.match(full, /historyInvitations=\{!guest \? invitations : undefined\}/);
  assert.match(full, /accountNames=\{!guest \? memberAccountNames : undefined\}/);
  assert.match(full, /invitations=\{invitations\.filter\(\(i\) => i\.status === "pending"\)\}/);
});

function groupDetailsInvitationsProps() {
  // The props GroupDetailsScreen gives InvitationsList, read from the screen itself.
  const file = path.join(__dirname, '../screens/GroupDetailsScreen.tsx');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const full = source.getFullText();
  // Same guest signal as the Person screen and the send-a-link check.
  assert.match(full, /const guest = isGuestUser\(user\);/);
  assert.match(full, /viewerIsGuest: guest,/);
  const found = {};
  (function visit(node) {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === 'InvitationsList') {
      for (const attr of node.attributes.properties) {
        const name = attr.name?.getText(source);
        if (['historyInvitations', 'accountNames'].includes(name)) found[name] = attr.initializer.expression.getText(source);
      }
    }
    ts.forEachChild(node, visit);
  })(source);
  assert.deepEqual(Object.keys(found).sort(), ['accountNames', 'historyInvitations']);
  const evaluate = expr => new Function('guest', 'invitations', 'memberAccountNames', `return (${expr});`);
  return {
    historyInvitations: evaluate(found.historyInvitations),
    accountNames: evaluate(found.accountNames),
  };
}

test('GroupDetailsScreen: a guest sees no used-link rows; a member with the same data does', () => {
  const screen = groupDetailsInvitationsProps();
  const links = usedLinks();
  const invitations = [links.claimed, links.notMe, links.pending];
  const memberAccountNames = { 'u-bob': 'Bob Sharma', 'u-charlie': 'Charlie Brown', [YOU]: 'You' };
  const viewers = { guest: { id: YOU, is_anonymous: true }, member: { id: YOU, is_anonymous: false } };
  const rendered = {};
  for (const [kind, user] of Object.entries(viewers)) {
    const app = harness({});
    const guest = app.load('utils/guestMode.ts').isGuestUser(user);
    const args = [guest, invitations, memberAccountNames];
    rendered[kind] = app.render('components/InvitationsList.tsx', 'InvitationsList', {
      invitations: invitations.filter(i => i.status === 'pending'),
      loading: false,
      canManageInvites: true,
      cancellingInvitationId: null,
      onCancel() {},
      participants: USED_PEOPLE,
      historyInvitations: screen.historyInvitations(...args),
      accountNames: screen.accountNames(...args),
      sendLink: { ...SEND_LINK, viewerIsGuest: guest, onSend() {} },
    });
  }
  const historyRows = tree => nodes(tree).filter(n => /^invitation-history-/.test(n.props?.testID ?? ''));

  assert.equal(byTestId(rendered.guest, 'invitations-history-heading'), undefined);
  assert.deepEqual(historyRows(rendered.guest), []);
  assert.doesNotMatch(text(rendered.guest), /Recently used links|joined|was used/);
  assert.match(text(rendered.guest), /Link for Mira/, 'the guest still sees pending links as before');

  assert.ok(byTestId(rendered.member, 'invitations-history-heading'));
  assert.ok(byTestId(rendered.member, 'invitation-history-inv-ravi'));
  assert.ok(byTestId(rendered.member, 'invitation-history-inv-dev'));
  assert.match(text(rendered.member), /Recently used links/);
});

function joinedPersonScreen({ user = { id: YOU }, groupStatus = 'active', invitations }) {
  const links = usedLinks();
  const list = invitations ?? [{ ...links.claimed, target_participant_id: DEV_PID, claimed_person_name: 'Ravi Kumar' }];
  let people = [];
  const app = harness({
    hooks: {
      '../hooks/useGroups': { useGroups: () => ({ data: [{ id: 'goa', user_status: groupStatus }] }) },
      '../hooks/useUserProfiles': { useUserProfiles: () => ({ data: new Map(), isLoading: false }) },
      '../hooks/useTransactions': { useTransactions: () => ({ data: [] }) },
      '../hooks/useSettlements': { useSettlements: () => ({ data: { settlements: [] } }), useCreateSettlement: () => ({}) },
      '../contexts/AuthContext': { useAuth: () => ({ user }) },
      '../hooks/usePeopleSettlements': { usePeopleSettlements: () => ({ people, isLoading: false, refetch: async () => {} }) },
      '../hooks/useGroupInvitations': {
        useGroupInvitations: (groupId, options) => {
          app.calls.invitations.push([groupId, options?.enabled]);
          return { data: options?.enabled ? list : [] };
        },
      },
    },
  });
  people = devPeople(app, { user_id: 'u-dev' });
  const props = { personKey: people[0].key, fallbackName: 'Dev', onBack() {}, onOpenGroup() {} };
  return { app, tree: app.render('screens/PersonScreen.tsx', 'PersonScreen', props) };
}

test('Person screen: "Joined as <name> · <date>" under the status for a person who claimed a name', () => {
  const { app, tree } = joinedPersonScreen({});
  const line = byTestId(tree, 'person-claimed-as');
  assert.ok(line);
  assert.match(text(line), /^Joined as Ravi · \d{1,2} [A-Z][a-z]{2}$/);
  assert.equal(line.props.numberOfLines, undefined, 'wraps');
  assert.equal(flatten(line.props.style).color, app.theme.colors.onSurfaceVariant);
  const identity = byTestId(tree, 'person-identity-text');
  const order = nodes(identity).map(n => n.props?.testID).filter(Boolean);
  assert.ok(order.indexOf('person-claimed-as') > order.indexOf('person-status'));
  assert.deepEqual(app.calls.invitations.at(-1), ['goa', true]);
});

test('Person screen: no "Joined as" line for guests, ex-members, or without a stored name', () => {
  const guest = joinedPersonScreen({ user: { id: YOU, is_anonymous: true } });
  assert.equal(byTestId(guest.tree, 'person-claimed-as'), undefined);
  assert.deepEqual(guest.app.calls.invitations, [[null, false]]);
  const left = joinedPersonScreen({ groupStatus: 'left' });
  assert.equal(byTestId(left.tree, 'person-claimed-as'), undefined);
  const links = usedLinks();
  const unnamed = joinedPersonScreen({ invitations: [{ ...links.claimed, target_participant_id: DEV_PID, claimed_person_name: null }] });
  assert.equal(byTestId(unnamed.tree, 'person-claimed-as'), undefined);
  // A Name only person (no account) never loads invitations for this.
  const nameOnly = personScreen({});
  assert.deepEqual(nameOnly.app.calls.invitations, [[null, false]]);
});

test('Person screen "Joined as" at 320 px, 200% text and dark mode', () => {
  for (const opts of [{ width: 320 }, { fontScale: 2 }, { dark: true }]) {
    const links = usedLinks();
    const list = [{ ...links.claimed, target_participant_id: DEV_PID, claimed_person_name: 'Ravindranath Venkataraman' }];
    let people = [];
    const app = harness({
      ...opts,
      hooks: {
          '../hooks/useGroups': { useGroups: () => ({ data: [{ id: 'goa', user_status: 'active' }] }) },
        '../hooks/useUserProfiles': { useUserProfiles: () => ({ data: new Map(), isLoading: false }) },
        '../hooks/useTransactions': { useTransactions: () => ({ data: [] }) },
        '../hooks/useSettlements': { useSettlements: () => ({ data: { settlements: [] } }), useCreateSettlement: () => ({}) },
        '../contexts/AuthContext': { useAuth: () => ({ user: { id: YOU } }) },
        '../hooks/usePeopleSettlements': { usePeopleSettlements: () => ({ people, isLoading: false, refetch: async () => {} }) },
        '../hooks/useGroupInvitations': { useGroupInvitations: (_g, o) => ({ data: o?.enabled ? list : [] }) },
      },
    });
    people = devPeople(app, { user_id: 'u-dev' });
    const tree = app.render('screens/PersonScreen.tsx', 'PersonScreen', { personKey: people[0].key, fallbackName: 'Dev', onBack() {}, onOpenGroup() {} });
    const line = byTestId(tree, 'person-claimed-as');
    assert.match(text(line), /^Joined as Ravindranath · /);
    assert.equal(line.props.numberOfLines, undefined);
    assert.equal(flatten(line.props.style).alignSelf, 'stretch');
    assert.equal(flatten(line.props.style).color, app.theme.colors.onSurfaceVariant);
  }
});

// --- #741: Group → People rows at 320 px -------------------------------------

test('#741 pending link row: the text column shrinks and the cancel button keeps its slot inside the card padding', () => {
  for (const width of [320, 393]) {
    const app = harness({ width });
    const ahead = new Date(Date.now() + 3 * DAY).toISOString();
    const tree = app.render('components/InvitationsList.tsx', 'InvitationsList', {
      invitations: [{ id: 'inv-mira', group_id: 'g', token: 't', expires_at: ahead, max_uses: 1, uses_count: 0, target_participant_id: 'p-mira' }],
      loading: false,
      canManageInvites: true,
      cancellingInvitationId: null,
      onCancel() {},
      participants: [{ id: 'p-mira', full_name: 'Mira Krishnamurthy-Raghunathan' }],
    });
    // The row fills the card body (a row) and may shrink below its content width.
    const row = flatten(byTestId(tree, 'invitation-row-inv-mira').props.style);
    assert.equal(row.flex, 1, `${width}: row takes the card width`);
    assert.equal(row.minWidth, 0, `${width}: row may shrink below its content`);
    assert.equal(row.flexDirection, 'row');
    const column = flatten(byTestId(tree, 'invitation-text-inv-mira').props.style);
    assert.equal(column.flex, 1);
    assert.equal(column.minWidth, 0, `${width}: text column shrinks instead of pushing the button out`);
    assert.equal(column.flexShrink, 1);
    // Title: one line. Subtitle: separate pieces (#749), each up to two lines
    // when stacked, so "expires 25 Dec" is never cut away.
    const title = byTestId(tree, 'invitation-title-inv-mira');
    assert.equal(title.props.numberOfLines, 1, `${width}: title has one line`);
    assert.equal(title.props.ellipsizeMode, 'tail');
    assert.equal(title.props.accessibilityLabel, text(title), 'title: full text for screen readers');
    const subtitle = byTestId(tree, 'invitation-subtitle-inv-mira');
    assert.equal(subtitle.props.accessibilityLabel, text(subtitle), 'subtitle: full text for screen readers');
    assert.equal(text(byTestId(tree, 'invitation-title-inv-mira')), 'Link for Mira');
    assert.match(text(byTestId(tree, 'invitation-subtitle-inv-mira')), /^Single use · expires /);
    // The cancel button is still there, same size, in a slot that never shrinks.
    const slot = flatten(byTestId(tree, 'invitation-cancel-slot-inv-mira').props.style);
    assert.deepEqual([slot.width, slot.height], [40, 40]);
    const cancel = byTestId(tree, 'invitation-cancel-inv-mira');
    assert.equal(cancel.type, 'IconButton');
    assert.equal(cancel.props.accessibilityLabel, 'Cancel the link for Mira');
    assert.deepEqual([flatten(cancel.props.style).width, flatten(cancel.props.style).height, flatten(cancel.props.style).margin], [40, 40, 0]);
    const rowChildren = React.Children.toArray(byTestId(tree, 'invitation-row-inv-mira').props.children);
    const right = rowChildren[rowChildren.length - 1];
    assert.equal(flatten(right.props.style).flexShrink, 0, 'the actions column never shrinks');
  }
  // The card body keeps its normal right padding around the row.
  const card = harness().render('components/DenseListCard.tsx', 'DenseListCard', { children: 'row' });
  const body = nodes(card).find(n => n.props?.children === 'row' && flatten(n.props.style).paddingHorizontal !== undefined);
  assert.equal(flatten(body.props.style).paddingHorizontal, 16);
  assert.equal(flatten(body.props.style).flexDirection, 'row');
});

test('#741 member email: one line with an ellipsis, full email for screen readers', () => {
  const app = harness({ width: 320 });
  const tree = app.render('components/MembersList.tsx', 'MembersList', {
    people: [
      { id: 'p-you', user_id: YOU, full_name: 'You', type: 'member', email: null },
      { id: 'p-charlie', user_id: 'u-charlie', full_name: 'Charlie', type: 'member', email: 'charlie.longname@test.com' },
    ],
    currentUserId: YOU,
    canManageMembers: true,
    removingMemberId: null,
    onRemove() {},
  });
  const detail = byTestId(tree, 'member-detail-p-charlie');
  assert.equal(text(detail), 'charlie.longname@test.com', 'the whole address is the text; only the display truncates');
  assert.equal(detail.props.numberOfLines, 1);
  assert.equal(detail.props.ellipsizeMode, 'tail');
  assert.equal(detail.props.accessibilityLabel, 'charlie.longname@test.com');
  // Delete stays visible and unchanged.
  const remove = byType(tree, 'IconButton').find(n => n.props.icon === 'delete-outline');
  assert.ok(remove, 'trash action still shows');
  assert.deepEqual([flatten(remove.props.style).width, flatten(remove.props.style).height], [40, 40]);
});

test('#741 member joined date: one line, no year when it is this year, full date for screen readers', () => {
  const app = harness({ width: 320 });
  const year = new Date().getFullYear();
  const thisYear = new Date(year, 5, 18, 12).toISOString();
  const lastYear = new Date(year - 1, 5, 18, 12).toISOString();
  const tree = app.render('components/MembersList.tsx', 'MembersList', {
    people: [
      { id: 'p-new', user_id: 'u-new', full_name: 'Neha', type: 'member', email: null, joined_at: thisYear },
      { id: 'p-old', user_id: 'u-old', full_name: 'Omar', type: 'member', email: null, joined_at: lastYear },
      { id: 'p-bad', user_id: 'u-bad', full_name: 'Bad', type: 'member', email: null, joined_at: 'not a date' },
    ],
    currentUserId: YOU,
    canManageMembers: false,
    removingMemberId: null,
    onRemove() {},
  });
  const fresh = byTestId(tree, 'member-detail-p-new');
  assert.equal(text(fresh), 'Joined 18 Jun');
  assert.equal(fresh.props.numberOfLines, 1);
  assert.equal(fresh.props.accessibilityLabel, `Joined 18 Jun ${year}`);
  const old = byTestId(tree, 'member-detail-p-old');
  assert.equal(text(old), `Joined 18 Jun ${year - 1}`);
  assert.equal(old.props.accessibilityLabel, `Joined 18 Jun ${year - 1}`);
  assert.equal(byTestId(tree, 'member-detail-p-bad'), undefined, 'no "Joined Invalid Date"');
});

// --- #749: People screen polish ---------------------------------------------

test('#749 trash buttons are named "Remove <name> from the group"; the removing spinner says "Removing <name>"', () => {
  for (const width of [320, 393]) {
    const app = harness({ width });
    const people = [
      { id: 'p-you', user_id: YOU, full_name: 'You', type: 'member', email: null },
      { id: 'p-dev', user_id: null, full_name: 'Dev', type: 'member', email: null },
      { id: 'p-asha', user_id: null, full_name: 'Asha Rao', type: 'member', email: null },
    ];
    const removed = [];
    const tree = app.render('components/MembersList.tsx', 'MembersList', {
      people,
      currentUserId: YOU,
      canManageMembers: true,
      removingMemberId: null,
      onRemove: person => removed.push(person.id),
    });
    const trash = byType(tree, 'IconButton').filter(n => n.props.icon === 'delete-outline');
    assert.deepEqual(trash.map(n => n.props.accessibilityLabel), ['Remove Dev from the group', 'Remove Asha Rao from the group']);
    for (const button of trash) {
      assert.equal(button.props.accessibilityRole, 'button');
      assert.equal(button.props.disabled, false);
      assert.deepEqual([flatten(button.props.style).width, flatten(button.props.style).height], [40, 40], 'hit size unchanged');
      button.props.onPress();
    }
    assert.deepEqual(removed, ['p-dev', 'p-asha'], 'handlers unchanged');

    const removing = app.render('components/MembersList.tsx', 'MembersList', {
      people,
      currentUserId: YOU,
      canManageMembers: true,
      removingMemberId: 'p-dev',
      onRemove() {},
    });
    const spinner = byType(removing, 'ActivityIndicator').find(n => n.props.accessibilityLabel === 'Removing Dev');
    assert.ok(spinner, `${width}: the removing state is named`);
    assert.equal(spinner.props.accessible, true);
    const others = byType(removing, 'IconButton').filter(n => n.props.icon === 'delete-outline');
    assert.deepEqual(others.map(n => [n.props.accessibilityLabel, n.props.disabled]), [['Remove Asha Rao from the group', true]]);
  }
  const { removeLabel, removingLabel } = harness().load('components/MembersList.tsx');
  assert.equal(removeLabel('  '), 'Remove this person from the group');
  assert.equal(removeLabel(null), 'Remove this person from the group');
  assert.equal(removingLabel(''), 'Removing this person');
});

// Rough text widths for bodyMedium (14 px): 6.5 px a character, times the font scale.
const measure = (value, fontScale = 1) => value.length * 6.5 * fontScale;
// Text column of a pending link row: screen padding 2×16, card padding 2×16,
// avatar 40 + 16, column margin 8, cancel slot 40.
const subtitleColumn = width => width - 32 - 32 - 56 - 8 - 40;

/** Renders, reports onLayout widths for the subtitle and its pieces, renders again. */
function laidOutSubtitle(width, fontScale = 1, id = 'inv-mira') {
  const app = harness({ width, fontScale });
  const ahead = new Date(new Date().getFullYear(), 11, 25, 12).getTime() > Date.now()
    ? new Date(new Date().getFullYear(), 11, 25, 12).toISOString()
    : new Date(Date.now() + 3 * DAY).toISOString();
  const props = {
    invitations: [{ id, group_id: 'g', token: 't', expires_at: ahead, max_uses: 1, uses_count: 0, target_participant_id: 'p-mira' }],
    loading: false,
    canManageInvites: true,
    cancellingInvitationId: null,
    onCancel() {},
    participants: [{ id: 'p-mira', full_name: 'Mira' }],
  };
  const render = () => app.render('components/InvitationsList.tsx', 'InvitationsList', props);
  for (let pass = 0; pass < 3; pass += 1) {
    const subtitle = byTestId(render(), `invitation-subtitle-${id}`);
    subtitle.props.onLayout({ nativeEvent: { layout: { width: subtitleColumn(width) } } });
    for (const node of nodes(subtitle).filter(n => n !== subtitle && typeof n.props?.onLayout === 'function')) {
      node.props.onLayout({ nativeEvent: { layout: { width: Math.min(measure(text(node), fontScale), subtitleColumn(width)) } } });
    }
  }
  return byTestId(render(), `invitation-subtitle-${id}`);
}

/** The lines the subtitle draws: one row of runs, or one run per line. */
function subtitleLines(subtitle) {
  const runs = nodes(subtitle).filter(n => n !== subtitle && n.type === 'Text');
  if (flatten(subtitle.props.style).flexDirection === 'row') return [runs.map(text)];
  return runs.map(run => [text(run)]);
}

test('#749 pending link subtitle never starts or ends a line with the "·" (320 and 393 px, 100% and 200% text)', () => {
  const cases = [
    [393, 1, 'one line'],
    [320, 1, 'stacked'],
    [393, 2, 'stacked'],
    [320, 2, 'stacked'],
  ];
  for (const [width, fontScale, expected] of cases) {
    const subtitle = laidOutSubtitle(width, fontScale);
    const label = `${width} px at ${fontScale * 100}%`;
    assert.match(subtitle.props.accessibilityLabel, /^Single use · expires \d{1,2} [A-Z][a-z]{2}$/, `${label}: full text for screen readers`);
    assert.equal(subtitle.props.accessible, true);
    const lines = subtitleLines(subtitle);
    for (const line of lines) {
      assert.notEqual(line[0].trim(), '·', `${label}: no line starts with the separator`);
      assert.notEqual(line[line.length - 1].trim(), '·', `${label}: no line ends with the separator`);
      assert.ok(!/^\s*·|·\s*$/.test(line.join('')), `${label}: "${line.join('')}" has no "·" at an edge`);
    }
    if (expected === 'one line') {
      // Same look as today: one line reading "Single use · expires 25 Dec".
      assert.equal(lines.length, 1, label);
      assert.equal(lines[0].join(''), subtitle.props.accessibilityLabel);
      assert.equal(flatten(subtitle.props.style).flexWrap, 'wrap');
      const width1 = measure('Single use') + measure(' · ') + measure(subtitle.props.accessibilityLabel.replace('Single use · ', ''));
      assert.ok(width1 <= subtitleColumn(width), `${label}: one line only when it fits`);
    } else {
      // Stacked: one piece per line, each starting with a capital (display only).
      const [first, second] = subtitle.props.accessibilityLabel.split(' · ');
      assert.equal(second.charAt(0), 'e', 'the label keeps the one-line wording');
      assert.deepEqual(lines.map(line => line.join('')), [first, `E${second.slice(1)}`], `${label}: one piece per line`);
      assert.match(lines[1].join(''), /^Expires \d{1,2} [A-Z][a-z]{2}$/);
      assert.equal(nodes(subtitle).filter(n => text(n) === ' · ' && n.type === 'Text').length, 0, `${label}: no separator drawn`);
    }
  }
});

test('#749 piecesFitOnOneLine: unknown widths keep one line; too wide (or within 2 px) stacks', () => {
  const { piecesFitOnOneLine } = harness().load('components/SeparatedPieces.tsx');
  assert.equal(piecesFitOnOneLine([65, 91], 19.5, undefined), true);
  assert.equal(piecesFitOnOneLine([65, undefined], 19.5, 152), true);
  assert.equal(piecesFitOnOneLine([65, 91], undefined, 152), true);
  assert.equal(piecesFitOnOneLine([65, 91], 19.5, 225), true);
  assert.equal(piecesFitOnOneLine([65, 91], 19.5, 152), false);
  assert.equal(piecesFitOnOneLine([65, 91], 19.5, 175.5), false, 'exactly the width stacks');
  assert.equal(piecesFitOnOneLine([65, 91], 19.5, 176.5), false, 'within 2 px of the edge stacks (web rounds each run)');
  assert.equal(piecesFitOnOneLine([65, 91], 19.5, 177.5), true, '2 px spare fits');
  assert.equal(piecesFitOnOneLine([65], 19.5, 30), false);
});

test('#749 People screen dates are day first: "Joined 18 Dec", "expires 25 Dec", "Expires 25 Dec"', () => {
  const app = harness({ width: 320 });
  const now = new Date();
  const year = now.getFullYear();
  const joined = new Date(year, 0, 8, 12).toISOString();
  const ahead = new Date(Date.now() + 3 * DAY);
  ahead.setHours(12, 0, 0, 0);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const aheadShort = `${ahead.getDate()} ${months[ahead.getMonth()]}${ahead.getFullYear() === year ? '' : ` ${ahead.getFullYear()}`}`;
  const members = app.render('components/MembersList.tsx', 'MembersList', {
    people: [{ id: 'p-neha', user_id: 'u-neha', full_name: 'Neha', type: 'member', email: null, joined_at: joined }],
    currentUserId: YOU,
    canManageMembers: false,
    removingMemberId: null,
    onRemove() {},
  });
  const detail = byTestId(members, 'member-detail-p-neha');
  assert.equal(text(detail), 'Joined 8 Jan');
  assert.equal(detail.props.accessibilityLabel, `Joined 8 Jan ${year}`);

  const links = app.render('components/InvitationsList.tsx', 'InvitationsList', {
    invitations: [
      { id: 'inv-named', group_id: 'g', token: 't1', expires_at: ahead.toISOString(), max_uses: 1, uses_count: 0, target_participant_id: 'p-dev' },
      { id: 'inv-plain', group_id: 'g', token: 't2', expires_at: ahead.toISOString(), max_uses: 5, uses_count: 2 },
    ],
    loading: false,
    canManageInvites: true,
    cancellingInvitationId: null,
    onCancel() {},
    participants: [{ id: 'p-dev', full_name: 'Dev' }],
  });
  const named = byTestId(links, 'invitation-subtitle-inv-named');
  assert.equal(text(named), `Single use · expires ${ahead.getDate()} ${months[ahead.getMonth()]}`);
  const plain = byTestId(links, 'invitation-subtitle-inv-plain');
  assert.equal(text(plain), `Expires ${aheadShort}`);
  assert.equal(plain.props.accessibilityLabel, `Expires ${ahead.getDate()} ${months[ahead.getMonth()]} ${ahead.getFullYear()}`);
  for (const value of [text(detail), text(named), text(plain)]) {
    assert.ok(!/[A-Z][a-z]{2} \d{1,2}\b/.test(value), `"${value}" is not month first`);
  }
});

// Text column of a "Recently used links" row: screen padding 2×16, card padding
// 2×16, avatar 40 + 16, text margin 8 (no cancel slot; the action sits below).
const historyColumn = width => width - 32 - 32 - 56 - 8;

/** Renders the used-link list, reports onLayout widths for the "Not me" subtitle, renders again. */
function laidOutHistorySubtitle(width, fontScale = 1) {
  const app = harness({ width, fontScale });
  const links = usedLinks();
  const props = {
    invitations: [],
    loading: false,
    canManageInvites: true,
    cancellingInvitationId: null,
    onCancel() {},
    participants: USED_PEOPLE,
    historyInvitations: [links.notMe],
    accountNames: { 'u-charlie': 'Charlie Brown' },
    sendLink: { ...SEND_LINK, onSend() {} },
  };
  const render = () => app.render('components/InvitationsList.tsx', 'InvitationsList', props);
  const id = 'invitation-history-subtitle-inv-dev';
  for (let pass = 0; pass < 3; pass += 1) {
    const subtitle = byTestId(render(), id);
    subtitle.props.onLayout({ nativeEvent: { layout: { width: historyColumn(width) } } });
    for (const node of nodes(subtitle).filter(n => n !== subtitle && typeof n.props?.onLayout === 'function')) {
      node.props.onLayout({ nativeEvent: { layout: { width: Math.min(measure(text(node), fontScale), historyColumn(width)) } } });
    }
  }
  const tree = render();
  return { tree, subtitle: byTestId(tree, id) };
}

test('#749 used-link "Not me" subtitle never starts or ends a line with the "·" (320 and 393 px)', () => {
  const full = "Charlie joined as themselves · Dev hasn't joined yet";
  for (const width of [320, 393]) {
    const { tree, subtitle } = laidOutHistorySubtitle(width);
    const label = `${width} px`;
    // Labels unchanged: the row reads the full sentence; the subtitle its one-line text.
    const row = nodes(byTestId(tree, 'invitation-history-inv-dev')).find(n => n.props?.accessible);
    assert.equal(row.props.accessibilityLabel, "Link for Dev was used. Charlie joined as themselves. Dev hasn't joined yet");
    // The row is the one screen-reader stop; the subtitle is not a second one (TalkBack).
    assert.equal(subtitle.props.accessible, false, `${label}: no second focus stop`);
    assert.equal(subtitle.props.accessibilityLabel, undefined);
    assert.equal(subtitle.props.accessibilityRole, undefined);
    const lines = subtitleLines(subtitle);
    for (const line of lines) {
      assert.ok(!/^\s*·|·\s*$/.test(line.join('')), `${label}: "${line.join('')}" has no "·" at an edge`);
    }
    const oneLineWidth = measure('Charlie joined as themselves') + measure(' · ') + measure("Dev hasn't joined yet");
    if (oneLineWidth <= historyColumn(width) - 2) {
      assert.deepEqual(lines.map(line => line.join('')), [full], `${label}: one line when it fits`);
    } else {
      // At both widths the sentence is wider than the column, so it stacks.
      assert.deepEqual(lines.map(line => line.join('')), ['Charlie joined as themselves', "Dev hasn't joined yet"], `${label}: one piece per line`);
      assert.equal(nodes(subtitle).filter(n => n.type === 'Text' && text(n) === ' · ').length, 0, `${label}: no separator drawn`);
    }
    for (const node of byType(subtitle, 'Text')) {
      assert.equal(node.props.numberOfLines, undefined, `${label}: used-link text wraps, never cut`);
    }
    // The action stays under the text.
    assert.equal(text(byTestId(tree, 'invitation-history-send-inv-dev')), 'Send a new link');
  }
  // Wide enough (a tablet column): one line with the separator, same as before.
  const app = harness({ width: 600 });
  const links = usedLinks();
  const render = () => app.render('components/InvitationsList.tsx', 'InvitationsList', {
    invitations: [], loading: false, canManageInvites: true, cancellingInvitationId: null, onCancel() {},
    participants: USED_PEOPLE, historyInvitations: [links.notMe], accountNames: { 'u-charlie': 'Charlie Brown' },
  });
  for (let pass = 0; pass < 3; pass += 1) {
    const subtitle = byTestId(render(), 'invitation-history-subtitle-inv-dev');
    subtitle.props.onLayout({ nativeEvent: { layout: { width: historyColumn(600) } } });
    for (const node of nodes(subtitle).filter(n => n !== subtitle && typeof n.props?.onLayout === 'function')) {
      node.props.onLayout({ nativeEvent: { layout: { width: measure(text(node)) } } });
    }
  }
  assert.deepEqual(subtitleLines(byTestId(render(), 'invitation-history-subtitle-inv-dev')).map(line => line.join('')), [full]);
});

test('#749 used-link "claimed" subtitle is one piece (the date), no separator', () => {
  const { tree } = invitationsList({ width: 320 });
  const subtitle = byTestId(tree, 'invitation-history-subtitle-inv-ravi');
  assert.match(text(subtitle), /^\d{1,2} [A-Z][a-z]{2}$/);
  assert.equal(subtitle.props.accessible, false, 'the row carries the label');
});

/** Feeds one round of onLayout widths: the subtitle root gets the column, each run its text width. */
function layOut(subtitle, column) {
  subtitle.props.onLayout({ nativeEvent: { layout: { width: column } } });
  for (const node of nodes(subtitle).filter(n => n !== subtitle && typeof n.props?.onLayout === 'function')) {
    node.props.onLayout({ nativeEvent: { layout: { width: Math.min(measure(text(node)), column) } } });
  }
}

test('#749 subtitle root always fills the text column (not content-sized), in both layouts', () => {
  const { stackedPiece } = harness().load('components/SeparatedPieces.tsx');
  assert.equal(stackedPiece('expires 25 Dec'), 'Expires 25 Dec');
  assert.equal(stackedPiece('Charlie joined as themselves'), 'Charlie joined as themselves');
  assert.equal(stackedPiece(''), '');
  for (const width of [320, 393]) {
    const one = laidOutSubtitle(width === 320 ? 600 : width);
    const stacked = laidOutSubtitle(320);
    for (const subtitle of [one, stacked]) {
      const style = flatten(subtitle.props.style);
      assert.equal(style.alignSelf, 'stretch', 'stretches across the column');
      assert.equal(style.width, '100%', 'width is the column, whatever the pieces measure');
    }
    assert.equal(flatten(one.props.style).flexDirection, 'row');
    assert.equal(flatten(stacked.props.style).flexDirection, 'column');
  }
  const { subtitle } = laidOutHistorySubtitle(320);
  assert.equal(flatten(subtitle.props.style).alignSelf, 'stretch');
  assert.equal(flatten(subtitle.props.style).width, '100%');
});

test('#749 pending subtitle re-joins one line after widening from 320 px (stacked) to 393 px', () => {
  const app = harness({ width: 320 });
  const ahead = new Date(Date.now() + 3 * DAY).toISOString();
  const props = {
    invitations: [{ id: 'inv-mira', group_id: 'g', token: 't', expires_at: ahead, max_uses: 1, uses_count: 0, target_participant_id: 'p-mira' }],
    loading: false, canManageInvites: true, cancellingInvitationId: null, onCancel() {},
    participants: [{ id: 'p-mira', full_name: 'Mira' }],
  };
  const subtitle = () => byTestId(app.render('components/InvitationsList.tsx', 'InvitationsList', props), 'invitation-subtitle-inv-mira');
  for (let pass = 0; pass < 3; pass += 1) layOut(subtitle(), subtitleColumn(320));
  const label = subtitle().props.accessibilityLabel;
  assert.deepEqual(subtitleLines(subtitle()).map(line => line.join('')), ['Single use', `E${label.split(' · ')[1].slice(1)}`], '320 px: stacked');
  // Widened: the root still reports the full column (it is not content-sized), so it re-joins.
  for (let pass = 0; pass < 3; pass += 1) layOut(subtitle(), subtitleColumn(393));
  assert.deepEqual(subtitleLines(subtitle()).map(line => line.join('')), [label], '393 px: one line again, as before');
  assert.match(label, /^Single use · expires /, 'one-line form unchanged');
  assert.equal(subtitle().props.accessibilityLabel, label, 'label unchanged');
  // And back down again.
  for (let pass = 0; pass < 3; pass += 1) layOut(subtitle(), subtitleColumn(320));
  assert.equal(subtitleLines(subtitle()).length, 2, '320 px again: stacked');
});

test('#749 used-link subtitle re-joins one line after widening from 320 px (stacked) to a wide column', () => {
  const app = harness({ width: 320 });
  const links = usedLinks();
  const props = {
    invitations: [], loading: false, canManageInvites: true, cancellingInvitationId: null, onCancel() {},
    participants: USED_PEOPLE, historyInvitations: [links.notMe], accountNames: { 'u-charlie': 'Charlie Brown' },
  };
  const subtitle = () => byTestId(app.render('components/InvitationsList.tsx', 'InvitationsList', props), 'invitation-history-subtitle-inv-dev');
  for (let pass = 0; pass < 3; pass += 1) layOut(subtitle(), historyColumn(320));
  assert.deepEqual(subtitleLines(subtitle()).map(line => line.join('')), ['Charlie joined as themselves', "Dev hasn't joined yet"], '320 px: stacked, names unchanged');
  for (let pass = 0; pass < 3; pass += 1) layOut(subtitle(), historyColumn(600));
  assert.deepEqual(subtitleLines(subtitle()).map(line => line.join('')), ["Charlie joined as themselves · Dev hasn't joined yet"], 'wide: one line again');
  assert.equal(subtitle().props.accessible, false);
});

test('#749 SeparatedPieces is its own screen-reader stop by default (pending row keeps it)', () => {
  const subtitle = laidOutSubtitle(320);
  assert.equal(subtitle.props.accessible, true);
  assert.equal(subtitle.props.accessibilityRole, 'text');
  assert.match(subtitle.props.accessibilityLabel, /^Single use · expires /);
});

test("expense editor releases queued links only to their owner and respects Later", () => {
  const full = appSource().getFullText();
  const effect = full.slice(full.indexOf("    const pending = deferredLink.current;"),full.indexOf("  },[editorOpen,currentUserId]);"));
  const release = new Function("state", "with(state){" + effect + "}");
  const opened=[];
  let revisions=0;
  const state={
    deferredLink:{current:{owner:"a",url:"invite-a"}}, delayedInviteOwner:{current:"a"},
    linkHandler:{current:async url=>opened.push(url)}, editorOpen:true, currentUserId:"a",
    setInviteRevision:fn=>{revisions=fn(revisions);},
  };
  release(state);
  assert.deepEqual(opened,[]);
  state.currentUserId=null;
  release(state);
  state.currentUserId="b";
  state.editorOpen=false;
  release(state);
  assert.deepEqual(opened,[]);
  assert.equal(revisions,0);
  state.deferredLink.current={owner:"b",url:"invite-b"};
  release(state);
  release(state);
  assert.deepEqual(opened,["invite-b"]);
  assert.equal(revisions,0);
  state.delayedInviteOwner.current="b";
  release(state);
  release(state);
  assert.equal(revisions,1);
});

test("a group link cannot finish navigation after an account switch",async()=>{
  const full=appSource().getFullText();
  const start=full.indexOf("  const openGroupDeepLink = React.useCallback");
  const code=ts.transpileModule(full.slice(start,full.indexOf("  const openNotificationGroup =",start)),
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  for(const fail of [false,true]){
    const inviteAuthRef={current:{id:"first"}};
    const open=new Function("scope","with(scope){"+code+"; return openGroupDeepLink;}")({
      React:{useCallback:fn=>fn}, currentUserId:"first",inviteAuthRef,
      openingGroupDeepLinkRef:{current:null},editorOpenRef:{current:false},closeFirstRun(){},
      queryKeys:{group:id=>[id]},queryClientInstance:{},fetchGroupDetails:async()=>{
        inviteAuthRef.current={id:"second"};
        if(fail)throw Error("unavailable");
        return {id:"first-group"};
      },
    });
    assert.equal(await open("first-group"),false);
  }
});

function globalExpenseScope(overrides={}) {
  const full=appSource().getFullText();
  const code=ts.transpileModule(full.slice(full.indexOf("  const handleSaveGlobalTransaction ="),full.indexOf("  const keepFastPathAsGroup ="))
    +full.slice(full.indexOf("  const closeGlobalExpense ="),full.indexOf("  const closeGlobalExpense =")
      +full.slice(full.indexOf("  const closeGlobalExpense =")).indexOf("\n  };\n")+6),
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const events=[];
  const scope={
    currentUserId:"a",inviteAuthRef:{current:{id:"a"}},editorGeneration:{current:1},globalExpenseResultRef:{current:null},
    homeGroups:[{id:"g"}],setGlobalExpenseOpen(){},setResumeExpense(){},
    setBanner:()=>events.push("banner"),handleGroupPress:group=>events.push("open "+group.id),
    setExpenseSavedFeedback:value=>events.push(value),
    createTx:{mutate:async()=>{events.push("POST");return {id:1,group_id:"g"};}},...overrides,
  };
  const handlers=new Function("scope","with(scope){"+code+"; return {handleSaveGlobalTransaction,handleGlobalExpenseConfirmed,closeGlobalExpense};}")(scope);
  return {scope,events,handlers};
}

test("late saves cannot publish feedback to another editor or account",()=>{
  for(const change of ["account","editor","none"]){
    const {scope,handlers}=globalExpenseScope();
    if(change==="account") scope.inviteAuthRef.current={id:"b"};
    if(change==="editor") scope.editorGeneration.current++;
    handlers.handleGlobalExpenseConfirmed("g");
    assert.equal(scope.globalExpenseResultRef.current?.groupId,change==="none"?"g":undefined);
  }
});

test("a sent bill opens its group only once it is confirmed, including without a second POST",async()=>{
  const unconfirmed=globalExpenseScope();
  await unconfirmed.handlers.handleSaveGlobalTransaction({group_id:"g"});
  unconfirmed.handlers.closeGlobalExpense();
  assert.deepEqual(unconfirmed.events,["POST"]);

  const replay=globalExpenseScope();
  replay.handlers.handleGlobalExpenseConfirmed("g");
  replay.scope.globalExpenseResultRef.current.summary="Bob owes you $5";
  replay.handlers.closeGlobalExpense();
  assert.deepEqual(replay.events,["open g",{groupId:"g",summary:"Bob owes you $5"}]);
});

test("a delayed group 401 signs out only its original account",async()=>{
  const full=appSource().getFullText();
  const start=full.indexOf("  const openGroupDeepLink = React.useCallback");
  const code=ts.transpileModule(full.slice(start,full.indexOf("  const openNotificationGroup =",start)),
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  for(const id of ["first","second"]){
    const calls=[];
    const open=new Function("scope","with(scope){"+code+"; return openGroupDeepLink;}")({
      React:{useCallback:fn=>fn}, currentUserId:"first",inviteAuthRef:{current:{id:"first"}},
      openingGroupDeepLinkRef:{current:null},editorOpenRef:{current:false},closeFirstRun(){},
      queryClientInstance:{},fetchGroupDetails:async(_,preserve)=>{
        calls.push(preserve);throw Object.assign(Error("Unauthorized"),{status:401});
      },
      handleUnauthorizedResponse:async(policy,signOut)=>{calls.push(policy);await signOut({scope:"local"});},
      supabase:{auth:{getSession:async()=>({data:{session:{user:{id}}}}),signOut:async opt=>calls.push(opt.scope)}},
    });
    assert.equal(await open("first-group"),false);
    assert.deepEqual(calls,id==="first"?[true,"sign-out-local","local"]:[true,"sign-out-local"]);
  }
});
