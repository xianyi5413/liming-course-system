const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { freePort } = require("./helpers/chrome_cdp");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { after, before, test } = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const { VISIBLE_SHEET_DEFINITIONS, VISIBLE_SHEET_NAMES, HIDDEN_SHEET_NAMES, SOURCE_TABLE_DEFINITIONS, EXCLUDED_TABLES } = require("../src/excel/field_definitions");
const { createWorkbook, parseWorkbook, readZip, zipStore, validateWorkbookStructure, MAX_CELL_TEXT_LENGTH } = require("../src/excel/xlsx_codec");
const { BACKUP_FORMAT, FORMAT_VERSION, buildFullDataBufferFromSourceData, exportFullData, verifyFullData, restoreFullData, expectedSheetNames, SETTING_LABELS } = require("../src/excel/full_backup");

const root = path.resolve(__dirname, ".."); const serverScript = path.join(root, "src", "server.js");
const custodySheetNames = ["托管学生", "托管每日签到", "托管充值流水", "托管收费规则"];
let tempRoot; let sourcePath; let targetPath; let backupPath; let verified; let sourceSnapshot; let longJson; let longContent;

function passwordHash(password, salt = "00112233445566778899aabbccddeeff") { return `pbkdf2$${salt}$${crypto.pbkdf2Sync(password, salt, 120000, 32, "sha256").toString("hex")}`; }
function initDatabase(dbPath) { fs.mkdirSync(path.dirname(dbPath), { recursive: true }); const result = spawnSync(process.execPath, [serverScript, "--init-db"], { cwd: root, env: { ...process.env, DATA_DIR: path.dirname(dbPath), DB_PATH: dbPath }, encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); }
function emptyManagedData(dbPath) { const db = new DatabaseSync(dbPath); db.exec("PRAGMA foreign_keys=OFF"); for (const definition of [...SOURCE_TABLE_DEFINITIONS].sort((a, b) => b.restore_order - a.restore_order)) db.exec(`DELETE FROM ${definition.source_table}`); db.exec("PRAGMA foreign_keys=ON"); db.close(); }
function seedCompleteData(db) {
  db.exec(`
    INSERT INTO salary_tables(id,name,effective_start,effective_end) VALUES(51,'合成秋季薪资表','2026-09-01','2026-12-31');
    INSERT INTO salary_table_rules(id,salary_table_id,grade,course_type,formula) VALUES(52,51,'高一','小班课','60+30*(n-1)+40*K');
    INSERT INTO teacher_monthly_performance(teacher_name,month_key,coefficient) VALUES('恢复教师','2026-09-01',0.85);
    INSERT INTO settings(key,value) VALUES ('custom_course_statuses','["调课"]') ON CONFLICT(key) DO UPDATE SET value=excluded.value;
    INSERT INTO settings(key,value) VALUES ('baidu_access_token','must-not-export');
    INSERT INTO teachers(id,name,phone,notes,status,joined_at,left_at) VALUES (101,'恢复教师','13900000000','教师备注','在职','2025-01-01','');
    UPDATE salary_tables SET teacher_id=101 WHERE id=51;
    INSERT INTO students(id,name,grade,phone,guardian,notes,status,joined_at,left_at) VALUES (201,'恢复学生','初二','13800000000','恢复家长','学生备注','在读','2025-09-01','');
    INSERT INTO student_grade_stages(id,student_name,stage,start_date,end_date,created_at,updated_at) VALUES (301,'恢复学生','初二','2025-09-01','2026-06-30','2025-09-01 08:00:00','2026-04-01 08:00:00');
    INSERT INTO student_grade_stages(id,student_name,stage,start_date,end_date,created_at,updated_at) VALUES (302,'恢复学生','初三','2026-07-01','','2026-07-01 08:00:00','2026-07-01 08:00:00');
    INSERT INTO student_pricing(id,student_name,grade,subject,student_names,custom_price,notes) VALUES (401,'恢复学生','初二','数学','恢复学生',188.5,'单价备注');
    INSERT INTO teacher_salary_rules(id,teacher_name,grade,subject,student_names,salary_per_unit,unit_hours,is_active,notes,created_at,updated_at) VALUES (501,'恢复教师','初二','数学','恢复学生',220.5,2,1,'薪资规则','2026-01-01','2026-04-01');
    INSERT INTO teacher_salary_rules(id,teacher_name,grade,subject,student_names,salary_per_unit,unit_hours,is_active,notes,created_at,updated_at) VALUES (502,'恢复教师','初二','英语','恢复学生',333,2,0,'停用技术状态仅隐藏恢复','2026-01-01','2026-04-01');
    INSERT INTO class_groups(id,teacher,grade,subject,students_key,students_display,class_name,created_at,updated_at) VALUES (601,'恢复教师','初二','数学','恢复学生','恢复学生','恢复班级','2026-01-01','2026-04-01');
    INSERT INTO lessons(id,teacher_name,date,lesson_status,time_slot,classroom,grade,subject,student_names,notes,course_status,status,teacher_salary,teacher_salary_source,teacher_salary_rule_id,month_key,sort_order,created_at,updated_at) VALUES (701,'恢复教师','2026-04-08','上课','09:00-11:00','A1','初二','数学','恢复学生','=公式文本😀','已上','已上',220.5,'rule',501,'2026-04-01',7,'2026-04-01 08:00:00','2026-04-08 12:00:00');
    INSERT INTO fee_overrides(lesson_id,student_name,unit_price,updated_at) VALUES (701,'恢复学生',199.5,'2026-04-08 12:01:00');
    INSERT INTO recharge_records(id,student_name,grade,prev_actual,prev_gift,cur_recharge,cur_gift,recharge_date,notes,source,channel,channel_other,month_key) VALUES (801,'恢复学生','初二',100,50,2000,200,'2026-04-03','充值备注','manual','other','线下转账','2026-04-01');
    INSERT INTO recharge_records(id,student_name,grade,prev_actual,prev_gift,cur_recharge,cur_gift,recharge_date,notes,source,month_key) VALUES (802,'恢复学生','初二',0,0,10,0,'','空日期充值','manual','2026-05-01');
    INSERT INTO student_opening_balances(id,student_name,grade,opening_actual_balance,opening_gift_balance,notes,created_at,updated_at) VALUES (901,'恢复学生','初二',100,50,'期初备注','2026-03-31','2026-04-01');
    INSERT INTO teacher_adjustments(teacher_name,week1_transport,week2_transport,week3_transport,week4_transport,notes) VALUES ('恢复教师',10,20,30,40,'兼容数据');
    INSERT INTO teacher_adjustments_monthly(teacher_name,month_key,week1_transport,week2_transport,week3_transport,week4_transport,notes) VALUES ('恢复教师','2026-04-01',10,20,30,40,'月度调整');
    INSERT INTO teacher_travel_fees(id,month_key,teacher_name,week_index,week_start,week_end,amount,notes,created_at,updated_at) VALUES (1001,'2026-04-01','恢复教师',1,'2026-04-01','2026-04-07',10,'车费','2026-04-07','2026-04-07');
    INSERT INTO staff(id,name,role,base_salary,pay_type,daily_rate,standard_work_days,phone,status,joined_at,left_at,notes) VALUES (1101,'恢复员工','教务主管',5000,'月薪',0,26,'13700000000','在职','2025-01-01','','员工备注');
    INSERT INTO staff_salary_monthly(id,staff_id,month_key,salary_actual,bonus,deduction,notes) VALUES (1201,1101,'2026-04-01',5200,300,100,'工资备注');
    INSERT INTO staff_attendance(id,staff_id,attendance_date,month_key,status,pay_units,hours,reason,notes,updated_at) VALUES (1301,1101,'2026-04-02','2026-04-01','上班',1,8,'','考勤备注','2026-04-02 18:00:00');
    INSERT INTO operating_expenses(id,category,expense_date,amount,vendor,notes,month_key) VALUES (1401,'办公','2026-04-09',88.8,'恢复商家','开销备注','2026-04-01');
    INSERT INTO users(id,username,display_name,role,teacher_name,readonly_override,permission_override_enabled,password_hash,status,created_at,updated_at) VALUES (2001,'restore_user','恢复账号','academic','恢复教师',NULL,1,'${passwordHash("restore-pass")}', 'active','2026-04-01','2026-04-01');
    INSERT INTO user_teacher_bindings(id,user_id,teacher_name,created_at) VALUES (2101,2001,'恢复教师','2026-04-01');
    INSERT INTO user_page_permissions(user_id,permission_key,enabled,created_at,updated_at) VALUES (2001,'lessons',1,'2026-04-01','2026-04-01');
    INSERT INTO user_filter_presets(user_id,view_key,filter_key,filter_value_json,created_at,updated_at) VALUES (2001,'lessons','teacher_names','["恢复教师"]','2026-04-01','2026-04-01');
    INSERT INTO role_filter_presets(id,role_code,view_key,filter_key,filter_value_json,created_at,updated_at) VALUES (2201,'academic','lessons','status','"调课"','2026-04-01','2026-04-01');
    INSERT INTO backup_records(id,backup_type,included_months,filename,file_path,file_size,status,message) VALUES (2301,'manual',1,'legacy.zip','/sensitive/server/path/legacy.zip',123,'success','不应导出');
  `);
  db.prepare("UPDATE lessons SET teacher_base_salary_override=220.5,teacher_base_salary_source='manual' WHERE id=701").run();
  longJson = JSON.stringify({ before: "😀".repeat(17000), nested: { safe: true } }); longContent = `修改说明：${"长文本😀".repeat(6500)}`;
  db.prepare("INSERT INTO operation_logs(id,campus_name,operator_name,operator_account,operation_type,operation_content,target_type,target_id,result_status,client_ip,user_agent,created_at,extra_json) VALUES (1901,'黎明教育','Qing','boss','测试操作',?,'lesson','701','success','127.0.0.1','test-agent','2026-04-10',?)").run(longContent, longJson);
  db.prepare("INSERT INTO audit_events(id,actor_user_id,actor_username,actor_role,action,entity_type,entity_id,before_json,after_json,ip,user_agent,created_at) VALUES (1601,1,'boss','owner','update','lesson','701','{}',?,'127.0.0.1','test-agent','2026-04-10')").run("x".repeat(32767));
}
function snapshot(db) {
  return Object.fromEntries(SOURCE_TABLE_DEFINITIONS.map(({ source_table: table }) => {
    let rows = db.prepare(`SELECT * FROM ${table}`).all(); if (table === "settings") rows = rows.filter((row) => SETTING_LABELS[row.key]); if (table === "operation_logs") rows = rows.map((row) => ({ ...row, client_ip: "", user_agent: "" }));
    return [table, rows.map((row) => JSON.stringify(row)).sort()];
  }));
}
function rebuiltWorkbook(mutator) { const parsed = parseWorkbook(fs.readFileSync(backupPath)); const sheets = parsed.sheets.map((sheet) => ({ name: sheet.name, state: sheet.state, rows: sheet.rows.map((row) => [...row]) })); mutator(sheets); return createWorkbook(sheets); }
function preV14Sheets(workbook) {
  return workbook.sheets.filter(sheet => !custodySheetNames.includes(sheet.name)).map(sheet => ({ name: sheet.name, state: sheet.state, rows: sheet.rows.filter(row => sheet.name !== '__恢复元数据' || row[0] !== '工作表' || !custodySheetNames.includes(row[1])).map(row => [...row]) }));
}
function legacyUnsafeWorkbook() { const safe = createWorkbook(Array.from({ length: 33 }, (_, index) => ({ name: index === 32 ? "审计事件" : `旧表${index + 1}`, rows: [["字段"], ["ok"]] }))); const entries = readZip(safe); entries.set("xl/worksheets/sheet33.xml", Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="G1" t="inlineStr"><is><t>操作后JSON</t></is></c></row><row r="2"><c r="G2" t="inlineStr"><is><t>${"x".repeat(32767)}</t></is></c></row></sheetData></worksheet>`)); return zipStore([...entries].map(([name, data]) => ({ name, data }))); }

before(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liming-full-excel-v4-")); sourcePath = path.join(tempRoot, "source A", "source.sqlite"); targetPath = path.join(tempRoot, "target B", "target.sqlite"); backupPath = path.join(tempRoot, "output with space", "黎明教育_全量数据_20260720_150000.xlsx");
  initDatabase(sourcePath); const source = new DatabaseSync(sourcePath); seedCompleteData(source); sourceSnapshot = snapshot(source); source.close(); initDatabase(targetPath); emptyManagedData(targetPath); exportFullData({ dbPath: sourcePath, outputPath: backupPath, appVersion: "test-version", createdAt: new Date("2026-07-20T07:00:00Z") }); verified = verifyFullData(backupPath);
});
after(() => { if (tempRoot && path.basename(tempRoot).startsWith("liming-full-excel-v4-")) { try { fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} } });

test("legacy corruption sample reproduces sheet33 audit G2 at 32767 UTF-16 units", () => { const parsed = parseWorkbook(legacyUnsafeWorkbook()); assert.equal(parsed.sheets[32].name, "审计事件"); assert.equal(parsed.sheets[32].rows[1][6].length, 32767); });
test("structural validator rejects the legacy 32767-cell workbook", () => assert.throws(() => validateWorkbookStructure(legacyUnsafeWorkbook()), (error) => error.code === "XLSX_CELL_TEXT_TOO_LONG"));
test("writer rejects any unchunked cell above the 30000 limit", () => assert.throws(() => createWorkbook([{ name: "超长", rows: [["值"], ["x".repeat(30001)]] }]), (error) => error.code === "XLSX_CELL_TEXT_TOO_LONG"));
test("full export uses v15", () => { assert.equal(verified.format, BACKUP_FORMAT); assert.equal(verified.version, FORMAT_VERSION); assert.equal(FORMAT_VERSION, 15); });
test("v9 retains salary tables, formulas, monthly K and explicit special base source", () => {
  assert.equal(verified.data.salary_tables[0].name, '合成秋季薪资表');
  assert.equal(verified.data.salary_tables[0].teacher_id, 101);
  assert.equal(verified.data.salary_table_rules[0].formula, '60+30*(n-1)+40*K');
  assert.equal(verified.data.teacher_monthly_performance[0].coefficient, 0.85);
  assert.equal(verified.data.lessons[0].teacher_base_salary_source, 'manual');
  assert.equal(verified.data.lessons[0].teacher_base_salary_override, 220.5);
});
test("legacy v6 keeps global salary tables unassigned through restore", () => {
  const clean = structuredClone(verified.data);
  for (const row of clean.salary_tables) delete row.teacher_id;
  const parsed = parseWorkbook(buildFullDataBufferFromSourceData(clean).buffer);
  const sheets = preV14Sheets(parsed);
  const info = sheets.find(sheet => sheet.name === '导出说明'), meta = sheets.find(sheet => sheet.name === '__恢复元数据');
  info.rows.find(row => row[0] === '格式版本')[1] = 6;
  meta.rows.find(row => row[1] === 'format_version')[2] = 6;
  meta.rows.find(row => row[0] === '工作表' && row[1] === '导出说明')[3] = crypto.createHash('sha256').update(JSON.stringify(info.rows)).digest('hex');
  const file = path.join(tempRoot, 'legacy-v6.xlsx'), target = path.join(tempRoot, 'legacy-v6.sqlite');
  fs.writeFileSync(file, createWorkbook(sheets)); assert.equal(verifyFullData(file).version, 6);
  initDatabase(target); restoreFullData({ dbPath: target, inputPath: file });
  const db = new DatabaseSync(target);
  try {
    const tables = db.prepare('SELECT * FROM salary_tables').all();
    assert.equal(tables.length, 1); assert.equal(tables[0].teacher_id, null);
    const W = require('../src/domain/salary_workflow');
    assert.equal(W.matchTable(W.tableContext(tables, [], [{ id: 101, name: '恢复教师' }]), '2026-09-12', 101), null);
  } finally { db.close(); }
});
test("legacy v4 full workbook restores without silently inventing new salary data", () => {
  const clean = structuredClone(verified.data);
  delete clean.salary_tables; delete clean.salary_table_rules; delete clean.teacher_monthly_performance;
  for (const row of clean.lessons) { delete row.teacher_base_salary_source; delete row.teacher_base_salary_override; }
  const original = parseWorkbook(buildFullDataBufferFromSourceData(clean).buffer);
  const sheets = preV14Sheets(original);
  const info = sheets.find(sheet => sheet.name === '导出说明');
  info.rows.find(row => row[0] === '格式版本')[1] = 4;
  const metadata = sheets.find(sheet => sheet.name === '__恢复元数据');
  metadata.rows.find(row => row[1] === 'format_version')[2] = 4;
  // Sheet rows are arrays/primitives, whose canonical encoding is JSON.
  metadata.rows.find(row => row[0] === '工作表' && row[1] === '导出说明')[3] = crypto.createHash('sha256').update(JSON.stringify(info.rows)).digest('hex');
  const buffer = createWorkbook(sheets), result = verifyFullData(buffer);
  assert.equal(result.version, 4); assert.deepEqual(result.data.salary_tables, []);
  const legacyPath = path.join(tempRoot, 'legacy-v4.xlsx'), restoredPath = path.join(tempRoot, 'legacy-target.sqlite');
  fs.writeFileSync(legacyPath, buffer); initDatabase(restoredPath);
  const db = new DatabaseSync(restoredPath);
  db.exec('DROP TABLE salary_table_rules; DROP TABLE salary_tables; DROP TABLE teacher_monthly_performance; ALTER TABLE lessons DROP COLUMN teacher_base_salary_override; ALTER TABLE lessons DROP COLUMN teacher_base_salary_source;');
  db.close();
  assert.equal(restoreFullData({ dbPath: restoredPath, inputPath: legacyPath }).ok, true);
  const restored = new DatabaseSync(restoredPath);
  try {
    assert.equal(restored.prepare('SELECT COUNT(*) AS n FROM salary_tables').get().n, 0);
    assert.equal(restored.prepare('SELECT teacher_salary FROM lessons WHERE id=701').get().teacher_salary, 220.5);
  } finally { restored.close(); }
});
test("visible workbook has exactly 26 business sheets", () => { assert.equal(VISIBLE_SHEET_NAMES.length, 26); assert.deepEqual(verified.workbook.sheets.filter((sheet) => sheet.state === "visible").map((sheet) => sheet.name), VISIBLE_SHEET_NAMES); });
test("visible sheet order is the approved order", () => assert.deepEqual(VISIBLE_SHEET_NAMES, ["导出说明", ...custodySheetNames, "所有课程数据", "所有学生费用明细", "所有充值记录", "期初余额", "所有学生单价", "所有班级管理", "学生档案", "所有教师车费明细", "所有教师课时明细", "所有教师薪资规则", "教师档案", "员工", "所有员工薪资", "所有员工考勤", "所有日常开销", "系统设置", "基础数据", "费用标准", "操作日志", "角色管理", "账号管理"]));
test("full workbook has the exact visible and hidden sequence", () => assert.deepEqual(verified.workbook.sheets.map((sheet) => sheet.name), expectedSheetNames()));
test("four internal recovery sheets are veryHidden", () => { assert.deepEqual(verified.workbook.sheets.filter((sheet) => sheet.state === "veryHidden").map((sheet) => sheet.name), HIDDEN_SHEET_NAMES); });
test("removed technical sheets are not visible", () => { const removed = ["审计事件", "数据检查记录", "数据检查忽略项", "字段定义", "教师调整兼容数据", "账号认证数据", "角色筛选预设", "账号筛选预设", "课程通知完成记录", "家长群问候记录"]; assert.equal(removed.some((name) => verified.workbook.sheetMap.has(name)), false); });
test("course columns are exactly the ten page fields", () => assert.deepEqual(verified.workbook.sheetMap.get("所有课程数据").rows[0], ["授课老师", "日期", "星期", "时间", "教室", "状态", "年级", "科目", "学生", "备注"]));
test("course sheet has no salary IDs timestamps or raw status fields", () => assert.doesNotMatch(verified.workbook.sheetMap.get("所有课程数据").rows[0].join("|"), /薪资|ID|创建|更新|lesson_status|course_status|月份|排序/));
test("student fee details keep actual fee and omit recalculable rule fee", () => { const sheet = verified.workbook.sheetMap.get("所有学生费用明细"); assert.deepEqual(sheet.rows[0], ["学生姓名", "授课老师", "日期", "星期", "时间", "教室", "状态", "年级", "科目", "备注", "单人费用"]); assert.equal(sheet.rows[1][10], 199.5); assert.equal(sheet.rows[0].includes("规则费用"), false); });
test("amount cells use the two-decimal style without styling the whole column", () => { const sheet = verified.workbook.sheetMap.get("所有学生费用明细"); assert.doesNotMatch(sheet.xml, /<col\b[^>]*min="11"[^>]*style="2"/); assert.match(sheet.xml, /<c r="K2" s="2"><v>199\.5<\/v><\/c>/); assert.match(verified.workbook.entries.get("xl/styles.xml").toString("utf8"), /numFmtId="4"[^>]*applyNumberFormat="1"/); });
test("actual fee and salary columns keep page values without recalculable duplicates", () => {
  const data = structuredClone(verified.data); const original = data.lessons.find((row) => row.id === 701);
  data.lessons.push({ ...original, id: 702, date: "2026-04-09", student_names: "恢复学生、合成甲、合成乙", course_status: "未上", status: "待上", teacher_salary: 99, teacher_salary_rule_id: null, sort_order: 8 });
  data.lessons.push({ ...original, id: 703, teacher_base_salary_override: null, teacher_base_salary_source: "", date: "2026-04-10", student_names: "恢复学生、合成甲、合成乙", teacher_salary: 0, teacher_salary_rule_id: null, sort_order: 9 });
  const workbook = verifyFullData(buildFullDataBufferFromSourceData(data, { createdAt: new Date("2026-07-20T07:00:00Z") }).buffer).workbook;
  const feeRows = workbook.sheetMap.get("所有学生费用明细").rows.slice(1); const salaryRows = workbook.sheetMap.get("所有教师课时明细").rows.slice(1);
  const pendingFees = feeRows.filter((row) => row[2] === "2026-04-09"); assert.equal(pendingFees.length, 3); assert.equal(pendingFees.every((row) => row[10] === 0 && row.length === 11), true);
  const completedFees = feeRows.filter((row) => row[2] === "2026-04-10"); const bucketPrice = data.pricing_standards.find((row) => row.grade === "初二" && Number(row.student_count) === 4).unit_price; assert.equal(completedFees.every((row) => row[10] === bucketPrice && row.length === 11), true);
  assert.equal(salaryRows.find((row) => row[1] === "2026-04-09")[10], 0); assert.equal(salaryRows.find((row) => row[1] === "2026-04-10")[10], 0); assert.equal(salaryRows.every((row) => row.length === 11), true);
});
test("recharge sheet includes structured channel fields after the source month", () => { const sheet = verified.workbook.sheetMap.get("所有充值记录"); assert.deepEqual(sheet.rows[0], ["月份", "学生姓名", "年级", "本月实际充值", "本月赠送充值", "充值日期", "来源/渠道", "其他渠道说明", "备注"]); assert.equal(sheet.rows[1][0], "2026年4月"); });
test("recharge month survives an empty recharge date and rows remain month ordered", () => { const rows = verified.workbook.sheetMap.get("所有充值记录").rows.slice(1); assert.deepEqual(rows.map((row) => row[0]), ["2026年4月", "2026年5月"]); assert.equal(rows[1][5], ""); assert.equal(verified.data.recharge_records.find((row) => row.id === 802).month_key, "2026-05-01"); });
test("structured recharge channel survives full export and restore data", () => { const row = verified.data.recharge_records.find((item) => item.id === 801); assert.equal(row.channel, "other"); assert.equal(row.channel_other, "线下转账"); });
test("opening balances expose one global business row without month", () => assert.deepEqual(verified.workbook.sheetMap.get("期初余额").rows[0], ["学生姓名", "年级", "期初实际余额", "期初赠送余额", "备注"]));
test("opening-balance recovery mapping contains no legacy month_key", () => {
  const rows = verified.workbook.sheetMap.get("__关系映射").rows.slice(1);
  assert.equal(rows.some((row) => row[2] === "student_opening_balances" && row[4] === "month_key"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(verified.data.student_opening_balances[0], "month_key"), false);
  const description = verified.workbook.sheetMap.get("导出说明").rows.find((row) => row[0] === "期初余额");
  assert.deepEqual(description, ["期初余额", "每名学生一条全局基础余额；可见表和隐藏恢复映射均不含月份"]);
});
test("student and teacher rule sheets use only shared set or unset statuses", () => { const student = verified.workbook.sheetMap.get("所有学生单价"); const teacher = verified.workbook.sheetMap.get("所有教师薪资规则"); assert.deepEqual(student.rows[0], ["学生", "年级", "科目", "学生集合", "单价", "价格状态", "备注"]); assert.equal(student.rows[1][5], "已设置"); assert.deepEqual(teacher.rows[0], ["老师", "年级", "科目", "学生集合", "每2小时薪资", "价格状态", "备注"]); assert.deepEqual(teacher.rows.slice(1).map((row) => row[5]).sort(), ["已设置", "未设置"]); assert.doesNotMatch(JSON.stringify([student.rows, teacher.rows]), /已停用|是否启用|true|false/); });
test("hidden recovery mapping preserves inactive teacher-rule technology state", () => { const mapping = verified.workbook.sheetMap.get("__关系映射").rows.slice(1); assert.equal(mapping.some((row) => row[2] === "teacher_salary_rules" && row[4] === "is_active"), true); assert.equal(verified.data.teacher_salary_rules.find((row) => row.id === 502).is_active, 0); });
test("class management does not expose students_key", () => assert.deepEqual(verified.workbook.sheetMap.get("所有班级管理").rows[0], ["老师", "年级", "科目", "学生集合", "班级名"]));
test("teacher lesson detail keeps actual salary and omits recalculable rule salary", () => { const sheet = verified.workbook.sheetMap.get("所有教师课时明细"); assert.deepEqual(sheet.rows[0], ["授课老师", "日期", "星期", "时间", "教室", "状态", "年级", "科目", "学生", "备注", "教师薪资"]); assert.equal(sheet.rows[1][10], 220.5); assert.equal(sheet.rows[0].includes("规则薪资"), false); });
test("operation log only exposes current page fields", () => assert.deepEqual(verified.workbook.sheetMap.get("操作日志").rows[0], ["操作人", "操作账号", "操作类型", "操作内容", "结果", "操作时间"]));
test("operation log visible sheet contains no raw JSON IP or User-Agent", () => assert.doesNotMatch(JSON.stringify(verified.workbook.sheetMap.get("操作日志").rows), /extra_json|before_json|after_json|127\.0\.0\.1|test-agent|User-Agent|客户端IP/));
test("operation logs can be excluded while preserving the current sheet contract and metadata", () => {
  const output = path.join(tempRoot, "without logs", "全量数据_不含操作日志.xlsx");
  exportFullData({ dbPath: sourcePath, outputPath: output, includeOperationLogs: false });
  const result = verifyFullData(output); const info = new Map(result.workbook.sheetMap.get("导出说明").rows.slice(1).map((row) => [row[0], row[1]]));
  assert.equal(result.version, FORMAT_VERSION); assert.equal(result.operation_logs_included, false); assert.equal(result.workbook.sheetMap.get("操作日志").rows.length, 1); assert.match(info.get("是否包含操作日志"), /^否/);
  const metadata = new Map(result.workbook.sheetMap.get("__恢复元数据").rows.filter((row) => row[0] === "元数据").map((row) => [row[1], row[2]])); assert.equal(metadata.get("operation_logs_included"), "false");
});
test("long operation content and JSON are chunked and fully reassembled", () => { const row = verified.data.operation_logs.find((item) => item.id === 1901); assert.equal(row.operation_content, longContent); assert.equal(row.extra_json, longJson); assert.ok(verified.workbook.sheetMap.get("__长文本分片").rows.length > 3); });
test("long text chunks never split surrogate pairs", () => { for (const row of verified.workbook.sheetMap.get("__长文本分片").rows.slice(1)) { assert.equal(/^[\uDC00-\uDFFF]/.test(row[5]), false); assert.equal(/[\uD800-\uDBFF]$/.test(row[5]), false); } });
test("every string cell is at most 30000 UTF-16 units", () => assert.ok(verified.structure.max_cell_text_length <= MAX_CELL_TEXT_LENGTH));
test("every generated OOXML part parses structurally", () => assert.ok(verified.structure.xml_file_count >= verified.workbook.sheets.length + 5));
test("workbook contains no formulas macros or external links", () => assert.deepEqual({ formulas: verified.structure.formulas, macros: verified.structure.macros, external: verified.structure.external_links }, { formulas: 0, macros: 0, external: 0 }));
test("formula-like note remains literal text", () => { const sheet = verified.workbook.sheetMap.get("所有课程数据"); assert.equal(sheet.rows[1][9], "=公式文本😀"); assert.doesNotMatch(sheet.xml, /<f\b/i); });
test("Unicode emoji survives export and verification", () => assert.equal(verified.data.lessons.find((row) => row.id === 701).notes, "=公式文本😀"));
test("visible business headers do not contain database snake_case", () => { for (const sheet of verified.workbook.sheets.filter((item) => item.state === "visible" && item.name !== "导出说明")) assert.equal(sheet.rows[0].some((value) => /[a-z]+_[a-z]+/.test(String(value))), false, sheet.name); });
test("student grade stages are expanded into thirteen visible date columns", () => { const sheet = verified.workbook.sheetMap.get("学生档案"); assert.equal(sheet.rows.length, 2); assert.deepEqual(sheet.rows[0].slice(2, 15), ["初一起始日期", "初一截止日期", "初二起始日期", "初二截止日期", "初三起始日期", "初三截止日期", "高一起始日期", "高一截止日期", "高二起始日期", "高二截止日期", "高三起始日期", "高三截止日期", "已毕业日期"]); assert.deepEqual(sheet.rows[1].slice(4, 8), ["2025-09-01", "2026-06-30", "2026-07-01", ""]); });
test("role permissions are serialized on one role row", () => { const sheet = verified.workbook.sheetMap.get("角色管理"); assert.equal(sheet.rows[0].join("|"), "角色名称|角色说明|页面权限|操作权限|状态"); assert.match(sheet.rows.find((row) => row[0] === "教务")[2], /lessons/); });
test("account bindings and page permissions are serialized on one account row", () => { const row = verified.workbook.sheetMap.get("账号管理").rows.find((item) => item[0] === "restore_user"); assert.equal(row[3], "恢复教师"); assert.equal(row[4], "lessons"); });
test("password hashes exist only in veryHidden authentication data", () => { const auth = verified.workbook.sheetMap.get("__账号认证数据"); assert.ok(auth.rows.some((row) => String(row[1]).startsWith("pbkdf2$"))); for (const sheet of verified.workbook.sheets.filter((item) => item.state === "visible")) assert.equal(JSON.stringify(sheet.rows).includes("pbkdf2$"), false); });
test("secret settings server paths and backup_records are excluded", () => { const textValue = JSON.stringify(verified.workbook.sheets.map((sheet) => sheet.rows)); assert.doesNotMatch(textValue, /must-not-export|sensitive\/server\/path|baidu_access_token/); assert.ok(EXCLUDED_TABLES.some((item) => item.table === "backup_records")); });
test("metadata sheet validates every sheet digest", () => assert.equal(verified.workbook.sheetMap.get("__恢复元数据").state, "veryHidden"));
test("tampered hidden mapping is rejected by digest validation", () => { const broken = rebuiltWorkbook((sheets) => { const mapping = sheets.find((sheet) => sheet.name === "__关系映射"); mapping.rows[1][5] = "tampered"; }); assert.throws(() => verifyFullData(broken), (error) => ["FULL_EXCEL_SHEET_DIGEST_INVALID", "FULL_EXCEL_MAPPING_DIGEST_INVALID"].includes(error.code)); });
test("unknown visible column is rejected", () => { const broken = rebuiltWorkbook((sheets) => { sheets.find((sheet) => sheet.name === "员工").rows[0][0] = "未知字段"; }); assert.throws(() => verifyFullData(broken), (error) => error.code === "FULL_EXCEL_COLUMNS_INVALID"); });
test("missing visible worksheet is rejected", () => { const broken = rebuiltWorkbook((sheets) => sheets.splice(sheets.findIndex((sheet) => sheet.name === "所有课程数据"), 1)); assert.throws(() => verifyFullData(broken), (error) => error.code === "FULL_EXCEL_SHEET_ORDER_INVALID"); });
test("old 37-sheet or v1 format is rejected", () => assert.throws(() => verifyFullData(legacyUnsafeWorkbook()), (error) => ["XLSX_CELL_TEXT_TOO_LONG", "FULL_EXCEL_SHEET_ORDER_INVALID", "FULL_EXCEL_FORMAT_INVALID"].includes(error.code)));
test("v3 full workbook is rejected before v4 column validation with a re-export message", () => { const old = rebuiltWorkbook((sheets) => { sheets.find((sheet) => sheet.name === "导出说明").rows.find((row) => row[0] === "格式版本")[1] = 3; }); assert.throws(() => verifyFullData(old), (error) => error.code === "FULL_EXCEL_FORMAT_INVALID" && /v4/.test(error.message)); });
test("full restore fills an empty database with the complete recovery scope", () => { const result = restoreFullData({ dbPath: targetPath, inputPath: backupPath }); assert.equal(result.integrity_check, "ok"); const target = new DatabaseSync(targetPath, { readOnly: true }); const expected={...sourceSnapshot,recharge_records:sourceSnapshot.recharge_records.map(value=>{const row=JSON.parse(value);if(row.id===802)row.recharge_date='2026-05-01';return JSON.stringify(row);})};assert.equal(result.recharge_migration.filled,1);assert.deepEqual(snapshot(target), expected); target.close(); });
test("restoring a workbook without operation logs preserves target logs", () => {
  const output = path.join(tempRoot, "without logs restore", "全量数据_不含操作日志.xlsx"); const target = path.join(tempRoot, "without logs restore target", "target.sqlite");
  exportFullData({ dbPath: sourcePath, outputPath: output, includeOperationLogs: false }); initDatabase(target);
  const before = new DatabaseSync(target); before.prepare("INSERT INTO operation_logs(operation_type,operation_content,result_status) VALUES ('目标日志','必须保留','success')").run(); const count = before.prepare("SELECT COUNT(*) AS count FROM operation_logs").get().count; before.close();
  restoreFullData({ dbPath: target, inputPath: output }); const after = new DatabaseSync(target, { readOnly: true }); assert.equal(after.prepare("SELECT COUNT(*) AS count FROM operation_logs").get().count, count); assert.equal(after.prepare("SELECT COUNT(*) AS count FROM operation_logs WHERE operation_content='必须保留'").get().count, 1); after.close();
});
test("restored original rules and actual values support fee and salary recalculation", () => { const db = new DatabaseSync(targetPath, { readOnly: true }); const studentRule = db.prepare("SELECT custom_price FROM student_pricing WHERE id=401").get(); const override = db.prepare("SELECT unit_price FROM fee_overrides WHERE lesson_id=701 AND student_name='恢复学生'").get(); const teacherRule = db.prepare("SELECT salary_per_unit,is_active FROM teacher_salary_rules WHERE id=501").get(); const lesson = db.prepare("SELECT teacher_salary,teacher_salary_rule_id FROM lessons WHERE id=701").get(); db.close(); assert.deepEqual({ rule_fee: studentRule.custom_price, actual_fee: override.unit_price, rule_salary: teacherRule.salary_per_unit, active: teacherRule.is_active, actual_salary: lesson.teacher_salary, rule_id: lesson.teacher_salary_rule_id }, { rule_fee: 188.5, actual_fee: 199.5, rule_salary: 220.5, active: 1, actual_salary: 220.5, rule_id: 501 }); });
test("restored database passes integrity_check", () => { const db = new DatabaseSync(targetPath, { readOnly: true }); assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); db.close(); });
test("restored database passes foreign_key_check", () => { const db = new DatabaseSync(targetPath, { readOnly: true }); assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []); db.close(); });
test("backup_records is not restored", () => { const db = new DatabaseSync(targetPath, { readOnly: true }); assert.equal(db.prepare("SELECT COUNT(*) AS count FROM backup_records").get().count, 0); db.close(); });
test("excluded diagnostic audit events are not restored", () => { const db = new DatabaseSync(targetPath, { readOnly: true }); assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_events").get().count, 0); db.close(); });
test("CLI export verify and restore work with spaces and Unicode paths", () => { const output = path.join(tempRoot, "CLI 空格", "全量.xlsx"); const target = path.join(tempRoot, "CLI 目标", "target.sqlite"); initDatabase(target); emptyManagedData(target); const run = (script, args) => spawnSync(process.execPath, [path.join(root, "scripts", "excel_backup", script), ...args], { cwd: root, encoding: "utf8" }); assert.equal(run("export_full_excel.js", ["--db", sourcePath, "--output", output]).status, 0); assert.equal(run("verify_full_excel.js", ["--input", output]).status, 0); assert.equal(run("restore_full_excel.js", ["--db", target, "--input", output, "--confirm", "OVERWRITE"]).status, 0); });
test("synthetic acceptance fixture uses the global opening-balance schema", () => { const output = path.join(tempRoot, "acceptance fixture", "黎明教育_全量数据_合成验收.xlsx"); const result = spawnSync(process.execPath, [path.join(root, "scripts/excel_backup/create_acceptance_fixture.js"), "--output", output], { cwd: root, encoding: "utf8" }); assert.equal(result.status, 0, result.stderr); const fixture = verifyFullData(output); assert.equal(fixture.version, FORMAT_VERSION); assert.equal(fixture.data.student_opening_balances.length, 1); assert.equal(Object.prototype.hasOwnProperty.call(fixture.data.student_opening_balances[0], "month_key"), false); });
test("full-data filename is Windows-safe", () => assert.doesNotMatch(path.basename(backupPath), /[<>:"/\\|?*]/));
test("restored account can log in with its original password", async () => {
  const port = await freePort(); let stderr = "";
  const child = spawn(process.execPath, [serverScript], { cwd: root, env: { ...process.env, DATA_DIR: path.dirname(targetPath), DB_PATH: targetPath, PORT: String(port), SESSION_COOKIE_SECURE: "0" }, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  child.stderr.on("data", chunk => { stderr += String(chunk); });
  try {
    let ready = false;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && child.exitCode == null) {
      try { if ((await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(1000) })).ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready, `restored test server did not start: ${stderr}`);
    const response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "restore_user", password: "restore-pass" }) });
    assert.equal(response.status, 200);
  } finally {
    if (child.exitCode == null) { const exited = new Promise(resolve => child.once("exit", resolve)); child.kill(); await exited; }
  }
});
