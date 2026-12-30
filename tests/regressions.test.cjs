const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const {join} = require('node:path');

// Run the actual inline application script with a small DOM and storage double.
// All records and all simulated dates are synthetic.
const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const original = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const script = original.replace(/\}\)\(\);\s*$/, `
  globalThis.testApi = {
    getApp:()=>app, setApp:value=>{app=value},
    selected:()=>dateKey(selectedDate), dateKey, parseDateKey,
    numeric, aggregate, weekEntries, monthEntries, customStats, customMetricValue,
    renderWeek, renderMonth, missingBalansCsvData, parseBalansCsv, showCsvPreview,
    prepareJsonImport, importJSON, setWeek:key=>{weekAnchor=parseDateKey(key)},
    setMonth:key=>{monthAnchor=parseDateKey(key)}
  };
})();`);
const STORAGE = 'moj_balans_v1';
const fixture = (days = {}) => ({
  settings:{bmr:1500,tdee:1800,proteinTarget:100,theme:'green'},
  days, weights:{'2024-02-01':'72.50'}
});
function harness(initial = fixture()) {
  let now = new Date(2024, 1, 5, 23, 59).getTime();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  class Element {
    constructor(tag='div') {
      Object.assign(this,{tagName:tag,children:[],listeners:{},dataset:{},style:{},
        textContent:'',value:'',className:'',isConnected:true,validity:{badInput:false},disabled:false});
      const names = new Set();
      this.classList = {
        contains:name=>names.has(name), add:(...ns)=>ns.forEach(n=>names.add(n)),
        remove:(...ns)=>ns.forEach(n=>names.delete(n)), toggle:(n,v)=>v?names.add(n):names.delete(n)
      };
    }
    appendChild(el){this.children.push(el);return el;}
    append(...els){this.children.push(...els);}
    set innerHTML(v){this._html=v;this.children=[];}
    get innerHTML(){return this._html || '';}
    querySelector(){return this.span ??= new Element('span');}
    addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
    fire(name){for(const fn of this.listeners[name]??[]) fn({target:this,currentTarget:this});}
    contains(){return true;}
    setAttribute(){} removeAttribute(){}
    showModal(){this.open=true;} close(){this.open=false;}
  }
  const els=new Map();
  const get=id=>{if(!els.has(id)) els.set(id,new Element());return els.get(id);};
  const tabs=['day','week','month','custom'].map(view=>Object.assign(new Element('button'),{dataset:{view}}));
  const document=new Element('document');
  Object.assign(document,{documentElement:new Element('html'),body:new Element('body'),
    getElementById:get,createElement:tag=>new Element(tag),visibilityState:'visible',
    querySelectorAll:sel=>sel==='#mainTabs .tab'?tabs:[]});
  const window=new Element('window');
  Object.assign(window,{matchMedia:()=>({addEventListener(){}}),scrollTo(){}});
  const stored=new Map([[STORAGE,JSON.stringify(initial)]]);
  let failWrite=false, failVerify=false, verifyPending=false, writes=0;
  let confirmAllowed=true, failReadback=false, readbackPending=false;
  let failRender=false, failRollback=false, rollbackPending=false, onConfirm=null;
  let confirmations=0, failRead=false;
  const localStorage={
    getItem(key){
      if(key===STORAGE && failRead){failRead=false;throw new Error('synthetic read failure');}
      if(key===STORAGE && readbackPending){readbackPending=false;throw new Error('synthetic readback failure');}
      if(key===STORAGE && verifyPending){verifyPending=false;return 'mismatch';}
      return stored.get(key)??null;
    },
    setItem(key,val){
      if(key===STORAGE){
        if(failWrite) throw new Error('synthetic storage quota');
        if(rollbackPending) throw new Error('synthetic rollback failure');
        writes++;
        if(failVerify){failVerify=false;verifyPending=true;if(failRollback) rollbackPending=true;}
        if(failReadback){failReadback=false;readbackPending=true;}
      }
      stored.set(key,val);
    },
    removeItem:key=>stored.delete(key)
  };
  const alerts=[];
  const ctx={document,window,localStorage,navigator:{},Date:Clock,Intl,console,
    alert:msg=>alerts.push(msg),confirm:()=>{confirmations++;onConfirm?.();return confirmAllowed;},
    getComputedStyle:()=>{
      if(failRender){failRender=false;throw new Error('synthetic render failure');}
      return {getPropertyValue:()=>''};
    },
    setTimeout:fn=>fn()};
  runInNewContext(script,ctx,{filename:'index.html'});
  return {t:ctx.testApi,get,tabs,document,window,alerts,stored,
    now:(y,m,d)=>{now=new Date(y,m-1,d,8).getTime();}, writes:()=>writes,
    failWrite:()=>{failWrite=true;}, failVerify:()=>{failVerify=true;},
    failReadback:()=>{failReadback=true;}, failRead:()=>{failRead=true;}, failRender:()=>{failRender=true;},
    failRollback:()=>{failVerify=true;failRollback=true;}, cancel:()=>{confirmAllowed=false;},
    confirmations:()=>confirmations,onConfirm:fn=>{onConfirm=fn;}};
}
const plain = value => JSON.parse(JSON.stringify(value));

