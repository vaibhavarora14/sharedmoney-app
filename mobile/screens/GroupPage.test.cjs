const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

// One group page (#760): the five-item ⋮ menu, Group settings, search in the
// header, entry details (Activity / Person history) and the back stack.

const read = file => readFileSync(path.join(__dirname, '..', file), 'utf8');
function loadTs(file) {
  const code = ts.transpileModule(read(file), { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  }}).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', code)(require, module, module.exports);
  return module.exports;
}
const { groupMenuItems, groupSettingsRows } = loadTs('utils/groupMenu.ts');
const screen = read('screens/GroupDetailsScreen.tsx');
const app = read('App.tsx');

const ACTIVE = {
  isActiveMember: true, isFormerMember: false, isArchivedForMe: false, isOwner: true,
  hiddenLedger: false, isDirect: false, publicYouOweEnabled: false, canImportSplitwise: true,
};

// --- ⋮ menu ----------------------------------------------------------------

test('menu: exactly five items in order for an owner and for a member', () => {
  const five = ['people', 'share-summary', 'export', 'settings', 'leave'];
  assert.deepEqual(groupMenuItems(ACTIVE), five);
  assert.deepEqual(groupMenuItems({ ...ACTIVE, isOwner: false }), five);
  assert.deepEqual(groupMenuItems({ ...ACTIVE, hiddenLedger: true, isDirect: true, canImportSplitwise: false }), five);
});

test('menu: a former member keeps Export and Group settings (Remove from my lists); outsiders get nothing', () => {
  const former = { ...ACTIVE, isActiveMember: false, isFormerMember: true, isOwner: false };
  assert.deepEqual(groupMenuItems(former), ['export', 'settings']);
  assert.deepEqual(groupSettingsRows(former), ['remove-from-lists']);
  assert.deepEqual(groupMenuItems({ ...former, isFormerMember: false }), []);
});

test('menu: the screen renders the helper items with the old handlers and test ids', () => {
  const menu = screen.slice(screen.indexOf('{groupMenuItems(menuAccess).map('), screen.indexOf('</Menu>', screen.indexOf('{groupMenuItems(menuAccess).map(')));
  const ids = [...menu.matchAll(/testID="(group-menu-[a-z-]+)"/g)].map(m => m[1]);
  assert.deepEqual(ids, ['group-menu-people', 'group-menu-share-summary', 'group-menu-export', 'group-menu-settings', 'group-menu-leave']);
  assert.match(menu, /setShowMembers\(true\);[\s\S]*title="People"/);
  assert.match(menu, /handleShareSummary\(\);[\s\S]*disabled=\{!shareSummary \|\| !!balancesError\}/);
  assert.match(menu, /setShowExport\(true\);[\s\S]*title="Export"/);
  assert.match(menu, /setShowSettings\(true\);[\s\S]*title="Group settings"/);
  // Leave keeps its confirm (handleLeaveGroup asks first) and its disabled state.
  assert.match(menu, /handleLeaveGroup\(\);[\s\S]*title="Leave group"[\s\S]*disabled=\{leaving\}/);
  assert.equal((screen.match(/<Menu\.Item/g) || []).length, 5, 'no other group menu items anywhere on the page');
  assert.match(screen, /const showGroupMenu = \(isActiveMember \|\| isFormerMember\) && !showMembers && !showSettings;/);
});

// --- Group settings ----------------------------------------------------------

test('settings: every old menu item is a row, in a stable order, for an owner', () => {
  assert.deepEqual(groupSettingsRows(ACTIVE), [
    'edit-details', 'stats', 'rates', 'default-split', 'balance-nudges', 'recurring',
    'settlement-currency', 'import-splitwise', 'archive',
  ]);
});

test('settings: rows keep the old menu permissions', () => {
  const member = { ...ACTIVE, isOwner: false };
  assert.equal(groupSettingsRows(member).includes('edit-details'), false, 'Edit group details stays owner-only');
  const hidden = groupSettingsRows({ ...ACTIVE, hiddenLedger: true });
  for (const id of ['edit-details', 'default-split', 'balance-nudges', 'recurring']) {
    assert.equal(hidden.includes(id), false, `${id} stays hidden on hidden ledgers`);
  }
  assert.ok(hidden.includes('stats') && hidden.includes('rates') && hidden.includes('settlement-currency'));
  assert.equal(groupSettingsRows({ ...ACTIVE, isDirect: true }).includes('share-balance-link'), false, 'needs the flag');
  assert.ok(groupSettingsRows({ ...ACTIVE, isDirect: true, publicYouOweEnabled: true }).includes('share-balance-link'));
  assert.equal(groupSettingsRows({ ...ACTIVE, publicYouOweEnabled: true }).includes('share-balance-link'), false, 'direct only');
  assert.equal(groupSettingsRows({ ...ACTIVE, canImportSplitwise: false }).includes('import-splitwise'), false);
  const archived = groupSettingsRows({ ...ACTIVE, isArchivedForMe: true });
  assert.deepEqual(archived.slice(-2), ['unarchive', 'remove-from-lists']);
  assert.equal(archived.includes('archive'), false);
});

