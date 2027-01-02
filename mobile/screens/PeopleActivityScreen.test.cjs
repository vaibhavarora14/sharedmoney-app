const assert = require('node:assert/strict');
const { readFileSync, existsSync, statSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');

// Activity across groups (redesign slice 6). Real components
// run with native views as opaque strings; our own function components expand.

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

function harness({ rerender = false, platform = 'android', width = 393, fontScale = 1, dark = false, overrides: extra = {} } = {}) {
  let stateIndex = 0;
  const state = [];
  const refs = [];
  let refIndex = 0;
  let effects = [];
  const paper = Object.fromEntries(['Button', 'Icon', 'Text'].map(key => [key, key]));
  Object.assign(paper, {
    MD3LightTheme: { dark: false, colors: {} },
    MD3DarkTheme: { dark: true, colors: {} },
    configureFonts: () => ({}),
    Appbar: { Header: 'Appbar.Header', Content: 'Appbar.Content' },
    Menu: Object.assign(({ anchor, visible, children }) => React.createElement('Menu', null, anchor, visible && children), { Item: 'Menu.Item' }),
  });
  const overrides = {
    '../components/PersonAvatar': { PersonAvatar: 'PersonAvatar' },
    '../components/SafetyActionModal': { SafetyActionModal: 'SafetyActionModal' },
    '../hooks/useModeration': { useModeration: () => ({}) },
    '../components/FloatingNavBar': { floatingNavListClearance: () => 100 },
    '../contexts/AuthContext': { useAuth: () => ({ user: { id: 'me' } }) },
    '../hooks/useMyActivity': { useMyActivity: () => { throw new Error('stub useMyActivity per test'); } },
    ...extra,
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
      if (id === 'react') return { ...React, useEffect: fn => effects.push(fn), useMemo: fn => fn(), useRef: v => rerender ? (refs[refIndex++] ??= { current: v }) : { current: v }, useState: initial => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      }};
      if (id === 'react-native') return {
        Alert: { alert() {} },
        View: 'View', Pressable: 'Pressable', RefreshControl: 'RefreshControl', FlatList: 'FlatList', ActivityIndicator: 'ActivityIndicator',
        Platform: { OS: platform, select: o => o.default },
        useWindowDimensions: () => ({ width, height: 800, fontScale }),
        StyleSheet: { create: x => x, flatten, hairlineWidth: 1 },
      };
      if (id === 'react-native-paper') return paper;
      if (id in overrides && overrides[id] !== undefined) return overrides[id];
      if (id.startsWith('.')) {
        const resolved = path.resolve(path.dirname(filename), id);
        const hit = [resolved, `${resolved}.tsx`, `${resolved}.ts`].find(c => existsSync(c) && statSync(c).isFile());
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
    expand,
    flushEffects() { effects.forEach(fn => fn()); },
    render(name, props) {
      stateIndex = refIndex = 0;
      effects = [];
      return expand(React.createElement(load(path.join(__dirname, 'PeopleActivityScreen.tsx'))[name], props));
    },
  };
}

// Local times on Thu 17 Dec 2026 sent as zone-less UTC, the way the API does.
const NOW = new Date(2026, 11, 17, 12, 0, 0);
const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString().replace('Z', '');
function activity(id, overrides = {}) {
  return {
    id,
    type: 'transaction_created',
    group_id: `g-${id}`,
    group_name: 'Goa trip',
    group_kind: 'standard',
    changed_by: { id: 'u-sam', email: 'sam@example.com', full_name: 'Sam Lee', avatar_url: null },
    changed_at: at(17, 9, 5),
    description: `₹300 - Bill ${id}`,
    details: { action: 'created', transaction: { description: `Bill ${id}`, amount: 300, currency: 'INR' } },
    payment: null,
    ...overrides,
  };
}
const ROWS = [
  activity('a1'),
  activity('a2', {
    type: 'settlement_created', group_id: 'g-direct', group_kind: 'direct', group_name: 'internal ledger', changed_at: at(17, 8),
    description: 'Bob paid Me ₹25,000 - Paid via UPI', details: { action: 'created' },
    payment: { from: { user_id: 'u-bob', name: 'Bob' }, to: { user_id: 'me', name: 'Me' }, amount: 25000, currency: 'INR', method: 'UPI' },
  }),
  activity('a3', { type: 'transaction_updated', transaction_id: 3, group_name: 'Flat 4B', changed_at: at(16, 20) }),
  activity('a4', { type: 'transaction_deleted', changed_at: at(15, 10), changed_by: { id: 'me', email: 'me@example.com', full_name: 'Me' } }),
];

function viewProps(overrides = {}) {
  const calls = [];
  const record = name => (...args) => calls.push([name, ...args]);
  return {
    calls,
    props: {
      kind: 'all',
      onKindChange: record('kind'),
      activities: ROWS,
      currentUserId: 'me',
      loading: false,
      loadFailed: false,
      refreshFailed: false,
      refreshing: false,
      loadingMore: false,
      loadMoreFailed: false,
      hasMore: false,
      onRefresh: record('refresh'),
      onRetry: record('retry'),
      onLoadMore: record('more'),
      onOpenActivity: record('open'),
      onSplitPress: record('split'),
      now: NOW,
      ...overrides,
    },
  };
}

// FlatList is opaque: expand its header, empty, footer and every rendered item.
function list(app, tree) {
  const flat = nodes(tree).find(n => n.type === 'FlatList');
  assert.ok(flat, 'renders a FlatList');
  const items = flat.props.data.map((item, index) => app.expand(flat.props.renderItem({ item, index })));
  const header = app.expand(flat.props.ListHeaderComponent);
  const empty = flat.props.ListEmptyComponent ? app.expand(flat.props.ListEmptyComponent) : null;
  const footer = app.expand(flat.props.ListFooterComponent);
  const all = { type: 'View', props: { children: [header, ...(flat.props.data.length ? items : [empty]), footer] } };
  return { flat, items, header, empty, footer, all };
}

test('chips: All · Bills · Payments as tabs, selection announced, 44 pt, server-side filter', () => {
  const app = harness();
  const { props, calls } = viewProps({ kind: 'bills' });
  const { header } = list(app, app.render('PeopleActivityView', props));
  assert.equal(byTestId(header, 'activity-chips').props.accessibilityRole, 'tablist');
  for (const [kind, label] of [['all', 'All'], ['bills', 'Bills'], ['payments', 'Payments']]) {
    const chip = byTestId(header, `activity-chip-${kind}`);
    assert.equal(chip.props.accessibilityRole, 'tab');
    assert.equal(chip.props.accessibilityState.selected, kind === 'bills');
    assert.equal(chip.props.accessibilityLabel, kind === 'bills' ? `${label}, selected` : label);
    assert.equal(text(chip), label);
    assert.ok(flatten(chip.props.style).minHeight >= 44, `${kind} chip is a 44 pt target`);
    chip.props.onPress();
  }
  // Tapping the selected chip does nothing; the others ask for that kind.
  assert.deepEqual(calls, [['kind', 'all'], ['kind', 'payments']]);
});

test('rows: date headers, avatar badge, actor title and "Group · time", tap opens the group', () => {
  const app = harness();
  const { props, calls } = viewProps();
  const { items, flat } = list(app, app.render('PeopleActivityView', props));
  const headers = flat.props.data.filter(e => e.kind === 'header').map(e => e.title);
  assert.deepEqual(headers, ['Today', 'Yesterday', 'Tue 15 Dec']);
  assert.equal(items[0].props.accessibilityRole, 'header');
  const all = { type: 'View', props: { children: items } };

  assert.equal(text(byTestId(all, 'activity-title-a1')), 'Sam Lee added Bill a1\u00a0·\u00a0₹300');
  assert.equal(text(byTestId(all, 'activity-title-a2')), 'Bob paid you ₹25,000');
  assert.equal(text(byTestId(all, 'activity-title-a3')), 'Sam Lee edited Bill a3\u00a0·\u00a0₹300');
  assert.equal(text(byTestId(all, 'activity-title-a4')), 'You deleted Bill a4\u00a0·\u00a0₹300');
  assert.doesNotMatch(text(all), / - /, 'no " - " joined descriptions');
  assert.equal(text(byTestId(all, 'activity-subtitle-a1')), 'Goa trip · 9:05 AM');
  assert.ok(byTestId(all, 'activity-badge-a1-bill'));
  assert.ok(byTestId(all, 'activity-badge-a2-payment'));
  assert.ok(byTestId(all, 'activity-badge-a3-edit'));
  assert.ok(byTestId(all, 'activity-badge-a4-delete'));
  // Direct ledgers never show their internal name.
  assert.equal(text(byTestId(all, 'activity-subtitle-a2')), 'UPI · Direct · 8:00 AM');
  assert.doesNotMatch(JSON.stringify(flat.props.data.length) + text(all), /internal ledger/);

  const row = byTestId(all, 'activity-row-a1');
  assert.equal(row.props.accessibilityRole, 'button');
  assert.equal(row.props.accessibilityLabel, 'Bill: Sam Lee added Bill a1, ₹300. Group Goa trip. Today at 9:05 AM');
  assert.match(byTestId(all, 'activity-row-a4').props.accessibilityLabel, /^Deleted: You deleted /);
  assert.ok(flatten(row.props.style({ pressed: false })).minHeight >= 44);
  row.props.onPress();
  assert.equal(calls[0][0], 'open');
  assert.equal(calls[0][1].group_id, 'g-a1');
  // The amount sits in the title ("… · ₹300"); the right side stays free for a later "you owe".
  assert.equal(nodes(all).some(n => /amount/i.test(n.props?.testID ?? '')), false);
});

test('loading is announced; empty All offers Split, filtered empty says what is missing', () => {
  const app = harness();
  let { props } = viewProps({ activities: [], loading: true });
  let view = list(app, app.render('PeopleActivityView', props));
  const loading = byTestId(view.empty, 'activity-loading');
  assert.equal(loading.props.accessibilityLabel, 'Loading activity');
  assert.equal(loading.props.accessibilityLiveRegion, 'polite');

  const empty = viewProps({ activities: [] });
  view = list(app, app.render('PeopleActivityView', empty.props));
  assert.match(text(view.empty), /No activity yet/);
  byTestId(view.empty, 'activity-empty-split').props.onPress();
  assert.deepEqual(empty.calls, [['split']]);
  assert.equal(byTestId(view.footer, 'activity-end'), undefined, 'no end-of-list line on an empty feed');

  // Nothing at all to filter: no chips.
  assert.equal(byTestId(view.header, 'activity-chips'), undefined);

  for (const [kind, title, split] of [['bills', 'No bills yet', true], ['payments', 'No payments yet', false]]) {
    const model = viewProps({ activities: [], kind });
    view = list(app, app.render('PeopleActivityView', model.props));
    assert.match(text(view.empty), new RegExp(title));
    // Filtered views keep the chips so the user can go back to All.
    assert.ok(byTestId(view.header, 'activity-chips'), `${kind} keeps the chips`);
    const button = byTestId(view.empty, 'activity-empty-split');
    assert.equal(!!button, split, `${kind} ${split ? 'offers' : 'does not offer'} Split a bill`);
    if (button) {
      button.props.onPress();
      assert.deepEqual(model.calls, [['split']]);
    }
  }
  // Loading and error on All keep the chips (the feed may not be empty).
  for (const state of [{ loading: true }, { loadFailed: true }]) {
    ({ props } = viewProps({ activities: [], ...state }));
    view = list(app, app.render('PeopleActivityView', props));
    assert.ok(byTestId(view.header, 'activity-chips'));
  }
});

test('ListEmptyComponent is a View element, not a fragment (FlatList clones it with onLayout)', () => {
  const app = harness();
  for (const state of [{ loading: true }, { loadFailed: true }, {}]) {
    const { props } = viewProps({ activities: [], ...state });
    const flat = nodes(app.render('PeopleActivityView', props)).find(n => n.type === 'FlatList');
    const empty = flat.props.ListEmptyComponent;
    assert.ok(React.isValidElement(empty));
    assert.notEqual(empty.type, React.Fragment);
    assert.equal(empty.type, 'View');
  }
});

test('first-load error offers Try again; a failed refresh keeps the rows with a Retry banner', () => {
  const app = harness();
  const failed = viewProps({ activities: [], loadFailed: true });
  let view = list(app, app.render('PeopleActivityView', failed.props));
  assert.match(text(view.empty), /Couldn’t load activity/);
  byTestId(view.empty, 'activity-load-retry').props.onPress();
  assert.deepEqual(failed.calls, [['retry']]);

  const stale = viewProps({ refreshFailed: true });
  view = list(app, app.render('PeopleActivityView', stale.props));
  const banner = byTestId(view.header, 'activity-refresh-error');
  assert.equal(text(banner), 'Couldn’t refreshTry again', 'one compact line plus Try again');
  assert.equal(flatten(banner.props.style).backgroundColor, app.theme.colors.surfaceVariant, 'neutral, not the "you owe" red');
  assert.equal(view.items.length, 7, 'rows stay on screen');
  byTestId(view.header, 'activity-refresh-retry').props.onPress();
  assert.deepEqual(stale.calls, [['retry']]);

  // Without rows the banner is not shown (the full-screen error covers it).
  const none = viewProps({ refreshFailed: true, activities: [], loadFailed: true });
  view = list(app, app.render('PeopleActivityView', none.props));
  assert.equal(byTestId(view.header, 'activity-refresh-error'), undefined);
});

test('paging: end reached loads more only when there is more; footer shows loading, retry and the end', () => {
  const app = harness();
  let model = viewProps({ hasMore: true });
  let view = list(app, app.render('PeopleActivityView', model.props));
  view.flat.props.onEndReached();
  assert.deepEqual(model.calls, [['more']]);

  model = viewProps({ hasMore: true, loadingMore: true });
  view = list(app, app.render('PeopleActivityView', model.props));
  view.flat.props.onEndReached();
  assert.deepEqual(model.calls, []);
  assert.ok(byTestId(view.footer, 'activity-loading-more'));

  model = viewProps({ hasMore: true, loadMoreFailed: true });
  view = list(app, app.render('PeopleActivityView', model.props));
  view.flat.props.onEndReached();
  assert.deepEqual(model.calls, [], 'a failed page waits for an explicit retry');
  byTestId(view.footer, 'activity-load-more-retry').props.onPress();
  assert.deepEqual(model.calls, [['more']]);

  model = viewProps({ hasMore: false });
  view = list(app, app.render('PeopleActivityView', model.props));
  view.flat.props.onEndReached();
  assert.deepEqual(model.calls, []);
  assert.match(text(byTestId(view.footer, 'activity-end')), /That’s everything/);
  assert.equal(flatten(byTestId(view.footer, 'activity-list-clearance').props.style).height, 100);
});

test('pull to refresh and scroll position are reported', () => {
  const app = harness();
  const offsets = [];
  const model = viewProps({ refreshing: true, onScrollOffsetChange: y => offsets.push(y) });
  const view = list(app, app.render('PeopleActivityView', model.props));
  const refresh = view.flat.props.refreshControl;
  assert.equal(refresh.props.refreshing, true);
  refresh.props.onRefresh();
  assert.deepEqual(model.calls, [['refresh']]);
  view.flat.props.onScroll({ nativeEvent: { contentOffset: { y: 240 },
    layoutMeasurement: { height: 748 }, contentSize: { height: 1200 } } });
  assert.deepEqual(offsets, [240]);
});

test('Android Back restores the final drag or momentum position, including the top', () => {
  const event = y => ({ nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 748 }, contentSize: { height: 1700 } } });
  for (const [sample, drag, momentum, expected] of [
    [10, 15.25, undefined, 15.25],
    [10, 15.25, 18.5, 18.5],
    [6, 0, undefined, 0],
    [6, 3, 0, 0],
    [undefined, undefined, undefined, 0],
  ]) {
    const app = harness({ platform: 'android' });
    let saved = 0;
    const mount = () => {
      const { props } = viewProps({ kind: 'bills', initialScrollOffset: saved, onScrollOffsetChange: y => { saved = y; } });
      return byTestId(app.render('PeopleActivityView', props), 'activity-list').props;
    };
    const before = mount();
    if (sample !== undefined) before.onScroll(event(sample));
    if (drag !== undefined) before.onScrollEndDrag(event(drag));
    if (momentum !== undefined) before.onMomentumScrollEnd(event(momentum));
    assert.equal(saved, expected);
    for (let visit = 0; visit < 2; visit++) {
      const back = mount();
      const commands = [];
      back.ref.current = { scrollToOffset: command => commands.push(command) };
      if (expected) {
        back.onScroll(event(0)); // Remount sample before layout.
        back.onContentSizeChange(390, 1700);
        back.onLayout({ nativeEvent: { layout: { height: 748 } } });
        back.onContentSizeChange(390, 1750);
      }
      app.flushEffects();
      assert.equal(saved, expected);
      assert.deepEqual(commands, expected ? [{ offset: expected, animated: false }] : []);
    }
  }
});

