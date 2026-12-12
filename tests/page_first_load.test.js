const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { test } = require("node:test");
const { freePort, launchChrome } = require("./helpers/chrome_cdp");

const root = path.resolve(__dirname, "..");
const MONTH = "2026-07-01";

async function waitForServer(server, port, stderr) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (server.exitCode != null) throw new Error(`server exited: ${stderr()}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/api/version`)).ok) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`server did not start: ${stderr()}`);
}

function seed(db) {
  db.exec(`
    UPDATE settings SET value='${MONTH}' WHERE key='month_key';
    INSERT INTO teachers(id,name,status) VALUES (7101,'首次加载老师','在职');
    INSERT INTO students(id,name,grade,status) VALUES (7201,'首次加载学生','初一','在读');
    INSERT INTO student_pricing(id,student_name,grade,subject,student_names,custom_price,notes) VALUES (7301,'首次加载学生','初一','数学','首次加载学生',188.50,'首次加载单价');
    INSERT INTO class_groups(id,teacher,grade,subject,students_key,students_display,class_name) VALUES (7351,'首次加载老师','初一','数学','首次加载学生','首次加载学生','首次加载班级');
    INSERT INTO teacher_salary_rules(id,teacher_name,grade,subject,student_names,salary_per_unit,unit_hours,is_active,notes) VALUES (7401,'首次加载老师','初一','数学','首次加载学生',220,2,1,'首次加载薪资规则');
    UPDATE pricing_standards SET unit_price=166.00,description='首次加载规则' WHERE grade='初一' AND student_count=1;
    INSERT INTO lessons(id,teacher_name,date,lesson_status,time_slot,classroom,grade,subject,student_names,notes,course_status,status,teacher_salary,teacher_salary_source,month_key,sort_order)
      VALUES (7501,'首次加载老师','2026-07-08','上课','09:00-11:00','A1','初一','数学','首次加载学生','首次加载课程','已上','已上',220.00,'manual','2026-07-01',1);
    INSERT INTO recharge_records(id,student_name,grade,cur_recharge,cur_gift,recharge_date,notes,source,month_key) VALUES (7601,'首次加载学生','初一',1000,100,'2026-07-03','首次加载充值','manual','2026-07-01');
    INSERT INTO student_opening_balances(id,student_name,grade,opening_actual_balance,opening_gift_balance,notes) VALUES (7701,'首次加载学生','初一',500,50,'全局期初余额');
    INSERT INTO teacher_travel_fees(id,month_key,teacher_name,week_index,week_start,week_end,amount,notes) VALUES (7801,'2026-07-01','首次加载老师',1,'2026-07-01','2026-07-07',30,'首次加载车费');
    INSERT INTO lessons(id,teacher_name,date,lesson_status,time_slot,classroom,grade,subject,student_names,notes,course_status,status,teacher_salary,teacher_salary_source,month_key,sort_order)
      VALUES (7502,'首次加载老师','2026-08-08','上课','09:00-11:00','A2','初一','数学','首次加载学生','八月课程','已上','已上',230.00,'manual','2026-08-01',1);
  `);
}

async function withBrowser(action) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liming-first-view-"));
  const database = path.join(tempRoot, "data.sqlite");
  const environment = { ...process.env, DATA_DIR: tempRoot, DB_PATH: database, SESSION_COOKIE_SECURE: "false", BAIDU_APP_KEY: "", BAIDU_APP_SECRET: "", BAIDU_REDIRECT_URI: "" };
  const initialized = spawnSync(process.execPath, [path.join(root, "src/server.js"), "--init-db"], { cwd: root, env: environment, encoding: "utf8" }); assert.equal(initialized.status, 0, initialized.stderr);
  const db = new DatabaseSync(database); seed(db); db.close();
  const port = await freePort(); let stderr = "";
  const server = spawn(process.execPath, [path.join(root, "src/server.js")], { cwd: root, env: { ...environment, PORT: String(port) }, stdio: ["ignore", "ignore", "pipe"], windowsHide: true }); server.stderr.on("data", (chunk) => { stderr += String(chunk); });
  let chrome;
  try {
    await waitForServer(server, port, () => stderr); chrome = await launchChrome(path.join(tempRoot, "chrome-profile")); await chrome.session.send("Page.navigate", { url: `http://127.0.0.1:${port}/` }); await action(chrome.session);
  } finally {
    if (chrome) { await chrome.session.close(); if (chrome.child.exitCode == null) chrome.child.kill("SIGTERM"); }
    if (server.exitCode == null) server.kill("SIGTERM"); await new Promise((resolve) => setTimeout(resolve, 200));
    try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch {}
  }
}

