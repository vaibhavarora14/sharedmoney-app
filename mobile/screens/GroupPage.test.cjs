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
  // Live row first; only once fetching is done does a missing bill fall back
  // (snapshot only when it may sit on an unloaded page, else the group page).
  assert.match(screen, /if \(txLoading \|\| txFetching\) return;\s+\/\/ Older than the loaded pages[^\n]*\n\s+if \(txHasNextPage && pendingEntryDetail\.snapshot\)/);
  assert.match(screen, /if \(settlementsLoading \|\| settlementsFetching\) return;\s+setPendingEntryDetail\(null\);/);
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
  assert.match(screen, /contentType: target\.kind === "expense" \? "transaction" : "settlement",/);
  assert.match(screen, /onReport=\{canReportDetail \? \(\) => openDetailSafetyAction\("report", safetySubject\) : undefined\}/);
  assert.match(screen, /onBlock=\{canReportDetail \? \(\) => openDetailSafetyAction\("block", safetySubject\) : undefined\}/);
});
