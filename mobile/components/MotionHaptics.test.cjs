const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

function load(file, requireMock) {
  const module = { exports: {} };
  const code = ts.transpileModule(readFileSync(path.join(__dirname, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function('require', 'module', 'exports', code)(requireMock, module, module.exports);
  return module.exports;
}

function haptics(os, version, { throwSync = false } = {}) {
  const calls = [];
  const motionSpec = load('../utils/motionSpec.ts', () => ({}));
  const expoHaptics = {
    ImpactFeedbackStyle: { Light: 'light' },
    NotificationFeedbackType: { Success: 'success' },
    AndroidHaptics: { Confirm: 'confirm', Context_Click: 'context-click' },
    impactAsync: (style) => { if (throwSync) throw new Error('no module'); calls.push(['impact', style]); return Promise.resolve(); },
    notificationAsync: (type) => { if (throwSync) throw new Error('no module'); calls.push(['notification', type]); return Promise.resolve(); },
    performAndroidHapticsAsync: (type) => { if (throwSync) throw new Error('no module'); calls.push(['android', type]); return Promise.reject(new Error('no vibrator')); },
  };
  const api = load('../utils/haptics.ts', (id) => {
    if (id === 'expo-haptics') return expoHaptics;
    if (id === 'react-native') return { Platform: { OS: os, Version: version } };
    if (id === './motionSpec') return motionSpec;
    throw new Error(`unexpected require ${id}`);
  });
  return { api, calls };
}

test('haptics are a no-op on web', () => {
  const { api, calls } = haptics('web', '');
  api.lightImpact();
  api.successFeedback();
  assert.deepEqual(calls, []);
});

test('iOS success uses notification success; light impact is light', () => {
  const { api, calls } = haptics('ios', '18.2');
  api.successFeedback();
  api.lightImpact();
  assert.deepEqual(calls, [['notification', 'success'], ['impact', 'light']]);
});

test('Android success uses CONFIRM on API 30+ and CONTEXT_CLICK below', () => {
  const modern = haptics('android', 34);
  modern.api.successFeedback();
  assert.deepEqual(modern.calls, [['android', 'confirm']]);
  const legacy = haptics('android', 29);
  legacy.api.successFeedback();
  assert.deepEqual(legacy.calls, [['android', 'context-click']]);
});

test('haptic failures never throw into the save flow', () => {
  const { api } = haptics('ios', '18', { throwSync: true });
  assert.doesNotThrow(() => api.successFeedback());
  assert.doesNotThrow(() => api.lightImpact());
});

test('settle success haptic fires after the save resolves, not on tap', () => {
  const source = readFileSync(path.join(__dirname, 'QuickSettleSheet.tsx'), 'utf8');
  const calls = source.match(/successFeedback\(\);/g) || [];
  assert.equal(calls.length, 2, 'one call per save path (record + settle offer)');
  for (const match of source.matchAll(/successFeedback\(\);/g)) {
    const before = source.slice(Math.max(0, match.index - 1500), match.index);
    // Inside an async save handler, after the awaited mutation and the success step.
    assert.match(before, /await (createSettlement|createSettlements|createTransaction)[\s\S]*setStep\("success"\);[^;]*$/,
      'haptic follows the awaited save and the success step');
  }
  assert.doesNotMatch(source, />✓</, 'the ✓ glyph is replaced by the drawn check');
});

test('useReduceMotion keeps the Skeleton pattern: static until known, events win', async () => {
  let state = true;
  let listener;
  let resolve;
  let cleanup;
  let removed = false;
  const api = load('../hooks/useReduceMotion.ts', (id) => {
    if (id === 'react') return {
      useState: (initial) => [state, (value) => { state = value; }],
      useEffect: (effect) => { cleanup = effect(); },
    };
    if (id === 'react-native') return {
      AccessibilityInfo: {
        addEventListener: (_name, cb) => { listener = cb; return { remove: () => { removed = true; } }; },
        isReduceMotionEnabled: () => new Promise((r) => { resolve = r; }),
      },
    };
    throw new Error(`unexpected require ${id}`);
  });
  assert.equal(api.useReduceMotion(), true, 'defaults to reduced until the preference is known');
  listener(false);
  assert.equal(state, false);
  resolve(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(state, false, 'a late initial query does not override a change event');
  cleanup();
  assert.equal(removed, true);
});
