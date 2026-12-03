const {before, after, test} = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const {spawn, spawnSync} = require('node:child_process');
const {DatabaseSync} = require('node:sqlite');
const {launchBrowser, freePort} = require('./helpers/chrome_cdp');
const TG = require('../src/domain/tuoguan');
const root = path.resolve(__dirname, '..');
let dir, env, port, server;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-matrix-table-'));
  port = await freePort();
  env = {...process.env, DATA_DIR: dir, DB_PATH: path.join(dir, 'synthetic.sqlite'), PORT: String(port), HOST: '127.0.0.1', SESSION_COOKIE_SECURE: 'false'};
  const init = spawnSync(process.execPath, ['src/server.js', '--init-db'], {cwd:root,env,encoding:'utf8',windowsHide:true});
  assert.equal(init.status, 0, init.stderr);
  const db = new DatabaseSync(env.DB_PATH), store = TG.createStore(db);
  const write = (action, body) => store.mutate(action, {...body,request_id:crypto.randomUUID()}, '合成');
  write('student', {name:'合成矩阵甲',grade:'初一',start_date:'2026-11-01'});
  write('student', {name:'合成矩阵甲',grade:'初二',start_date:'2026-12-03'});
  db.exec("UPDATE tg_periods SET default_status='不适用' WHERE student_id=2");
  write('money', {student_id:1,date:'2026-11-30',kind:'充值',actual_amount:10000,gift_amount:2000,method:'微信'});
  write('attendance', {date:'2026-12-01',rows:[{student_id:1,status:'不适用',version:0}]});
  write('attendance', {date:'2026-12-02',rows:[{student_id:1,status:'出勤',version:0}]});
  write('attendance', {date:'2026-12-04',rows:[{student_id:1,status:'出勤',version:0},{student_id:2,status:'请假',version:0}]});
  db.exec(`UPDATE settings SET value='2026-12-01' WHERE key='month_key';
    INSERT INTO students(name,grade,status) VALUES('合成费用学生','初一','在读');
    INSERT INTO recharge_records(student_name,grade,cur_recharge,cur_gift,recharge_date,source,month_key) VALUES('合成费用学生','初一',100,20,'2026-12-01','manual','2026-12-01');`);
  db.exec("INSERT INTO users(username,display_name,role,password_hash,readonly_override,permission_override_enabled) SELECT 'statement-students','合成档案专员','academic',password_hash,0,1 FROM users WHERE username='boss';INSERT INTO user_page_permissions(user_id,permission_key) SELECT id,'tgStudents' FROM users WHERE username='statement-students';");
  for(const [username,permission,readonly] of [['statement-summary','tgSummary',0],['statement-readonly','tgStudents',1]]){
    db.prepare("INSERT INTO users(username,display_name,role,password_hash,readonly_override,permission_override_enabled) SELECT ?,?,'academic',password_hash,?,1 FROM users WHERE username='boss'").run(username,'合成账单账号',readonly);
    db.prepare('INSERT INTO user_page_permissions(user_id,permission_key) SELECT id,? FROM users WHERE username=?').run(permission,username);
  }
  db.close();
  server=spawn(process.execPath,['src/server.js'],{cwd:root,env,windowsHide:true,stdio:'ignore'});
  for(let i=0;i<160;i++){try{if((await fetch(`http://127.0.0.1:${port}/api/version`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,50));}
  throw Error('isolated server unavailable');
});
after(async()=>{if(server?.exitCode==null){const done=new Promise(r=>server.once('exit',r));server.kill();await done;}});
async function page(t,view){
  const browser=await launchBrowser(path.join(dir,'edge-'+view),{browser:'edge'});t.after(()=>browser.close());
  const c=browser.session;await c.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});await c.send('Page.navigate',{url:`http://127.0.0.1:${port}/`});await c.login();
  await c.evaluate(`(async()=>{setActiveView('${view}');activeMonth='2026-12-01';await load({refreshGlobal:false})})()`);
  if(view.startsWith('tg')&&view!=='tgStudents')await month(c,'2026-12');
  if(view==='tgStudents')await c.waitFor('Boolean(document.querySelector(".tg-student-row"))');
  return c;
}
async function month(c,value){await c.waitFor('Boolean(document.querySelector("#tg-month"))');await c.evaluate(`document.querySelector('#tg-month').value='${value}';document.querySelector('#tg-month').dispatchEvent(new Event('change'))`);await c.waitFor(`document.querySelector('[data-loaded-month]')?.dataset.loadedMonth==='${value}'`);}
async function shot(c,name){if(!process.env.TEST_ARTIFACT_DIR)return;fs.mkdirSync(process.env.TEST_ARTIFACT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR,name+'.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png'})).data,'base64'));}