test('settings: each row opens the same sheet, screen or action the old item did', () => {
  const spec = screen.slice(screen.indexOf('const groupSettingsRowSpec'), screen.indexOf('return (', screen.indexOf('case "remove-from-lists"')));
  const handlers = {
    'edit-details': /onPress: handleOpenEditGroup/,
    stats: /handleStatNavigation\("total-costs"\)/,
    rates: /title: "Rates", icon: "percent", onPress: \(\) => setShowCurrencySettings\(true\)/,
    'default-split': /setDefaultSplitError\(null\);\s+setShowDefaultSplit\(true\);/,
    'balance-nudges': /setDraftNudgeCadence\(group\.balance_nudge_cadence \|\| "off"\);\s+setDraftNudgeMuted\(group\.balance_nudge_muted === true\);\s+setShowBalanceNudges\(true\);/,
    recurring: /setShowRecurringTemplates\(true\)/,
    'settlement-currency': /title: "Settlement currency", icon: "cash-sync", onPress: \(\) => setShowCurrencySettings\(true\)/,
    'share-balance-link': /setShowBalanceShareLinks\(true\)/,
    'import-splitwise': /onImportSplitwise\?\.\(\)/,
    archive: /onPress: handleArchiveGroup,\s+disabled: membershipActionLoading/,
    unarchive: /onPress: handleUnarchiveGroup,\s+disabled: membershipActionLoading/,
    'remove-from-lists': /onPress: handleRemoveFromMyLists,\s+disabled: membershipActionLoading,\s+destructive: true/,
  };
  for (const [id, pattern] of Object.entries(handlers)) {
    const at = spec.indexOf(`case "${id}":`);
    assert.ok(at >= 0, id);
    const next = spec.indexOf('case "', at + 1);
    assert.match(spec.slice(at, next < 0 ? undefined : next), pattern, id);
  }
  assert.match(screen, /testID=\{`group-settings-\$\{row\}`\}/);
  assert.match(screen, /accessibilityRole="button"/);
});