test('Android ignores a retired filter and lets a new drag cancel a pending restore', () => {
  const app = harness({ platform: 'android' });
  const offsets = [];
  const { props, calls } = viewProps({ kind: 'bills', hasMore: true, initialScrollOffset: 120,
    onScrollOffsetChange: y => offsets.push(y) });
  const { flat, header } = list(app, app.render('PeopleActivityView', props));
  const commands = [];
  const view = flat.props;
  view.ref.current = { scrollToOffset: v => commands.push(v) };
  const event = y => ({ nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 748 }, contentSize: { height: 1000 } } });
  view.onScrollBeginDrag();
  view.onScrollEndDrag(event(8));
  view.onLayout({ nativeEvent: { layout: { height: 748 } } });
  view.onContentSizeChange(390, 1000);
  view.onEndReached();
  byTestId(header, 'activity-chip-payments').props.onPress();
  view.onScroll(event(19));
  view.onScrollEndDrag(event(20));
  view.onMomentumScrollEnd(event(21));
  view.onEndReached();
  app.flushEffects();
  assert.deepEqual(calls, [['more'], ['kind', 'payments']]);
  assert.deepEqual(commands, []);
  assert.deepEqual(offsets, [8]);
});

test('Android waits for rows after retry and clamps a shorter feed without a second jump', () => {
  const app = harness({ platform: 'android', rerender: true });
  const { props, calls } = viewProps({ kind: 'bills', initialScrollOffset: 300 });
  const render = state => list(app, app.render('PeopleActivityView', { ...props, ...state }));
  const commands = [];
  const failed = render({ activities: [], loadFailed: true });
  const flat = failed.flat.props;
  flat.ref.current = { scrollToOffset: v => commands.push(v) };
  flat.onLayout({ nativeEvent: { layout: { height: 748 } } });
  flat.onContentSizeChange(390, 800);
  byTestId(failed.empty, 'activity-load-retry').props.onPress();
  assert.deepEqual(calls, [['retry']]);
  const empty = render({ activities: [] });
  assert.match(text(empty.empty), /No bills yet/);
  empty.flat.props.onContentSizeChange(390, 850);
  app.flushEffects();
  assert.deepEqual(commands, []);
  const ready = render({ activities: ROWS.slice(0, 2) });
  ready.flat.props.onContentSizeChange(390, 820);
  ready.flat.props.onContentSizeChange(390, 1200);
  assert.deepEqual(commands, [{ offset: 72, animated: false }]);
});