test('Edge matrix weekday headers, semantic dashes and persistent row/column targets retain exact batch scope',async t=>{
  const c=await page(t,'tgAttendance');
  const headers=await c.evaluate(`[...document.querySelectorAll('.tg-matrix thead tr:nth-child(2) th[data-date]')].slice(0,3).map(e=>({date:e.dataset.date,lines:[...e.querySelector('.tg-date-heading').children].map(x=>x.textContent)}))`);
  assert.deepEqual(headers,[{date:'2026-12-01',lines:['周二','12-01']},{date:'2026-12-02',lines:['周三','12-02']},{date:'2026-12-03',lines:['周四','12-03']}]);
  assert.equal(await c.evaluate(`document.querySelector('.tg-cell-button[data-student="1"][data-date="2026-12-01"]').textContent`),'-');
  assert.equal(await c.evaluate(`document.querySelector('.tg-cell-button[data-student="2"][data-date="2026-12-03"] .tg-status-dash').title`),'未保存的默认不适用');
  assert.equal(await c.evaluate(`document.querySelector('tr[data-student="2"] td[data-date="2026-12-01"]').querySelector('button')===null`),true);
  const targets=()=>c.evaluate(`[...document.querySelectorAll('.tg-batch-target')].map(e=>e.parentElement.dataset.student+':'+e.dataset.date).sort()`);
  await c.click('.tg-select-student[data-id="1"]');
  const rowTargets=await targets();assert.ok(rowTargets.length>20);
  await c.click('.tg-select-date[data-date="2026-12-01"]');
  assert.deepEqual(await targets(),['1:2026-12-01']);
  await c.click('.tg-select-student[data-id="2"]');await c.click('.tg-select-date[data-date="2026-12-03"]');
  assert.deepEqual(await targets(),['1:2026-12-01','1:2026-12-03','2:2026-12-03']);
  await evaluate(c,()=>{document.querySelector('.tg-matrix').closest('.tg-scroll').scrollLeft=200});
  const alignment=await evaluate(c,async()=>{await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const m=document.querySelector('.tg-matrix');return [...m.tHead.rows[1].querySelectorAll('[data-date]')].map(h=>{const d=m.querySelector('tbody tr [data-date="'+h.dataset.date+'"]'),box=m.tHead.rows[0].querySelector('[data-date="'+h.dataset.date+'"]'),a=h.getBoundingClientRect(),b=d.getBoundingClientRect(),check=box.getBoundingClientRect();return {date:h.dataset.date,label:h.textContent,head:a.left,headRight:a.right,body:b.left,bodyRight:b.right,checkbox:check.left,checkboxRight:check.right}})});
  assert.ok(alignment.every(p=>Math.abs(p.head-p.body)<1&&Math.abs(p.headRight-p.bodyRight)<1&&Math.abs(p.checkbox-p.body)<1&&Math.abs(p.checkboxRight-p.bodyRight)<1&&p.label.endsWith(p.date.slice(5))),JSON.stringify(alignment));
  for(const theme of ['light','dark']){
    await c.evaluate(`document.documentElement.dataset.theme='${theme}';document.querySelector('.tg-matrix').dispatchEvent(new PointerEvent('pointerleave'));document.activeElement.blur()`);
    const g=await c.evaluate(`(()=>{const m=document.querySelector('.tg-matrix'),r=m.querySelector('tr[data-student="1"]'),h=m.tHead.rows[1].cells[4],td=r.cells[4],wrap=m.closest('.tg-scroll');wrap.scrollLeft=200;return {rows:m.querySelectorAll('.tg-selected-row').length,columns:m.querySelectorAll('thead .tg-selected-col').length,selection:m.querySelector('.tg-select-all').indeterminate,headerRows:m.tHead.rows.length,aligned:Math.abs(h.getBoundingClientRect().width-td.getBoundingClientRect().width)<1,frozen:getComputedStyle(r.cells[2]).position,highlight:getComputedStyle(td).boxShadow,first:getComputedStyle(r.cells[0]).backgroundColor,plain:getComputedStyle(m).getPropertyValue('--panel').trim()}})()`);
    assert.equal(g.rows,2);assert.equal(g.columns,4);assert.equal(g.selection,true);assert.equal(g.headerRows,2);assert.equal(g.aligned,true);assert.equal(g.frozen,'sticky');assert.notEqual(g.highlight,'none');assert.notEqual(g.first,g.plain);
    await shot(c,'matrix-selected-'+theme);
  }
  await c.click('.tg-select-date[data-date="2026-12-03"]');await c.click('.tg-select-date[data-date="2026-12-01"]');
  assert.deepEqual(await targets(),[]);assert.equal(await c.evaluate('document.querySelector("#tg-batch-attendance").disabled'),true);
  await c.click('.tg-select-all');assert.ok((await targets()).length>40);
  await c.click('.tg-select-all');assert.deepEqual(await targets(),[]);
  await c.click('.tg-select-date[data-date="2026-12-03"]');assert.deepEqual(await targets(),['1:2026-12-03','2:2026-12-03']);
  await c.click('#tg-batch-attendance');await c.waitFor('Boolean(document.querySelector("[data-batch-preview]"))');
  const choices=await c.evaluate(`[...document.querySelector('.tg-form select[name=status]').options].map(e=>e.value)`);assert.ok(choices.includes('不适用'));
  await c.evaluate(`const x=document.querySelector('.tg-form select[name=status]');x.value='不适用';x.dispatchEvent(new Event('change'));document.querySelector('.tg-form').requestSubmit()`);
  await c.waitFor('!document.querySelector("[data-batch-preview]")');assert.deepEqual(await targets(),[]);
  const db=new DatabaseSync(env.DB_PATH,{readOnly:true});const records=db.prepare("SELECT status,fee FROM tg_attendance WHERE date='2026-12-03' ORDER BY student_id").all();assert.deepEqual(records.map(r=>[r.status,r.fee]),[['不适用',0],['不适用',0]]);db.close();
  await c.click('.tg-cell-button[data-student="1"][data-date="2026-12-01"]');
  assert.equal(await c.evaluate(`document.querySelector('.custom-select-menu.open [data-value="不适用"]').textContent.trim()`),'不适用');
  await c.click('.custom-select-menu.open [data-value="放假"]');await c.waitFor(`document.querySelector('.tg-cell-button[data-student="1"][data-date="2026-12-01"]').textContent.includes('放假')`);
  await month(c,'2027-01');assert.equal(await c.evaluate(`document.querySelector('th[data-date="2027-01-01"]')?.closest('thead').querySelector('.tg-date-heading small')?.textContent`),'周五');assert.deepEqual(await targets(),[]);
  assert.deepEqual(c.exceptions,[]);assert.deepEqual(c.consoleErrors,[]);
});