async function openView(browser, group, view) {
  if (view === "studentQuery" || view === "studentPricing") {
    await browser.evaluate("setActiveView('studentQuery');selectedStudent='首次加载学生';studentQueryRange={mode:'range',start:'2026-07-01',end:'2026-07-31'};load({refreshGlobal:false})");
  } else if (view === "teacherSalaryRules") {
    await browser.evaluate("setActiveView('teacherSalaryRules');load({refreshGlobal:false})");
  } else {
  if (!await browser.evaluate(`Boolean(document.querySelector('.nav-sub-btn[data-view="${view}"]'))`)) await browser.click(`.nav-btn[data-nav-group="${group}"]`);
  await browser.waitFor(`Boolean(document.querySelector('.nav-sub-btn[data-view="${view}"]'))`);
  await browser.click(`.nav-sub-btn[data-view="${view}"]`);
  }
}

test("late matrix ranges and notice responses cannot overwrite a newer view or login", async () => withBrowser(async browser => {
  await browser.login("boss", "123456");
  const result = await browser.evaluate(`(async () => {
    setActiveView('weekMatrix');
    const realRequest = request, pending = [];
    try {
      request = () => new Promise(resolve => pending.push(resolve));
      matrixRange = {start:'2026-07-01',end:'2026-07-07'};
      const first = loadWeekMatrixRangeOnly();
      matrixRange = {start:'2026-08-01',end:'2026-08-07'};
      const next = loadWeekMatrixRangeOnly();
      pending[1]({lessons:[{id:7502}]});
      await next;
      pending[0]({lessons:[{id:7501}]});
      await first;
      const id = state.week_lessons[0].id;
      setActiveView('dashboard');
      const notice = loadCourseNoticeData(true), teacher = loadTeacherCourseNoticeData(true);
      auth.user = null;
      renderLogin();
      pending.slice(2).forEach(resolve => resolve({items:[]}));
      await Promise.all([notice,teacher]);
      return [id,courseNoticeState.data,teacherCourseNoticeState.data,state];
    } finally { request = realRequest; }
  })()`);
  assert.deepEqual(result, [7502, null, null, null]);
}));

const scenarios = [
  { name: "费用汇总", group: "students", view: "summary", title: "学生费用汇总", row: ".student-summary-table tbody tr:not(.empty)", text: "首次加载学生" },
  { name: "学生查询规则", group: "students", view: "studentQuery", title: "学生查询", row: ".student-pricing-rule-row", text: "首次加载学生", direct: true },
  { name: "教师薪资汇总", group: "teachers", view: "teacherSalary", title: "薪资汇总", row: ".teacher-salary-summary-row", text: "首次加载老师" },
  { name: "教师车费明细", group: "teachers", view: "teacherTravelFees", title: "车费明细", row: ".teacher-travel-fee-row", text: "首次加载老师" },
  { name: "充值记录", group: "students", view: "recharges", title: "充值记录", row: ".recharge-row", text: "首次加载学生", direct: true },
  { name: "期初余额", group: "students", view: "openingBalances", title: "期初余额", row: ".opening-balance-row", text: "首次加载学生", direct: true },
  { name: "班级管理", group: "students", view: "classGroups", title: "班级管理", row: ".class-group-row", text: "首次加载老师", direct: true },
  { name: "学生档案", group: "students", view: "studentProfiles", title: "学生档案", row: ".profile-row[data-kind=\"students\"]", text: "首次加载学生", direct: true },
  { name: "教师课时明细", group: "teachers", view: "teacherDetail", title: "课时明细", row: ".teacher-detail-table tbody tr:not(.empty)", text: "首次加载老师", direct: true, selectTeacher: true },
  { name: "教师薪资规则", group: "teachers", view: "teacherSalaryRules", title: "薪资规则", row: ".teacher-salary-rule-row", text: "首次加载老师", direct: true },
  { name: "教师档案", group: "teachers", view: "teacherProfiles", title: "老师档案", row: ".profile-row[data-kind=\"teachers\"]", text: "首次加载老师", direct: true },
];