test('web keeps its one-shot Activity restore and existing scroll sampling', () => {
  const app = harness({ platform: 'web' });
  const offsets = [];
  const { props } = viewProps({ initialScrollOffset: 130, onScrollOffsetChange: y => offsets.push(y) });
  const flat = byTestId(app.render('PeopleActivityView', props), 'activity-list').props;
  const commands = [];
  flat.ref.current = { scrollToOffset: command => commands.push(command) };
  app.flushEffects();
  app.flushEffects();
  assert.deepEqual(commands, [{ offset: 130, animated: false }]);
  assert.equal(flat.onScrollEndDrag, undefined);
  assert.equal(flat.onMomentumScrollEnd, undefined);
  flat.onScroll({ nativeEvent: { contentOffset: { y: 70 } } });
  assert.deepEqual(offsets, [70]);
});

test('iOS saves final drag and momentum positions and ignores retired filter events', () => {
  const app = harness({ platform: 'ios' });
  const offsets = [];
  const model = viewProps({ kind: 'bills', hasMore: true, onScrollOffsetChange: y => offsets.push(y) });
  const { flat, header } = list(app, app.render('PeopleActivityView', model.props));
  const event = y => ({ nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 748 }, contentSize: { height: 1000 } } });
  flat.props.onScroll(event(25));
  flat.props.onScrollEndDrag(event(64 / 3));
  assert.equal(offsets.at(-1), 64 / 3);
  flat.props.onMomentumScrollEnd(event(179 / 3));
  assert.equal(offsets.at(-1), 179 / 3);
  flat.props.onScrollEndDrag(event(-12));
  flat.props.onMomentumScrollEnd(event(300));
  assert.deepEqual(offsets.slice(-2), [0, 252]);
  byTestId(header, 'activity-chip-payments').props.onPress();
  assert.deepEqual(model.calls, [['kind', 'payments']]);
  offsets.length = 0;
  flat.props.onScroll(event(20));
  flat.props.onScrollEndDrag(event(21));
  flat.props.onMomentumScrollEnd(event(22));
  flat.props.onEndReached();
  assert.deepEqual(model.calls, [['kind', 'payments']]);
  assert.deepEqual(offsets, []);
});

test('iOS restores once after measurement, clamps short feeds and yields to a drag', () => {
  function mount(activities, initialScrollOffset = 1800) {
    const app = harness({ platform: 'ios' });
    const { props } = viewProps({ activities, initialScrollOffset });
    const { flat } = list(app, app.render('PeopleActivityView', props));
    const commands = [];
    flat.props.ref.current = { scrollToOffset: options => commands.push(options) };
    flat.props.onLayout({ nativeEvent: { layout: { height: 748 } } });
    assert.deepEqual(commands, []);
    return { list: flat.props, commands };
  }
  const feed = Array.from({ length: 65 }, (_, i) => activity(String(i)));
  const deep = mount(feed);
  assert.equal(deep.list.initialNumToRender, undefined);
  deep.list.onContentSizeChange(390, 900);
  assert.deepEqual(deep.commands, []);
  deep.list.onContentSizeChange(390, 3000);
  deep.list.onContentSizeChange(390, 4000);
  assert.deepEqual(deep.commands, [{ offset: 1800, animated: false }]);
  const pages = mount(Array.from({ length: 500 }, (_, i) => activity(String(i))), 24000);
  assert.equal(pages.list.initialNumToRender, undefined);
  for (let height = 1500; height <= 27000; height += 1500) {
    pages.list.onContentSizeChange(390, height);
  }
  assert.deepEqual(pages.commands, [{ offset: 24000, animated: false }]);
  const shrunk = mount(feed, 24000);
  shrunk.list.onContentSizeChange(390, 5100);
  shrunk.list.onEndReached();
  shrunk.list.onContentSizeChange(390, 10000);
  assert.equal(shrunk.commands.at(-1).offset, 4352);
  const interrupted = mount(feed);
  interrupted.list.onScrollBeginDrag();
  interrupted.list.onContentSizeChange(390, 3000);
  assert.deepEqual(interrupted.commands, []);
  const short = mount(ROWS);
  short.list.onContentSizeChange(390, 900);
  assert.deepEqual(short.commands, [{ offset: 152, animated: false }]);
});

test('iOS remount uses the previously measured range only for the same cached pages', () => {
  const app = harness({ platform: 'ios' });
  const activities = Array.from({ length: 500 }, (_, i) => activity(String(i)));
  const pages = [{ activities }];
  const offsets = [];
  function mount(data, initialScrollOffset) {
    const { props } = viewProps({ activities, pages: data, initialScrollOffset,
      onScrollOffsetChange: offset => offsets.push(offset) });
    return byTestId(app.render('PeopleActivityView', props), 'activity-list').props;
  }
  const original = mount(pages, 0);
  original.onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 24000 },
    layoutMeasurement: { height: 748 }, contentSize: { height: 28000 } } });
  const back = mount(pages, offsets.at(-1));
  const commands = [];
  back.ref.current = { scrollToOffset: command => commands.push(command) };
  assert.equal(back.initialNumToRender, undefined);
  const height = flatten(back.contentContainerStyle).minHeight;
  assert.equal(height, 24748);
  back.onScroll({ nativeEvent: { contentOffset: { y: 0 } } });
  assert.deepEqual(offsets, [24000]);
  back.onContentSizeChange(390, height);
  back.onLayout({ nativeEvent: { layout: { height: 748 } } });
  back.onContentSizeChange(390, 30000);
  assert.deepEqual(commands, [{ offset: 24000, animated: false }]);
  // A replacement feed must use its own row bounds, never the old cached height.
  assert.equal(flatten(mount([...pages], 24000).contentContainerStyle).minHeight, 24800);
  assert.equal(flatten(mount(pages, 0).contentContainerStyle).minHeight, undefined);
});

test('iOS remount behind group stats uses already measured bounds once when uncovered', () => {
  const app = harness({ platform: 'ios', rerender: true });
  const activities = Array.from({ length: 65 }, (_, i) => activity(String(i)));
  const { props } = viewProps({ activities, pages: [{}], initialScrollOffset: 24000 });
  const render = covered => byTestId(app.render('PeopleActivityView', { ...props, covered }), 'activity-list').props;
  const hidden = render(true);
  const commands = [];
  hidden.ref.current = { scrollToOffset: command => commands.push(command) };
  hidden.onLayout({ nativeEvent: { layout: { height: 748 } } });
  hidden.onContentSizeChange(390, 5100);
  app.flushEffects();
  assert.deepEqual(commands, []);
  const visible = render(false);
  app.flushEffects();
  assert.deepEqual(commands, [{ offset: 4352, animated: false }]);
  visible.onContentSizeChange(390, 5200);
  assert.equal(commands.length, 1);
});

test('iOS recovery with structurally shared pages drops transient banner and footer height', () => {
  for (const transient of [{ refreshFailed: true }, { loadMoreFailed: true }, { loadingMore: true }]) {
    const app = harness({ platform: 'ios' });
    const pages = [{ activities: ROWS }];
    const render = overrides => {
      const { props } = viewProps({ pages, ...overrides });
      return byTestId(app.render('PeopleActivityView', props), 'activity-list').props;
    };
    render(transient).onScrollEndDrag({ nativeEvent: { contentOffset: { y: 200 },
      layoutMeasurement: { height: 748 }, contentSize: { height: 948 } } });
    const recovered = render({ initialScrollOffset: 200 });
    assert.ok(flatten(recovered.contentContainerStyle).minHeight <= ROWS.length * 76);
    const commands = [];
    recovered.ref.current = { scrollToOffset: command => commands.push(command) };
    recovered.onLayout({ nativeEvent: { layout: { height: 748 } } });
    recovered.onContentSizeChange(390, 848);
    assert.deepEqual(commands, [{ offset: 100, animated: false }]);
  }
});

test('iOS preserves measured date-header space near the bottom of an unchanged long feed', () => {
  const app = harness({ platform: 'ios' });
  const activities = Array.from({ length: 500 }, (_, i) =>
    activity(String(i), { changed_at: at(17 - Math.floor(i / 15), 9) }));
  const pages = [{ activities }];
  const render = initialScrollOffset => {
    const { props } = viewProps({ activities, pages, initialScrollOffset });
    return byTestId(app.render('PeopleActivityView', props), 'activity-list').props;
  };
  render(0).onMomentumScrollEnd({ nativeEvent: { contentOffset: { y: 38000 },
    layoutMeasurement: { height: 748 }, contentSize: { height: 40000 } } });
  const back = render(38000);
  const commands = [];
  back.ref.current = { scrollToOffset: command => commands.push(command) };
  back.onLayout({ nativeEvent: { layout: { height: 748 } } });
  back.onContentSizeChange(390, flatten(back.contentContainerStyle).minHeight);
  back.onContentSizeChange(390, 40000);
  assert.deepEqual(commands, [{ offset: 38000, animated: false }]);
});