test('Edge custody eight-column and student nine-column summaries preserve money pairs, filtering and empty structures',async t=>{
  const c=await page(t,'tgSummary');
  assert.equal(await c.evaluate(`(()=>{const t=document.querySelector('#tg-body table');return t.tHead.rows[0].cells.length===8&&t.querySelectorAll('col').length===8&&[...t.tBodies[0].rows].every(r=>r.cells.length===8)})()`),true);
  const custody=await c.evaluate(`(async()=>{const s=(await request('/api/tuoguan/snapshot?view=tgSummary&month=2026-12')).summary.find(r=>r.id===1),cells=[...document.querySelector('tr[data-student="1"]').cells];return {actual:cells.slice(4).map(c=>c.textContent),expected:[['actual_consumption','gift_consumption'],['opening_actual','opening_gift'],['actual_recharge','gift_recharge'],['actual_balance','gift_balance']].map(([a,g])=>formatActualGift(s[a]/100,s[g]/100))}})()`);
  assert.deepEqual(custody.actual,custody.expected);
  await c.evaluate(`document.querySelector('#tg-query').value='不存在的合成学生';document.querySelector('#tg-query').dispatchEvent(new Event('input'))`);await c.waitFor(`document.querySelector('#tg-body td.empty')?.colSpan===8`);
  await c.evaluate(`(async()=>{setActiveView('summary');activeMonth='2026-12-01';await load({refreshGlobal:false})})()`);
  assert.equal(await c.evaluate(`(()=>{const t=document.querySelector('.student-summary-table');return t.tHead.rows[0].cells.length===9&&t.querySelectorAll('col').length===9&&t.tBodies[0].rows[0].cells.length===9})()`),true);
  const ordinary=await c.evaluate(`(()=>{const row=summaryRows()[0],cells=[...document.querySelector('.summary-master-row').cells];return {actual:cells.slice(5).map(c=>c.textContent),expected:[['prev_actual','prev_gift'],['cur_recharge','cur_gift'],['actual_consumption','gift_consumption'],['actual_balance','gift_balance']].map(([a,g])=>formatActualGift(row[a],row[g]))}})()`);assert.deepEqual(ordinary.actual,ordinary.expected);
  await c.evaluate(`window.realSummaryRows=summaryRows;summaryRows=()=>[{...realSummaryRows()[0],prev_actual:-123456789.12,prev_gift:22.88}];renderSummary();wireEvents()`);
  for(const width of [1440,390])for(const theme of ['light','dark']){
    await c.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width===390});await c.evaluate(`document.documentElement.dataset.theme='${theme}'`);
    const pair=await c.evaluate(`(()=>{const e=document.querySelector('.summary-master-row td:nth-child(6)'),s=e.querySelectorAll('.money-pair>span');return {text:e.textContent,red:s[0].classList.contains('negative-text'),giftRed:s[1].classList.contains('negative-text'),negativeColor:getComputedStyle(s[0]).color,giftColor:getComputedStyle(s[1]).color,align:getComputedStyle(e).textAlign}})()`);
    assert.equal(pair.text,'-¥123,456,789.12/¥22.88');assert.equal(pair.red,true);assert.equal(pair.giftRed,false);assert.notEqual(pair.negativeColor,pair.giftColor);assert.equal(pair.align,'right');await shot(c,`summary-${width}-${theme}`);
  }
  await c.evaluate('summaryRows=()=>[];renderSummary()');assert.equal(await c.evaluate('document.querySelector(".student-summary-table td.empty").colSpan'),9);
  await c.evaluate('summaryRows=realSummaryRows');assert.deepEqual(c.exceptions,[]);assert.deepEqual(c.consoleErrors,[]);
});

