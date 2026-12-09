const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { before, after, test } = require('node:test');
const { freePort, launchBrowser } = require('./helpers/chrome_cdp');
const { exportFullData, verifyFullData, restoreFullData } = require('../src/excel/full_backup');

const root = path.resolve(__dirname, '..');
const teacher = '历史推断合成老师';
const names = '历史甲、历史乙、历史丙';
let temp, database, environment, server, port, cookie;
const origin = () => `http://127.0.0.1:${port}`;
function withDb(action) { const db = new DatabaseSync(database); try { return action(db); } finally { db.close(); } }
function init(filename) {
  const result = spawnSync(process.execPath, [path.join(root, 'src/server.js'), '--init-db'], { cwd: root, env: { ...environment, DB_PATH: filename }, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
}
async function api(url, method = 'GET', body, auth = cookie) {
  const response = await fetch(origin() + url, { method, headers: { cookie: auth || '', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function login(username) {
  const result = await fetch(origin() + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: '123456' }) });
  assert.equal(result.status, 200); return result.headers.get('set-cookie').split(';')[0];
}
const draft = (subject, extra = {}) => ({ teacher_name: teacher, grade: '高三', subject, student_names: names, date: '2026-12-09', month_key: '2026-12-01', time_slot: '09:00-11:00', classroom: '历史教室', status: '待上', allow_conflicts: true, ...extra });
function seed(subject, types, extra = {}) {
  return withDb(db => types.map((type, index) => {
    const row = draft(subject, { date: `2025-09-${String(index + 1).padStart(2, '0')}`, month_key: '2025-09-01', status: '已上', ...extra });
    return Number(db.prepare(`INSERT INTO lessons(teacher_name,grade,subject,student_names,date,month_key,time_slot,classroom,status,course_status,lesson_status,course_type,course_type_source,teacher_salary,teacher_salary_source)
      VALUES (?,?,?,?,?,?,?,?,?,'已上','上课',?,?,123.45,'manual')`).run(row.teacher_name, row.grade, row.subject, row.student_names, row.date, row.month_key, row.time_slot, row.classroom, row.status, type, extra.course_type_source || 'manual').lastInsertRowid);
  }));
}
function row(id) { return withDb(db => ({ ...db.prepare('SELECT * FROM lessons WHERE id=?').get(id) })); }
async function create(subject, extra = {}) {
  const result = await api('/api/lessons', 'POST', draft(subject, extra));
  assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data;
}
before(async () => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'liming-course-history-'));
  database = path.join(temp, 'synthetic.sqlite');
  environment = { ...process.env, DATA_DIR: temp, DB_PATH: database, SESSION_COOKIE_SECURE: 'false', BAIDU_APP_KEY: '', BAIDU_APP_SECRET: '', BAIDU_REDIRECT_URI: '' };
  init(database);
  withDb(db => {
    db.prepare("INSERT INTO teachers(name,status) VALUES (?,'在职'),('历史另一老师','在职')").run(teacher);
    for (const name of names.split('、')) db.prepare("INSERT INTO students(name,grade,status) VALUES (?,'高三','在读')").run(name);
    db.prepare("UPDATE settings SET value='2026-12-01' WHERE key='month_key'").run();
    const hash = db.prepare("SELECT password_hash FROM users WHERE username='boss'").get().password_hash;
    for (const [username, readonly] of [['history-editor', 0], ['history-reader', 1]]) {
      const id = db.prepare("INSERT INTO users(username,display_name,role,readonly_override,password_hash,status,permission_override_enabled) VALUES (?,?,'academic',?,?,'active',1)").run(username, username, readonly, hash).lastInsertRowid;
      db.prepare("INSERT INTO user_page_permissions(user_id,permission_key,enabled) VALUES (?,'lessons',1)").run(id);
    }
  });
  port = await freePort(); let error = '';
  server = spawn(process.execPath, [path.join(root, 'src/server.js')], { cwd: root, env: { ...environment, PORT: String(port) }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  server.stderr.on('data', chunk => { error += String(chunk); });
  for (let i = 0; i < 200; i++) { if (server.exitCode != null) throw Error(error); try { if ((await fetch(origin() + '/api/version')).ok) break; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
  cookie = await login('boss');
});
after(async () => {
  if (server?.exitCode == null) { const done = new Promise(resolve => server.once('exit', resolve)); server.kill(); await done; }
  if (temp) await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('single API infers majority across years, normalizes exact students, excludes future and invalid types', async () => {
  seed('历史多数', ['小班课', '小班课', '1V3']);
  seed('历史多数', Array(5).fill('1V3'), { date: '2027-01-01' });
  const inherited = await create('历史多数', { student_names: '历史丙,历史甲；历史乙、历史甲' });
  assert.equal(inherited.course_type, '小班课'); assert.equal(inherited.course_type_source, 'auto');
  const defaultDate = await create('历史多数', { date: '', month_key: '2026-12-01' });
  assert.equal(defaultDate.date, '2026-12-01'); assert.equal(defaultDate.course_type, '小班课');
  for (const extra of [{ teacher_name: '历史另一老师' }, { grade: '高二' }, { subject: '完全新科目' }, { student_names: '历史甲、历史乙' }]) {
    const created = await create('历史多数', extra); assert.equal(created.course_type, extra.student_names ? '1V2' : '1V3');
  }
  const forgedStudents = await create('历史多数', { student_names: '其他合成甲、其他合成乙', students_key: names, students_display: names });
  assert.equal(forgedStudents.course_type, '1V2'); assert.equal(row(forgedStudents.id).student_names, '其他合成甲、其他合成乙');
  assert.equal((await create('历史多数', { teacher_name: '历史另一老师', teacher })).course_type, '1V3');
  seed('初中历史', ['小班课', '小班课', '1V2'], { grade: '初二', student_names: '初中合成甲、初中合成乙' });
  assert.equal((await create('初中历史', { grade: '初二', student_names: '初中合成乙、初中合成甲' })).course_type, '小班课');
  assert.equal((await api('/api/settings', 'POST', { custom_course_types_senior: '["历史特训"]' })).status, 200);
  seed('自定义历史', ['历史特训', '历史特训', '1V3']);
  assert.equal((await create('自定义历史')).course_type, '历史特训');
  assert.equal((await api('/api/settings', 'POST', { custom_course_types_senior: '[]' })).status, 200);
  assert.equal((await create('自定义历史', { date: '2026-12-10' })).course_type, '1V3');
  assert.ok(withDb(db => db.prepare("SELECT COUNT(*) n FROM lessons WHERE course_type='历史特训'").get().n) >= 3);
});

test('same-day API tie follows business time then stable ID without treating future lessons as history', async () => {
  seed('并列历史', ['1V3'], { date: '2026-12-08', time_slot: '09:00-11:00' });
  seed('并列历史', ['小班课'], { date: '2026-12-08', time_slot: '13:00-15:00' });
  seed('并列历史', ['1V3', '1V3'], { date: '2026-12-09', time_slot: '15:00-17:00' });
  assert.equal((await create('并列历史', { time_slot: '09:00-11:00' })).course_type, '小班课');
  seed('稳定ID', ['1V3', '小班课'], { date: '2026-12-08', time_slot: '09:00-11:00' });
  assert.equal((await create('稳定ID')).course_type, '小班课');
});

test('automatic edits cover all identity fields while other edits, completed and explicit types remain protected', async () => {
  seed('编辑目标', ['小班课']);
  const automatic = await create('编辑来源');
  const changed = await api(`/api/lessons/${automatic.id}`, 'PATCH', { subject: '编辑目标', allow_conflicts: true });
  assert.equal(changed.status, 200); assert.equal(changed.data.course_type, '小班课');
  const unrelated = await api(`/api/lessons/${automatic.id}`, 'PATCH', { notes: '只改备注', classroom: '另一教室', date: '2026-01-01', time_slot: '15:00-17:00', allow_conflicts: true });
  assert.equal(unrelated.data.course_type, '小班课');
  const teacherChanged = await api(`/api/lessons/${automatic.id}`, 'PATCH', { teacher_name: '历史另一老师', allow_conflicts: true });
  assert.equal(teacherChanged.data.course_type, '1V3');
  for (const source of ['manual', 'legacy', 'auto']) {
    const id = seed('保护' + source, ['小班课'], { course_type_source: source })[0]; const original = row(id);
    const patch = await api(`/api/lessons/${id}`, 'PATCH', { subject: '保护后的新科目', student_names: '历史甲', allow_conflicts: true });
    assert.equal(patch.status, 200); assert.equal(patch.data.course_type, '小班课');
    assert.equal(patch.data.teacher_salary, original.teacher_salary);
  }
  const batch = await api('/api/lessons/batch-create', 'POST', { lessons: [draft('批改来源', { date: '2026-12-15', time_slot: '09:00-11:00' }), draft('批改来源', { date: '2026-12-16', time_slot: '13:00-15:00' })] });
  assert.equal(batch.status, 201);
  const edited = await api('/api/lessons/batch', 'PATCH', { ids: batch.data.lessons.map(item => item.id), changes: { subject: '编辑目标' } });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.ok(batch.data.lessons.every(item => row(item.id).course_type === '小班课'));
});

test('batch inference freezes original history and explicit copies preserve types only for the same identity', async () => {
  const sources = seed('批次快照', ['小班课', '1V3']);
  const batch = await api('/api/lessons/batch-create', 'POST', { lessons: [draft('批次快照', { source_id: sources[0], course_type: '小班课', date: '2026-11-01' }), draft('批次快照')] });
  assert.equal(batch.status, 201, JSON.stringify(batch.data));
  assert.deepEqual(batch.data.lessons.map(item => item.course_type), ['小班课', '1V3']);
  const retired = seed('退休源类型', ['退休课型'])[0];
  const copy = await api('/api/lessons/copy', 'POST', { source_lesson_ids: [retired], target_dates: ['2026-12-12'] });
  assert.equal(copy.status, 201); assert.equal(copy.data.lessons[0].course_type, '退休课型');
  const changed = await api('/api/lessons/batch-create', 'POST', { lessons: [draft('不同复制身份', { source_id: retired, course_type: '退休课型', date: '2026-12-13', student_names: '历史甲、历史乙' })] });
  assert.equal(changed.status, 201, JSON.stringify(changed.data)); assert.equal(changed.data.lessons[0].course_type, '1V2'); assert.equal(changed.data.lessons[0].course_type_source, 'auto');
  const count = withDb(db => db.prepare('SELECT COUNT(*) n FROM lessons').get().n);
  const invalid = await api('/api/lessons/batch-create', 'POST', { lessons: [draft('非法批次不落库'), draft('非法批次第二条', { date: 'not-a-date' })] });
  assert.equal(invalid.status, 400); assert.equal(withDb(db => db.prepare('SELECT COUNT(*) n FROM lessons').get().n), count);
});

test('ordinary endpoints reject type provenance injection and preserve manual authorization and audit', async () => {
  const editor = await login('history-editor'), readonly = await login('history-reader');
  const created = await api('/api/lessons', 'POST', draft('授权新增'), editor); assert.equal(created.status, 201);
  for (const extra of [{ course_type: '小班课' }, { course_type_source: 'manual' }]) {
    assert.equal((await api('/api/lessons', 'POST', draft('越权新增', extra), editor)).status, 400);
    const batch = await api('/api/lessons/batch-create', 'POST', { lessons: [draft('越权批次', extra)] }, editor);
    if (extra.course_type) assert.equal(batch.status, 400);
    else { assert.equal(batch.status, 201); assert.equal(batch.data.lessons[0].course_type_source, 'auto'); }
    assert.equal((await api(`/api/lessons/${created.data.id}`, 'PATCH', extra, editor)).status, 400);
  }
  assert.equal((await api('/api/lessons', 'POST', draft('只读新增'), readonly)).status, 403);
  const group = (await api('/api/class-groups')).data.class_groups.find(item => item.lesson_ids.includes(created.data.id));
  const body = { mode: 'lesson', group_key: group.group_key, lesson_ids: [created.data.id], course_type: '小班课' };
  assert.equal((await api('/api/class-groups/course-type', 'PATCH', body, editor)).status, 403);
  assert.equal((await api('/api/class-groups/course-type', 'PATCH', body)).status, 200);
  assert.equal((await create('授权新增', { date: '2026-12-10' })).course_type, '小班课');
  assert.equal(row(created.data.id).course_type_source, 'manual');
  assert.ok(withDb(db => db.prepare("SELECT COUNT(*) n FROM operation_logs WHERE operation_type='修改课程类型'").get().n) > 0);
});

test('final inferred type drives salary workflow, exact student rules and complete Excel round trip', async () => {
  const subject = '财务推断'; seed(subject, ['小班课', '小班课']);
  withDb(db => {
    const teacherId = db.prepare('SELECT id FROM teachers WHERE name=?').get(teacher).id;
    const table = db.prepare("INSERT INTO salary_tables(name,teacher_id,effective_start,effective_end) VALUES ('推断薪资表',?,'2026-12-01','2026-12-31')").run(teacherId).lastInsertRowid;
    for (const [type, formula] of [['小班课', '333'], ['1V3', '111']]) db.prepare("INSERT INTO salary_table_rules(salary_table_id,grade,course_type,formula) VALUES (?,'高三',?,?)").run(table, type, formula);
    db.prepare("INSERT INTO teacher_salary_rules(teacher_name,grade,subject,student_names,salary_per_unit,unit_hours,is_active) VALUES (?,'高三',?,?,185.5,2,1)").run(teacher, subject, names);
    for (const name of names.split('、')) db.prepare("INSERT INTO student_pricing(student_name,grade,subject,student_names,custom_price) VALUES (?,'高三',?,?,219.5)").run(name, subject, names);
  });
  const created = await create(subject, { status: '已上', time_slot: '17:00-19:00' });
  assert.equal(created.course_type, '小班课'); assert.equal(created.teacher_salary, 185.5);
  const workflow = await api('/api/teacher-detail/workflow?' + new URLSearchParams({ teacher, start: created.date, end: created.date }));
  assert.equal(workflow.status, 200); const salary = workflow.data.lessons.find(item => item.id === created.id);
  assert.equal(salary.course_type, '小班课'); assert.equal(salary.teacher_base_salary, 333);
  const boot = await api('/api/bootstrap?month=2026-12-01');
  const fees = boot.data.derived.fee_details.filter(item => item.lesson_id === created.id);
  assert.equal(fees.length, 3); assert.ok(fees.every(item => item.unit_price === 219.5));
  const filename = path.join(temp, 'history.xlsx'), restored = path.join(temp, 'restored.sqlite');
  exportFullData({ dbPath: database, outputPath: filename }); const before = verifyFullData(filename);
  assert.equal(before.version, 15); init(restored); restoreFullData({ dbPath: restored, inputPath: filename });
  const next = path.join(temp, 'restored.xlsx'); exportFullData({ dbPath: restored, outputPath: next }); const after = verifyFullData(next);
  for (const table of ['lessons', 'class_groups', 'student_pricing', 'fee_overrides', 'student_opening_balances', 'teacher_salary_rules', 'salary_tables', 'salary_table_rules', 'settings', 'roles', 'role_permissions', 'users', 'user_page_permissions']) assert.deepEqual(after.data[table], before.data[table], table);
});

test('Edge actual add modal, class groups and parent PNG use inherited small-class type', async () => {
  const subject = '界面推断'; seed(subject, ['小班课', '小班课']);
  const pending = await create('界面编辑来源', { date: '2026-12-21' });
  const browser = await launchBrowser(path.join(temp, 'edge'), { browser: 'edge' }); const page = browser.session;
  try {
    await page.send('Page.navigate', { url: origin() }); await page.login();
    await page.evaluate(`(async()=>{ activeMonth='2026-12-01';setActiveView('lessons');lessonFilter.start_date='2026-12-01';lessonFilter.end_date='2026-12-31';await load({refreshGlobal:false});lessonCreateDraft=${JSON.stringify({ ...draft(subject, { date: '2026-12-20', status: '已上' }), selected_students: names.split('、') })};render();})()`);
    await page.waitFor("Boolean(document.querySelector('.lesson-create-confirm'))");
    await page.click('.lesson-create-confirm'); await page.waitFor("!document.querySelector('.lesson-create-modal')");
    const created = withDb(db => db.prepare('SELECT * FROM lessons WHERE subject=? AND date=?').get(subject, '2026-12-20'));
    assert.ok(created); assert.equal(created.course_type, '小班课');
    const table = await page.evaluate(`(()=>{const row=state.lessons.find(row=>row.id===${created.id});return {type:row.course_type,rendered:[...document.querySelectorAll('.lesson-table tbody tr')].some(node=>node.textContent.includes(${JSON.stringify(subject)})&&node.textContent.includes('小班课'))};})()`);
    assert.deepEqual(table, { type: '小班课', rendered: true });
    await page.evaluate('scheduleMode=true;reRenderLessonsTbody()');
    await page.click(`[data-lesson-edit-trigger][data-lesson-id="${pending.id}"][data-field="subject"]`);
    await page.click(`.custom-select-option[data-value="${subject}"]`);
    await page.waitFor(`state.lessons.find(row=>row.id===${pending.id})?.course_type==='小班课' && !document.querySelector('.schedule-inline-picker-native')`);
    assert.equal(await page.evaluate(`document.querySelector('[data-lesson-id="${pending.id}"][data-field="course_type"]').textContent.trim()`), '小班课');
    await page.click(`[data-lesson-edit-trigger][data-lesson-id="${pending.id}"][data-field="teacher_name"]`);
    await page.click('.custom-select-option[data-value="历史另一老师"]');
    await page.waitFor(`state.lessons.find(row=>row.id===${pending.id})?.course_type==='1V3' && !document.querySelector('.schedule-inline-picker-native')`);
    assert.equal(await page.evaluate(`document.querySelector('[data-lesson-id="${pending.id}"][data-field="course_type"]').textContent.trim()`), '1V3');
    await page.evaluate("(async()=>{setActiveView('classGroups');await load({refreshGlobal:false});render();})()");
    assert.equal(await page.evaluate(`document.querySelector('#content').textContent.includes(${JSON.stringify(subject)}) && document.querySelector('#content').textContent.includes('小班课')`), true);
    const notice = await api('/api/course-notice?start=2026-12-20&end=2026-12-20&only_teaching=1');
    const item = notice.data.send_objects.find(item => item.lessons.some(lesson => lesson.id === created.id)); assert.ok(item);
    const image = await page.evaluate(`(()=>{const item=${JSON.stringify(item)};courseNoticeFilter.hideSmallClassNames=true;const preview=document.createElement('div');preview.innerHTML=renderCourseNoticePreview(item);let texts=[];const draw=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(value,...args){texts.push(String(value));return draw.call(this,value,...args)};let png,teacherPng,draws;try{png=courseNoticeCanvas(item,'parent').toDataURL('image/png');draws=texts;texts=[];teacherPng=courseNoticeCanvas(item,'teacher').toDataURL('image/png')}finally{CanvasRenderingContext2D.prototype.fillText=draw}return {preview:preview.textContent,draws,png,teacherPng,teacher:texts};})()`);
    assert.ok(image.preview.includes('小班课学生')); assert.ok(image.draws.includes('小班课学生'));
    for (const name of names.split('、')) { assert.ok(!image.draws.some(text => text.includes(name))); assert.ok(image.teacher.some(text => text.includes(name))); }
    const artifacts = path.join(root, 'test-results', 'course-type-history'); fs.mkdirSync(artifacts, { recursive: true });
    for (const [filename, data] of [['inherited-parent.png', image.png], ['inherited-teacher.png', image.teacherPng]]) fs.writeFileSync(path.join(artifacts, filename), Buffer.from(data.split(',')[1], 'base64'));
    assert.deepEqual(page.exceptions, []); assert.deepEqual(page.consoleErrors, []);
  } finally { await browser.close(); }
});