test('1: following today rolls over without writing; explicit day selection stays put',()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
  assert.equal(h.t.selected(),'2024-02-05');
  const before=h.stored.get(STORAGE);
  h.now(2024,2,6); h.window.fire('pageshow');
  assert.equal(h.t.selected(),'2024-02-06');
  assert.equal(h.get('kcalInput').value,'');
  assert.equal(h.t.getApp().days['2024-02-06'],undefined);
  h.get('prevDay').fire('click');
  h.now(2024,2,7); h.document.fire('visibilitychange');
  assert.equal(h.t.selected(),'2024-02-05');
  assert.equal(h.get('kcalInput').value,'123');
  h.get('todayBtn').fire('click');
  h.tabs[1].fire('click');
  h.now(2024,2,8); h.document.fire('visibilitychange');
  h.tabs[0].fire('click');
  assert.equal(h.t.selected(),'2024-02-08');
  assert.equal(h.stored.get(STORAGE),before);
  assert.equal(h.writes(),0);
});

test('1: explicit month row and completeness link never enable automatic date following',()=>{
  const h=harness(fixture({'2024-02-02':{kcal:'30',protein:''}}));
  h.tabs[2].fire('click');
  h.get('monthList').children[0].fire('click');
  h.now(2024,2,6); h.window.fire('pageshow');
  assert.equal(h.t.selected(),'2024-02-02');
  const missing=h.get('dataCompleteness').children[0].children[1].children[0].children[0];
  missing.fire('click');
  h.now(2024,2,7); h.document.fire('visibilitychange');
  assert.equal(h.t.selected(),'2024-02-02');
  assert.equal(h.writes(),0);
});

test('2: blanks, whitespace and absent fields are not zero in month rows or averages',()=>{
  const h=harness(fixture({
    '2024-02-05':{kcal:'',protein:'7'},
    '2024-02-06':{kcal:'0',protein:0},
    '2024-02-07':{kcal:'  ',protein:null},
    '2024-02-08':{kcal:'15'},
    '2024-02-09':{kcal:null,protein:'9'}
  }));
  h.t.setWeek('2024-02-05'); h.t.setMonth('2024-02-01');
  const a=plain(h.t.aggregate(h.t.weekEntries()));
  assert.deepEqual(a,{avgKcal:7.5,avgProtein:16/3,net:-3585,kcalCount:2,proteinCount:3});
  h.tabs[2].fire('click');
  const rows=h.get('monthList').children;
  assert.equal(rows.length,4);
  assert.match(rows[0].innerHTML,/<span class="r">—<\/span>/);
  assert.match(rows[1].innerHTML,/<span class="r">0<\/span>\s*<span class="r">0 g<\/span>/);
  assert.match(rows[2].innerHTML,/<span class="r">—<\/span>/);
  assert.match(rows[3].innerHTML,/<span class="r">—<\/span>/);
  h.t.renderWeek();
  const bars=h.get('weekBars').children;
  assert.match(bars[0].innerHTML,/hidden/);
  assert.match(bars[1].innerHTML,/title="0 kcal"/);
  assert.doesNotMatch(bars[1].innerHTML,/hidden/);
});