const evaluate=(c,fn)=>c.evaluate('('+fn.toString()+')()');
const detailReady=c=>c.waitFor('document.querySelector(".tg-detail-content")?.dataset.loading==="false"');
test('Edge statement ranges keep calendar navigation local, cache full history and reject stale or failed reports',async t=>{
  const c=await page(t,'tgSummary');
  await evaluate(c,()=>{
    window.originalFetch=window.fetch;window.statementCalls=[];
    window.fetch=async(...args)=>{
      const url=String(args[0]);if(/student-(statement|history|detail)/.test(url))statementCalls.push(url);
      if(url.includes('student-statement')&&window.failStatement){failStatement=false;return new Response(JSON.stringify({error:'合成加载失败'}),{status:500,headers:{'Content-Type':'application/json'}});}
      const response=await originalFetch(...args);
      if(url.includes('student-statement')&&window.holdStatement){holdStatement=false;return new Promise(resolve=>{window.releaseStatement=()=>{resolve(response);delete window.releaseStatement;};});}
      return response;
    };
  });
  await c.click('#tg-body tr[data-student="1"]');await detailReady(c);
  assert.equal(await evaluate(c,()=>document.querySelector('[data-detail-mode="all"]').classList.contains('active')),true);
  assert.equal(await evaluate(c,()=>document.querySelector('.tg-detail-content').dataset.rangeStart),'2026-11-01');
  assert.equal(await evaluate(c,()=>document.querySelectorAll('.tg-detail-content .metric').length),5);
  const initialCalls=await evaluate(c,()=>statementCalls.length);
  await c.click('[data-detail-mode="all"]');assert.equal(await evaluate(c,()=>statementCalls.length),initialCalls);
  await c.evaluate("TuoguanUI.applyStatementRange('2026-11-01','2026-12-03')");
  const state=()=>({scope:document.querySelector('.tg-statement-scope').textContent,metrics:[...document.querySelectorAll('.tg-detail-content .metric-value')].map(e=>e.textContent),records:document.querySelector('.tg-history-body').textContent,calls:statementCalls.length});
  const before=await evaluate(c,state);
  await c.click('[data-detail-step="-1"]');assert.equal(await evaluate(c,()=>document.querySelector('.tg-detail-content').dataset.month),'2026-11');
  assert.deepEqual(await evaluate(c,state),before);
  await c.click('[data-detail-step="1"]');await c.evaluate("TuoguanUI.applyStatementRange('2026-12-01','2026-12-03')");
  assert.equal(await evaluate(c,()=>document.querySelector('.tg-history-body').textContent),'暂无充值记录');
  await c.click('.tg-history-toggle');await c.waitFor('document.querySelector(".tg-history h3").textContent==="历史充值记录"');
  assert.match(await evaluate(c,()=>document.querySelector('.tg-history-body').textContent),/2026-11-30/);
  await c.click('.tg-history-toggle');await c.click('.tg-history-toggle');
  assert.equal(await evaluate(c,()=>statementCalls.filter(url=>url.includes('student-history')).length),1);
  await c.click('.tg-history-toggle');
  await c.evaluate("window.holdStatement=true;void TuoguanUI.applyStatementRange('2026-11-01','2026-11-30')");await c.waitFor('Boolean(window.releaseStatement)');
  assert.equal(await evaluate(c,()=>document.querySelector('.tg-statement-copy').disabled),true);
  await c.evaluate("TuoguanUI.applyStatementRange('2026-12-01','2026-12-03')");await c.evaluate('releaseStatement()');
  assert.equal(await evaluate(c,()=>document.querySelector('.tg-detail-content').dataset.rangeStart),'2026-12-01');
  await c.evaluate("window.failStatement=true;TuoguanUI.applyStatementRange('2026-11-01','2026-11-30')");
  assert.equal(await evaluate(c,()=>document.querySelector('.tg-statement-copy').disabled),true);
  assert.match(await evaluate(c,()=>document.querySelector('.tg-detail-error').textContent),/合成加载失败/);
  await c.evaluate("TuoguanUI.applyStatementRange('2026-12-01','2026-12-03')");
  assert.equal(await evaluate(c,()=>document.querySelector('.tg-statement-copy').disabled),false);
  for(const width of [1440,390])for(const theme of ['light','dark']){
    await c.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width===390});
    await c.evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme));
    const geometry=await evaluate(c,()=>{const p=document.querySelector('.tg-student-detail-panel'),d=document.querySelector('.tg-detail-calendar');return {panel:p.getBoundingClientRect().width,viewport:innerWidth,rows:getComputedStyle(d).gridTemplateRows.split(' ').length,overflow:getComputedStyle(p).overflowY}});
    assert.ok(geometry.panel<=geometry.viewport);assert.equal(geometry.rows,5);assert.ok(['auto','scroll'].includes(geometry.overflow));
    await shot(c,'statement-range-'+width+'-'+theme);
  }
  await c.evaluate("window.holdStatement=true;void TuoguanUI.applyStatementRange('2026-11-01','2026-11-30')");await c.waitFor('Boolean(window.releaseStatement)');await c.click('.tg-student-detail-panel .dialog-close');
  await c.click('#tg-body tr[data-student="2"]');await detailReady(c);await c.evaluate('releaseStatement()');
  assert.match(await evaluate(c,()=>document.querySelector('.tg-detail-student').textContent),/初二/);
  assert.equal(await evaluate(c,()=>document.querySelector('.tg-detail-content').dataset.rangeStart),'2026-12-03');
  assert.deepEqual(c.exceptions,[]);
});

