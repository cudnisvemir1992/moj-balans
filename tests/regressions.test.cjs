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
  const localStorage={
    getItem(key){
      if(key===STORAGE && verifyPending){verifyPending=false;return 'mismatch';}
      return stored.get(key)??null;
    },
    setItem(key,val){
      if(key===STORAGE){
        if(failWrite) throw new Error('synthetic storage quota');
        writes++;
        if(failVerify){failVerify=false;verifyPending=true;}
      }
      stored.set(key,val);
    },
    removeItem:key=>stored.delete(key)
  };
  const alerts=[];
  const ctx={document,window,localStorage,navigator:{},Date:Clock,Intl,console,
    alert:msg=>alerts.push(msg),confirm:()=>true,getComputedStyle:()=>({getPropertyValue:()=>''}),
    setTimeout:fn=>fn()};
  runInNewContext(script,ctx,{filename:'index.html'});
  return {t:ctx.testApi,get,tabs,document,window,alerts,stored,
    now:(y,m,d)=>{now=new Date(y,m-1,d,8).getTime();}, writes:()=>writes,
    failWrite:()=>{failWrite=true;}, failVerify:()=>{failVerify=true;}};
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
    caches:{keys:async()=>['moj-balans-v1.5','moj-balans-v1.6','moj-ritam-v1','moj-fitness-shell-v4'],
      delete:async name=>{deleted.push(name);}}
  };
  Object.defineProperty(ctx,'localStorage',{get:()=>assert.fail('Cache activation must not touch saved records')});
  runInNewContext(source,ctx);
  await new Promise(resolve=>handlers.activate({waitUntil:resolve}));
  assert.deepEqual(deleted,['moj-balans-v1.5']);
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