test('3: TDEE position uses the same plot percentage as bars, not the area with labels',()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'1800'},'2024-02-06':{kcal:'3600'}}));
  h.t.renderWeek();
  const bars=h.get('weekBars').children;
  assert.match(bars[0].innerHTML,/height:50%/);
  assert.match(bars[1].innerHTML,/height:100%/);
  assert.equal(h.get('weekTdeeLine').style.bottom,'50%');
  assert.equal(bars.at(-1),h.get('weekTdeeLine'));
  assert.equal(h.get('weekBarLabels').children.length,7);
  h.t.getApp().settings.tdee=900;
  h.t.renderWeek();
  assert.equal(h.get('weekTdeeLine').style.bottom,'25%');
});

test('4: CSV write failure or failed verification rolls back additions and overwrites',()=>{
  for(const [fail,button] of [['failWrite','csvOverwriteBtn'],['failVerify','csvOverwriteBtn'],['failWrite','csvAddNewBtn']]){
    const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
    const old=h.stored.get(STORAGE), original=JSON.stringify(h.t.getApp());
    const r=h.t.parseBalansCsv('datum;kcal;bilkoviny\n2024-02-05;999;\n2024-02-06;0;5');
    h.t.showCsvPreview(r);
    h[fail]();
    h.get(button).fire('click');
    assert.equal(h.stored.get(STORAGE),old);
    assert.equal(JSON.stringify(h.t.getApp()),original);
    assert.equal(h.alerts.length,1);
    assert.match(h.alerts[0],/nepodařilo bezpečně uložit/);
    assert.doesNotMatch(h.alerts[0],/dokončen/);
  }
});

test('offline cache activation retains other applications and does not access nutrition or weight storage',async()=>{
  const handlers={}, deleted=[];
  const source=readFileSync(join(__dirname,'../service-worker.js'),'utf8');
  const ctx={
    self:{addEventListener:(name,fn)=>{handlers[name]=fn;},clients:{claim:async()=>{}}},
    caches:{keys:async()=>['moj-balans-v1.5','moj-balans-v1.6','moj-balans-v1.7','moj-ritam-v1','moj-fitness-shell-v4'],
      delete:async name=>{deleted.push(name);}}
  };
  Object.defineProperty(ctx,'localStorage',{get:()=>assert.fail('Cache activation must not touch saved records')});
  runInNewContext(source,ctx);
  await new Promise(resolve=>handlers.activate({waitUntil:resolve}));
  assert.deepEqual(deleted,['moj-balans-v1.5','moj-balans-v1.6']);
});
test('4: successful CSV persists only supplied fields, preserving weights and settings',()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
  h.t.showCsvPreview(h.t.parseBalansCsv('datum;kcal;bilkoviny\n2024-02-05;0;\n2024-02-06;;5,25'));
  h.get('csvOverwriteBtn').fire('click');
  assert.deepEqual(JSON.parse(h.stored.get(STORAGE)),fixture({
    '2024-02-05':{kcal:'0',protein:'4'},'2024-02-06':{kcal:'',protein:'5.25'}
  }));
  assert.match(h.alerts[0],/Přidáno: 1, aktualizováno: 1/);
});