for (const scenario of scenarios) test(`${scenario.name} from a fresh home session loads current data on first click`, async () => withBrowser(async (browser) => {
  await browser.login("boss", "123456");
  assert.equal(await browser.evaluate("document.querySelector('#topbar')?.textContent.includes('首页')"), true);
  await openView(browser, scenario.group, scenario.view);
  if (scenario.selectTeacher) {
    await browser.waitFor("document.querySelector('.teacher-detail-table .empty')?.textContent.includes('请先选择教师')");
    await browser.evaluate("(() => { const input=document.querySelector('input.teacher-detail-teacher-select'); input.value='首次加载老师'; input.dispatchEvent(new Event('change',{bubbles:true})); })()");
  }
  await browser.waitFor(`document.querySelector('#topbar')?.textContent.includes(${JSON.stringify(scenario.title)}) && document.querySelectorAll(${JSON.stringify(scenario.row)}).length > 0 && document.body.textContent.includes(${JSON.stringify(scenario.text)})`);
  assert.equal(await browser.evaluate("document.querySelector('.month-select')?.value || '2026-07-01'"), MONTH);
  if (!scenario.direct) assert.equal(browser.responses.some((response) => /\/api\/bootstrap\?/.test(response.url) && /month=2026-07-01/.test(response.url) && response.status === 200), true, JSON.stringify(browser.responses));
  if (scenario.view === "studentQuery") {
    assert.equal(browser.responses.some((response) => new RegExp("/api/student-pricing-query\\?").test(response.url) && /start=2026-07-01/.test(response.url) && response.status === 200), true, JSON.stringify(browser.responses));
    assert.equal(browser.responses.some((response) => /\/api\/bootstrap\?/.test(response.url) && /month=2026-07-01/.test(response.url)), false, JSON.stringify(browser.responses));
  }
  assert.deepEqual(browser.exceptions, []); assert.deepEqual(browser.consoleErrors, []);
  await openView(browser, "home", "dashboard"); await browser.waitFor("document.querySelector('#topbar')?.textContent.includes('首页')");
  await openView(browser, scenario.group, scenario.view);
  if (scenario.selectTeacher) {
    await browser.waitFor("document.querySelector('.teacher-detail-table .empty')?.textContent.includes('请先选择教师')");
    await browser.evaluate("(() => { const input=document.querySelector('input.teacher-detail-teacher-select'); input.value='首次加载老师'; input.dispatchEvent(new Event('change',{bubbles:true})); })()");
  }
  await browser.waitFor(`document.querySelectorAll(${JSON.stringify(scenario.row)}).length > 0`);
  assert.deepEqual(browser.exceptions, []);
}));

test("month switching refreshes the full-bootstrap cache without stale fee details", async () => withBrowser(async (browser) => {
  await browser.login("boss", "123456"); await openView(browser, "students", "summary");
  await browser.waitFor("state.derived.fee_details.some(row=>row.notes==='首次加载课程')");
  await browser.evaluate("(() => { const select=document.querySelector('.month-select'); select.value='2026-08-01'; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await browser.waitFor("document.querySelector('#topbar')?.textContent.includes('8月') && state.derived.fee_details.some(row=>row.notes==='八月课程') && !state.derived.fee_details.some(row=>row.notes==='首次加载课程')");
  await browser.evaluate("(() => { const select=document.querySelector('.month-select'); select.value='2026-07-01'; select.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await browser.waitFor("document.querySelector('#topbar')?.textContent.includes('7月') && state.derived.fee_details.some(row=>row.notes==='首次加载课程') && !state.derived.fee_details.some(row=>row.notes==='八月课程')");
  assert.deepEqual(browser.exceptions, []); assert.deepEqual(browser.consoleErrors, []);
}));

test("fee and teacher detail headers and row cells share the approved column order", async () => withBrowser(async (browser) => {
  await browser.login("boss", "123456"); await openView(browser, "students", "studentPricing");
  await browser.waitFor("!!document.querySelector('.student-pricing-rule-row')");
  await browser.evaluate("document.querySelector('.student-pricing-rule-row').click()");
  await browser.waitFor("!!document.querySelector('.shared-course-dialog')");
  assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.course-details-table th')].map(cell=>cell.textContent.trim())"), ['','序号','授课老师','日期','星期','时间','教室','类型','状态','年级','科目','学生','备注','实际费用','规则费用']);
  assert.equal(await browser.evaluate("document.querySelector('.course-details-table tbody tr').children.length"),15);
  assert.equal(await browser.evaluate("getComputedStyle(document.querySelector('.course-details-table').closest('.table-wrap')).overflowX"),'auto');
  await browser.click('.shared-course-dialog .dialog-close');
  await openView(browser, "teachers", "teacherDetail"); await browser.waitFor("document.querySelector('.teacher-detail-table .empty')?.textContent.includes('请先选择教师')");
  await browser.evaluate("(() => { const input=document.querySelector('input.teacher-detail-teacher-select'); input.value='首次加载老师'; input.dispatchEvent(new Event('change',{bubbles:true})); })()");
  await browser.waitFor("Boolean(document.querySelector('[data-salary-class]'))");
  assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.teacher-detail-table thead th')].map(cell=>cell.textContent.trim())"), ["序号", "老师", "年级", "科目", "类型", "学生", "起始日期", "结束日期", "节数"]);
  await browser.click('[data-salary-class]');
  await browser.waitFor("Boolean(document.querySelector('.teacher-class-lessons'))");
  assert.deepEqual(await browser.evaluate("[...document.querySelectorAll('.teacher-class-lessons thead th')].map(cell=>cell.textContent.trim())"), ["序号", "老师", "日期", "星期", "时间", "教室", "状态", "年级", "科目", "类型", "学生", "备注", "基础课薪", "绩效基数", "规则薪资"]);
  assert.equal(await browser.evaluate("document.querySelector('.teacher-class-lessons tbody tr')?.children.length"), 15);
  assert.deepEqual(browser.exceptions, []); assert.deepEqual(browser.consoleErrors, []);
}));
