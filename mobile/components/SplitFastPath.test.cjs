const assert = require('node:assert/strict');
const { readFileSync, existsSync, statSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');

// One-off bill fast path (redesign slice 8, split_fast_path flag): Who's in,
// The bill, offline/save failed and the Saved notice. Real components run with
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

function harness({ width = 393, fontScale = 1, dark = false, extraOverrides = {} } = {}) {
  let stateIndex = 0;
  const state = [];

  const paper = Object.fromEntries(
    ['ActivityIndicator', 'Button', 'HelperText', 'Icon', 'IconButton', 'Text'].map(key => [key, key]),
  );
  const TextInput = Object.assign(function TextInput(props) { return React.createElement('TextInput', props); }, {
    Icon: 'TextInput.Icon',
  });
  Object.assign(paper, {
    TextInput,
    MD3LightTheme: { dark: false, colors: {} },
    MD3DarkTheme: { dark: true, colors: {} },
    configureFonts: () => ({}),
  });
  const overrides = {
    './themeTokens': { darkThemeTokens: { primary: '#8FB0FF', onPrimary: '#0B1F57', background: '#0F1720', surface: '#141D27', surfaceElevated: '#1D2935' } },
    '../hooks/useBillSplit': { useBillSplitPeople: () => ({ data: [] }) },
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
      if (id === 'expo-localization') throw new Error('not in node');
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

const noop = () => {};
const asha = { key: 't:1', name: 'Asha', source: 'typed', email: null, phone: null };
const dev = { key: 'u:dev', name: 'Dev Kumar', userId: 'dev', source: 'known' };
const known = [
  { id: 'p-dev', user_id: 'dev', full_name: 'Dev Kumar', email: null, phone: null },
  { id: 'p-meera', user_id: null, full_name: 'Meera', email: null, phone: null },
  { id: 'p-me', user_id: 'me', full_name: 'Me Myself', email: null, phone: null },
];

function whosInProps(overrides = {}) {
  return {
    others: [], knownPeople: known, search: '', onSearchChange: noop, contactOpen: false, onToggleContact: noop,
    email: '', onEmailChange: noop, phone: '', onPhoneChange: noop, error: null, onAddTyped: noop,
    onToggleKnown: noop, onRemove: noop, onNext: noop, onClose: noop, ...overrides,
  };
}
function billProps(overrides = {}) {
  return {
    others: [asha, dev], amount: '900', onAmountChange: noop, description: 'Dinner', onDescriptionChange: noop,
    currency: 'INR', currencyOpen: false, onToggleCurrency: noop, currencySearch: '', onCurrencySearchChange: noop,
    onPickCurrency: noop, payerKey: 'me', onPayerChange: noop, saving: false, onSave: noop, onAddPeople: noop,
    onBack: noop, ...overrides,
  };
}

const CONTROLS = new Set(['Pressable', 'Button', 'IconButton', 'TextInput', 'TextInput.Icon']);
function unlabelledControls(tree) {
  return nodes(tree)
    .filter(n => CONTROLS.has(n.type) && !(typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.trim()))
    .map(n => `${n.type}#${n.props.testID ?? '?'}`);
}

const VARIANTS = [
  { label: '320 px', width: 320, fontScale: 1, dark: false },
  { label: 'large text', width: 393, fontScale: 2, dark: false },
  { label: 'dark mode', width: 393, fontScale: 1, dark: true },
  { label: '320 px, large text, dark', width: 320, fontScale: 2, dark: true },
];

for (const variant of VARIANTS) {
  test(`Who's in renders at ${variant.label} with every control labelled`, () => {
    const h = harness(variant);
    const tree = h.render('components/SplitFastPath.tsx', 'WhosInStep', whosInProps({
      others: [asha], search: 'Ravi', contactOpen: true,
      keptDraft: { clientRequestId: 'r1', title: 'Cab', detail: '₹600' }, onResumeDraft: noop, onDiscardDraft: noop,
    }));
    assert.equal(byTestId(tree, 'fast-path-whos-in').props.style[0].flex, 1);
    assert.equal(flatten(byTestId(tree, 'fast-path-whos-in').props.style).backgroundColor, h.theme.colors.background);
    assert.match(text(byTestId(tree, 'fast-path-chip-you')), /You/);
    assert.ok(byTestId(tree, 'fast-path-chip-t:1'));
    assert.ok(byTestId(tree, 'fast-path-email'));
    assert.ok(byTestId(tree, 'fast-path-phone'));
    assert.ok(byTestId(tree, 'fast-path-kept-draft'));
    assert.match(text(byTestId(tree, 'fast-path-kept-draft')), /^Not saved yet/);
    assert.doesNotMatch(text(tree), /Waiting to sync/);
    // Known people with an account read "Has the app"; others "Name only".
    const all = h.render('components/SplitFastPath.tsx', 'WhosInStep', whosInProps());
    assert.equal(byTestId(all, 'fast-path-known-u:dev').props.accessibilityLabel, 'Dev Kumar, Has the app');
    assert.equal(byTestId(all, 'fast-path-known-p:p-meera').props.accessibilityLabel, 'Meera, Name only');
    assert.match(text(byTestId(all, 'fast-path-known-u:dev')), /Has the app/);
    assert.match(text(byTestId(all, 'fast-path-known-p:p-meera')), /Name only/);
    assert.deepEqual(unlabelledControls(tree), []);
    // Narrow screens use 16 px side padding; known rows wrap to two lines with large text.
    const scroll = nodes(tree).find(n => n.type === 'ScrollView');
    assert.equal(flatten(scroll.props.contentContainerStyle).paddingHorizontal, variant.width < 360 ? 16 : 20);
    // Every tap target is at least 44 px tall.
    for (const n of nodes(tree).filter(n => n.type === 'Pressable')) {
      assert.ok(flatten(n.props.style).minHeight >= 44, n.props.testID);
    }
  });

  test(`The bill renders at ${variant.label} with every control labelled`, () => {
    const h = harness(variant);
    const tree = h.render('components/SplitFastPath.tsx', 'BillStep', billProps({ currencyOpen: true }));
    assert.equal(flatten(byTestId(tree, 'fast-path-bill').props.style).backgroundColor, h.theme.colors.background);
    assert.match(text(byTestId(tree, 'fast-path-save')), /Save · ₹300 each/);
    assert.match(byTestId(tree, 'fast-path-shares').props.accessibilityLabel, /You ₹300, Asha ₹300, Dev Kumar ₹300/);
    assert.ok(byTestId(tree, 'fast-path-currency-INR'));
    assert.deepEqual(unlabelledControls(tree), []);
    const payers = byTestId(tree, 'fast-path-payers');
    const stacked = flatten(payers.props.style).flexDirection === 'column';
    assert.equal(stacked, variant.fontScale >= 1.3, 'payer chips stack with large text');
    for (const n of nodes(tree).filter(n => n.type === 'Pressable')) {
      assert.ok(flatten(n.props.style).minHeight >= 44, n.props.testID);
    }
  });
}

test('The bill: payer defaults to you and Save says why it is off', () => {
  const h = harness();
  let tree = h.render('components/SplitFastPath.tsx', 'BillStep', billProps({ amount: '' }));
  // Radios expose checked (web reads selected on a radio as unchecked).
  assert.deepEqual(byTestId(tree, 'fast-path-payer-me').props.accessibilityState, { checked: true });
  assert.deepEqual(byTestId(tree, 'fast-path-payer-u:dev').props.accessibilityState, { checked: false });
  tree = h.render('components/SplitFastPath.tsx', 'BillStep', billProps({ currencyOpen: true }));
  assert.deepEqual(byTestId(tree, 'fast-path-currency-INR').props.accessibilityState, { checked: true });
  assert.deepEqual(byTestId(tree, 'fast-path-currency-USD').props.accessibilityState, { checked: false });
  for (const n of nodes(tree).filter(n => n.props?.accessibilityRole === 'radio')) {
    assert.equal('selected' in n.props.accessibilityState, false, n.props.testID);
  }
  tree = h.render('components/SplitFastPath.tsx', 'BillStep', billProps({ amount: '' }));
  assert.equal(byTestId(tree, 'fast-path-save').props.disabled, true);
  assert.match(text(byTestId(tree, 'fast-path-save')), /Type an amount to save/);
  assert.ok(byTestId(tree, 'fast-path-share-hint'));
  tree = h.render('components/SplitFastPath.tsx', 'BillStep', billProps({ description: ' ' }));
  assert.match(text(byTestId(tree, 'fast-path-save')), /Add what it was for/);
  tree = h.render('components/SplitFastPath.tsx', 'BillStep', billProps({ amount: '100000', saving: true }));
  assert.equal(byTestId(tree, 'fast-path-save').props.disabled, true, 'no second tap while saving');
  assert.match(text(byTestId(tree, 'fast-path-save')), /₹33,333\.34 or ₹33,333\.33 each/);
});

test('The bill with only you: solo notice and Save becomes "Add who shared it" back to Who\'s in', () => {
  const h = harness();
  let addPeople = 0;
  let saves = 0;
  const tree = h.render('components/SplitFastPath.tsx', 'BillStep', billProps({
    others: [], onAddPeople: () => { addPeople += 1; }, onSave: () => { saves += 1; },
  }));
  assert.ok(byTestId(tree, 'fast-path-solo-notice'));
  assert.equal(byTestId(tree, 'fast-path-payers'), undefined);
  const save = byTestId(tree, 'fast-path-save');
  assert.equal(text(save), 'Add who shared it');
  save.props.onPress();
  assert.equal(addPeople, 1);
  assert.equal(saves, 0);
  assert.doesNotMatch(text(tree), /just mine/i, "It's just mine is a Design question, not built");
});

test('offline (31) and save failed (33) keep the bill and offer Try again and Pick a group instead', () => {
  const h = harness({ width: 320, fontScale: 2 });
  const props = { title: 'Dinner', amountLabel: '₹900', people: 'with Asha and Dev', retrying: false, onRetry: noop, onPickGroup: noop, onClose: noop };
  const offline = h.render('components/SplitFastPath.tsx', 'FastPathSaveProblem', { ...props, kind: 'offline' });
  assert.ok(byTestId(offline, 'fast-path-offline'));
  assert.match(text(offline), /You're offline/);
  // Offline copy is unchanged.
  assert.match(text(offline), /This bill is saved on this phone\. Tap Try again when you're back online\./);
  const failed = h.render('components/SplitFastPath.tsx', 'FastPathSaveProblem', { ...props, kind: 'failed' });
  assert.match(text(failed), /Couldn't save Dinner/);
  // One message for a timeout or a server error.
  assert.match(text(failed), /SharedMoney couldn't save it just now\. It's kept on this phone, so nothing is lost\./);
  assert.doesNotMatch(text(failed), /didn't respond|as a draft/);
  assert.doesNotMatch(text(offline), /couldn't save it/);
  for (const tree of [offline, failed]) {
    // Draft wording: "Kept on this phone" and "Not saved yet"; never "Saved on this phone", "Waiting" or "Draft kept".
    const row = byTestId(tree, 'fast-path-waiting-row');
    assert.equal(text(row), 'Dinnerwith Asha and DevKept on this phone₹900Not saved yet');
    assert.equal(row.props.accessibilityLabel, 'Dinner, with Asha and Dev, Kept on this phone, ₹900, Not saved yet');
    assert.doesNotMatch(text(row), /Saved on this phone|Waiting|Draft kept/);
    assert.ok(byTestId(tree, 'fast-path-retry'));
    // Pick a group instead: the same tonal button in both states, in the primary tonal pair.
    const pick = byTestId(tree, 'fast-path-pick-group');
    assert.equal(pick.props.mode, 'contained-tonal');
    assert.equal(pick.props.buttonColor, h.theme.colors.primaryContainer);
    assert.equal(pick.props.textColor, h.theme.colors.onPrimaryContainer);
    assert.deepEqual(unlabelledControls(tree), []);
  }
  const busy = h.render('components/SplitFastPath.tsx', 'FastPathSaveProblem', { ...props, kind: 'failed', retrying: true });
  assert.equal(byTestId(busy, 'fast-path-retry').props.disabled, true, 'Try again cannot fire twice');
});

test('Saved: "Keep them as a group" only for one-off ledgers, never for a direct ledger', () => {
  const h = harness({ dark: true });
  const base = { message: 'Saved · Asha and Dev owe you ₹300 each', autoName: 'Asha, Dev', onKeep: async () => {}, onDismiss: noop };
  const direct = h.render('components/SplitFastPath.tsx', 'FastPathSavedNotice', { ...base, ledgerKind: 'direct', message: 'Saved · Asha owes you ₹300' });
  assert.match(text(byTestId(direct, 'fast-path-saved-message')), /Asha owes you ₹300/);
  assert.equal(byTestId(direct, 'fast-path-keep-group'), undefined);
  assert.equal(byTestId(direct, 'fast-path-keep-form'), undefined);
  assert.deepEqual(unlabelledControls(direct), []);

  const oneoff = h.render('components/SplitFastPath.tsx', 'FastPathSavedNotice', { ...base, ledgerKind: 'oneoff' });
  const keep = byTestId(oneoff, 'fast-path-keep-group');
  assert.equal(text(keep), 'Keep them as a group');
  assert.deepEqual(unlabelledControls(oneoff), []);
  keep.props.onPress();
  const form = h.render('components/SplitFastPath.tsx', 'FastPathSavedNotice', { ...base, ledgerKind: 'oneoff' });
  assert.equal(byTestId(form, 'fast-path-keep-name').props.value, 'Asha, Dev', 'prefilled with the auto name');
  assert.deepEqual(unlabelledControls(form), []);
});

test('Who\'s in: typing a second same-name person shows the inline block', () => {
  const directoryOptions = [];
  const h = harness({ extraOverrides: { '../hooks/useBillSplit': { useBillSplitPeople: (options) => { directoryOptions.push(options); return { data: known }; } } } });
  const props = { viewerUserId: 'me', defaultCurrency: 'INR', storage: {}, openLedger: noop, createExpense: noop, onClose: noop, onSaved: noop, onPickGroup: noop };
  const render = () => h.render('screens/SplitFastPathScreen.tsx', 'SplitFastPathScreen', props);
  let tree = render();
  // Known people can be picked; the viewer is never listed.
  assert.ok(byTestId(tree, 'fast-path-known-u:dev'));
  assert.ok(byTestId(tree, 'fast-path-known-p:p-meera'));
  assert.equal(byTestId(tree, 'fast-path-known-u:me'), undefined);
  assert.deepEqual(directoryOptions[0], { withAccounts: true }, 'the fast path asks for account ids');
  byTestId(tree, 'fast-path-search').props.onChangeText('Asha');
  tree = render();
  byTestId(tree, 'fast-path-add-typed').props.onPress();
  tree = render();
  assert.ok(byTestId(tree, 'fast-path-chip-t:1'));
  byTestId(tree, 'fast-path-search').props.onChangeText('  asha ');
  tree = render();
  // Blocked while typing: the message sits right under the field and Add cannot be pressed.
  const block = byTestId(tree, 'fast-path-same-name');
  assert.equal(text(block), 'You already have someone called Asha with no email or phone. Add a last initial, like Asha K., or add their email or phone.');
  assert.equal(block.props.accessibilityLiveRegion, 'polite', 'announced like other inline errors');
  const add = byTestId(tree, 'fast-path-add-typed');
  assert.equal(add.props.disabled, true);
  assert.deepEqual(add.props.accessibilityState, { disabled: true });
  assert.equal(add.props.onPress, undefined);
  assert.equal(byTestId(tree, 'fast-path-search').props.onSubmitEditing, undefined, 'Return does not add it either');
  assert.equal(byTestId(tree, 'fast-path-people-error'), undefined);
  assert.equal(nodes(tree).filter(n => /^fast-path-chip-t:/.test(n.props?.testID ?? '')).length, 1);
  const order = nodes(tree).map(n => n.props?.testID).filter(Boolean);
  assert.equal(order.indexOf('fast-path-same-name'), order.indexOf('fast-path-search') + 1, 'directly under the field');
  assert.ok(order.indexOf('fast-path-same-name') < order.indexOf('fast-path-add-typed'));
  // An email tells them apart: unblocked.
  byTestId(tree, 'fast-path-contact-toggle').props.onPress();
  tree = render();
  byTestId(tree, 'fast-path-email').props.onChangeText('asha2@example.com');
  tree = render();
  assert.equal(byTestId(tree, 'fast-path-same-name'), undefined);
  assert.equal(byTestId(tree, 'fast-path-add-typed').props.disabled, false);
});

test('same-name block copy: a typed name-only clash vs someone already in this bill', () => {
  const util = harness().load('utils/splitFastPath.ts');
  const typed = { key: 't:1', name: 'Asha', source: 'typed', email: null, phone: null };
  const meera = { key: 'p:p-meera', name: 'Meera', source: 'known', email: null, phone: null };
  assert.equal(util.typedPersonBlock([typed], { name: ' asha ' }),
    'You already have someone called Asha with no email or phone. Add a last initial, like Asha K., or add their email or phone.');
  assert.equal(util.typedPersonBlock([meera], { name: 'meera' }), 'Meera is already in this bill.');
  assert.equal(util.duplicatePersonError([typed], { name: 'Asha', source: 'known' }), 'Asha is already in this bill.');
  assert.equal(util.typedPersonBlock([{ ...typed, email: 'a@example.com' }], { name: 'Asha', email: 'A@example.com' }), 'Asha is already in this bill.');
  assert.equal(util.typedPersonBlock([typed], { name: 'Asha K.' }), null);
  assert.equal(util.typedPersonBlock([typed], { name: 'Asha', phone: 'not a phone' }), null, 'input that fails validation is not blocked live');
  assert.equal(util.typedPersonBlock([typed], { name: '   ' }), null);
});

test('Who\'s in: the same-name message from the screen shows under the field', () => {
  const h = harness();
  const tree = h.render('components/SplitFastPath.tsx', 'WhosInStep', whosInProps({
    others: [{ key: 'p:p-x', name: 'Ravi', source: 'known', email: null, phone: null }],
    knownPeople: [], search: 'Ravi', blocked: 'Ravi is already in this bill.',
  }));
  assert.equal(text(byTestId(tree, 'fast-path-same-name')), 'Ravi is already in this bill.');
  assert.equal(byTestId(tree, 'fast-path-add-typed').props.disabled, true);
});

for (const dark of [false, true]) {
  test(`colour (${dark ? 'dark' : 'light'}): people chips, avatars and tonal buttons never use the "you owe" tint`, () => {
    const h = harness({ dark });
    const c = h.theme.colors;
    const owe = new Set([c.secondary, c.secondaryContainer, c.onSecondaryContainer]);
    const usesOwe = tree => nodes(tree).flatMap(n => [
      flatten(n.props?.style).backgroundColor, flatten(n.props?.style).color, n.props?.color, n.props?.buttonColor, n.props?.textColor,
    ]).filter(value => owe.has(value));
    const who = h.render('components/SplitFastPath.tsx', 'WhosInStep', whosInProps({
      others: [asha, dev], search: 'Ravi',
      keptDraft: { clientRequestId: 'r1', title: 'Cab', detail: '₹600', people: 'with Asha' }, onResumeDraft: noop, onDiscardDraft: noop,
    }));
    const bill = h.render('components/SplitFastPath.tsx', 'BillStep', billProps());
    const failed = h.render('components/SplitFastPath.tsx', 'FastPathSaveProblem', {
      kind: 'failed', title: 'Dinner', amountLabel: '₹900', retrying: false, onRetry: noop, onPickGroup: noop, onClose: noop,
    });
    const list = h.render('components/SplitFastPath.tsx', 'WhosInStep', whosInProps({ others: [dev] }));
    for (const tree of [who, list, bill, failed]) assert.deepEqual(usesOwe(tree), []);
    // Chips: the primary tonal pair, as the expense form's selected split chips.
    for (const id of ['fast-path-chip-you', 'fast-path-chip-t:1']) {
      assert.equal(flatten(byTestId(who, id).props.style).backgroundColor, c.primaryContainer, id);
    }
    assert.equal(flatten(byTestId(bill, 'fast-path-between-me').props.style).backgroundColor, c.primaryContainer);
    // Known-people avatars: neutral, like other people avatars in the app.
    assert.equal(flatten(byTestId(list, 'fast-path-known-avatar-u:dev').props.style).backgroundColor, c.surfaceVariant);
    assert.equal(flatten(byTestId(list, 'fast-path-known-avatar-p:p-meera').props.style).backgroundColor, c.surfaceVariant);
    const retry = byTestId(who, 'fast-path-kept-draft-retry');
    assert.equal(retry.props.buttonColor, c.primaryContainer);
    assert.equal(retry.props.textColor, c.onPrimaryContainer);
  });
}

test('offline uses the neutral info banner; couldn\'t save keeps the error tone', () => {
  for (const dark of [false, true]) {
    const h = harness({ dark });
    const c = h.theme.colors;
    const props = { title: 'Dinner', amountLabel: '₹900', retrying: false, onRetry: noop, onPickGroup: noop, onClose: noop };
    const offline = byTestId(h.render('components/SplitFastPath.tsx', 'FastPathSaveProblem', { ...props, kind: 'offline' }), 'fast-path-problem-card');
    assert.equal(flatten(offline.props.style).backgroundColor, c.surfaceVariant, 'same token as the Activity refresh banner');
    assert.equal(flatten(offline.props.style).borderRadius, 16);
    assert.equal(offline.props.accessibilityRole, undefined, 'not announced as an alert');
    assert.equal(offline.props.accessibilityLiveRegion, 'polite');
    const errorTones = new Set([c.error, c.errorContainer, c.onErrorContainer]);
    for (const n of nodes(offline)) {
      for (const value of [flatten(n.props?.style).backgroundColor, flatten(n.props?.style).color, n.props?.color]) {
        assert.ok(!errorTones.has(value), `offline uses no error colour (${n.type})`);
      }
    }
    const failed = byTestId(h.render('components/SplitFastPath.tsx', 'FastPathSaveProblem', { ...props, kind: 'failed' }), 'fast-path-problem-card');
    assert.equal(flatten(failed.props.style).backgroundColor, c.errorContainer);
    assert.equal(failed.props.accessibilityRole, 'alert');
  }
});

test('kept draft card and draft row show who is in', () => {
  const h = harness();
  const util = h.load('utils/splitFastPath.ts');
  const people = names => names.map(name => ({ name }));
  assert.equal(util.fastPathPeopleLabel(people(['Asha'])), 'with Asha');
  assert.equal(util.fastPathPeopleLabel(people(['Asha', 'Dev'])), 'with Asha and Dev');
  assert.equal(util.fastPathPeopleLabel(people(['Asha', 'Dev', 'Kabir'])), 'with Asha, Dev and Kabir');
  assert.equal(util.fastPathPeopleLabel(people(['Asha', 'Dev', 'Kabir', 'Bob'])), 'with Asha, Dev and 2 more');
  assert.equal(util.fastPathPeopleLabel([]), '');
  const tree = h.render('components/SplitFastPath.tsx', 'WhosInStep', whosInProps({
    keptDraft: { clientRequestId: 'r1', title: 'Movie tickets', detail: '₹400', people: 'with Asha' }, onResumeDraft: noop, onDiscardDraft: noop,
  }));
  assert.equal(text(byTestId(tree, 'fast-path-kept-draft')).split('Try again')[0], 'Not saved yetMovie tickets · ₹400 · with Asha');
  const screen = readFileSync(path.join(__dirname, '..', 'screens', 'SplitFastPathScreen.tsx'), 'utf8');
  assert.match(screen, /people: fastPathPeopleLabel\(draft\.others\)/);
  assert.match(screen, /people=\{fastPathPeopleLabel\(problem\.draft\.others\)\}/);
});

test('The bill focuses Amount on arrival (number keypad), but not on the solo guard', () => {
  const h = harness();
  const amount = byTestId(h.render('components/SplitFastPath.tsx', 'BillStep', billProps()), 'fast-path-amount');
  assert.equal(amount.props.autoFocus, true);
  assert.equal(amount.props.keyboardType, 'decimal-pad');
  const solo = byTestId(h.render('components/SplitFastPath.tsx', 'BillStep', billProps({ others: [] })), 'fast-path-amount');
  assert.equal(solo.props.autoFocus, false);
});

test('Saved notice with "Keep them as a group" has no timer: it stays until dismissed', () => {
  const src = readFileSync(path.join(__dirname, 'SplitFastPath.tsx'), 'utf8');
  const notice = src.slice(src.indexOf('export function FastPathSavedNotice'), src.indexOf('const styles = StyleSheet.create'));
  assert.doesNotMatch(notice, /setTimeout|setInterval|useEffect/, 'no auto-hide');
  const app = readFileSync(path.join(__dirname, '..', 'App.tsx'), 'utf8');
  // Only Dismiss, or opening Split again, clears it.
  assert.equal([...app.matchAll(/setFastPathSaved\(null\)/g)].length, 2);
  assert.match(app, /onDismiss=\{\(\) => setFastPathSaved\(null\)\}/);
  let dismissed = 0;
  const tree = harness().render('components/SplitFastPath.tsx', 'FastPathSavedNotice', {
    message: 'Saved · Asha and Dev owe you ₹300 each', ledgerKind: 'oneoff', autoName: 'Asha, Dev', onKeep: async () => {}, onDismiss: () => { dismissed += 1; },
  });
  assert.ok(byTestId(tree, 'fast-path-keep-group'));
  byTestId(tree, 'fast-path-saved-dismiss').props.onPress();
  assert.equal(dismissed, 1);
});

test('Who\'s in → The bill with nobody else lands on the solo guard, Add who shared it goes back', () => {
  const h = harness();
  const props = { viewerUserId: 'me', defaultCurrency: 'EUR', storage: {}, openLedger: noop, createExpense: noop, onClose: noop, onSaved: noop, onPickGroup: noop };
  const render = () => h.render('screens/SplitFastPathScreen.tsx', 'SplitFastPathScreen', props);
  let tree = render();
  byTestId(tree, 'fast-path-next').props.onPress();
  tree = render();
  assert.ok(byTestId(tree, 'fast-path-solo-notice'));
  assert.match(text(byTestId(tree, 'fast-path-currency')), /EUR/, 'currency defaults like the expense form');
  byTestId(tree, 'fast-path-save').props.onPress();
  tree = render();
  assert.ok(byTestId(tree, 'fast-path-whos-in'));
});

test('known people: only the fast path asks the directory for account ids; the old request is unchanged', () => {
  const h = harness({ extraOverrides: {
    '@tanstack/react-query': { useQuery: options => options },
    '../contexts/AuthContext': { useAuth: () => ({ user: { id: 'me' } }) },
    '../supabase': { supabase: {} },
    '../utils/api': { fetchWithAuth: async () => ({}) },
  } });
  const hook = h.load('hooks/useBillSplit.ts');
  assert.equal(hook.billSplitPeoplePath(false), '/participants?directory=true');
  assert.equal(hook.billSplitPeoplePath(true), '/participants?directory=true&with_accounts=1');
  assert.deepEqual(hook.useBillSplitPeople().queryKey, ['bill-split-known-people', 'me'], 'old Split once flow keeps its request and cache');
  assert.deepEqual(hook.useBillSplitPeople({ withAccounts: true }).queryKey, ['bill-split-known-people', 'me', 'with-accounts']);
});

// --- Flag off: Split still opens the old expense form -----------------------

function appSource() {
  const file = path.join(__dirname, '..', 'App.tsx');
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

function declaration(source, name) {
  let found = null;
  (function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) found = node;
    ts.forEachChild(node, visit);
  })(source);
  assert.ok(found, name);
  return found;
}

test('flag off: Split opens the old expense form, the fast path needs people_home AND split_fast_path', () => {
  const source = appSource();
  const text = source.getFullText();
  assert.match(text, /const splitFastPath = useRemoteFlag\("split_fast_path"\);/);
  assert.match(text, /useState<"form" \| "fast">\("form"\)/, 'the form is the default');
  const open = declaration(source, 'openGlobalExpense').getText(source);
  assert.match(open, /setGlobalExpenseMode\(peopleHome && splitFastPath \? "fast" : "form"\)/);
  // No other way into "fast": every other mode change goes back to the form.
  const modeSets = [...text.matchAll(/setGlobalExpenseMode\((.*?)\);/g)].map(m => m[1]);
  assert.deepEqual(modeSets.filter(arg => arg !== '"form"'), ['peopleHome && splitFastPath ? "fast" : "form"']);

  const form = declaration(source, 'peopleShellExpenseForm');
  const formText = form.getText(source);
  assert.match(formText, /globalExpenseMode === "fast" && currentUserId \? \(\s*<SplitFastPathScreen/);
  // The old form keeps its props; the carried draft is only set by the fast path.
  assert.match(formText, /<TransactionFormScreen\s+onSave=\{handleSaveGlobalTransaction\}[\s\S]*onDismiss=\{closeGlobalExpense\}\s+initialDraft=\{fastPathFallback \?\? undefined\}\s*\/>/);
  assert.equal((text.match(/setFastPathFallback\(prefill\)/g) || []).length, 1);
  assert.ok(formText.includes('setFastPathFallback(prefill)'));

  // New screens appear only in the expense form helper or behind people_home.
  const uses = [];
  (function visit(node) {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node))
      && ['SplitFastPathScreen', 'FastPathSavedNotice'].includes(node.tagName.getText(source))) uses.push(node);
    ts.forEachChild(node, visit);
  })(source);
  assert.equal(uses.length, 2);
  for (const use of uses) {
    let inForm = false;
    for (let current = use; current; current = current.parent) if (current === form) inForm = true;
    assert.ok(inForm || guardedByFlag(use, source), use.tagName.getText(source));
  }
});

test('flag off: the expense form ignores a missing initialDraft', () => {
  const file = path.join(__dirname, '..', 'screens', 'TransactionFormScreen.tsx');
  const text = readFileSync(file, 'utf8');
  assert.match(text, /setDescription\(carried\?\.description \?\? ""\);/);
  assert.match(text, /setAmount\(carried\?\.amount \?\? ""\);/);
  assert.match(text, /setCurrency\(carried\?\.currency \|\| effectiveDefaultCurrency\);/);
});

test('Pick a group instead: the form sends the draft id, and the app saves through the idempotent fallback', () => {
  const formFile = path.join(__dirname, '..', 'screens', 'TransactionFormScreen.tsx');
  const formTextSrc = readFileSync(formFile, 'utf8');
  // Only a new bill carried from the fast path sends a client_request_id.
  assert.match(formTextSrc, /!transaction && initialDraftRef\.current\?\.clientRequestId\s*\?\s*\{ client_request_id: initialDraftRef\.current\.clientRequestId \}\s*:\s*\{\}/);
  const source = appSource();
  const save = declaration(source, 'handleSaveGlobalTransaction').getText(source);
  // Flag off (no fallback draft): the same single create as before.
  assert.match(save, /if \(!fastPathFallback\) \{\s*const saved = await createTx\.mutate\(payload\);/);
  assert.match(save, /saveFastPathFallback\(\s*payload,\s*fastPathFallback\.clientRequestId,/);
  const close = declaration(source, 'closeGlobalExpense').getText(source);
  assert.match(close, /handleFastPathSaved\(alreadySaved\)/);
});

test('sign-out clears the kept Split drafts with the rest of the saved data', () => {
  const text = appSource().getFullText();
  assert.match(text, /void clearSavedGroupMoney\(previousUserId, AsyncStorage\);\s*\/\/[^\n]*\n\s*void clearAllFastPathDrafts\(AsyncStorage\)\.catch\(\(\) => \{\}\);/);
});