test('5: all statistics use identical finite nonnegative validation; historic invalid values stay untouched',()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'-5',protein:'-2'},'2024-02-06':{kcal:0,protein:'0'},'2024-02-07':{kcal:'20',protein:'1,5'}}));
  for(const bad of ['', ' ', null,undefined,'-1',-1,'text','Infinity','0x10',false,[],{}]){
    assert.equal(h.t.numeric(bad),null);
    assert.equal(h.t.customMetricValue(bad),null);
  }
  for(const [raw,n] of [[0,0],['0',0],['-0',0],['1,5',1.5],['1.5',1.5],['1e3',1000]]){
    assert.equal(h.t.numeric(raw),n);
    assert.equal(h.t.customMetricValue(raw),n);
  }
  const before=h.stored.get(STORAGE);
  const a=plain(h.t.aggregate(h.t.weekEntries()));
  const b=plain(h.t.customStats(h.t.parseDateKey('2024-02-05'),h.t.parseDateKey('2024-02-11')));
  delete b.totalDays;
  assert.deepEqual(a,b);
  assert.deepEqual(a,{avgKcal:10,avgProtein:0.75,net:-3580,kcalCount:2,proteinCount:2});
  assert.deepEqual(plain(h.t.missingBalansCsvData(h.t.parseDateKey('2024-02-05'),h.t.parseDateKey('2024-02-05'))[0].fields),['kcal','bílkoviny']);
  assert.equal(h.get('dayBalance').textContent,'—');
  assert.equal(h.stored.get(STORAGE),before);
  assert.equal(h.t.getApp().days['2024-02-05'].kcal,'-5');
  const invalid=h.t.parseBalansCsv('datum;kcal;bilkoviny\n2024-02-05;-1;3\n2024-02-06;3;-2');
  assert.equal(invalid.rows.length,0); assert.equal(invalid.errors.length,2);
  h.get('nextDay').fire('click');
  for(const [id,field] of [['kcalInput','kcal'],['proteinInput','protein']]){
    const input=h.get(id);
    input.value='-2';input.fire('input');
    assert.equal(String(h.t.getApp().days['2024-02-06'][field]),'0');
    input.value='';input.validity.badInput=true;input.fire('input');
    assert.equal(String(h.t.getApp().days['2024-02-06'][field]),'0');
  }
  assert.equal(h.writes(),0);
});

test('5: daily input can save real zeros and clear either field independently',()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
  const kcal=h.get('kcalInput'), protein=h.get('proteinInput');
  kcal.value='0';kcal.fire('input');
  protein.value='0';protein.fire('input');
  assert.deepEqual(JSON.parse(h.stored.get(STORAGE)).days['2024-02-05'],{kcal:'0',protein:'0'});
  kcal.value='';kcal.fire('input');
  assert.deepEqual(JSON.parse(h.stored.get(STORAGE)).days['2024-02-05'],{kcal:'',protein:'0'});
  assert.equal(h.get('dayBalance').textContent,'—');
  protein.value='';protein.fire('input');
  assert.deepEqual(JSON.parse(h.stored.get(STORAGE)).days['2024-02-05'],{kcal:'',protein:''});
});

test('6: date-only CSV rows are ignored, zeros and single nutrients count, existing invalid data is protected in add-only',()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'-5',protein:''},'2024-02-06':{kcal:null}}));
  const r=h.t.parseBalansCsv('datum;kcal;bilkoviny\n2024-02-05;1;\n2024-02-06;0;\n2024-02-07;;\n2024-02-07;;0\n2024-02-08; ; ');
  assert.equal(r.rows.length,3);assert.equal(r.errors.length,0);
  assert.equal(r.newCount,2);assert.equal(r.existing,1);
  h.t.showCsvPreview(r);h.get('csvAddNewBtn').fire('click');
  assert.equal(h.t.getApp().days['2024-02-05'].kcal,'-5');
  assert.equal(h.t.getApp().days['2024-02-06'].kcal,'0');
  assert.equal(h.t.getApp().days['2024-02-07'].protein,'0');
  assert.equal(h.t.getApp().days['2024-02-08'],undefined);
  assert.match(h.alerts[0],/Přidáno: 2, aktualizováno: 0, přeskočeno: 1/);
});

