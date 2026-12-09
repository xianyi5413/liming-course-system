const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { after, before, test } = require("node:test");
const { exportFullData, restoreFullData, verifyFullData } = require("../src/excel/full_backup");
const { readZip, createWorkbook, parseWorkbook, validateWorkbookStructure, crc32, sanitizeCellText } = require("../src/excel/xlsx_codec");

const root = path.resolve(__dirname, "..");
let tempRoot; let source; let target; let withLogs; let withoutLogs;

function init(dbPath) {
  const result = spawnSync(process.execPath, [path.join(root, "src/server.js"), "--init-db"], { cwd: root, env: { ...process.env, DATA_DIR: path.dirname(dbPath), DB_PATH: dbPath }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

before(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liming-excel-size-")); source = path.join(tempRoot, "source.sqlite"); target = path.join(tempRoot, "target.sqlite"); withLogs = path.join(tempRoot, "with.xlsx"); withoutLogs = path.join(tempRoot, "without.xlsx");
  init(source); init(target);
  const db = new DatabaseSync(source); const insert = db.prepare("INSERT INTO operation_logs(operator_name,operator_account,operation_type,operation_content,target_type,target_id,result_status,created_at,extra_json) VALUES ('合成人员','synthetic','合成测试',?,'test','1','success','2026-07-24 12:00:00',?)");
  db.exec("BEGIN"); for (let index = 0; index < 800; index += 1) insert.run(`合成操作 ${index} ${"说明".repeat(40)}`, JSON.stringify({ synthetic: true, index, repeated: "value".repeat(30) })); db.exec("COMMIT"); db.close();
  exportFullData({ dbPath: source, outputPath: withLogs, appVersion: "test", includeOperationLogs: true });
  exportFullData({ dbPath: source, outputPath: withoutLogs, appVersion: "test", includeOperationLogs: false });
});
after(() => { if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

test("XLSX entries use Deflate and stay far below their expanded XML", () => {
  const bytes = fs.readFileSync(withLogs); const entries = readZip(bytes); const expanded = [...entries.values()].reduce((sum, value) => sum + value.length, 0);
  assert.ok(bytes.length < expanded * 0.35, `${bytes.length}/${expanded}`);
  assert.equal(bytes.readUInt16LE(8), 8);
});

test("operation logs remain configurable and their size impact is measurable", () => {
  const included = verifyFullData(withLogs); const excluded = verifyFullData(withoutLogs);
  assert.equal(included.operation_logs_included, true); assert.equal(excluded.operation_logs_included, false);
  assert.ok(fs.statSync(withLogs).size > fs.statSync(withoutLogs).size);
  assert.equal(excluded.data.operation_logs.length, 0);
});

test("whole-column amount styles are absent while cell number styles remain", () => {
  const verified = verifyFullData(withLogs); const xml = verified.workbook.sheetMap.get("所有学生费用明细").xml;
  assert.doesNotMatch(xml, /<col\b[^>]*style="2"/);
  assert.match(verified.workbook.entries.get("xl/styles.xml").toString("utf8"), /numFmtId="4"/);
});

test("optimized workbook restores completely and can be verified again", () => {
  restoreFullData({ inputPath: withLogs, dbPath: target, mode: "overwrite" });
  const restored = path.join(tempRoot, "restored.xlsx"); exportFullData({ dbPath: target, outputPath: restored, appVersion: "test", includeOperationLogs: true });
  const first = verifyFullData(withLogs); const second = verifyFullData(restored);
  for (const table of ["lessons", "recharge_records", "student_grade_stages", "teacher_salary_rules", "operation_logs"]) assert.equal(second.data[table].length, first.data[table].length, table);
});

test("shared strings deduplicate across sheets without changing text, types, blanks or styles", () => {
  const repeated = '同名档案 & <说明> "双引号"\'单引号\' 😀';
  const rows = [['字段', '金额', '空白'], [repeated, 123.456789, ''], ['  首尾空格\t\r\n', -0.25, '00123'], [repeated, 0, '=SUM(A1:A2)']];
  const bytes = createWorkbook([{ name: '可见表', rows, numberFormatColumns: [1] }, { name: '__隐藏恢复表', state: 'veryHidden', rows }]);
  const result = validateWorkbookStructure(bytes), [visible, hidden] = result.workbook.sheets;
  assert.deepEqual(visible.rows, rows); assert.deepEqual(hidden.rows, rows);
  assert.equal(hidden.state, 'veryHidden'); assert.match(visible.xml, /<c r="B2" s="2"><v>123.456789<\/v><\/c>/);
  const strings = result.workbook.entries.get('xl/sharedStrings.xml').toString('utf8');
  assert.match(strings, /count="18" uniqueCount="8"/);
  assert.match(strings, /xml:space="preserve">  首尾空格\t&#13;\n<\/t>/);
  assert.doesNotMatch(visible.xml, /inlineStr/);
  assert.equal(parseWorkbook(bytes).sheets[0].rows[3][2], '=SUM(A1:A2)');
});

test("ZIP checksum supports chunk accumulation used by streamed batch downloads", () => {
  const first = Buffer.from('1234'), second = Buffer.from('56789');
  assert.equal(crc32(Buffer.concat([first, second])), 0xcbf43926);
  assert.equal(crc32(second, crc32(first)), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0), crc32(first)), crc32(first));
});

test("fast text sanitation retains valid Unicode and repairs only invalid code units", () => {
  const input = '中文😀\t\r\n\uD800x\uDC00\u0001\uFFFE\uFFFF';
  const expected = '中文😀\t\r\n\uFFFDx\uFFFD\uFFFD\uFFFD\uFFFD';
  assert.equal(sanitizeCellText(input), expected);
  assert.deepEqual(parseWorkbook(createWorkbook([{ name: 'Unicode', rows: [[input, '中文😀\t\r\n']] }])).sheets[0].rows, [[expected, '中文😀\t\r\n']]);
});
