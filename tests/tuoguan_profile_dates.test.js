const {before,after,test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process'),{DatabaseSync,backup}=require('node:sqlite');
const TG=require('../src/domain/tuoguan'),T=require('../src/domain/tuoguan_transfer'),Excel=require('../src/excel/full_backup'),Codec=require('../src/excel/xlsx_codec');
const {freePort,launchBrowser}=require('./helpers/chrome_cdp');
const root=path.resolve(__dirname,'..');let dir,db,store,env,server,port,cookie;
const write=(action,body)=>store.mutate(action,{...body,request_id:crypto.randomUUID()},'合成日期管理员');
const student=()=>db.prepare('SELECT * FROM tg_students WHERE id=1').get();
const edit=body=>write('student',{...student(),...body});
const financial=()=>JSON.stringify(Object.fromEntries(['tg_attendance','tg_ledger','tg_periods'].map(t=>[t,db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all()])));
before(async()=>{
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'tg-profile-dates-'));port=await freePort();env={...process.env,DATA_DIR:dir,DB_PATH:path.join(dir,'fixture.sqlite'),PORT:String(port),HOST:'127.0.0.1',SESSION_COOKIE_SECURE:'false'};
 const init=spawnSync(process.execPath,['src/server.js','--init-db'],{cwd:root,env,encoding:'utf8',windowsHide:true});assert.equal(init.status,0,init.stderr);
 db=new DatabaseSync(env.DB_PATH);store=TG.createStore(db);
 write('student',{name:'合成日期学生',grade:'初一',start_date:'2026-09-01'});
 write('money',{student_id:1,date:'2026-09-01',kind:'充值',actual_amount:10000,gift_amount:2000});
 for(const date of ['2026-09-02','2026-09-10'])write('attendance',{date,rows:[{student_id:1,status:'出勤',version:0}]});
 db.exec("INSERT INTO users(username,display_name,role,password_hash,permission_override_enabled) SELECT 'date-profile','合成档案账号','academic',password_hash,1 FROM users WHERE username='boss'; INSERT INTO user_page_permissions(user_id,permission_key,enabled) SELECT id,'tgStudents',1 FROM users WHERE username='date-profile'; INSERT INTO users(username,display_name,role,password_hash,readonly_override,permission_override_enabled) SELECT 'date-readonly','合成只读','academic',password_hash,1,1 FROM users WHERE username='boss'; INSERT INTO user_page_permissions(user_id,permission_key,enabled) SELECT id,'tgStudents',1 FROM users WHERE username='date-readonly';");
 server=spawn(process.execPath,['src/server.js'],{cwd:root,env,stdio:'ignore',windowsHide:true});
 for(let i=0;i<150;i++){try{if((await fetch(`http://127.0.0.1:${port}/api/version`)).ok)break}catch{}await new Promise(r=>setTimeout(r,50))}
 cookie=await login('date-profile');
});
after(async()=>{db?.close();if(server?.exitCode==null){const done=new Promise(r=>server.once('exit',r));server.kill();await done}});
async function login(username){const r=await fetch(`http://127.0.0.1:${port}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password:'123456'})});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0]}
async function api(route,body,auth=cookie){const r=await fetch(`http://127.0.0.1:${port}/api/tuoguan/${route}`,{method:body?'POST':'GET',headers:{cookie:auth,'content-type':'application/json'},body:body?JSON.stringify({...body,request_id:crypto.randomUUID()}):undefined});return {status:r.status,data:await r.json()}}

test('profile corrections validate bounds, preserve real attendance and funds, clear to auto and audit source',async()=>{
 const before=financial(),old=student();
 let result=await api('student',{...old,first_date_override:'2026-09-01',last_date_override:'2026-09-12'});assert.equal(result.status,200,JSON.stringify(result.data));
 assert.equal(result.data.date_override_actor,'date-profile');assert.ok(result.data.date_override_at);
 assert.equal(financial(),before);
 const snap=(await api('snapshot?view=tgStudents&month=2026-09')).data.students[0];
 assert.equal(snap.first_attendance_date,'2026-09-02');assert.equal(snap.last_attendance_date,'2026-09-10');assert.equal(snap.first_date_override,'2026-09-01');
 for(const correction of [{first_date_override:'2026-09-03'},{last_date_override:'2026-09-09'},{first_date_override:'2026-02-30'},{last_date_override:'2999-01-01'},{first_date_override:'2026-09-13',last_date_override:'2026-09-12'}])assert.equal((await api('student',{...student(),...correction})).status,400);
 assert.equal((await api('student',{...old,last_date_override:'2026-09-13'})).status,409);
 assert.equal((await api('student',{...student(),last_date_override:'2026-09-13'},await login('date-readonly'))).status,403);
 const log=db.prepare("SELECT operation_content FROM operation_logs WHERE operation_type='维护托管学生' ORDER BY id DESC LIMIT 1").get();assert.match(log.operation_content,/档案日期修正/);assert.match(log.operation_content,/2026-09-12/);
 result=await api('student',{...student(),first_date_override:null,last_date_override:null});assert.equal(result.status,200);assert.equal(result.data.first_date_override,null);assert.equal(financial(),before);
 assert.match(db.prepare("SELECT operation_content FROM operation_logs WHERE operation_type='维护托管学生' ORDER BY id DESC LIMIT 1").get().operation_content,/恢复自动考勤日期/);
});

test('v7 transfer carries correction source, upgrades v6 baselines, repeats safely and detects independent date conflicts',async()=>{
 edit({first_date_override:null,last_date_override:null});
 db.prepare("UPDATE tg_students SET date_override_actor='',date_override_at='' WHERE id=1").run();
 const targetPath=path.join(dir,'transfer.sqlite');await backup(db,targetPath);const target=new DatabaseSync(targetPath);TG.migrate(target);
 // Empty custody target keeps the ordinary application schema and unrelated data.
 target.exec('PRAGMA foreign_keys=OFF');for(const table of [...TG.TABLES].reverse())target.exec('DELETE FROM '+table);target.exec('PRAGMA foreign_keys=ON');
 const apply=bundle=>T.confirm(target,JSON.stringify(bundle),T.signature(target),path.join(dir,'backups'),'合成接收人');
 const initial=T.exportData(db);await apply(initial);
 const strip=row=>Object.fromEntries(Object.entries(row).filter(([key])=>!Object.hasOwn(require('../src/domain/tuoguan_schema').PROFILE_DATE_COLUMNS,key)));
 target.prepare("UPDATE tg_transfer_baselines SET source_hash=?,target_hash=? WHERE table_name='tg_students'").run(T.hash({record:strip(initial.records.tg_students[0].record),teacher:null}),T.hash(strip(target.prepare('SELECT * FROM tg_students').get())));
 edit({first_date_override:'2026-09-01',last_date_override:'2026-09-12'});
 const bundle=T.exportData(db);assert.equal(bundle.version,7);await apply(bundle);
 let received=target.prepare('SELECT * FROM tg_students').get();for(const field of ['first_date_override','last_date_override','date_override_actor','date_override_at'])assert.equal(received[field],student()[field]);
 const before=JSON.stringify(target.prepare('SELECT * FROM tg_ledger ORDER BY id').all());await apply(bundle);assert.equal(JSON.stringify(target.prepare('SELECT * FROM tg_ledger ORDER BY id').all()),before);
 edit({last_date_override:'2026-09-13'});await apply(T.exportData(db));assert.equal(target.prepare('SELECT last_date_override FROM tg_students').get().last_date_override,'2026-09-13');
 const targetStore=TG.createStore(target);received=target.prepare('SELECT * FROM tg_students').get();targetStore.mutate('student',{...received,last_date_override:'2026-09-15',request_id:crypto.randomUUID()},'合成目标修改');edit({last_date_override:'2026-09-14'});
 await assert.rejects(apply(T.exportData(db)),/冲突/);assert.equal(JSON.stringify(target.prepare('SELECT * FROM tg_ledger ORDER BY id').all()),before);
 const legacy=T.exportData(db);legacy.version=6;for(const item of legacy.records.tg_students)for(const key of Object.keys(require('../src/domain/tuoguan_schema').PROFILE_DATE_COLUMNS))delete item.record[key];const {checksum,...content}=legacy;legacy.checksum=T.hash(content);
 const parsed=T.parse(target,JSON.stringify(legacy));assert.equal(parsed.records.tg_students[0].record.first_date_override,null);target.close();
});

test('v15 full Excel restores profile corrections and provenance while v14 restores automatic dates',async()=>{
 const file=path.join(dir,'new.xlsx'),targetPath=path.join(dir,'excel.sqlite');Excel.exportFullData({dbPath:env.DB_PATH,outputPath:file});const verified=Excel.verifyFullData(file);assert.equal(verified.version,15);
 assert.ok(verified.workbook.sheetMap.get('托管学生').rows[0].includes('托管首日人工修正'));
 await backup(db,targetPath);Excel.restoreFullData({dbPath:targetPath,inputPath:file});const restored=new DatabaseSync(targetPath);
 for(const table of ['tg_students','tg_attendance','tg_ledger','tg_periods','tg_audit','roles','role_permissions','users'])assert.deepEqual(restored.prepare('SELECT * FROM '+table+' ORDER BY rowid').all(),db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all(),table);restored.close();
 const sheets=verified.workbook.sheets.map(s=>({name:s.name,state:s.state,rows:structuredClone(s.rows)}));const find=name=>sheets.find(s=>s.name===name);
 find('导出说明').rows.find(r=>r[0]==='格式版本')[1]=14;
 find('托管学生').rows=find('托管学生').rows.map(r=>r.slice(0,5));
 const fields=Object.keys(require('../src/domain/tuoguan_schema').PROFILE_DATE_COLUMNS);
 find('__关系映射').rows=find('__关系映射').rows.filter(r=>!(r[2]==='tg_students'&&fields.includes(r[4])));
 for(const row of find('__恢复元数据').rows.slice(1)){
  if(row[0]==='元数据'&&row[1]==='format_version')row[2]=14;
  if(row[0]==='工作表'){const sheet=find(row[1]);row[2]=sheet.rows.length-1;row[3]=crypto.createHash('sha256').update(JSON.stringify(sheet.rows)).digest('hex')}
 }
 const legacyFile=path.join(dir,'legacy-v14.xlsx');fs.writeFileSync(legacyFile,Codec.createWorkbook(sheets));const legacy=Excel.verifyFullData(legacyFile);assert.equal(legacy.version,14);assert.equal(legacy.data.tg_students[0].first_date_override,null);
 Excel.restoreFullData({dbPath:targetPath,inputPath:legacyFile});const legacyDB=new DatabaseSync(targetPath);assert.equal(legacyDB.prepare('SELECT first_date_override FROM tg_students').get().first_date_override,null);assert.deepEqual(legacyDB.prepare('SELECT * FROM tg_ledger ORDER BY id').all(),db.prepare('SELECT * FROM tg_ledger ORDER BY id').all());legacyDB.close();
});

test('profile date migration adds nullable corrections without changing historical funds and is repeatable',async()=>{
 const file=path.join(dir,'pre-date-columns.sqlite');await backup(db,file);const legacy=new DatabaseSync(file);
 try{
  for(const key of Object.keys(require('../src/domain/tuoguan_schema').PROFILE_DATE_COLUMNS))legacy.exec('ALTER TABLE tg_students DROP COLUMN '+key);
  const preserved=['tg_attendance','tg_ledger','tg_periods','tg_audit'].map(table=>[table,legacy.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()]);
  TG.migrate(legacy);TG.migrate(legacy);
  const profile=legacy.prepare('SELECT * FROM tg_students').get();assert.equal(profile.first_date_override,null);assert.equal(profile.last_date_override,null);assert.equal(profile.date_override_actor,'');
  for(const [table,rows] of preserved)assert.deepEqual(legacy.prepare('SELECT * FROM '+table+' ORDER BY rowid').all(),rows,table);
 }finally{legacy.close()}
});

test('Edge six-column student profiles edit dates locally, restore auto, isolate controls and keep profile entry in detail',async t=>{
 const browser=await launchBrowser(path.join(dir,'edge'),{browser:'edge'});t.after(()=>browser.close());const c=browser.session,pos=cookie.indexOf('=');
 await c.send('Network.setCookie',{name:cookie.slice(0,pos),value:cookie.slice(pos+1),url:`http://127.0.0.1:${port}/`});await c.send('Page.navigate',{url:`http://127.0.0.1:${port}/`});await c.waitFor('Boolean(auth.user)&&Boolean(state)');await c.evaluate(`(async()=>{setActiveView('tgStudents');await load({refreshGlobal:false})})()`);await c.waitFor('Boolean(document.querySelector(".tg-student-row"))');
 assert.equal(await c.evaluate(`document.querySelector('.tg-student-row').cells.length`),6);assert.equal(await c.evaluate(`document.querySelectorAll('.tg-edit-profile').length`),0);
 await c.click('.tg-profile-grade');await c.waitFor(`Boolean(document.querySelector('.tg-form'))`);assert.equal(await c.evaluate(`Boolean(document.querySelector('[name=grade_effective_date]'))&&!document.querySelector('.tg-student-detail-panel')`),true);await c.click('.tg-form [data-cancel]');
 await c.evaluate(`const field=document.querySelector('.tg-profile-status');field.value='暂停';field.dispatchEvent(new Event('change',{bubbles:true}))`);await c.waitFor(`document.querySelector('.tg-profile-status').value==='暂停'&&!document.querySelector('.tg-profile-status').disabled`);assert.equal(student().status,'暂停');
 await c.evaluate(`window.profileRow=document.querySelector('.tg-student-row')`);await c.click('.tg-profile-date[data-field="first_date_override"]');await c.waitFor(`Boolean(document.querySelector('.tg-form'))`);assert.equal(await c.evaluate(`document.querySelector('.custom-date-picker').hidden`),false);
 await c.evaluate(`closeCustomDatePicker();document.querySelector('[name=first_date_override]').value='2026-08-31';document.querySelector('.tg-form').requestSubmit()`);await c.waitFor(`!document.querySelector('.tg-form')`);assert.equal(await c.evaluate(`profileRow===document.querySelector('.tg-student-row')`),true);assert.equal(await c.evaluate(`document.querySelector('.tg-profile-date[data-field="first_date_override"]').textContent`),'2026-08-31');
 await c.click('.tg-profile-date[data-field="first_date_override"]');await c.click('.tg-clear-profile-date');await c.evaluate(`document.querySelector('.tg-form').requestSubmit()`);await c.waitFor(`!document.querySelector('.tg-form')`);assert.equal(await c.evaluate(`document.querySelector('.tg-profile-date[data-field="first_date_override"]').textContent`),'2026-09-02');
 await c.click('.tg-student-row td:nth-child(2)');await c.waitFor(`document.querySelector('.tg-detail-content')?.dataset.loading==='false'`);assert.equal(await c.evaluate(`document.querySelectorAll('.tg-student-detail-panel .metric').length`),5);assert.ok(await c.evaluate(`document.querySelector('.tg-student-detail-panel').textContent.includes('编辑档案')`));
 assert.deepEqual(c.exceptions,[]);assert.deepEqual(c.consoleErrors,[]);
});