test('settings: rows are 56dp at the 20dp screen margin and back closes the page', () => {
  const styles = screen.slice(screen.indexOf('settingsRow: {'), screen.indexOf('}', screen.indexOf('settingsRow: {')));
  assert.match(styles, /minHeight: 56/);
  assert.match(styles, /paddingHorizontal: 20/);
  const back = screen.slice(screen.indexOf('const handleChromeBack'), screen.indexOf('}, [', screen.indexOf('const handleChromeBack')));
  assert.match(back, /if \(showSettings\) \{\s+setShowSettings\(false\);/);
});

// --- Search ------------------------------------------------------------------

test('search: a 44pt header icon expands the field in place; closing clears the filter', () => {
  const action = screen.slice(screen.lastIndexOf('<Appbar.Action', screen.indexOf('testID="group-search-button"')), screen.indexOf('/>', screen.indexOf('testID="group-search-button"')));
  assert.match(action, /icon=\{searchEngaged \? "close" : "magnify"\}/);
  assert.match(action, /if \(searchEngaged\) cancelSearch\(\);\s+else setSearchOpen\(true\);/);
  assert.match(action, /accessibilityLabel=\{searchEngaged \? "Close search" : "Search transactions"\}/);
  assert.match(action, /style=\{styles\.headerAction\}/);
  const header = screen.slice(screen.indexOf('headerAction: {'), screen.indexOf('}', screen.indexOf('headerAction: {')));
  assert.match(header, /width: 44/);
  assert.match(header, /height: 44/);
  assert.match(screen, /const cancelSearch = useCallback\(\(\) => \{\s+setSearchQuery\(""\);\s+setSearchFilter\("all"\);\s+setSearchOpen\(false\);/);
  // The field only appears once search is engaged, and takes focus.
  assert.match(screen, /searchEngaged \? \(\s+<TransactionSearchField[\s\S]{0,400}autoFocus/);
});

// --- Entry details and back stack --------------------------------------------

test('entry detail: a bill or payment opened from outside closes back to where it came from', () => {
  assert.match(screen, /export type GroupDetailsInitialDetail =/);
  assert.match(screen, /initialDetail = null,/);
  const back = screen.slice(screen.indexOf('const handleChromeBack'), screen.indexOf('}, [', screen.indexOf('const handleChromeBack')));
  // While the entry detail resolves, back leaves the group page at once.
  assert.match(back, /if \(pendingEntryDetail\) \{\s+setPendingEntryDetail\(null\);\s+onBack\(\);/);
  assert.match(back, /if \(detailItem\) \{\s+closeDetail\(\);/);
  assert.match(screen, /testID="group-entry-detail-loading"/);
  assert.match(screen, /resolveGroupEntry\(pendingEntryDetail,/);
  assert.doesNotMatch(screen, /pendingEntryDetail\.snapshot/);
});

const { resolveGroupEntry } = loadTs('utils/resolveGroupEntry.ts');
const bill = { kind: 'expense', id: 7, snapshot: { id: 7, amount: 10 } };
const first = { items: [{ id: 8 }], has_more: true, next_cursor: { date: '2026-10-01', id: 8 } };
const feed = (...pages) => ({
  isSuccess: true, data: { pages },
});
const entryQueries = {
  refetchTx: async () => feed(first),
  cancelled: () => false,
};

test('entry detail: a bill on a later page uses the refreshed splits and payers', async () => {
  const row = { id: 7, amount: 40, splits: [{ amount: 40 }], payers: [{ amount: 40 }] };
  const result = await resolveGroupEntry(bill, {
    ...entryQueries,
    fetchNextTransactionsPage: async () => feed(first, { items: [row] }),
  });
  assert.deepEqual(result, { kind: 'expense', transaction: row });
});

test('entry detail: deletion, failed refresh and cancellation never open a historical bill', async () => {
  const stale = feed({ items: [bill.snapshot] });
  for (const overrides of [
    { refetchTx: async () => ({ ...stale, isSuccess: false }) },
    { refetchTx: async () => ({ ...stale, isFetching: true }) },
    { refetchTx: async () => stale, cancelled: () => true },
    { fetchNextTransactionsPage: async () => feed(first, { items: [] }) },
    { fetchNextTransactionsPage: async () => { throw new Error('offline'); } },
  ]) {
    assert.equal(await resolveGroupEntry(bill, { ...entryQueries, ...overrides }), null);
  }
});

test('entry detail: a repeated page or cursor stops pagination immediately', async () => {
  for (const result of [feed(first), feed(first, first)]) {
    let calls = 0;
    const detail = await resolveGroupEntry(bill, {
      ...entryQueries,
      fetchNextTransactionsPage: async () => {
        if (++calls > 1) throw new Error('pagination loop');
        return result;
      },
    });
    assert.equal(calls, 1);
    assert.equal(detail, null);
  }
});

test('entry detail: a payment opens only from a completed, successful refresh', async () => {
  const entry = { kind: 'payment', id: 's', snapshot: { id: 's', amount: 10 } };
  const settlement = { id: 's', amount: 20 };
  const refreshed = { isSuccess: true, data: { settlements: [settlement] } };
  const open = result => resolveGroupEntry(entry, {
    ...entryQueries, refetchSettlements: async () => result,
  });
  assert.deepEqual(await open(refreshed), { kind: 'payment', settlement });
  assert.equal(await open({ ...refreshed, isFetching: true }), null);
  assert.equal(await open({ ...refreshed, isSuccess: false }), null);
  assert.equal(await open({ ...refreshed, data: { settlements: [] } }), null);
});

test('back stack: Person → group returns to Person; the other entries return to their tab', () => {
  // Person → Open group / bill.
  const person = app.slice(app.indexOf('const openPersonGroup'), app.indexOf('return (', app.indexOf('const openPersonBill')));
  assert.match(person, /handleGroupPress\(group\);\s+setGroupBackRoute\("person"\);/);
  assert.match(person, /openPersonGroup\(groupId\);\s+if \(homeGroups\.some\(\(item\) => item\.id === groupId\)\) setGroupInitialDetail\(detail\);/);
  assert.match(app, /onOpenBill=\{openPersonBill\}/);
  // The group page's back.
  const onBack = app.slice(app.indexOf('const backToPerson'), app.indexOf('}}', app.indexOf('const backToPerson')));
  assert.match(onBack, /const backToPerson = groupBackRoute === "person" && personRoute !== null;/);
  assert.match(onBack, /setCurrentRoute\(backToPerson \? "person" : "groups"\);/);
  // Every other way in resets to the shell, which keeps its tab (Groups, Activity, People).
  assert.match(app, /setSelectedGroup\(group\);\s+setGroupInitialDetail\(null\);\s+setGroupBackRoute\("groups"\);/);
  const goToGroups = app.slice(app.indexOf('const goToGroups = () => {'), app.indexOf('const goToSettlements'));
  assert.doesNotMatch(goToGroups, /selectPeopleTab|setPeopleTab/);
  // Person screen's own back goes to the shell (People home keeps its tab).
  assert.match(app, /fallbackName=\{personRoute\.name\}\s+onBack=\{goToGroups\}/);
});

// --- Bill detail safety (moved from the old activity rows) -------------------

test('bill and payment detail carry Report and Block for someone else\'s entry', () => {
  const detail = read('screens/TransactionDetailScreen.tsx');
  assert.match(detail, /testID="transaction-detail-safety"/);
  assert.match(detail, /title="Report this content"\s+testID="transaction-detail-report"/);
  assert.match(detail, /testID="transaction-detail-block"/);
});

function detailHarness() {
  // Exercise the actual early return and handlers, with query and modal boundaries stubbed.
  const handlers = screen.slice(screen.indexOf('const handleSettlementUpdate'), screen.indexOf('const currentUserId = session'));
  const detail = screen.slice(screen.indexOf('const settlementForm ='), screen.indexOf('if (pendingEntryDetail)', screen.indexOf('const settlementForm =')));
  const code = ts.transpileModule(`function render() { ${handlers} ${detail} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const saved = { id: 'p1', group_id: 'g', amount: 150, created_by: 'me' };
  const settlements = [saved];
  let closes = 0;
  const state = {
    React: require('react'), TransactionDetailScreen: 'Detail', SettlementFormScreen: 'Form', SafetyActionModal: 'Safety',
    detailItem: { kind: 'payment', settlement: { ...saved, amount: 100 } },
    group: { id: 'g' }, session: { user: { id: 'me' } }, guest: false, isActiveMember: true,
    participants: [], groupSettings: null, rateBook: null, settlements, settlementsData: { settlements },
    memberAccountNames: {}, personDisplayName: loadTs('utils/memberDisplayName.ts').personDisplayName,
    transactions: [], resolveExpenseDetailTransaction: bill => bill,
    setSafetyTarget: target => { state.safetyTarget = target; },
    setSafetyAction: action => { state.safetyAction = action; },
    settlingBalance: null, editingSettlement: null, showSettlementForm: false, getDefaultCurrency: () => 'INR',
    settlingCounterpartyPresence: null, settlementRemindProps: {}, safetyAction: null, safetyTarget: null,
    isReporting: false, isBlocking: false, dismissSafetyAction() {}, handleReportContent() {}, handleBlockUser() {},
    SCREEN_TRANSITION_MS: 0, setTimeout: fn => fn(), setSettlingBalance() {},
    setShowSettlementForm: visible => { state.showSettlementForm = visible; },
    setEditingSettlement: payment => { state.editingSettlement = payment; },
    updateSettlement: { mutate: async data => { settlements[0] = { ...saved, ...data }; } },
    deleteSettlement: { mutate: async () => { throw new Error('offline'); } },
    closeDetail: () => { closes++; },
  };
  const render = new Function(...Object.keys(state), code + '\nreturn render();');
  const props = type => render(...Object.values(state)).props.children.find(node => node?.type === type)?.props;
  return { state, props, getCloses: () => closes };
}

test('claimed bill and payment authors use their account in both the safety menu and confirmation', () => {
  for (const [detailItem, contentType, contentId] of [
    [{ kind: 'expense', transaction: { id: 42, user_id: 'bob' } }, 'transaction', '42'],
    [{ kind: 'payment', settlement: { id: 'payment-7', created_by: 'bob' } }, 'settlement', 'payment-7'],
  ]) {
    const { state, props } = detailHarness();
    state.detailItem = detailItem;
    state.participants = [{ id: 'placeholder', user_id: 'bob', full_name: 'Ravi Kumar' }];
    state.memberAccountNames = { bob: ' Bob ', me: 'Viewer' };
    for (const [callback, action] of [['onBlock', 'block'], ['onReport', 'report']]) {
      assert.equal(props('Detail').authorName, 'Bob');
      props('Detail')[callback]();
      assert.equal(props('Safety').action, action);
      assert.deepEqual(props('Safety').target, { targetName: 'Bob', targetUserId: 'bob', contentType, contentId });
    }
    state.memberAccountNames.bob = ' ';
    assert.equal(props('Detail').authorName, 'Ravi Kumar');
    props('Detail').onBlock();
    assert.equal(props('Safety').target.targetName, 'Ravi Kumar');
    state.guest = true;
    assert.equal(props('Detail').onBlock, undefined);
    assert.equal(props('Detail').onReport, undefined);
  }
});

test('payment detail mounts its edit form, refreshes after save and closes only after successful delete', async () => {
  const { state, props, getCloses } = detailHarness();
  assert.equal(props('Detail').onBlock, undefined, 'no self-blocking');
  assert.equal(props('Detail').settlement.amount, 150);
  props('Detail').onEdit();
  assert.equal(props('Form').visible, true);
  assert.equal(props('Form').settlement.id, 'p1');
  props('Form').onDismiss();
  assert.equal(props('Form').visible, false);
  props('Detail').onEdit();
  await props('Form').onUpdate({ id: 'p1', amount: 175 });
  assert.equal(props('Form').visible, false);
  assert.equal(props('Detail').settlement.amount, 175);
  props('Detail').onEdit();
  await assert.rejects(props('Form').onDelete(), /offline/);
  assert.equal(props('Form').visible, true);
  assert.equal(getCloses(), 0);
  state.deleteSettlement.mutate = async data => assert.deepEqual(data, { id: 'p1', groupId: 'g' });
  await props('Form').onDelete();
  assert.equal(props('Form').visible, false);
  assert.equal(getCloses(), 1);
  state.isActiveMember = false;
  assert.equal(props('Detail').onEdit, undefined);
});

test('bill deletion closes only the matching detail after success and follows the original back path', async () => {
  const handler = app.slice(app.indexOf('const handleDeleteTransaction ='), app.indexOf('const desktopNotificationPanel ='));
  const onDelete = new Function('editingTransaction', 'selectedGroup', 'deleteTx', 'transactionReturnRoute',
    'setCurrentRoute', 'setEditingTransaction', 'setConfirmedDelete', handler + '\nreturn handleDeleteTransaction();');
  const close = screen.slice(screen.indexOf('const closeDetail ='), screen.indexOf('const handleChromeBack ='));
  const notify = new Function('React', 'useCallback', 'detailItem', 'detailFromEntry', 'onBack',
    'setDetailFromEntry', 'setDetailItem', 'deletedTransactionId', close);
  const confirmedId = new Function('confirmedDelete', 'groupToDisplay',
    'return ' + app.match(/deletedTransactionId=\{([^}]+)\}/)[1]);
  const bill = { id: 7 };
  const group = { id: 'g' };
  const events = [];
  const remove = mutate => onDelete(bill, group, { mutate }, 'group-details',
    route => events.push(route), value => events.push(value), result => events.push(result));

  await assert.rejects(remove(async () => { throw new Error('offline'); }), /offline/);
  assert.deepEqual(events, []);
  let confirm;
  const pending = remove(data => new Promise(resolve => { confirm = () => resolve(data); }));
  assert.deepEqual(events, []);
  confirm();
  await pending;
  assert.deepEqual(events, ['group-details', null, { id: 7, group_id: 'g' }]);
  const deleted = events.pop();
  events.length = 0;
  const opened = (id, fromEntry, selected = group) => notify(
    { useLayoutEffect: fn => fn() }, fn => fn, { kind: 'expense', transaction: { id } }, fromEntry,
    () => events.push('back'), () => {}, item => events.push(item), confirmedId(deleted, selected),
  );
  opened(8, true);
  opened(7, true, { id: 'another' });
  assert.deepEqual(events, []);
  opened(7, true);
  assert.deepEqual(events, ['back']);
  opened(7, false);
  assert.deepEqual(events, ['back', null]);
});

test('#761 the group ledger reserves its full FAB inset regardless of width, including 320 px', () => {
  const ledger = screen.slice(screen.indexOf('ref={mainListRef}'), screen.indexOf('data={listRows}'));
  assert.match(screen, /const LEDGER_FAB_INSET = 176;/);
  assert.match(ledger, /contentContainerStyle=\{\[\s*styles.scrollContent,\s*showGroupFab \? \{ paddingBottom: LEDGER_FAB_INSET \} : null,/);
  const fab = screen.slice(screen.indexOf("{showGroupFab && ("), screen.indexOf("<SafetyActionModal", screen.indexOf("{showGroupFab && (")));
  assert.ok(fab.includes("<FAB") && fab.includes("styles.fab"));
  assert.match(screen, /fab: \{[^}]*position: "absolute",[^}]*bottom: 16,/);
});
