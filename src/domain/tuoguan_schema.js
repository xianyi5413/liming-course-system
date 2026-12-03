const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const Billing = require("./tuoguan_settlement");
const Normalization = require("./tuoguan_normalization");
const PROFILE_STATUSES = ["在托", "暂停", "已流出", "已毕业"];
const PROFILE_STATUS_COLUMN =
  "TEXT NOT NULL DEFAULT '在托' CHECK(status IN ('在托','暂停','已流出','已毕业'))";
const PERIOD_DEFAULT_COLUMN =
  "TEXT NOT NULL DEFAULT '出勤' CHECK(default_status IN ('出勤','不适用'))";
const PROFILE_DATE_COLUMNS = {
  first_date_override: "TEXT",
  last_date_override: "TEXT",
  date_override_actor: "TEXT NOT NULL DEFAULT ''",
  date_override_at: "TEXT NOT NULL DEFAULT ''",
};
function normalizeProfileDates(row) {
  row.first_date_override ??= null;
  row.last_date_override ??= null;
  row.date_override_actor ??= "";
  row.date_override_at ??= "";
  for (const key of ["first_date_override", "last_date_override"]) {
    const value = row[key];
    if (value !== null && (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value)) throw Error("档案修正日期无效");
  }
  if (row.first_date_override && row.last_date_override && row.first_date_override > row.last_date_override) throw Error("托管首日不能晚于上次在托");
  if (typeof row.date_override_actor !== "string" || typeof row.date_override_at !== "string") throw Error("档案日期来源无效");
  return row;
}
const MONEY_COLUMNS = {
  version: "INTEGER NOT NULL DEFAULT 1",
  voided_at: "TEXT",
  voided_by: "TEXT NOT NULL DEFAULT ''",
  replaces_id: "INTEGER REFERENCES tg_ledger(id)",
};
const CHILDREN = ["tg_periods", "tg_rules", "tg_attendance", "tg_ledger"];
const TABLES = [
  "tg_students",
  "tg_legacy_student_map",
  "tg_periods",
  "tg_rules",
  "tg_calendar",
  "tg_attendance",
  "tg_ledger",
  "tg_requests",
  "tg_audit",
  "tg_imports",
  "tg_import_sources",
  "tg_transfer_meta",
  "tg_transfer_keys",
  "tg_transfer_baselines",
];
const SCHEMA = `
CREATE TABLE IF NOT EXISTS tg_students(id INTEGER PRIMARY KEY,status ${PROFILE_STATUS_COLUMN},name TEXT NOT NULL,grade TEXT NOT NULL DEFAULT '',notes TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tg_legacy_student_map(id INTEGER PRIMARY KEY,student_id INTEGER NOT NULL UNIQUE REFERENCES tg_students(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tg_periods(id INTEGER PRIMARY KEY,student_id INTEGER NOT NULL REFERENCES tg_students(id),grade TEXT NOT NULL,start_date TEXT NOT NULL,end_date TEXT,status TEXT NOT NULL DEFAULT '在托',default_status ${PERIOD_DEFAULT_COLUMN},notes TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS tg_period_dates ON tg_periods(student_id,start_date,end_date);
CREATE TABLE IF NOT EXISTS tg_rules(id INTEGER PRIMARY KEY,student_id INTEGER REFERENCES tg_students(id),effective_date TEXT NOT NULL,present INTEGER NOT NULL,leave_fee INTEGER NOT NULL,absent INTEGER NOT NULL,notes TEXT NOT NULL DEFAULT '',created_by TEXT NOT NULL,end_date TEXT,pending INTEGER NOT NULL DEFAULT 0,source_import_id TEXT);
CREATE TABLE IF NOT EXISTS tg_calendar(date TEXT PRIMARY KEY,enabled INTEGER NOT NULL,teacher_id INTEGER REFERENCES teachers(id),time_slot TEXT NOT NULL DEFAULT '18:30—21:30',leave_deadline TEXT NOT NULL DEFAULT '17:30',notes TEXT NOT NULL DEFAULT '',version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS tg_attendance(id INTEGER PRIMARY KEY,student_id INTEGER NOT NULL REFERENCES tg_students(id),date TEXT NOT NULL,status TEXT NOT NULL,notes TEXT NOT NULL DEFAULT '',grade TEXT NOT NULL,rule_json TEXT NOT NULL,fee INTEGER NOT NULL,version INTEGER NOT NULL DEFAULT 1,pending INTEGER NOT NULL DEFAULT 0,reference_fee INTEGER NOT NULL DEFAULT 0,source_import_id TEXT,source_key TEXT,source_cell TEXT,raw_status TEXT,UNIQUE(student_id,date));
CREATE TABLE IF NOT EXISTS tg_ledger(id INTEGER PRIMARY KEY,student_id INTEGER NOT NULL REFERENCES tg_students(id),date TEXT NOT NULL,kind TEXT NOT NULL,amount INTEGER NOT NULL,method TEXT NOT NULL DEFAULT '',voucher TEXT NOT NULL DEFAULT '',notes TEXT NOT NULL,actor TEXT NOT NULL,attendance_id INTEGER REFERENCES tg_attendance(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS tg_ledger_student_date ON tg_ledger(student_id,date);
CREATE TABLE IF NOT EXISTS tg_requests(key TEXT PRIMARY KEY,payload TEXT NOT NULL,result TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tg_audit(id INTEGER PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tg_imports(id TEXT PRIMARY KEY,payload TEXT NOT NULL,result TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS tg_import_sources(id TEXT PRIMARY KEY,import_id TEXT NOT NULL REFERENCES tg_imports(id),source_key TEXT NOT NULL,student_id INTEGER REFERENCES tg_students(id),status TEXT NOT NULL DEFAULT '待确认',basis TEXT NOT NULL DEFAULT '',UNIQUE(import_id,source_key));
CREATE TABLE IF NOT EXISTS tg_transfer_meta(id TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tg_transfer_keys(id INTEGER PRIMARY KEY,table_name TEXT NOT NULL,row_key TEXT NOT NULL,uid TEXT NOT NULL,UNIQUE(table_name,uid));
CREATE TABLE IF NOT EXISTS tg_transfer_baselines(id INTEGER PRIMARY KEY,source TEXT NOT NULL,table_name TEXT NOT NULL,uid TEXT NOT NULL,source_hash TEXT NOT NULL,target_hash TEXT NOT NULL,row_key TEXT NOT NULL,deleted INTEGER NOT NULL DEFAULT 0,UNIQUE(source,table_name,uid));
CREATE INDEX IF NOT EXISTS tg_transfer_row ON tg_transfer_keys(table_name,row_key);
`;
function digest(rows) {
  return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}
