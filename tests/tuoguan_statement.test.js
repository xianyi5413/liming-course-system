const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const TG = require('../src/domain/tuoguan');
const { account } = require('../src/domain/tuoguan_account');
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON;CREATE TABLE teachers(id INTEGER PRIMARY KEY,name TEXT)'); TG.migrate(db);
  t.after(() => db.close());
  const store = TG.createStore(db), write = (a,b) => store.mutate(a,{...b,request_id:crypto.randomUUID()},'合成账单');
  write('student',{name:'合成账单',grade:'初一',start_date:'2025-12-01'});
  write('student',{name:'合成账单',grade:'初二'});
  const money = (date,actual,gift=0,kind='充值') => write('money',{student_id:1,date,actual_amount:actual,gift_amount:gift,kind,method:'微信',notes:'合成资金'});
  const attend = (date,status='出勤',version=0) => write('attendance',{date,rows:[{student_id:1,status,version}]});
  const query = (start,end) => store.studentStatement(1,{mode:'range',start,end});
  return { db,store,write,money,attend,query };
}
function reconciles(s) {
  assert.equal(s.opening_actual+s.actual_recharge-s.actual_refund+s.actual_adjustment-s.actual_consumption+s.prior_debt_gift_offset,s.actual_balance);
  assert.equal(s.opening_gift+s.gift_recharge-s.gift_refund+s.gift_adjustment-s.gift_consumption-s.prior_debt_gift_offset,s.gift_balance);
  assert.equal(s.actual_consumption+s.gift_consumption,s.fee);
}
test('range single day, partial month, full month and cross-year match replay cutoffs without balance summation', t => {
  const f=fixture(t);
  f.money('2025-12-01',10000,3000); f.attend('2025-12-02'); f.attend('2025-12-03','请假');
  f.attend('2026-01-02'); f.money('2026-01-03',4000,2000); f.money('2026-01-04',500,100,'退款');
  const ledger=f.store.all('SELECT * FROM tg_ledger ORDER BY id'),raw=JSON.stringify(ledger);
  for (const [start,end] of [['2025-12-02','2025-12-02'],['2025-12-02','2025-12-31'],['2025-12-01','2025-12-31'],['2025-12-03','2026-01-04'],['2026-01-03','2026-01-31']]) {
    const r=f.query(start,end),s=r.summary,previous=new Date(Date.parse(start+'T00:00:00Z')-86400000).toISOString().slice(0,10);
    const a=account(ledger,end.slice(0,7),end),b=account(ledger,previous.slice(0,7),previous);
    assert.deepEqual([s.opening_actual,s.opening_gift,s.actual_balance,s.gift_balance],[b.actual_balance,b.gift_balance,a.actual_balance,a.gift_balance]);
    reconciles(s); assert.ok(r.attendance.every(a=>a.date>=start&&a.date<=end));
  }
  const full=f.query('2025-12-01','2025-12-31').summary,monthly=account(ledger,'2025-12');
  for(const key of ['fee','actual_consumption','gift_consumption','actual_recharge','gift_recharge','actual_balance','gift_balance']) assert.equal(full[key],monthly[key],key);
  assert.equal(JSON.stringify(f.store.all('SELECT * FROM tg_ledger ORDER BY id')),raw);
});
test('gift repaying pre-range debt is an explicit opening-debt offset rather than negative period consumption', t => {
  const f=fixture(t); f.attend('2026-01-01'); f.attend('2026-01-15'); f.money('2026-01-20',0,8000);
  const full=f.query('2026-01-01','2026-01-31').summary;
  assert.deepEqual([full.actual_consumption,full.gift_consumption,full.prior_debt_gift_offset],[2000,8000,0]);
  const partial=f.query('2026-01-15','2026-01-20').summary;
  assert.deepEqual([partial.opening_actual,partial.fee,partial.actual_consumption,partial.gift_consumption,partial.prior_debt_gift_offset,partial.actual_balance],[-5000,5000,2000,3000,5000,-2000]);
  const repayment=f.query('2026-01-16','2026-01-20').summary;
  assert.deepEqual([repayment.fee,repayment.actual_consumption,repayment.gift_consumption,repayment.prior_debt_gift_offset],[0,0,0,8000]);
  for(const s of [full,partial,repayment])reconciles(s);
});
test('cross-month opening debt, gift settlement and later cash retain the existing monthly FIFO contract', t => {
  const f=fixture(t); f.attend('2025-12-31'); f.money('2026-01-02',1000,6000);f.attend('2026-01-04');
  const r=f.query('2025-12-31','2026-01-31');
  assert.deepEqual(r.months,['2025-12','2026-01']);
  assert.equal(r.summary.prior_debt_gift_offset,4000);reconciles(r.summary);
  const january=f.query('2026-01-01','2026-01-31').summary;
  assert.equal(january.opening_actual,-5000);reconciles(january);
});
test('historical attendance reversal and replaced or voided funding keep original amounts and effective records', t => {
  const f=fixture(t);f.money('2026-01-01',10000,3000);f.attend('2026-01-02');f.attend('2026-01-02','请假',1);
  let row=f.store.get("SELECT * FROM tg_ledger WHERE kind='充值' ORDER BY id DESC LIMIT 1");
  f.write('money-edit',{id:row.id,version:row.version,student_id:1,date:'2026-01-01',kind:'充值',actual_amount:9000,gift_amount:2000,method:'现金',notes:'更正'});
  f.money('2026-01-03',99,1);row=f.store.get("SELECT * FROM tg_ledger WHERE kind='充值' ORDER BY id DESC LIMIT 1");
  f.write('money-delete',{records:[{id:row.id,version:row.version}]});
  f.money('2026-01-04',1000,500,'退款');
  const r=f.query('2026-01-01','2026-01-31');
  assert.equal(r.summary.fee,2500);assert.equal(r.summary.actual_recharge,9000);assert.equal(r.summary.refund,1500);
  assert.equal(r.records.length,2);assert.deepEqual(r.records.map(x=>x.kind),['充值','退款']);assert.equal(r.records[0].method,'现金');
  assert.ok(r.records.every(x=>!('id' in x)&&!('actor' in x)&&!('version' in x)));reconciles(r.summary);
});
test('all range uses only student-specific participation and real attendance, caps open periods today and never fabricates attendance', t => {
  const f=fixture(t);const noDates=f.store.studentStatement(2,{mode:'all',today:'2026-12-03'});
  assert.equal(noDates.range.empty,true);assert.equal(noDates.summary,null);
  const open=f.store.studentStatement(1,{mode:'all',today:'2026-12-03'});
  assert.deepEqual(open.range,{mode:'all',start:'2025-12-01',end:'2026-12-03',empty:false});assert.equal(open.attendance.length,0);
  f.db.exec("UPDATE tg_periods SET end_date='2025-12-15' WHERE student_id=1");
  f.write('period',{student_id:1,start_date:'2026-01-03',end_date:'2026-01-10',grade:'初二',status:'在托'});
  f.attend('2026-01-04');
  const history=f.store.studentStatement(1,{mode:'all',today:'2026-12-03'});
  assert.equal(history.range.end,'2026-01-10');assert.equal(history.attendance.length,1);assert.deepEqual(history.grades,['初一','初二']);
  assert.equal(f.store.studentStatement(2,{mode:'all'}).attendance.length,0);
  f.write('period',{student_id:1,start_date:'2027-01-03',grade:'初二',status:'在托'});
  assert.equal(f.store.studentStatement(1,{mode:'all',today:'2026-12-03'}).range.end,'2026-01-10');
});
test('maximum supported year finishes at the ending month without advancing to a five-digit year', t => {
  const { monthsBetween, validDate } = require('../src/domain/tuoguan_statement');
  assert.equal(validDate('9999-12-31'), true);
  assert.deepEqual(monthsBetween('9999-12-01', '9999-12-31'), ['9999-12']);
  assert.deepEqual(monthsBetween('9999-11-30', '9999-12-31'), ['9999-11', '9999-12']);
  const f = fixture(t), report = f.query('9999-12-01', '9999-12-31');
  assert.deepEqual(report.months, ['9999-12']);
  assert.equal(report.summary.fee, 0);
  reconciles(report.summary);
});