test('320 px and largest text: titles and subtitles wrap, chips wrap, nothing is cut', () => {
  const app = harness({ width: 320, fontScale: 2 });
  const { props } = viewProps();
  const view = list(app, app.render('PeopleActivityView', props));
  const all = { type: 'View', props: { children: view.items } };
  assert.equal(byTestId(all, 'activity-title-a1').props.numberOfLines, undefined);
  assert.equal(byTestId(all, 'activity-subtitle-place-a1').props.numberOfLines, undefined);
  assert.equal(flatten(byTestId(all, 'activity-subtitle-a1').props.style).flexWrap, 'wrap', 'large text wraps the time under the group');
  assert.equal(flatten(byTestId(view.header, 'activity-chips').props.style).flexWrap, 'wrap');
  const body = nodes(all).find(n => n.props?.testID === 'activity-title-a1');
  assert.ok(body);
  // At default size the title still never truncates; only the subtitle keeps to one line.
  const normal = harness({ width: 320 });
  const small = list(normal, normal.render('PeopleActivityView', props));
  const rows = { type: 'View', props: { children: small.items } };
  assert.equal(byTestId(rows, 'activity-title-a1').props.numberOfLines, undefined);
  // Q2: the group name (and method) shrink with an ellipsis; the time is never cut.
  const place = byTestId(rows, 'activity-subtitle-place-a2');
  assert.equal(place.props.numberOfLines, 1);
  assert.equal(place.props.ellipsizeMode, 'tail');
  assert.equal(flatten(place.props.style).flexShrink, 1);
  const time = byTestId(rows, 'activity-subtitle-time-a2');
  assert.equal(time.props.numberOfLines, undefined);
  assert.equal(flatten(time.props.style).flexShrink, 0);
  assert.equal(text(time), ' · 8:00 AM');
  const subtitle = flatten(byTestId(rows, 'activity-subtitle-a2').props.style);
  assert.equal(subtitle.flexDirection, 'row');
  assert.notEqual(subtitle.flexWrap, 'wrap');
});

test('type badges: bills on a receipt, payments as in/out arrows with success / accent tints, others neutral', () => {
  for (const dark of [false, true]) {
    const app = harness({ dark });
    const c = app.theme.colors;
    const out = activity('p-out', { type: 'settlement_created', payment: { from: { user_id: 'me', name: 'Me' }, to: { user_id: 'u-bob', name: 'Bob' }, amount: 5, currency: 'USD', method: null } });
    const { props } = viewProps({ activities: [...ROWS, out] });
    const view = list(app, app.render('PeopleActivityView', props));
    const all = { type: 'View', props: { children: view.items } };
    const badge = (id, kind) => {
      const node = byTestId(all, `activity-badge-${id}-${kind}`);
      const icon = nodes(node).find(n => n.type === 'Icon');
      return { fill: flatten(node.props.style).backgroundColor, icon: icon.props.source, ink: icon.props.color };
    };
    assert.deepEqual(badge('a1', 'bill'), { fill: c.onSurfaceVariant, icon: 'receipt-text-outline', ink: c.surface });
    assert.deepEqual(badge('a2', 'payment'), { fill: c.tertiary, icon: 'arrow-bottom-left', ink: c.onTertiary });
    assert.deepEqual(badge('p-out', 'payment'), { fill: c.primary, icon: 'arrow-top-right', ink: c.onPrimary });
    assert.deepEqual(badge('a4', 'delete'), { fill: c.onSurfaceVariant, icon: 'delete-outline', ink: c.surface }, 'deletes stay neutral, never red');
    const other = activity('p-other', { type: 'settlement_created', payment: { from: { user_id: 'u-diana', name: 'Diana' }, to: { user_id: 'u-charlie', name: 'Charlie' }, amount: 5, currency: 'USD', method: null } });
    const otherView = list(app, app.render('PeopleActivityView', viewProps({ activities: [...ROWS, other] }).props));
    const otherNode = byTestId({ type: 'View', props: { children: otherView.items } }, 'activity-badge-p-other-payment');
    assert.equal(flatten(otherNode.props.style).backgroundColor, c.onSurfaceVariant, 'payments between other people stay neutral');
    assert.notEqual(badge('a1', 'bill').fill, badge('a2', 'payment').fill, 'bills and payments look different');
  }
});

test('dark theme: chips, rows and banner use the dark palette', () => {
  const app = harness({ dark: true });
  const { props } = viewProps({ refreshFailed: true });
  const view = list(app, app.render('PeopleActivityView', props));
  const selected = flatten(byTestId(view.header, 'activity-chip-all').props.style);
  assert.equal(selected.backgroundColor, app.theme.colors.onSurface);
  const label = nodes(byTestId(view.header, 'activity-chip-all')).find(n => n.type === 'Text');
  assert.equal(flatten(label.props.style).color, app.theme.colors.surface);
  const idle = flatten(byTestId(view.header, 'activity-chip-bills').props.style);
  assert.equal(idle.backgroundColor, app.theme.colors.surface);
  const container = nodes(app.render('PeopleActivityView', props)).find(n => n.props?.testID === 'people-activity');
  assert.equal(flatten(container.props.style).backgroundColor, app.theme.colors.background);
  const card = view.items.find(item => item.type === 'View' && byTestId(item, 'activity-row-a1'));
  assert.equal(flatten(card.props.style).backgroundColor, app.theme.colors.elevation.level2);
  assert.equal(flatten(byTestId(view.header, 'activity-refresh-error').props.style).backgroundColor, app.theme.colors.surfaceVariant);
});

function feed(overrides = {}) {
  return {
    activities: [], hasData: false, isLoading: false, isRefetching: false, isFetchingNextPage: false,
    hasNextPage: false, fetchNextPage: async () => {}, error: null, isRefetchError: false,
    isFetchNextPageError: false, refetch: async () => {}, ...overrides,
  };
}

test('iOS Activity behind its detail stays mounted, inert without fetching', () => {
  const seen = [];
  const calls = [];
  const activities = Array.from({ length: 500 }, (_, i) => activity(String(i), { changed_at: at(17 - Math.floor(i / 17), 9) }));
  const app = harness({ platform: 'ios', overrides: {
    '../hooks/useMyActivity': { useMyActivity: (kind, options) => {
      seen.push(options.enabled);
      return feed({ activities, hasNextPage: true, hasData: true,
        fetchNextPage: () => calls.push('page'), refetch: () => { calls.push('refresh'); return Promise.resolve(); } });
    } },
  }});
  const render = covered => app.render('PeopleActivityScreen', {
    kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
  });
  const before = render(false);
  const hidden = render(true);
  const feedNode = byTestId(hidden, 'people-activity');
  assert.equal(feedNode.props.pointerEvents, 'none');
  assert.equal(flatten(feedNode.props.style).opacity, 0);
  assert.notEqual(flatten(feedNode.props.style).display, 'none');
  const flat = byTestId(hidden, 'activity-list');
  assert.ok(flat.props.data.length > 500);
  assert.equal(flat.props.initialNumToRender, undefined);
  flat.props.onEndReached();
  flat.props.refreshControl.props.onRefresh();
  assert.deepEqual(calls, []);
  const after = render(false);
  assert.deepEqual(seen, [true, false, true]);
  assert.equal(byTestId(before, 'activity-list').key, flat.key);
  assert.equal(byTestId(after, 'activity-list').key, flat.key);
  assert.notEqual(byTestId(after, 'people-activity').props.pointerEvents, 'none');
});

test('screen: fetches for the chosen kind while shown and hands the tapped row to App', () => {
  const seen = [];
  const app = harness({ overrides: {
    '../hooks/useMyActivity': { useMyActivity: (kind, options) => { seen.push([kind, options]); return feed({ activities: ROWS, hasData: true, hasNextPage: true }); } },
  }});
  const opened = [];
  const tree = app.render('PeopleActivityScreen', {
    kind: 'payments', onKindChange: () => {}, onOpenActivity: row => opened.push(row.id),
  });
  assert.deepEqual(seen, [['payments', { enabled: true }]]);
  const view = list(app, tree);
  const all = { type: 'View', props: { children: view.items } };
  byTestId(all, 'activity-row-a3').props.onPress();
  assert.deepEqual(opened, ['a3']);
  assert.match(byTestId(all, 'activity-row-a3').props.accessibilityHint ?? '', /Opens the bill or payment/);
  assert.equal(view.flat.props.data.length, 7);
});

for (const platform of ['ios', 'android', 'web']) {
  test(`Activity destinations: ${platform} rows keep their label and hint only on native`, () => {
    const bill = { ...ROWS[0], details: { ...ROWS[0].details, transaction: { ...ROWS[0].details.transaction, id: 9 } } };
    const payment = { ...ROWS[1], details: { action: 'created', settlement: { id: 'old' } } };
    const app = harness({ platform });
    for (const [item, live] of [
      [{ ...bill, transaction_id: 9 }, true],
      [{ ...payment, settlement_id: 'old' }, true],
      [ROWS[3], false],
      [{ ...payment, type: 'settlement_deleted' }, false],
      [bill, false],
      [{ ...bill, type: 'transaction_updated', group_kind: 'oneoff' }, false],
      [payment, false],
      [{ ...payment, type: 'settlement_updated' }, false],
    ]) {
      const { props, calls } = viewProps({ activities: [item] });
      const { all } = list(app, app.render('PeopleActivityView', props));
      const row = byTestId(all, 'activity-row-' + item.id);
      const hint = live ? 'Opens the bill or payment' : 'Opens the group';
      assert.equal(row.props.accessibilityHint, platform === 'web' ? undefined : hint, item.type);
      assert.doesNotMatch(row.props.accessibilityLabel, /Opens the/);
      assert.doesNotMatch(text(all), /Opens the/);
      row.props.onPress();
      assert.deepEqual(calls, [['open', item]]);
    }
  });
}

test('the native hint follows the same target resolver as the App tap handler', () => {
  const app = harness({ overrides: {
    '../utils/activityOpenTarget': { activityOpenTarget: item => {
      assert.equal(item, ROWS[2]);
      return { kind: 'group', groupId: item.group_id };
    } },
  } });
  const { props } = viewProps({ activities: [ROWS[2]] });
  const { all } = list(app, app.render('PeopleActivityView', props));
  assert.equal(byTestId(all, 'activity-row-a3').props.accessibilityHint, 'Opens the group');
});

