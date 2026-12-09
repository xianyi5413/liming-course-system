const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { test, before, after } = require('node:test');
const { freePort, launchBrowser } = require('./helpers/chrome_cdp');

const root = path.resolve(__dirname, '..');
const fixtures = [
  { id: 97501, type: '小班课', names: '隐私合成甲', grade: '初一' },
  { id: 97502, type: '小班课', names: '隐私合成乙 隐私合成丙', grade: '高一' },
  { id: 97503, type: '1V1', names: '公开合成甲', grade: '初一' },
  { id: 97504, type: '1V2', names: '公开合成乙 公开合成丙', grade: '初一' },
  // A deliberately unusual manual type proves privacy never guesses from headcount.
  { id: 97505, type: '1V3', names: '公开合成丁 公开合成戊 公开合成己 公开合成庚', grade: '高一' },
  { id: 97506, type: '合成选修课', names: '公开合成辛', grade: '高一' },
];
let temp, database, port, server, cookie;
const origin = () => `http://127.0.0.1:${port}`;
async function api(url) {
  const response = await fetch(`${origin()}${url}`, { headers: { cookie } });
  assert.equal(response.status, 200);
  return response.json();
}
function snapshot() {
  const db = new DatabaseSync(database, { readOnly: true });
  try { return db.prepare('SELECT id,student_names,course_type,course_type_source,status FROM lessons ORDER BY id').all(); }
  finally { db.close(); }
}
before(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'liming-notice-privacy-'));
  database = path.join(temp, 'synthetic.sqlite');
  const env = { ...process.env, DATA_DIR: temp, DB_PATH: database, SESSION_COOKIE_SECURE: 'false', BAIDU_APP_KEY: '', BAIDU_APP_SECRET: '', BAIDU_REDIRECT_URI: '' };
  const initialized = spawnSync(process.execPath, [path.join(root, 'src/server.js'), '--init-db'], { cwd: root, env, encoding: 'utf8', windowsHide: true });
  assert.equal(initialized.status, 0, initialized.stderr);
  const db = new DatabaseSync(database);
  db.exec("UPDATE settings SET value='2026-12-01' WHERE key='month_key'; INSERT INTO teachers(name,status) VALUES ('隐私验收老师','在职')");
  const student = db.prepare('INSERT INTO students(name,grade,status) VALUES (?, ?, ?)');
  const lesson = db.prepare(`INSERT INTO lessons(id,teacher_name,date,lesson_status,time_slot,classroom,grade,subject,student_names,course_status,status,month_key,course_type,course_type_source) VALUES (?,'隐私验收老师','2026-12-09','上课','09:00-11:00','A1',?,'数学',?,'已上','已上','2026-12-01',?,'manual')`);
  for (const item of fixtures) {
    for (const name of item.names.split(' ')) student.run(name, item.grade, '在读');
    lesson.run(item.id, item.grade, item.names.replaceAll(' ', '、'), item.type);
  }
  db.close();
  port = await freePort();
  let errors = '';
  server = spawn(process.execPath, [path.join(root, 'src/server.js')], { cwd: root, env: { ...env, PORT: String(port) }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  server.stderr.on('data', chunk => { errors += String(chunk); });
  for (let i = 0; i < 200; i++) {
    if (server.exitCode != null) throw new Error(errors);
    try { if ((await fetch(`${origin()}/api/version`)).ok) break; } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const response = await fetch(`${origin()}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'boss', password: '123456' }) });
  assert.equal(response.status, 200);
  cookie = response.headers.get('set-cookie').split(';')[0];
});
after(async () => {
  if (server?.exitCode == null) { const exited = new Promise(resolve => server.once('exit', resolve)); server.kill(); await exited; }
  if (temp) await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('notice APIs expose stored course types and retain real names, grouping and historical lessons', async () => {
  const before = snapshot();
  for (const route of ['course-notice', 'teacher-course-notice']) {
    const result = await api(`/api/${route}?start=2026-12-07&end=2026-12-13&only_teaching=1`);
    const rows = new Map(result.send_objects.flatMap(item => item.lessons).map(row => [row.id, row]));
    for (const fixture of fixtures) {
      assert.equal(rows.get(fixture.id)?.course_type, fixture.type);
      assert.deepEqual(rows.get(fixture.id)?.student_names.split('、').sort(), fixture.names.split(' ').sort());
    }
    assert.deepEqual(await api(`/api/${route}?start=2026-12-07&end=2026-12-13&only_teaching=1`), result);
  }
  assert.deepEqual(snapshot(), before);
});

test('Edge parent previews and copied/downloaded PNGs mask only small classes, persist preference and preserve workflow', async () => {
  const before = snapshot();
  const browser = await launchBrowser(path.join(temp, 'edge'), { browser: 'edge' });
  const page = browser.session;
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `const RealDate=Date; globalThis.Date=class extends RealDate { constructor(...args){ super(...(args.length?args:['2026-12-09T12:00:00+08:00'])); } static now(){return new RealDate('2026-12-09T12:00:00+08:00').getTime();} };` });
    await page.send('Browser.grantPermissions', { origin: origin(), permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await page.send('Page.navigate', { url: origin() });
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page.send('Page.bringToFront');
    await page.login();
    await page.evaluate("setActiveView('courseNotice'); render()");
    await page.waitFor('courseNoticeState.data?.send_objects?.length > 0 && !courseNoticeState.busy');
    assert.equal(await page.evaluate("document.querySelector('.course-notice-hide-small-class-names').checked"), true);
    const initial = await page.evaluate(`(() => {
      window.privacyLessons=[...new Map(courseNoticeState.data.send_objects.flatMap(item=>item.lessons).map(row=>[row.id,row])).values()].sort((a,b)=>a.id-b.id);
      window.privacyItem={...courseNoticeState.data.send_objects[0],send_object_name:'隐私合成甲与隐私合成乙',lessons:privacyLessons,lesson_count:privacyLessons.length};
      const preview=document.createElement('div'); preview.innerHTML=renderCourseNoticePreview(privacyItem);
      window.privacyDraws=[]; const draw=CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText=function(value,...args){ privacyDraws.push(String(value)); return draw.call(this,value,...args); };
      return {cells:[...preview.querySelectorAll('tbody tr')].map(tr=>tr.lastElementChild.textContent.trim()), badges:[...preview.querySelectorAll('tbody tr')].map(tr=>tr.lastElementChild.querySelectorAll('.entity-badge').length),teacher:buildCourseNoticeScreenshotModel(privacyItem,'teacher').cells.map(row=>row.at(-1)),teacherPreference:readTeacherCourseNoticeFilter()};
    })()`);
    assert.deepEqual(initial.cells.slice(0, 2), ['小班课学生', '小班课学生']);
    assert.deepEqual(initial.badges.slice(0, 2), [0, 0]);
    for (let i = 2; i < fixtures.length; i++) for (const name of fixtures[i].names.split(' ')) assert.ok(initial.cells[i].includes(name));
    for (let i = 0; i < fixtures.length; i++) for (const name of fixtures[i].names.split(' ')) assert.ok(initial.teacher[i].includes(name));
    assert.equal(Object.hasOwn(initial.teacherPreference, 'hideSmallClassNames'), false);

    // The very same canvas renderer is exercised by real ClipboardItem and download entry points.
    const pngs = await page.evaluate(`(async()=>{
      privacyDraws.length=0;
      await copyCourseNoticeImage(privacyItem,'parent','课程通知','/api/course-notice/complete',null,false);
      const copyDraws=[...privacyDraws], clipboard=await navigator.clipboard.read(), png=await clipboard[0].getType('image/png');
      const savedClick=HTMLAnchorElement.prototype.click; let download='';
      HTMLAnchorElement.prototype.click=function(){if(this.download)download=this.href;else savedClick.call(this);};
      privacyDraws.length=0;try {await downloadCourseNoticeImage(privacyItem,'parent','课程通知',false);}finally{HTMLAnchorElement.prototype.click=savedClick;}
      const downloadDraws=[...privacyDraws]; privacyDraws.length=0;
      const teacher=courseNoticeCanvas(privacyItem,'teacher');
      return {copyDraws,downloadDraws,teacherDraws:[...privacyDraws],copyBytes:png.size,download,teacher:teacher.toDataURL('image/png')};
    })()`);
    assert.ok(pngs.copyBytes > 1000);
    assert.match(pngs.download, /^data:image\/png;base64,/);
    assert.deepEqual(pngs.downloadDraws, pngs.copyDraws);
    assert.equal(pngs.copyDraws.filter(text => text === '小班课学生').length, 2);
    for (const fixture of fixtures) for (const name of fixture.names.split(' ')) {
      assert.equal(pngs.copyDraws.some(text => text.includes(name)), fixture.type !== '小班课');
      assert.ok(pngs.teacherDraws.some(text => text.includes(name)));
    }
    const artifacts = path.join(root, 'test-results', 'course-notice-privacy');
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'parent-mixed.png'), Buffer.from(pngs.download.split(',')[1], 'base64'));
    fs.writeFileSync(path.join(artifacts, 'teacher-mixed.png'), Buffer.from(pngs.teacher.split(',')[1], 'base64'));

    const savedWorkflow = await page.evaluate(`(() => {
      const item=courseNoticeState.data.send_objects[0];item.greeting='合成称呼保留';item.completed=true;item.completed_count=item.lessons.length;
      courseNoticeState.data.global_tail='合成尾句保留';courseNoticeSimpleActions[item.send_object_key]={image:true,message:false,done:false,busy:false};
      render(); window.privacyWorkflow=JSON.stringify({data:courseNoticeState.data,actions:courseNoticeSimpleActions});
      window.privacyFetches=[];const originalFetch=window.fetch;window.fetch=(url,...args)=>{privacyFetches.push(String(url));return originalFetch(url,...args)};
      return privacyWorkflow;
    })()`);
    await page.click('.course-notice-hide-small-class-names');
    assert.equal(await page.evaluate('JSON.stringify({data:courseNoticeState.data,actions:courseNoticeSimpleActions})'), savedWorkflow);
    assert.equal(await page.evaluate("privacyFetches.some(url=>/\\/api\\/course-notice(?:\\?|$)/.test(url))"), false);
    assert.equal(await page.evaluate("localStorage.getItem(COURSE_NOTICE_FILTER_KEY) && readCourseNoticeFilter().hideSmallClassNames"), false);
    const unmasked = await page.evaluate("buildCourseNoticeScreenshotModel(privacyItem).cells.map(row=>row.at(-1))");
    for (let i = 0; i < fixtures.length; i++) for (const name of fixtures[i].names.split(' ')) assert.ok(unmasked[i].includes(name));
    await page.evaluate('resetCourseNoticeFilterToThisWeek(); render()');
    await page.waitFor('courseNoticeState.data?.send_objects?.length > 0 && !courseNoticeState.busy');
    assert.equal(await page.evaluate('courseNoticeFilter.hideSmallClassNames'), false);
    await page.send('Page.reload');
    await page.waitFor("Boolean(document.querySelector('.nav-btn[data-nav-group=\"settings\"]'))");
    await page.evaluate("setActiveView('courseNotice'); render()");
    await page.waitFor('courseNoticeState.data?.send_objects?.length > 0 && !courseNoticeState.busy');
    assert.equal(await page.evaluate("document.querySelector('.course-notice-hide-small-class-names').checked"), false);
    await page.click('.course-notice-hide-small-class-names');

    // Layout switch uses the actual task button and the same PNG path.
    await page.click('.course-notice-layout-toggle[data-layout="simple"]');
    await page.evaluate(`(() => {
      const draw=CanvasRenderingContext2D.prototype.fillText; window.privacyDraws=[];
      CanvasRenderingContext2D.prototype.fillText=function(value,...args){ privacyDraws.push(String(value));return draw.call(this,value,...args); };
      window.privacySmallItem=courseNoticeState.data.send_objects.find(item=>item.lessons.every(row=>row.course_type==='小班课'));
      const tile=[...document.querySelectorAll('.notice-simple-tile')].find(tile=>tile.dataset.sendKey===privacySmallItem.send_object_key);
      tile.querySelector('[data-action="image"]').click();
    })()`);
    await page.waitFor('courseNoticeSimpleActions[privacySmallItem.send_object_key]?.image && !courseNoticeSimpleActions[privacySmallItem.send_object_key]?.busy');
    const simpleDraws = await page.evaluate('privacyDraws');
    assert.ok(simpleDraws.includes('小班课学生'));
    assert.ok(simpleDraws.every(text => !/隐私合成[甲乙丙]/.test(text)));
    for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
      const layout = await page.evaluate(`(() => {
        document.documentElement.dataset.theme=${JSON.stringify(theme)};
        courseNoticeLayoutMode='preview';render();
        const box=document.querySelector('.course-notice-hide-small-class-names').parentElement.getBoundingClientRect();
        return {overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth,visible:box.width>0&&box.left>=0&&box.right<=innerWidth,masked:document.querySelector('.notice-preview-mode').textContent.includes('小班课学生')};
      })()`);
      assert.deepEqual(layout, { overflow: false, visible: true, masked: true }, `${width}/${theme}`);
      const screenshot = await page.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(artifacts, `${width}-${theme}.png`), Buffer.from(screenshot.data, 'base64'));
    }
    assert.deepEqual(page.exceptions, []);
    assert.deepEqual(page.consoleErrors, []);
    assert.deepEqual(snapshot(), before);
  } finally { await browser.close(); }
});