test('7: one recorded day has correct singular grammar in week and month',()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'0',protein:''}}));
  h.t.renderWeek(); h.t.renderMonth();
  for(const id of ['weekAvgBalanceNote','monthAvgBalanceNote']) assert.equal(h.get(id).textContent,'počítáno z 1 zapsaného dne');
  h.t.getApp().days['2024-02-06']={kcal:'20',protein:''};
  h.t.renderWeek(); h.t.renderMonth();
  for(const id of ['weekAvgBalanceNote','monthAvgBalanceNote']) assert.equal(h.get(id).textContent,'počítáno z 2 zapsaných dnů');
});

test('older wrapped and bare JSON backups preserve current weights and raw historical fields; failure preserves full app',async()=>{
  const legacy={settings:fixture().settings,days:{'2024-02-02':{kcal:'-2',protein:'0'},'2024-02-03':{protein:'1,5'}}};
  for(const wrapped of [false,true]){
    const text=JSON.stringify(wrapped?{app:'Moj balans',version:1,data:legacy}:legacy);
    const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
    assert.deepEqual(plain(h.t.prepareJsonImport(text).data),{...legacy,weights:fixture().weights});
    await h.t.importJSON({text:async()=>text});
    assert.deepEqual(JSON.parse(h.stored.get(STORAGE)),{...legacy,weights:fixture().weights});
    const bad=harness();
    const old=bad.stored.get(STORAGE);
    bad.failWrite();
    await bad.t.importJSON({text:async()=>text});
    assert.equal(bad.stored.get(STORAGE),old);
    assert.deepEqual(plain(bad.t.getApp()),fixture());
    assert.match(bad.alerts[0],/nepodařilo bezpečně uložit/);
  }
});

const jsonFile = payload => ({text:async()=>JSON.stringify(payload)});
const wrapped = (data,version=2) => ({app:'Moj balans',version,data});

test('B-02: current v2 JSON restores all records and canonical settings in one verified write',async()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
  const data={settings:{bmr:'1450',tdee:'1900',proteinTarget:'95,5',theme:'sea'},
    days:{'2024-02-29':{kcal:0,protein:'0'},'2024-03-01':{kcal:'123.5',protein:'  '}},
    weights:{'2024-02-29':'70,50','2024-03-01':71}};
  await h.t.importJSON(jsonFile(wrapped(data)));
  const expected={...data,settings:{bmr:1450,tdee:1900,proteinTarget:95.5,theme:'sea'},
    weights:{'2024-02-29':'70.50','2024-03-01':'71'}};
  assert.deepEqual(JSON.parse(h.stored.get(STORAGE)),expected);
  assert.deepEqual(plain(h.t.getApp()),expected);
  assert.equal(h.writes(),1);
  assert.equal(h.alerts.at(-1),'Záloha byla načtena.');
  const reopened=harness(JSON.parse(h.stored.get(STORAGE)));
  assert.deepEqual(plain(reopened.t.getApp()),expected);
});

test('B-02: historical removed themes, missing settings fields, missing daily fields and raw values remain compatible',async()=>{
  for(const theme of ['blue','darkblue','neutral','pastel',undefined]){
    for(const version of [1,2,null]){
      const h=harness();
      const legacy={settings:theme===undefined?{}:{theme},days:{
        '2024-02-01':{kcal:'-5',protein:null},
        '2024-02-02':{protein:'legacy text'},
        '2024-02-03':{kcal:-2},
        '2024-02-04':{},
        '2024-02-05':{kcal:0,protein:'1,5',legacyTag:'synthetic'}
      }};
      await h.t.importJSON(jsonFile(version===null?legacy:wrapped(legacy,version)));
      const expected={...legacy,settings:{bmr:1562,tdee:1800,proteinTarget:100,theme:'green'},weights:fixture().weights};
      assert.deepEqual(JSON.parse(h.stored.get(STORAGE)),expected);
      assert.deepEqual(plain(h.t.getApp()),expected);
      assert.equal(h.alerts.at(-1),'Záloha byla načtena.');
    }
  }
});