test('Edge unified detail is identical from both pages and works for single-page and readonly accounts',async t=>{
  const c=await page(t,'tgStudents');
  const detail=()=>{const el=document.querySelector('.tg-detail-content');return {text:el.textContent,structure:[...el.querySelectorAll('*')].map(n=>n.tagName+':'+[...n.classList].filter(k=>!k.startsWith('adaptive-')).join(' ')),month:el.dataset.month,start:el.dataset.rangeStart,end:el.dataset.rangeEnd}};
  await c.click('#tg-body tr[data-student="1"]');await detailReady(c);const studentsAll=await evaluate(c,detail);
  await c.evaluate("TuoguanUI.applyStatementRange('2026-11-01','2026-12-04')");const studentsRange=await evaluate(c,detail);
  assert.equal(await evaluate(c,()=>document.querySelector('.tg-calendar-day[data-date="2026-12-04"]').dataset.status),'出勤');
  await c.click('.tg-student-detail-panel .dialog-close');await evaluate(c,async()=>{setActiveView('tgSummary');await load({refreshGlobal:false})});await month(c,'2026-11');
  await c.click('#tg-body tr[data-student="1"]');await detailReady(c);assert.deepEqual(await evaluate(c,detail),studentsAll);
  await c.evaluate("TuoguanUI.applyStatementRange('2026-11-01','2026-12-04')");assert.deepEqual(await evaluate(c,detail),studentsRange);
  for(const [username,view,editable] of [['statement-students','tgStudents',true],['statement-summary','tgSummary',false],['statement-readonly','tgStudents',false]]){
    const browser=await launchBrowser(path.join(dir,'edge-'+username),{browser:'edge'});t.after(()=>browser.close());const s=browser.session;
    await s.send('Page.navigate',{url:'http://127.0.0.1:'+port+'/'});await s.waitFor('Boolean(document.querySelector(".login-panel"))');
    await s.evaluate(`document.querySelector('.login-username').value=${JSON.stringify(username)};document.querySelector('.login-password').value='123456';document.querySelector('.login-submit').click()`);
    await s.waitFor('auth.user?.username==='+JSON.stringify(username)+'&&!document.querySelector(".login-panel")');
    await s.evaluate(`(async()=>{setActiveView(${JSON.stringify(view)});await load({refreshGlobal:false})})()`);if(view==='tgSummary')await month(s,'2026-12');else await s.waitFor('Boolean(document.querySelector(".tg-student-row"))');
    await s.click('#tg-body tr[data-student="1"]');await detailReady(s);
    const allowed=await evaluate(s,()=>({cards:document.querySelectorAll('.tg-detail-content .metric').length,copy:!document.querySelector('.tg-statement-copy').disabled,edit:Boolean(document.querySelector('.tg-detail-edit')),range:document.querySelector('[data-detail-mode="all"]').classList.contains('active'),record:document.querySelector('.tg-history-body').textContent,students:canView('tgStudents'),summary:canView('tgSummary')}));
    assert.equal(allowed.cards,5);assert.equal(allowed.copy,true);assert.equal(allowed.edit,editable);assert.equal(allowed.range,true);assert.match(allowed.record,/¥100\.00\/¥20\.00/);
    assert.equal(allowed.students,view==='tgStudents');assert.equal(allowed.summary,view==='tgSummary');
    await s.evaluate("TuoguanUI.applyStatementRange('2026-12-01','2026-12-04')");
    assert.equal(await evaluate(s,()=>document.querySelector('.tg-calendar-day[data-date="2026-12-04"]').dataset.status),'出勤');
    await evaluate(s,()=>{window.accountCopies=0;Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{await items[0].getType('image/png');accountCopies++;}}})});
    await s.click('.tg-statement-copy');await s.waitFor('accountCopies===1&&!document.querySelector(".tg-statement-copy").disabled');
    assert.equal(await evaluate(s,()=>document.querySelector('.toast').textContent),'图片已复制');
    await s.click('.tg-student-detail-panel .dialog-close');await s.click('#tg-body tr[data-student="2"]');await detailReady(s);await s.evaluate("TuoguanUI.applyStatementRange('2026-12-01','2026-12-04')");
    assert.equal(await evaluate(s,()=>document.querySelector('.tg-calendar-day[data-date="2026-12-04"]').dataset.status),'请假');
    if(view==='tgStudents')assert.equal(await evaluate(s,()=>fetch('/api/tuoguan/snapshot?view=tgSummary&month=2026-12').then(r=>r.status)),403);
    assert.deepEqual(s.exceptions,[]);
  }
  assert.deepEqual(c.exceptions,[]);assert.deepEqual(c.consoleErrors,[]);
});