test('Activity moderates the event actor, even when someone else owns the bill or the payment is gone', async () => {
  const calls = [];
  const activities = [
    activity('edit', { type: 'transaction_updated', transaction_id: 123, details: { action: 'updated', transaction: { user_id: 'me' } } }),
    activity('gone', { type: 'settlement_deleted', details: { action: 'deleted' } }),
    activity('self', { changed_by: { id: 'me', email: '' } }),
    activity('unknown', { changed_by: null }),
  ];
  const app = harness({ width: 320, overrides: {
    '../hooks/useMyActivity': { useMyActivity: () => feed({ activities }) },
    '../hooks/useModeration': { useModeration: group => ({
      report: async target => calls.push(['report', group, target]),
      block: async target => calls.push(['block', group, target]),
    }) },
  }});
  const render = () => app.render('PeopleActivityScreen', { kind: 'all', onOpenActivity: () => assert.fail('opened the bill') });
  const rows = () => list(app, render()).all;
  assert.equal(byTestId(rows(), 'activity-safety-self'), undefined);
  assert.equal(byTestId(rows(), 'activity-safety-unknown'), undefined);
  for (const [id, action, title] of [['edit', 'report', 'Report this activity'], ['gone', 'block', 'Block Sam Lee everywhere']]) {
    const button = byTestId(rows(), 'activity-safety-' + id);
    assert.equal(button.props.accessibilityLabel, 'Safety options for Sam Lee');
    assert.ok(flatten(button.props.style).width >= 44 && flatten(button.props.style).height >= 44);
    button.props.onPress();
    nodes(rows()).find(n => n.props.title === title).props.onPress();
    const modal = nodes(render()).find(n => n.type === 'SafetyActionModal');
    assert.equal(modal.props.action, action);
    assert.deepEqual(calls, [], 'requires confirmation');
    if (action === 'report') await modal.props.onReport('spam', 'detail');
    else await modal.props.onBlock();
    assert.deepEqual(calls.pop(), [action, 'g-' + id, {
      targetUserId: 'u-sam', targetName: 'Sam Lee', contentType: 'activity', contentId: id,
      ...(action === 'report' ? { reason: 'spam', details: 'detail' } : {}),
    }]);
    assert.equal(nodes(render()).find(n => n.type === 'SafetyActionModal'), undefined);
  }
});

test('Activity hides event moderation from guests', () => {
  const app = harness({ overrides: {
    '../contexts/AuthContext': { useAuth: () => ({ user: { id: 'guest', is_anonymous: true } }) },
    '../hooks/useMyActivity': { useMyActivity: () => feed({ activities: ROWS }) },
  }});
  const tree = app.render('PeopleActivityScreen', { kind: 'all' });
  assert.equal(byTestId(list(app, tree).all, 'activity-safety-a1'), undefined);
});

test('screen: errors show the error state for members and guests; only a real empty response is empty', () => {
  const failing = feed({ error: new Error('Failed to fetch activity: 403') });
  const empty = feed({ hasData: true });
  for (const user of [{ id: 'me' }, { id: 'guest', is_anonymous: true }]) {
    for (const [state, expected, missing] of [[failing, 'activity-load-error', 'activity-empty-all'], [empty, 'activity-empty-all', 'activity-load-error']]) {
      const app = harness({ overrides: {
        '../contexts/AuthContext': { useAuth: () => ({ user }) },
        '../hooks/useMyActivity': { useMyActivity: () => state },
      }});
      const view = list(app, app.render('PeopleActivityScreen', { kind: 'all', onKindChange: () => {}, onOpenActivity: () => {}, onSplitPress: () => {} }));
      assert.ok(byTestId(view.empty, expected), `${user.id}: ${expected}`);
      assert.equal(byTestId(view.empty, missing), undefined, `${user.id}: no ${missing}`);
    }
  }
});

test('screen: a failed refresh with rows shows the banner; a failed next page shows only the footer retry', () => {
  let app = harness({ overrides: { '../hooks/useMyActivity': { useMyActivity: () => feed({ activities: ROWS, hasData: true, error: new Error('offline') }) } } });
  let view = list(app, app.render('PeopleActivityScreen', { kind: 'all', onKindChange: () => {}, onOpenActivity: () => {} }));
  assert.ok(byTestId(view.header, 'activity-refresh-error'));
  app = harness({ overrides: { '../hooks/useMyActivity': { useMyActivity: () => feed({ activities: ROWS, hasData: true, hasNextPage: true, error: new Error('x'), isFetchNextPageError: true }) } } });
  view = list(app, app.render('PeopleActivityScreen', { kind: 'all', onKindChange: () => {}, onOpenActivity: () => {} }));
  assert.equal(byTestId(view.header, 'activity-refresh-error'), undefined);
  assert.ok(byTestId(view.footer, 'activity-load-more-error'));
});

// --- App wiring --------------------------------------------------------------

const appText = () => readFileSync(path.join(__dirname, '..', 'App.tsx'), 'utf8');