function legacyProfiles(data) {
  const ids = [
    ...new Set(
      CHILDREN.flatMap((t) => (data[t] || []).map((r) => r.student_id)).filter(
        (id) => id != null,
      ),
    ),
  ].sort((a, b) => a - b);
  return ids.map((id) => {
    const s = (data.students || []).find((s) => s.id === id);
    if (!s) throw Error("托管旧记录引用缺失学生，迁移已取消");
    const p = (data.tg_periods || [])
      .filter((p) => p.student_id === id)
      .sort((a, b) => b.start_date.localeCompare(a.start_date))[0];
    return {
      id,
      name: s.name,
      grade: p?.grade || s.grade || "",
      notes: "从旧托管引用独立迁移",
      version: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
  });
}
function upgradeLegacyBackup(data) {
  for (const a of data.tg_attendance || [])
    if (!Object.hasOwn(a, "reference_fee"))
      a.reference_fee = legacyReference(a);
  data.tg_students = legacyProfiles(data);
  data.tg_legacy_student_map = data.tg_students.map((s) => ({
    id: s.id,
    student_id: s.id,
    created_at: s.created_at,
  }));
  data.tg_import_sources ||= [];
  return data;
}
function simplifyBackup(data) {
  data.tg_transfer_baselines ||= [];
  for (const row of data.tg_rules || []) {
    row.stage ??= "";
    if (!["", "小学", "初中"].includes(row.stage))
      throw Error("托管收费学段无效");
    if (
      [row.present, row.leave_fee, row.absent].some(
        (n) => !Number.isSafeInteger(n) || n < 0,
      ) ||
      (row.stage && row.absent !== 0)
    )
      throw Error("托管收费金额无效");
  }
  for (const table of ["tg_students", "tg_periods", "tg_attendance"])
    for (const row of data[table] || [])
      if (
        row.grade &&
        !require("../../public/tuoguan_config").grades.includes(row.grade)
      )
        throw Error("托管年级无效");
  for (const row of data.tg_audit || []) row.origin_json ??= "";
  for (const row of data.tg_students || []) {
    normalizeProfileDates(row);
    row.status ??= "在托";
    if (!PROFILE_STATUSES.includes(row.status)) throw Error("托管档案状态无效");
  }
  for (const row of data.tg_ledger || []) {
    row.version ??= 1;
    row.voided_at ??= null;
    row.voided_by ??= "";
    row.replaces_id ??= null;
    row.actual_amount ??= null;
    row.gift_amount ??= null;
  }
  for (const row of data.tg_periods || []) {
    row.default_status ??= "出勤";
    if (!["出勤", "不适用"].includes(row.default_status))
      throw Error("参与默认状态无效");
  }
  require("./tuoguan_money").validateEvidence(data.tg_ledger || []);
  for (const table of ["tg_students", "tg_periods", "tg_attendance"])
    for (const row of data[table] || []) delete row.class_name;
  return data;
}
function legacyReference(a) {
  if (!a.pending) return 0;
  try {
    const r = JSON.parse(a.rule_json),
      value =
        r[{ 出勤: "present", 请假: "leave_fee", 缺勤: "absent" }[a.status]];
    return Number.isSafeInteger(value) && value >= 0 && value <= 10000000000
      ? value
      : 0;
  } catch {
    return 0;
  }
}
function migrate(db, { settle = true } = {}) {
  const exists = (t) =>
    !!db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
      .get(t);
  const legacy = CHILDREN.filter(
    (t) =>
      exists(t) &&
      db
        .prepare(`PRAGMA foreign_key_list(${t})`)
        .all()
        .some((f) => f.table === "students"),
  );
  const classTables = ["tg_students", "tg_periods", "tg_attendance"].filter(
    (t) =>
      exists(t) &&
      db
        .prepare("PRAGMA table_info(" + t + ")")
        .all()
        .some((c) => c.name === "class_name"),
  );
  const foreignKeys = db.prepare("PRAGMA foreign_keys").get().foreign_keys;
  const ledgerColumns = exists("tg_ledger")
    ? db
        .prepare("PRAGMA table_info(tg_ledger)")
        .all()
        .map((c) => c.name)
    : null;
  const oldLedger =
    ledgerColumns &&
    ["actual_amount", "gift_amount"].some(
      (name) => !ledgerColumns.includes(name),
    );
  const missingStatus =
    exists("tg_students") &&
    !db
      .prepare("PRAGMA table_info(tg_students)")
      .all()
      .some((c) => c.name === "status");
  const missingProfileDates = exists("tg_students") && Object.keys(PROFILE_DATE_COLUMNS).some(key => !db.prepare("PRAGMA table_info(tg_students)").all().some(column => column.name === key));
  const missingMoney =
    exists("tg_ledger") &&
    Object.keys(MONEY_COLUMNS).some((k) => !ledgerColumns.includes(k));
  const missingDefault =
    exists("tg_periods") &&
    !db
      .prepare("PRAGMA table_info(tg_periods)")
      .all()
      .some((c) => c.name === "default_status");
  let backup = null;
  if (
    (settle &&
      (Billing.needsMigration(db) ||
        (exists("tg_attendance") &&
          Normalization.preview(db).changes.length))) ||
    (exists("tg_rules") &&
      !db
        .prepare("PRAGMA table_info(tg_rules)")
        .all()
        .some((c) => c.name === "stage")) ||
    (exists("tg_audit") &&
      !db
        .prepare("PRAGMA table_info(tg_audit)")
        .all()
        .some((c) => c.name === "origin_json")) ||
    (exists("tg_students") && !exists("tg_transfer_baselines")) ||
    missingStatus ||
    missingProfileDates ||
    missingMoney ||
    missingDefault ||
    oldLedger ||
    legacy.length ||
    classTables.length ||
    (exists("tg_students") && !exists("tg_transfer_keys"))
  ) {
    const file = db
      .prepare("PRAGMA database_list")
      .all()
      .find((r) => r.name === "main")?.file;
    if (file) {
      const dir = path.join(path.dirname(file), "backups");
      fs.mkdirSync(dir, { recursive: true });
      backup = path.join(
        dir,
        path.basename(file) + ".pre-tuoguan-schema-" + Date.now() + ".sqlite",
      );
      db.prepare("VACUUM INTO ?").run(backup);
    }
  }
  db.exec("PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE");
  try {
    let migrated = 0;
    if (legacy.length) {
      if (
        exists("tg_students") &&
        db.prepare("SELECT COUNT(*) n FROM tg_students").get().n
      )
        throw Error("旧外键与独立档案混用，拒绝自动覆盖");
      const old = Object.fromEntries(
        ["students", ...CHILDREN].map((t) => [
          t,
          exists(t) ? db.prepare(`SELECT * FROM ${t} ORDER BY id`).all() : [],
        ]),
      );
      const profiles = legacyProfiles(old);
      db.exec(SCHEMA);
      for (const s of profiles) {
        db.prepare(
          "INSERT INTO tg_students(id,name,grade,notes) VALUES (?,?,?,?)",
        ).run(s.id, s.name, s.grade, s.notes);
        db.prepare(
          "INSERT INTO tg_legacy_student_map(id,student_id) VALUES (?,?)",
        ).run(s.id, s.id);
      }
      // Copy and verify every column before replacing any legacy table. Keeping IDs
      // preserves ledger links, audit JSON and already-completed idempotency results.
      const indexes = [];
      for (const t of legacy) {
        const sql = db
          .prepare("SELECT sql FROM sqlite_schema WHERE name=?")
          .get(t).sql;
        indexes.push(
          ...db
            .prepare(
              "SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",
            )
            .all(t)
            .map((r) => r.sql),
        );
        db.exec(
          sql
            .replace(
              /^CREATE TABLE[^\(]+\(/i,
              "CREATE TABLE " + t + "_independent(",
            )
            .replace(
              /REFERENCES\s+"?students"?\s*\(/gi,
              "REFERENCES tg_students(",
            ),
        );
        db.exec(`INSERT INTO ${t}_independent SELECT * FROM ${t}`);
        if (
          digest(
            db.prepare(`SELECT * FROM ${t}_independent ORDER BY id`).all(),
          ) !== digest(old[t])
        )
          throw Error("迁移复制校验失败");
      }
      for (const t of [...legacy].reverse()) db.exec(`DROP TABLE ${t}`);
      for (const t of legacy)
        db.exec(`ALTER TABLE ${t}_independent RENAME TO ${t}`);
      for (const sql of indexes) db.exec(sql);
      if (
        digest(db.prepare("SELECT * FROM students ORDER BY id").all()) !==
        digest(old.students)
      )
        throw Error("原学生数据校验失败");
      migrated = profiles.length;
    }
    db.exec(SCHEMA);
    const additions = {
      tg_students: { status: PROFILE_STATUS_COLUMN, ...PROFILE_DATE_COLUMNS },
      tg_audit: { origin_json: "TEXT NOT NULL DEFAULT ''" },
      tg_ledger: {
        actual_amount: "INTEGER",
        gift_amount: "INTEGER",
        ...MONEY_COLUMNS,
      },
      tg_periods: { default_status: PERIOD_DEFAULT_COLUMN },
      tg_rules: {
        stage: "TEXT NOT NULL DEFAULT ''",
        end_date: "TEXT",
        pending: "INTEGER NOT NULL DEFAULT 0",
        source_import_id: "TEXT",
      },
      tg_attendance: {
        reference_fee: "INTEGER NOT NULL DEFAULT 0",
        source_import_id: "TEXT",
        source_key: "TEXT",
        source_cell: "TEXT",
        raw_status: "TEXT",
      },
    };
    for (const [t, fields] of Object.entries(additions)) {
      const cols = new Set(
        db
          .prepare(`PRAGMA table_info(${t})`)
          .all()
          .map((r) => r.name),
      );
      for (const [name, type] of Object.entries(fields))
        if (!cols.has(name))
          db.exec(`ALTER TABLE ${t} ADD COLUMN ${name} ${type}`);
      if (t === "tg_attendance" && !cols.has("reference_fee")) {
        const put = db.prepare(
          "UPDATE tg_attendance SET reference_fee=? WHERE id=?",
        );
        for (const row of db
          .prepare("SELECT * FROM tg_attendance WHERE pending=1")
          .all())
          put.run(legacyReference(row), row.id);
      }
    }
    const archived = {};
    for (const table of ["tg_students", "tg_periods", "tg_attendance"]) {
      if (
        !db
          .prepare("PRAGMA table_info(" + table + ")")
          .all()
          .some((c) => c.name === "class_name")
      )
        continue;
      const rows = db.prepare("SELECT * FROM " + table + " ORDER BY id").all();
      archived[table] = rows.map(({ id, class_name }) => ({ id, class_name }));
      db.exec("ALTER TABLE " + table + " DROP COLUMN class_name");
      if (
        digest(rows.map(({ class_name, ...row }) => row)) !==
        digest(db.prepare("SELECT * FROM " + table + " ORDER BY id").all())
      )
        throw Error("托管班级迁移校验失败");
    }
    if (Object.keys(archived).length)
      db.prepare(
        "INSERT INTO tg_audit(actor,action,payload) VALUES (?,?,?)",
      ).run("system", "取消托管班级", JSON.stringify(archived));
    const normalization = settle ? Normalization.apply(db) : null;
    const settlement = settle ? Billing.settle(db) : null;
    if (db.prepare("PRAGMA foreign_key_check").all().length)
      throw Error("迁移外键校验失败，已回滚");
    if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok")
      throw Error("迁移完整性校验失败，已回滚");
    db.exec("COMMIT");
    return { migrated, backup, settlement, normalization };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  } finally {
    db.exec("PRAGMA foreign_keys=" + foreignKeys);
  }
}
module.exports = {
  TABLES,
  PROFILE_STATUSES,
  PROFILE_DATE_COLUMNS,
  normalizeProfileDates,
  migrate,
  upgradeLegacyBackup,
  simplifyBackup,
};