test('Edge direct PNG copy writes one complete image, handles limits and failures with Toast only and preserves shared fallback',async t=>{
  const c=await page(t,'tgSummary');await c.click('#tg-body tr[data-student="1"]');await detailReady(c);
  await c.evaluate("TuoguanUI.applyStatementRange('2026-11-01','2026-12-03')");
  await evaluate(c,()=>{
    window.downloadNames=[];window.alertMessages=[];window.confirmMessages=[];window.openCalls=[];window.toastMessages=[];window.generated=[];window.drawnText=[];window.copies=0;
    window.realAnchorClick=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.download){downloadNames.push(this.download);return;}return realAnchorClick.call(this)};
    window.alert=message=>alertMessages.push(message);window.confirm=message=>{confirmMessages.push(message);return false};window.open=(...args)=>openCalls.push(args);
    window.realToast=showToast;showToast=(message,type)=>{toastMessages.push(message);return realToast(message,type)};
    window.realSetup=setupShotCanvas;setupShotCanvas=(...args)=>{const result=realSetup(...args);generated.push(result.canvas);return result};
    window.realCanvasBlob=canvasBlob;canvasBlob=bitmap=>{window.lastPng=bitmap.toDataURL();return realCanvasBlob(bitmap)};
    window.realFillText=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(text,...args){drawnText.push({text:String(text),color:this.fillStyle});return realFillText.call(this,text,...args)};
  });
  await c.send('Browser.grantPermissions',{origin:'http://127.0.0.1:'+port,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});await c.send('Page.bringToFront');
  const before=await evaluate(c,()=>({range:document.querySelector('.tg-statement-scope').textContent,month:document.querySelector('.tg-detail-content').dataset.month}));
  await c.click('.tg-statement-copy');await c.waitFor('!document.querySelector(".tg-statement-copy").disabled&&document.querySelector(".toast")?.textContent==="图片已复制"');
  const native=await evaluate(c,async()=>{const items=await navigator.clipboard.read(),blob=await items.find(i=>i.types.includes('image/png')).getType('image/png'),image=await createImageBitmap(blob);const result={type:blob.type,size:blob.size,width:image.width,height:image.height,modals:document.querySelectorAll('.modal-backdrop').length,range:document.querySelector('.tg-statement-scope').textContent,month:document.querySelector('.tg-detail-content').dataset.month,canvases:generated.map(c=>[c.width,c.height])};image.close();return result});
  assert.equal(native.type,'image/png');assert.ok(native.size>1000);assert.equal(native.width,1160);assert.ok(native.height>400);assert.equal(native.modals,1);assert.equal(native.range,before.range);assert.equal(native.month,before.month);assert.deepEqual(native.canvases,[[1,1]]);
  assert.deepEqual(await evaluate(c,()=>drawnText.filter(x=>x.text.startsWith('学生：')).map(x=>x.text)),['学生：合成矩阵甲 / 年级：初一']);
  if(process.env.TEST_ARTIFACT_DIR){fs.mkdirSync(process.env.TEST_ARTIFACT_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR,'direct-copy.png'),Buffer.from((await c.evaluate('lastPng')).split(',')[1],'base64'));}
  const long=await evaluate(c,async()=>{
    window.pngReport=await request('/api/tuoguan/student-statement?student_id=1&mode=range&start=2026-11-01&end=2026-12-03');
    pngReport.records=Array.from({length:55},(_,i)=>({date:'2026-11-'+String(30-(i%30)).padStart(2,'0'),kind:i%2?'退款':'充值',actual_amount:i%2?-123:12345,gift_amount:i%2?-23:2345,method:'合成方式'+String(i+1).padStart(2,'0'),notes:'内部备注不应导出'})).sort((a,b)=>a.date.localeCompare(b.date));
    pngReport.months=Array.from({length:12},(_,i)=>'2026-'+String(i+1).padStart(2,'0'));pngReport.range.start='2026-01-01';pngReport.range.end='2026-12-31';pngReport.summary.opening_actual=-12345678912;pngReport.summary.opening_gift=2288;pngReport.summary.fee=-9876;pngReport.summary.refund=146;pngReport.summary.actual_refund=123;pngReport.summary.gift_refund=23;
    window.pngClipboard=[];Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{copies++;window.writeBeforeDraw=drawnText.length===0;pngClipboard.push(await items[0].getType('image/png'));}}});
    drawnText=[];const plan=TuoguanStatement.layout(pngReport),job=TuoguanStatement.copy(pngReport);pngReport.student.name='之后修改不应进入图片';pngReport.records[0].method='之后修改';await job;
    const bitmap=await createImageBitmap(pngClipboard.at(-1));const result={height:bitmap.height,width:bitmap.width,plannedHeight:plan.height,records:drawnText.filter(x=>x.text.startsWith('合成方式')).map(x=>x.text),months:drawnText.filter(x=>/^2026年\d+月$/.test(x.text)).map(x=>x.text),text:drawnText.map(x=>x.text),negative:drawnText.find(x=>x.text.startsWith('-¥123,456,789.12')),gift:drawnText.find(x=>x.text==='¥22.88'),fee:drawnText.find(x=>x.text==='-¥98.76'),writeBeforeDraw};bitmap.close();return result;
  });
  assert.equal(long.records.length,55);assert.equal(new Set(long.records).size,55);assert.deepEqual(long.months,Array.from({length:12},(_,i)=>'2026年'+(i+1)+'月'));assert.equal(long.width,1160);assert.equal(long.height,long.plannedHeight);assert.ok(long.height>2600&&long.height<=12000);assert.equal(long.writeBeforeDraw,true);
  assert.ok(long.text.includes('期间实际/赠送退款'));assert.ok(long.text.includes('¥0.23'));assert.ok(!long.text.some(s=>s.includes('内部')||s.includes('之后修改')));assert.notEqual(long.negative.color,long.gift.color);assert.equal(long.fee.color,long.negative.color);
  if(process.env.TEST_ARTIFACT_DIR)fs.writeFileSync(path.join(process.env.TEST_ARTIFACT_DIR,'direct-copy-long.png'),Buffer.from((await c.evaluate('lastPng')).split(',')[1],'base64'));
  const huge=await evaluate(c,async()=>{const report=structuredClone(pngReport);report.months=Array.from({length:60},(_,i)=>(2022+Math.floor(i/12))+'-'+String(i%12+1).padStart(2,'0'));const before={copies,canvases:generated.length};const copied=await TuoguanStatement.copy(report);return {before,after:{copies,canvases:generated.length},copied,toast:document.querySelector('.toast').textContent}});
  assert.equal(huge.copied,false);assert.deepEqual(huge.after,huge.before);assert.equal(huge.toast,'图片过长，请缩小日期范围后复制');
  await evaluate(c,()=>{navigator.clipboard.write=async()=>{throw new DOMException('Denied','NotAllowedError')}});await c.click('.tg-statement-copy');await c.waitFor('!document.querySelector(".tg-statement-copy").disabled');assert.equal(await evaluate(c,()=>document.querySelector('.toast').textContent),'图片复制失败，请重试');
  await evaluate(c,()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{}})});await c.click('.tg-statement-copy');await c.waitFor('!document.querySelector(".tg-statement-copy").disabled');assert.equal(await evaluate(c,()=>document.querySelector('.toast').textContent),'当前浏览器不支持图片复制');
  await evaluate(c,()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{copies++;pngClipboard.push(await items[0].getType('image/png'))}}});canvasBlob=async()=>{throw Error('合成PNG编码失败')}});await c.click('.tg-statement-copy');await c.waitFor('!document.querySelector(".tg-statement-copy").disabled');assert.equal(await evaluate(c,()=>document.querySelector('.toast').textContent),'图片复制失败，请重试');
  await evaluate(c,()=>{canvasBlob=async()=>new Blob([new Uint8Array(16*1024*1024+1)],{type:'image/png'})});await c.click('.tg-statement-copy');await c.waitFor('!document.querySelector(".tg-statement-copy").disabled');assert.equal(await evaluate(c,()=>document.querySelector('.toast').textContent),'图片过长，请缩小日期范围后复制');
  await evaluate(c,()=>{canvasBlob=bitmap=>new Promise(resolve=>{window.releasePng=async()=>{resolve(await realCanvasBlob(bitmap));delete window.releasePng}});drawnText=[];window.beforeCopies=copies;const button=document.querySelector('.tg-statement-copy');button.click();button.click()});
  await c.waitFor('Boolean(window.releasePng)');assert.equal(await evaluate(c,()=>document.querySelector('.tg-statement-copy').disabled),true);assert.equal(await evaluate(c,()=>copies-beforeCopies),1);
  await c.evaluate("TuoguanUI.applyStatementRange('2026-12-01','2026-12-02')");assert.equal(await evaluate(c,()=>document.querySelector('.tg-statement-copy').disabled),true);
  await c.evaluate('releasePng()');await c.waitFor('!document.querySelector(".tg-statement-copy").disabled');
  assert.equal(await evaluate(c,()=>drawnText.some(x=>x.text.includes('2026-11-01 至 2026-12-03'))),true);assert.equal(await evaluate(c,()=>document.querySelector('.tg-detail-content').dataset.rangeStart),'2026-12-01');
  await evaluate(c,()=>{dismissToast();toastMessages=[]});await c.click('.tg-statement-copy');await c.waitFor('Boolean(window.releasePng)');await c.click('.tg-student-detail-panel .dialog-close');
  assert.deepEqual(await evaluate(c,()=>[generated.at(-1).width,generated.at(-1).height]),[1,1]);await c.evaluate('releasePng()');await evaluate(c,()=>new Promise(resolve=>setTimeout(resolve,30)));
  assert.deepEqual(await evaluate(c,()=>({toasts:toastMessages,alerts:alertMessages,confirms:confirmMessages,downloads:downloadNames,opens:openCalls,modals:document.querySelectorAll('.modal-backdrop').length})),{toasts:[],alerts:[],confirms:[],downloads:[],opens:[],modals:0});
  // Existing student-query/course-shot consumers keep the shared success and download fallback contract.
  const shared=await evaluate(c,async()=>{canvasBlob=realCanvasBlob;const bitmap=document.createElement('canvas');bitmap.width=bitmap.height=8;const success=await copyOrDownloadCanvasPng(bitmap,'synthetic-existing.png');navigator.clipboard.write=async()=>{throw Error('Denied')};const fallback=await copyOrDownloadCanvasPng(bitmap,'synthetic-existing.png');return {success,fallback,downloads:downloadNames,alerts:alertMessages.length}});
  assert.equal(shared.success.copied,true);assert.equal(shared.fallback.copied,false);assert.deepEqual(shared.downloads,['synthetic-existing.png']);assert.equal(shared.alerts,1);
  assert.deepEqual(c.exceptions,[]);assert.deepEqual(c.consoleErrors,[]);
});
