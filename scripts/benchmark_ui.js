// Isolated authenticated Edge workload. Optionally point at a clean comparison checkout.
// The clipboard scenario writes a synthetic PNG, so it is opt-in.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const { freePort, launchBrowser } = require('../tests/helpers/chrome_cdp');

const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const output = process.argv[3];
const month = '2026-12-01';
function seed(filename) {
  const db = new DatabaseSync(filename);
  const store = require(path.join(root, 'src/domain/tuoguan')).createStore(db);
  db.exec("UPDATE settings SET value='2026-12-01' WHERE key='month_key'");
  const student = db.prepare("INSERT INTO students(name,grade,status) VALUES (?,'高一','在读')");
  const teacher = db.prepare("INSERT INTO teachers(name,status) VALUES (?,'在职')");
  const pay = db.prepare("INSERT INTO recharge_records(student_name,grade,cur_recharge,cur_gift,recharge_date,source,month_key) VALUES (?,'高一',900,100,?,'manual',?)");
  const lesson = db.prepare(`INSERT INTO lessons(teacher_name,date,time_slot,classroom,grade,subject,student_names,status,course_status,lesson_status,month_key,sort_order,course_type,course_type_source)
    VALUES (?,?,'09:00-11:00',?,'高一',?,?,'已上','已上','上课',?,?,'小班课','auto')`);
  db.exec('BEGIN');
  for (let n = 0; n < 32; n++) teacher.run('任课教师' + n);
  for (let n = 0; n < 256; n++) {
    student.run('合成学员' + n);
    pay.run('合成学员' + n, month, month);
  }
  for (let day = 0; day < 61; day++) {
    const date = new Date(Date.UTC(2026, 10, 1 + day)).toISOString().slice(0, 10);
    for (let n = 0; n < 32; n++) {
      const names = Array.from({ length: 4 }, (_, j) => '合成学员' + ((n * 4 + j + day * 4) % 256)).join('、');
      lesson.run('任课教师' + n, date, '教室' + n, n % 2 ? '数学' : '英语', names, date.slice(0, 7) + '-01', n);
    }
  }
  db.exec(`WITH RECURSIVE nums(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM nums WHERE n<10000)
    INSERT INTO operation_logs(operation_type,operation_content) SELECT '模拟操作','记录'||n FROM nums; COMMIT`);
  const custodyMonth = require(path.join(root, 'src/domain/beijing_time')).beijingDateKey().slice(0, 7) + '-01';
  for (let i = 0; i < 32; i++) store.mutate('student', { name: '托管同学' + i, grade: '初一', start_date: custodyMonth, request_id: randomUUID() }, '合成');
  store.mutate('attendance', { date: custodyMonth, request_id: randomUUID(), rows: Array.from({ length: 32 }, (_, i) => ({ student_id: i + 1, status: '出勤', version: 0 })) }, '合成');
  db.close();
}