test('range validation rejects invalid/reversed dates and missing students', t => {
  const f=fixture(t);
  for(const [start,end] of [['2026-02-30','2026-03-01'],['2026-01-02','2026-01-01'],['','2026-01-01']]) assert.throws(()=>f.query(start,end),e=>e.status===400);
  assert.throws(()=>f.store.studentStatement(99,{mode:'all'}),e=>e.status===404);
  assert.throws(()=>f.store.studentStatement(1,{mode:'forged'}),e=>e.status===400);
});

test('statement API permits student or summary readers while preserving page, write and readonly boundaries', async t => {
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const {spawn,spawnSync}=require('node:child_process'),{freePort}=require('./helpers/chrome_cdp');
  const root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'tg-statement-api-')),port=await freePort();
  const env={...process.env,DATA_DIR:dir,DB_PATH:path.join(dir,'fixture.sqlite'),PORT:String(port),HOST:'127.0.0.1',SESSION_COOKIE_SECURE:'false'};
  const init=spawnSync(process.execPath,['src/server.js','--init-db'],{cwd:root,env,encoding:'utf8',windowsHide:true});assert.equal(init.status,0,init.stderr);
  const db=new DatabaseSync(env.DB_PATH),store=TG.createStore(db);
  const mutate=(action,body)=>store.mutate(action,{...body,request_id:crypto.randomUUID()},'合成');
  mutate('student',{name:'接口合成',grade:'初一',start_date:'2026-01-01'});
  mutate('student',{name:'接口合成',grade:'初二',start_date:'2026-01-01'});
  mutate('money',{student_id:1,date:'2026-01-01',kind:'充值',actual_amount:10000,gift_amount:2000,method:'微信'});
  mutate('attendance',{date:'2026-01-02',rows:[{student_id:1,status:'出勤',version:0}]});
  const roles=[['summary',['tgSummary'],0],['students',['tgStudents'],0],['both',['tgStudents','tgSummary'],0],['readonly',['tgSummary'],1],['readonlyStudents',['tgStudents'],1],['attendance',['tgAttendance'],0],['ledger',['tgLedger'],0],['none',['dashboard'],0]];
  for(const [username,pages,readonly] of roles){
    const code='fixture_'+username;
    db.prepare('INSERT INTO roles(code,name,readonly) VALUES(?,?,?)').run(code,code,readonly);
    for(const page of pages)db.prepare('INSERT INTO role_permissions(role_code,permission_key,enabled) VALUES(?,?,1)').run(code,page);
    db.prepare("INSERT INTO users(username,display_name,role,password_hash) SELECT ?,?,?,password_hash FROM users WHERE username='boss'").run(username,username,code);
  }
  const evidence=()=>JSON.stringify(['tg_students','tg_periods','tg_attendance','tg_ledger','tg_rules','tg_audit','tg_requests','roles','role_permissions','user_page_permissions'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()));
  const server=spawn(process.execPath,['src/server.js'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
  t.after(async()=>{if(server.exitCode==null){const end=new Promise(r=>server.once('exit',r));server.kill();await end;}db.close();});
  for(let i=0;i<150;i++){try{if((await fetch(`http://127.0.0.1:${port}/api/version`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,50));}
  const before=evidence();
  const expected=store.studentStatement(1,{mode:'range',start:'2026-01-01',end:'2026-02-01'});
  assert.equal(expected.summary.fee,5000);assert.equal(expected.summary.actual_recharge,10000);assert.equal(expected.summary.gift_recharge,2000);
  for(const [username,pages,readonly] of roles){
    const login=await fetch(`http://127.0.0.1:${port}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password:'123456'})});assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    const request=(route,body)=>fetch(`http://127.0.0.1:${port}/api/tuoguan/`+route,{method:body?'POST':'GET',headers:{cookie,'content-type':'application/json'},body:body?JSON.stringify({...body,request_id:crypto.randomUUID()}):undefined});
    const canRead=pages.some(p=>['tgStudents','tgSummary'].includes(p));
    const result=await request('student-statement?student_id=1&mode=range&start=2026-01-01&end=2026-02-01&summary=1&page=tgSummary');
    assert.equal(result.status,canRead?200:403,username);
    if(canRead){
      assert.deepEqual(await result.json(),JSON.parse(JSON.stringify(expected)),username);
      const other=await request('student-statement?student_id=2&mode=range&start=2026-01-01&end=2026-02-01');assert.equal(other.status,200);
      const detail=await other.json();assert.equal(detail.student.id,2);assert.equal(detail.summary.fee,0);assert.equal(detail.records.length,0);
      assert.equal((await request('student-statement?student_id=999&mode=all')).status,404);
      assert.equal((await request('student-statement?mode=all')).status,404);
    }
    // Reading a single statement does not grant the other page or full financial snapshots.
    for(const page of ['tgStudents','tgSummary','tgLedger','tgSettings'])assert.equal((await request('snapshot?month=2026-01&view='+page)).status,pages.includes(page)?200:403,username+':'+page);
    if(!pages.includes('tgLedger'))for(const action of ['money','money-edit','money-delete'])assert.equal((await request(action,{page:'tgSummary',student_id:1,actual_amount:1})).status,403,username+':'+action);
    assert.equal((await request('rule',{page:'tgStudents'})).status,403,username+':rule');
    if(readonly||!pages.includes('tgStudents'))assert.equal((await request('student',{id:1,version:1,name:'不应修改',grade:'初一',page:'tgStudents'})).status,403,username+':student');
    if(readonly)for(const action of ['attendance','period','calendar'])assert.equal((await request(action,{student_id:1,page:'tgStudents'})).status,403,username+':'+action);
  }
  assert.equal(evidence(),before);
  assert.equal(require('../src/excel/full_backup').FORMAT_VERSION,15);
  assert.match(fs.readFileSync(path.join(root,'src/domain/tuoguan_transfer.js'),'utf8'),/const VERSION = 7;/);
  assert.deepEqual(require('../src/domain/tuoguan_permissions').pages,['tgAttendance','tgStudents','tgLedger','tgSummary','tgSettings']);
});