test('App keeps Activity in the same React slot only for its own iOS detail', () => {
  const source = appText();
  const start = source.indexOf('  let activityDetail:');
  const end = source.indexOf('\n}', start);
  assert.ok(start > 0 && end > start);
  const { outputText } = ts.transpileModule('function render() {' + source.slice(start, end) + '}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  });
  const group = { id: 'g' };
  const scope = {
    React, View: 'View', GroupDetailsScreen: 'GroupDetailsScreen', PeopleActivityScreen: 'PeopleActivityScreen',
    Platform: { OS: 'ios' }, StyleSheet: { absoluteFill: {} }, styles: {}, theme: {},
    peopleTab: 'activity', activityKind: 'bills', activityScrollOffsetRef: { current: 24000 },
    selectedGroup: null, activityGroupId: null, currentRoute: 'groups',
    shouldKeepGroupDetailsMounted: route => route === 'group-details',
    isTransactionFormCoveringGroupDetails: () => false, floatingNavListClearance: () => 100,
    renderPeopleShellNav: () => null, homeGroups: [group], activityOpenTarget: () => ({ groupId: group.id }),
    setActivityGroupId: id => { scope.activityGroupId = id; },
    handleGroupPress: item => { scope.selectedGroup = item; scope.currentRoute = 'group-details'; },
    setSelectedGroup: item => { scope.selectedGroup = item; },
    setCurrentRoute: route => { scope.currentRoute = route; },
    setGroupInitialDetail() {}, setGroupBackRoute() {}, setGroupRefreshTrigger() {},
    InAppBanner: 'InAppBanner', StatusBar: 'StatusBar',
    GroupStatsScreen: 'GroupStatsScreen', SplitwiseImportScreen: 'SplitwiseImportScreen',
    setStatsContext: value => { scope.statsContext = value; },
  };
  // Only evaluate the route returns. Unrelated shell props are opaque.
  const render = new Function('scope', 'with (scope) { ' + outputText + '; return render(); }')
    .bind(null, new Proxy(scope, { has: (_, name) => name !== 'render' }));
  const before = render();
  const index = before.props.children.findIndex(child => child?.type === 'PeopleActivityScreen');
  const slot = tree => tree.props.children[index];
  assert.equal(slot(before)?.type, 'PeopleActivityScreen');
  slot(before).props.onOpenActivity({});
  const covered = render();
  assert.equal(covered.type, before.type);
  assert.equal(slot(covered).type, slot(before).type);
  assert.equal(slot(covered).key, slot(before).key);
  assert.equal(slot(covered).props.covered, true);
  const groupScreen = () => nodes(render()).find(n => n.type === 'GroupDetailsScreen');
  for (const [open, child] of [['onStatsPress', 'GroupStatsScreen'], ['onImportSplitwise', 'SplitwiseImportScreen']]) {
    groupScreen().props[open]('spending');
    const nested = render();
    assert.equal(nested.type, before.type);
    assert.equal(slot(nested).type, slot(before).type);
    assert.equal(slot(nested).key, slot(before).key);
    assert.equal(slot(nested).props.covered, true);
    nodes(nested).find(n => n.type === child).props.onBack();
    assert.equal(slot(render()).props.covered, true);
  }
  groupScreen().props.onBack();
  const after = render();
  assert.equal(after.type, before.type);
  assert.equal(slot(after).type, slot(before).type);
  assert.equal(slot(after).key, slot(before).key);
  assert.equal(slot(after).props.covered, false);
  scope.handleGroupPress(group);
  scope.activityGroupId = null;
  assert.ok(!nodes(render()).some(n => n.type === 'PeopleActivityScreen'));
  scope.activityGroupId = group.id;
  for (const platform of ['android', 'web']) {
    scope.Platform.OS = platform;
    assert.ok(!nodes(render()).some(n => n.type === 'PeopleActivityScreen'));
  }
});

test('App: an Activity row opens its bill or payment; nothing to open lands on the group page', () => {
  const source = appText();
  const start = source.indexOf('<PeopleActivityScreen');
  const branch = source.slice(start, source.indexOf('/>', source.indexOf('onOpenActivity', start)) + 2);
  assert.match(branch, /kind=\{activityKind\}/);
  assert.match(branch, /initialScrollOffset=\{activityScrollOffsetRef\.current\}/);
  assert.match(branch, /onSplitPress=\{openGlobalExpense\}/);
  assert.match(branch, /const target = activityOpenTarget\(activity\);/);
  assert.match(branch, /if \(!group\) \{\s+selectPeopleTab\("groups"\);/);
  assert.match(branch, /handleGroupPress\(group\);\s+if \(target\.kind === "expense"\) \{\s+setGroupInitialDetail\(\{ kind: "expense", id: target\.id, snapshot: target\.snapshot \}\);/);
  assert.match(branch, /target\.kind === "payment"\) \{\s+setGroupInitialDetail\(\{ kind: "payment", id: target\.id, snapshot: target\.snapshot \}\);/);
  // The filter lives in App state, so returning from the bill restores it.
  assert.match(source, /const \[activityKind, setActivityKind\] = useState<MyActivityKind>\("all"\);/);
});

test('the cross-group hook is only reachable through the shell Activity tab', () => {
  const source = appText();
  assert.doesNotMatch(source, /useMyActivity/);
  const root = path.join(__dirname, '..');
  const { execFileSync } = require('node:child_process');
  const users = execFileSync('git', ['grep', '--untracked', '-l', 'useMyActivity', '--', '*.ts', '*.tsx'], { cwd: root, encoding: 'utf8' })
    .trim().split('\n').filter(f => !/\.test\./.test(f)).sort();
  assert.deepEqual(users, ['hooks/useMyActivity.ts', 'screens/PeopleActivityScreen.tsx']);
  // PeopleActivityScreen renders only in the shell Activity tab.
  assert.match(source, /peopleTab === "activity" \? \(\s+<PeopleActivityScreen/);
});

test('no code path opens a group activity list any more', () => {
  const root = path.join(__dirname, '..');
  const { execFileSync } = require('node:child_process');
  let hits = '';
  try {
    hits = execFileSync('git', ['grep', '--untracked', '-n', '-E',
      'initialListMode|setGroupInitialListMode|historyTitleShowsGroup|onOpenGroupActivity|listMode|ActivityFeed\\b',
      '--', '*.ts', '*.tsx'], { cwd: root, encoding: 'utf8' }).trim();
  } catch (error) {
    // git grep exits 1 when nothing matches.
    if (error.status !== 1) throw error;
  }
  assert.equal(hits, '', 'the activity list mode is gone');
});

test('back from a bill or group opened on Activity returns to the Activity tab', () => {
  const source = appText();
  // handleGroupPress resets the entry detail and the back route; the shell tab is kept.
  assert.match(source, /setSelectedGroup\(group\);\s+setGroupInitialDetail\(null\);\s+setGroupBackRoute\("groups"\);/);
  const goToGroups = source.slice(source.indexOf('const goToGroups = () => {'), source.indexOf('const goToSettlements'));
  assert.doesNotMatch(goToGroups, /selectPeopleTab|setPeopleTab/, 'back keeps the tab the user came from');
  const screen = readFileSync(path.join(__dirname, 'GroupDetailsScreen.tsx'), 'utf8');
  // A bill opened from outside closes straight back to where it came from.
  assert.match(screen, /if \(detailFromEntry\) \{\s+setDetailFromEntry\(false\);\s+onBack\(\);/);
});

test('iOS resumes a covered end event once for the same page, without bypassing retry', () => {
  for (const change of [{}, { currentUserId: 'other' }, { pages: [{}, {}] }, { loadMoreFailed: true }, { loadingMore: true }, { hasMore: false }]) {
    const app = harness({ platform: 'ios', rerender: true });
    const { props, calls } = viewProps({ pages: [{}], hasMore: true });
    const render = overrides => byTestId(app.render('PeopleActivityView', { ...props, ...overrides }), 'activity-list').props;
    const hidden = render({ covered: true });
    app.flushEffects();
    hidden.onEndReached();
    hidden.onEndReached();
    assert.deepEqual(calls, []);
    // VirtualizedList has already recorded this length and need not signal again.
    render(change);
    app.flushEffects();
    render(change);
    app.flushEffects();
    assert.deepEqual(calls, Object.keys(change).length ? [] : [['more']]);
  }
});

test('iOS waits for invalidated Activity to refresh before resuming the same page', () => {
  for (const outcome of ['same', 'replaced', 'error', 'appended', 'firstOptimistic']) {
    const calls = [];
    const data = feed({ activities: ROWS, pages: [{}], hasNextPage: true, hasData: true,
      fetchNextPage: options => calls.push(options) });
    const app = harness({ platform: 'ios', rerender: true, overrides: {
      '../hooks/useMyActivity': { useMyActivity: () => data },
    } });
    function show(covered) {
      const tree = app.render('PeopleActivityScreen', {
        kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
      });
      app.flushEffects();
      return byTestId(tree, 'activity-list').props;
    }
    const hidden = show(true);
    if (outcome !== 'firstOptimistic') hidden.onEndReached();
    // Optimistic re-enable can still carry the previous forward direction.
    data.isFetchingNextPage = true;
    const optimistic = show(false);
    if (outcome === 'replaced' || outcome === 'firstOptimistic') optimistic.onEndReached();
    assert.deepEqual(calls, []);
    data.isFetchingNextPage = false;
    data.isRefetching = true;
    const refreshing = show(false);
    if (outcome === 'error') refreshing.onEndReached();
    assert.deepEqual(calls, []);
    if (outcome === 'replaced') data.pages = [{}];
    if (outcome === 'appended') data.pages = [{}, {}];
    if (outcome === 'error') data.error = new Error('offline');
    data.isRefetching = false;
    show(false);
    show(false);
    if (outcome === 'error') {
      show(false).onEndReached(); // retry banner changes content height
      assert.deepEqual(calls, []);
      data.isRefetching = true;
      show(false);
      data.isRefetching = false;
      data.error = null;
      show(false);
    }
    // A same-length refresh need not emit another end signal.
    assert.deepEqual(calls, outcome === 'appended' ? [] : [{ cancelRefetch: false }]);
  }
});

test('only a scroll sample rearms the native end threshold during refresh', () => {
  for (const event of ['onScroll', 'onScrollEndDrag', 'onMomentumScrollEnd']) {
    const app = harness({ platform: 'ios', rerender: true });
    const { props, calls } = viewProps({ pages: [{}], hasMore: true });
    const sample = y => ({ nativeEvent: {
      contentOffset: { y }, contentSize: { height: 2000 }, layoutMeasurement: { height: 748 },
    } });
    const render = refetching => byTestId(app.render('PeopleActivityView', { ...props, refetching }), 'activity-list').props;
    const flat = render(true);
    app.flushEffects();
    flat.onScroll(sample(880));
    flat.onEndReached();
    flat[event](sample(876));
    render(false);
    app.flushEffects();
    assert.deepEqual(calls.filter(([name]) => name === 'more'), event === 'onScroll' ? [] : [['more']]);
  }
});

test('iOS queues an end signal when invalidation precedes the React loading render', () => {
  let busy = false;
  const calls = [];
  const data = feed({ activities: ROWS, pages: [{}], hasNextPage: true, hasData: true,
    isPageBusy: () => busy, fetchNextPage: () => calls.push('page') });
  const app = harness({ platform: 'ios', rerender: true, overrides: {
    '../hooks/useMyActivity': { useMyActivity: () => data },
  } });
  function render() {
    const tree = app.render('PeopleActivityScreen', {
      kind: 'bills', onKindChange: () => {}, onOpenActivity: () => {},
    });
    app.flushEffects();
    return byTestId(tree, 'activity-list').props;
  }
  const flat = render();
  busy = true;
  flat.onEndReached();
  assert.deepEqual(calls, []);
  data.isRefetching = true;
  render();
  assert.deepEqual(calls, []);
  busy = data.isRefetching = false;
  render();
  render();
  assert.deepEqual(calls, ['page']);
});

test('covering iOS Activity stops retries of a page already in flight', async () => {
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 0 } } });
  let options;
  let requests = 0;
  const app = harness({ platform: 'ios', rerender: true, overrides: {
    '../hooks/useMyActivity': undefined,
    '../utils/api': { fetchWithAuth: async () => { requests++; return { ok: false, status: 503 }; } },
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
      useInfiniteQuery: config => { options = config; return {}; } },
  } });
  const render = covered => app.render('PeopleActivityScreen', {
    kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
  });
  render(false);
  client.setQueryData(options.queryKey, {
    pages: [{ activities: ROWS, has_more: true, next_cursor: 'next' }], pageParams: [null],
  });
  const observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  try {
    const request = observer.fetchNextPage();
    render(true);
    // Mirror useBaseQuery's subscription cleanup and options update.
    if (options.subscribed === false) unsubscribe();
    observer.setOptions(options);
    app.flushEffects();
    await request;
    assert.equal(client.getQueryCache().find({ queryKey: options.queryKey }).getObserversCount(), 1,
      'covered rows stay observed beyond the cache eviction timeout');
    assert.equal(requests, 1);
    render(false);
    assert.notEqual(options.subscribed, false);
    assert.equal(options.enabled, true);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test('iOS resumes an interrupted next page once on uncover without a second end signal', () => {
  const app = harness({ platform: 'ios', rerender: true });
  const { props, calls } = viewProps({ pages: [{}], hasMore: true });
  function render(covered, loadingMore) {
    app.render('PeopleActivityView', { ...props, covered, loadingMore });
    app.flushEffects();
  }
  render(true, true);
  render(true, false);
  assert.deepEqual(calls, []);
  render(false, false);
  render(false, false);
  assert.deepEqual(calls, [['more']]);
});

test('covering Activity stops a successful refresh before its second page', async (t) => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = { activities: ROWS, has_more: true, next_cursor: 'next' };
  const last = { activities: [], has_more: false, next_cursor: null };
  let options, finish;
  const requests = [];
  const app = harness({ platform: 'ios', rerender: true, overrides: {
    '../hooks/useMyActivity': undefined,
    '../utils/api': { fetchWithAuth: async path => {
      requests.push(path);
      if (requests.length === 1) await new Promise(resolve => { finish = resolve; });
      return { ok: true, json: async () => path.includes('before=') ? last : first };
    } },
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
      useInfiniteQuery: config => { options = config; return {}; } },
  } });
  const render = covered => app.render('PeopleActivityScreen', {
    kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
  });
  render(false);
  client.setQueryData(options.queryKey, { pages: [first, last], pageParams: [null, 'next'] });
  const observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  try {
    const request = observer.refetch();
    render(true);
    observer.setOptions(options);
    app.flushEffects();
    finish();
    await request;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 1);
    assert.equal(client.getQueryCache().find({ queryKey: options.queryKey }).isStaleByTime(30_000), true);
    Date.now.mock.mockImplementation(() => now + 5000);
    render(false);
    observer.setOptions(options);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 2, "reuse the completed first page and fetch only the missing second page");
    assert.match(requests[1], /before=next/);
    assert.equal(client.getQueryState(options.queryKey).dataUpdatedAt, now + 5000);
    assert.equal(observer.getCurrentResult().data.pages.length, 2);
  } finally {
    unsubscribe();
    client.clear();
  }
});

