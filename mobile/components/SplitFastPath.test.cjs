const assert = require('node:assert/strict');
const { readFileSync, existsSync, statSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');

// One-off bill fast path (redesign slice 8): Who's in,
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
    TextInput, Chip: "Chip", List: {Item:"List.Item",Icon:"List.Icon"},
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
      if (id === 'react') return { ...React, useLayoutEffect: fn => fn(), useEffect: fn => fn(), useMemo: fn => fn(), useRef: v => state[stateIndex++] ??= ({ current: v }), useState: initial => {
        const index = stateIndex++;
        if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
        return [state[index], value => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      }};
      if (id === 'react-native') return {
        Modal: 'Modal', View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable',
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
const CONTROLS = new Set(['Pressable', 'Button', 'IconButton', 'TextInput', 'TextInput.Icon']);
function unlabelledControls(tree) {
  return nodes(tree)
    .filter(n => CONTROLS.has(n.type) && !(typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.trim()))
    .map(n => `${n.type}#${n.props.testID ?? '?'}`);
}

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

test('Saved notice with "Keep them as a group" has no timer: it stays until dismissed', () => {
  const src = readFileSync(path.join(__dirname, 'SplitFastPath.tsx'), 'utf8');
  const notice = src.slice(src.indexOf('export function FastPathSavedNotice'), src.indexOf('const styles = StyleSheet.create'));
  assert.doesNotMatch(notice, /setTimeout|setInterval|useEffect/, 'no auto-hide');
  const app = readFileSync(path.join(__dirname, '..', 'App.tsx'), 'utf8');
  // Dismiss, opening Split again, and changing accounts clear it.
  assert.equal([...app.matchAll(/setFastPathSaved\(null\)/g)].length, 3);
  assert.match(app, /onDismiss=\{\(\) => setFastPathSaved\(null\)\}/);
  let dismissed = 0;
  const tree = harness().render('components/SplitFastPath.tsx', 'FastPathSavedNotice', {
    message: 'Saved · Asha and Dev owe you ₹300 each', ledgerKind: 'oneoff', autoName: 'Asha, Dev', onKeep: async () => {}, onDismiss: () => { dismissed += 1; },
  });
  assert.ok(byTestId(tree, 'fast-path-keep-group'));
  byTestId(tree, 'fast-path-saved-dismiss').props.onPress();
  assert.equal(dismissed, 1);
});

test('known people: only the expense picker asks the directory for account ids; the old request is unchanged', () => {
  const h = harness({ extraOverrides: {
    '@tanstack/react-query': { useQuery: options => options },
    '../contexts/AuthContext': { useAuth: () => ({ user: { id: 'me' } }) },
    '../supabase': { supabase: {} },
    'expo-modules-core': { requireOptionalNativeModule: () => null },
    '../utils/api': { fetchWithAuth: async () => ({}) },
  } });
  const hook = h.load('hooks/useBillSplit.ts');
  assert.equal(hook.billSplitPeoplePath(false), '/participants?directory=true');
  assert.equal(hook.billSplitPeoplePath(true), '/participants?directory=true&with_accounts=1');
  assert.deepEqual(hook.useBillSplitPeople().queryKey, ['bill-split-known-people', 'me'], 'old Split once flow keeps its request and cache');
  assert.deepEqual(hook.useBillSplitPeople({ withAccounts: true }).queryKey, ['bill-split-known-people', 'me', 'with-accounts']);
});

function picker({ multiple=false, others=[], width=393, fontScale=1, directory={}, mutations={} }={}) {
  const changes=[];
  const h=harness({width,fontScale,extraOverrides:{
    '../supabase':{supabase:{auth:{getSession:async()=>({data:{session:{user:{id:mutations.owner??'me'}}}})}}},
    '@tanstack/react-query':{onlineManager:{isOnline:()=>mutations.online!==false}},
    'react-native-safe-area-context':{SafeAreaView:'SafeAreaView'},
    '../hooks/useBillSplit':{useBillSplitPeople:()=>({data:[],...directory})},
    '../hooks/useParticipants':{fetchParticipants:mutations.roster,useUpdateParticipantContact:()=>({mutate:mutations.update})},
    '../hooks/useGroupMutations':{
      useCreateGroup:()=>({mutate:mutations.create}),useAddMember:()=>({mutate:mutations.add}),
    },
    '../utils/errorMessages':{getUserFriendlyErrorMessage:e=>e.message},
  }});
  const render=()=>h.render('components/ExpensePeople.tsx','ExpensePeople',{
    onExpired:mutations.expire,userId:'me',groups:[{id:'g',name:'Weekend'}],others,multiple,
    onGroup:(group,ids)=>changes.push({group,ids}),onPeople:people=>changes.push({people}),onClose:noop,
  });
  const button=label=>nodes(render()).find(n=>n.type==='Button' && text(n)===label);
  const field=()=>nodes(render()).find(n=>n.type==='TextInput');
  const add=name=>{field().props.onChangeText(name);button('Add '+name).props.onPress();};
  return {render,button,field,add,changes};
}

test('S3 S4 S5 S6: typing works during directory failure and duplicates are blocked',()=>{
  const p=picker({directory:{isError:true,refetch:noop}});
  assert.match(text(p.render()),/Couldn't load the people you know/);
  p.add('Asha');
  p.add('asha');
  assert.ok(text(p.render()).includes('Asha'));
  p.button('Done').props.onPress();
  assert.equal(p.changes[0].people.length,1);
  assert.equal(p.changes[0].people[0].name,'Asha');
});

test('S4 S33 S34: choosing a group is immediate and search copy fits small displays',()=>{
  for(const [width,fontScale,label] of [[320,1,'Name or search'],[390,3,'Search']]){
    const p=picker({width,fontScale});
    assert.equal(p.field().props.label,label);
    nodes(p.render()).find(n=>n.props?.title==='Weekend').props.onPress();
    assert.equal(p.changes[0].group.id,'g');
  }
});

test('S41 S42: second person requires a group only while the switch is off',async()=>{
  const others=[{key:'t:1',name:'Asha',source:'typed'},{key:'t:2',name:'Dev',source:'typed'}];
  const on=picker({others,multiple:true});
  on.button('Done').props.onPress();
  assert.deepEqual(on.changes[0].people,others);
  const p=picker({others,mutations:{
    create:async group=>({...group,id:'made'}),
    add:async row=>({id:row.fullName}),
  }});
  assert.equal(p.button('Done'),undefined);
  p.button('Create group').props.onPress();
  assert.equal(p.field().props.value,'Asha, Dev');
  p.field().props.onChangeText(' ');
  await p.button('Create group').props.onPress();
  assert.match(text(p.render()),/Add a name/);
  p.button('Not now').props.onPress();
  assert.equal(p.changes.length,0);
  p.button('Create group').props.onPress();
  await p.button('Create group').props.onPress();
  assert.equal(p.changes[0].group.id,'made');
  assert.equal(p.changes[0].ids.get('t:2'),'Dev');
  const retry=picker({others});
  nodes(retry.render()).find(n=>n.type==='Chip').props.onClose();
  retry.button('Done').props.onPress();
  assert.equal(retry.changes[0].people.length,1);
});

test('S5: twenty people is a hard limit',()=>{
  const p=picker({multiple:true,others:Array.from({length:20},(_,i)=>({key:'t:'+i,name:'Test '+i,source:'typed'}))});
  p.add('Extra');
  assert.match(text(p.render()),/20 people besides you/);
  p.button('Done').props.onPress();
  assert.equal(p.changes[0].people.length,20);
});

test("S41: a partially created group cannot add a removed member back to the split",async()=>{
  let creates=0;
  const p=picker({others:["Asha","Dev","Meera"].map(name=>({key:name,name,source:"typed"})),mutations:{
    create:async()=>({id:"group"+(++creates)}),
    add:async row=>{if(row.fullName==="Dev" && creates===1) throw Error("offline");return {id:row.fullName};},
  }});
  p.button("Create group").props.onPress();
  await p.button("Create group").props.onPress();
  assert.match(text(p.render()),/offline/);
  p.button("Not now").props.onPress();
  nodes(p.render()).find(n=>n.type==="Chip").props.onClose();
  p.button("Create group").props.onPress();
  await p.button("Create group").props.onPress();
  assert.equal(p.changes[0].group.id,"group2");
  assert.deepEqual([...p.changes[0].ids.keys()],["Dev","Meera"]);
});

test("D2 blocks email aliases and participant ID collisions",async()=>{
  for (const aliases of [true,false]){
    let creates=0;
    const p=picker({others:["Ana","Raj"].map((name,index)=>({key:name,name,source:"typed",
      email:aliases ? ["a@example.org"," A@example.org "][index]:null})),mutations:{
      create:async()=>({id:"group"+(++creates)}),add:async()=>({id:"same"}),
    }});
    p.button("Create group").props.onPress();
    await p.button("Create group").props.onPress();
    assert.equal(p.changes.length,0);
    assert.equal(creates,aliases?0:1);
    assert.match(text(p.render()),aliases?/email is already/:/same member/);
  }
});

test("offline group creation returns to the kept selection without queuing a write",async()=>{
  const p=picker({others:["Ali","Bo"].map(name=>({key:name,name,source:"typed"})),mutations:{online:false}});
  p.button("Create group").props.onPress();
  await p.button("Create group").props.onPress();
  assert.match(text(p.render()),/internet connection/);
  p.button("Not now").props.onPress();
  assert.ok(p.button("Create group"));
});
test("a hidden email is not attached to a typed name",()=>{
  const p=picker();
  p.field().props.onChangeText("Ali");
  p.button("Add email or phone").props.onPress();
  nodes(p.render()).find(n=>n.props.label==="Email").props.onChangeText("a@example.com");
  p.button("Add email or phone").props.onPress();
  p.button("Add Ali").props.onPress();
  p.button("Done").props.onPress();
  assert.ok(!p.changes[0].people[0].email);
});

test("a lost add response cannot silently reuse a group containing a removed person",async()=>{
  const p=picker({others:["Ana","Bo","Cy"].map(name=>({key:name,name,source:"typed"})),mutations:{
    create:async()=>({id:"group",name:"Weekend"}),add:async()=>{throw Error("offline")},
    roster:async()=>[{id:"viewer",user_id:"me"},{id:"Ana"}],
  }});
  p.button("Create group").props.onPress();
  await p.button("Create group").props.onPress();
  p.button("Not now").props.onPress();
  nodes(p.render()).find(n=>n.type==="Chip").props.onClose();
  p.button("Create group").props.onPress();
  await p.button("Create group").props.onPress();
  assert.match(text(p.render()),/group changed/);
  assert.deepEqual(p.changes,[]);
});

test("S29: a changed account cannot continue a pending group or contact write",async()=>{
  for (const stage of ["create","add"]) {
    const calls=[];
    const mutations={
      create:async()=>{calls.push("create");if(stage==="create") mutations.owner="other";return {id:"g"};},
      add:async()=>{calls.push("add");mutations.owner="other";return {id:"member"};},
      update:async()=>calls.push("update"),
    };
    const p=picker({others:["A","B"].map(name=>({key:name,name,phone:"1234567890",source:"typed"})),mutations});
    p.button("Create group").props.onPress();
    await p.button("Create group").props.onPress();
    assert.deepEqual(calls,stage==="create"?["create"]:["create","add"]);
    assert.equal(p.changes.length,0);
  }
});

test("S29: directory expiry transfers the live picker back to the editor once",()=>{
  const directory={isError:false};
  const events=[];
  const p=picker({directory,mutations:{expire:people=>events.push(people)}});
  p.add("Asha");
  Object.assign(directory,{isError:true,error:{status:401}});
  p.render();
  p.render();
  assert.equal(events.length,1);
  assert.equal(events[0][0].name,"Asha");
});