test('B-02: missing weights preserves current history; explicitly empty weights is a valid, confirmed replacement',async()=>{
  const current={...fixture(),weights:{'2024-02-01':'71.50','2024-02-02':'71.25'}};
  for(const version of [1,2,null]){
    const h=harness(current);
    const data={settings:current.settings,days:{}};
    await h.t.importJSON(jsonFile(version===null?data:wrapped(data,version)));
    assert.deepEqual(JSON.parse(h.stored.get(STORAGE)).weights,current.weights);
    assert.deepEqual(plain(h.t.getApp().weights),current.weights);
  }
  const h=harness(current);
  await h.t.importJSON(jsonFile(wrapped({...current,weights:{}})));
  assert.deepEqual(JSON.parse(h.stored.get(STORAGE)).weights,{});
  assert.equal(h.confirmations(),1);
});

test('B-02: rejects wrong app, unsupported version, invalid envelopes and malformed JSON without confirming or writing',async()=>{
  const valid=fixture();
  const inputs=[
    'not JSON','null','[]','42',
    JSON.stringify({...wrapped(valid),app:'Synthetic other app'}),
    JSON.stringify(wrapped(valid,999)),
    JSON.stringify(wrapped(valid,'2')),
    JSON.stringify({data:valid}),
    JSON.stringify({app:'Moj balans',data:valid}),
    JSON.stringify({version:2,data:valid}),
    JSON.stringify({...valid,app:'Synthetic other app',version:2}),
    JSON.stringify(wrapped(null)),
    JSON.stringify(wrapped([]))
  ];
  for(const text of inputs){
    const h=harness(), before=h.stored.get(STORAGE), memory=plain(h.t.getApp());
    await h.t.importJSON({text:async()=>text});
    assert.equal(h.confirmations(),0,text);
    assert.equal(h.writes(),0,text);
    assert.equal(h.stored.get(STORAGE),before,text);
    assert.deepEqual(plain(h.t.getApp()),memory,text);
    assert.match(h.alerts.at(-1),/Import se nepodařil/);
  }
});

test('B-02: rejects invalid settings, days, dates and weight types before persistence',async()=>{
  const bad=[
    {settings:null},{settings:[]},{settings:'text'},
    {settings:{tdee:{toString:null,valueOf:null}}},
    {settings:{bmr:-1}},{settings:{tdee:0}},{settings:{proteinTarget:'not numeric'}},
    {settings:{theme:'unsupported'}},{settings:{theme:null}},{settings:{tdee:true}},
    {days:null},{days:[]},{days:'text'},
    {days:{'not-a-date':{kcal:'1'}}},{days:{'2023-02-29':{protein:'1'}}},
    {days:{'0100-01-01':{kcal:'1'}}},{days:{'2024-02-05':null}},
    {days:{'2024-02-05':[]}},{days:{'2024-02-05':1}},
    {days:{'2024-02-05':{kcal:{toString:null,valueOf:null}}}},
    {days:{'2024-02-05':{protein:[]}}},{days:{'2024-02-05':{kcal:false}}},
    {weights:null},{weights:[]},{weights:{'2024-02-30':'42'}},
    {weights:{'2024-02-05':[42]}},{weights:{'2024-02-05':'-1'}},
    {weights:{'2024-02-05':false}}
  ];
  for(const changes of bad){
    const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
    const before=h.stored.get(STORAGE), memory=plain(h.t.getApp());
    await h.t.importJSON(jsonFile(wrapped({...fixture(),...changes})));
    assert.equal(h.confirmations(),0,JSON.stringify(changes));
    assert.equal(h.writes(),0,JSON.stringify(changes));
    assert.equal(h.stored.get(STORAGE),before);
    assert.deepEqual(plain(h.t.getApp()),memory);
    assert.match(h.alerts.at(-1),/Import se nepodařil/);
  }
  // JSON.parse accepts overflowing numeric literals as Infinity; these
  // must not be silently converted to null on serialization.
  for(const text of [
    '{"settings":{"tdee":1e999},"days":{}}',
    '{"settings":{},"days":{"2024-02-05":{"kcal":1e999}}}',
    '{"settings":{},"days":{},"legacyMeta":{"number":1e999}}'
  ]){
    const h=harness(), before=h.stored.get(STORAGE);
    await h.t.importJSON({text:async()=>text});
    assert.equal(h.stored.get(STORAGE),before);
    assert.equal(h.writes(),0);
    assert.equal(h.confirmations(),0);
  }
});