for (const quick of [false, true]) test('iOS returns to an interrupted pull, quick=' + quick, async () => {
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = { activities: ROWS, has_more: false, next_cursor: null };
  let options, observer, finish;
  let requests = 0;
  const app = harness({ platform: 'ios', rerender: true, overrides: {
    '../hooks/useMyActivity': undefined,
    '../utils/api': { fetchWithAuth: async () => {
      if (++requests === 1) await new Promise(resolve => { finish = resolve; });
      return { ok: true, json: async () => page };
    } },
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
      useInfiniteQuery: config => { options = config; return observer?.getCurrentResult() ?? {}; } },
  } });
  const render = kind => app.render('PeopleActivityScreen', {
    kind, onKindChange: () => {}, onOpenActivity: () => {},
  });
  render('bills');
  for (const kind of ['bills', 'payments']) {
    render(kind);
    client.setQueryData(options.queryKey, { pages: [page], pageParams: [null] });
  }
  render('bills');
  observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  try {
    byTestId(render('bills'), 'activity-list').props.refreshControl.props.onRefresh();
    render('payments');
    observer.setOptions(options);
    if (!quick) finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1);
    render('bills');
    observer.setOptions(options);
    await new Promise(resolve => setImmediate(resolve));
    if (quick) finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1, 'the original pull completes even while the other filter is shown');
    assert.equal(client.getQueryState(options.queryKey).dataUpdateCount, 2);
    assert.equal(client.getQueryState(options.queryKey).isInvalidated, false);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test('#761 Activity keeps the measured nav clearance below the last event at 320 px', () => {
  for (const [width, fontScale, height] of [[320, 1, 84], [320, 2, 132], [393, 1, 84]]) {
    const app = harness({ width, fontScale });
    const { props } = viewProps({ listBottomPadding: height + 16, hasMore: false });
    const view = list(app, app.render('PeopleActivityView', props));
    assert.ok(view.items.length);
    assert.equal(flatten(byTestId(view.footer, 'activity-list-clearance').props.style).height, height + 16);
  }
});

test('iOS does not restart a slow page on Back after leaving the end threshold', () => {
  const app = harness({ platform: 'ios', rerender: true });
  const { props, calls } = viewProps({ pages: [{}], hasMore: true });
  function render(covered, loadingMore) {
    const tree = app.render('PeopleActivityView', { ...props, covered, loadingMore });
    app.flushEffects();
    return byTestId(tree, 'activity-list').props;
  }
  render(false, false).onEndReached();
  render(false, true).onScroll({ nativeEvent: {
    contentOffset: { y: 50 }, contentSize: { height: 3000 }, layoutMeasurement: { height: 748 },
  } });
  render(true, true);
  render(true, false);
  render(false, false);
  assert.deepEqual(calls.filter(([name]) => name === 'more'), [['more']]);
  render(false, false).onEndReached();
  assert.deepEqual(calls.filter(([name]) => name === 'more'), [['more'], ['more']]);
});

for (const remount of [false, true, 'completed', 'stale', 'newer']) test('fast Back reuses the same Activity page, remount=' + remount, async (t) => {
  const now = Date.now();
  let seconds = 0;
  if (remount === 'newer') t.mock.method(Date, 'now', () => now + seconds * 1000);
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = { activities: ROWS, has_more: true, next_cursor: 'next' };
  const last = { activities: [], has_more: false, next_cursor: null };
  let options, finish;
  const pending = new Promise(resolve => { finish = resolve; });
  let requests = 0;
  const app = harness({ platform: 'ios', rerender: !remount, overrides: {
    '../hooks/useMyActivity': undefined,
    '../utils/api': { fetchWithAuth: async path => {
      if (!path.includes("before=")) return { ok: true, json: async () => ({ ...first }) };
      requests++;
      await pending;
      return { ok: true, json: async () => last };
    } },
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
      useInfiniteQuery: config => { options = config; return {}; } },
  } });
  const render = covered => app.render('PeopleActivityScreen', {
    kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
  });
  render(false);
  client.setQueryData(options.queryKey, { pages: [first], pageParams: [null] });
  if (remount === 'stale') client.getQueryCache().find({ queryKey: options.queryKey }).setState({ dataUpdatedAt: Date.now() - 29_000 });
  let observer = new InfiniteQueryObserver(client, options);
  let unsubscribe = observer.subscribe(() => {});
  try {
    const initial = observer.fetchNextPage();
    if (remount === true) {
      unsubscribe();
      render(false);
      observer = new InfiniteQueryObserver(client, options);
      unsubscribe = observer.subscribe(() => {});
    }
    render(true);
    observer.setOptions(options);
    app.flushEffects();
    if (remount === 'completed' || remount === 'newer') {
      seconds = 29;
      finish();
      await new Promise(resolve => setImmediate(resolve));
    }
    if (remount === 'stale') client.getQueryCache().find({ queryKey: options.queryKey }).setState({ dataUpdatedAt: 0 });
    seconds = 55;
    render(false);
    observer.setOptions(options);
    app.flushEffects();
    await new Promise(resolve => setImmediate(resolve));
    const resumed = observer.fetchNextPage({ cancelRefetch: false });
    finish();
    await Promise.all([initial, resumed]);
    assert.equal(requests, 1);
    if (remount === 'newer') assert.equal(client.getQueryState(options.queryKey).dataUpdatedAt, now + 55000);
    assert.equal(observer.getCurrentResult().data.pages.length, 2);
  } finally {
    unsubscribe();
    client.clear();
  }
});

for (const scenario of ['quick', 'page', 'edit', 'delayed']) {
  const invalidate = scenario === 'page';
  const edit = scenario === 'edit';
  test(edit ? 'an edit invalidates a refresh still running beneath detail' : invalidate ? 'identical refresh replaces pre-invalidation pagination' : 'Back shares an Activity refresh ' + scenario, async (t) => {
    const now = Date.now();
    if (scenario === 'delayed') t.mock.method(Date, 'now', () => now);
    const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = { activities: ROWS, has_more: true, next_cursor: 'next' };
    let options, finish;
    const pending = new Promise(resolve => { finish = resolve; });
    let requests = 0;
    const app = harness({ platform: 'ios', rerender: true, overrides: {
      '../hooks/useMyActivity': undefined,
      '../utils/api': { fetchWithAuth: async path => {
        const id = ++requests;
        if (id === 1) await pending;
        return { ok: true, json: async () => path.includes('before=') ?
          { activities: [activity(String(id))], has_more: false, next_cursor: null } : { ...first, activities: edit ? [activity(String(id))] : ROWS } };
      } },
      '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
        useInfiniteQuery: config => { options = config; return {}; } },
    } });
    const render = covered => app.render('PeopleActivityScreen', {
      kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
    });
    render(false);
    client.setQueryData(options.queryKey, { pages: [first], pageParams: [null] });
    const observer = new InfiniteQueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => {});
    try {
      const request = invalidate ? observer.fetchNextPage() : observer.refetch();
      render(true);
      observer.setOptions(options);
      app.flushEffects();
      if (scenario === 'delayed') {
        finish();
        await new Promise(resolve => setImmediate(resolve));
        Date.now.mock.mockImplementation(() => now + 25_000);
      }
      if (invalidate || edit) await client.invalidateQueries({ queryKey: options.queryKey });
      render(false);
      observer.setOptions(options);
      app.flushEffects();
      await new Promise(resolve => setImmediate(resolve));
      const resumed = invalidate ? observer.fetchNextPage({ cancelRefetch: false }) : null;
      finish();
      await Promise.all([request, resumed]);
      await new Promise(resolve => setImmediate(resolve));
      if (scenario === 'delayed') {
        assert.equal(client.getQueryState(options.queryKey).dataUpdatedAt, now);
        Date.now.mock.mockImplementation(() => now + 35_000);
        assert.equal(client.getQueryCache().find({ queryKey: options.queryKey }).isStaleByTime(30_000), true);
      }
      assert.equal(requests, edit ? 2 : invalidate ? 3 : 1);
      if (edit) assert.equal(observer.getCurrentResult().data.pages[0].activities[0].id, '2');
      if (invalidate) assert.equal(observer.getCurrentResult().data.pages[1].activities[0].id, '3');
    } finally {
      unsubscribe();
      client.clear();
    }
  });
}