// Serialized into the page by CDP. Timing stops after the renderer has painted.
// Layout and content fingerprints are sampled *after* the timed operation.
function install() {
  performance.setResourceTimingBufferSize(2000);
  const tasks = [];
  new PerformanceObserver(list => tasks.push(...list.getEntries())).observe({ type: 'longtask', buffered: true });
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  window.readyWhen = async (fn) => {
    const deadline = performance.now() + 25000;
    while (!fn()) {
      if (performance.now() > deadline) throw Error('Page did not finish: ' + fn);
      await frame();
    }
  };
  window.sample = async (name, action) => {
    // Keep time spent waiting for CDP out of the authenticated first navigation.
    const start = name === 'dashboard' ? 0 : performance.now();
    await action();
    await frame();
    await frame();
    const end = performance.now();
    const resources = performance.getEntriesByType('resource').filter(r => r.startTime >= start && r.startTime <= end);
    const api = resources.filter(r => new URL(r.name).pathname.startsWith('/api/'));
    const bytes = values => values.reduce((sum, r) => sum + r.transferSize, 0);
    const root = document.querySelector('#content');
    const table = root.querySelector('table');
    const widths = [...(table?.tHead?.rows[0]?.cells || [])].map(cell => Math.round(cell.getBoundingClientRect().width));
    const long = tasks.filter(t => t.startTime >= start && t.startTime <= end);
    return { name, ms: end - start, requests: api.length, apiBytes: bytes(api), resourceBytes: bytes(resources),
      nodes: root.querySelectorAll('*').length, rows: root.querySelectorAll('tbody tr').length, widths,
      longTasks: long.length, longest: Math.max(0, ...long.map(t => t.duration)) };
  };
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liming-ui-perf-'));
  const port = await freePort(), origin = 'http://127.0.0.1:' + port;
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', SESSION_COOKIE_SECURE: 'false', DATA_DIR: dir,
    DB_PATH: path.join(dir, 'synthetic.sqlite'), BAIDU_APP_KEY: '', BAIDU_APP_SECRET: '', BAIDU_REDIRECT_URI: '' };
  delete env.APP_VERSION;
  delete env.APP_GIT_COMMIT;
  const options = { cwd: root, env, windowsHide: true };
  let server, browser;
  try {
    const init = spawnSync(process.execPath, ['src/server.js', '--init-db'], { ...options, encoding: 'utf8' });
    assert.equal(init.status, 0, init.stderr);
    seed(env.DB_PATH);
    server = spawn(process.execPath, ['src/server.js'], { ...options, stdio: 'ignore' });
    let version;
    for (let i = 0; i < 150; i++) {
      try { version = await (await fetch(origin + '/api/version')).json(); break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(version);
    const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'boss', password: '123456' }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    browser = await launchBrowser(dir, { browser: 'edge' });
    const c = browser.session;
    await c.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await c.send('Network.setCookie', { url: origin, name: cookie.split('=')[0], value: cookie.slice(cookie.indexOf('=') + 1) });
    await c.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + install + ')()' });
    await c.send('Performance.enable');
    const metrics = async () => Object.fromEntries((await c.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    const samples = [];
    async function measure(name, action, before = null) {
      before ||= await metrics();
      const result = await c.evaluate('new Promise((resolve,reject)=>setTimeout(()=>sample(' + JSON.stringify(name) + ', async()=>{' + action + '}).then(resolve,reject),0))');
      const after = await metrics();
      if (name === 'classGroups') {
        assert.ok(await c.evaluate('document.querySelector(".class-group-row")?.getBoundingClientRect().height > 0'));
      }
      if (output && process.env.UI_BENCH_SCREENSHOTS === '1' && ['classGroups','courseNotice','summary','lessons'].includes(name)) {
        const shot = await c.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(output + '.' + name + '.png', Buffer.from(shot.data, 'base64'));
      }
      for (const key of ['ScriptDuration', 'LayoutDuration', 'LayoutCount', 'TaskDuration']) result[key] = after[key] - before[key];
      samples.push(result);
      console.log(name, Math.round(result.ms), result.requests, result.nodes, result.rows, result.LayoutCount);
    }
    const initial = await metrics();
    await c.send('Page.navigate', { url: origin });
    await c.waitFor('typeof sample === "function"');
    await measure('dashboard', 'await readyWhen(()=>document.querySelector(".dashboard-page") && state.dashboard)', initial);
    const open = (name, prepare = '', ready = '') => measure(name, `setActiveView('${name}');${prepare};await load({refreshGlobal:false});${ready}`);
    await open('lessons', `Object.assign(lessonFilter,{start_date:'2026-11-01',end_date:'2026-12-31',date_preset_initialized:true})`);
    assert.equal(await c.evaluate('state.lessons.length'), 1952);
    await measure('filter', 'lessonFilter.subject="数学";updateLessonsViewDom()');
    await measure('search', 'lessonFilter.query="合成学员1";updateLessonsViewDom()');
    await measure('scheduleMode', 'scheduleMode=true;reRenderLessonsTbody()');
    await measure('studentPicker', 'document.querySelector("#lessons-tbody .schedule-student-popover .multi-select-toggle").click();await readyWhen(()=>document.querySelector(".floating-multi-select-menu .multi-select-option"))');
    await c.evaluate('closeOpenMultiSelectMenus()');
    await measure('cellSave', 'const input=document.querySelector(".lesson-note-input");input.value="合成修改";await handleLessonFieldChange(input);if(!state.lessons.some(r=>r.notes===input.value))throw Error("Save failed")');
    await open('weekMatrix', 'matrixRange={start:"2026-12-01",end:"2026-12-07",month_key:"2026-12-01"}');
    await open('summary');
    await measure('monthSwitch', 'await onActiveMonthChanged("2026-11-01")');
    await open('teacherSalary');
    await open('studentQuery', 'selectedStudent="合成学员0";studentQueryRange={mode:"range",start:"2026-11-01",end:"2026-12-31"}');
    await c.evaluate('window.syntheticReport=studentStatementReport()');
    await open('finance');
    await open('tgAttendance', '', 'await readyWhen(()=>document.querySelector(".tg-matrix"))');
    await open('tgSummary', '', 'await readyWhen(()=>document.querySelector("#tg-body tr[data-student]"))');
    await measure('tgDetail', 'document.querySelector("#tg-body tr[data-student]").click();await readyWhen(()=>document.querySelector(".tg-detail-content")?.dataset.loading==="false")');
    if (process.env.UI_BENCH_CLIPBOARD === '1') {
      await c.send('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
      await c.send('Page.bringToFront');
      await measure('tgCopy', 'const button=document.querySelector(".tg-statement-copy");button.click();await readyWhen(()=>!button.disabled&&document.querySelector(".toast")?.textContent==="图片已复制")');
      assert.ok(await c.evaluate('navigator.clipboard.read().then(items=>items.some(item=>item.types.includes("image/png")))'));
    }
    await c.click('.tg-student-detail-panel .dialog-close');
    await open('operationLogs', '', 'await readyWhen(()=>document.querySelector(".operation-log-filter"))');
    await open('courseNotice', 'Object.assign(courseNoticeFilter,{start:"2026-12-01",end:"2026-12-07"})', 'await readyWhen(()=>courseNoticeState.data)');
    await open('teacherCourseNotice', 'Object.assign(teacherCourseNoticeFilter,{start:"2026-12-01",end:"2026-12-07"})', 'await readyWhen(()=>teacherCourseNoticeState.data)');
    const png = await c.evaluate(`(async()=>{
      const results=[];
      for(const mode of ['parent','teacher','student']){
        const item=(mode==='teacher'?teacherCourseNoticeState:courseNoticeState).data.send_objects[0];
        const times=[];let canvas,blob;
        for(let i=0;i<7;i++){
          const start=performance.now();canvas=mode==='student'?studentStatementCanvas(syntheticReport):courseNoticeCanvas(item,mode);blob=await canvasBlob(canvas);times.push(performance.now()-start)
        }
        const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
        results.push({mode,ms:times.sort((a,b)=>a-b)[3],width:canvas.width,height:canvas.height,sha256:Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')});
      }
      return results;
    })()`);
    await c.evaluate('syncActiveMonthState("2026-12-01")');
    for (const name of ['recharges', 'openingBalances', 'classGroups', 'studentProfiles', 'teacherProfiles', 'teacherTravelFees',
      'teacherDetail', 'teacherSalaryRules', 'staffPayroll', 'staffAttendance', 'expenses', 'tgStudents', 'tgLedger', 'tgSettings',
      'baseData', 'pricing', 'userAdmin', 'audit']) {
      await open(name, name === 'teacherDetail' ? 'selectedTeacherDetail="任课教师0"' : '',
        name.startsWith('tg') ? 'await readyWhen(()=>!document.querySelector("#content .loading"))' : '');
    }
    assert.deepEqual(c.exceptions, []);
    assert.deepEqual(c.consoleErrors, []);
    const report = { version, browser: (await c.send('Browser.getVersion')).product, samples, png };
    if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2));
  } finally {
    await browser?.close();
    if (server?.exitCode === null) { const ended = new Promise(resolve => server.once('exit', resolve)); server.kill(); await ended; }
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