test('B-02: cancelling a valid import or failing to read the file leaves the full prior state unchanged',async()=>{
  for(const fail of ['cancel','file']){
    const h=harness(fixture({'2024-02-05':{kcal:'123'}}));
    const before=h.stored.get(STORAGE), state=plain(h.t.getApp());
    if(fail==='cancel') h.cancel();
    await h.t.importJSON(fail==='cancel'?jsonFile(wrapped({...fixture(),weights:{}})):
      {text:async()=>{throw new Error('synthetic read interruption')}});
    assert.equal(h.writes(),0);
    assert.equal(h.stored.get(STORAGE),before);
    assert.deepEqual(plain(h.t.getApp()),state);
    assert.equal(h.confirmations(),fail==='cancel'?1:0);
    assert.ok(!h.alerts.includes('Záloha byla načtena.'));
  }
});

test('B-02: write, readback mismatch, thrown readback and subsequent render failures preserve old data and never report success',async()=>{
  for(const mode of ['failWrite','failVerify','failReadback','failRender','failRead']){
    const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
    const before=h.stored.get(STORAGE), state=plain(h.t.getApp());
    h[mode]();
    await h.t.importJSON(jsonFile(wrapped({...fixture({'2024-02-05':{kcal:'42'}}),weights:{}})));
    assert.equal(h.stored.get(STORAGE),before,mode);
    assert.deepEqual(plain(h.t.getApp()),state,mode);
    assert.ok(!h.alerts.includes('Záloha byla načtena.'),mode);
    if(['failRender','failRead','failWrite'].includes(mode)) assert.equal(h.writes(),0,mode);
  }
});

test('B-02: if storage also refuses rollback, keep original in-memory data and explicitly report unverified recovery',async()=>{
  const h=harness(fixture({'2024-02-05':{kcal:'123',protein:'4'}}));
  const state=plain(h.t.getApp());
  h.failRollback();
  await h.t.importJSON(jsonFile(wrapped({...fixture(),weights:{}})));
  assert.deepEqual(plain(h.t.getApp()),state);
  assert.match(h.alerts.at(-1),/obnovu původního zápisu nelze ověřit/);
  assert.ok(!h.alerts.includes('Záloha byla načtena.'));
});

test('B-02: stale weight history and changes during confirmation never cause a competing snapshot to be overwritten',async()=>{
  const latest={...fixture(),weights:{'2024-02-05':'75.50'}};
  const competing=JSON.stringify(latest);
  for(const mode of ['before','during']){
    const h=harness(), before=plain(h.t.getApp());
    if(mode==='before') h.stored.set(STORAGE,competing);
    else h.onConfirm(()=>h.stored.set(STORAGE,competing));
    await h.t.importJSON(jsonFile(wrapped({settings:fixture().settings,days:{}},1)));
    assert.equal(h.stored.get(STORAGE),competing);
    assert.equal(h.writes(),0);
    assert.deepEqual(plain(h.t.getApp()),before);
    assert.match(h.alerts.at(-1),/změnila/);
  }
});

test('B-02: failed verification restores an originally absent storage key',async()=>{
  const h=harness();
  const state=plain(h.t.getApp());
  h.stored.delete(STORAGE);
  h.failVerify();
  await h.t.importJSON(jsonFile(wrapped(fixture({'2024-02-05':{kcal:'42'}}))));
  assert.equal(h.stored.has(STORAGE),false);
  assert.deepEqual(plain(h.t.getApp()),state);
  assert.ok(!h.alerts.includes('Záloha byla načtena.'));
});