test('new invalidation retires every unfinished refresh page across repeated Back', async () => {
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = { activities: ROWS, has_more: true, next_cursor: 'next' };
  const last = { activities: [], has_more: false, next_cursor: null };
  let options, finishOld, finishNew;
  const requests = [];
  const app = harness({ platform: 'ios', rerender: true, overrides: {
    '../hooks/useMyActivity': undefined,
    '../utils/api': { fetchWithAuth: async path => {
      const id = requests.push(path);
      if (id === 2) await new Promise(resolve => { finishOld = resolve; });
      if (id === 3) await new Promise(resolve => { finishNew = resolve; });
      return { ok: true, json: async () => path.includes('before=') ?
        { ...last, activities: [activity(String(id))] } : first };
    } },
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
      useInfiniteQuery: config => { options = config; return {}; } },
  } });
  const render = covered => app.render('PeopleActivityScreen', {
    kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
  });
  render(false);
  client.setQueryData(options.queryKey, { pages: [first, last], pageParams: [null, 'next'] });
  const observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  const transition = covered => {
    render(covered);
    observer.setOptions(options);
    app.flushEffects();
  };
  try {
    const initial = observer.refetch();
    await new Promise(resolve => setImmediate(resolve));
    transition(true);
    await client.invalidateQueries({ queryKey: options.queryKey });
    transition(false);
    transition(true);
    transition(false);
    finishNew();
    await new Promise(resolve => setImmediate(resolve));
    finishOld();
    await initial;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 4);
    assert.equal(observer.getCurrentResult().data.pages[1].activities[0].id, '4');
  } finally {
    unsubscribe();
    client.clear();
  }
});

for (const remount of [false, true]) test('Activity shares an active fetch across ' + (remount ? 'tab remount' : 'post-edit filter switch'), async () => {
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = { activities: ROWS, has_more: false, next_cursor: null };
  let options, finish;
  const pending = new Promise(resolve => { finish = resolve; });
  let requests = 0;
  function mount() {
    const app = harness({ platform: 'ios', rerender: true, overrides: {
      '../hooks/useMyActivity': undefined,
      '../utils/api': { fetchWithAuth: async () => {
        requests++;
        await pending;
        return { ok: true, json: async () => page };
      } },
      '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
        useInfiniteQuery: config => { options = config; return {}; } },
    } });
    return kind => app.render('PeopleActivityScreen', { kind, onKindChange: () => {}, onOpenActivity: () => {} });
  }
  const render = mount();
  render('payments');
  client.setQueryData(options.queryKey, { pages: [page], pageParams: [null] });
  render('bills');
  if (!remount) {
    client.setQueryData(options.queryKey, { pages: [page], pageParams: [null] });
    await client.invalidateQueries({ queryKey: options.queryKey });
  }
  let observer = new InfiniteQueryObserver(client, options);
  let unsubscribe = observer.subscribe(() => {});
  try {
    if (remount) {
      unsubscribe();
      mount()('bills');
      observer = new InfiniteQueryObserver(client, options);
      unsubscribe = observer.subscribe(() => {});
    } else {
      render('payments');
      observer.setOptions(options);
      render('bills');
      observer.setOptions(options);
    }
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests, 1);
    assert.equal(client.getQueryState(options.queryKey).isInvalidated, false);
  } finally {
    unsubscribe();
    client.clear();
  }
});

for (const scenario of ['forward retry', 'refresh', 'refresh retry', 'late Back']) test('covered Activity preserves ' + scenario, async (t) => {
  const now = Date.now();
  if (scenario === 'late Back') t.mock.method(Date, 'now', () => now);
  const retry = scenario === 'forward retry';
  const failedRefresh = scenario === 'refresh retry';
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = { activities: ROWS, has_more: true, next_cursor: 'next' };
  const last = { activities: [], has_more: false, next_cursor: null };
  let options, finish;
  const requests = [];
  const app = harness({ platform: 'ios', rerender: true, overrides: {
    '../hooks/useMyActivity': undefined,
    '../utils/api': { fetchWithAuth: async path => {
      const id = requests.push(path);
      if ((retry || failedRefresh) && id === 1) return { ok: false, status: 503 };
      if (id === (failedRefresh ? 3 : 2)) await new Promise(resolve => { finish = resolve; });
      return { ok: true, json: async () => path.includes('before=') ? last : first };
    } },
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
      useInfiniteQuery: config => { options = config; return {}; } },
  } });
  const render = covered => app.render('PeopleActivityScreen', {
    kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
  });
  render(false);
  client.setQueryData(options.queryKey, retry ? { pages: [first], pageParams: [null] }
    : { pages: [first, last], pageParams: [null, 'next'] });
  const observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  const transition = covered => {
    render(covered);
    observer.setOptions(options);
    app.flushEffects();
  };
  try {
    if (retry) await observer.fetchNextPage();
    if (failedRefresh) await observer.refetch();
    const initial = retry ? observer.fetchNextPage() : observer.refetch();
    await new Promise(resolve => setImmediate(resolve));
    transition(true);
    if (scenario === 'late Back') Date.now.mock.mockImplementation(() => now + 10_000);
    finish();
    await initial;
    await new Promise(resolve => setImmediate(resolve));
    if (scenario === 'late Back') Date.now.mock.mockImplementation(() => now + 31_000);
    transition(false);
    await new Promise(resolve => setImmediate(resolve));
    if (scenario === 'late Back') assert.equal(client.getQueryState(options.queryKey).dataUpdatedAt, now + 10_000);
    if (retry && observer.getCurrentResult().hasNextPage) await observer.fetchNextPage();
    assert.equal(requests.length, failedRefresh ? 3 : 2);
    assert.equal(observer.getCurrentResult().data.pages.length, 2);
  } finally {
    unsubscribe();
    client.clear();
  }
});

test('a deliberate pull replaces an unfinished multi-page Activity refresh', async () => {
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const first = { activities: ROWS, has_more: true, next_cursor: 'next' };
  const last = { activities: [], has_more: false, next_cursor: null };
  let options, observer, finish;
  let requests = 0;
  const app = harness({ platform: 'ios', rerender: true, overrides: {
    '../hooks/useMyActivity': undefined,
    '../utils/api': { fetchWithAuth: async path => {
      const id = ++requests;
      if (id === 2) await new Promise(resolve => { finish = resolve; });
      return { ok: true, json: async () => path.includes('before=') ? last : { ...first, activities: [activity(String(id))] } };
    } },
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
      useInfiniteQuery: config => { options = config; return observer?.getCurrentResult() ?? {}; } },
  } });
  const render = () => app.render('PeopleActivityScreen', {
    kind: 'bills', onKindChange: () => {}, onOpenActivity: () => {},
  });
  render();
  client.setQueryData(options.queryKey, { pages: [first, last], pageParams: [null, 'next'] });
  observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  try {
    const initial = observer.refetch();
    await new Promise(resolve => setImmediate(resolve));
    byTestId(render(), 'activity-list').props.refreshControl.props.onRefresh();
    finish();
    await initial;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(observer.getCurrentResult().data.pages[0].activities[0].id, '3');
  } finally {
    unsubscribe();
    client.clear();
  }
});

test('bottom Activity loading footer survives cover and first Back frame', () => {
  const app = harness({ platform: 'ios', rerender: true });
  const { props } = viewProps({ pages: [{}], hasMore: true });
  for (const [covered, loadingMore] of [[false, true], [true, true], [true, false], [false, false], [false, true]]) {
    const view = list(app, app.render('PeopleActivityView', { ...props, covered, loadingMore }));
    assert.ok(byTestId(view.footer, 'activity-loading-more'));
    app.flushEffects();
  }
});

for (const retry of [false, true]) test('three-page refresh retains its prefix, retry=' + retry, async t => {
  const { QueryClient, InfiniteQueryObserver } = require('@tanstack/react-query');
  const client = new QueryClient({ defaultOptions: { queries: { retry: retry ? 1 : false, retryDelay: 0 } } });
  const now = Date.now();
  let seconds = 0;
  t.mock.method(Date, 'now', () => now + seconds * 1000);
  const pages = ['p2', 'p3', null].map(next_cursor => ({ activities: ROWS, has_more: !!next_cursor, next_cursor }));
  let options, resume;
  const calls = [];
  const app = harness({ platform: 'ios', rerender: true, overrides: {
    '../hooks/useMyActivity': undefined,
    '../utils/api': { fetchWithAuth: async path => {
      const index = path.includes('before=p2') ? 1 : path.includes('before=p3') ? 2 : 0;
      calls.push(index);
      if (retry && index === 2 && calls.length === 3) {
        seconds = 65;
        return { ok: false, status: 503 };
      }
      if (index) await new Promise(resolve => { resume = resolve; });
      return { ok: true, json: async () => pages[index] };
    } },
    '@tanstack/react-query': { ...require('@tanstack/react-query'), useQueryClient: () => client,
      useInfiniteQuery: config => { options = config; return {}; } },
  } });
  const render = covered => app.render('PeopleActivityScreen', {
    kind: 'bills', covered, onKindChange: () => {}, onOpenActivity: () => {},
  });
  render(false);
  client.setQueryData(options.queryKey, { pages, pageParams: [null, 'p2', 'p3'] });
  const observer = new InfiniteQueryObserver(client, options);
  const unsubscribe = observer.subscribe(() => {});
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const transition = covered => {
    render(covered);
    observer.setOptions(options);
    app.flushEffects();
  };
  try {
    const initial = observer.refetch();
    await tick();
    for (const [complete, back] of [[10, 31], retry ? [70, 71] : [35, 36]]) {
      if (retry && complete === 70) await new Promise(resolve => setTimeout(resolve, 20));
      transition(true);
      seconds = complete;
      resume();
      await tick();
      seconds = back;
      transition(false);
      await tick();
    }
    await initial;
    assert.deepEqual(calls, retry ? [0, 1, 2, 2] : [0, 1, 2]);
    assert.equal(client.getQueryState(options.queryKey).dataUpdatedAt, now + (retry ? 70000 : 35000));
  } finally {
    unsubscribe();
    client.clear();
  }
});
