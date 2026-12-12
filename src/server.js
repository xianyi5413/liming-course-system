const { planFeeRestore, planFeeSet, migrateStudentFeeMode, automaticStudentFee } = require('./domain/fee_restore');
const StudentDisplay = require('../public/student-display');
const CourseStatus = require('../public/course-status');
const { WorkerJobs } = require('./backup/worker_jobs');
const { timeTokenToMinutes, formatTimeMinutes, normalizeTimeSlot, parseTimeRange } = require("./domain/lesson_time");
const SalaryWorkflow = require("./domain/salary_workflow");
const { createSalaryStore } = require("./domain/salary_store");
const { formatAuditChange, LESSON_FIELDS } = require("./domain/audit_change");
const { CleanupPreviewJobs } = require("./backup/cleanup_jobs");
const { rechargeMonth, normalizeHistoricalRecharge, migrateRechargeDates } = require("./domain/recharge_date");
const { COURSE_TYPE_GRADES, defaultCourseType, courseTypeOptions, migrateCourseTypes, classGroupIdentity, classGroupLookupKey, buildCourseTypeHistory } = require("./domain/course_type");
const http = require("node:http");
const Tuoguan = require('./domain/tuoguan');
const TuoguanImport = require('./domain/tuoguan_import');
const TuoguanTransfer = require('./domain/tuoguan_transfer');
const custodyTransferPreviews = new Map();
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const crypto = require("node:crypto");
const { spawn, execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { TEMPLATE_FILENAME, createTemplateBuffer, previewImport, importFullExcel } = require("./excel/import_service");
const { BackupCleanupService } = require("./backup/cleanup_service");
const { BackupService, ensureBackupColumns } = require("./backup/backup_service");
const { BackupBatchDownloads, downloadPolicy } = require("./backup/batch_download");
const {
  ManagedFileBrowserError,
  listManagedLocalExcel,
  resolveManagedLocalExcel,
} = require("./backup/file_browser");
const { loadBackupSettings: loadFullBackupSettings, saveBackupSettings: saveFullBackupSettings, remoteDueState, startBackupScheduler } = require("./backup/scheduler");
const { BaiduBackupManager, safeRemotePath } = require("./backup/baidu_provider");
const { DataPreflightError, findStudentGradeStageConflicts, normalizeBusinessMonth, runDataPreflight, validMonth } = require("./backup/data_preflight");
const { studentPriceStatus } = require("./domain/price_status");
const { migrateOpeningBalancesToGlobal } = require("./domain/opening_balance_migration");
const {
  beijingDateKey: beijingBusinessDateKey,
  beijingParts,
  isBeijingBusinessTimeInRange,
} = require("./domain/beijing_time");
const {
  normalizeStoredStudentSet,
  splitStoredStudents,
  teacherSalaryRuleActivation,
  teacherSalaryRuleDateState,
} = require("./domain/teacher_salary_rule");
const {
  STUDENT_EXIT_STATUSES,
  backfillBlankExitDates,
  resolveStudentExitDate,
  resolveTeacherExitDate,
} = require("./domain/exit_dates");

const rootDir = path.resolve(__dirname, "..");
const publicDir = path.join(rootDir, "public");
const dataDir = path.resolve(process.env.DATA_DIR || path.join(rootDir, "data"));
const dbPath = path.resolve(process.env.DB_PATH || path.join(dataDir, "liming-local.sqlite"));
const port = Number(process.env.PORT || 5177);
const APP_VERSION = process.env.APP_VERSION || "20261212-system-performance";
function gitInfo(...args) {
  try { return execFileSync('git', args, { cwd: rootDir, encoding:'utf8', windowsHide:true, timeout:2000, stdio:['ignore','pipe','ignore'] }).trim(); }
  catch { return ''; }
}
const APP_GIT_COMMIT = String(process.env.APP_GIT_COMMIT || gitInfo('rev-parse', 'HEAD')).slice(0, 40);
const APP_SOURCE_DIRTY = Boolean(gitInfo('status', '--porcelain', '--untracked-files=no'));
const TIME_SLOT_MIGRATION_KEY = "time_slot_normalization_v1";
const TIME_SLOT_LEGACY_INVALID_SETTING_KEY = "custom_time_slots_unparseable_legacy_v1";
let lastTimeSlotMigrationReport = null;
const readOnlyBalanceCli = process.argv.includes("--verify-student-balances")
  || process.argv.includes("--audit-student-balances")
  || process.argv.some((arg) => arg === "--trace-student-balance" || arg.startsWith("--trace-student-balance="));
const secureCookies = process.env.SESSION_COOKIE_SECURE !== "0" && process.env.SESSION_COOKIE_SECURE !== "false";
const sessions = new Map();

const LESSON_STATUS = ["上课", "试课", "监考", "休息", "上课（未缴费）", "待定", "请假", "考试"];
const COURSE_STATUS = ["未上", "已上", "请假", "暂停一次", "暂停一阵"];
const STATUS = CourseStatus.defaults;
const STUDENT_STATUS_VALUES = ["在读", "暂停", "已毕业", "已流出"];

function normalizeStudentStatus(value = "") {
  const status = text(value);
  return status === "离校" ? "已流出" : status;
}

const CLASSROOMS = [
  "C1", "C2", "C3", "C4", "C5",
  "B1", "B2", "B3", "B4",
  "A1", "A2", "A3",
  "101-1", "101-2", "101-3", "101-4",
  "39-5", "39-6", "39-7",
  "101", "39",
];
const SUBJECTS = ["英语", "数学", "物理", "语文", "生物", "化学", "地理", "道法", "历史"];
const STAFF_ROLES = ["教学主管", "教务主管", "小助手", "做饭阿姨", "前台", "其他"];
const EXPENSE_CATEGORIES = ["房租", "水电", "食材", "办公", "维修", "推广", "杂项", "其他"];
const ATTENDANCE_STATUS = ["上班", "休息", "请假", "病假", "事假", "半天", "加班", "调休", "旷工"];
const ATTENDANCE_PAY_UNITS = {
  上班: 1,
  休息: 0,
  请假: 0,
  病假: 0,
  事假: 0,
  半天: 0.5,
  加班: 1.5,
  调休: 0,
  旷工: 0,
};
const USER_ROLES = {
  owner: "老板",
  academic: "教务",
  helper: "小助手",
  assistant: "助教",
  teacher: "老师",
};
const ROLE_ALIASES = new Map([
  ["boss", "owner"],
  ["owner", "owner"],
  ["qing", "owner"],
  ["老板", "owner"],
  ["admin", "owner"],
  ["管理员", "owner"],
  ["jiaowu", "academic"],
  ["academic", "academic"],
  ["教务", "academic"],
  ["finance", "helper"],
  ["财务", "helper"],
  ["helper", "helper"],
  ["xiaozhushou", "helper"],
  ["小助手", "helper"],
  ["teacher", "teacher"],
  ["老师", "teacher"],
  ["教师", "teacher"],
  ["assistant", "assistant"],
  ["助教", "assistant"],
]);
const SYSTEM_ROLE_DEFS = [
  { code: "owner", name: "老板", description: "系统最高权限，兼容 boss/admin 历史角色", is_system: 1, readonly: 0 },
  { code: "academic", name: "教务", description: "教务排课与学生、教师、经营数据管理", is_system: 1, readonly: 0 },
  { code: "helper", name: "小助手", description: "日常课程、学生费用与充值录入查询，兼容 finance 历史角色", is_system: 1, readonly: 1 },
  { code: "assistant", name: "助教", description: "课程查看、学生查询与教务辅助", is_system: 1, readonly: 1 },
  { code: "teacher", name: "老师", description: "按页面权限查看课程和教师明细", is_system: 1, readonly: 1 },
];
const SYSTEM_ROLE_CODES = SYSTEM_ROLE_DEFS.map((role) => role.code);
const PERMISSION_TREE = [
  { key: 'tuoguan', label: '托管', children: [{key:'tgAttendance',label:'每日签到'}, {key:'tgStudents',label:'托管学生'}, {key:'tgLedger',label:'充值流水'}, {key:'tgSummary',label:'托管费用'}, {key:'tgSettings',label:'托管设置'}] },
  { key: "dashboard", label: "首页" },
  {
    key: "schedule",
    label: "排课",
    children: [
      { key: "lessons", label: "课程总表" },
      { key: "weekMatrix", label: "矩阵课表" },
      { key: "courseNotice", label: "家长群课程截图" },
      { key: "teacherCourseNotice", label: "老师课程截图" },
    ],
  },
  {
    key: "students",
    label: "学生",
    children: [
      { key: "summary", label: "费用汇总" },
      { key: "recharges", label: "充值记录" },
      { key: "openingBalances", label: "期初余额" },
      { key: "studentQuery", label: "学生查询" },
      { key: "studentPricing", label: "规则费用编辑（需学生查询权限）" },
      { key: "classGroups", label: "班级管理" },
      { key: "studentProfiles", label: "学生档案" },
    ],
  },
  {
    key: "teachers",
    label: "教师",
    children: [
      { key: "teacherSalary", label: "薪资汇总" },
      { key: "teacherTravelFees", label: "车费明细" },
      { key: "teacherDetail", label: "课时明细" },
      { key: "teacherSalaryRules", label: "薪资规则" },
      { key: "teacherProfiles", label: "教师档案" },
    ],
  },
  {
    key: "operations",
    label: "运营",
    children: [
      { key: "staffPayroll", label: "员工薪资" },
      { key: "staffAttendance", label: "员工考勤" },
      { key: "expenses", label: "日常开销" },
    ],
  },
  { key: "financeGroup", label: "经营概览", children: [{key:"finance",label:"期间概览"}] },
  {
    key: "settings",
    label: "设置",
    children: [
      { key: "appearance", label: "外观设置" },
      { key: "baseData", label: "基础数据" },
      { key: "pricing", label: "费用标准" },
      { key: "audit", label: "数据中心" },
      { key: "operationLogs", label: "操作日志" },
      { key: "userAdmin", label: "账号权限" },
    ],
  },
];
const PAGE_PERMISSION_KEYS = (() => {
  const keys = [];
  const visit = (node) => {
    if (node.children?.length) node.children.forEach(visit);
    else keys.push(node.key);
  };
  PERMISSION_TREE.forEach(visit);
  return keys;
})();
const FIRST_ACCESSIBLE_VIEW_ORDER = [
  "tgAttendance", "tgStudents", "tgLedger", "tgSummary", "tgSettings",
  "dashboard",
  "lessons",
  "weekMatrix",
  "courseNotice",
  "teacherCourseNotice",
  "summary",
  "recharges",
  "openingBalances",
  "studentQuery",
  "classGroups",
  "studentProfiles",
  "teacherSalary",
  "teacherTravelFees",
  "teacherDetail",
  "teacherSalaryRules",
  "teacherProfiles",
  "staffPayroll",
  "staffAttendance",
  "expenses",
  "finance",
  "appearance",
  "baseData",
  "pricing",
  "audit",
  "operationLogs",
  "userAdmin",
];
const FILTER_PRESET_VIEW_KEYS = [
  "lessons",
  "weekMatrix",
  "summary",
  "recharges",
  "teacherProfiles",
  "teacherDetail",
];
const FILTER_PRESET_DATE_KEYS = new Set(["start_date", "end_date"]);
const FILTER_PRESET_TEACHER_KEYS = new Set(["teacher_names"]);
const DATE_PRESET_RULES = new Set([
  "unlimited",
  "today",
  "yesterday",
  "tomorrow",
  "this_week_monday",
  "last_week_monday",
  "next_week_monday",
  "this_week_sunday",
  "last_week_sunday",
  "next_week_sunday",
  "this_month_first",
  "last_month_first",
  "next_month_first",
  "this_month_last",
  "last_month_last",
  "next_month_last",
  "this_year_first",
  "this_year_last",
  "fixed",
]);
const DEFAULT_ROLE_PERMISSIONS = {
  owner: PAGE_PERMISSION_KEYS,
  academic: [
    "dashboard", "lessons", "weekMatrix", "courseNotice", "teacherCourseNotice",
    "summary", "feeDetails", "recharges", "openingBalances", "studentQuery", "studentPricing", "classGroups", "studentProfiles",
    "teacherProfiles", "teacherSalary", "teacherTravelFees", "teacherDetail", "teacherSalaryRules",
    "finance", "appearance", "baseData", "pricing", "operationLogs",
  ],
  helper: [
    "dashboard", "lessons", "weekMatrix", "courseNotice", "teacherCourseNotice",
    "feeDetails", "recharges", "studentQuery", "studentProfiles", "teacherProfiles", "appearance",
  ],
  assistant: [
    "dashboard", "lessons", "weekMatrix", "courseNotice", "teacherCourseNotice",
    "studentQuery", "studentProfiles", "teacherProfiles", "appearance",
  ],
  teacher: ["lessons", "teacherDetail", "teacherProfiles", "appearance"],
};
const AREA_PERMISSION_KEYS = {
  tuoguan: require("./domain/tuoguan_permissions").pages,
  dashboard: ["dashboard"],
  schedule: ["lessons", "weekMatrix", "courseNotice", "teacherCourseNotice"],
  scheduleRead: ["lessons", "weekMatrix", "courseNotice", "teacherCourseNotice"],
  students: ["summary", "feeDetails", "studentQuery", "studentProfiles", "studentPricing", "classGroups", "recharges", "openingBalances"],
  profiles: ["studentProfiles", "teacherProfiles"],
  pricing: ["pricing", "studentPricing"],
  teacherTransport: ["teacherTravelFees"],
  teacherSalary: ["teacherSalary"],
  salary: ["teacherSalary", "teacherSalaryRules"],
  finance: ["finance"],
  expenses: ["expenses"],
  recharges: ["recharges"],
  studentBilling: ["feeDetails", "summary", "studentQuery"],
  staff: ["staffPayroll", "staffAttendance"],
  audit: ["audit"],
  operationLogs: ["operationLogs"],
  users: ["userAdmin"],
  roles: ["userAdmin"],
  coreExport: ["audit"],
};
const GRADES = [
  { name: "初一", color: "#E8F5E9" },
  { name: "初二", color: "#E3F2FD" },
  { name: "初三", color: "#FFF3E0" },
  { name: "高一", color: "#F3E5F5" },
  { name: "高二", color: "#E0F7FA" },
  { name: "高三", color: "#FBE9E7" },
];
const PRICING = [
  ["高三", 1, 600, "1对1"], ["高三", 2, 460, "1对2"], ["高三", 3, 390, "1对3"], ["高三", 4, 300, "1对多"],
  ["高二", 1, 500, "1对1"], ["高二", 2, 380, "1对2"], ["高二", 3, 330, "1对3"], ["高二", 4, 270, "1对多"],
  ["高一", 1, 450, "1对1"], ["高一", 2, 350, "1对2"], ["高一", 3, 300, "1对3"], ["高一", 4, 240, "1对多"],
  ["初三", 1, 370, "1对1"], ["初三", 2, 290, "1对2"], ["初三", 4, 180, "1对多"],
  ["初二", 1, 300, "1对1"], ["初二", 2, 240, "1对2"], ["初二", 4, 160, "1对多"],
  ["初一", 1, 300, "1对1"], ["初一", 2, 240, "1对2"], ["初一", 4, 160, "1对多"],
];
const GRADE_ORDER = [...GRADES.map((grade) => grade.name), "已毕业"];
const NEXT_GRADE = {
  初一: "初二",
  初二: "初三",
  初三: "高一",
  高一: "高二",
  高二: "高三",
  高三: "高三",
};

fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(dbPath, { readOnly: readOnlyBalanceCli });
if (readOnlyBalanceCli) {
  db.exec(`
    PRAGMA query_only = ON;
    PRAGMA foreign_keys = ON;
  `);
} else {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA locking_mode = NORMAL;
    PRAGMA foreign_keys = ON;
  `);
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS teachers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      phone TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      status TEXT DEFAULT '在职',
      joined_at TEXT DEFAULT '',
      left_at TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      grade TEXT,
      phone TEXT DEFAULT '',
      guardian TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      status TEXT DEFAULT '在读',
      joined_at TEXT DEFAULT '',
      left_at TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS student_grade_stages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_name TEXT NOT NULL,
      stage TEXT NOT NULL,
      start_date TEXT DEFAULT '',
      end_date TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (student_name, stage)
    );

    CREATE TABLE IF NOT EXISTS pricing_standards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      grade TEXT NOT NULL,
      student_count INTEGER NOT NULL,
      unit_price REAL NOT NULL DEFAULT 0,
      description TEXT DEFAULT '',
      UNIQUE (grade, student_count)
    );

    CREATE TABLE IF NOT EXISTS student_pricing (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_name TEXT NOT NULL,
      grade TEXT DEFAULT '',
      subject TEXT NOT NULL,
      student_names TEXT DEFAULT '',
      custom_price REAL NOT NULL DEFAULT 0,
      notes TEXT DEFAULT '',
      UNIQUE (student_name, grade, subject, student_names)
    );

    CREATE TABLE IF NOT EXISTS lessons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      teacher_name TEXT DEFAULT '',
      date TEXT DEFAULT '',
      lesson_status TEXT DEFAULT '上课',
      time_slot TEXT DEFAULT '',
      classroom TEXT DEFAULT '',
      grade TEXT DEFAULT '',
      subject TEXT DEFAULT '',
      student_names TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      course_status TEXT DEFAULT '未上',
      status TEXT DEFAULT '待上',
      teacher_salary REAL DEFAULT 0,
      teacher_salary_source TEXT DEFAULT '',
      teacher_salary_rule_id INTEGER,
      month_key TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS teacher_salary_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      teacher_name TEXT NOT NULL,
      grade TEXT NOT NULL,
      subject TEXT NOT NULL,
      student_names TEXT NOT NULL,
      salary_per_unit REAL NOT NULL DEFAULT 0,
      unit_hours REAL NOT NULL DEFAULT 2,
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS class_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      teacher TEXT NOT NULL,
      grade TEXT NOT NULL,
      subject TEXT NOT NULL,
      students_key TEXT NOT NULL,
      students_display TEXT DEFAULT '',
      class_name TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (teacher, grade, subject, students_key)
    );

    CREATE TABLE IF NOT EXISTS fee_overrides (
      lesson_id INTEGER NOT NULL,
      student_name TEXT NOT NULL,
      unit_price REAL NOT NULL,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (lesson_id, student_name),
      FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS recharge_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_name TEXT NOT NULL,
      grade TEXT DEFAULT '',
      prev_actual REAL DEFAULT 0,
      prev_gift REAL DEFAULT 0,
      cur_recharge REAL DEFAULT 0,
      cur_gift REAL DEFAULT 0,
      recharge_date TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      source TEXT DEFAULT '',
      channel TEXT DEFAULT '',
      channel_other TEXT DEFAULT '',
      month_key TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS student_opening_balances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_name TEXT NOT NULL,
      grade TEXT DEFAULT '',
      opening_actual_balance REAL DEFAULT 0,
      opening_gift_balance REAL DEFAULT 0,
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (student_name)
    );

    CREATE TABLE IF NOT EXISTS teacher_adjustments (
      teacher_name TEXT PRIMARY KEY,
      week1_transport REAL DEFAULT 0,
      week2_transport REAL DEFAULT 0,
      week3_transport REAL DEFAULT 0,
      week4_transport REAL DEFAULT 0,
      notes TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS teacher_adjustments_monthly (
      teacher_name TEXT NOT NULL,
      month_key TEXT NOT NULL,
      week1_transport REAL DEFAULT 0,
      week2_transport REAL DEFAULT 0,
      week3_transport REAL DEFAULT 0,
      week4_transport REAL DEFAULT 0,
      notes TEXT DEFAULT '',
      PRIMARY KEY (teacher_name, month_key)
    );

    CREATE TABLE IF NOT EXISTS teacher_travel_fees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month_key TEXT NOT NULL,
      teacher_name TEXT NOT NULL,
      week_index INTEGER NOT NULL,
      week_start TEXT DEFAULT '',
      week_end TEXT DEFAULT '',
      amount REAL DEFAULT 0,
      notes TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (month_key, teacher_name, week_index)
    );

    CREATE TABLE IF NOT EXISTS staff (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      base_salary REAL DEFAULT 0,
      pay_type TEXT DEFAULT '月薪',
      daily_rate REAL DEFAULT 0,
      standard_work_days REAL DEFAULT 26,
      phone TEXT DEFAULT '',
      status TEXT DEFAULT '在职',
      joined_at TEXT DEFAULT '',
      left_at TEXT DEFAULT '',
      notes TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS staff_salary_monthly (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      month_key TEXT NOT NULL,
      salary_actual REAL DEFAULT 0,
      bonus REAL DEFAULT 0,
      deduction REAL DEFAULT 0,
      notes TEXT DEFAULT '',
      UNIQUE (staff_id, month_key),
      FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS staff_attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      month_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT '上班',
      pay_units REAL DEFAULT 1,
      hours REAL DEFAULT 0,
      reason TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (staff_id, attendance_date),
      FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS operating_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      expense_date TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      vendor TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      month_key TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_at TEXT DEFAULT CURRENT_TIMESTAMP,
      run_id TEXT DEFAULT '',
      issue_key TEXT DEFAULT '',
      source TEXT,
      severity TEXT,
      entity TEXT,
      field TEXT,
      before_value TEXT,
      after_value TEXT,
      status TEXT DEFAULT 'open',
      notes TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS audit_ignores (
      issue_key TEXT PRIMARY KEY,
      ignored_at TEXT DEFAULT CURRENT_TIMESTAMP,
      source TEXT DEFAULT '',
      entity TEXT DEFAULT '',
      field TEXT DEFAULT '',
      notes TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER,
      actor_username TEXT DEFAULT '',
      actor_role TEXT DEFAULT '',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      before_json TEXT DEFAULT '',
      after_json TEXT DEFAULT '',
      ip TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'academic',
      teacher_name TEXT DEFAULT '',
      readonly_override INTEGER DEFAULT NULL,
      permission_override_enabled INTEGER NOT NULL DEFAULT 0,
      password_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 0,
      readonly INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_code TEXT NOT NULL,
      permission_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (role_code, permission_key)
    );

    CREATE TABLE IF NOT EXISTS role_filter_presets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      role_code TEXT NOT NULL,
      view_key TEXT NOT NULL,
      filter_key TEXT NOT NULL,
      filter_value_json TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (role_code, view_key, filter_key)
    );

    CREATE TABLE IF NOT EXISTS user_teacher_bindings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      teacher_name TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, teacher_name),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_page_permissions (
      user_id INTEGER NOT NULL,
      permission_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, permission_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_filter_presets (
      user_id INTEGER NOT NULL,
      view_key TEXT NOT NULL,
      filter_key TEXT NOT NULL,
      filter_value_json TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, view_key, filter_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS parent_message_greetings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      send_object_key TEXT NOT NULL UNIQUE,
      send_object_name TEXT DEFAULT '',
      send_object_type TEXT DEFAULT '',
      students TEXT DEFAULT '',
      greeting TEXT DEFAULT '',
      global_tail TEXT DEFAULT '',
      full_message TEXT DEFAULT '',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS course_notice_completion_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      unique_key TEXT NOT NULL UNIQUE,
      grade TEXT DEFAULT '',
      subject TEXT DEFAULT '',
      students TEXT DEFAULT '',
      teacher TEXT DEFAULT '',
      date TEXT DEFAULT '',
      time TEXT DEFAULT '',
      status TEXT DEFAULT '',
      classroom TEXT DEFAULT '',
      send_object_key TEXT DEFAULT '',
      send_object_name TEXT DEFAULT '',
      send_object_type TEXT DEFAULT '',
      completed_at TEXT DEFAULT CURRENT_TIMESTAMP,
      completed_by TEXT DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS operation_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campus_name TEXT DEFAULT '黎明教育',
      operator_name TEXT DEFAULT '',
      operator_account TEXT DEFAULT '',
      operation_type TEXT NOT NULL,
      operation_content TEXT DEFAULT '',
      target_type TEXT DEFAULT '',
      target_id TEXT DEFAULT '',
      result_status TEXT DEFAULT 'success',
      client_ip TEXT DEFAULT '',
      user_agent TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      extra_json TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS backup_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      backup_time TEXT DEFAULT CURRENT_TIMESTAMP,
      backup_type TEXT NOT NULL DEFAULT 'manual',
      included_months INTEGER DEFAULT 0,
      filename TEXT DEFAULT '',
      file_path TEXT DEFAULT '',
      file_size INTEGER DEFAULT 0,
      status TEXT DEFAULT 'success',
      message TEXT DEFAULT '',
      scheduled_date TEXT DEFAULT '',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
  ensureBackupColumns(db);

  const auditColumns = db.prepare("PRAGMA table_info(audit_logs)").all().map((column) => column.name);
  if (!auditColumns.includes("run_id")) {
    db.prepare("ALTER TABLE audit_logs ADD COLUMN run_id TEXT DEFAULT ''").run();
  }
  if (!auditColumns.includes("issue_key")) {
    db.prepare("ALTER TABLE audit_logs ADD COLUMN issue_key TEXT DEFAULT ''").run();
  }
  const operationLogColumns = db.prepare("PRAGMA table_info(operation_logs)").all().map((column) => column.name);
  if (!operationLogColumns.includes("result_status")) {
    db.prepare("ALTER TABLE operation_logs ADD COLUMN result_status TEXT DEFAULT 'success'").run();
  }
  if (!operationLogColumns.includes("client_ip")) {
    db.prepare("ALTER TABLE operation_logs ADD COLUMN client_ip TEXT DEFAULT ''").run();
  }
  if (!operationLogColumns.includes("user_agent")) {
    db.prepare("ALTER TABLE operation_logs ADD COLUMN user_agent TEXT DEFAULT ''").run();
  }
  if (!operationLogColumns.includes("extra_json")) {
    db.prepare("ALTER TABLE operation_logs ADD COLUMN extra_json TEXT DEFAULT ''").run();
  }
  db.prepare("CREATE INDEX IF NOT EXISTS idx_audit_logs_issue_key ON audit_logs(issue_key)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_audit_events_created_at ON audit_events(created_at)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_audit_events_entity ON audit_events(entity_type, entity_id)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_parent_message_greetings_key ON parent_message_greetings(send_object_key)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_course_notice_completion_key ON course_notice_completion_records(unique_key)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_course_notice_completion_object ON course_notice_completion_records(send_object_key)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_operation_logs_created_at ON operation_logs(created_at)").run();
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_lessons_date ON lessons(date);
    CREATE INDEX IF NOT EXISTS idx_lessons_month ON lessons(month_key);
  `);
  db.prepare("CREATE INDEX IF NOT EXISTS idx_operation_logs_operator ON operation_logs(operator_name, operator_account)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_operation_logs_type ON operation_logs(operation_type)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_operation_logs_status ON operation_logs(result_status)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_backup_records_time ON backup_records(backup_time DESC, id DESC)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_backup_records_type ON backup_records(backup_type, scheduled_date)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_teacher_travel_fees_month_teacher ON teacher_travel_fees(month_key, teacher_name)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_class_groups_lookup ON class_groups(teacher, grade, subject, students_key)").run();
  db.prepare(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_teacher_salary_rules_active_key
    ON teacher_salary_rules(teacher_name, grade, subject, student_names)
    WHERE is_active = 1
  `).run();

  const rechargeColumns = db.prepare("PRAGMA table_info(recharge_records)").all().map((column) => column.name);
  if (!rechargeColumns.includes("source")) {
    db.prepare("ALTER TABLE recharge_records ADD COLUMN source TEXT DEFAULT ''").run();
  }
  if (!rechargeColumns.includes("channel")) {
    db.prepare("ALTER TABLE recharge_records ADD COLUMN channel TEXT DEFAULT ''").run();
  }
  if (!rechargeColumns.includes("channel_other")) {
    db.prepare("ALTER TABLE recharge_records ADD COLUMN channel_other TEXT DEFAULT ''").run();
  }
  const rechargeTableSql = text(get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'recharge_records'")?.sql);
  if (/UNIQUE\s*\(\s*student_name\s*,\s*month_key\s*\)/i.test(rechargeTableSql)) {
    withTransaction(() => {
      db.prepare("ALTER TABLE recharge_records RENAME TO recharge_records_unique_legacy").run();
      db.exec(`
        CREATE TABLE recharge_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_name TEXT NOT NULL,
          grade TEXT DEFAULT '',
          prev_actual REAL DEFAULT 0,
          prev_gift REAL DEFAULT 0,
          cur_recharge REAL DEFAULT 0,
          cur_gift REAL DEFAULT 0,
          recharge_date TEXT DEFAULT '',
          notes TEXT DEFAULT '',
          source TEXT DEFAULT '',
          channel TEXT DEFAULT '',
          channel_other TEXT DEFAULT '',
          month_key TEXT DEFAULT ''
        );
      `);
      db.prepare(`
        INSERT INTO recharge_records(
          id, student_name, grade, prev_actual, prev_gift, cur_recharge, cur_gift,
          recharge_date, notes, source, channel, channel_other, month_key
        )
        SELECT id, student_name, grade, prev_actual, prev_gift, cur_recharge, cur_gift,
               recharge_date, notes, source, channel, channel_other, month_key
        FROM recharge_records_unique_legacy
      `).run();
      db.prepare("DROP TABLE recharge_records_unique_legacy").run();
    });
  }
  db.prepare("CREATE INDEX IF NOT EXISTS idx_recharge_records_month_student ON recharge_records(month_key, student_name)").run();
  try {
    migrateOpeningBalancesToGlobal(db);
  } catch (error) {
    if (error?.code === "OPENING_BALANCE_MIGRATION_CONFLICT") {
      console.error(`[opening balance migration] ${JSON.stringify({ code: error.code, conflicts: error.conflicts })}`);
    }
    throw error;
  }
  db.prepare("CREATE INDEX IF NOT EXISTS idx_student_opening_balances_student ON student_opening_balances(student_name)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_student_grade_stages_student ON student_grade_stages(student_name)").run();

  migrateStudentFeeMode(db);
  const studentPricingSql = text(get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'student_pricing'")?.sql);
  if (!studentPricingSql.includes("grade TEXT") || !studentPricingSql.includes("student_names TEXT") || !studentPricingSql.includes("UNIQUE (student_name, grade, subject, student_names)")) {
    withTransaction(() => {
      db.prepare("ALTER TABLE student_pricing RENAME TO student_pricing_legacy").run();
      db.exec(`
        CREATE TABLE student_pricing (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          student_name TEXT NOT NULL,
          grade TEXT DEFAULT '',
          subject TEXT NOT NULL,
          student_names TEXT DEFAULT '',
          custom_price REAL NOT NULL DEFAULT 0,
          notes TEXT DEFAULT '',
          UNIQUE (student_name, grade, subject, student_names)
        );
      `);
      const legacyColumns = db.prepare("PRAGMA table_info(student_pricing_legacy)").all().map((column) => column.name);
      const hasGrade = legacyColumns.includes("grade");
      const hasStudentNames = legacyColumns.includes("student_names");
      const legacyRows = all("SELECT * FROM student_pricing_legacy ORDER BY id");
      const insert = db.prepare(`
        INSERT OR IGNORE INTO student_pricing(id, student_name, grade, subject, student_names, custom_price, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const row of legacyRows) {
        insert.run(
          Number(row.id),
          text(row.student_name),
          hasGrade ? text(row.grade) : "",
          text(row.subject),
          hasStudentNames ? normalizedStudents(row.student_names) : "",
          num(row.custom_price),
          text(row.notes),
        );
      }
      db.prepare("DROP TABLE student_pricing_legacy").run();
    });
  }

  const staffColumns = db.prepare("PRAGMA table_info(staff)").all().map((column) => column.name);
  const staffColumnDefs = {
    pay_type: "TEXT DEFAULT '月薪'",
    daily_rate: "REAL DEFAULT 0",
    standard_work_days: "REAL DEFAULT 26",
  };
  for (const [column, definition] of Object.entries(staffColumnDefs)) {
    if (!staffColumns.includes(column)) db.prepare(`ALTER TABLE staff ADD COLUMN ${column} ${definition}`).run();
  }

  const teacherColumns = db.prepare("PRAGMA table_info(teachers)").all().map((column) => column.name);
  const teacherColumnDefs = {
    phone: "TEXT DEFAULT ''",
    notes: "TEXT DEFAULT ''",
    status: "TEXT DEFAULT '在职'",
    joined_at: "TEXT DEFAULT ''",
    left_at: "TEXT DEFAULT ''",
  };
  for (const [column, definition] of Object.entries(teacherColumnDefs)) {
    if (!teacherColumns.includes(column)) db.prepare(`ALTER TABLE teachers ADD COLUMN ${column} ${definition}`).run();
  }
  db.prepare("UPDATE teachers SET status = '在职' WHERE status IS NULL OR TRIM(status) = ''").run();

  const studentColumns = db.prepare("PRAGMA table_info(students)").all().map((column) => column.name);
  const studentColumnDefs = {
    phone: "TEXT DEFAULT ''",
    guardian: "TEXT DEFAULT ''",
    notes: "TEXT DEFAULT ''",
    status: "TEXT DEFAULT '在读'",
    joined_at: "TEXT DEFAULT ''",
    left_at: "TEXT DEFAULT ''",
  };
  for (const [column, definition] of Object.entries(studentColumnDefs)) {
    if (!studentColumns.includes(column)) db.prepare(`ALTER TABLE students ADD COLUMN ${column} ${definition}`).run();
  }
  db.prepare("UPDATE students SET status = '在读' WHERE status IS NULL OR TRIM(status) = ''").run();

  const roleColumns = db.prepare("PRAGMA table_info(roles)").all().map((column) => column.name);
  if (!roleColumns.includes("readonly")) {
    db.prepare("ALTER TABLE roles ADD COLUMN readonly INTEGER NOT NULL DEFAULT 1").run();
    for (const role of SYSTEM_ROLE_DEFS) {
      db.prepare("UPDATE roles SET readonly = ? WHERE code = ?").run(Number(role.readonly) ? 1 : 0, role.code);
    }
  }

  const userColumns = db.prepare("PRAGMA table_info(users)").all().map((column) => column.name);
  if (!userColumns.includes("readonly_override")) {
    db.prepare("ALTER TABLE users ADD COLUMN readonly_override INTEGER DEFAULT NULL").run();
  }
  if (!userColumns.includes("permission_override_enabled")) {
    db.prepare("ALTER TABLE users ADD COLUMN permission_override_enabled INTEGER NOT NULL DEFAULT 0").run();
  }
  db.prepare("CREATE INDEX IF NOT EXISTS idx_user_teacher_bindings_user ON user_teacher_bindings(user_id)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_role_filter_presets_role_view ON role_filter_presets(role_code, view_key)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_user_filter_presets_user_view ON user_filter_presets(user_id, view_key)").run();
  db.prepare("CREATE INDEX IF NOT EXISTS idx_user_page_permissions_user ON user_page_permissions(user_id)").run();
  const userTeacherBindingMigrationKey = "user_teacher_bindings_from_legacy_v1";
  const userTeacherBindingMigrated = text(get("SELECT value FROM settings WHERE key = ?", [userTeacherBindingMigrationKey])?.value) === "1";
  if (!userTeacherBindingMigrated) {
    db.prepare(`
      INSERT OR IGNORE INTO user_teacher_bindings(user_id, teacher_name)
      SELECT id, TRIM(teacher_name)
      FROM users
      WHERE TRIM(COALESCE(teacher_name, '')) <> ''
    `).run();
    db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = '1'
    `).run(userTeacherBindingMigrationKey);
  }
  const splitLegacyTeacherBindingKey = "user_teacher_bindings_split_legacy_v2";
  const splitLegacyTeacherBindingDone = text(get("SELECT value FROM settings WHERE key = ?", [splitLegacyTeacherBindingKey])?.value) === "1";
  if (!splitLegacyTeacherBindingDone) {
    const insertBinding = db.prepare("INSERT OR IGNORE INTO user_teacher_bindings(user_id, teacher_name) VALUES (?, ?)");
    for (const row of all("SELECT id, teacher_name FROM users WHERE TRIM(COALESCE(teacher_name, '')) <> ''")) {
      const names = normalizeTeacherNameList(row.teacher_name);
      if (!names.length) continue;
      for (const name of names) insertBinding.run(Number(row.id), name);
      if (names.length > 1 || text(row.teacher_name) !== names[0]) {
        db.prepare("UPDATE users SET teacher_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(names[0], Number(row.id));
      }
    }
    db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = '1'
    `).run(splitLegacyTeacherBindingKey);
  }

  const lessonColumns = db.prepare("PRAGMA table_info(lessons)").all().map((column) => column.name);
  if (!lessonColumns.includes("status")) {
    db.prepare("ALTER TABLE lessons ADD COLUMN status TEXT DEFAULT ''").run();
  }
  if (!lessonColumns.includes("teacher_salary_source")) {
    db.prepare("ALTER TABLE lessons ADD COLUMN teacher_salary_source TEXT DEFAULT ''").run();
  }
  if (!lessonColumns.includes("teacher_salary_rule_id")) {
    db.prepare("ALTER TABLE lessons ADD COLUMN teacher_salary_rule_id INTEGER").run();
  }
  db.prepare(`
    UPDATE lessons
    SET teacher_salary_source = 'legacy'
    WHERE teacher_salary_source IS NULL OR TRIM(teacher_salary_source) = ''
  `).run();
  db.prepare(`
    UPDATE lessons
    SET status = '考试'
    WHERE lesson_status = '考试'
      AND (status IS NULL OR TRIM(status) = '' OR status = '待上')
  `).run();
  db.prepare(`
    UPDATE lessons
    SET status = CASE
      WHEN lesson_status = '试课' THEN '试课'
      WHEN lesson_status = '考试' THEN '考试'
      WHEN lesson_status = '上课（未缴费）' THEN '未缴费'
      WHEN lesson_status = '请假' OR course_status = '请假' THEN '请假'
      WHEN course_status = '已上' THEN '已上'
      ELSE '待上'
    END
    WHERE status IS NULL OR TRIM(status) = ''
  `).run();

  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('month_key', '2026-04-01')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('course_notice_global_tail', '这是我们本周的上课安排哦[玫瑰]')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('auto_backup_enabled', '1')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('auto_backup_weekday', '3')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('auto_backup_last_date', '')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_auto_enabled', '0')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_time', '02:30')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_timezone', 'Asia/Shanghai')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_daily_retention', '14')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_monthly_retention', '12')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_manual_retention', '20')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_retry_count', '3')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_local_include_operation_logs', '0')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_enabled', '0')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_frequency', 'weekly')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_time', '03:30')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_weekday', '3')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_monthday', '1')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_timezone', 'Asia/Shanghai')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_retention', '20')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_retry_count', '3')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_include_operation_logs', '1')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_directory', '/apps/liming-course-system')").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('full_backup_remote_plaintext_acknowledged', '0')").run();
  const currentMonth = db.prepare("SELECT value FROM settings WHERE key = 'month_key'").get().value;
  db.prepare(`
    INSERT OR IGNORE INTO teacher_adjustments_monthly(
      teacher_name, month_key, week1_transport, week2_transport, week3_transport, week4_transport, notes
    )
    SELECT teacher_name, ?, week1_transport, week2_transport, week3_transport, week4_transport, notes
    FROM teacher_adjustments
  `).run(currentMonth);
  for (const row of all("SELECT DISTINCT TRIM(teacher_name) AS teacher_name FROM lessons WHERE TRIM(teacher_name) <> ''")) {
    upsertTeacher(row.teacher_name);
  }
  for (const row of all("SELECT DISTINCT TRIM(teacher_name) AS teacher_name FROM teacher_adjustments_monthly WHERE TRIM(teacher_name) <> ''")) {
    upsertTeacher(row.teacher_name);
  }
  for (const teacher of all("SELECT name FROM teachers ORDER BY name")) {
    db.prepare("INSERT OR IGNORE INTO teacher_adjustments_monthly(teacher_name, month_key) VALUES (?, ?)").run(teacher.name, currentMonth);
  }
  migrateLegacyTeacherTravelFees();
  migrateLegacyStudentStatuses();
  const exitDateBackfill = backfillBlankExitDates(db);
  console.info(`[exit date backfill] ${JSON.stringify(exitDateBackfill)}`);
  for (const row of PRICING) {
    db.prepare(`
      INSERT OR IGNORE INTO pricing_standards(grade, student_count, unit_price, description)
      VALUES (?, ?, ?, ?)
    `).run(row[0], row[1], row[2], row[3]);
  }
  preserveLegacyStudentPricingFeeOverrides();
  seedDefaultUsers();
  seedDefaultRolesAndPermissions();
  db.prepare("UPDATE users SET display_name = 'Qing' WHERE username = 'boss' AND display_name IN ('最大老板', '晴')").run();
  console.info(`[recharge dates migration] ${JSON.stringify(migrateRechargeDates(db))}`);
  lastTimeSlotMigrationReport = migrateHistoricalTimeSlots();
  console.info(`[course types migration] ${JSON.stringify(migrateCourseTypes(db))}`);
  SalaryWorkflow.migrateSalaryWorkflow(db);
}

if (!readOnlyBalanceCli) initDb();
if (!readOnlyBalanceCli) Tuoguan.migrate(db);
const tuoguanStore = Tuoguan.createStore(db);

let backupServiceInstance = null;
let backupCleanupInstance = null;
let backupCleanupJobs = null;
function backupCleanupService() {
  if (!backupCleanupInstance) backupCleanupInstance = new BackupCleanupService({ service: backupService(), settings: () => loadFullBackupSettings(dbPath), remote: baiduBackupManager() });
  return backupCleanupInstance;
}
let baiduBackupManagerInstance = null;
const pendingDataImports = new Map();
let dataImportMaintenance = false;
let dataJobs = null;
function dataJobManager() {
  if (!dataJobs) dataJobs = new WorkerJobs({ workerPath: path.join(__dirname, 'backup/data_worker.js'), onExpire: job => { if (job.artifact) { try { fs.rmSync(job.artifact, { force: true }); } catch {} } } });
  return dataJobs;
}

// Keep the original request/response contract and share the single worker slot
// with export, preview and restore. Only a completed worker can resolve a request.
function runDataRequest(user, kind, options) {
  const manager = dataJobManager();
  return new Promise((resolve, reject) => {
    let details;
    manager.start(user.id, crypto.randomUUID(), {
      kind, owner: user.id, dbPath, dataDir, appVersion: APP_VERSION, appGitCommit: APP_GIT_COMMIT, direct: true, ...options,
    }, {
      decode(message) {
        details = message.error?.details;
        return message;
      },
      finish(job) {
        manager.jobs.delete(job.id);
        if (job.error) reject(Object.assign(new Error(job.error.message), job.error, { details }));
        else resolve(job);
      },
    });
  });
}
// The worker may finish after logout, account suspension or a permission change.
function dataRequestUser(req, url, initial) {
  const current = currentUser(req);
  if (current?.id !== initial.id || !authorizeApi(current, req, url)) return null;
  return isWriteMethod(req.method) && userReadonly(current) && !isReadonlySafeMutation(req, url) ? null : current;
}
function backupService() {
  if (!backupServiceInstance) backupServiceInstance = new BackupService({ dbPath, dataDir, appVersion: APP_VERSION, remoteUploader: (options) => baiduBackupManager().upload({ ...options, remoteDirectory: options.remoteDirectory || loadFullBackupSettings(dbPath).remote_directory }) });
  return backupServiceInstance;
}
function baiduBackupManager() { if (!baiduBackupManagerInstance) baiduBackupManagerInstance = new BaiduBackupManager({ dataDir }); return baiduBackupManagerInstance; }
function dataCenterBackupDto(record, user) { return { ...record, ...downloadPolicy(record, { allowRemote: isSuperRole(user.role) }) }; }
let backupDownloadsInstance = null;
function backupDownloads() {
  if (!backupDownloadsInstance) {
    backupDownloadsInstance = new BackupBatchDownloads({
      service: backupService(), remote: baiduBackupManager,
      legacyPath(row) {
        const file = path.resolve(text(row.file_path)); const root = path.resolve(backupDirPath());
        if (!file.startsWith(`${root}${path.sep}`) || !fs.existsSync(file)) throw Object.assign(new Error("旧备份文件不存在"), { code: "BACKUP_FILE_MISSING" });
        if (!fs.realpathSync(file).startsWith(`${fs.realpathSync(root)}${path.sep}`) || fs.lstatSync(file).isSymbolicLink()) throw Object.assign(new Error("旧备份路径无效"), { code: "BACKUP_PATH_INVALID" });
        return file;
      },
    });
    process.once("exit", () => { try { backupDownloadsInstance.close(); } catch {} });
  }
  return backupDownloadsInstance;
}
function startRemoteManualBackupWorker(backupId) {
  const workerPath = path.join(rootDir, "scripts", "excel_backup", "run_remote_manual_backup.js");
  const safeEnv = {};
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE", "NODE_EXTRA_CA_CERTS", "BAIDU_APP_KEY", "BAIDU_APP_SECRET", "BAIDU_REDIRECT_URI"]) {
    if (process.env[key]) safeEnv[key] = process.env[key];
  }
  Object.assign(safeEnv, { DATA_DIR: dataDir, DB_PATH: dbPath, APP_VERSION, APP_GIT_COMMIT });
  const child = spawn(process.execPath, [workerPath, String(backupId)], { cwd: rootDir, env: safeEnv, stdio: "ignore", windowsHide: true });
  backupService().setJobPid(backupId, child.pid || 0);
  child.once("error", (error) => {
    try { backupService().markJobStage(backupId, "failed", error.code || "BACKUP_WORKER_START_FAILED", 0); } catch {}
  });
  child.once("exit", (code, signal) => {
    try {
      const service = backupService(); const database = service.database(); let record;
      try { record = service.record(database, backupId); } finally { database.close(); }
      if (record && !["success", "partial_failed", "failed"].includes(record.job_status || "")) {
        service.markJobStage(backupId, "failed", signal ? "BACKUP_WORKER_SIGNALLED" : `BACKUP_WORKER_EXIT_${Number(code || 0)}`, 0);
      }
    } catch {}
  });
  return child.pid || 0;
}
function validateBackupSettingsPatch(body = {}, scope = "all") {
  const localKeys = ["enabled", "time", "timezone", "daily_retention", "monthly_retention", "manual_retention", "total_retention", "retry_count", "local_include_operation_logs"];
  const remoteKeys = ["remote_enabled", "remote_frequency", "remote_time", "remote_timezone", "remote_weekday", "remote_monthday", "remote_retention", "remote_retry_count", "remote_include_operation_logs", "remote_directory", "remote_plaintext_acknowledged"];
  const checkBoolean = (key) => { if (Object.hasOwn(body, key) && typeof body[key] !== "boolean") throw Object.assign(new Error(`${key} 必须为布尔值`), { code: "BACKUP_SETTING_TYPE_INVALID" }); };
  const checkInteger = (key, min, max) => { if (Object.hasOwn(body, key) && (!Number.isInteger(Number(body[key])) || Number(body[key]) < min || Number(body[key]) > max)) throw Object.assign(new Error(`${key} 超出允许范围`), { code: "BACKUP_SETTING_RANGE_INVALID" }); };
  const checkTime = (key) => { if (Object.hasOwn(body, key) && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body[key] || ""))) throw Object.assign(new Error(`${key} 时间格式无效`), { code: "BACKUP_SETTING_TIME_INVALID" }); };
  if (scope !== "remote") {
    if (Object.hasOwn(body, "total_retention") && !/^[1-9]\d*$/.test(String(body.total_retention))) throw Object.assign(new Error("总保留数量必须为正整数"), { code:"BACKUP_SETTING_RANGE_INVALID" });
    ["enabled", "local_include_operation_logs"].forEach(checkBoolean); checkTime("time");
    [["daily_retention", 1, 365], ["monthly_retention", 1, 120], ["manual_retention", 1, 200], ["total_retention", 1, Number.MAX_SAFE_INTEGER], ["retry_count", 0, 10]].forEach(([key, min, max]) => checkInteger(key, min, max));
  }
  if (scope !== "local") {
    ["remote_enabled", "remote_include_operation_logs", "remote_plaintext_acknowledged"].forEach(checkBoolean); checkTime("remote_time");
    [["remote_weekday", 1, 7], ["remote_monthday", 1, 28], ["remote_retention", 1, 200], ["remote_retry_count", 0, 10]].forEach(([key, min, max]) => checkInteger(key, min, max));
    if (Object.hasOwn(body, "remote_frequency") && !["manual", "daily", "weekly", "monthly"].includes(String(body.remote_frequency))) throw Object.assign(new Error("百度备份频率无效"), { code: "BACKUP_SETTING_FREQUENCY_INVALID" });
    if (Object.hasOwn(body, "remote_timezone") && body.remote_timezone !== "Asia/Shanghai") throw Object.assign(new Error("百度备份时区只支持 Asia/Shanghai"), { code: "BACKUP_SETTING_TIMEZONE_INVALID" });
    if (Object.hasOwn(body, "remote_directory")) safeRemotePath(body.remote_directory);
  }
  const allowed = scope === "local" ? localKeys : scope === "remote" ? remoteKeys : [...localKeys, ...remoteKeys];
  return Object.fromEntries(allowed.filter((key) => Object.hasOwn(body, key)).map((key) => [key, body[key]]));
}
function safeBaiduTestFailure(error) {
  const details = error?.details || {};
  return {
    error: error?.message || "百度连接测试失败", code: String(error?.code || "BAIDU_CONNECTION_TEST_FAILED").slice(0, 100),
    stage: String(details.stage || "unknown").slice(0, 80), provider_code: String(details.provider_code || "").slice(0, 80),
    http_status: Number(details.http_status || 0), cleanup: details.cleanup || { complete: false }, steps: details.steps || {},
  };
}
function baiduCallbackUrl(req) {
  const forwardedProto = text(String(req.headers["x-forwarded-proto"] || "").split(",")[0]).toLowerCase();
  const protocol = ["http", "https"].includes(forwardedProto) ? forwardedProto : (req.socket?.encrypted ? "https" : "http");
  const forwardedHost = text(String(req.headers["x-forwarded-host"] || "").split(",")[0]);
  const host = forwardedHost || text(req.headers.host) || `127.0.0.1:${port}`;
  if (!/^[a-z0-9.:[\]-]+$/i.test(host)) return `http://127.0.0.1:${port}/api/data-center/baidu/callback`;
  return `${protocol}://${host}/api/data-center/baidu/callback`;
}
function cleanupPendingDataImports() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [id, item] of pendingDataImports) if (item.created_at < cutoff) { try { fs.rmSync(item.path, { force: true }); } catch {} pendingDataImports.delete(id); }
  const uploadDir = path.join(dataDir, "uploads", "data-center");
  try {
    for (const entry of fs.readdirSync(uploadDir, { withFileTypes: true })) {
      const filename = path.join(uploadDir, entry.name); const active = [...pendingDataImports.values()].some((item) => item.path === filename);
      if (entry.isFile() && /^[0-9a-f-]{36}\.xlsx$/i.test(entry.name) && !active && fs.statSync(filename).mtimeMs < cutoff) fs.rmSync(filename, { force: true });
    }
  } catch {}
}

if (process.argv.includes("--init-db")) {
  console.log(`Database initialized: ${dbPath}`);
  process.exit(0);
}

const REAL_RECHARGE_SQL = "(COALESCE(cur_recharge, 0) <> 0 OR COALESCE(cur_gift, 0) <> 0)";

const DERIVED_CACHE_LOG_THRESHOLD_MS = Number(process.env.DERIVED_CACHE_LOG_THRESHOLD_MS || 120);
const DERIVED_CACHE_DEBUG = process.env.DERIVED_CACHE_DEBUG === "1";
const DERIVED_CACHE_LOG_ENABLED = process.env.PERF_LOG === "1" || DERIVED_CACHE_DEBUG;
const SalaryTransfer = require('./domain/salary_transfer');
const pendingSalaryImports = new Map();
const salaryStore = createSalaryStore(db, {
  minutes: slot => { const hours = parseLessonHours(slot); return hours == null ? null : Math.round(hours * 60); },
  legacyRule: resolveTeacherSalaryRuleForLesson,
  eligible: isCompletedLesson,
});

const derivedCaches = {
  bootstrap: new Map(),
  feeDetails: new Map(),
  studentSummary: new Map(),
  studentSummaryToDate: new Map(),
  teacherSummary: new Map(),
  studentBalanceThroughDate: new Map(),
  financeBase: new Map(),
};
// Writes still invalidate every month. Bound the read-only lifetime as users
// step through different students, date ranges and historical months.
const derivedCacheLimits = { bootstrap: 3, studentBalanceThroughDate: 512 };
function cacheKey(...parts) {
  return parts.map((part) => text(part)).join("|");
}

function cloneDerivedValue(value, cacheName) {
  // buildFeeDetails emits flat records with scalar fields. Keep each row
  // independent without serializing the complete month's strings a second time.
  if (cacheName === "feeDetails") return value.map(row => ({ ...row }));
  return value == null ? value : structuredClone(value);
}

// Bootstrap is only read by sanitizeBootstrap, which constructs a fresh response
// for the authenticated user. Freeze the private snapshot once, including nested rows.
function freezeBootstrap(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeBootstrap(child);
  }
  return value;
}

function derivedCacheEntryCount() {
  return Object.values(derivedCaches).reduce((sum, cache) => sum + cache.size, 0);
}

function clearDerivedCache(reason = "") {
  salaryStore.invalidate();
  const count = derivedCacheEntryCount();
  for (const cache of Object.values(derivedCaches)) cache.clear();
  if (count && DERIVED_CACHE_DEBUG) {
    console.info(`[perf] derived cache cleared entries=${count}${reason ? ` reason=${reason}` : ""}`);
  }
}

function logDerivedTiming(label, elapsedMs, extra = "") {
  if (DERIVED_CACHE_LOG_ENABLED && (DERIVED_CACHE_DEBUG || elapsedMs >= DERIVED_CACHE_LOG_THRESHOLD_MS)) {
    console.info(`[perf] ${label} ${elapsedMs.toFixed(1)}ms${extra ? ` ${extra}` : ""}`);
  }
}

function cachedDerived(cacheName, key, label, build, decorate = (value) => value, select = (value) => value) {
  const cache = derivedCaches[cacheName];
  if (cache?.has(key)) {
    if (DERIVED_CACHE_DEBUG) console.info(`[perf] ${label} cache hit`);
    const selected = select(cache.get(key));
    return decorate(cacheName === "bootstrap" ? selected : cloneDerivedValue(selected, cacheName));
  }
  const started = performance.now();
  const value = build();
  const elapsed = performance.now() - started;
  if (cache) {
    if (cache.size >= (derivedCacheLimits[cacheName] || 24)) cache.delete(cache.keys().next().value);
    const copy = cloneDerivedValue(value, cacheName);
    cache.set(key, cacheName === "bootstrap" ? freezeBootstrap(copy) : copy);
  }
  logDerivedTiming(label, elapsed, "cache miss");
  return decorate(select(value));
}

function markFeeDetails(rows, monthKey) {
  if (Array.isArray(rows)) {
    Object.defineProperty(rows, "__feeDetailsMonthKey", {
      value: monthKey,
      configurable: true,
    });
  }
  return rows;
}

function isRealRechargeRecord(row) {
  return num(row?.cur_recharge) !== 0 || num(row?.cur_gift) !== 0;
}

const RECHARGE_CHANNELS = new Set(["wechat", "cash", "alipay", "other"]);
function normalizeRechargeChannel(channel, channelOther = "", { allowEmpty = false, defaultWechat = false } = {}) {
  const aliases = { 微信: "wechat", 现金: "cash", 支付宝: "alipay", 其他: "other" };
  const raw = text(channel);
  const value = aliases[raw] || raw.toLowerCase();
  const normalized = value || (defaultWechat ? "wechat" : "");
  if (!normalized && allowEmpty) return { channel: "", channel_other: "" };
  if (!RECHARGE_CHANNELS.has(normalized)) return { error: "来源/渠道只允许微信、现金、支付宝或其他" };
  const other = normalized === "other" ? text(channelOther) : "";
  if (normalized === "other" && !other) return { error: "选择其他来源/渠道时必须填写说明" };
  if (other.length > 100) return { error: "其他来源/渠道说明不能超过100个字符" };
  return { channel: normalized, channel_other: other };
}

function openingBalanceRows() {
  const profiles = new Map(all("SELECT name, grade, status FROM students").map((row) => [text(row.name), row]));
  const stagesByStudent = new Map();
  for (const stage of studentGradeStages()) {
    const name = text(stage.student_name);
    if (!stagesByStudent.has(name)) stagesByStudent.set(name, []);
    stagesByStudent.get(name).push(stage);
  }
  return all("SELECT * FROM student_opening_balances ORDER BY student_name").map((row) => {
    const profile = profiles.get(text(row.student_name)) || {};
    return {
      ...row,
      historical_grade: text(row.grade),
      grade: currentStudentGradeFromStages(stagesByStudent.get(text(row.student_name)) || [], profile.grade || row.grade),
      student_status: text(profile.status),
    };
  });
}

function openingBalanceMap() {
  return new Map(openingBalanceRows().map((row) => [row.student_name, {
    actual_balance: num(row.opening_actual_balance),
    gift_balance: num(row.opening_gift_balance),
    grade: text(row.grade),
    opening_balance_id: row.id,
  }]));
}

const OPENING_BALANCE_IMPORT_HEADERS = ["学生姓名", "年级", "期初实际余额", "期初赠送余额", "备注"];

const OPENING_BALANCE_HEADER_ALIASES = {
  student_name: new Set(["学生姓名", "姓名", "学生"]),
  grade: new Set(["年级"]),
  opening_actual_balance: new Set(["期初现金余额", "期初现金", "现金余额", "实际余额", "期初实际余额"]),
  opening_gift_balance: new Set(["期初赠送余额", "期初赠送", "赠送余额", "期初赠送学费", "赠送学费"]),
  notes: new Set(["备注", "说明"]),
};

function openingBalanceTemplateRows() {
  return [OPENING_BALANCE_IMPORT_HEADERS];
}

function openingBalanceExportRows() {
  return [
    OPENING_BALANCE_IMPORT_HEADERS,
    ...openingBalanceRows()
      .sort((a, b) => compareGradeName(a.grade, b.grade) || text(a.student_name).localeCompare(text(b.student_name), "zh-Hans-CN"))
      .map((row) => [
        row.student_name,
        row.grade || "",
        moneyRound(row.opening_actual_balance).toFixed(2),
        moneyRound(row.opening_gift_balance).toFixed(2),
        row.notes || "",
      ]),
  ];
}

function openingBalanceExportFilename() {
  return `黎明教育_学生期初余额_${exportTimestamp()}.xlsx`;
}

function normalizedOpeningBalanceHeader(value) {
  return text(value).replace(/\s+/g, "").replace(/[：:]/g, "");
}

function openingBalanceHeaderField(value) {
  const header = normalizedOpeningBalanceHeader(value);
  for (const [field, aliases] of Object.entries(OPENING_BALANCE_HEADER_ALIASES)) {
    if (aliases.has(header)) return field;
  }
  return "";
}

function readOpeningBalanceImportSheet(buffer) {
  const entries = unzipXlsx(buffer);
  const sheets = workbookSheets(entries).filter((sheet) => sheet.state !== "hidden" && sheet.state !== "veryHidden");
  const preferredNames = new Set(["期初余额", "期初余额导入模板"]);
  const preferred = sheets.filter((sheet) => preferredNames.has(sheet.name));
  const candidates = [...preferred, ...sheets.filter((sheet) => !preferredNames.has(sheet.name))];
  for (const sheetInfo of candidates) {
    const sheet = readXlsxSheetRows(buffer, sheetInfo.name);
    if (sheet.rows.some((row) => row.values.some((value) => text(value)))) return sheet;
  }
  return candidates[0] ? readXlsxSheetRows(buffer, candidates[0].name) : { sheet_name: "", rows: [] };
}

function openingBalanceImportHeader(rows) {
  for (const row of rows.slice(0, 20)) {
    const columns = {};
    for (const [index, value] of row.values.entries()) {
      const field = openingBalanceHeaderField(value);
      if (field && columns[field] == null) columns[field] = index;
    }
    if (columns.student_name != null
      && (columns.opening_actual_balance != null || columns.opening_gift_balance != null)) {
      return { source_row: row.source_row, columns };
    }
  }
  return null;
}

function parseOpeningBalanceImportAmount(value) {
  if (value == null || (typeof value === "string" && value.trim() === "")) return { ok: true, value: 0 };
  if (typeof value === "number") return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  const raw = text(value).replace(/[,\s￥¥]/g, "");
  if (!raw) return { ok: true, value: 0 };
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? { ok: true, value: parsed } : { ok: false };
}

function openingBalanceImportCell(row, columns, field) {
  const index = columns[field];
  return index == null ? "" : row.values[index];
}

function importOpeningBalancesFromWorkbook(buffer) {
  const sheet = readOpeningBalanceImportSheet(buffer);
  const header = openingBalanceImportHeader(sheet.rows);
  if (!header) {
    return {
      ok: false,
      sheet_name: sheet.sheet_name,
      imported: 0,
      skipped: 0,
      failed: 1,
      details: [{ row: 0, status: "failed", message: "未找到期初余额表头，请使用学生姓名、期初实际余额、期初赠送余额等列" }],
    };
  }

  const profiles = new Map(all("SELECT name, grade FROM students").map((row) => [text(row.name), row]));
  const existingNames = new Set(all("SELECT student_name FROM student_opening_balances")
    .map((row) => text(row.student_name))
    .filter(Boolean));
  const seenNames = new Set();
  const details = [];
  let imported = 0;
  let skipped = 0;
  let failed = 0;
  const insert = db.prepare(`
    INSERT INTO student_opening_balances(
      student_name, grade, opening_actual_balance, opening_gift_balance, notes
    )
    VALUES (?, ?, ?, ?, ?)
  `);

  withTransaction(() => {
    for (const row of sheet.rows.filter((item) => item.source_row > header.source_row)) {
      if (!row.values.some((value) => text(value))) continue;
      const studentName = text(openingBalanceImportCell(row, header.columns, "student_name"));
      if (!studentName) {
        failed += 1;
        details.push({ row: row.source_row, status: "failed", message: "学生姓名为空" });
        continue;
      }
      if (seenNames.has(studentName)) {
        skipped += 1;
        details.push({ row: row.source_row, student_name: studentName, status: "skipped", message: "Excel 内重复学生，已跳过" });
        continue;
      }
      seenNames.add(studentName);

      const actual = parseOpeningBalanceImportAmount(openingBalanceImportCell(row, header.columns, "opening_actual_balance"));
      const gift = parseOpeningBalanceImportAmount(openingBalanceImportCell(row, header.columns, "opening_gift_balance"));
      if (!actual.ok || !gift.ok) {
        failed += 1;
        details.push({ row: row.source_row, student_name: studentName, status: "failed", message: "金额格式错误" });
        continue;
      }
      if (gift.value < 0) {
        failed += 1;
        details.push({ row: row.source_row, student_name: studentName, status: "failed", message: "期初赠送余额不能为负数" });
        continue;
      }
      if (actual.value < 0 && gift.value > 0) {
        failed += 1;
        details.push({ row: row.source_row, student_name: studentName, status: "failed", message: "期初现金欠费与赠送余额不能同时存在" });
        continue;
      }
      if (actual.value === 0 && gift.value === 0) {
        skipped += 1;
        details.push({ row: row.source_row, student_name: studentName, status: "skipped", message: "现金和赠送均为 0，跳过" });
        continue;
      }
      if (existingNames.has(studentName)) {
        skipped += 1;
        details.push({ row: row.source_row, student_name: studentName, status: "skipped", message: "该学生已存在期初余额，请直接编辑原记录。" });
        continue;
      }

      const profile = profiles.get(studentName);
      const grade = text(openingBalanceImportCell(row, header.columns, "grade")) || text(profile?.grade);
      const notes = text(openingBalanceImportCell(row, header.columns, "notes"));
      insert.run(studentName, grade, actual.value, gift.value, notes);
      existingNames.add(studentName);
      imported += 1;
      details.push({ row: row.source_row, student_name: studentName, status: "imported", message: "导入成功" });
    }
  });

  return { ok: true, sheet_name: sheet.sheet_name, imported, skipped, failed, details };
}

async function importOpeningBalancesFromUpload(req) {
  const raw = await spawnSafeReadRaw(req);
  const parts = parseMultipart(req, raw);
  const file = parts.file || parts.xlsx || Object.values(parts).find((part) => part.filename);
  if (!file || !file.content?.length) throw new Error("请先选择 xlsx 文件");
  if (file.filename && !file.filename.toLowerCase().endsWith(".xlsx")) throw new Error("仅支持 .xlsx 文件");
  return { ...importOpeningBalancesFromWorkbook(file.content), filename: path.basename(text(file.filename) || "期初余额.xlsx") };
}

function all(sql, params = []) {
  return db.prepare(sql).all(...params);
}

function get(sql, params = []) {
  return db.prepare(sql).get(...params);
}

function passwordHash(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(String(password || ""), salt, 120000, 32, "sha256").toString("hex");
  return `pbkdf2$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const [method, salt, hash] = String(stored || "").split("$");
  if (method !== "pbkdf2" || !salt || !hash) return false;
  const actual = passwordHash(password, salt).split("$")[2];
  if (actual.length !== hash.length) return false;
  return crypto.timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(hash, "hex"));
}

function seedDefaultUsers() {
  const count = db.prepare("SELECT COUNT(*) AS count FROM users").get().count;
  if (count) return;
  const defaults = [
    ["boss", "Qing", "owner"],
    ["admin", "管理员", "owner"],
    ["jiaowu", "教务", "academic"],
    ["teacher", "老师", "teacher"],
  ];
  const stmt = db.prepare(`
    INSERT INTO users(username, display_name, role, password_hash)
    VALUES (?, ?, ?, ?)
  `);
  for (const [username, displayName, role] of defaults) {
    stmt.run(username, displayName, role, passwordHash("123456"));
  }
}

function canonicalRole(role) {
  const raw = text(role || "teacher");
  const key = raw.toLowerCase();
  return ROLE_ALIASES.get(raw) || ROLE_ALIASES.get(key) || raw;
}

function isSuperRole(role) {
  return canonicalRole(role) === "owner";
}

function permissionKeySet() {
  return new Set([...PAGE_PERMISSION_KEYS, "feeDetails"]); // Legacy persisted financial permission; no page entry.
}

function normalizePermissionKeys(keys) {
  const allowed = permissionKeySet();
  return [...new Set(require("./domain/tuoguan_permissions").expand(Array.isArray(keys) ? keys : [])
    .map(text)
    .filter((key) => allowed.has(key)))];
}

function firstAccessibleViewFor(role, permissions) {
  const allowed = new Set(normalizePermissionKeys(permissions));
  const canonical = canonicalRole(role);
  const preferred =
    canonical === "teacher"
      ? ["lessons", "teacherDetail", "teacherSalary", "weekMatrix"]
      : canonical === "owner" || canonical === "academic"
        ? ["dashboard"]
        : canonical === "helper" || canonical === "assistant"
          ? ["lessons", "studentQuery", "dashboard", "weekMatrix", "appearance"]
          : [];
  return [...preferred, ...FIRST_ACCESSIBLE_VIEW_ORDER].find((key) => allowed.has(key)) || "";
}

function seedDefaultRolesAndPermissions() {
  require("./domain/tuoguan_permissions").migrate(db);
  const roleStmt = db.prepare(`
    INSERT INTO roles(code, name, description, is_system, readonly)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      name = CASE WHEN roles.is_system = 1 THEN excluded.name ELSE roles.name END,
      description = CASE WHEN roles.is_system = 1 THEN excluded.description ELSE roles.description END,
      is_system = 1,
      updated_at = CURRENT_TIMESTAMP
  `);
  for (const role of SYSTEM_ROLE_DEFS) {
    roleStmt.run(role.code, role.name, role.description, role.is_system, Number(role.readonly) ? 1 : 0);
  }

  const permissionStmt = db.prepare(`
    INSERT INTO role_permissions(role_code, permission_key, enabled)
    VALUES (?, ?, 1)
    ON CONFLICT(role_code, permission_key)
    DO UPDATE SET enabled = 1, updated_at = CURRENT_TIMESTAMP
  `);
  const defaultsMigrationKey = "role_defaults_five_roles_v1";
  const defaultsMigrated = text(get("SELECT value FROM settings WHERE key = ?", [defaultsMigrationKey])?.value) === "1";
  for (const role of SYSTEM_ROLE_DEFS) {
    const enabledKeys = normalizePermissionKeys(
      all("SELECT permission_key FROM role_permissions WHERE role_code = ? AND enabled = 1", [role.code])
        .map((row) => row.permission_key),
    );
    if (enabledKeys.length) continue;
    const defaultKeys = DEFAULT_ROLE_PERMISSIONS[role.code] || [];
    for (const key of defaultKeys) permissionStmt.run(role.code, key);
    if (defaultKeys.length) {
      console.warn(
        `[permissions][self-heal] role=${role.code} restored=${defaultKeys.length} reason=no-enabled-valid-permissions`,
      );
    }
  }
  if (!defaultsMigrated) {
    db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = '1'
    `).run(defaultsMigrationKey);
  }
  const teacherScopeMigrationKey = "role_teacher_scope_lessons_detail_v2";
  const teacherScopeMigrated = text(get("SELECT value FROM settings WHERE key = ?", [teacherScopeMigrationKey])?.value) === "1";
  if (!teacherScopeMigrated) {
    const teacherKeys = normalizePermissionKeys(
      all("SELECT permission_key FROM role_permissions WHERE role_code = 'teacher' AND enabled = 1")
        .map((row) => row.permission_key),
    );
    if (!teacherKeys.length) {
      for (const key of DEFAULT_ROLE_PERMISSIONS.teacher || []) permissionStmt.run("teacher", key);
    }
    db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = '1'
    `).run(teacherScopeMigrationKey);
  }
  const teacherProfilesMigrationKey = "role_teacher_scope_profiles_v3";
  const teacherProfilesMigrated = text(get("SELECT value FROM settings WHERE key = ?", [teacherProfilesMigrationKey])?.value) === "1";
  if (!teacherProfilesMigrated) {
    const teacherKeys = normalizePermissionKeys(
      all("SELECT permission_key FROM role_permissions WHERE role_code = 'teacher' AND enabled = 1")
        .map((row) => row.permission_key),
    );
    if (!teacherKeys.length) {
      for (const key of DEFAULT_ROLE_PERMISSIONS.teacher || []) permissionStmt.run("teacher", key);
    }
    db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = '1'
    `).run(teacherProfilesMigrationKey);
  }
  const travelFeesPermissionKey = "role_teacher_travel_fees_permission_v1";
  const travelFeesPermissionMigrated = text(get("SELECT value FROM settings WHERE key = ?", [travelFeesPermissionKey])?.value) === "1";
  if (!travelFeesPermissionMigrated) {
    for (const roleCode of ["academic"]) {
      permissionStmt.run(roleCode, "teacherTravelFees");
    }
    db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = '1'
    `).run(travelFeesPermissionKey);
  }
  const classGroupsPermissionKey = "role_class_groups_permission_v1";
  const classGroupsPermissionMigrated = text(get("SELECT value FROM settings WHERE key = ?", [classGroupsPermissionKey])?.value) === "1";
  if (!classGroupsPermissionMigrated) {
    for (const roleCode of ["academic"]) {
      permissionStmt.run(roleCode, "classGroups");
    }
    db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = '1'
    `).run(classGroupsPermissionKey);
  }
  const removeWeekPermissionKey = "role_remove_week_permission_v1";
  const removeWeekPermissionMigrated = text(get("SELECT value FROM settings WHERE key = ?", [removeWeekPermissionKey])?.value) === "1";
  if (!removeWeekPermissionMigrated) {
    db.prepare("DELETE FROM role_permissions WHERE permission_key = 'week'").run();
    db.prepare("DELETE FROM user_page_permissions WHERE permission_key = 'week'").run();
    db.prepare("DELETE FROM role_filter_presets WHERE view_key = 'week'").run();
    db.prepare("DELETE FROM user_filter_presets WHERE view_key = 'week'").run();
    db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, '1')
      ON CONFLICT(key) DO UPDATE SET value = '1'
    `).run(removeWeekPermissionKey);
  }
}

function roleLabels() {
  return Object.fromEntries(SYSTEM_ROLE_DEFS.map((role) => [role.code, role.name]));
}

function roleLabel(role) {
  const labels = roleLabels();
  const canonical = canonicalRole(role);
  return labels[canonical] || labels[role] || text(role);
}

function roleRows() {
  if (!tableExists("roles")) {
    return SYSTEM_ROLE_DEFS.map((role, index) => ({ id: index + 1, ...role }));
  }
  const placeholders = SYSTEM_ROLE_CODES.map(() => "?").join(",");
  return all(`
    SELECT *
    FROM roles
    WHERE code IN (${placeholders})
    ORDER BY CASE code
      WHEN 'owner' THEN 0
      WHEN 'academic' THEN 1
      WHEN 'helper' THEN 2
      WHEN 'assistant' THEN 3
      WHEN 'teacher' THEN 4
      ELSE 20
    END, name, code
  `, SYSTEM_ROLE_CODES);
}

function defaultRoleReadonly(role) {
  const code = canonicalRole(role);
  const def = SYSTEM_ROLE_DEFS.find((item) => item.code === code);
  return def ? Number(def.readonly) === 1 : true;
}

function roleReadonly(role) {
  const code = canonicalRole(role);
  if (isSuperRole(code)) return false;
  if (tableExists("roles")) {
    const row = get("SELECT readonly FROM roles WHERE code = ?", [code]);
    if (row) return Number(row.readonly) === 1;
  }
  return defaultRoleReadonly(code);
}

function roleExists(role) {
  const code = canonicalRole(role);
  return SYSTEM_ROLE_CODES.includes(code);
}

function rolePermissionKeys(role) {
  const code = canonicalRole(role);
  if (isSuperRole(code)) return [...PAGE_PERMISSION_KEYS];
  if (tableExists("role_permissions")) {
    const rows = all(`
      SELECT permission_key
      FROM role_permissions
      WHERE role_code = ? AND enabled = 1
      ORDER BY permission_key
    `, [code]).map((row) => row.permission_key);
    if (rows.length || tableExists("roles")) return normalizePermissionKeys(rows);
  }
  return normalizePermissionKeys(DEFAULT_ROLE_PERMISSIONS[code] || []);
}

function normalizeReadonlyOverride(value) {
  if (value === "" || value == null || value === "inherit") return null;
  return Number(value) === 1 || ["1", "true", "yes", "是", "只读"].includes(text(value).toLowerCase()) ? 1 : 0;
}

function userReadonly(row = {}) {
  const role = canonicalRole(row.role);
  if (isSuperRole(role)) return false;
  if (row.readonly_override !== undefined && row.readonly_override !== null && text(row.readonly_override) !== "") {
    return Number(row.readonly_override) === 1;
  }
  return roleReadonly(role);
}

function userPermissionKeys(row = {}) {
  const role = canonicalRole(row.role);
  if (isSuperRole(role)) return [...PAGE_PERMISSION_KEYS];
  if (Number(row.permission_override_enabled || 0) === 1 && row.id && tableExists("user_page_permissions")) {
    const rows = all(`
      SELECT permission_key
      FROM user_page_permissions
      WHERE user_id = ? AND enabled = 1
      ORDER BY permission_key
    `, [Number(row.id)]).map((item) => item.permission_key);
    const overrideKeys = normalizePermissionKeys(rows);
    if (overrideKeys.length) return overrideKeys;
    return rolePermissionKeys(role);
  }
  return rolePermissionKeys(role);
}

function rolePermissionMap() {
  return Object.fromEntries(roleRows().map((role) => [role.code, rolePermissionKeys(role.code)]));
}

function roleHasPermission(role, permissionKey) {
  return rolePermissionKeys(role).includes(permissionKey);
}

function roleHasAnyPermission(role, keys = []) {
  const granted = new Set(rolePermissionKeys(role));
  return keys.some((key) => granted.has(key));
}

function roleCanAreaByPermissions(role, area) {
  return roleHasAnyPermission(role, AREA_PERMISSION_KEYS[area] || []);
}

function userHasAnyPermission(user, keys = []) {
  const granted = new Set(Array.isArray(user?.permissions) ? user.permissions : userPermissionKeys(user || {}));
  return keys.some((key) => granted.has(key));
}

function canManageDataCenter(user) {
  return Boolean(user) && (isSuperRole(user.role) || userHasAnyPermission(user, ["audit"]));
}

function canViewDataPreflight(user) {
  return canManageDataCenter(user);
}

function userCanAreaByPermissions(user, area) {
  return userHasAnyPermission(user, AREA_PERMISSION_KEYS[area] || []);
}

function manageableRoles(actor) {
  const rows = roleRows();
  if (isSuperRole(actor?.role)) return rows;
  if (canonicalRole(actor?.role) === "academic") return rows.filter((role) => role.code === "teacher");
  return [];
}

function roleCodeValid(code) {
  return /^[a-z][a-z0-9_-]{1,31}$/.test(text(code));
}

function roleUsageCount(code) {
  const canonical = canonicalRole(code);
  const aliases = {
    owner: ["owner", "boss", "admin"],
    academic: ["academic", "jiaowu"],
    helper: ["helper", "finance"],
  }[canonical] || [canonical];
  const placeholders = aliases.map(() => "?").join(",");
  return num(get(`SELECT COUNT(*) AS count FROM users WHERE role IN (${placeholders}) AND status <> 'deleted'`, aliases)?.count);
}

function saveRolePermissions(code, permissions) {
  const roleCode = canonicalRole(code);
  const keys = isSuperRole(roleCode) ? PAGE_PERMISSION_KEYS : normalizePermissionKeys(permissions);
  const insert = db.prepare(`
    INSERT INTO role_permissions(role_code, permission_key, enabled, updated_at)
    VALUES (?, ?, 1, CURRENT_TIMESTAMP)
    ON CONFLICT(role_code, permission_key) DO UPDATE SET enabled = 1, updated_at = CURRENT_TIMESTAMP
  `);
  withTransaction(() => {
    db.prepare("DELETE FROM role_permissions WHERE role_code = ?").run(roleCode);
    for (const key of keys) insert.run(roleCode, key);
  });
  return keys;
}

function createRole(body) {
  return { error: "当前系统仅维护老板、教务、小助手、助教、老师五类内置角色", status: 400 };
}

function updateRole(code, body) {
  const roleCode = canonicalRole(code);
  const current = get("SELECT * FROM roles WHERE code = ?", [roleCode]);
  if (!current) return { error: "角色不存在", status: 404 };
  const payload = {
    name: Number(current.is_system) ? current.name : (text(body.name) || current.name),
    description: Object.prototype.hasOwnProperty.call(body, "description") ? text(body.description) : current.description,
    readonly: Object.prototype.hasOwnProperty.call(body, "readonly")
      ? (["1", "true", "yes", "是", "只读"].includes(text(body.readonly).toLowerCase()) || Number(body.readonly) === 1 ? 1 : 0)
      : Number(current.readonly || 0),
  };
  if (isSuperRole(roleCode)) payload.readonly = 0;
  db.prepare(`
    UPDATE roles
    SET name = ?, description = ?, readonly = ?, updated_at = CURRENT_TIMESTAMP
    WHERE code = ?
  `).run(payload.name, payload.description, payload.readonly, roleCode);
  const permissions = Object.prototype.hasOwnProperty.call(body, "permissions")
    ? saveRolePermissions(roleCode, body.permissions)
    : rolePermissionKeys(roleCode);
  const filterPresets = Object.prototype.hasOwnProperty.call(body, "filter_presets")
    ? setRoleFilterPresets(roleCode, body.filter_presets)
    : roleFilterPresets(roleCode);
  return {
    ...get("SELECT * FROM roles WHERE code = ?", [roleCode]),
    permissions,
    filter_presets: filterPresets,
  };
}

function deleteRole(code) {
  const roleCode = canonicalRole(code);
  const current = get("SELECT * FROM roles WHERE code = ?", [roleCode]);
  if (!current) return { error: "角色不存在", status: 404 };
  if (Number(current.is_system)) return { error: "系统内置角色不能删除", status: 400 };
  if (roleUsageCount(roleCode) > 0) return { error: "该角色下仍有关联账号，不能删除", status: 409 };
  withTransaction(() => {
    db.prepare("DELETE FROM role_permissions WHERE role_code = ?").run(roleCode);
    db.prepare("DELETE FROM role_filter_presets WHERE role_code = ?").run(roleCode);
    db.prepare("DELETE FROM roles WHERE code = ?").run(roleCode);
  });
  return { ok: true, deleted: true, role: current };
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function optionalNumber(value) {
  if (value == null || (typeof value === "string" && value.trim() === "")) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function moneyRound(value) {
  return Math.round((num(value) + Number.EPSILON) * 100) / 100;
}

function text(value) {
  return value == null ? "" : String(value).trim();
}

function isValidTeacherName(value) {
  const name = text(value);
  if (!name) return false;
  const compact = name.replace(/\s+/g, "");
  if (!compact || /^[?？�]+$/u.test(compact)) return false;
  if (compact.includes("\uFFFD") || /[\u0000-\u001F\u007F]/u.test(compact)) return false;
  if (/[,，、;；]/u.test(compact)) return false;
  return true;
}

function teacherNameError(value, { required = false } = {}) {
  const name = text(value);
  if (!name) return required ? "老师姓名不能为空" : "";
  return isValidTeacherName(name) ? "" : "老师姓名不能是拼接姓名、纯问号或明显乱码";
}

function validMonthKey(value) {
  return /^\d{4}-\d{2}-01$/.test(text(value));
}

function monthKeyFromDate(value) {
  const raw = text(value);
  const match = raw.match(/^(\d{4})-(\d{2})-\d{2}$/);
  if (!match) return "";
  return `${match[1]}-${match[2]}-01`;
}

function monthKeyFromFilename(filename) {
  const match = text(filename).match(/(\d{4})年(\d{1,2})月/);
  if (!match) return "";
  return `${match[1]}-${match[2].padStart(2, "0")}-01`;
}

function splitStudents(value) {
  return splitStoredStudents(value);
}

function weekdayCn(dateValue) {
  if (!dateValue) return "";
  const date = new Date(`${dateValue}T00:00:00`);
  if (Number.isNaN(date.getTime())) return "";
  return ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][date.getDay()];
}

function courseStatusValues() {
  return CourseStatus.candidates(historicalCourseStatusValues());
}

function historicalCourseStatusValues() {
  return mergeLookupValues([...STATUS, "未缴费"], "custom_course_statuses");
}

function deriveStatus(row = {}, knownStatuses = null) {
  const current = text(row.status);
  // Historical financial interpretation is independent of selectable UI candidates.
  // These values are always present, independently of custom candidates.
  if (!knownStatuses && (STATUS.includes(current) || current === "未缴费")) return current;
  if (current) {
    const statuses = knownStatuses || historicalCourseStatusValues();
    if (statuses instanceof Set ? statuses.has(current) : statuses.includes(current)) return current;
  }
  if (row.lesson_status === "试课") return "试课";
  if (row.lesson_status === "考试") return "考试";
  if (row.lesson_status === "上课（未缴费）") return "未缴费";
  if (row.lesson_status === "请假" || row.course_status === "请假") return "请假";
  if (row.course_status === "已上") return "已上";
  return "待上";
}

function gradeRank(grade) {
  const index = GRADE_ORDER.indexOf(text(grade));
  return index === -1 ? GRADE_ORDER.length : index;
}

function compareGradeName(a, b) {
  return gradeRank(a) - gradeRank(b) || text(a).localeCompare(text(b), "zh-Hans-CN");
}

function legacyStatusFields(statusValue) {
  const status = historicalCourseStatusValues().includes(text(statusValue)) ? text(statusValue) : "待上";
  if (status === "试课") return { lesson_status: "试课", course_status: "未上" };
  if (status === "考试") return { lesson_status: "考试", course_status: "未上" };
  if (status === "未缴费") return { lesson_status: "上课（未缴费）", course_status: "已上" };
  if (status === "请假") return { lesson_status: "请假", course_status: "请假" };
  if (status === "已上") return { lesson_status: "上课", course_status: "已上" };
  return { lesson_status: "上课", course_status: "未上" };
}

function isEffective(row) {
  const status = deriveStatus(row);
  return status === "已上" || status === "未缴费";
}

function isCompletedLesson(row) {
  return deriveStatus(row) === "已上";
}

function effectiveTeacherSalary(row) {
  return isCompletedLesson(row) ? num(row.teacher_payroll_amount ?? row.teacher_salary) : 0;
}

function isUnpaid(row) {
  return deriveStatus(row) === "未缴费";
}

function xmlDecode(value) {
  return String(value || "")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function xmlAttr(tag, name) {
  const match = String(tag || "").match(new RegExp(`${name}="([^"]*)"`, "i"));
  return match ? xmlDecode(match[1]) : "";
}

function unzipXlsx(buffer) {
  const sig = 0x06054b50;
  let eocd = -1;
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 66000); index -= 1) {
    if (buffer.readUInt32LE(index) === sig) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是有效的 xlsx 文件：未找到 ZIP 目录");
  const total = buffer.readUInt16LE(eocd + 10);
  const centralOffset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  let cursor = centralOffset;
  for (let i = 0; i < total; i += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) throw new Error("xlsx ZIP 目录损坏");
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`xlsx ZIP 条目损坏：${name}`);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8) data = zlib.inflateRawSync(compressed);
    else throw new Error(`xlsx 使用了暂不支持的压缩方式：${method}`);
    entries.set(name.replaceAll("\\", "/"), data);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[\s\S]*?<\/si>/g)].map(([item]) => (
    [...item.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map((match) => xmlDecode(match[1]))
      .join("")
  ));
}

function relationshipTarget(baseDir, target) {
  if (!target) return "";
  if (target.startsWith("/")) return target.slice(1);
  return path.posix.normalize(path.posix.join(baseDir, target));
}

function workbookSheets(entries) {
  const workbookXml = entries.get("xl/workbook.xml")?.toString("utf8");
  const relsXml = entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8");
  if (!workbookXml || !relsXml) throw new Error("xlsx 缺少 workbook.xml");
  const rels = new Map();
  for (const [, tag] of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = xmlAttr(tag, "Id");
    const target = relationshipTarget("xl", xmlAttr(tag, "Target"));
    if (id && target) rels.set(id, target);
  }
  return [...workbookXml.matchAll(/<sheet\b([^>]*)\/?>/g)].map(([, tag]) => {
    const name = xmlAttr(tag, "name");
    const relId = xmlAttr(tag, "r:id") || xmlAttr(tag, "id");
    const state = xmlAttr(tag, "state") || "visible";
    return { name, path: rels.get(relId) || "", state };
  });
}

function excelSerialDate(value) {
  const serial = Number(value);
  if (!Number.isFinite(serial)) return "";
  const date = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000);
  return date.toISOString().slice(0, 10);
}

function isoDateValue(value) {
  if (value == null || value === "") return "";
  if (typeof value === "number") return excelSerialDate(value);
  const raw = text(value);
  const match = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (match) return `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  return raw;
}

function cellColumnIndex(ref) {
  const letters = String(ref || "").match(/[A-Z]+/i)?.[0] || "";
  let index = 0;
  for (const char of letters.toUpperCase()) index = index * 26 + char.charCodeAt(0) - 64;
  return index - 1;
}

function cellValue(cellTag, cellXml, sharedStrings) {
  const type = xmlAttr(cellTag, "t");
  if (type === "inlineStr") {
    return [...cellXml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((match) => xmlDecode(match[1])).join("");
  }
  const raw = xmlDecode(cellXml.match(/<v>([\s\S]*?)<\/v>/)?.[1] || "");
  if (type === "s") return sharedStrings[Number(raw)] || "";
  if (type === "str") return raw;
  if (raw !== "" && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

function xlsxTotalRow(values, rowIndex, monthKey, includeTeacherSalary = false) {
  const row = {
    source_row: rowIndex,
    teacher_name: text(values[0]),
    date: isoDateValue(values[1]),
    lesson_status: text(values[2]),
    time_slot: text(values[4]),
    classroom: text(values[5]),
    grade: text(values[6]),
    subject: text(values[7]),
    student_names: text(values[8]),
    notes: text(values[9]),
    course_status: text(values[10]),
  };
  if (includeTeacherSalary) {
    row.teacher_salary = optionalNumber(values[11]);
    row.teacher_salary_present = row.teacher_salary !== null;
  }
  return row;
}

function xlsxLessonHasCandidateData(row) {
  return [
    "teacher_name", "date", "lesson_status", "time_slot", "classroom",
    "grade", "subject", "student_names", "notes", "course_status",
  ].some((field) => text(row[field]))
    || num(row.teacher_salary) !== 0;
}

function validXlsxLessonTime(value) {
  const slot = text(value);
  if (!slot || slot === "0" || slot === "0:00") return false;
  return !!normalizeTimeSlot(slot);
}

function xlsxLessonSkipReasons(row) {
  const reasons = [];
  if (!row.date) reasons.push("missing-date");
  if (!text(row.student_names)) reasons.push("missing-student");
  if (!text(row.teacher_name)) reasons.push("missing-teacher");
  else if (!isValidTeacherName(row.teacher_name)) reasons.push("invalid-teacher");
  if (!text(row.time_slot)) reasons.push("missing-time");
  else if (!validXlsxLessonTime(row.time_slot)) reasons.push("invalid-time-format");
  return reasons;
}

function finalizeXlsxLessonRow(row, monthKey) {
  row.lesson_status ||= "上课";
  row.course_status ||= "未上";
  row.time_slot = normalizeTimeSlot(row.time_slot) || text(row.time_slot);
  row.student_names = normalizedStudents(row.student_names);
  row.student_count = splitStudents(row.student_names).length;
  row.month_key = monthKeyFromDate(row.date) || monthKey;
  row.status = deriveStatus(row);
  return row;
}

function xlsxDebugCellSummary(cells) {
  return cells
    .filter((cell) => cell.value !== "" || cell.formula)
    .map((cell) => `${cell.address}=${text(cell.value) || (cell.formula ? `formula:${cell.formula}` : "")}`)
    .join(";");
}

function readXlsxTotalSheet(buffer, monthKey, options = {}) {
  const entries = unzipXlsx(buffer);
  const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8"));
  const sheets = workbookSheets(entries);
  const month = Number(monthKey.slice(5, 7));
  const preferred = `${month}月总表`;
  const sheet = sheets.find((item) => item.name === preferred);
  if (!sheet) {
    const found = sheets.map((item) => item.name).filter(Boolean).join("、") || "无";
    throw new Error(`当前选择 ${monthKey.slice(0, 7)}，但文件中未找到「${preferred}」。已找到：${found}`);
  }
  const sheetXmlText = entries.get(sheet.path)?.toString("utf8");
  if (!sheetXmlText) throw new Error(`xlsx 缺少工作表内容：${sheet.name}`);
  const rows = [];
  const skippedRows = [];
  let rawCandidateRows = 0;
  for (const [, rowTag, rowXml] of sheetXmlText.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowIndex = Number(xmlAttr(rowTag, "r"));
    if (!rowIndex || rowIndex < 3) continue;
    const values = [];
    const cells = [];
    const normalizedRowXml = rowXml.replace(/<c\b([^>]*)\/>/g, "<c$1></c>");
    for (const [, cellTag, cellXml] of normalizedRowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const ref = xmlAttr(cellTag, "r");
      const column = cellColumnIndex(ref);
      if (column < 0) continue;
      const value = cellValue(cellTag, cellXml, sharedStrings);
      values[column] = value;
      const formula = xmlDecode(cellXml.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)?.[1] || "");
      if (value !== "" || formula) cells.push({ address: ref, value, formula });
    }
    const row = xlsxTotalRow(values, rowIndex, monthKey, true);
    if (!xlsxLessonHasCandidateData(row)) continue;
    rawCandidateRows += 1;
    const skipReasons = xlsxLessonSkipReasons(row);
    if (skipReasons.length) {
      skippedRows.push({
        source_row: rowIndex,
        cells: xlsxDebugCellSummary(cells),
        reason: skipReasons.join("|"),
      });
      continue;
    }
    rows.push(finalizeXlsxLessonRow(row, monthKey));
  }
  if (options.log) {
    console.info(`[xlsx audit][lessons] month=${monthKey.slice(0, 7)} rawCandidateRows=${rawCandidateRows} validLessonRows=${rows.length} skippedRows=${skippedRows.length}`);
    for (const skipped of skippedRows) {
      console.info(`[xlsx audit][lessons][skip] sheet=${sheet.name} row=${skipped.source_row} cells=${skipped.cells} reason=${skipped.reason}`);
    }
  }
  return { sheet_name: sheet.name, rows, raw_candidate_rows: rawCandidateRows, skipped_rows: skippedRows };
}

function readXlsxSheetRows(buffer, sheetName) {
  const entries = unzipXlsx(buffer);
  const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8"));
  const sheets = workbookSheets(entries);
  const sheet = sheets.find((item) => item.name === sheetName);
  if (!sheet) return { sheet_name: sheetName, rows: [] };
  const sheetXmlText = entries.get(sheet.path)?.toString("utf8");
  if (!sheetXmlText) throw new Error(`xlsx 缺少工作表内容：${sheet.name}`);
  const rows = [];
  for (const [, rowTag, rowXml] of sheetXmlText.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const sourceRow = Number(xmlAttr(rowTag, "r"));
    if (!sourceRow) continue;
    const values = [];
    const normalizedRowXml = rowXml.replace(/<c\b([^>]*)\/>/g, "<c$1></c>");
    for (const [, cellTag, cellXml] of normalizedRowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const column = cellColumnIndex(xmlAttr(cellTag, "r"));
      if (column >= 0) values[column] = cellValue(cellTag, cellXml, sharedStrings);
    }
    rows.push({ source_row: sourceRow, values });
  }
  return { sheet_name: sheet.name, rows };
}

function readXlsxSheetRowsDetailed(buffer, sheetName) {
  const entries = unzipXlsx(buffer);
  const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8"));
  const sheets = workbookSheets(entries);
  const sheet = sheets.find((item) => item.name === sheetName);
  if (!sheet) return { sheet_name: sheetName, sheet_state: "", sheet_path: "", dimension: "", merge_cells: [], rows: [] };
  const sheetXmlText = entries.get(sheet.path)?.toString("utf8");
  if (!sheetXmlText) throw new Error(`xlsx 缺少工作表内容：${sheet.name}`);
  const dimension = sheetXmlText.match(/<dimension\b[^>]*ref="([^"]+)"/)?.[1] || "";
  const mergeCells = [...sheetXmlText.matchAll(/<mergeCell\b[^>]*ref="([^"]+)"/g)].map((match) => match[1]);
  const rows = [];
  for (const [, rowTag, rowXml] of sheetXmlText.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const sourceRow = Number(xmlAttr(rowTag, "r"));
    if (!sourceRow) continue;
    const values = [];
    const cells = [];
    const normalizedRowXml = rowXml.replace(/<c\b([^>]*)\/>/g, "<c$1></c>");
    for (const [, cellTag, cellXml] of normalizedRowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const ref = xmlAttr(cellTag, "r");
      const column = cellColumnIndex(ref);
      if (column < 0) continue;
      const value = cellValue(cellTag, cellXml, sharedStrings);
      values[column] = value;
      const formula = xmlDecode(cellXml.match(/<f\b[^>]*>([\s\S]*?)<\/f>/)?.[1] || "");
      const rawValue = xmlDecode(cellXml.match(/<v>([\s\S]*?)<\/v>/)?.[1] || "");
      if (value !== "" || formula || rawValue !== "") {
        cells.push({
          column,
          address: ref,
          type: xmlAttr(cellTag, "t"),
          style: xmlAttr(cellTag, "s"),
          formula,
          raw_value: rawValue,
          value,
        });
      }
    }
    rows.push({
      source_row: sourceRow,
      hidden: xmlAttr(rowTag, "hidden") === "1" || xmlAttr(rowTag, "hidden") === "true",
      values,
      cells,
    });
  }
  return {
    sheet_name: sheet.name,
    sheet_state: sheet.state || "visible",
    sheet_path: sheet.path,
    dimension,
    merge_cells: mergeCells,
    rows,
  };
}

function readXlsxTotalRowsForImport(buffer, monthKey) {
  const entries = unzipXlsx(buffer);
  const sharedStrings = parseSharedStrings(entries.get("xl/sharedStrings.xml")?.toString("utf8"));
  const sheets = workbookSheets(entries);
  const preferred = `${Number(monthKey.slice(5, 7))}月总表`;
  const sheet = sheets.find((item) => item.name === preferred)
    || sheets.find((item) => /^\d{1,2}月总表$/.test(item.name));
  if (!sheet) {
    const found = sheets.map((item) => item.name).filter(Boolean).join("、") || "无";
    throw new Error(`未找到月度总表。当前选择 ${monthKey.slice(0, 7)}，已找到：${found}`);
  }
  const sheetXmlText = entries.get(sheet.path)?.toString("utf8");
  if (!sheetXmlText) throw new Error(`xlsx 缺少工作表内容：${sheet.name}`);
  const rows = [];
  for (const [, rowTag, rowXml] of sheetXmlText.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowIndex = Number(xmlAttr(rowTag, "r"));
    if (!rowIndex || rowIndex < 3) continue;
    const values = [];
    const normalizedRowXml = rowXml.replace(/<c\b([^>]*)\/>/g, "<c$1></c>");
    for (const [, cellTag, cellXml] of normalizedRowXml.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const column = cellColumnIndex(xmlAttr(cellTag, "r"));
      if (column >= 0) values[column] = cellValue(cellTag, cellXml, sharedStrings);
    }
    const row = xlsxTotalRow(values, rowIndex, monthKey, true);
    if (!xlsxLessonHasCandidateData(row)) continue;
    if (xlsxLessonSkipReasons(row).length) continue;
    rows.push(finalizeXlsxLessonRow(row, monthKey));
  }
  return { sheet_name: sheet.name, rows };
}

function priceBucket(grade, studentCount) {
  if (!studentCount) return 1;
  if (String(grade).startsWith("高")) return studentCount >= 4 ? 4 : studentCount;
  if (String(grade).startsWith("初")) return studentCount >= 3 ? 4 : Math.min(studentCount, 2);
  return studentCount >= 4 ? 4 : studentCount;
}

function activeStudentPricingRuleForLesson({ studentName, grade, subject, studentNames }, lookups = null) {
  const name = text(studentName);
  const gradeValue = text(grade);
  const subjectValue = text(subject);
  const studentNamesValue = lookups?.studentSets?.get(studentNames) ?? normalizedStudents(studentNames);
  lookups?.studentSets?.set(studentNames, studentNamesValue);
  if (!name || !gradeValue || !subjectValue || !studentNamesValue) return null;
  if (lookups?.studentPricingRules) {
    return lookups.studentPricingRules.get(studentPricingRuleKey({
      student_name: name, grade: gradeValue, subject: subjectValue,
    }, studentNamesValue)) || null;
  }
  return all(`
    SELECT *
    FROM student_pricing
    WHERE student_name = ?
      AND grade = ?
      AND subject = ?
      AND custom_price > 0
    ORDER BY id DESC
  `, [name, gradeValue, subjectValue]).find((rule) => normalizedStudents(rule.student_names) === studentNamesValue) || null;
}

function feePricingLookups(readRows = all, studentName = "", lessons = null) {
  const params = studentName ? [studentName] : [];
  const feeOverrides = new Map(readRows("SELECT lesson_id, student_name, unit_price FROM fee_overrides" + (studentName ? " WHERE student_name=?" : ""), params)
    .map((row) => [`${Number(row.lesson_id)}\u0001${text(row.student_name)}`, row]));
  const studentPricingRules = new Map();
  for (const row of readRows("SELECT * FROM student_pricing WHERE custom_price > 0" + (studentName ? " AND student_name=?" : "") + " ORDER BY id DESC", params)) {
    const key = studentPricingRuleKey(row);
    if (!studentPricingRules.has(key)) studentPricingRules.set(key, row);
  }
  const pricingStandards = new Map(readRows("SELECT grade, student_count, unit_price FROM pricing_standards")
    .map((row) => [`${text(row.grade)}\u0001${Number(row.student_count)}`, row]));
  const lessonFeeModes = new Map((lessons || readRows("SELECT id, student_fee_mode FROM lessons")).map(row => [Number(row.id), row.student_fee_mode]));
  return { feeOverrides, studentPricingRules, pricingStandards, lessonFeeModes, studentSets: new Map() };
}

function unitPriceFor({ studentName, subject, grade, studentCount, lessonId, status, studentNames }, lookups = null) {
  if (status !== "已上") return { unit_price: 0, source: "auto", rule_price: 0, pricing_rule_id: null };

  const override = lookups?.feeOverrides
    ? lookups.feeOverrides.get(`${Number(lessonId)}\u0001${text(studentName)}`)
    : get(
      "SELECT unit_price FROM fee_overrides WHERE lesson_id = ? AND student_name = ?",
      [lessonId, studentName],
    );

  const rule = activeStudentPricingRuleForLesson({ studentName, grade, subject, studentNames }, lookups);
  const rulePrice = rule ? num(rule.custom_price) : 0;

  const bucket = priceBucket(grade, studentCount);
  const standard = lookups?.pricingStandards
    ? lookups.pricingStandards.get(`${text(grade)}\u0001${Number(bucket)}`)
    : get(
      "SELECT unit_price FROM pricing_standards WHERE grade = ? AND student_count = ?",
      [grade, bucket],
    );
  const mode = lookups?.lessonFeeModes ? lookups.lessonFeeModes.get(Number(lessonId)) : get("SELECT student_fee_mode FROM lessons WHERE id=?", [lessonId])?.student_fee_mode;
  const currentPrice = override
    ? num(override.unit_price)
    : (automaticStudentFee(mode, rule?.custom_price, standard?.unit_price) ?? 0);
  const source = rule
    ? (Math.abs(currentPrice - rulePrice) < 0.0001 ? "auto" : "manual")
    : "pending";
  return {
    unit_price: currentPrice,
    source,
    rule_price: rule ? rulePrice : null,
    // Comparison target only: changing a custom rule must not reprice settled lessons.
    baseline_price: rule ? moneyRound(rulePrice) : standard ? moneyRound(standard.unit_price) : null,
    pricing_rule_id: rule ? Number(rule.id) : null,
  };
}

function studentPricingRuleKey(row, studentsKey = normalizedStudents(row.student_names)) {
  return [
    text(row.student_name),
    text(row.grade),
    text(row.subject),
    studentsKey,
  ].join("\u0001");
}

function isCompleteStudentPricingRule(row) {
  return Boolean(
    text(row.student_name)
    && text(row.grade)
    && text(row.subject)
    && normalizedStudents(row.student_names)
  );
}

function preserveLegacyStudentPricingFeeOverrides() {
  const legacyRules = all(`
    SELECT *
    FROM student_pricing
    WHERE custom_price > 0
      AND TRIM(COALESCE(grade, '')) = ''
      AND TRIM(COALESCE(student_names, '')) = ''
    ORDER BY id
  `);
  if (!legacyRules.length) return { insertedCount: 0, legacyRuleCount: 0 };

  const rulesByStudentSubject = new Map();
  for (const rule of legacyRules) {
    const studentName = text(rule.student_name);
    const subject = text(rule.subject);
    if (!studentName || !subject) continue;
    rulesByStudentSubject.set(`${studentName}\u0001${subject}`, rule);
  }

  let insertedCount = 0;
  return withTransaction(() => {
    const insert = db.prepare(`
      INSERT OR IGNORE INTO fee_overrides(lesson_id, student_name, unit_price, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    `);
    for (const lesson of all("SELECT * FROM lessons ORDER BY id")) {
      if (!isCompletedLesson(lesson)) continue;
      for (const studentName of splitStudents(lesson.student_names)) {
        const rule = rulesByStudentSubject.get(`${studentName}\u0001${text(lesson.subject)}`);
        if (!rule) continue;
        const result = insert.run(Number(lesson.id), studentName, moneyRound(rule.custom_price));
        insertedCount += result.changes || 0;
      }
    }
    return { insertedCount, legacyRuleCount: legacyRules.length };
  });
}

function syncStudentPricingCandidatesFromLessons({ lessons = null, rules = null } = {}) {
  return withTransaction(() => {
    const existingKeys = new Set((rules || all("SELECT * FROM student_pricing")).map((rule) => studentPricingRuleKey(rule)));
    const seenLessonKeys = new Set();
    const studentSets = new Map();
    const skippedReasons = new Map();
    const insert = db.prepare(`
      INSERT INTO student_pricing(student_name, grade, subject, student_names, custom_price, notes)
      VALUES (?, ?, ?, ?, 0, '')
    `);
    let createdCount = 0;
    let existingCount = 0;
    let scannedLessonCount = 0;
    const createdRules = [];

    for (const lesson of lessons || all(`
      SELECT grade, subject, student_names
      FROM lessons
      ORDER BY grade, subject, student_names, id
    `)) {
      scannedLessonCount += 1;
      const grade = text(lesson.grade);
      const subject = text(lesson.subject);
      const studentNames = studentSets.get(lesson.student_names) ?? normalizedStudents(lesson.student_names);
      studentSets.set(lesson.student_names, studentNames);
      const students = splitStudents(studentNames);
      const missing = [];
      if (!grade) missing.push("缺少年级");
      if (!subject) missing.push("缺少科目");
      if (!studentNames || !students.length) missing.push("缺少学生");
      if (missing.length) {
        const reason = missing.join("、");
        skippedReasons.set(reason, (skippedReasons.get(reason) || 0) + 1);
        continue;
      }

      for (const studentName of students) {
        const candidate = { student_name: studentName, grade, subject, student_names: studentNames };
        const key = studentPricingRuleKey(candidate, studentNames);
        if (seenLessonKeys.has(key)) continue;
        seenLessonKeys.add(key);
        if (existingKeys.has(key)) {
          existingCount += 1;
          continue;
        }
        const result = insert.run(studentName, grade, subject, studentNames);
        const created = { id: Number(result.lastInsertRowid), ...candidate, custom_price: 0, notes: "" };
        createdRules.push(created);
        existingKeys.add(key);
        createdCount += 1;
      }
    }

    return {
      scannedLessonCount,
      uniqueCandidateCount: seenLessonKeys.size,
      createdCount,
      existingCount,
      skippedCount: [...skippedReasons.values()].reduce((sum, count) => sum + count, 0),
      skippedReasons: [...skippedReasons.entries()].map(([reason, count]) => ({ reason, count })),
      createdRules,
    };
  });
}

function studentUpsertStatement() {
  return db.prepare(`
    INSERT INTO students(name, grade) VALUES (?, ?)
    ON CONFLICT(name) DO UPDATE SET grade = COALESCE(NULLIF(excluded.grade, ''), students.grade)
  `);
}

function upsertStudent(name, grade) {
  if (name) studentUpsertStatement().run(name, grade || "");
}

function upsertTeacher(name) {
  const teacherName = text(name);
  if (!isValidTeacherName(teacherName)) return;
  db.prepare("INSERT OR IGNORE INTO teachers(name) VALUES (?)").run(teacherName);
}

function syncStudentsFromLessons() {
  const insert = studentUpsertStatement();
  // Preserve source order, grade overrides and the original allocation of student IDs.
  withTransaction(() => {
    for (const lesson of all("SELECT student_names, grade FROM lessons ORDER BY id")) {
      for (const name of splitStudents(lesson.student_names)) insert.run(name, lesson.grade || "");
    }
  });
}

function syncTeachersFromLessons() {
  for (const row of all("SELECT DISTINCT teacher_name FROM lessons WHERE TRIM(teacher_name) <> ''")) {
    upsertTeacher(row.teacher_name);
  }
}

function autoPromoteStudentsForMonth(monthKey) {
  if (!validMonthKey(monthKey)) return { promoted: 0 };
  const year = Number(monthKey.slice(0, 4));
  const month = Number(monthKey.slice(5, 7));
  if (month < 9) return { promoted: 0 };
  const settingKey = "grade_promotion_last_year";
  if (Number(getSetting(settingKey)) >= year) return { promoted: 0, already_done: true };
  const rows = all(`
    SELECT id, name, grade
    FROM students
    WHERE status IN ('在读', '暂停')
      AND grade IN (${GRADE_ORDER.map(() => "?").join(",")})
  `, GRADE_ORDER);
  let promoted = 0;
  for (const row of rows) {
    const next = NEXT_GRADE[row.grade] || row.grade;
    if (next === row.grade) continue;
    db.prepare("UPDATE students SET grade = ? WHERE id = ?").run(next, row.id);
    promoted += 1;
  }
  setSetting(settingKey, String(year));
  if (promoted) {
    db.prepare(`
      INSERT INTO audit_logs(run_id, source, severity, entity, field, before_value, after_value, status, notes)
      VALUES (?, 'student_grade_promotion', 'info', ?, 'grade', ?, ?, 'fixed', ?)
    `).run(
      `grade_promotion_${year}`,
      `students_${year}`,
      `${rows.length} students checked`,
      `${promoted} students promoted`,
      `${year} 年 9 月自动升年级`,
    );
  }
  return { promoted, year };
}

function activeTeacherNames(monthKey) {
  return new Set(all(
    "SELECT DISTINCT teacher_name FROM lessons WHERE month_key = ? AND TRIM(teacher_name) <> ''",
    [monthKey],
  ).map((row) => row.teacher_name));
}

function activeStudentNames(monthKey) {
  const active = new Set();
  for (const lesson of all("SELECT DISTINCT student_names FROM lessons WHERE month_key = ?", [monthKey])) {
    for (const name of splitStudents(lesson.student_names)) active.add(name);
  }
  for (const recharge of all(
    `SELECT DISTINCT student_name FROM recharge_records WHERE month_key = ? AND TRIM(student_name) <> '' AND ${REAL_RECHARGE_SQL}`,
    [monthKey],
  )) {
    active.add(recharge.student_name);
  }
  return active;
}

function teachersForMonth(monthKey, includeInactive = false) {
  const active = activeTeacherNames(monthKey);
  const rows = all("SELECT * FROM teachers ORDER BY name").map((row) => ({
    ...row,
    active_this_month: active.has(row.name),
  }));
  for (const row of rows) active.delete(row.name);
  for (const name of active) rows.push({ id: null, name, active_this_month: true });
  return rows
    .filter((row) => includeInactive || row.active_this_month)
    .sort((a, b) => a.name.localeCompare(b.name, "zh-Hans-CN"));
}

function studentsForMonth(monthKey, includeInactive = false) {
  const active = activeStudentNames(monthKey);
  const rows = all("SELECT * FROM students ORDER BY name").map((row) => ({
    ...row,
    active_this_month: active.has(row.name),
  }));
  for (const row of rows) active.delete(row.name);
  for (const name of active) rows.push({ id: null, name, grade: "", active_this_month: true });
  return rows
    .filter((row) => includeInactive || row.active_this_month)
    .sort((a, b) => compareGradeName(a.grade, b.grade) || a.name.localeCompare(b.name, "zh-Hans-CN"));
}

function todayKey() {
  return beijingDateKey();
}

function firstTeacherLessonDate(name) {
  return text(get(`
    SELECT MIN(date) AS first_lesson_date
    FROM lessons
    WHERE teacher_name = ? AND date IS NOT NULL AND TRIM(date) <> ''
  `, [name])?.first_lesson_date);
}

function firstStudentLessonDates() {
  const first = new Map();
  for (const lesson of all(`
    SELECT date, student_names
    FROM lessons
    WHERE date IS NOT NULL AND TRIM(date) <> ''
    ORDER BY date, id
  `)) {
    for (const name of splitStudents(lesson.student_names)) {
      if (!first.has(name)) first.set(name, text(lesson.date));
    }
  }
  return first;
}

function teacherProfiles() {
  // The legacy lesson association uses teachers.name (UNIQUE); retain profile IDs.
  // Aggregate once for all months/statuses, including courses without a date.
  return all(`
    SELECT teachers.*, (courses.teacher_name IS NOT NULL) AS has_courses,
      COALESCE(courses.first_lesson_date, '') AS first_lesson_date
    FROM teachers
    LEFT JOIN (
      SELECT teacher_name, MIN(CASE WHEN TRIM(date) <> '' THEN date END) AS first_lesson_date
      FROM lessons GROUP BY teacher_name
    ) courses ON courses.teacher_name = teachers.name
    ORDER BY CASE status WHEN '在职' THEN 0 WHEN '离职' THEN 2 ELSE 1 END, name
  `);
}

function teacherDetailTeacherCandidates(user, includeInactive = false) {
  const activeRows = all(`
    SELECT id, name, phone, notes, status, joined_at, left_at
    FROM teachers
    WHERE ${includeInactive ? "1=1" : "status = '在职'"} AND TRIM(name) <> ''
    ORDER BY name
  `);
  let allowedNames = null;
  if (canonicalRole(user?.role) === "teacher") {
    allowedNames = new Set(userTeacherBindings(user?.id));
    if (!allowedNames.size && text(user?.teacher_name)) allowedNames.add(text(user.teacher_name));
  }
  const preset = rolePrefilterForView(user, "teacherDetail");
  if (prefilterHas(preset, "teacher_names") || prefilterHas(preset, "teacher")) {
    const presetNames = new Set(normalizeTeacherNameList(preset.teacher_names || preset.teacher || []));
    allowedNames = allowedNames == null
      ? presetNames
      : new Set([...allowedNames].filter((name) => presetNames.has(name)));
  }
  return activeRows
    .filter((row) => allowedNames == null || allowedNames.has(text(row.name)))
    .sort((left, right) => text(left.name).localeCompare(text(right.name), "zh-Hans-CN"));
}

function salaryTableTeacher(user, id, write) {
  const teacher = teacherDetailTeacherCandidates(user, true).find(row => row.id === id);
  if (!Number.isSafeInteger(id) || id <= 0) throw Object.assign(new Error("请先选择教师，再管理该教师的薪资表"), { status: 400 });
  if (!teacher) throw Object.assign(new Error("教师不在可管理范围内"), { status: 403 });
  if (write && !isSuperRole(user.role)) {
    for (const view of ["teacherDetail", "teacherSalary", "teacherSalaryRules"]) {
      const preset = rolePrefilterForView(user, view);
      const scopedNames = normalizeTeacherNameList(preset.teacher_names || preset.teacher || []);
      if ((scopedNames.length && !scopedNames.includes(teacher.name)) || Object.keys(preset).some(key => !["teacher", "teacher_names"].includes(key))) throw Object.assign(new Error("薪资表需要该教师完整薪资管理范围"), { status: 403 });
    }
  }
  return { id: teacher.id, name: teacher.name };
}

function studentProfiles() {
  const firstDates = firstStudentLessonDates();
  // Fetch stages once: the prior per-student lookup was an N+1 query on every
  // profile/recharge page entry.
  const stageRows = studentGradeStages();
  const stagesByStudent = new Map();
  for (const stage of stageRows) {
    const key = text(stage.student_name).trim();
    if (!stagesByStudent.has(key)) stagesByStudent.set(key, []);
    stagesByStudent.get(key).push(stage);
  }
  return all(`
    SELECT *
    FROM students
  `).map((row) => {
    const gradeStages = stagesByStudent.get(text(row.name).trim()) || [];
    return {
      ...row,
      first_lesson_date: firstDates.get(text(row.name)) || "",
      grade_stages: gradeStages,
      current_grade: currentStudentGradeFromStages(gradeStages, row.grade),
    };
  }).sort((a, b) => (
    ({ 在读: 0, 暂停: 1, 已毕业: 2, 已流出: 3 }[normalizeStudentStatus(a.status)] ?? 4)
    - ({ 在读: 0, 暂停: 1, 已毕业: 2, 已流出: 3 }[normalizeStudentStatus(b.status)] ?? 4)
    || compareGradeName(a.current_grade || a.grade, b.current_grade || b.grade)
    || a.name.localeCompare(b.name, "zh-Hans-CN")
    || Number(a.id || 0) - Number(b.id || 0)
  ));
}

function studentGradeStages(studentName = "") {
  const name = text(studentName);
  const params = [];
  const where = name ? "WHERE student_name = ?" : "";
  if (name) params.push(name);
  return all(`
    SELECT *
    FROM student_grade_stages
    ${where}
    ORDER BY
      CASE stage
        WHEN '初一' THEN 1
        WHEN '初二' THEN 2
        WHEN '初三' THEN 3
        WHEN '高一' THEN 4
        WHEN '高二' THEN 5
        WHEN '高三' THEN 6
        WHEN '已毕业' THEN 7
        ELSE 99
      END,
      stage
  `, params);
}

function currentStudentGradeFromStages(stages = [], fallbackGrade = "") {
  const today = beijingDateKey();
  const rows = Array.isArray(stages) ? stages : [];
  const graduated = rows.find((row) => text(row.stage) === "已毕业" && validDateKey(row.start_date) && text(row.start_date) <= today);
  if (graduated) return "已毕业";
  for (const stage of GRADE_ORDER.filter((item) => item !== "已毕业")) {
    const row = rows.find((item) => text(item.stage) === stage);
    if (!row || !validDateKey(row.start_date) || !validDateKey(row.end_date)) continue;
    if (text(row.start_date) <= today && today <= text(row.end_date)) return stage;
  }
  return text(fallbackGrade) || "未设置";
}

function normalizeStudentGradeStageInput(body = {}, current = {}) {
  const studentName = text(body.student_name ?? body.name ?? current.student_name);
  const stage = text(body.stage ?? current.stage);
  const startDate = text(body.start_date ?? current.start_date);
  const endDate = stage === "已毕业" ? "" : text(body.end_date ?? current.end_date);
  if (!studentName) return { error: "学生姓名不能为空", status: 400 };
  if (!GRADE_ORDER.includes(stage)) return { error: "年级阶段不正确", status: 400 };
  if (startDate && !validDateKey(startDate)) return { error: "起始日期格式不正确", status: 400 };
  if (endDate && !validDateKey(endDate)) return { error: "截止日期格式不正确", status: 400 };
  if (stage !== "已毕业" && startDate && endDate && startDate > endDate) return { error: "起始日期不能晚于截止日期", status: 400 };
  return { student_name: studentName, stage, start_date: startDate, end_date: endDate };
}

function studentGradeStageConflictsForUser(user) {
  let studentNames = null;
  if (canonicalRole(user?.role) === "teacher") {
    const teacherNames = uniqueNames([...(user?.bound_teacher_names || []), user?.teacher_name]);
    if (!teacherNames.length) return [];
    const placeholders = teacherNames.map(() => "?").join(",");
    studentNames = uniqueNames(all(`SELECT student_names FROM lessons WHERE teacher_name IN (${placeholders})`, teacherNames)
      .flatMap((row) => splitStudents(row.student_names)));
    if (!studentNames.length) return [];
  }
  return findStudentGradeStageConflicts(db, studentNames ? { studentNames } : {});
}

function studentGradeStageConflictKey(conflict = {}) {
  return [conflict.stage_a, conflict.start_a, conflict.end_a, conflict.stage_b, conflict.start_b, conflict.end_b]
    .map(text).join("|");
}

function validateStudentGradeStageChanges(student, changes = []) {
  const existing = studentGradeStages(student.name);
  const byStage = new Map(existing.map((row) => [text(row.stage), { ...row, student_id: student.id, current_grade: student.grade }]));
  for (const change of changes) {
    const current = byStage.get(change.stage) || {};
    byStage.set(change.stage, { ...current, ...change, id: current.id, student_id: student.id, current_grade: student.grade });
  }
  const candidate = [...byStage.values()];
  const oldConflicts = findStudentGradeStageConflicts(db, { rows: existing.map((row) => ({ ...row, student_id: student.id, current_grade: student.grade })) });
  const conflicts = findStudentGradeStageConflicts(db, { rows: candidate });
  const oldKeys = new Set(oldConflicts.map(studentGradeStageConflictKey));
  const introducesConflict = conflicts.some((conflict) => !oldKeys.has(studentGradeStageConflictKey(conflict)));
  const didNotImproveLegacyConflict = oldConflicts.length > 0 && conflicts.length >= oldConflicts.length;
  if (conflicts.length && (introducesConflict || didNotImproveLegacyConflict)) {
    return {
      error: "学生年级阶段时间存在冲突",
      code: "STUDENT_GRADE_STAGE_OVERLAP",
      status: 409,
      conflicts,
    };
  }
  const populated = candidate.filter((row) => row.start_date || row.end_date);
  if (populated.length && GRADE_ORDER.includes(text(student.grade)) && !populated.some((row) => row.stage === text(student.grade))) {
    return { error: `当前年级${student.grade}缺少对应时间字段`, status: 400 };
  }
  return { ok: true, candidate, conflicts };
}

function upsertStudentGradeStage(body = {}) {
  const payload = normalizeStudentGradeStageInput(body);
  if (payload.error) return payload;
  const student = get("SELECT * FROM students WHERE name = ?", [payload.student_name]);
  if (!student) return { error: "学生档案不存在", status: 404 };
  if (!body.__skip_conflict_validation) {
    const validation = validateStudentGradeStageChanges(student, [payload]);
    if (validation.error) return validation;
  }
  const before = get("SELECT * FROM student_grade_stages WHERE student_name = ? AND stage = ?", [payload.student_name, payload.stage]);
  db.prepare(`
    INSERT INTO student_grade_stages(student_name, stage, start_date, end_date, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(student_name, stage) DO UPDATE SET
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      updated_at = CURRENT_TIMESTAMP
  `).run(payload.student_name, payload.stage, payload.start_date, payload.end_date);
  const after = get("SELECT * FROM student_grade_stages WHERE student_name = ? AND stage = ?", [payload.student_name, payload.stage]);
  const stages = studentGradeStages(payload.student_name);
  return {
    before,
    after,
    student: {
      ...student,
      grade_stages: stages,
      current_grade: currentStudentGradeFromStages(stages, student.grade),
    },
  };
}

function upsertStudentGradeStageSet(body = {}) {
  const studentName = text(body.student_name ?? body.name);
  const stageInputs = Array.isArray(body.stages) ? body.stages : [];
  if (!studentName) return { error: "学生姓名不能为空", status: 400 };
  if (!stageInputs.length) return { error: "没有需要保存的年级阶段", status: 400 };
  if (stageInputs.length > GRADE_ORDER.length) return { error: "年级阶段数量不正确", status: 400 };
  const normalized = [];
  const seen = new Set();
  for (const item of stageInputs) {
    const payload = normalizeStudentGradeStageInput({ ...item, student_name: studentName });
    if (payload.error) return payload;
    if (seen.has(payload.stage)) return { error: `年级阶段重复：${payload.stage}`, status: 400 };
    seen.add(payload.stage);
    normalized.push(payload);
  }
  const student = get("SELECT * FROM students WHERE name = ?", [studentName]);
  if (!student) return { error: "学生档案不存在", status: 404 };
  const populated = normalized.filter((row) => row.start_date || row.end_date).sort((a, b) => text(a.start_date).localeCompare(text(b.start_date)));
  for (const row of populated) if (!row.start_date && row.end_date) return { error: `${row.stage}缺少起始日期`, status: 400 };
  const validation = validateStudentGradeStageChanges(student, normalized);
  if (validation.error) return validation;
  return withTransaction(() => {
    const before = [];
    const after = [];
    for (const payload of normalized) {
      const result = upsertStudentGradeStage({ ...payload, __skip_conflict_validation: true });
      if (result.error) throw new Error(result.error);
      before.push(result.before || null);
      after.push(result.after);
    }
    const stages = studentGradeStages(studentName);
    return {
      before,
      after,
      student: {
        ...student,
        grade_stages: stages,
        current_grade: currentStudentGradeFromStages(stages, student.grade),
      },
    };
  });
}

function batchUpdateStudentGradeStages(body = {}) {
  const idValues = Array.isArray(body.student_ids) ? body.student_ids.map(Number).filter(Boolean) : [];
  const requestedNames = uniqueNames(body.student_names || body.students || []);
  let names = [...requestedNames];
  if (idValues.length) {
    const placeholders = idValues.map(() => "?").join(",");
    names.push(...all(`SELECT name FROM students WHERE id IN (${placeholders})`, idValues).map((row) => row.name));
  }
  names = uniqueNames(names);
  if (!names.length) return { error: "请先选择学生", status: 400 };
  if (names.length > 500) return { error: "单次最多修改 500 名学生", status: 400 };
  const existing = new Set(all(`SELECT name FROM students WHERE name IN (${names.map(() => "?").join(",")})`, names).map((row) => row.name));
  names = names.filter((name) => existing.has(name));
  if (!names.length) return { error: "选中的学生档案不存在", status: 404 };
  const sample = normalizeStudentGradeStageInput({ ...body, student_name: names[0] });
  if (sample.error) return sample;
  for (const studentName of names) {
    const student = get("SELECT * FROM students WHERE name = ?", [studentName]);
    const validation = validateStudentGradeStageChanges(student, [{ ...sample, student_name: studentName }]);
    if (validation.error) return validation;
  }
  return withTransaction(() => {
    const rows = [];
    const before = [];
    for (const studentName of names) {
      const result = upsertStudentGradeStage({
        student_name: studentName,
        stage: sample.stage,
        start_date: sample.start_date,
        end_date: sample.end_date,
        __skip_conflict_validation: true,
      });
      if (result.error) throw new Error(result.error);
      before.push(result.before);
      rows.push(result.after);
    }
    return {
      ok: true,
      updated: rows.length,
      stage: sample.stage,
      start_date: sample.start_date,
      end_date: sample.end_date,
      before,
      rows,
      students: names.map((name) => {
        const student = get("SELECT * FROM students WHERE name = ?", [name]);
        const stages = studentGradeStages(name);
        return {
          ...student,
          grade_stages: stages,
          current_grade: currentStudentGradeFromStages(stages, student.grade),
        };
      }),
    };
  });
}

function teacherHasHistory(name) {
  if (!name) return false;
  return num(get("SELECT COUNT(*) AS count FROM lessons WHERE teacher_name = ?", [name])?.count) > 0;
}

function studentHasHistory(name) {
  if (!name) return false;
  for (const lesson of all("SELECT student_names FROM lessons")) {
    if (splitStudents(lesson.student_names).includes(name)) return true;
  }
  if (num(get("SELECT COUNT(*) AS count FROM recharge_records WHERE student_name = ?", [name])?.count) > 0) return true;
  return num(get("SELECT COUNT(*) AS count FROM student_pricing WHERE student_name = ?", [name])?.count) > 0;
}

function createTeacherProfile(body) {
  const name = text(body.name);
  const nameError = teacherNameError(name, { required: true });
  if (nameError) return { error: nameError, status: 400 };
  if (get("SELECT id FROM teachers WHERE name = ?", [name])) return { error: "teacher already exists", status: 409 };
  const result = db.prepare(`
    INSERT INTO teachers(name, phone, notes, status, joined_at, left_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    name,
    text(body.phone),
    text(body.notes),
    text(body.status || "在职"),
    text(body.joined_at),
    text(body.left_at),
  );
  return get("SELECT * FROM teachers WHERE id = ?", [Number(result.lastInsertRowid)]);
}

function createStudentProfile(body) {
  const name = text(body.name);
  if (!name) return { error: "name is required", status: 400 };
  if (get("SELECT id FROM students WHERE name = ?", [name])) return { error: "student already exists", status: 409 };
  const status = normalizeStudentStatus(body.status || "在读");
  if (!STUDENT_STATUS_VALUES.includes(status)) return { error: "学生状态仅支持在读、暂停、已毕业、已流出", status: 400 };
  const result = db.prepare(`
    INSERT INTO students(name, grade, phone, guardian, notes, status, joined_at, left_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    name,
    text(body.grade),
    text(body.phone),
    text(body.guardian),
    text(body.notes),
    status,
    text(body.joined_at),
    text(body.left_at),
  );
  return get("SELECT * FROM students WHERE id = ?", [Number(result.lastInsertRowid)]);
}

function backfillStudentJoinedAt() {
  return withTransaction(() => {
    const updatedRows = [];
    const skippedRows = [];
    const rows = all(`
      SELECT id, name
      FROM students
      WHERE TRIM(COALESCE(joined_at, '')) = ''
      ORDER BY name
    `);
    const firstDates = firstStudentLessonDates();
    for (const row of rows) {
      const joinedAt = firstDates.get(text(row.name));
      if (!joinedAt) {
        skippedRows.push({ id: row.id, name: row.name });
        continue;
      }
      db.prepare(`
        UPDATE students
        SET joined_at = ?
        WHERE id = ? AND TRIM(COALESCE(joined_at, '')) = ''
      `).run(joinedAt, Number(row.id));
      updatedRows.push({ id: row.id, name: row.name, joined_at: joinedAt });
    }
    return {
      updated: updatedRows.length,
      updated_rows: updatedRows,
      skipped_without_lessons: skippedRows.length,
      skipped_rows: skippedRows,
    };
  });
}

function backfillTeacherJoinedAt() {
  return withTransaction(() => {
    const updatedRows = [];
    const skippedRows = [];
    const rows = all(`
      SELECT id, name
      FROM teachers
      WHERE TRIM(COALESCE(joined_at, '')) = ''
      ORDER BY name
    `);
    for (const row of rows) {
      const joinedAt = firstTeacherLessonDate(row.name);
      if (!joinedAt) {
        skippedRows.push({ id: row.id, name: row.name });
        continue;
      }
      db.prepare(`
        UPDATE teachers
        SET joined_at = ?
        WHERE id = ? AND TRIM(COALESCE(joined_at, '')) = ''
      `).run(joinedAt, Number(row.id));
      updatedRows.push({ id: row.id, name: row.name, joined_at: joinedAt });
    }
    return {
      updated: updatedRows.length,
      updated_rows: updatedRows,
      skipped_without_lessons: skippedRows.length,
      skipped_rows: skippedRows,
    };
  });
}

function disableTeacherAccountsByName(teacherName) {
  const name = text(teacherName);
  if (!name) return { before: [], after: [], count: 0 };
  const before = all(`
    SELECT id, username, display_name, role, teacher_name, status, created_at, updated_at
    FROM users
    WHERE role = 'teacher' AND teacher_name = ? AND status <> 'disabled'
    ORDER BY id
  `, [name]);
  if (!before.length) return { before: [], after: [], count: 0 };
  const now = new Date().toISOString();
  db.prepare(`
    UPDATE users
    SET status = 'disabled', updated_at = ?
    WHERE role = 'teacher' AND teacher_name = ? AND status <> 'disabled'
  `).run(now, name);
  const ids = before.map((row) => Number(row.id));
  const placeholders = ids.map(() => "?").join(",");
  const after = all(`
    SELECT id, username, display_name, role, teacher_name, status, created_at, updated_at
    FROM users
    WHERE id IN (${placeholders})
    ORDER BY id
  `, ids);
  return { before, after, count: after.length };
}

function deleteTeacherProfile(id) {
  const row = get("SELECT * FROM teachers WHERE id = ?", [Number(id)]);
  if (!row) return null;
  return withTransaction(() => {
    const disabledAccounts = disableTeacherAccountsByName(row.name);
    if (teacherHasHistory(row.name) || get("SELECT id FROM salary_tables WHERE teacher_id=? LIMIT 1", [row.id])) {
      const exitDateResolution = resolveTeacherExitDate(db, row.name);
      db.prepare("UPDATE teachers SET status = '离职', left_at = COALESCE(NULLIF(left_at, ''), ?) WHERE id = ?")
        .run(exitDateResolution.found ? exitDateResolution.date : "", Number(id));
      return {
        deleted: false,
        soft_deleted: true,
        exit_date_resolution: exitDateResolution,
        row: get("SELECT * FROM teachers WHERE id = ?", [Number(id)]),
        disabled_accounts_before: disabledAccounts.before,
        disabled_accounts: disabledAccounts.after,
        disabled_account_count: disabledAccounts.count,
      };
    }
    db.prepare("DELETE FROM teacher_monthly_performance WHERE teacher_name = ?").run(row.name);
  db.prepare("DELETE FROM teacher_adjustments_monthly WHERE teacher_name = ?").run(row.name);
    db.prepare("DELETE FROM teacher_adjustments WHERE teacher_name = ?").run(row.name);
    db.prepare("DELETE FROM teacher_travel_fees WHERE teacher_name = ?").run(row.name);
    db.prepare("DELETE FROM teachers WHERE id = ?").run(Number(id));
    return {
      deleted: true,
      soft_deleted: false,
      disabled_accounts_before: disabledAccounts.before,
      disabled_accounts: disabledAccounts.after,
      disabled_account_count: disabledAccounts.count,
    };
  });
}

function deleteStudentProfile(id) {
  const row = get("SELECT * FROM students WHERE id = ?", [Number(id)]);
  if (!row) return null;
  if (studentHasHistory(row.name)) {
    const exitDateResolution = resolveStudentExitDate(db, row.name);
    db.prepare("UPDATE students SET status = '已流出', left_at = COALESCE(NULLIF(left_at, ''), ?) WHERE id = ?")
      .run(exitDateResolution.found ? exitDateResolution.date : "", Number(id));
    return { deleted: false, soft_deleted: true, exit_date_resolution: exitDateResolution, row: get("SELECT * FROM students WHERE id = ?", [Number(id)]) };
  }
  db.prepare("DELETE FROM students WHERE id = ?").run(Number(id));
  return { deleted: true, soft_deleted: false };
}

function staffRows() {
  return all(`
    SELECT *, CASE WHEN status IN ('在职', '暂停') THEN 1 ELSE 0 END AS active
    FROM staff
    ORDER BY CASE status WHEN '在职' THEN 0 WHEN '暂停' THEN 1 WHEN '离职' THEN 2 ELSE 3 END, name
  `);
}

function createStaff(body) {
  const name = text(body.name);
  if (!name) return { error: "name is required", status: 400 };
  return withTransaction(() => {
    const result = db.prepare(`
      INSERT INTO staff(name, role, base_salary, pay_type, daily_rate, standard_work_days, phone, status, joined_at, left_at, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name,
      text(body.role) || "其他",
      num(body.base_salary),
      text(body.pay_type) || "月薪",
      num(body.daily_rate),
      num(body.standard_work_days) || 26,
      text(body.phone),
      text(body.status || "在职"),
      text(body.joined_at),
      text(body.left_at),
      text(body.notes),
    );
    return get("SELECT *, CASE WHEN status IN ('在职', '暂停') THEN 1 ELSE 0 END AS active FROM staff WHERE id = ?", [Number(result.lastInsertRowid)]);
  });
}

function patchStaff(id, body) {
  const current = get("SELECT * FROM staff WHERE id = ?", [Number(id)]);
  if (!current) return null;
  if (Object.prototype.hasOwnProperty.call(body, "name") && !text(body.name)) {
    return { error: "name is required", status: 400 };
  }
  return withTransaction(() => {
    const payload = {};
    for (const field of ["name", "role", "pay_type", "phone", "status", "joined_at", "left_at", "notes"]) {
      if (Object.prototype.hasOwnProperty.call(body, field)) payload[field] = text(body[field]);
    }
    if (Object.prototype.hasOwnProperty.call(body, "base_salary")) payload.base_salary = num(body.base_salary);
    if (Object.prototype.hasOwnProperty.call(body, "daily_rate")) payload.daily_rate = num(body.daily_rate);
    if (Object.prototype.hasOwnProperty.call(body, "standard_work_days")) payload.standard_work_days = num(body.standard_work_days) || 26;
    patchTable("staff", "id", Number(id), [
      "name", "role", "base_salary", "pay_type", "daily_rate", "standard_work_days", "phone", "status", "joined_at", "left_at", "notes",
    ], payload);
    return get("SELECT *, CASE WHEN status IN ('在职', '暂停') THEN 1 ELSE 0 END AS active FROM staff WHERE id = ?", [Number(id)]);
  });
}

function staffHasPayrollValue(staffId) {
  const row = get(`
    SELECT COUNT(*) AS count
    FROM staff_salary_monthly
    WHERE staff_id = ?
      AND (COALESCE(salary_actual, 0) <> 0 OR COALESCE(bonus, 0) <> 0 OR COALESCE(deduction, 0) <> 0)
  `, [Number(staffId)]);
  return num(row?.count) > 0;
}

function deleteStaff(id) {
  const row = get("SELECT * FROM staff WHERE id = ?", [Number(id)]);
  if (!row) return null;
  return withTransaction(() => {
    if (staffHasPayrollValue(id)) {
      db.prepare("UPDATE staff SET status = '离职', left_at = COALESCE(NULLIF(left_at, ''), ?) WHERE id = ?").run(todayKey(), Number(id));
      return { deleted: false, soft_deleted: true, row: get("SELECT * FROM staff WHERE id = ?", [Number(id)]) };
    }
    db.prepare("DELETE FROM staff_salary_monthly WHERE staff_id = ?").run(Number(id));
    db.prepare("DELETE FROM staff_attendance WHERE staff_id = ?").run(Number(id));
    db.prepare("DELETE FROM staff WHERE id = ?").run(Number(id));
    return { deleted: true, soft_deleted: false };
  });
}

function ensureStaffSalaryRows(monthKey) {
  if (!validMonthKey(monthKey)) throw new Error("month must be YYYY-MM-01");
  db.prepare(`
    INSERT OR IGNORE INTO staff_salary_monthly(staff_id, month_key, salary_actual, bonus, deduction, notes)
    SELECT id, ?, base_salary, 0, 0, 'auto'
    FROM staff
    WHERE status IN ('在职', '暂停')
  `).run(monthKey);
}

function attendancePayUnit(statusValue) {
  const status = text(statusValue) || "上班";
  return Object.prototype.hasOwnProperty.call(ATTENDANCE_PAY_UNITS, status) ? ATTENDANCE_PAY_UNITS[status] : 1;
}

function staffAttendanceSummary(monthKey) {
  const rows = all(`
    SELECT staff_id, status, COUNT(*) AS count, SUM(COALESCE(pay_units, 0)) AS pay_units
    FROM staff_attendance
    WHERE month_key = ?
    GROUP BY staff_id, status
  `, [monthKey]);
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row.staff_id)) {
      map.set(row.staff_id, { attendance_days: 0, pay_units: 0, by_status: {} });
    }
    const summary = map.get(row.staff_id);
    summary.attendance_days += num(row.count);
    summary.pay_units += num(row.pay_units);
    summary.by_status[row.status] = num(row.count);
  }
  return map;
}

function staffBasePay(row, attendanceSummary = null) {
  if (!attendanceSummary || !attendanceSummary.attendance_days) return moneyRound(row.base_salary);
  if (row.pay_type === "日薪") {
    const rate = num(row.daily_rate) || num(row.base_salary);
    return moneyRound(rate * num(attendanceSummary.pay_units));
  }
  const standardDays = Math.max(1, num(row.standard_work_days) || 26);
  return moneyRound(num(row.base_salary) / standardDays * num(attendanceSummary.pay_units));
}

function staffSalaryRows(monthKey) {
  ensureStaffSalaryRows(monthKey);
  const attendance = staffAttendanceSummary(monthKey);
  for (const row of all(`
    SELECT s.*, ssm.bonus, ssm.deduction, ssm.notes
    FROM staff_salary_monthly ssm
    JOIN staff s ON s.id = ssm.staff_id
    WHERE ssm.month_key = ?
  `, [monthKey])) {
    upsertStaffSalaryRow(row, monthKey, row.bonus, row.deduction, row.notes, attendance);
  }
  return all(`
    SELECT
      ssm.id,
      s.id AS staff_id,
      s.name,
      s.role,
      s.base_salary,
      s.pay_type,
      s.daily_rate,
      s.standard_work_days,
      s.phone,
      s.status,
      s.left_at,
      ssm.month_key,
      ssm.salary_actual,
      ssm.bonus,
      ssm.deduction,
      ssm.notes
    FROM staff_salary_monthly ssm
    JOIN staff s ON s.id = ssm.staff_id
    WHERE ssm.month_key = ?
    ORDER BY s.role, s.name
  `, [monthKey]).map((row) => {
    const summary = attendance.get(row.staff_id) || { attendance_days: 0, pay_units: 0, by_status: {} };
    const basePay = staffBasePay(row, summary.attendance_days ? summary : null);
    return {
      ...row,
      attendance_days: summary.attendance_days,
      pay_units: summary.pay_units,
      attendance_by_status: summary.by_status,
      expected_salary: moneyRound(basePay + num(row.bonus) - num(row.deduction)),
    };
  });
}

function upsertStaffSalaryRow(staff, monthKey, bonus, deduction, notes, attendanceSummary = null) {
  const attendance = (attendanceSummary || staffAttendanceSummary(monthKey)).get(staff.id);
  const salaryActual = moneyRound(staffBasePay(staff, attendance) + num(bonus) - num(deduction));
  db.prepare(`
    INSERT INTO staff_salary_monthly(staff_id, month_key, salary_actual, bonus, deduction, notes)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(staff_id, month_key) DO UPDATE SET
      salary_actual = excluded.salary_actual,
      bonus = excluded.bonus,
      deduction = excluded.deduction,
      notes = excluded.notes
  `).run(staff.id, monthKey, salaryActual, num(bonus), num(deduction), text(notes));
  return salaryActual;
}

function upsertStaffSalary(body) {
  const staffId = Number(body.staff_id);
  const monthKey = text(body.month_key || getSetting("month_key"));
  if (!staffId) return { error: "staff_id is required", status: 400 };
  if (!validMonthKey(monthKey)) return { error: "month_key must be YYYY-MM-01", status: 400 };
  const staff = get("SELECT * FROM staff WHERE id = ?", [staffId]);
  if (!staff) return { error: "staff not found", status: 404 };
  return withTransaction(() => {
    const existing = get("SELECT id FROM staff_salary_monthly WHERE staff_id = ? AND month_key = ?", [staffId, monthKey]);
    if (staff.status === "离职" && existing) {
      return { error: "该员工已离职，不能修改其薪资记录", status: 409 };
    }
    const bonus = num(body.bonus);
    const deduction = num(body.deduction);
    upsertStaffSalaryRow(staff, monthKey, bonus, deduction, body.notes);
    return get(`
      SELECT
        ssm.id, s.id AS staff_id, s.name, s.role, s.base_salary, s.pay_type, s.daily_rate, s.standard_work_days, s.status, s.left_at,
        ssm.month_key, ssm.salary_actual, ssm.bonus, ssm.deduction, ssm.notes,
        ssm.salary_actual AS expected_salary
      FROM staff_salary_monthly ssm
      JOIN staff s ON s.id = ssm.staff_id
      WHERE ssm.staff_id = ? AND ssm.month_key = ?
    `, [staffId, monthKey]);
  });
}

function staffAttendanceRows(monthKey) {
  if (!validMonthKey(monthKey)) throw new Error("month must be YYYY-MM-01");
  return all(`
    SELECT
      sa.*,
      s.name,
      s.role,
      s.status AS staff_status,
      s.left_at
    FROM staff_attendance sa
    JOIN staff s ON s.id = sa.staff_id
    WHERE sa.month_key = ?
    ORDER BY s.role, s.name, sa.attendance_date
  `, [monthKey]);
}

function upsertStaffAttendance(body) {
  return withTransaction(() => upsertStaffAttendanceRow(body));
}

function upsertStaffAttendanceRow(body) {
  const staffId = Number(body.staff_id);
  const date = isoDateValue(body.attendance_date || body.date);
  const monthKey = monthKeyFromDate(date);
  if (!staffId || !date || !monthKey) return { error: "staff_id and attendance_date are required", status: 400 };
  const staff = get("SELECT * FROM staff WHERE id = ?", [staffId]);
  if (!staff) return { error: "staff not found", status: 404 };
  const status = ATTENDANCE_STATUS.includes(text(body.status)) ? text(body.status) : "上班";
  const payUnits = Object.prototype.hasOwnProperty.call(body, "pay_units") ? num(body.pay_units) : attendancePayUnit(status);
  db.prepare(`
    INSERT INTO staff_attendance(staff_id, attendance_date, month_key, status, pay_units, hours, reason, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(staff_id, attendance_date) DO UPDATE SET
      status = excluded.status,
      pay_units = excluded.pay_units,
      hours = excluded.hours,
      reason = excluded.reason,
      notes = excluded.notes,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    staffId,
    date,
    monthKey,
    status,
    payUnits,
    num(body.hours),
    text(body.reason),
    text(body.notes),
  );
  // Keep the monthly payroll row in sync once attendance starts driving pay.
  const salary = get("SELECT * FROM staff_salary_monthly WHERE staff_id = ? AND month_key = ?", [staffId, monthKey]);
  if (salary) upsertStaffSalaryRow(staff, monthKey, salary.bonus, salary.deduction, salary.notes);
  return get(`
    SELECT sa.*, s.name, s.role, s.status AS staff_status
    FROM staff_attendance sa
    JOIN staff s ON s.id = sa.staff_id
    WHERE sa.staff_id = ? AND sa.attendance_date = ?
  `, [staffId, date]);
}

function deleteStaffAttendance(staffId, date) {
  return withTransaction(() => deleteStaffAttendanceRow(staffId, date));
}

function deleteStaffAttendanceRow(staffId, date) {
  const dateValue = isoDateValue(date);
  if (!staffId || !dateValue) return { error: "staff_id and attendance_date are required", status: 400 };
  const monthKey = monthKeyFromDate(dateValue);
  const staff = get("SELECT * FROM staff WHERE id = ?", [Number(staffId)]);
  const salary = get("SELECT * FROM staff_salary_monthly WHERE staff_id = ? AND month_key = ?", [Number(staffId), monthKey]);
  const result = db.prepare("DELETE FROM staff_attendance WHERE staff_id = ? AND attendance_date = ?").run(Number(staffId), dateValue);
  if (salary && staff) upsertStaffSalaryRow(staff, monthKey, salary.bonus, salary.deduction, salary.notes);
  return { deleted: (result.changes || 0) > 0 };
}

function expenseRows(url) {
  const start = text(url.searchParams.get("start"));
  const end = text(url.searchParams.get("end"));
  const category = text(url.searchParams.get("category"));
  const q = text(url.searchParams.get("q"));
  const where = [];
  const params = [];
  if (start) {
    where.push("expense_date >= ?");
    params.push(start);
  }
  if (end) {
    where.push("expense_date <= ?");
    params.push(end);
  }
  if (category) {
    where.push("category = ?");
    params.push(category);
  }
  if (q) {
    where.push("(vendor LIKE ? OR notes LIKE ?)");
    params.push(`%${q}%`, `%${q}%`);
  }
  const sql = `
    SELECT *
    FROM operating_expenses
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY expense_date DESC, id DESC
  `;
  return all(sql, params);
}

function createExpense(body) {
  const category = text(body.category) || "其他";
  const expenseDate = text(body.expense_date);
  const amount = num(body.amount);
  if (!expenseDate || !monthKeyFromDate(expenseDate)) return { error: "expense_date must be YYYY-MM-DD", status: 400 };
  if (amount <= 0) return { error: "amount must be greater than 0", status: 400 };
  return withTransaction(() => {
    const result = db.prepare(`
      INSERT INTO operating_expenses(category, expense_date, amount, vendor, notes, month_key)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(category, expenseDate, amount, text(body.vendor), text(body.notes), monthKeyFromDate(expenseDate));
    return get("SELECT * FROM operating_expenses WHERE id = ?", [Number(result.lastInsertRowid)]);
  });
}

function patchExpense(id, body) {
  const current = get("SELECT * FROM operating_expenses WHERE id = ?", [Number(id)]);
  if (!current) return null;
  return withTransaction(() => {
    const payload = {};
    for (const field of ["category", "expense_date", "vendor", "notes"]) {
      if (Object.prototype.hasOwnProperty.call(body, field)) payload[field] = text(body[field]);
    }
    if (Object.prototype.hasOwnProperty.call(body, "amount")) payload.amount = num(body.amount);
    const dateValue = payload.expense_date || current.expense_date;
    if (!monthKeyFromDate(dateValue)) return { error: "expense_date must be YYYY-MM-DD", status: 400 };
    if (Object.prototype.hasOwnProperty.call(payload, "amount") && payload.amount <= 0) {
      return { error: "amount must be greater than 0", status: 400 };
    }
    payload.month_key = monthKeyFromDate(dateValue);
    patchTable("operating_expenses", "id", Number(id), [
      "category", "expense_date", "amount", "vendor", "notes", "month_key",
    ], payload);
    return get("SELECT * FROM operating_expenses WHERE id = ?", [Number(id)]);
  });
}

function buildFeeDetails(monthKey) {
  const started = performance.now();
  const lessons = all(`SELECT id,student_names,teacher_name,date,lesson_status,status,time_slot,classroom,
    grade,subject,notes,course_status,teacher_salary,student_fee_mode
    FROM lessons WHERE month_key = ? ORDER BY date, teacher_name, time_slot, sort_order, id`, [monthKey]);
  const lessonSqlMs = performance.now() - started;
  const pricingLookups = feePricingLookups(all, "", lessons);
  const statuses = new Set(historicalCourseStatusValues());
  const lookupMs = performance.now() - started - lessonSqlMs;
  let pricingMs = 0;
  const details = [];
  for (const lesson of lessons) {
    const names = splitStudents(lesson.student_names);
    const studentCount = names.length;
    const status = deriveStatus(lesson, statuses);
    const billable = status === "已上";
    const studentsKey = pricingLookups.studentSets.get(lesson.student_names) ?? normalizedStudents(lesson.student_names);
    pricingLookups.studentSets.set(lesson.student_names, studentsKey);
    const weekday = weekdayCn(lesson.date);
    names.forEach((studentName, index) => {
      const priceStarted = performance.now();
      const price = unitPriceFor({
        studentName,
        subject: lesson.subject,
        grade: lesson.grade,
        studentCount,
        lessonId: lesson.id,
        status,
        studentNames: lesson.student_names,
      }, pricingLookups);
      pricingMs += performance.now() - priceStarted;
      details.push({
        id: `${lesson.id}:${index + 1}`,
        lesson_id: lesson.id,
        student_index: index + 1,
        student_name: studentName,
        student_names: studentsKey,
        teacher_name: lesson.teacher_name,
        date: lesson.date,
        lesson_status: lesson.lesson_status,
        status,
        weekday,
        time_slot: lesson.time_slot,
        classroom: lesson.classroom,
        grade: lesson.grade,
        subject: lesson.subject,
        notes: lesson.notes,
        unit_price: billable ? price.unit_price : 0,
        price_source: price.source,
        rule_price: billable ? price.rule_price : 0,
        pricing_rule_id: price.pricing_rule_id || null,
        can_apply_pricing_rule: billable && price.pricing_rule_id && price.rule_price != null,
        course_status: lesson.course_status,
        teacher_salary: num(lesson.teacher_salary),
        student_count: studentCount,
        effective: billable,
      });
    });
  }
  if (process.env.FEE_DETAILS_PERF_DIAGNOSTICS === "1") console.info(`[fee-details-perf] ${JSON.stringify({ month: monthKey, rows: details.length, queries: 5, lessonSqlMs, lookupMs, pricingMs, totalMs: performance.now() - started })}`);
  return details;
}

function feeDetails(monthKey, studentName = "") {
  const key = text(monthKey);
  return cachedDerived(
    "feeDetails",
    key,
    `feeDetails month=${key}`,
    () => buildFeeDetails(key),
    (rows) => studentName ? rows : markFeeDetails(rows, key),
    studentName ? (rows) => rows.filter(row => row.student_name === studentName) : undefined,
  );
}

function studentAccountEventDate(row, monthKey = "") {
  const direct = text(row.event_date || row.recharge_date || row.date);
  if (validDateKey(direct)) return direct;
  const rowMonth = text(row.month_key);
  if (validMonthKey(rowMonth)) return rowMonth;
  if (validMonthKey(monthKey)) return monthKey;
  return "";
}

function studentAccountLessonDate(row, monthKey = "") {
  const direct = text(row.date);
  if (validDateKey(direct)) return direct;
  if (validMonthKey(monthKey)) return monthEndKey(monthKey);
  return studentAccountEventDate(row, monthKey);
}

function studentAccountTimeOrder(value) {
  const range = parseTimeRange(value);
  return range ? range.start : 24 * 60 + 999;
}

function studentAccountEventSortKey(event) {
  if (event.type === "recharge") {
    return [
      event.date,
      "0",
      "0000",
      String(num(event.row?.id)).padStart(10, "0"),
      String(event.index).padStart(10, "0"),
    ].join("|");
  }
  return [
    event.date,
    "1",
    String(event.time_order).padStart(4, "0"),
    String(num(event.row?.lesson_id)).padStart(10, "0"),
    String(num(event.row?.student_index)).padStart(6, "0"),
    text(event.row?.id),
    String(event.index).padStart(10, "0"),
  ].join("|");
}

function compareStudentAccountEvents(a, b) {
  // Events are local to one replay and never change while being sorted.
  a.sortKey ??= studentAccountEventSortKey(a);
  b.sortKey ??= studentAccountEventSortKey(b);
  return a.sortKey.localeCompare(b.sortKey, "zh-Hans-CN");
}

const {
  studentAccountBatchBalance, normalizeStudentAccountLedger,
  reduceStudentAccountBalance, emptyStudentDebtSettlement, settleStudentCashDebt,
  addStudentAccountBatch, consumeStudentBalance, applyStudentLessonCharge,
  reclassifyStudentGiftDebtConsumption, studentAccountInvariantTypes,
} = require("./domain/account_balance").createBalanceEngine({
  num, moneyRound, text, studentAccountEventDate, studentAccountLessonDate,
});

function calculateStudentAccountTimeline(options = {}) {
  const monthKey = text(options.monthKey);
  const batches = [];
  const traceEnabled = options.trace === true;
  const trace = [];
  const openingWarnings = addStudentAccountBatch(batches, {
    event_date: "",
    id: 0,
    source_type: "opening",
    actual_balance: options.openingActual,
    gift_balance: options.openingGift,
  }, monthKey);
  const openingBalance = studentAccountBatchBalance(batches);
  if (traceEnabled) {
    trace.push({
      type: "opening",
      date: monthKey,
      actual_change: moneyRound(options.openingActual),
      gift_change: moneyRound(options.openingGift),
      actual_balance: openingBalance.actual,
      gift_balance: openingBalance.gift,
      debt_settlement: openingWarnings.debtSettlement,
      invariant_issues: studentAccountInvariantTypes(batches),
    });
  }
  const details = (options.details || []).filter((row) => row.effective);
  const recharges = (options.recharges || []).filter(isRealRechargeRecord);
  const events = [
    ...recharges.map((row, index) => ({ type: "recharge", date: studentAccountEventDate(row, monthKey), row, index })),
    ...details.map((row, index) => ({
      type: "lesson",
      date: studentAccountLessonDate(row, monthKey),
      time_order: studentAccountTimeOrder(row.time_slot),
      row,
      index,
    })),
  ].sort(compareStudentAccountEvents);
  const result = {
    lesson_count: 0,
    total_fee: 0,
    cur_recharge: 0,
    cur_gift: 0,
    actual_consumption: 0,
    gift_consumption: 0,
    actual_balance: openingBalance.actual,
    gift_balance: moneyRound(Math.max(0, openingBalance.gift)),
    debt: 0,
    balance_warnings: openingWarnings,
  };

  for (const event of events) {
    if (event.type === "recharge") {
      const actual = moneyRound(event.row.cur_recharge);
      const gift = moneyRound(event.row.cur_gift);
      result.cur_recharge = moneyRound(result.cur_recharge + actual);
      result.cur_gift = moneyRound(result.cur_gift + gift);
      const rechargeWarnings = addStudentAccountBatch(batches, {
        ...event.row,
        source_type: "recharge",
      }, monthKey);
      result.balance_warnings.push(...rechargeWarnings);
      const giftDebtReclassified = reclassifyStudentGiftDebtConsumption(
        result,
        rechargeWarnings.debtSettlement,
      );
      if (traceEnabled) {
        const balance = studentAccountBatchBalance(batches);
        trace.push({
          type: "recharge",
          id: event.row.id || 0,
          date: event.date,
          actual_change: actual,
          gift_change: gift,
          remark: text(event.row.notes),
          actual_balance: balance.actual,
          gift_balance: balance.gift,
          debt_settlement: rechargeWarnings.debtSettlement,
          gift_debt_reclassified: giftDebtReclassified,
          warnings: rechargeWarnings,
          invariant_issues: studentAccountInvariantTypes(batches),
        });
      }
      continue;
    }
    const fee = moneyRound(Math.max(0, num(event.row.unit_price)));
    result.lesson_count += 1;
    result.total_fee = moneyRound(result.total_fee + fee);
    const charge = applyStudentLessonCharge(batches, fee, {
      ...event.row,
      month_key: monthKey,
    });
    reclassifyStudentGiftDebtConsumption(result, charge.debtSettlement);
    result.actual_consumption = moneyRound(result.actual_consumption + charge.actual_consumption);
    result.gift_consumption = moneyRound(result.gift_consumption + charge.gift_consumption);
    result.balance_warnings.push(...(charge.balanceWarnings || []));
    if (traceEnabled) {
      trace.push({
        type: "lesson",
        id: event.row.lesson_id || event.row.id || 0,
        date: event.date,
        time: text(event.row.time_slot),
        teacher: text(event.row.teacher_name),
        subject: text(event.row.subject),
        status: text(event.row.status),
        fee,
        cash_used: charge.cashUsed,
        gift_used: charge.giftUsed,
        debt: charge.debt,
        actual_balance: charge.afterCashBalance,
        gift_balance: charge.afterGiftBalance,
        invariant_issues: studentAccountInvariantTypes(batches),
      });
    }
  }

  result.balance_warnings.push(...normalizeStudentAccountLedger(batches));
  const finalSettlement = settleStudentCashDebt(batches);
  reclassifyStudentGiftDebtConsumption(result, finalSettlement);
  const balance = studentAccountBatchBalance(batches);
  result.actual_balance = moneyRound(balance.actual);
  result.gift_balance = moneyRound(Math.max(0, balance.gift));
  result.debt = moneyRound(Math.max(0, -balance.actual));
  if (balance.gift < 0) {
    result.balance_warnings.push({
      type: "negative_gift_balance_clamped",
      amount: moneyRound(Math.abs(balance.gift)),
      source_id: 0,
      event_date: monthKey,
    });
  }
  if (traceEnabled) {
    trace.push({
      type: "month_end",
      date: monthEndKey(monthKey),
      actual_balance: result.actual_balance,
      gift_balance: result.gift_balance,
      debt: result.debt,
      actual_consumption: result.actual_consumption,
      gift_consumption: result.gift_consumption,
      debt_settlement: finalSettlement,
      invariant_issues: studentAccountInvariantTypes(batches),
    });
    result.trace = trace;
  }
  return result;
}

function studentBalanceInvariantIssues(rows, monthKey = "") {
  const issues = [];
  for (const row of rows || []) {
    const rawCash = Number(row?.actual_balance);
    const rawGift = Number(row?.gift_balance);
    const studentName = text(row?.student_name) || "未命名学生";
    if (!Number.isFinite(rawCash)) {
      issues.push({
        type: "cash_balance_not_numeric",
        month_key: monthKey,
        student_name: studentName,
        actual_balance: row?.actual_balance,
        gift_balance: row?.gift_balance,
      });
    }
    if (!Number.isFinite(rawGift)) {
      issues.push({
        type: "gift_balance_not_numeric",
        month_key: monthKey,
        student_name: studentName,
        actual_balance: row?.actual_balance,
        gift_balance: row?.gift_balance,
      });
      continue;
    }
    if (rawGift < 0) {
      issues.push({
        type: rawCash > 0 ? "cash_positive_gift_negative" : "gift_balance_negative",
        month_key: monthKey,
        student_name: studentName,
        actual_balance: rawCash,
        gift_balance: rawGift,
      });
    }
    if (Number.isFinite(rawCash) && rawCash < 0 && rawGift > 0) {
      issues.push({
        type: "cash_negative_gift_positive",
        month_key: monthKey,
        student_name: studentName,
        actual_balance: rawCash,
        gift_balance: rawGift,
      });
    }
  }
  return issues;
}

function previousCarryOverBalances(monthKey, cache = new Map()) {
  if (!validMonthKey(monthKey)) return new Map();
  if (cache.has(monthKey)) return cache.get(monthKey);
  const fromMonth = previousDataMonth(monthKey);
  if (!fromMonth) {
    const opening = openingBalanceMap();
    cache.set(monthKey, opening);
    return opening;
  }
  const rows = studentSummary(null, fromMonth, true, cache);
  const balances = new Map(rows.filter(studentSummaryHasSignal).map((row) => [row.student_name, {
    month_key: fromMonth,
    actual_balance: num(row.actual_balance),
    gift_balance: num(row.gift_balance),
  }]));
  cache.set(monthKey, balances);
  return balances;
}

function buildStudentSummary(details, monthKey, includeInactive = false, carryOverCache = new Map()) {
  const byStudent = new Map();
  const active = activeStudentNames(monthKey);
  const profiles = new Map(all("SELECT name, grade, status FROM students").map((row) => [row.name, row]));
  const carryOverBalances = previousCarryOverBalances(monthKey, carryOverCache);
  const rechargeRows = all(`SELECT * FROM recharge_records WHERE month_key = ? AND ${REAL_RECHARGE_SQL}`, [monthKey]);
  for (const detail of details) {
    const profile = profiles.get(detail.student_name) || {};
    if (!byStudent.has(detail.student_name)) {
      byStudent.set(detail.student_name, {
        student_name: detail.student_name,
        grade: detail.grade || profile.grade || "",
        status: profile.status || "在读",
        lesson_count: 0,
        total_fee: 0,
        active_this_month: active.has(detail.student_name),
      });
    }
    const row = byStudent.get(detail.student_name);
    if (!row.grade && detail.grade) row.grade = detail.grade;
    if (detail.effective) {
      row.lesson_count += 1;
      row.total_fee = moneyRound(row.total_fee + num(detail.unit_price));
    }
  }
  for (const recharge of rechargeRows) {
    const profile = profiles.get(recharge.student_name) || {};
    if (!byStudent.has(recharge.student_name)) {
      byStudent.set(recharge.student_name, {
        student_name: recharge.student_name,
        grade: recharge.grade || profile.grade || "",
        status: profile.status || "在读",
        lesson_count: 0,
        total_fee: 0,
        active_this_month: active.has(recharge.student_name),
      });
    }
  }
  for (const [studentName, balance] of carryOverBalances.entries()) {
    if (num(balance.actual_balance) === 0 && num(balance.gift_balance) === 0) continue;
    const profile = profiles.get(studentName) || {};
    if (!byStudent.has(studentName)) {
      byStudent.set(studentName, {
        student_name: studentName,
        grade: balance.grade || profile.grade || "",
        status: profile.status || "在读",
        lesson_count: 0,
        total_fee: 0,
        active_this_month: active.has(studentName),
      });
    }
  }
  if (includeInactive) {
    for (const student of all("SELECT * FROM students ORDER BY name")) {
      if (!byStudent.has(student.name)) {
        byStudent.set(student.name, {
          student_name: student.name,
          grade: student.grade || "",
          status: student.status || "在读",
          lesson_count: 0,
          total_fee: 0,
          active_this_month: active.has(student.name),
        });
      }
    }
  }

  const rows = [...byStudent.values()]
    .sort((a, b) => a.student_name.localeCompare(b.student_name, "zh-Hans-CN"));
  const rechargesByStudent = new Map();
  for (const recharge of rechargeRows) {
    if (!rechargesByStudent.has(recharge.student_name)) rechargesByStudent.set(recharge.student_name, []);
    rechargesByStudent.get(recharge.student_name).push(recharge);
  }
  for (const list of rechargesByStudent.values()) {
    list.sort((a, b) => compareStudentAccountEvents(
      { type: "recharge", date: studentAccountEventDate(a, monthKey), row: a, index: 0 },
      { type: "recharge", date: studentAccountEventDate(b, monthKey), row: b, index: 0 },
    ));
  }
  const detailsByStudent = new Map();
  for (const detail of details) {
    if (!detail.effective) continue;
    if (!detailsByStudent.has(detail.student_name)) detailsByStudent.set(detail.student_name, []);
    detailsByStudent.get(detail.student_name).push(detail);
  }
  return rows.map((row) => {
    const studentRecharges = rechargesByStudent.get(row.student_name) || [];
    const recharge = studentRecharges[0] || {};
    const carryOver = carryOverBalances.get(row.student_name);
    const storedPrevActual = num(recharge.prev_actual);
    const storedPrevGift = num(recharge.prev_gift);
    const prevActual = carryOver ? num(carryOver.actual_balance) : 0;
    const prevGift = carryOver ? num(carryOver.gift_balance) : 0;
    const account = calculateStudentAccountTimeline({
      studentName: row.student_name,
      monthKey,
      details: detailsByStudent.get(row.student_name) || [],
      recharges: studentRecharges,
      openingActual: prevActual,
      openingGift: prevGift,
    });
    return {
      ...row,
      lesson_count: account.lesson_count,
      total_fee: account.total_fee,
      grade: row.grade || recharge.grade || profiles.get(row.student_name)?.grade || "",
      status: row.status || profiles.get(row.student_name)?.status || "在读",
      prev_actual: moneyRound(prevActual),
      prev_gift: moneyRound(prevGift),
      prev_actual_stored: storedPrevActual,
      prev_gift_stored: storedPrevGift,
      prev_source_month: carryOver?.month_key || "",
      cur_recharge: account.cur_recharge,
      cur_gift: account.cur_gift,
      recharge_date: recharge.recharge_date || "",
      recharge_notes: recharge.notes || "",
      actual_consumption: account.actual_consumption,
      gift_consumption: account.gift_consumption,
      actual_balance: account.actual_balance,
      gift_balance: account.gift_balance,
      debt: account.debt,
      balance_warnings: account.balance_warnings,
    };
  }).filter((row) => shouldShowStudentSummaryRow(row, includeInactive));
}

function studentSummary(details, monthKey, includeInactive = false, carryOverCache = new Map()) {
  // A null input requests the full month lazily. A filtered list must never
  // populate the monthly cache or receive a full-month answer.
  const canCache = details === null || (Array.isArray(details) && details.__feeDetailsMonthKey === monthKey);
  if (!canCache) return buildStudentSummary(details, monthKey, includeInactive, carryOverCache);
  return cachedDerived(
    "studentSummary",
    cacheKey(monthKey, includeInactive ? "1" : "0"),
    `studentSummary month=${monthKey} includeInactive=${includeInactive ? 1 : 0}`,
    () => buildStudentSummary(details ?? feeDetails(monthKey), monthKey, includeInactive, carryOverCache),
  );
}

function studentSummaryHasSignal(row) {
  return row.active_this_month
    || num(row.lesson_count) !== 0
    || num(row.total_fee) !== 0
    || num(row.prev_actual) !== 0
    || num(row.prev_gift) !== 0
    || num(row.cur_recharge) !== 0
    || num(row.cur_gift) !== 0
    || num(row.actual_balance) !== 0
    || num(row.gift_balance) !== 0
    || !!text(row.recharge_date)
    || !!text(row.recharge_notes);
}

function buildStudentSummaryToDate(monthKey, includeInactive = false) {
  if (!validMonthKey(monthKey)) return [];
  const months = allPartitionedMonths()
    .filter((item) => item <= monthKey)
    .sort((a, b) => a.localeCompare(b));
  const profiles = new Map(all("SELECT name, grade, status FROM students").map((row) => [row.name, row]));
  const active = activeStudentNames(monthKey);
  const byStudent = new Map();
  const carryOverCache = new Map();

  for (const itemMonth of months) {
    const monthRows = studentSummary(null, itemMonth, true, carryOverCache);
    for (const row of monthRows) {
      if (!studentSummaryHasSignal(row)) continue;
      const profile = profiles.get(row.student_name) || {};
      if (!byStudent.has(row.student_name)) {
        byStudent.set(row.student_name, {
          student_name: row.student_name,
          grade: row.grade || profile.grade || "",
          status: profile.status || row.status || "在读",
          lesson_count: 0,
          total_fee: 0,
          prev_actual: 0,
          prev_gift: 0,
          cur_recharge: 0,
          cur_gift: 0,
          actual_consumption: 0,
          gift_consumption: 0,
          actual_balance: 0,
          gift_balance: 0,
          active_this_month: active.has(row.student_name),
          first_month: itemMonth,
          latest_month: itemMonth,
          summary_scope: "to_date",
        });
      }
      const target = byStudent.get(row.student_name);
      if (!target.grade && row.grade) target.grade = row.grade;
      target.status = profile.status || row.status || target.status;
      target.lesson_count += num(row.lesson_count);
      target.total_fee = moneyRound(target.total_fee + num(row.total_fee));
      target.cur_recharge = moneyRound(target.cur_recharge + num(row.cur_recharge));
      target.cur_gift = moneyRound(target.cur_gift + num(row.cur_gift));
      target.actual_consumption = moneyRound(target.actual_consumption + num(row.actual_consumption));
      target.gift_consumption = moneyRound(target.gift_consumption + num(row.gift_consumption));
      target.actual_balance = moneyRound(row.actual_balance);
      target.gift_balance = moneyRound(row.gift_balance);
      target.latest_month = itemMonth;
    }
  }

  return [...byStudent.values()]
    .filter((row) => shouldShowStudentSummaryRow(row, includeInactive))
    .sort((a, b) => compareGradeName(a.grade, b.grade) || a.student_name.localeCompare(b.student_name, "zh-Hans-CN"));
}

function studentSummaryToDate(monthKey, includeInactive = false) {
  return cachedDerived(
    "studentSummaryToDate",
    cacheKey(monthKey, includeInactive ? "1" : "0"),
    `studentSummaryToDate month=${monthKey} includeInactive=${includeInactive ? 1 : 0}`,
    () => buildStudentSummaryToDate(monthKey, includeInactive),
  );
}

function buildTeacherSummary(monthKey, includeInactive = false) {
  const monthlyPerformance = all("SELECT teacher_name, coefficient, performance_score FROM teacher_monthly_performance WHERE month_key=?", [monthKey]);
  const coefficients = new Map(monthlyPerformance.map(row => [row.teacher_name, row.coefficient]));
  const scores = new Map(monthlyPerformance.map(row => [row.teacher_name, row.performance_score]));
  const lessons = all("SELECT * FROM lessons WHERE month_key = ? ORDER BY date, teacher_name, time_slot, sort_order, id", [monthKey]);
  const weeks = teacherMonthWeeks(monthKey);
  const adjustments = new Map(all(
    "SELECT * FROM teacher_adjustments_monthly WHERE month_key = ?",
    [monthKey],
  ).map((row) => [row.teacher_name, row]));
  const travelFees = new Map(all(
    "SELECT * FROM teacher_travel_fees WHERE month_key = ?",
    [monthKey],
  ).map((row) => [`${row.teacher_name}\u0001${Number(row.week_index)}`, row]));
  const byTeacher = new Map();
  const active = activeTeacherNames(monthKey);
  // Salary and travel pages use the same selected-month course scope. Teacher
  // profile status, salary rules and travel rows from other months must not seed it.
  const seedTeachers = [...active];
  for (const teacherName of seedTeachers) {
    byTeacher.set(teacherName, {
      teacher_name: teacherName,
      lesson_count: 0,
      salary_total: 0,
      active_this_month: active.has(teacherName),
    });
  }
  for (const lesson of lessons) {
    const name = lesson.teacher_name || "未填写";
    if (!byTeacher.has(name)) byTeacher.set(name, {
      teacher_name: name,
      lesson_count: 0,
      salary_total: 0,
      active_this_month: active.has(name),
    });
    const row = byTeacher.get(name);
    if (isCompletedLesson(lesson)) {
      row.lesson_count += 1;
      const calculated = salaryStore.resolve(lesson, false);
      row.salary_total = moneyRound(row.salary_total + num(calculated.teacher_base_salary));
      row.performance_base = moneyRound(num(row.performance_base) + calculated.performance_base);
      row.missing_salary_rules = num(row.missing_salary_rules) + (calculated.salary_rule_missing ? 1 : 0);
    }
  }
  return [...byTeacher.values()].filter((row) => row.active_this_month).map((row) => {
    const adj = adjustments.get(row.teacher_name) || {};
    const travelWeeks = weeks.map((week) => {
      const detail = travelFees.get(`${row.teacher_name}\u0001${week.week_index}`);
      const legacyAmount = week.week_index <= 4 ? num(adj[teacherTravelField(week.week_index)]) : 0;
      return {
        ...week,
        amount: detail ? num(detail.amount) : legacyAmount,
        notes: text(detail?.notes),
      };
    });
    const transportTotal = moneyRound(travelWeeks.reduce((sum, week) => sum + num(week.amount), 0));
    const output = {
      ...row,
      travel_weeks: travelWeeks,
      transport_total: transportTotal,
      salary_total: moneyRound(row.salary_total),
      base_salary: moneyRound(row.salary_total),
      performance_base: num(row.performance_base),
      performance_coefficient: coefficients.get(row.teacher_name) ?? 1,
      performance_score: scores.get(row.teacher_name) ?? null,
      performance_actual: SalaryWorkflow.Formula.total(0, Math.round(num(row.performance_base) * 100), coefficients.get(row.teacher_name) ?? 1) / 100,
      salary_pending_reason: row.missing_salary_rules ? "待补齐规则" : "",
      total_salary: row.missing_salary_rules ? null : SalaryWorkflow.Formula.total(Math.round(row.salary_total * 100), Math.round(num(row.performance_base) * 100), coefficients.get(row.teacher_name) ?? 1, Math.round(transportTotal * 100)) / 100,
      notes: adj.notes || "",
    };
    for (const week of travelWeeks) {
      output[teacherTravelField(week.week_index)] = num(week.amount);
    }
    for (let index = travelWeeks.length + 1; index <= 6; index += 1) {
      output[teacherTravelField(index)] = 0;
    }
    return output;
  }).sort((a, b) => a.teacher_name.localeCompare(b.teacher_name, "zh-Hans-CN"));
}

function teacherSummary(monthKey, includeInactive = false) {
  return cachedDerived(
    "teacherSummary",
    cacheKey(monthKey, includeInactive ? "1" : "0"),
    `teacherSummary month=${monthKey} includeInactive=${includeInactive ? 1 : 0}`,
    () => buildTeacherSummary(monthKey, includeInactive),
  );
}

function teacherTravelFeeRows(monthKey, includeInactive = true) {
  const weeks = teacherMonthWeeks(monthKey);
  const rows = teacherSummary(monthKey, includeInactive).map((row) => ({
    teacher_name: row.teacher_name,
    notes: row.notes || "",
    transport_total: num(row.transport_total),
    travel_weeks: weeks.map((week) => ({
      ...week,
      amount: num(row[teacherTravelField(week.week_index)]),
    })),
  }));
  return { month_key: monthKey, weeks, rows };
}

function upsertTeacherTravelFees(body = {}) {
  const monthKey = text(body.month_key || getSetting("month_key"));
  if (!validMonthKey(monthKey)) return { error: "month_key must be YYYY-MM-01", status: 400 };
  const teacherName = text(body.teacher_name);
  if (!teacherName) return { error: "老师姓名不能为空", status: 400 };
  const weeks = teacherMonthWeeks(monthKey);
  if (!weeks.length) return { error: "月份周信息无效", status: 400 };
  const weekByIndex = new Map(weeks.map((week) => [Number(week.week_index), week]));
  const incoming = Array.isArray(body.fees) ? body.fees : [];
  const feeByIndex = new Map();
  for (const item of incoming) {
    const index = Number(item.week_index);
    if (!weekByIndex.has(index)) continue;
    const amount = num(item.amount);
    if (amount < 0) return { error: "车费不能为负数", status: 400 };
    if (amount > 100000) return { error: "车费超出合理范围", status: 400 };
    feeByIndex.set(index, amount);
  }
  for (const week of weeks) {
    const legacyField = teacherTravelField(week.week_index);
    if (!feeByIndex.has(week.week_index) && Object.prototype.hasOwnProperty.call(body, legacyField)) {
      feeByIndex.set(week.week_index, num(body[legacyField]));
    }
  }
  const notes = text(body.notes);
  return withTransaction(() => {
    upsertTeacher(teacherName);
    const before = {
      monthly: get("SELECT * FROM teacher_adjustments_monthly WHERE teacher_name = ? AND month_key = ?", [teacherName, monthKey]),
      fees: all("SELECT * FROM teacher_travel_fees WHERE teacher_name = ? AND month_key = ? ORDER BY week_index", [teacherName, monthKey]),
    };
    const monthlyValues = [1, 2, 3, 4].map((index) => feeByIndex.has(index) ? feeByIndex.get(index) : num(before.monthly?.[teacherTravelField(index)]));
    db.prepare(`
      INSERT INTO teacher_adjustments_monthly(
        teacher_name, month_key, week1_transport, week2_transport, week3_transport, week4_transport, notes
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(teacher_name, month_key) DO UPDATE SET
        week1_transport = excluded.week1_transport,
        week2_transport = excluded.week2_transport,
        week3_transport = excluded.week3_transport,
        week4_transport = excluded.week4_transport,
        notes = excluded.notes
    `).run(teacherName, monthKey, ...monthlyValues, notes);

    const upsertFee = db.prepare(`
      INSERT INTO teacher_travel_fees(
        month_key, teacher_name, week_index, week_start, week_end, amount, notes, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(month_key, teacher_name, week_index) DO UPDATE SET
        week_start = excluded.week_start,
        week_end = excluded.week_end,
        amount = excluded.amount,
        notes = excluded.notes,
        updated_at = CURRENT_TIMESTAMP
    `);
    for (const week of weeks) {
      const amount = feeByIndex.has(week.week_index) ? feeByIndex.get(week.week_index) : 0;
      upsertFee.run(monthKey, teacherName, week.week_index, week.start, week.end, amount, notes);
    }
    return {
      ok: true,
      before,
      after: {
        monthly: get("SELECT * FROM teacher_adjustments_monthly WHERE teacher_name = ? AND month_key = ?", [teacherName, monthKey]),
        fees: all("SELECT * FROM teacher_travel_fees WHERE teacher_name = ? AND month_key = ? ORDER BY week_index", [teacherName, monthKey]),
      },
    };
  });
}

function updateTeacherSalaryNotes(body = {}) {
  const monthKey = text(body.month_key || getSetting("month_key"));
  if (!validMonthKey(monthKey)) return { error: "month_key must be YYYY-MM-01", status: 400 };
  const teacherName = text(body.teacher_name);
  if (!teacherName) return { error: "老师姓名不能为空", status: 400 };
  const notes = text(body.notes);
  return withTransaction(() => {
    upsertTeacher(teacherName);
    const before = {
      monthly: get("SELECT * FROM teacher_adjustments_monthly WHERE teacher_name = ? AND month_key = ?", [teacherName, monthKey]),
      fees: all("SELECT * FROM teacher_travel_fees WHERE teacher_name = ? AND month_key = ? ORDER BY week_index", [teacherName, monthKey]),
    };
    const current = before.monthly || {};
    db.prepare(`
      INSERT INTO teacher_adjustments_monthly(
        teacher_name, month_key, week1_transport, week2_transport, week3_transport, week4_transport, notes
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(teacher_name, month_key) DO UPDATE SET
        notes = excluded.notes
    `).run(
      teacherName,
      monthKey,
      num(current.week1_transport),
      num(current.week2_transport),
      num(current.week3_transport),
      num(current.week4_transport),
      notes,
    );
    db.prepare(`
      UPDATE teacher_travel_fees
      SET notes = ?, updated_at = CURRENT_TIMESTAMP
      WHERE teacher_name = ? AND month_key = ?
    `).run(notes, teacherName, monthKey);
    return {
      ok: true,
      before,
      after: {
        monthly: get("SELECT * FROM teacher_adjustments_monthly WHERE teacher_name = ? AND month_key = ?", [teacherName, monthKey]),
        fees: all("SELECT * FROM teacher_travel_fees WHERE teacher_name = ? AND month_key = ? ORDER BY week_index", [teacherName, monthKey]),
      },
    };
  });
}

function getSetting(key) {
  const row = get("SELECT value FROM settings WHERE key = ?", [key]);
  return row ? row.value : "";
}

function setSetting(key, value) {
  db.prepare(`
    INSERT INTO settings(key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, value);
}

function jsonArraySetting(key) {
  const raw = getSetting(key);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(text).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function mergeLookupValues(defaults, customKey) {
  const seen = new Set();
  const values = [...(defaults || []), ...jsonArraySetting(customKey)].filter((value) => {
    const normalized = text(value);
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  }).map(text);
  return customKey === "custom_time_slots" ? normalizeTimeSlotList(values) : values;
}

function normalizedUsedLessonLookup(key, value) {
  const raw = text(value).replace(/\u3000/g, " ").replace(/\s+/g, " ").trim();
  if (!raw) return "";
  if (key === "times") return normalizeTimeSlot(raw);
  return raw;
}

function usedLessonLookups() {
  const fields = {
    teachers: "teacher_name",
    classrooms: "classroom",
    grades: "grade",
    subjects: "subject",
    times: "time_slot",
    statuses: "status",
  };
  const distinct = (key, field) => {
    const seen = new Set();
    return all(`
    SELECT DISTINCT ${field} AS value
    FROM lessons
    WHERE ${field} IS NOT NULL AND TRIM(${field}) <> ''
  `).map((row) => normalizedUsedLessonLookup(key, row.value)).filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    }).filter(value => key !== "statuses" || !CourseStatus.isLegacyUnpaid(value)).sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  };
  const lookups = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, distinct(key, field)]));
  lookups.students = uniqueNames(all(`
    SELECT DISTINCT student_names
    FROM lessons
    WHERE student_names IS NOT NULL AND TRIM(student_names) <> ''
  `).flatMap((row) => splitStudents(row.student_names)))
    .sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
  return lookups;
}

function resolveMonthKey(url) {
  return text(url.searchParams.get("month")) || getSetting("month_key");
}

function availableMonths() {
  return all(`
    SELECT month_key
    FROM (
      SELECT DISTINCT month_key FROM lessons WHERE month_key IS NOT NULL AND month_key <> ''
      UNION
      SELECT DISTINCT month_key FROM recharge_records WHERE month_key IS NOT NULL AND month_key <> ''
    )
    ORDER BY month_key DESC
  `).map((row) => row.month_key);
}

function tableExists(tableName) {
  return !!get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [tableName]);
}

function safeIdentifier(value) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new Error(`Unsafe identifier: ${value}`);
  return value;
}

function countByMonth(tableName, monthKey) {
  if (!tableExists(tableName)) return 0;
  const table = safeIdentifier(tableName);
  return num(get(`SELECT COUNT(*) AS count FROM ${table} WHERE month_key = ?`, [monthKey])?.count);
}

function monthDataCounts(monthKey) {
  return {
    lessons: countByMonth("lessons", monthKey),
    recharge_records: countByMonth("recharge_records", monthKey),
    teacher_adjustments_monthly: countByMonth("teacher_adjustments_monthly", monthKey),
    teacher_travel_fees: countByMonth("teacher_travel_fees", monthKey),
    staff_salary_monthly: countByMonth("staff_salary_monthly", monthKey),
    staff_attendance: countByMonth("staff_attendance", monthKey),
    operating_expenses: countByMonth("operating_expenses", monthKey),
  };
}

function allPartitionedMonths() {
  const months = new Set(availableMonths());
  for (const table of ["teacher_adjustments_monthly", "teacher_travel_fees", "staff_salary_monthly", "staff_attendance", "operating_expenses"]) {
    if (!tableExists(table)) continue;
    for (const row of all(`SELECT DISTINCT month_key FROM ${safeIdentifier(table)} WHERE month_key IS NOT NULL AND month_key <> ''`)) {
      months.add(row.month_key);
    }
  }
  return [...months].sort((a, b) => b.localeCompare(a));
}

function monthExistsInPrimaryTables(monthKey) {
  return countByMonth("lessons", monthKey) > 0 || countByMonth("recharge_records", monthKey) > 0;
}

function previousDataMonth(monthKey) {
  return availableMonths()
    .filter((month) => month < monthKey)
    .sort((a, b) => b.localeCompare(a))[0] || "";
}

function earliestDataMonth() {
  return availableMonths().sort((a, b) => a.localeCompare(b))[0] || "";
}

function monthsBetweenExclusive(startMonth, endMonth) {
  if (!validMonthKey(startMonth) || !validMonthKey(endMonth) || startMonth >= endMonth) return [];
  return monthsCovered(startMonth, endMonth).slice(1);
}

function carryOverNote(existing, fromMonth) {
  const marker = `自动结转 ← ${fromMonth.slice(0, 7)}`;
  const notes = text(existing?.notes);
  if (!notes || notes.startsWith("自动结转")) return marker;
  if (notes.includes(marker) || notes.includes("自动结转")) return notes;
  return `${notes}；${marker}`;
}

function isAutoCarryOverRecord(row) {
  if (!row) return false;
  const notes = text(row.notes);
  return text(row.source) === "carry_over"
    && num(row.cur_recharge) === 0
    && num(row.cur_gift) === 0
    && !text(row.recharge_date)
    && (!notes || notes.startsWith("自动结转"));
}

function hasManualRechargeData(row) {
  if (!row) return false;
  const notes = text(row.notes);
  return num(row.cur_recharge) !== 0
    || num(row.cur_gift) !== 0
    || !!text(row.recharge_date)
    || (!!notes && !notes.startsWith("自动结转"))
    || (text(row.source) && text(row.source) !== "carry_over");
}

function hasEmptyCarryOverFields(row) {
  return row && num(row.prev_actual) === 0 && num(row.prev_gift) === 0;
}

function sourceWorkbookRechargeCount(monthKey) {
  if (!validMonthKey(monthKey)) return 0;
  return num(get(
    "SELECT COUNT(*) AS count FROM recharge_records WHERE month_key = ? AND source LIKE 'source-workbook:%'",
    [monthKey],
  )?.count);
}

function monthUsesSourceWorkbookOpening(monthKey) {
  return sourceWorkbookRechargeCount(monthKey) > 0;
}

function shouldRefreshCarryOver(row, force = false) {
  if (!row) return true;
  if (force) return true;
  return isAutoCarryOverRecord(row) || hasEmptyCarryOverFields(row);
}

function carryOverRecordPatch(existing, fromMonth) {
  if (hasManualRechargeData(existing)) {
    return {
      source: text(existing?.source),
      notes: text(existing?.notes),
    };
  }
  return {
    source: "carry_over",
    notes: carryOverNote(existing, fromMonth),
  };
}

function carryOverCandidates(fromMonth, includeZero = false) {
  return studentSummary(null, fromMonth, true)
    .filter((row) => includeZero || num(row.actual_balance) !== 0 || num(row.gift_balance) !== 0);
}

function ensureCarryOver(monthKey) {
  if (!validMonthKey(monthKey)) throw new Error("month_key must be YYYY-MM-01");
  const fromMonth = previousDataMonth(monthKey);
  const sourceRows = sourceWorkbookRechargeCount(monthKey);
  if (sourceRows > 0) {
    return { month_key: monthKey, from_month: fromMonth, ensured: 0, updated: 0, skipped: sourceRows, carried_actual: 0, carried_gift: 0, source_opening: true };
  }
  if (!fromMonth) {
    return { month_key: monthKey, from_month: "", ensured: 0, updated: 0, skipped: 0, carried_actual: 0, carried_gift: 0 };
  }

  const candidates = carryOverCandidates(fromMonth);
  const updateRecharge = db.prepare(`
    UPDATE recharge_records
    SET grade = ?,
        prev_actual = ?,
        prev_gift = ?,
        source = ?,
        notes = ?
    WHERE id = ?
  `);
  let ensured = 0;
  let updated = 0;
  let skipped = 0;
  let carriedActual = 0;
  let carriedGift = 0;
  for (const row of candidates) {
    const actual = num(row.actual_balance);
    const gift = num(row.gift_balance);
    const existing = get(
      "SELECT * FROM recharge_records WHERE student_name = ? AND month_key = ? ORDER BY CASE WHEN source = 'carry_over' THEN 0 ELSE 1 END, id LIMIT 1",
      [row.student_name, monthKey],
    );
    if (existing) {
      if (!isRealRechargeRecord(existing)) {
        db.prepare("DELETE FROM recharge_records WHERE id = ?").run(existing.id);
        updated += 1;
        carriedActual += actual;
        carriedGift += gift;
        continue;
      }
      if (!shouldRefreshCarryOver(existing)) {
        skipped += 1;
        continue;
      }
      const changed = num(existing.prev_actual) !== actual
        || num(existing.prev_gift) !== gift
        || text(existing.grade) !== text(row.grade)
        || !isAutoCarryOverRecord(existing);
      const patch = carryOverRecordPatch(existing, fromMonth);
      updateRecharge.run(row.grade || "", actual, gift, patch.source, patch.notes, existing.id);
      if (changed) updated += 1;
    }
    carriedActual += actual;
    carriedGift += gift;
  }
  const candidateNames = new Set(candidates.map((row) => row.student_name));
  for (const existing of all("SELECT * FROM recharge_records WHERE month_key = ?", [monthKey])) {
    if (candidateNames.has(existing.student_name) || !isAutoCarryOverRecord(existing)) continue;
    db.prepare("DELETE FROM recharge_records WHERE id = ?").run(existing.id);
    updated += 1;
  }
  return { month_key: monthKey, from_month: fromMonth, ensured, updated, skipped, carried_actual: carriedActual, carried_gift: carriedGift };
}

function ensureCarryOverChain(monthKey) {
  if (!validMonthKey(monthKey)) throw new Error("month_key must be YYYY-MM-01");
  const start = earliestDataMonth();
  if (!start || start >= monthKey) return { ensured: 0, results: [] };
  const results = [];
  for (const month of monthsBetweenExclusive(start, monthKey)) {
    results.push(ensureCarryOver(month));
  }
  return {
    ensured: results.reduce((sum, row) => sum + num(row.ensured), 0),
    updated: results.reduce((sum, row) => sum + num(row.updated), 0),
    skipped: results.reduce((sum, row) => sum + num(row.skipped), 0),
    carried_actual: results.reduce((sum, row) => sum + num(row.carried_actual), 0),
    carried_gift: results.reduce((sum, row) => sum + num(row.carried_gift), 0),
    results,
  };
}

function refreshCarryOverAfter(monthKey) {
  if (!validMonthKey(monthKey)) return { ensured: 0, updated: 0, skipped: 0, carried_actual: 0, carried_gift: 0, results: [] };
  const latest = allPartitionedMonths().sort((a, b) => b.localeCompare(a))[0] || monthKey;
  if (monthKey >= latest) return { ensured: 0, updated: 0, skipped: 0, carried_actual: 0, carried_gift: 0, results: [] };
  const results = [];
  for (const month of monthsBetweenExclusive(monthKey, latest)) {
    results.push(ensureCarryOver(month));
  }
  return {
    ensured: results.reduce((sum, row) => sum + num(row.ensured), 0),
    updated: results.reduce((sum, row) => sum + num(row.updated), 0),
    skipped: results.reduce((sum, row) => sum + num(row.skipped), 0),
    carried_actual: results.reduce((sum, row) => sum + num(row.carried_actual), 0),
    carried_gift: results.reduce((sum, row) => sum + num(row.carried_gift), 0),
    results,
  };
}

function withTransaction(fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function createMonth(monthKey) {
  if (!/^\d{4}-\d{2}-01$/.test(monthKey)) throw new Error("month_key must be YYYY-MM-01");
  return withTransaction(() => {
    if (monthExistsInPrimaryTables(monthKey)) {
      return { created: false, already_exists: true, month_key: monthKey };
    }

    const chainResult = ensureCarryOverChain(monthKey);
    const currentResult = chainResult.results.find((row) => row.month_key === monthKey) || {};

    if (tableExists("staff") && tableExists("staff_salary_monthly")) {
      db.prepare(`
        INSERT OR IGNORE INTO staff_salary_monthly(staff_id, month_key, salary_actual, bonus, deduction, notes)
        SELECT id, ?, base_salary, 0, 0, 'auto'
        FROM staff
        WHERE status IN ('在职', '暂停')
      `).run(monthKey);
    }

    return {
      created: true,
      already_exists: false,
      month_key: monthKey,
      carried_students: num(currentResult.ensured),
      carried_actual: num(currentResult.carried_actual),
      carried_gift: num(currentResult.carried_gift),
      from_month: currentResult.from_month || previousDataMonth(monthKey),
      carry_over_chain: chainResult.results,
    };
  });
}

function deleteMonth(monthKey, force = false) {
  if (!/^\d{4}-\d{2}-01$/.test(monthKey)) throw new Error("month_key must be YYYY-MM-01");
  const months = allPartitionedMonths();
  if (months.length <= 1 && months.includes(monthKey)) {
    return { blocked: true, reason: "last_month", counts: monthDataCounts(monthKey) };
  }
  const counts = monthDataCounts(monthKey);
  const total = Object.values(counts).reduce((sum, value) => sum + num(value), 0);
  if (!force && total > 0) return { blocked: true, reason: "has_data", counts };

  const backup = total > 0 ? backupDb("pre_month_delete") : "";
  return withTransaction(() => {
    for (const table of ["lessons", "recharge_records", "teacher_adjustments_monthly", "teacher_travel_fees", "staff_salary_monthly", "staff_attendance", "operating_expenses"]) {
      if (tableExists(table)) db.prepare(`DELETE FROM ${safeIdentifier(table)} WHERE month_key = ?`).run(monthKey);
    }
    const afterMonths = allPartitionedMonths().filter((month) => month !== monthKey);
    db.prepare(`
      INSERT INTO audit_logs(run_id, source, severity, entity, field, before_value, after_value, status, notes)
      VALUES (?, 'month_delete', 'MEDIUM', ?, 'month_key', ?, '', 'fixed', ?)
    `).run(
      `month_delete_${Date.now()}`,
      `month_${monthKey}`,
      JSON.stringify({ month_key: monthKey, counts, backup }),
      force ? "强制删除月份数据" : "删除空月份",
    );
    return {
      deleted: true,
      month_key: monthKey,
      counts,
      backup,
      remaining_months: afterMonths,
      next_month: afterMonths[0] || "",
    };
  });
}

function previousMonthKey(monthKey) {
  const date = new Date(`${monthKey}T00:00:00`);
  if (Number.isNaN(date.getTime())) return "";
  const prev = new Date(date.getFullYear(), date.getMonth() - 1, 1);
  return `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}-01`;
}

function dateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function parseDateKey(value) {
  const match = text(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

function validDateKey(value) {
  return !!parseDateKey(value);
}

function addDays(value, days) {
  const date = parseDateKey(value);
  if (!date) return "";
  date.setDate(date.getDate() + Number(days || 0));
  return dateKey(date);
}

function daysInclusive(start, end) {
  const startDate = parseDateKey(start);
  const endDate = parseDateKey(end);
  if (!startDate || !endDate || startDate > endDate) return 0;
  return Math.round((endDate - startDate) / 86400000) + 1;
}

function monthEndKey(monthKey) {
  if (!validMonthKey(monthKey)) return "";
  const date = new Date(`${monthKey}T00:00:00`);
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  return dateKey(end);
}

function monthRange(monthKey) {
  const key = validMonthKey(monthKey) ? monthKey : getSetting("month_key");
  return { start: key, end: monthEndKey(key), days: daysInclusive(key, monthEndKey(key)) };
}

function teacherMonthWeeks(monthKey) {
  if (!validMonthKey(monthKey)) return [];
  const month = parseDateKey(monthKey);
  const targetMonth = month.getMonth();
  const sunday = new Date(month.getFullYear(), month.getMonth(), 1);
  while (sunday.getDay() !== 0) sunday.setDate(sunday.getDate() + 1);
  const weeks = [];
  while (sunday.getMonth() === targetMonth) {
    const end = dateKey(sunday);
    const start = addDays(end, -6);
    const index = weeks.length + 1;
    weeks.push({
      week_index: index,
      index,
      week_start: start,
      week_end: end,
      start,
      end,
      label: `第${index}周车票(${start}~${end})`,
    });
    sunday.setDate(sunday.getDate() + 7);
  }
  return weeks;
}

function teacherTravelField(index) {
  return `week${Number(index)}_transport`;
}

function migrateLegacyTeacherTravelFees() {
  const migrationKey = "teacher_travel_fees_from_adjustments_v1";
  if (text(get("SELECT value FROM settings WHERE key = ?", [migrationKey])?.value) === "1") return;
  const rows = all("SELECT * FROM teacher_adjustments_monthly ORDER BY month_key, teacher_name");
  const insert = db.prepare(`
    INSERT OR IGNORE INTO teacher_travel_fees(
      month_key, teacher_name, week_index, week_start, week_end, amount, notes
    )
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const row of rows) {
    const weeks = teacherMonthWeeks(row.month_key);
    for (const week of weeks.slice(0, 4)) {
      const amount = num(row[teacherTravelField(week.week_index)]);
      if (!amount && !text(row.notes)) continue;
      insert.run(row.month_key, row.teacher_name, week.week_index, week.start, week.end, amount, text(row.notes));
    }
  }
  db.prepare(`
    INSERT INTO settings(key, value) VALUES (?, '1')
    ON CONFLICT(key) DO UPDATE SET value = '1'
  `).run(migrationKey);
}

function migrateLegacyStudentStatuses() {
  const result = db.prepare("UPDATE students SET status = '已流出' WHERE status = '离校'").run();
  const report = { updated: Number(result.changes || 0) };
  console.info(`[student status migration] ${JSON.stringify(report)}`);
  return report;
}

function normalizeRange(start, end) {
  if (!validDateKey(start) || !validDateKey(end)) return null;
  if (start > end) return null;
  return { start, end, days: daysInclusive(start, end) };
}

function financeRangeFromUrl(url) {
  const start = text(url.searchParams.get("start"));
  const end = text(url.searchParams.get("end"));
  if (start || end) return normalizeRange(start, end);
  return monthRange(resolveMonthKey(url));
}

function previousEqualRange(range) {
  if (validMonthKey(range.start) && range.end === monthEndKey(range.start)) {
    return monthRange(previousMonthKey(range.start));
  }
  const prevEnd = addDays(range.start, -1);
  const prevStart = addDays(prevEnd, -(range.days - 1));
  return { start: prevStart, end: prevEnd, days: range.days };
}

function monthsCovered(start, end) {
  const result = [];
  const startDate = parseDateKey(start);
  const endDate = parseDateKey(end);
  if (!startDate || !endDate) return result;
  const cursor = new Date(startDate.getFullYear(), startDate.getMonth(), 1);
  const last = new Date(endDate.getFullYear(), endDate.getMonth(), 1);
  while (cursor <= last) {
    result.push(`${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}-01`);
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return result;
}

function monthOverlap(range, monthKey) {
  const start = range.start > monthKey ? range.start : monthKey;
  const monthEnd = monthEndKey(monthKey);
  const end = range.end < monthEnd ? range.end : monthEnd;
  const overlapDays = daysInclusive(start, end);
  const monthDays = daysInclusive(monthKey, monthEnd);
  return {
    days: overlapDays,
    month_days: monthDays,
    weight: monthDays ? Math.min(overlapDays / monthDays, 1) : 0,
  };
}

function financeAvailableRange() {
  const row = get("SELECT MIN(date) AS start, MAX(date) AS end FROM lessons WHERE TRIM(date) <> ''") || {};
  return { start: row.start || "", end: row.end || "" };
}

function pctChange(current, previous) {
  if (!previous) return current ? null : 0;
  return (current - previous) / Math.abs(previous);
}

function overviewMetric(current, previous) {
  return {
    current,
    previous,
    mom_pct: pctChange(current, previous),
  };
}

function classType(studentCount) {
  if (studentCount <= 1) return "1对1";
  if (studentCount === 2) return "1对2";
  return "1对多";
}

function weightedTeacherTransport(range) {
  let total = 0;
  const byTeacher = new Map();
  for (const monthKey of monthsCovered(range.start, range.end)) {
    const overlap = monthOverlap(range, monthKey);
    if (!overlap.days) continue;
    for (const row of teacherSummary(monthKey, true)) {
      const amount = num(row.transport_total) * overlap.weight;
      total = moneyRound(total + amount);
      const name = row.teacher_name || "未填写";
      byTeacher.set(name, moneyRound((byTeacher.get(name) || 0) + amount));
    }
  }
  return { total, by_teacher: byTeacher };
}

function weightedStaffSalary(range) {
  let total = 0;
  const byStaffRole = {};
  for (const monthKey of monthsCovered(range.start, range.end)) {
    const overlap = monthOverlap(range, monthKey);
    if (!overlap.days) continue;
    for (const row of all(`
      SELECT s.role, ssm.salary_actual
      FROM staff_salary_monthly ssm
      JOIN staff s ON s.id = ssm.staff_id
      WHERE ssm.month_key = ?
    `, [monthKey])) {
      const role = row.role || "其他";
      const amount = num(row.salary_actual) * overlap.weight;
      total = moneyRound(total + amount);
      byStaffRole[role] = moneyRound((byStaffRole[role] || 0) + amount);
    }
  }
  return { total, by_staff_role: byStaffRole };
}

function operatingExpenseSummary(range) {
  const rows = all(`
    SELECT *
    FROM operating_expenses
    WHERE expense_date >= ? AND expense_date <= ?
  `, [range.start, range.end]);
  const byCategory = {};
  let total = 0;
  for (const row of rows) {
    const category = row.category || "其他";
    const amount = num(row.amount);
    total = moneyRound(total + amount);
    byCategory[category] = moneyRound((byCategory[category] || 0) + amount);
  }
  return { rows, total, by_category: byCategory };
}

function rechargesInRange(range, studentName = "") {
  return all(`
    SELECT *, COALESCE(NULLIF(recharge_date, ''), month_key) AS event_date
    FROM recharge_records
    WHERE COALESCE(NULLIF(recharge_date, ''), month_key) >= ?
      AND COALESCE(NULLIF(recharge_date, ''), month_key) <= ?
      AND ${REAL_RECHARGE_SQL}
      ${studentName ? "AND student_name = ?" : ""}
  `, studentName ? [range.start, range.end, studentName] : [range.start, range.end]);
}

function studentAccountRowsInRange(studentName, range) {
  const name = text(studentName);
  if (!name || !range) return { details: [], recharges: [] };
  const details = [];
  for (const monthKey of monthsCovered(range.start, range.end)) {
    for (const detail of feeDetails(monthKey, name)) {
      if (!detail.effective) continue;
      const eventDate = studentAccountLessonDate(detail, monthKey);
      if (eventDate >= range.start && eventDate <= range.end) details.push(detail);
    }
  }
  return {
    details,
    recharges: rechargesInRange(range, name),
  };
}

function calculateStudentAccountRange(studentName, range) {
  const name = text(studentName);
  if (!name || !range) return null;
  const openingBalance = studentBalanceThroughDate(name, addDays(range.start, -1));
  const rows = studentAccountRowsInRange(name, range);
  return {
    opening_actual_balance: openingBalance.actual_balance,
    opening_gift_balance: openingBalance.gift_balance,
    ...calculateStudentAccountTimeline({
      studentName: name,
      monthKey: monthKeyFromDate(range.start),
      details: rows.details,
      recharges: rows.recharges,
      openingActual: openingBalance.actual_balance,
      openingGift: openingBalance.gift_balance,
    }),
    details: rows.details,
    recharges: rows.recharges,
  };
}

function buildStudentBalanceThroughDate(studentName, dateKeyValue) {
  const name = text(studentName);
  const dateKey = text(dateKeyValue);
  if (!name || !validDateKey(dateKey)) return { actual_balance: 0, gift_balance: 0 };
  const targetMonth = monthKeyFromDate(dateKey);
  // Only a full month boundary is a valid checkpoint. Partial-month balances
  // cannot replace the individual recharge batches used for FIFO consumption.
  const priorKey = cacheKey(name, addDays(targetMonth, -1));
  const previous = derivedCaches.studentBalanceThroughDate.get(priorKey);
  const opening = previous || openingBalanceMap().get(name) || {};
  let actualBalance = moneyRound(opening.actual_balance);
  let giftBalance = moneyRound(opening.gift_balance);
  const earliest = earliestDataMonth();
  if (!earliest || dateKey < earliest) {
    return { actual_balance: actualBalance, gift_balance: giftBalance };
  }
  for (const monthKey of monthsCovered(previous ? targetMonth : earliest, dateKey)) {
    const range = {
      start: monthKey,
      end: monthKey === targetMonth ? dateKey : monthEndKey(monthKey),
    };
    const rows = studentAccountRowsInRange(name, range);
    const account = calculateStudentAccountTimeline({
      studentName: name,
      monthKey,
      details: rows.details,
      recharges: rows.recharges,
      openingActual: actualBalance,
      openingGift: giftBalance,
    });
    actualBalance = account.actual_balance;
    giftBalance = account.gift_balance;
  }
  return {
    actual_balance: moneyRound(actualBalance),
    gift_balance: moneyRound(giftBalance),
  };
}

function studentBalanceThroughDate(studentName, dateKeyValue) {
  const name = text(studentName);
  const dateKey = text(dateKeyValue);
  if (!name || !validDateKey(dateKey)) return { actual_balance: 0, gift_balance: 0 };
  return cachedDerived(
    "studentBalanceThroughDate",
    cacheKey(name, dateKey),
    `studentBalanceThroughDate student=${name} date=${dateKey}`,
    () => buildStudentBalanceThroughDate(name, dateKey),
  );
}

function buildFinanceBase(range) {
  const monthKeys = monthsCovered(range.start, range.end);
  const details = [];
  const monthlySummaries = new Map();
  for (const monthKey of monthKeys) {
    const monthDetails = feeDetails(monthKey);
    monthlySummaries.set(monthKey, new Map(
      studentSummary(monthDetails, monthKey, true).map((row) => [row.student_name, row]),
    ));
    for (const detail of monthDetails) {
      if (detail.date >= range.start && detail.date <= range.end) {
        details.push({ ...detail, month_key: monthKeyFromDate(detail.date) || monthKey });
      }
    }
  }

  const payrollLessons = all("SELECT * FROM lessons WHERE month_key BETWEEN ? AND ? ORDER BY date,teacher_name,time_slot,sort_order,id", [monthKeyFromDate(range.start), monthKeyFromDate(range.end)]);
  const payrollCoefficients = new Map(all("SELECT * FROM teacher_monthly_performance WHERE month_key BETWEEN ? AND ?", [monthKeyFromDate(range.start), monthKeyFromDate(range.end)]).map(row => [JSON.stringify([row.teacher_name, row.month_key]), row.coefficient]));
  const payroll = salaryStore.allocate(payrollLessons, payrollCoefficients, false);
  for (const detail of details) {
    const calculated = payroll.get(detail.lesson_id);
    if (calculated) { detail.teacher_payroll_amount = calculated.teacher_payroll_amount; detail.teacher_payroll_pending = calculated.teacher_payroll_pending; }
  }
  const effectiveDetails = details.filter((row) => row.effective);
  let revenue = 0;
  let giftConsumption = 0;
  for (const detail of effectiveDetails) {
    const monthKey = detail.month_key || monthKeyFromDate(detail.date);
    const summary = monthlySummaries.get(monthKey)?.get(detail.student_name);
    const totalFee = num(summary?.total_fee);
    const price = num(detail.unit_price);
    if (totalFee > 0) {
      const allocatedRevenue = moneyRound(price * (num(summary.actual_consumption) / totalFee));
      const allocatedGiftConsumption = moneyRound(price * (num(summary.gift_consumption) / totalFee));
      detail.allocated_revenue = allocatedRevenue;
      detail.allocated_gift_consumption = allocatedGiftConsumption;
      revenue = moneyRound(revenue + allocatedRevenue);
      giftConsumption = moneyRound(giftConsumption + allocatedGiftConsumption);
    } else {
      detail.allocated_revenue = moneyRound(price);
      detail.allocated_gift_consumption = 0;
      revenue = moneyRound(revenue + detail.allocated_revenue);
    }
  }

  const lessonSalary = new Map();
  const teacherSalary = new Map();
  for (const detail of effectiveDetails) {
    if (lessonSalary.has(detail.lesson_id)) continue;
    const salary = effectiveTeacherSalary(detail);
    lessonSalary.set(detail.lesson_id, salary);
    const teacherName = detail.teacher_name || "未填写";
    teacherSalary.set(teacherName, moneyRound((teacherSalary.get(teacherName) || 0) + salary));
  }
  const teacherCost = moneyRound([...lessonSalary.values()].reduce((sum, value) => sum + value, 0));
  const lessonSalaryValues = [...lessonSalary.values()];
  const teacherSalaryMissingLessons = [...lessonSalary].filter(([id, value]) => num(value) <= 0 || payroll.get(id)?.teacher_payroll_pending).length;
  const transport = weightedTeacherTransport(range);
  const staffSalary = weightedStaffSalary(range);
  const expenses = operatingExpenseSummary(range);
  const operatingCost = {
    staff_salary_total: staffSalary.total,
    operating_expense_total: expenses.total,
    total: moneyRound(staffSalary.total + expenses.total),
    by_staff_role: staffSalary.by_staff_role,
    by_category: expenses.by_category,
  };
  const recharges = rechargesInRange(range);
  const cashIn = moneyRound(recharges.reduce((sum, row) => sum + num(row.cur_recharge), 0));
  const giftIssued = moneyRound(recharges.reduce((sum, row) => sum + num(row.cur_gift), 0));
  const grossProfit = moneyRound(revenue - teacherCost - transport.total - operatingCost.total);
  const endMonthKey = monthKeyFromDate(range.end);
  const endMonthSummaries = [...(monthlySummaries.get(endMonthKey)?.values() || [])];

  return {
    range,
    details,
    effective_details: effectiveDetails,
    end_month_key: endMonthKey,
    end_month_summaries: endMonthSummaries,
    recharges,
    teacher_salary_by_teacher: teacherSalary,
    transport_by_teacher: transport.by_teacher,
    data_quality: {
      teacher_salary_lessons: lessonSalaryValues.length,
      teacher_salary_filled_lessons: lessonSalaryValues.length - teacherSalaryMissingLessons,
      teacher_salary_missing_lessons: teacherSalaryMissingLessons,
      teacher_salary_complete: teacherSalaryMissingLessons === 0,
    },
    overview_raw: {
      revenue,
      gift_consumption: giftConsumption,
      teacher_cost: teacherCost,
      transport_cost: transport.total,
      operating_cost: operatingCost,
      gross_profit: grossProfit,
      gross_margin: revenue ? grossProfit / revenue : 0,
      cash_in: cashIn,
      gift_issued: giftIssued,
      net_cash_flow: moneyRound(cashIn - (teacherCost + transport.total + operatingCost.total)),
    },
  };
}

function financeBase(range) {
  return cachedDerived(
    "financeBase",
    cacheKey(range?.start, range?.end),
    `financeBase start=${range?.start || ""} end=${range?.end || ""}`,
    () => {
      const base = buildFinanceBase(range);
      // Keep only aggregates. Retaining and cloning every lesson and account
      // for each overlapping report and trend month dwarfs the final payload.
      const gradeRevenue = {};
      for (const detail of base.effective_details) {
        const grade = detail.grade || "未填写";
        const rev = moneyRound(detail.allocated_revenue ?? num(detail.unit_price));
        gradeRevenue[grade] = moneyRound((gradeRevenue[grade] || 0) + rev);
      }
      return { overview_raw: base.overview_raw, data_quality: base.data_quality,
        grade_revenue: gradeRevenue, sections: financeBreakdowns(base) };
    },
  );
}

function metricOverview(current, previous) {
  const overview = {};
  for (const key of [
    "revenue",
    "gift_consumption",
    "teacher_cost",
    "transport_cost",
    "gross_profit",
    "cash_in",
    "gift_issued",
    "net_cash_flow",
  ]) {
    overview[key] = overviewMetric(num(current[key]), num(previous?.[key]));
  }
  const currentMargin = num(current.gross_margin);
  const previousMargin = num(previous?.gross_margin);
  overview.gross_margin = {
    ...overviewMetric(currentMargin, previousMargin),
    mom_pp: currentMargin - previousMargin,
  };
  overview.operating_cost = {
    ...current.operating_cost,
    current: num(current.operating_cost?.total),
    previous: num(previous?.operating_cost?.total),
    mom_pct: pctChange(num(current.operating_cost?.total), num(previous?.operating_cost?.total)),
  };
  return overview;
}

function financeBreakdowns(current) {
  const effectiveDetails = current.effective_details;
  const summaries = current.end_month_summaries || [];
  const detailRevenue = (row) => moneyRound(row.allocated_revenue ?? row.unit_price);
  const unpaidByStudent = new Map();
  for (const row of current.details.filter(isUnpaid)) {
    const name = row.student_name || row.student || "未填写";
    unpaidByStudent.set(name, moneyRound((unpaidByStudent.get(name) || 0) + num(row.unit_price)));
  }
  const debtByStudent = new Map();
  for (const row of summaries) {
    const debt = Math.max(0, -num(row.actual_balance));
    if (debt > 0) debtByStudent.set(row.student_name, debt);
  }
  const receivableNames = new Set([...unpaidByStudent.keys(), ...debtByStudent.keys()]);
  const accountDebtReceivable = moneyRound([...debtByStudent.values()].reduce((sum, value) => sum + value, 0));
  const unpaidLessonReceivable = moneyRound([...unpaidByStudent.values()].reduce((sum, value) => sum + value, 0));
  const totalActualBalance = moneyRound(summaries.reduce((sum, row) => sum + Math.max(0, num(row.actual_balance)), 0));
  const balanceSheet = {
    total_actual_balance: totalActualBalance,
    raw_actual_balance: moneyRound(summaries.reduce((sum, row) => sum + num(row.actual_balance), 0)),
    total_gift_balance: moneyRound(summaries.reduce((sum, row) => sum + num(row.gift_balance), 0)),
    account_debt_receivable: accountDebtReceivable,
    unpaid_lesson_receivable: unpaidLessonReceivable,
    accounts_receivable: moneyRound([...receivableNames].reduce((sum, name) => (
      sum + Math.max(num(unpaidByStudent.get(name)), num(debtByStudent.get(name)))
    ), 0)),
    burn_rate_months: current.overview_raw.revenue > 0 ? totalActualBalance / current.overview_raw.revenue : 0,
  };

  const teacherMap = new Map();
  for (const [teacherName, salaryTotal] of current.teacher_salary_by_teacher.entries()) {
    teacherMap.set(teacherName, {
      teacher_name: teacherName,
      revenue_contribution: 0,
      salary_total: salaryTotal,
      roi: null,
    });
  }
  for (const row of effectiveDetails) {
    const name = row.teacher_name || "未填写";
    if (!teacherMap.has(name)) teacherMap.set(name, { teacher_name: name, revenue_contribution: 0, salary_total: 0, roi: null });
    teacherMap.get(name).revenue_contribution = moneyRound(teacherMap.get(name).revenue_contribution + detailRevenue(row));
  }
  const byTeacher = [...teacherMap.values()].map((row) => ({
    ...row,
    roi: row.salary_total ? row.revenue_contribution / row.salary_total : null,
  })).sort((a, b) => (num(b.roi) - num(a.roi)) || (b.revenue_contribution - a.revenue_contribution));

  const totalBreakdownRevenue = moneyRound(effectiveDetails.reduce((sum, row) => sum + detailRevenue(row), 0));
  const groupedRevenue = (field) => {
    const map = new Map();
    for (const row of effectiveDetails) {
      const key = row[field] || "未填写";
      if (!map.has(key)) map.set(key, { revenue: 0, _lesson_ids: new Set(), teacher_cost: 0 });
      const item = map.get(key);
      item.revenue = moneyRound(item.revenue + detailRevenue(row));
      if (!item._lesson_ids.has(row.lesson_id)) {
        item._lesson_ids.add(row.lesson_id);
        item.teacher_cost = moneyRound(item.teacher_cost + effectiveTeacherSalary(row));
      }
    }
    return [...map.entries()].map(([name, data]) => ({
      name,
      revenue: data.revenue,
      teacher_cost: data.teacher_cost,
      gross_profit: moneyRound(data.revenue - data.teacher_cost),
      gross_margin: data.revenue ? (data.revenue - data.teacher_cost) / data.revenue : 0,
      share: totalBreakdownRevenue ? data.revenue / totalBreakdownRevenue : 0,
    })).sort((a, b) => b.revenue - a.revenue);
  };

  const classMap = new Map();
  for (const row of effectiveDetails) {
    const type = classType(row.student_count);
    if (!classMap.has(type)) classMap.set(type, { class_type: type, revenue: 0, teacher_cost: 0, _lesson_ids: new Set() });
    const item = classMap.get(type);
    item.revenue = moneyRound(item.revenue + detailRevenue(row));
    if (!item._lesson_ids.has(row.lesson_id)) {
      item._lesson_ids.add(row.lesson_id);
      item.teacher_cost = moneyRound(item.teacher_cost + effectiveTeacherSalary(row));
    }
  }
  const byClassType = [...classMap.values()].map((row) => ({
    class_type: row.class_type,
    revenue: row.revenue,
    teacher_cost: row.teacher_cost,
    gross_margin: row.revenue ? (row.revenue - row.teacher_cost) / row.revenue : 0,
  })).sort((a, b) => b.revenue - a.revenue);

  const studentMap = new Map();
  for (const row of effectiveDetails) {
    if (!studentMap.has(row.student_name)) studentMap.set(row.student_name, { student_name: row.student_name, lesson_count: 0, total_fee: 0 });
    const item = studentMap.get(row.student_name);
    item.lesson_count += 1;
    item.total_fee = moneyRound(item.total_fee + detailRevenue(row));
  }
  const topStudents = [...studentMap.values()]
    .sort((a, b) => num(b.total_fee) - num(a.total_fee))
    .slice(0, 10)
    .map((row) => ({
      student_name: row.student_name,
      lesson_count: row.lesson_count,
      total_fee: row.total_fee,
    }));

  const lowBalance = summaries
    .filter((row) => {
      const avg = row.lesson_count ? num(row.total_fee) / row.lesson_count : 0;
      const actualBalance = num(row.actual_balance);
      return avg > 0 && actualBalance >= 0 && actualBalance < avg;
    })
    .map((row) => ({
      student_name: row.student_name,
      actual_balance: row.actual_balance,
      avg_unit_price: row.lesson_count ? num(row.total_fee) / row.lesson_count : 0,
      lesson_count: row.lesson_count,
    }))
    .sort((a, b) => a.actual_balance - b.actual_balance);

  const accountDebts = summaries
    .filter((row) => num(row.actual_balance) < 0)
    .map((row) => ({
      student_name: row.student_name,
      amount: Math.max(0, -num(row.actual_balance)),
      actual_balance: row.actual_balance,
      lesson_count: row.lesson_count,
      total_fee: row.total_fee,
    }))
    .sort((a, b) => b.amount - a.amount);

  const unpaidLessons = current.details
    .filter(isUnpaid)
    .map((row) => ({
      lesson_id: row.lesson_id,
      student: row.student_name,
      date: row.date,
      unit_price: row.unit_price,
    }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));

  return {
    balance_sheet: balanceSheet,
    breakdowns: {
      by_teacher: byTeacher,
      by_grade: groupedRevenue("grade"),
      by_subject: groupedRevenue("subject"),
      by_class_type: byClassType,
    },
    top_lists: {
      top_students: topStudents,
      account_debts: accountDebts,
      low_balance: lowBalance,
      unpaid_lessons: unpaidLessons,
    },
  };
}

function financeTrend6m(asOfDateKey = todayKey()) {
  const asOfDate = parseDateKey(asOfDateKey) ? asOfDateKey : todayKey();
  const endMonth = monthKeyFromDate(asOfDate);
  if (!endMonth) return [];
  const endDate = parseDateKey(endMonth);
  const rows = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const date = new Date(endDate.getFullYear(), endDate.getMonth() - offset, 1);
    const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-01`;
    const range = month === endMonth
      ? normalizeRange(month, asOfDate)
      : monthRange(month);
    const base = financeBase(range);
    const totalCost = num(base.overview_raw.teacher_cost)
      + num(base.overview_raw.transport_cost)
      + num(base.overview_raw.operating_cost?.total);

    rows.push({
      month,
      range,
      revenue: base.overview_raw.revenue,
      total_cost: totalCost,
      gross_profit: base.overview_raw.gross_profit,
      gross_margin: base.overview_raw.gross_margin,
      grade_revenue: base.grade_revenue,
    });
  }
  return rows;
}

function financeSummary(range) {
  const currentRange = typeof range === "string" ? monthRange(range) : range;
  const previousRange = previousEqualRange(currentRange);
  const current = financeBase(currentRange);
  const previous = financeBase(previousRange);
  const overview = metricOverview(current.overview_raw, previous.overview_raw);
  const sections = current.sections;
  const previousSections = previous.sections;
  const monthKey = monthKeyFromDate(currentRange.end);
  return {
    month_key: monthKey,
    previous_month_key: previousMonthKey(monthKey),
    range: {
      ...currentRange,
      months_covered: monthsCovered(currentRange.start, currentRange.end),
    },
    prev_range: {
      ...previousRange,
      months_covered: monthsCovered(previousRange.start, previousRange.end),
    },
    available_range: financeAvailableRange(),
    overview,
    prev_overview: previous.overview_raw,
    data_quality: current.data_quality,
    prev_data_quality: previous.data_quality,
    balance_sheet: sections.balance_sheet,
    prev_balance_sheet: previousSections.balance_sheet,
    breakdowns: sections.breakdowns,
    top_lists: sections.top_lists,
    trend_as_of: todayKey(),
    trend_6m: financeTrend6m(),
  };
}

function dashboardCanSeeMoney(user) {
  const role = canonicalRole(user.role);
  if (role === "teacher") return false;
  if (isSuperRole(role)) return true;
  return roleHasAnyPermission(role, ["finance", "feeDetails", "summary", "recharges", "openingBalances"]);
}

function dashboardMonthData(monthKey, user) {
  const details = feeDetails(monthKey);
  const summaries = studentSummary(details, monthKey, true);
  const range = monthRange(monthKey);
  const lessons = all("SELECT * FROM lessons WHERE month_key = ? ORDER BY date, time_slot, id", [monthKey]);
  return { details, summaries, range, lessons };
}

function dashboardTodos(monthKey, user, monthData = dashboardMonthData(monthKey, user)) {
  const role = canonicalRole(user.role);
  const canMoney = dashboardCanSeeMoney(user);
  const today = todayKey();
  const { details, summaries, lessons } = monthData;
  const todayLessons = lessons.filter((row) => row.date === today);
  const todos = [
    { key: "today_pending_lessons", label: "今日待上课程数", count: todayLessons.filter((row) => deriveStatus(row) === "待上").length, view: "lessons", filter: { start_date: today, end_date: today, status: "待上" } },
    { key: "today_leave_lessons", label: "今日请假课程数", count: todayLessons.filter((row) => deriveStatus(row) === "请假").length, view: "lessons", filter: { start_date: today, end_date: today, status: "请假" } },
  ];
  if (canMoney) {
    const debtStudents = summaries.filter((row) => num(row.actual_balance) < 0).length;
    const missingPriceStudents = new Set(details.filter((row) => row.price_source === "pending").map((row) => row.student_name)).size;
    todos.push(
      { key: "debt_students", label: "欠费学生数", count: debtStudents, view: "summary", filter: { balance: "actual" } },
      { key: "missing_price_students", label: "未设置单价学生数", count: missingPriceStudents, view: "studentQuery", filter: {} },
    );
  }
  if (role !== "teacher") {
    const unboundTeachers = all(`
      SELECT t.name
      FROM teachers t
      LEFT JOIN users u ON u.teacher_name = t.name AND u.status <> 'disabled' AND u.role IN ('teacher')
      WHERE COALESCE(NULLIF(t.status, ''), '在职') = '在职' AND u.id IS NULL
    `).length;
    const abnormalLessons = lessons.filter((row) => !["已上", "待上"].includes(deriveStatus(row))).length;
    todos.push(
      { key: "unbound_teacher_accounts", label: "未绑定教师账号数", count: unboundTeachers, view: "userAdmin" },
      { key: "abnormal_lessons", label: "本月异常课程数", count: abnormalLessons, view: "lessons" },
    );
  }
  return todos.filter((item) => item.count > 0 || ["today_pending_lessons", "today_leave_lessons"].includes(item.key));
}

function dashboardTrend(start, end, user) {
  const range = normalizeRange(start, end);
  if (!range) return null;
  const canMoney = dashboardCanSeeMoney(user);
  const rows = lessonsInDateRange(range.start, range.end) || [];
  const byDate = new Map();
  for (let cursor = range.start; cursor <= range.end; cursor = addDays(cursor, 1)) {
    byDate.set(cursor, { date: cursor, lesson_count: 0, student_visits: 0, course_fee: 0 });
  }
  for (const lesson of rows) {
    const item = byDate.get(lesson.date);
    if (!item) continue;
    item.lesson_count += 1;
    item.student_visits += splitStudents(lesson.student_names).length;
  }
  if (canMoney) {
    for (const monthKey of monthsCovered(range.start, range.end)) {
      for (const detail of feeDetails(monthKey).filter((row) => row.effective && row.date >= range.start && row.date <= range.end)) {
        const item = byDate.get(detail.date);
        if (item) item.course_fee = moneyRound(item.course_fee + num(detail.unit_price));
      }
    }
  }
  return [...byDate.values()];
}

function dashboardStudentPie(user) {
  const role = canonicalRole(user.role);
  const groups = new Map();
  if (role === "teacher") {
    const students = new Set();
    for (const lesson of all("SELECT teacher_name, student_names FROM lessons")) {
      splitStudents(lesson.student_names).forEach((name) => students.add(name));
    }
    groups.set("有课程记录", students.size);
    return { dimension: "课程记录", total: students.size, items: [...groups.entries()].map(([name, value]) => ({ name, value })) };
  }
  const rows = all("SELECT status, grade FROM students");
  const hasStatus = rows.some((row) => text(row.status));
  const hasGrade = rows.some((row) => text(row.grade));
  if (hasStatus) {
    for (const row of rows) {
      const key = text(row.status) || "未设置";
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    return { dimension: "学员状态", total: rows.length, items: [...groups.entries()].map(([name, value]) => ({ name, value })) };
  }
  if (hasGrade) {
    for (const row of rows) {
      const key = text(row.grade) || "未设置";
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    return { dimension: "年级", total: rows.length, items: [...groups.entries()].map(([name, value]) => ({ name, value })) };
  }
  const withLessons = new Set();
  for (const lesson of all("SELECT student_names FROM lessons")) splitStudents(lesson.student_names).forEach((name) => withLessons.add(name));
  groups.set("有课程记录", withLessons.size);
  groups.set("无课程记录", Math.max(0, rows.length - withLessons.size));
  return { dimension: "课程记录", total: rows.length, items: [...groups.entries()].map(([name, value]) => ({ name, value })) };
}

function dashboardTeacherPie(user) {
  const role = canonicalRole(user.role);
  if (role === "teacher") {
    const boundTeachers = uniqueNames([
      ...userTeacherBindings(user.id),
      ...normalizeTeacherNameList(user.teacher_name),
    ]);
    return {
      dimension: "绑定老师",
      total: boundTeachers.length,
      items: boundTeachers.length ? [{ name: "已绑定", value: boundTeachers.length }] : [],
    };
  }
  const rows = all("SELECT status FROM teachers");
  if (rows.length) {
    const groups = new Map();
    for (const row of rows) {
      const key = text(row.status) || "未设置";
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    return {
      dimension: "教师档案",
      total: rows.length,
      items: [...groups.entries()].map(([name, value]) => ({ name, value })),
    };
  }
  const lessonTeachers = uniqueNames(all("SELECT teacher_name FROM lessons WHERE TRIM(teacher_name) <> ''").map((row) => row.teacher_name));
  return {
    dimension: "课程记录",
    total: lessonTeachers.length,
    items: lessonTeachers.length ? [{ name: "有课程记录", value: lessonTeachers.length }] : [],
  };
}

// 首页“正在上的课程”：数据库日期和时间段始终按北京时间业务口径解释。
function isDashboardCurrentLessonCandidate(row) {
  const status = deriveStatus(row);
  const fields = [status, row.status, row.lesson_status, row.course_status].map(text).filter(Boolean);
  const normalized = fields.join("|");
  if (/(请假|取消|停课|暂停|休息|异常|作废|删除|待定|考试|监考)/.test(normalized)) return false;
  const activeStatuses = new Set(["上课中", "未下课", "已上", "待上", "未缴费", "上课", "未上", "试课"]);
  return fields.some((value) => activeStatuses.has(value));
}

function dashboardCurrentLessons(user, now = new Date()) {
  const today = beijingBusinessDateKey(now);
  const yesterday = addDays(today, -1);
  return all(
    "SELECT * FROM lessons WHERE date IN (?, ?) ORDER BY date, time_slot, teacher_name, classroom, sort_order, id",
    [yesterday, today],
  )
    .filter((row) => {
      if (!isDashboardCurrentLessonCandidate(row)) return false;
      return isBeijingBusinessTimeInRange({ courseDate: row.date, timeSlot: row.time_slot, now });
    })
    .map((row) => ({
      id: row.id,
      teacher_name: row.teacher_name || "",
      date: row.date || "",
      time_slot: row.time_slot || "",
      classroom: row.classroom || "",
      grade: row.grade || "",
      subject: row.subject || "",
      student_names: row.student_names || "",
      status: deriveStatus(row),
    }));
}

function dashboardData(url, user) {
  const requestedMonth = text(url.searchParams.get("month"));
  const monthKey = validMonthKey(requestedMonth) ? requestedMonth : getSetting("month_key");
  const weekStart = addDays(todayKey(), -((parseDateKey(todayKey()).getDay() + 6) % 7));
  const weekEnd = addDays(weekStart, 6);
  const start = text(url.searchParams.get("start")) || weekStart;
  const end = text(url.searchParams.get("end")) || weekEnd;
  const trend = dashboardTrend(start, end, user);
  if (!trend) return { error: "start/end must be YYYY-MM-DD and start must be before end", status: 400 };
  const monthData = dashboardMonthData(monthKey, user);
  const currentBeijing = beijingParts();
  return {
    month_key: monthKey,
    range: { start, end },
    todos: dashboardTodos(monthKey, user, monthData),
    trend,
    student_pie: dashboardStudentPie(user),
    teacher_pie: dashboardTeacherPie(user),
    current_lessons: dashboardCurrentLessons(user),
    current_time: currentBeijing.time.slice(0, 5),
    current_date: currentBeijing.date,
    timezone: currentBeijing.timeZone,
    role: canonicalRole(user.role),
    can_see_money: dashboardCanSeeMoney(user),
  };
}

function severityCounts(issues) {
  const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, WARN: 0 };
  for (const issue of issues) {
    if (counts[issue.severity] == null) counts[issue.severity] = 0;
    counts[issue.severity] += 1;
  }
  return counts;
}

function auditIssue({ source = "internal", severity = "WARN", type = "", entity = "", field = "", before_value = "", after_value = "", message = "", fix = null, data = {} }) {
  return { source, severity, type, entity, field, before_value: text(before_value), after_value: text(after_value), message, fix, ...data };
}

function auditKeyPart(value) {
  return text(value).replace(/\s+/g, " ");
}

function auditIssueKey(issue, source = "internal") {
  return [
    auditKeyPart(issue.source || source),
    auditKeyPart(issue.type || issue.source || ""),
    auditKeyPart(issue.entity || ""),
    auditKeyPart(issue.field || ""),
    auditKeyPart(issue.before_value ?? issue.db_value ?? ""),
    auditKeyPart(issue.after_value ?? issue.xlsx_value ?? ""),
  ].join("||");
}

function auditLogFallbackKey(log) {
  return [
    auditKeyPart(log.source || ""),
    auditKeyPart(log.severity || ""),
    auditKeyPart(log.entity || ""),
    auditKeyPart(log.field || ""),
    auditKeyPart(log.before_value || ""),
    auditKeyPart(log.after_value || ""),
    auditKeyPart(log.notes || ""),
  ].join("||");
}

function visibleAuditIssues(issues, source = "internal") {
  return issues.filter((issue) => {
    issue.issue_key = auditIssueKey(issue, source);
    return !get("SELECT 1 FROM audit_ignores WHERE issue_key = ?", [issue.issue_key]);
  });
}

function recordAuditIssues(runId, issues, source = "internal") {
  return withTransaction(() => {
    let recorded = 0;
    for (const issue of issues) {
      const issueKey = issue.issue_key || auditIssueKey(issue, source);
      issue.issue_key = issueKey;
      if (get("SELECT 1 FROM audit_ignores WHERE issue_key = ?", [issueKey])) continue;
      const existing = get("SELECT id FROM audit_logs WHERE issue_key = ? AND status = 'open' ORDER BY id DESC LIMIT 1", [issueKey]);
      if (existing) {
        db.prepare(`
          UPDATE audit_logs
          SET run_at = CURRENT_TIMESTAMP,
              run_id = ?,
              source = ?,
              severity = ?,
              entity = ?,
              field = ?,
              before_value = ?,
              after_value = ?,
              notes = ?
          WHERE id = ?
        `).run(
          runId,
          issue.source || source,
          issue.severity || "",
          issue.entity || "",
          issue.field || "",
          issue.before_value ?? issue.db_value ?? "",
          issue.after_value ?? issue.xlsx_value ?? "",
          issue.message || issue.notes || "",
          existing.id,
        );
        issue.audit_log_id = existing.id;
        recorded += 1;
        continue;
      }
      db.prepare(`
        INSERT INTO audit_logs(run_id, issue_key, source, severity, entity, field, before_value, after_value, status, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)
      `).run(
        runId,
        issueKey,
        issue.source || source,
        issue.severity || "",
        issue.entity || "",
        issue.field || "",
        issue.before_value ?? issue.db_value ?? "",
        issue.after_value ?? issue.xlsx_value ?? "",
        issue.message || issue.notes || "",
      );
      issue.audit_log_id = get("SELECT last_insert_rowid() AS id").id;
      recorded += 1;
    }
    return { recorded };
  });
}

function normalizeAuditName(value) {
  return text(value).replace(/\s+/g, "");
}

function inactiveStudentStatus(status) {
  return ["已流出", "已毕业"].includes(normalizeStudentStatus(status));
}

function studentBalanceOpen(row) {
  return num(row?.actual_balance) !== 0 || num(row?.gift_balance) !== 0;
}

function shouldShowStudentSummaryRow(row, includeInactive = false) {
  if (includeInactive) return true;
  if (row.active_this_month) return true;
  if (num(row.prev_actual) !== 0 || num(row.prev_gift) !== 0) return true;
  if (!inactiveStudentStatus(row.status)) return true;
  return studentBalanceOpen(row);
}

function activeStudentProfile(name) {
  const student = get("SELECT * FROM students WHERE name = ?", [name]);
  return !student || !inactiveStudentStatus(student.status);
}

function levenshtein(a, b) {
  const left = Array.from(String(a || ""));
  const right = Array.from(String(b || ""));
  const dp = Array.from({ length: left.length + 1 }, () => Array(right.length + 1).fill(0));
  for (let i = 0; i <= left.length; i += 1) dp[i][0] = i;
  for (let j = 0; j <= right.length; j += 1) dp[0][j] = j;
  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[left.length][right.length];
}

function standardPrice(grade, studentCount) {
  const bucket = priceBucket(grade, studentCount);
  const row = get("SELECT unit_price FROM pricing_standards WHERE grade = ? AND student_count = ?", [grade, bucket]);
  return row ? num(row.unit_price) : 0;
}

function monthLessonStudents(monthKey) {
  const rows = all("SELECT * FROM lessons WHERE month_key = ? ORDER BY date, teacher_name, time_slot, sort_order, id", [monthKey]);
  const items = [];
  for (const lesson of rows) {
    const names = splitStudents(lesson.student_names);
    for (const studentName of names) {
      items.push({ lesson, studentName, student_count: names.length });
    }
  }
  return items;
}

function studentSubjectUsageSet() {
  const used = new Set();
  const rows = all("SELECT subject, student_names FROM lessons WHERE TRIM(subject) <> '' AND TRIM(student_names) <> ''");
  for (const lesson of rows) {
    for (const studentName of splitStudents(lesson.student_names)) {
      used.add(`${studentName}|${lesson.subject}`);
    }
  }
  return used;
}

function internalAudit(monthKey, { log = true } = {}) {
  const runId = `internal_${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14)}`;
  let issues = [];
  const lessonStudents = monthLessonStudents(monthKey);
  const byStudent = new Map();
  for (const item of lessonStudents) {
    if (!byStudent.has(item.studentName)) byStudent.set(item.studentName, []);
    byStudent.get(item.studentName).push(item);
  }

  for (const [studentName, items] of byStudent) {
    const grades = [...new Set(items.map((item) => text(item.lesson.grade)).filter(Boolean))];
    if (grades.length > 1) {
      issues.push(auditIssue({
        severity: "CRITICAL",
        type: "grade_inconsistency",
        entity: `student_${studentName}`,
        field: "grade",
        before_value: grades.join(" / "),
        message: `${studentName} 在本月课程中出现多个年级`,
        data: { student_name: studentName, lesson_ids: items.map((item) => item.lesson.id) },
      }));
    }
    const student = get("SELECT * FROM students WHERE name = ?", [studentName]);
    if ((!student || !text(student.grade)) && items.length) {
      const lessonGrades = items.map((item) => text(item.lesson.grade)).filter(Boolean);
      const suggested = lessonGrades.length ? lessonGrades[lessonGrades.length - 1] : "";
      issues.push(auditIssue({
        severity: "MEDIUM",
        type: "missing_grade",
        entity: `student_${studentName}`,
        field: "grade",
        before_value: "",
        after_value: suggested,
        message: `${studentName} 在本月有课，但 students 表年级为空`,
        fix: suggested ? { action: "student_grade", student_name: studentName, grade: suggested } : null,
        patch: suggested ? { type: "student", name: studentName, grade: suggested } : null,
        data: { student_name: studentName },
      }));
    }
  }

  const teachers = all("SELECT teacher_name, COUNT(*) AS count FROM lessons WHERE month_key = ? AND TRIM(teacher_name) <> '' GROUP BY teacher_name", [monthKey]);
  for (let i = 0; i < teachers.length; i += 1) {
    for (let j = i + 1; j < teachers.length; j += 1) {
      const a = teachers[i].teacher_name;
      const b = teachers[j].teacher_name;
      if (a !== b && levenshtein(normalizeAuditName(a), normalizeAuditName(b)) <= 1) {
        issues.push(auditIssue({
          severity: "WARN",
          type: "teacher_typo",
          entity: "teacher_names",
          field: "teacher_name",
          before_value: a,
          after_value: b,
          message: `教师姓名疑似变体：${a} / ${b}`,
        }));
      }
    }
  }

  const studentCounts = new Map();
  const studentGrades = new Map();
  for (const item of lessonStudents) studentCounts.set(item.studentName, (studentCounts.get(item.studentName) || 0) + 1);
  for (const item of lessonStudents) {
    if (!studentGrades.has(item.studentName)) studentGrades.set(item.studentName, new Set());
    const lessonGrade = text(item.lesson.grade);
    if (lessonGrade) studentGrades.get(item.studentName).add(lessonGrade);
  }
  for (const studentName of studentCounts.keys()) {
    const profileGrade = text(get("SELECT grade FROM students WHERE name = ?", [studentName])?.grade);
    if (profileGrade) {
      if (!studentGrades.has(studentName)) studentGrades.set(studentName, new Set());
      studentGrades.get(studentName).add(profileGrade);
    }
  }
  const studentNames = [...studentCounts.keys()];
  for (let i = 0; i < studentNames.length; i += 1) {
    for (let j = i + 1; j < studentNames.length; j += 1) {
      const a = studentNames[i];
      const b = studentNames[j];
      if (!activeStudentProfile(a) || !activeStudentProfile(b)) continue;
      const gradesA = studentGrades.get(a) || new Set();
      const gradesB = studentGrades.get(b) || new Set();
      const knownA = [...gradesA];
      const knownB = [...gradesB];
      const sameKnownGrade = knownA.length && knownB.length && knownA.some((grade) => gradesB.has(grade));
      const gradeUnknown = !knownA.length || !knownB.length;
      if (a !== b && (sameKnownGrade || gradeUnknown) && levenshtein(normalizeAuditName(a), normalizeAuditName(b)) <= 1) {
        const gradeNote = sameKnownGrade ? `（年级：${knownA.filter((grade) => gradesB.has(grade)).join("、")}）` : "（年级缺失，需人工确认）";
        issues.push(auditIssue({
          severity: "WARN",
          type: "student_typo",
          entity: "student_names",
          field: "student_name",
          before_value: a,
          after_value: b,
          message: `学生姓名疑似变体：${a} / ${b}${gradeNote}`,
          data: { grade_a: knownA.join("、"), grade_b: knownB.join("、") },
        }));
      }
    }
  }

  const usedPricing = new Set();
  const historicalStudentSubjects = studentSubjectUsageSet();
  const pricingRows = all("SELECT * FROM student_pricing ORDER BY student_name, subject");
  for (const pricing of pricingRows) {
    if (!activeStudentProfile(pricing.student_name)) continue;
    const usages = lessonStudents.filter((item) => item.studentName === pricing.student_name && item.lesson.subject === pricing.subject);
    if (!usages.length) {
      if (historicalStudentSubjects.has(`${pricing.student_name}|${pricing.subject}`)) continue;
      issues.push(auditIssue({
        severity: "WARN",
        type: "orphan_pricing",
        entity: `pricing_${pricing.id}`,
        field: "student_pricing",
        before_value: `${pricing.student_name}-${pricing.subject}`,
        message: `${pricing.student_name}-${pricing.subject} 从未在课程中使用，可能是误建的学生单价规则`,
        data: { pricing_id: pricing.id },
      }));
      continue;
    }
    usedPricing.add(`${pricing.student_name}|${pricing.subject}`);
    const latest = usages[usages.length - 1];
    const std = standardPrice(latest.lesson.grade, latest.student_count);
    const custom = num(pricing.custom_price);
    if (custom <= 0) {
      const hasCurrentNonTrialUse = usages.some((item) => deriveStatus(item.lesson) !== "试课");
      issues.push(auditIssue({
        severity: hasCurrentNonTrialUse ? "HIGH" : "MEDIUM",
        type: "zero_custom_pricing",
        entity: `pricing_${pricing.id}`,
        field: "custom_price",
        before_value: custom,
        message: `${pricing.student_name}-${pricing.subject} 学生单价规则为 0，建议设置有效规则或单节手动费用覆盖`,
        data: { pricing_id: pricing.id, student_name: pricing.student_name, subject: pricing.subject, custom_price: custom },
      }));
      continue;
    }
    if (std > 0 && Math.abs(custom - std) / std > 0.3) {
      issues.push(auditIssue({
        severity: "WARN",
        type: "price_outlier",
        entity: `pricing_${pricing.id}`,
        field: "custom_price",
        before_value: custom,
        after_value: std,
        message: `${pricing.student_name}-${pricing.subject} 学生单价规则相对标准价偏离超过 30%`,
        data: { pricing_id: pricing.id, student_name: pricing.student_name, subject: pricing.subject, custom_price: custom, standard_price: std },
      }));
    }
  }

  for (const detail of feeDetails(monthKey)) {
    if (detail.effective && num(detail.unit_price) === 0) {
      issues.push(auditIssue({
        severity: "HIGH",
        type: "price_zero",
        entity: `lesson_${detail.lesson_id}`,
        field: "unit_price",
        before_value: 0,
        message: `${detail.student_name} 的有效课时单价为 0`,
        data: { lesson_id: detail.lesson_id, student_name: detail.student_name, date: detail.date },
      }));
    }
  }

  const balanceRows = studentSummary(null, monthKey, true);
  for (const balanceIssue of studentBalanceInvariantIssues(balanceRows, monthKey)) {
    issues.push(auditIssue({
      severity: "CRITICAL",
      type: balanceIssue.type,
      entity: `student_${balanceIssue.student_name}`,
      field: "balance",
      before_value: `现金 ${balanceIssue.actual_balance} / 赠送 ${balanceIssue.gift_balance}`,
      message: `${balanceIssue.student_name} 的学生余额违反账本不变量：${balanceIssue.type}`,
      data: balanceIssue,
    }));
  }
  for (const row of balanceRows) {
    for (const warning of row.balance_warnings || []) {
      const warningValue = warning.amount ?? warning.value ?? "";
      const warningMessage = warning.type.includes("gift")
        ? `${row.student_name} 存在异常赠送扣减，已将 ${warningValue} 转入现金侧或归零处理`
        : `${row.student_name} 存在非数值余额，已归零并记录诊断`;
      issues.push(auditIssue({
        severity: "CRITICAL",
        type: warning.type,
        entity: `student_${row.student_name}`,
        field: warning.type.startsWith("cash_") ? "actual_balance" : "gift_balance",
        before_value: warningValue,
        after_value: 0,
        message: warningMessage,
        data: { student_name: row.student_name, ...warning },
      }));
    }
    if (inactiveStudentStatus(row.status) && studentBalanceOpen(row)) {
      issues.push(auditIssue({
        severity: "HIGH",
        type: "inactive_student_open_balance",
        entity: `student_${row.student_name}`,
        field: "balance",
        before_value: `${row.status} / 现金 ${row.actual_balance} / 赠送 ${row.gift_balance}`,
        message: `${row.student_name} 已标为${row.status}，但余额未清零；确认结清前仍会显示在费用汇总中`,
        data: { student_name: row.student_name, actual_balance: row.actual_balance, gift_balance: row.gift_balance },
      }));
    }
  }

  issues = visibleAuditIssues(issues, "internal");
  if (log) recordAuditIssues(runId, issues, "internal");
  const groups = {};
  for (const issue of issues) {
    if (!groups[issue.type]) groups[issue.type] = [];
    groups[issue.type].push(issue);
  }
  return { run_id: runId, month_key: monthKey, counts: severityCounts(issues), issue_count: issues.length, groups, issues };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipDateTime(date = new Date()) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

function zipStore(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const { time, day } = zipDateTime();

  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, "utf8");
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += local.length + name.length + data.length;
  }

  const centralStart = offset;
  const centralBuffer = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(centralStart, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuffer, end]);
}

function xmlEscape(value) {
  return String(value ?? "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function columnName(index) {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

function sheetXml(rows) {
  const body = rows.map((row, rIndex) => {
    const cells = row.map((value, cIndex) => {
      const ref = `${columnName(cIndex)}${rIndex + 1}`;
      if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;
      const textValue = value instanceof Date ? value.toISOString().slice(0, 10) : value;
      return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(textValue)}</t></is></c>`;
    }).join("");
    return `<row r="${rIndex + 1}">${cells}</row>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
}

function safeWorksheetName(name, fallback = "Sheet") {
  const base = text(name).replace(/[\\/?*\[\]:]/g, " ").trim().slice(0, 31);
  return base || fallback;
}

function xlsxBuffer(sheetName, rows) {
  const safeSheetName = xmlEscape(sheetName).slice(0, 31) || "Sheet1";
  return zipStore([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${safeSheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    {
      name: "xl/styles.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf xfId="0"/></cellXfs></styleSheet>`,
    },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml(rows) },
  ]);
}

function multiSheetXlsxBuffer(sheets) {
  const normalized = [];
  const used = new Set();
  for (const [index, sheet] of sheets.entries()) {
    const base = safeWorksheetName(sheet.name, `Sheet${index + 1}`);
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      const tail = `_${suffix}`;
      candidate = `${base.slice(0, 31 - tail.length)}${tail}`;
      suffix += 1;
    }
    used.add(candidate);
    normalized.push({ name: candidate, rows: Array.isArray(sheet.rows) ? sheet.rows : [] });
  }

  const worksheetOverrides = normalized.map((_, index) => (
    `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  )).join("");
  const workbookSheets = normalized.map((sheet, index) => (
    `<sheet name="${xmlEscape(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`
  )).join("");
  const worksheetRels = normalized.map((_, index) => (
    `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`
  )).join("");
  const styleRelId = normalized.length + 1;
  const files = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${worksheetOverrides}
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${workbookSheets}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${worksheetRels}
<Relationship Id="rId${styleRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
    },
    {
      name: "xl/styles.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf xfId="0"/></cellXfs></styleSheet>`,
    },
  ];
  normalized.forEach((sheet, index) => {
    files.push({ name: `xl/worksheets/sheet${index + 1}.xml`, data: sheetXml(sheet.rows) });
  });
  return zipStore(files);
}

function normalizeExportMonthKey(value) {
  const raw = text(value);
  const match = raw.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/);
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = match[3] == null ? 1 : Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
}

function exportTimestamp(date = new Date()) {
  return require('../public/business-time').formatTimestamp(date).replace(/[-:]/g, '').replace(' ', '_');
}

function backupDirPath() {
  const backupDir = path.join(dataDir, "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  return backupDir;
}

function backupRecordDto(row = {}) {
  return {
    id: row.id,
    backup_time: row.backup_time || "",
    backup_type: row.backup_type || "",
    included_months: num(row.included_months),
    filename: row.filename || "",
    file_size: num(row.file_size),
    status: row.status || "",
    message: row.message || "",
    scheduled_date: row.scheduled_date || "",
  };
}

function backupRecords(limit = 50) {
  return all(`
    SELECT *
    FROM backup_records
    ORDER BY backup_time DESC, id DESC
    LIMIT ?
  `, [Math.max(1, Math.min(200, Number(limit) || 50))]).map(backupRecordDto);
}

function backupRecordForDownload(id) {
  const row = get("SELECT * FROM backup_records WHERE id = ?", [Number(id)]);
  if (!row) return { error: "备份记录不存在", status: 404 };
  if (row.status !== "success") return { error: "该备份未成功生成，无法下载", status: 400 };
  const filePath = path.resolve(text(row.file_path));
  const backupRoot = path.resolve(backupDirPath());
  if (!filePath.startsWith(`${backupRoot}${path.sep}`)) return { error: "备份路径无效", status: 400 };
  if (!fs.existsSync(filePath)) return { error: "备份文件已不存在", status: 404 };
  return { row, filePath };
}

function teacherSalaryRows(monthKey) {
  const rows = teacherSummary(monthKey);
  const sum = field => moneyRound(rows.reduce((total, row) => total + num(row[field]), 0));
  return [
    [`${monthKey} 薪资汇总`],
    ["序号", "教师姓名", "上课课时数", "基础课薪", "绩效基数", "绩效分数", "绩效系数", "车票合计", "薪资合计", "备注"],
    ...rows.map((row, index) => [index + 1, row.teacher_name, row.lesson_count, row.base_salary, row.performance_base, row.performance_score ?? "未填写", row.performance_coefficient == null ? "未设置" : row.performance_coefficient.toFixed(2), row.transport_total, row.total_salary == null ? row.salary_pending_reason : row.total_salary, row.notes]),
    ["", "合计", sum("lesson_count"), sum("base_salary"), sum("performance_base"), "", "", sum("transport_total"), rows.some(row => row.total_salary == null) ? "待完成核算" : sum("total_salary"), ""],
  ];
}

function financeCsvRows(summary) {
  const rows = [
    ["经营概览", `${summary.range?.start || ""} 至 ${summary.range?.end || ""}`],
    [],
    ["期间汇总", "本期", "上期", "环比"],
  ];
  const overviewLabels = {
    revenue: "收入",
    gift_consumption: "赠送课消费",
    teacher_cost: "老师课时费",
    transport_cost: "交通补贴",
    operating_cost: "运营成本",
    gross_profit: "毛利",
    gross_margin: "毛利率",
    cash_in: "现金充值",
    gift_issued: "赠送发放",
    net_cash_flow: "净现金流",
  };
  for (const [key, label] of Object.entries(overviewLabels)) {
    const item = summary.overview[key];
    const delta = key === "gross_margin" ? item.mom_pp : item.mom_pct;
    rows.push([label, item.current, item.previous, delta == null ? "" : delta]);
  }
  rows.push(
    [],
    ["资金负债表", "金额"],
    ["月末沉淀现金", summary.balance_sheet.total_actual_balance],
    ["月末赠送余额", summary.balance_sheet.total_gift_balance],
    ["未缴费课时", summary.balance_sheet.unpaid_lesson_receivable],
    ["账户欠款", summary.balance_sheet.account_debt_receivable],
    ["应收合计", summary.balance_sheet.accounts_receivable],
    [],
    ["收入分布", "收入", "占比"],
    ...summary.breakdowns.by_grade.map((row) => [`年级：${row.name}`, row.revenue, row.share]),
    ...summary.breakdowns.by_subject.map((row) => [`科目：${row.name}`, row.revenue, row.share]),
    [],
    ["班型", "收入", "毛利率"],
    ...summary.breakdowns.by_class_type.map((row) => [row.class_type, row.revenue, row.gross_margin]),
    [],
    ["Top 10 学生", "课次", "消费"],
    ...summary.top_lists.top_students.map((row) => [row.student_name, row.lesson_count, row.total_fee]),
    [],
    ["老师人效", "贡献", "薪资", "ROI"],
    ...summary.breakdowns.by_teacher.map((row) => [row.teacher_name, row.revenue_contribution, row.salary_total, row.roi == null ? "" : row.roi]),
    [],
    ["风险清单", "类型", "金额/余额", "日期/参考"],
    ...summary.top_lists.account_debts.map((row) => [row.student_name, "账户欠款", row.amount, `现金余额 ${row.actual_balance}`]),
    ...summary.top_lists.low_balance.map((row) => [row.student_name, "低余额", row.actual_balance, `平均单次课费 ${row.avg_unit_price}`]),
    ...summary.top_lists.unpaid_lessons.map((row) => [row.student, "未缴费课时", row.unit_price, `${row.date} #${row.lesson_id}`]),
    [],
    ["近 6 个月趋势", "收入", "总成本", "毛利", "毛利率"],
    ...summary.trend_6m.map((row) => [row.month, row.revenue, row.total_cost, row.gross_profit, row.gross_margin]),
  );
  return rows;
}

function defaultStudentStatementRange() {
  const months = allPartitionedMonths().sort((a, b) => a.localeCompare(b));
  if (!months.length) return monthRange(getSetting("month_key"));
  return normalizeRange(months[0], monthEndKey(months[months.length - 1]));
}

function studentStatementRangeFromUrl(url) {
  const start = text(url.searchParams.get("start"));
  const end = text(url.searchParams.get("end"));
  if (start || end) return normalizeRange(start, end);
  return defaultStudentStatementRange();
}

function studentStatementData(studentName, range) {
  const name = text(studentName);
  if (!name || !range) return null;
  const details = [];
  const monthRows = [];
  const recharges = rechargesInRange(range, name);
  const months = monthsCovered(range.start, range.end);
  for (const monthKey of months) {
    const studentDetails = feeDetails(monthKey, name).filter((row) => row.date >= range.start && row.date <= range.end);
    details.push(...studentDetails);
    const effectiveDetails = studentDetails.filter((row) => row.effective);
    const monthRecharge = recharges.filter((row) => (row.event_date || row.month_key) >= monthKey && (row.event_date || row.month_key) <= monthEndKey(monthKey));
    const overlap = {
      start: range.start > monthKey ? range.start : monthKey,
      end: range.end < monthEndKey(monthKey) ? range.end : monthEndKey(monthKey),
    };
    if (effectiveDetails.length || monthRecharge.length) {
      const monthAccount = calculateStudentAccountRange(name, overlap) || {};
      monthRows.push({
        month_key: monthKey,
        lesson_count: num(monthAccount.lesson_count),
        subject_counts: Object.fromEntries(["数学", "英语", "物理", "化学"].map(subject => [subject, effectiveDetails.filter(row => row.subject === subject).length])),
        total_fee: num(monthAccount.total_fee),
        cur_recharge: num(monthAccount.cur_recharge),
        cur_gift: num(monthAccount.cur_gift),
        actual_consumption: num(monthAccount.actual_consumption),
        gift_consumption: num(monthAccount.gift_consumption),
        actual_balance: num(monthAccount.actual_balance),
        gift_balance: num(monthAccount.gift_balance),
      });
    }
  }
  const latestMonth = months.at(-1) || "";
  const latestSummary = latestMonth
    ? studentSummary(null, latestMonth, true).find((row) => row.student_name === name)
    : null;
  if (!details.length && !recharges.length && !latestSummary) return null;
  const effectiveDetails = details.filter((row) => row.effective);
  const accountRange = calculateStudentAccountRange(name, range) || {};
  return {
    student_name: name,
    range,
    summary: {
      grade: latestSummary?.grade || details.find((row) => row.grade)?.grade || "",
      lesson_count: num(accountRange.lesson_count ?? effectiveDetails.length),
      total_fee: moneyRound(accountRange.total_fee ?? effectiveDetails.reduce((sum, row) => sum + num(row.unit_price), 0)),
      cur_recharge: moneyRound(accountRange.cur_recharge ?? recharges.reduce((sum, row) => sum + num(row.cur_recharge), 0)),
      cur_gift: moneyRound(accountRange.cur_gift ?? recharges.reduce((sum, row) => sum + num(row.cur_gift), 0)),
      actual_consumption: moneyRound(accountRange.actual_consumption),
      gift_consumption: moneyRound(accountRange.gift_consumption),
      opening_actual_balance: moneyRound(accountRange.opening_actual_balance),
      opening_gift_balance: moneyRound(accountRange.opening_gift_balance),
      closing_actual_balance: moneyRound(accountRange.actual_balance),
      closing_gift_balance: moneyRound(accountRange.gift_balance),
      actual_balance: moneyRound(accountRange.actual_balance),
      gift_balance: moneyRound(accountRange.gift_balance),
      latest_month: latestMonth,
    },
    month_rows: monthRows.sort((a, b) => a.month_key.localeCompare(b.month_key)),
    details: details.sort((a, b) => `${a.date}|${a.time_slot}|${a.teacher_name}|${a.id}`.localeCompare(`${b.date}|${b.time_slot}|${b.teacher_name}|${b.id}`, "zh-Hans-CN")),
    recharges,
  };
}

function studentStatementRows(monthKey, studentName, range = null) {
  const report = studentStatementData(studentName, range || monthRange(monthKey));
  if (!report) return null;
  const { summary, details, recharges } = report;
  return [
    [`${report.range.start} 至 ${report.range.end} 学生账单`, report.student_name],
    ["学生姓名", "年级", "上课次数", "课程总费用", "期间实际充值", "期间赠送学费", "期间实际消费", "期间赠送消费", "最新实际余额", "最新赠送余额"],
    [
      report.student_name,
      summary.grade || "",
      summary.lesson_count || 0,
      summary.total_fee || 0,
      summary.cur_recharge || 0,
      summary.cur_gift || 0,
      summary.actual_consumption || 0,
      summary.gift_consumption || 0,
      summary.actual_balance || 0,
      summary.gift_balance || 0,
    ],
    [],
    ["充值明细"],
    ["日期", "现金充值", "赠送学费", "备注"],
    ...recharges.map((row) => [row.event_date || row.month_key, row.cur_recharge, row.cur_gift, row.notes]),
    [],
    ["课程明细"],
    ["日期", "星期", "时间", "授课老师", "状态", "教室", "年级", "科目", "备注", "单人费用", "费用来源"],
    ...details.map((row) => [
      row.date,
      row.weekday,
      row.time_slot,
      row.teacher_name,
      row.status,
      row.classroom,
      row.grade,
      row.subject,
      row.notes,
      row.unit_price,
      row.price_source === "manual" ? "手动"
        : row.price_source === "pending" ? "未设置"
          : "自动",
    ]),
  ];
}

function studentHistoryRows(studentName) {
  const name = text(studentName);
  if (!name) return [];
  const earliest = earliestDataMonth();
  if (earliest) withTransaction(() => refreshCarryOverAfter(earliest));
  const rows = [];
  const rechargeMonths = new Set(all(
    `SELECT DISTINCT month_key
     FROM recharge_records
     WHERE student_name = ? AND ${REAL_RECHARGE_SQL}`,
    [name],
  ).map((row) => row.month_key));
  for (const monthKey of allPartitionedMonths()) {
    const details = feeDetails(monthKey);
    const studentDetails = details.filter((row) => row.student_name === name);
    if (!studentDetails.length && !rechargeMonths.has(monthKey)) continue;
    const summary = studentSummary(details, monthKey, true).find((row) => row.student_name === name) || {};
    rows.push({
      month_key: monthKey,
      lesson_count: num(summary.lesson_count),
      total_fee: num(summary.total_fee),
      actual_balance: num(summary.actual_balance),
      gift_balance: num(summary.gift_balance),
      net_recharge: num(summary.cur_recharge),
      cur_recharge: num(summary.cur_recharge),
      cur_gift: num(summary.cur_gift),
    });
  }
  return rows.sort((a, b) => b.month_key.localeCompare(a.month_key));
}

function studentPricingScopedLessons(rows, user) {
  if (!user) return rows;
  const scoped = filterLessonsByRolePrefilter(rows, user, "studentPricing");
  const teachers = uniqueNames([...(user.bound_teacher_names || []), user.teacher_name]);
  return canonicalRole(user.role) === "teacher" ? scoped.filter(row => teachers.includes(row.teacher_name)) : scoped;
}

function studentPricingRows(monthKey, metrics = null, user = null, scope = null) {
  const readRows = (sql, params = []) => {
    if (metrics) metrics.sql_queries += 1;
    return all(sql, params);
  };
  const lessons = studentPricingScopedLessons(readRows("SELECT id, date, time_slot, teacher_name, course_type, classroom, month_key, grade, subject, student_names, student_fee_mode, status, lesson_status, course_status FROM lessons" + (scope ? " WHERE date>=? AND date<=?" : "") + " ORDER BY date, time_slot, id", scope ? [scope.start, scope.end] : []), user).filter(row => !scope || splitStudents(row.student_names).includes(scope.student));
  const names = scope ? [...new Set(lessons.flatMap(row => splitStudents(row.student_names)))] : [];
  const storedRules = readRows("SELECT * FROM student_pricing" + (scope ? ` WHERE student_name IN (${names.map(() => "?").join(",") || "NULL"})` : "") + " ORDER BY id", names);
  const { createdRules } = syncStudentPricingCandidatesFromLessons({ lessons, rules: storedRules });
  const matchesByRule = new Map(), totalsByRule = new Map();
  if (metrics) metrics.sql_queries += 1;
  const knownStatuses = new Set(historicalCourseStatusValues());
  const parsedStudentSets = new Map();
  const parseStudentSet = (value) => {
    const raw = text(value);
    if (parsedStudentSets.has(raw)) return parsedStudentSets.get(raw);
    const normalized = normalizedStudents(raw);
    const parsed = { normalized, students: splitStudents(normalized) };
    parsedStudentSets.set(raw, parsed);
    return parsed;
  };
  for (const lesson of lessons) {
    const effectiveStatus = deriveStatus(lesson, knownStatuses);
    const { students, normalized: normalizedStudentNames } = parseStudentSet(lesson.student_names);
    for (const studentName of students) {
      const key = studentPricingRuleKey({ student_name: studentName, grade: lesson.grade, subject: lesson.subject }, normalizedStudentNames);
      totalsByRule.set(key, (totalsByRule.get(key) || 0) + 1);
      if (effectiveStatus !== "已上") continue;
      if (!matchesByRule.has(key)) matchesByRule.set(key, []);
      matchesByRule.get(key).push({ ...lesson, effective_status: effectiveStatus, normalized_student_names: normalizedStudentNames, student_count: students.length });
    }
  }
  const pricingLookups = feePricingLookups(readRows, scope?.student, lessons);
  const rows = [...storedRules, ...createdRules].filter(isCompleteStudentPricingRule).filter(row => !scope || row.student_name === scope.student).filter(row => matchesByRule.has(studentPricingRuleKey(row))).map((row) => {
    const studentName = text(row.student_name);
    const grade = text(row.grade);
    const subject = text(row.subject);
    const studentNames = normalizedStudents(row.student_names);
    // The index already restricts status and all four pricing fields. Keep
    // the exact raw roster check for legacy names containing whitespace.
    const key = studentPricingRuleKey(row, studentNames);
    const matches = matchesByRule.get(key).filter(lesson => splitStudents(lesson.student_names).includes(studentName));
    const rulePrice = num(row.custom_price);
    const mismatchCount = rulePrice > 0
      ? matches.filter((lesson) => {
        const price = unitPriceFor({
          studentName,
          subject: lesson.subject,
          grade: lesson.grade,
          studentCount: lesson.student_count,
          lessonId: lesson.id,
          status: lesson.effective_status,
          studentNames: lesson.normalized_student_names,
        }, pricingLookups);
        return Math.abs(num(price.unit_price) - rulePrice) >= 0.0001;
      }).length
      : 0;
    return {
      ...row,
      rule_fee: unitPriceFor({ studentName, subject, grade, studentCount: splitStudents(studentNames).length, lessonId: matches[0]?.id, status: "已上", studentNames }, pricingLookups).baseline_price,
      grade,
      student_names: studentNames,
      lookup_key: [studentName, grade, subject, studentNames].filter(Boolean).join("-"),
      current_month_lessons: matches.filter((lesson) => lesson.month_key === monthKey).length,
      total_lessons: matches.length,
      effective_lessons: matches.length,
      all_lessons: totalsByRule.get(key) || 0,
      start_date: matches[0]?.date || "",
      end_date: matches.at(-1)?.date || "",
      course_types: SalaryWorkflow.courseTypes(matches),
      rule_source: rulePrice <= 0 ? "pending" : (mismatchCount > 0 ? "manual" : "auto"),
      price_status: studentPriceStatus(rulePrice <= 0 ? "pending" : (mismatchCount > 0 ? "manual" : "auto")),
      mismatch_lessons: mismatchCount,
    };
  });
  return rows.sort((a, b) => (
    compareGradeName(a.grade, b.grade)
    || text(a.student_name).localeCompare(text(b.student_name), "zh-Hans-CN")
    || text(a.subject).localeCompare(text(b.subject), "zh-Hans-CN")
    || text(a.student_names).localeCompare(text(b.student_names), "zh-Hans-CN")
    || Number(a.id || 0) - Number(b.id || 0)
  ));
}

function studentCourseDetailRow(row, student, statuses, lookups, user) {
  const status = deriveStatus(row, statuses);
  const price = unitPriceFor({studentName:student, subject:row.subject, grade:row.grade, studentCount:splitStudents(row.student_names).length, lessonId:row.id, status, studentNames:row.student_names}, lookups);
  return {id:row.id, teacher_name:row.teacher_name, date:row.date, time_slot:row.time_slot, classroom:row.classroom,
    status, grade:row.grade, subject:row.subject, course_type:row.course_type, student_names:row.student_names, notes:row.notes,
    unit_price:status === "已上" ? price.unit_price : null, rule_fee:status === "已上" ? price.baseline_price : null,
    can_edit_fee:status === "已上" && !userReadonly(user) && roleCan(user,"students","write") && filterLessonsByRolePrefilter([row],user,"feeDetails").length > 0};
}

function studentQueryCourseDetails(student, user, range) {
  const lessons = studentPricingScopedLessons(all("SELECT * FROM lessons WHERE date>=? AND date<=? ORDER BY date,time_slot,id",[range.start,range.end]),user)
    .filter(row=>splitStudents(row.student_names).includes(student));
  const statuses = new Set(historicalCourseStatusValues()), lookups = feePricingLookups(all,student,lessons);
  return lessons.map(row=>studentCourseDetailRow(row,student,statuses,lookups,user));
}

// One scoped read and one pricing snapshot serve every expanded group.
function studentRuleCourseDetails(rules, user, range = null, includeAll = false) {
  const groups = new Map(rules.map(rule => [Number(rule.id), []]));
  if (!rules.length) return groups;
  const byKey = new Map(rules.map(rule => [studentPricingRuleKey(rule), rule]));
  const students = [...new Set(rules.map(rule => rule.student_name))];
  const lessons = studentPricingScopedLessons(all("SELECT * FROM lessons" + (range ? " WHERE date>=? AND date<=?" : "") + " ORDER BY date,time_slot,id", range ? [range.start, range.end] : []), user);
  const statuses = new Set(historicalCourseStatusValues()), lookups = feePricingLookups(all, students.length === 1 ? students[0] : "", lessons);
  for (const row of lessons) {
    const status = deriveStatus(row, statuses), names = splitStudents(row.student_names);
    if (!includeAll && status !== "已上") continue;
    for (const student of names) {
      const rule = byKey.get(studentPricingRuleKey({...row, student_name:student}));
      if (!rule) continue;
      groups.get(Number(rule.id)).push(studentCourseDetailRow(row,student,statuses,lookups,user));
    }
  }
  return groups;
}

function saveStudentFeeOverride(lessonId, studentName, unitPrice) {
  if (unitPrice == null) db.prepare('DELETE FROM fee_overrides WHERE lesson_id=? AND student_name=?').run(lessonId,studentName);
  else db.prepare(`INSERT INTO fee_overrides(lesson_id,student_name,unit_price,updated_at)
    VALUES(?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(lesson_id,student_name) DO UPDATE SET unit_price=excluded.unit_price,updated_at=CURRENT_TIMESTAMP`).run(lessonId,studentName,unitPrice);
}

const feeRestorePreviews = new Map();
function feeRestorePlan(ids, student, user, range, mode = "restore") {
  const statuses = new Set(historicalCourseStatusValues()), lookups = feePricingLookups(all, student);
  const lessons = all(`SELECT * FROM lessons WHERE id IN (${ids.map(()=>'?').join(',')}) ORDER BY id`, ids);
  if (lessons.length !== ids.length) throw Object.assign(new Error('课程已删除，请刷新'), {status:409});
  const items = lessons.map(lesson => {
    if (!splitStudents(lesson.student_names).includes(student) || lesson.date < range.start || lesson.date > range.end || !studentPricingScopedLessons([lesson],user).length || !filterLessonsByRolePrefilter([lesson],user,'feeDetails').length)
      throw Object.assign(new Error('课程或学生不在可修改范围内'), {status:403});
    const status = deriveStatus(lesson,statuses), count=splitStudents(lesson.student_names).length;
    const price = unitPriceFor({studentName:student, subject:lesson.subject, grade:lesson.grade, studentCount:count, lessonId:lesson.id, status, studentNames:lesson.student_names},lookups);
    const override=lookups.feeOverrides.get(`${lesson.id}\u0001${student}`);
    const standard=lookups.pricingStandards.get(`${lesson.grade}\u0001${priceBucket(lesson.grade,count)}`);
    const target=price.baseline_price ?? null;
    return {lesson_id:lesson.id, student_name:student, date:lesson.date, actual:price.unit_price, target,
      difference:target == null ? null : moneyRound(target-price.unit_price),
      ...(mode === "set_actual" ? planFeeSet : planFeeRestore)({status,actual:price.unit_price,target,fallback:automaticStudentFee(lesson.student_fee_mode,price.rule_price,standard?.unit_price),hasOverride:Boolean(override)}),
      fingerprint:{lesson,override:override || null,standard:standard || null,rule:activeStudentPricingRuleForLesson({studentName:student,grade:lesson.grade,subject:lesson.subject,studentNames:lesson.student_names},lookups)}};
  });
  return {items, signature:crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex')};
}

function studentPricingWriteScopeAllowed(url, ids, user) {
  if (!url.searchParams.has('student')) return true;
  const range = studentStatementRangeFromUrl(url), student = text(url.searchParams.get('student'));
  if (!range || !student) return false;
  const allowed = new Set(studentPricingRows(resolveMonthKey(url), null, user, {student,...range}).map(row => Number(row.id)));
  return ids.every(id => allowed.has(Number(id)));
}

function studentPricingRow(monthKey, id) {
  const row = get("SELECT * FROM student_pricing WHERE id = ?", [Number(id)]);
  if (!row || !isCompleteStudentPricingRule(row)) return row;
  const studentName = text(row.student_name);
  const grade = text(row.grade);
  const subject = text(row.subject);
  const studentNames = normalizedStudents(row.student_names);
  const key = studentPricingRuleKey(row);
  const statuses = new Set(historicalCourseStatusValues());
  const matches = all("SELECT id, month_key, grade, subject, student_names, status, lesson_status, course_status FROM lessons ORDER BY id")
    .filter(lesson => deriveStatus(lesson, statuses) === "已上")
    .map((lesson) => {
      const students = splitStudents(lesson.student_names);
      return { ...lesson, normalized_student_names: normalizedStudents(lesson.student_names), student_count: students.length, students };
    })
    .filter((lesson) => lesson.students.includes(studentName) && studentPricingRuleKey({ student_name: studentName, grade: lesson.grade, subject: lesson.subject, student_names: lesson.normalized_student_names }) === key);
  const rulePrice = num(row.custom_price);
  const pricingLookups = feePricingLookups();
  const mismatchCount = rulePrice > 0 ? matches.filter((lesson) => {
    const price = unitPriceFor({ studentName, subject: lesson.subject, grade: lesson.grade, studentCount: lesson.student_count, lessonId: lesson.id, status: deriveStatus(lesson, statuses), studentNames: lesson.normalized_student_names }, pricingLookups);
    return Math.abs(num(price.unit_price) - rulePrice) >= 0.0001;
  }).length : 0;
  const source = rulePrice <= 0 ? "pending" : (mismatchCount > 0 ? "manual" : "auto");
  return { ...row, rule_fee: unitPriceFor({studentName,subject,grade,studentNames,studentCount:splitStudents(studentNames).length,lessonId:matches[0]?.id,status:"已上"},pricingLookups).baseline_price, grade, student_names: studentNames, lookup_key: [studentName, grade, subject, studentNames].filter(Boolean).join("-"), current_month_lessons: matches.filter((lesson) => lesson.month_key === monthKey).length, total_lessons: matches.length, rule_source: source, price_status: studentPriceStatus(source), mismatch_lessons: mismatchCount };
}

function recomputePricing(body) {
  const studentName = text(body.student_name);
  const subject = text(body.subject);
  const monthKey = text(body.month_key || getSetting("month_key"));
  if (!studentName || !subject || !validMonthKey(monthKey)) {
    return { error: "student_name, subject and month_key are required", status: 400 };
  }
  return withTransaction(() => {
    const lessons = all(
      "SELECT * FROM lessons WHERE month_key = ? AND subject = ? ORDER BY date, teacher_name, time_slot, sort_order, id",
      [monthKey, subject],
    ).filter((lesson) => splitStudents(lesson.student_names).includes(studentName));
    let oldTotal = 0;
    let newTotal = 0;
    let clearedOverrides = 0;
    for (const lesson of lessons) {
      const names = splitStudents(lesson.student_names);
      const oldPrice = unitPriceFor({
        studentName,
        subject: lesson.subject,
        grade: lesson.grade,
        studentCount: names.length,
        lessonId: lesson.id,
        status: deriveStatus(lesson),
        studentNames: lesson.student_names,
      });
      oldTotal += num(oldPrice.unit_price);
      const removed = db.prepare("DELETE FROM fee_overrides WHERE lesson_id = ? AND student_name = ?").run(lesson.id, studentName);
      clearedOverrides += removed.changes || 0;
      const newPrice = unitPriceFor({
        studentName,
        subject: lesson.subject,
        grade: lesson.grade,
        studentCount: names.length,
        lessonId: lesson.id,
        status: deriveStatus(lesson),
        studentNames: lesson.student_names,
      });
      newTotal += num(newPrice.unit_price);
    }
    db.prepare(`
      INSERT INTO audit_logs(run_id, source, severity, entity, field, before_value, after_value, status, notes)
      VALUES (?, 'pricing_recompute', 'info', ?, 'unit_price', ?, ?, 'fixed', ?)
    `).run(
      `pricing_recompute_${Date.now()}`,
      `${studentName} / ${subject} / ${monthKey}`,
      `旧价合计 ¥${oldTotal}`,
      `新价合计 ¥${newTotal}`,
      `重算 ${lessons.length} 节课，清除 ${clearedOverrides} 条手填覆盖`,
    );
    return {
      affected: lessons.length,
      cleared_overrides: clearedOverrides,
      old_total: oldTotal,
      new_total: newTotal,
      audit_log_id: Number(get("SELECT last_insert_rowid() AS id").id),
    };
  });
}

function applyStudentPricingRulesToDetails(items) {
  const normalizedItems = [];
  const seen = new Set();
  for (const item of items || []) {
    const lessonId = Number(item.lesson_id);
    const studentName = text(item.student_name);
    const key = `${lessonId}\u0001${studentName}`;
    if (!lessonId || !studentName || seen.has(key)) continue;
    seen.add(key);
    normalizedItems.push({ lesson_id: lessonId, student_name: studentName });
  }
  if (!normalizedItems.length) return { error: "请选择要按规则更新的费用明细", status: 400 };
  return withTransaction(() => {
    const updatedDetails = [];
    const skippedDetails = [];
    for (const item of normalizedItems) {
      const lesson = get("SELECT * FROM lessons WHERE id = ?", [item.lesson_id]);
      if (!lesson) {
        skippedDetails.push({ ...item, reason: "lesson_not_found" });
        continue;
      }
      if (!isCompletedLesson(lesson)) {
        skippedDetails.push({ ...item, reason: "not_completed" });
        continue;
      }
      if (!splitStudents(lesson.student_names).includes(item.student_name)) {
        skippedDetails.push({ ...item, reason: "student_not_in_lesson" });
        continue;
      }
      const rule = activeStudentPricingRuleForLesson({
        studentName: item.student_name,
        grade: lesson.grade,
        subject: lesson.subject,
        studentNames: lesson.student_names,
      });
      if (!rule || num(rule.custom_price) <= 0) {
        skippedDetails.push({ ...item, reason: "no_active_rule" });
        continue;
      }
      const unitPrice = moneyRound(num(rule.custom_price));
      db.prepare(`
        INSERT INTO fee_overrides(lesson_id, student_name, unit_price, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(lesson_id, student_name) DO UPDATE SET
          unit_price = excluded.unit_price,
          updated_at = CURRENT_TIMESTAMP
      `).run(item.lesson_id, item.student_name, unitPrice);
      updatedDetails.push({
        ...item,
        unit_price: unitPrice,
        pricing_rule_id: Number(rule.id),
      });
    }
    return {
      updatedCount: updatedDetails.length,
      skippedCount: skippedDetails.length,
      updatedDetails,
      skippedDetails,
    };
  });
}

function bootstrapLookups(currentLessonLookups = usedLessonLookups(), settings = courseTypeSettings()) {
  return {
    course_type_grades: COURSE_TYPE_GRADES,
    course_types: { junior: courseTypeOptions("初一", settings), senior: courseTypeOptions("高一", settings) },
    lesson_status: LESSON_STATUS,
    course_status: COURSE_STATUS,
    status: CourseStatus.candidates([...courseStatusValues(), ...(currentLessonLookups.statuses || [])]),
    classrooms: currentLessonLookups.classrooms || [],
    subjects: currentLessonLookups.subjects || [],
    times: currentLessonLookups.times || [],
    grades: GRADES,
    staff_roles: STAFF_ROLES,
    expense_categories: EXPENSE_CATEGORIES,
    attendance_status: ATTENDANCE_STATUS,
  };
}

function buildBootstrapLite(monthKey, includeInactive = false) {
  const settings = Object.fromEntries(all("SELECT key, value FROM settings").map((row) => [row.key, row.value]));
  const currentLessonLookups = usedLessonLookups();
  settings.month_key = monthKey;
  return {
    active_month_key: monthKey,
    settings,
    lookups: bootstrapLookups(currentLessonLookups, settings),
    teachers: teachersForMonth(monthKey, includeInactive),
    students: studentsForMonth(monthKey, includeInactive),
    used_lesson_lookups: currentLessonLookups,
    pricing_standards: all("SELECT * FROM pricing_standards ORDER BY grade, student_count"),
    student_pricing: [],
    lessons: [],
    recharges: [],
    opening_balances: [],
    derived: {
      fee_details: [],
      student_summary: [],
      student_summary_to_date: [],
      teacher_summary: [],
      teacher_month_weeks: teacherMonthWeeks(monthKey),
    },
  };
}

function buildBootstrap(monthKey, includeInactive = false) {
  syncStudentsFromLessons();
  syncTeachersFromLessons();
  withTransaction(() => {
    ensureCarryOverChain(monthKey);
  });
  syncStudentPricingCandidatesFromLessons();
  const details = feeDetails(monthKey);
  const settings = Object.fromEntries(all("SELECT key, value FROM settings").map((row) => [row.key, row.value]));
  const currentLessonLookups = usedLessonLookups();
  settings.month_key = monthKey;
  return {
    active_month_key: monthKey,
    settings,
    lookups: bootstrapLookups(currentLessonLookups, settings),
    teachers: teachersForMonth(monthKey, includeInactive),
    students: studentsForMonth(monthKey, includeInactive),
    used_lesson_lookups: currentLessonLookups,
    pricing_standards: all("SELECT * FROM pricing_standards ORDER BY grade, student_count"),
    student_pricing: studentPricingRows(monthKey),
    lessons: all("SELECT *, ? AS weekday FROM lessons WHERE month_key = ? ORDER BY date, teacher_name, time_slot, sort_order, id", ["", monthKey]),
    recharges: all(`SELECT * FROM recharge_records WHERE month_key = ? AND ${REAL_RECHARGE_SQL} ORDER BY student_name, recharge_date, id`, [monthKey]),
    opening_balances: openingBalanceRows(),
    derived: {
      fee_details: details,
      student_summary: studentSummary(details, monthKey, includeInactive),
      student_summary_to_date: studentSummaryToDate(monthKey, includeInactive),
      teacher_summary: teacherSummary(monthKey, includeInactive),
      teacher_month_weeks: teacherMonthWeeks(monthKey),
    },
  };
}

function bootstrap(monthKey, includeInactive = false) {
  const key = cacheKey(monthKey, includeInactive ? "1" : "0");
  return cachedDerived(
    "bootstrap",
    key,
    `bootstrap month=${monthKey} includeInactive=${includeInactive ? 1 : 0}`,
    () => buildBootstrap(monthKey, includeInactive),
  );
}

function lessonsInDateRange(start, end) {
  const range = normalizeRange(start, end);
  if (!range) return null;
  return all(
    `SELECT *, '' AS weekday FROM lessons
     WHERE date >= ? AND date <= ?
     ORDER BY date, teacher_name, time_slot, classroom, sort_order, id`,
    [range.start, range.end],
  );
}

function normalizedStudents(value) {
  return normalizeStoredStudentSet(value);
}

function uniqueNames(values) {
  return [...new Set((values || []).map((value) => text(value).replace(/\s+/g, "")).filter(Boolean))];
}

function syncClassGroupsFromSources() {
  const upsert = db.prepare(`
    INSERT INTO class_groups(teacher, grade, subject, students_key, students_display, course_type)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(teacher, grade, subject, students_key) DO UPDATE SET
      course_type = CASE WHEN TRIM(COALESCE(class_groups.course_type,''))='' THEN excluded.course_type ELSE class_groups.course_type END,
      students_display = CASE
        WHEN TRIM(COALESCE(class_groups.students_display, '')) = '' THEN excluded.students_display
        ELSE class_groups.students_display
      END
  `);
  const seen = new Set();
  const feed = (row) => {
    const identity = classGroupIdentity(row);
    if (!identity.teacher || !identity.grade || !identity.subject || !identity.students_key) return;
    const key = classGroupLookupKey(identity);
    if (seen.has(key)) return;
    seen.add(key);
    upsert.run(identity.teacher, identity.grade, identity.subject, identity.students_key, identity.students_display, text(row.course_type) || defaultCourseType(identity.grade, identity.students_key));
  };
  withTransaction(() => {
    all(`
      SELECT teacher_name, grade, subject, student_names, course_type, MIN(id) AS first_id
      FROM lessons
      WHERE TRIM(COALESCE(teacher_name, '')) <> ''
        AND TRIM(COALESCE(grade, '')) <> ''
        AND TRIM(COALESCE(subject, '')) <> ''
        AND TRIM(COALESCE(student_names, '')) <> ''
      GROUP BY teacher_name, grade, subject, student_names
      ORDER BY teacher_name, grade, subject, student_names
    `).forEach(feed);
    all(`
      SELECT teacher_name, grade, subject, student_names
      FROM teacher_salary_rules
      WHERE TRIM(COALESCE(teacher_name, '')) <> ''
        AND TRIM(COALESCE(grade, '')) <> ''
        AND TRIM(COALESCE(subject, '')) <> ''
        AND TRIM(COALESCE(student_names, '')) <> ''
      ORDER BY teacher_name, grade, subject, student_names, id
    `).forEach(feed);
  });
}

function classGroupCourseRows(user, summary = false) {
  // Include every field used by role prefilters. Details still receive the full row.
  const fields = summary ? "id,teacher_name,grade,subject,student_names,course_type,date,classroom,notes,status,lesson_status,course_status" : "*";
  let rows = all(`SELECT ${fields} FROM lessons ORDER BY date,time_slot,id`);
  if (user) {
    rows = filterLessonsByRolePrefilter(rows, user, "classGroups");
    if (canonicalRole(user.role) === "teacher") {
      const teachers = new Set(uniqueNames([...(user.bound_teacher_names || []), user.teacher_name]));
      rows = rows.filter(row => teachers.has(text(row.teacher_name)));
    }
  }
  return rows;
}

function classGroupRows(user = null) {
  syncClassGroupsFromSources();
  const metadata = all("SELECT * FROM class_groups ORDER BY teacher,grade,subject,id");
  const byIdentity = new Map(metadata.map(row => [SalaryWorkflow.classKey({ ...row, teacher_name: row.teacher, student_names: row.students_key || row.students_display }), row]));
  const groups = new Map();
  for (const lesson of classGroupCourseRows(user, true)) {
    const key = SalaryWorkflow.classKey(lesson);
    const record = byIdentity.get(key);
    if (!record || !text(record.teacher) || !text(record.grade) || !text(record.subject) || !text(record.students_key || record.students_display)) continue;
    if (!groups.has(key)) groups.set(key, { ...record, id: String(record.id), metadata_id: record.id, course_type: lesson.course_type, group_key: key, lesson_ids: [], course_count: 0 });
    const group = groups.get(key);
    SalaryWorkflow.addClassLesson(group, lesson);
  }
  // Name metadata stays persisted, but the management view contains actual course groups only.
  return [...groups.values()].sort(SalaryWorkflow.compareClasses);
}

function classGroupLookupMap() {
  syncClassGroupsFromSources();
  const map = new Map();
  for (const row of all("SELECT * FROM class_groups WHERE TRIM(COALESCE(class_name, '')) <> ''")) {
    map.set(classGroupLookupKey(row), text(row.class_name));
  }
  return map;
}

function updateClassGroupName(body = {}) {
  const id = Number(body.id);
  const className = text(body.class_name);
  if (Object.hasOwn(body, "course_type")) return { error: "请通过班级课程类型专用接口修改", status: 400 };
  if (id) {
    const before = get("SELECT * FROM class_groups WHERE id = ?", [id]);
    if (!before) return { error: "班级不存在", status: 404 };
    let courseType;
    try { courseType = resolveCourseType({ ...before, ...body }, before); } catch (error) { return { error: error.message, status: 400 }; }
    db.prepare("UPDATE class_groups SET class_name = ?, course_type=?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(Object.hasOwn(body, "class_name") ? className : before.class_name, courseType, id);
    return { before, after: get("SELECT * FROM class_groups WHERE id = ?", [id]) };
  }
  const identity = classGroupIdentity(body);
  if (!identity.teacher || !identity.grade || !identity.subject || !identity.students_key) {
    return { error: "老师、年级、科目和学生集合不能为空", status: 400 };
  }
  const before = get(`
    SELECT * FROM class_groups
    WHERE teacher = ? AND grade = ? AND subject = ? AND students_key = ?
  `, [identity.teacher, identity.grade, identity.subject, identity.students_key]);
  let courseType;
  try { courseType = resolveCourseType({ ...identity, ...body, course_type: body.course_type ?? before?.course_type }, before); } catch (error) { return { error: error.message, status: 400 }; }
  db.prepare(`
    INSERT INTO class_groups(teacher, grade, subject, students_key, students_display, class_name, course_type, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(teacher, grade, subject, students_key) DO UPDATE SET
      students_display = excluded.students_display,
      class_name = excluded.class_name,
      course_type = excluded.course_type,
      updated_at = CURRENT_TIMESTAMP
  `).run(identity.teacher, identity.grade, identity.subject, identity.students_key, identity.students_display, className, courseType);
  const after = get(`
    SELECT * FROM class_groups
    WHERE teacher = ? AND grade = ? AND subject = ? AND students_key = ?
  `, [identity.teacher, identity.grade, identity.subject, identity.students_key]);
  return { before, after };
}

function decorateLessonClassName(lesson = {}, classMap = classGroupLookupMap()) {
  const className = classMap.get(classGroupLookupKey(lesson)) || "";
  const students = StudentDisplay.text(lesson.student_names);
  return className ? `${className}：${students}` : students;
}

function courseClassKey(row) {
  return [
    text(row.grade),
    text(row.subject),
    normalizedStudents(row.student_names),
    text(row.teacher_name),
  ].join("+");
}

function teacherSalaryRuleKey(row) {
  return [
    text(row.teacher_name),
    text(row.grade),
    text(row.subject),
    normalizedStudents(row.student_names),
  ].join("\u0001");
}

function teacherSalaryRules() {
  return all(`
    SELECT *
    FROM teacher_salary_rules
    ORDER BY teacher_name,
      CASE grade
        WHEN '初一' THEN 1
        WHEN '初二' THEN 2
        WHEN '初三' THEN 3
        WHEN '高一' THEN 4
        WHEN '高二' THEN 5
        WHEN '高三' THEN 6
        ELSE 99
      END,
      grade, subject, student_names, id
  `).map((row) => {
    const activation = teacherSalaryRuleActivation(row);
    return {
      ...row,
      price_status: activation.enabled && optionalNumber(row.salary_per_unit) != null ? "已设置" : "未设置",
      effective_is_active: activation.enabled,
      activation_source: activation.source,
    };
  });
}

function matchingTeacherSalaryRulesForLesson(lesson, rules = null) {
  const teacherName = text(lesson.teacher_name);
  const grade = text(lesson.grade);
  const subject = text(lesson.subject);
  const studentNames = normalizedStudents(lesson.student_names);
  if (!teacherName || !grade || !subject || !studentNames) return [];
  const candidates = rules || all(`
    SELECT *
    FROM teacher_salary_rules
    WHERE teacher_name = ? AND grade = ? AND subject = ?
    ORDER BY id DESC
  `, [teacherName, grade, subject]);
  return candidates
    .filter((rule) => (
      text(rule.teacher_name) === teacherName
      && text(rule.grade) === grade
      && text(rule.subject) === subject
      && normalizedStudents(rule.student_names) === studentNames
    ))
    .sort((left, right) => Number(right.id) - Number(left.id));
}

function activeTeacherSalaryRuleForLesson(lesson, rules = null) {
  return matchingTeacherSalaryRulesForLesson(lesson, rules)
    .find((rule) => teacherSalaryRuleActivation(rule).enabled && optionalNumber(rule.salary_per_unit) != null) || null;
}

function normalizeTeacherSalaryRuleInput(body, current = {}) {
  const teacherName = Object.prototype.hasOwnProperty.call(body, "teacher_name") ? text(body.teacher_name) : text(current.teacher_name);
  const grade = Object.prototype.hasOwnProperty.call(body, "grade") ? text(body.grade) : text(current.grade);
  const subject = Object.prototype.hasOwnProperty.call(body, "subject") ? text(body.subject) : text(current.subject);
  const studentNames = Object.prototype.hasOwnProperty.call(body, "student_names")
    ? normalizedStudents(body.student_names)
    : normalizedStudents(current.student_names);
  const salaryPerUnit = Object.prototype.hasOwnProperty.call(body, "salary_per_unit")
    ? optionalNumber(body.salary_per_unit)
    : optionalNumber(current.salary_per_unit);
  const unitHoursValue = Object.prototype.hasOwnProperty.call(body, "unit_hours")
    ? optionalNumber(body.unit_hours)
    : optionalNumber(current.unit_hours);
  const unitHours = unitHoursValue == null ? 2 : unitHoursValue;
  const activeProvided = Object.prototype.hasOwnProperty.call(body, "is_active");
  const requestedActive = activeProvided
    ? ![false, 0, "0", "-1", "false", "停用", "禁用"].includes(body.is_active)
    : teacherSalaryRuleActivation({ ...current, salary_per_unit: salaryPerUnit }).enabled;
  const isActive = requestedActive ? 1 : -1;
  if (!teacherName || !grade || !subject || !studentNames) {
    return { error: "老师、年级、科目和学生集合均为必填项", status: 400 };
  }
  const nameError = teacherNameError(teacherName, { required: true });
  if (nameError) return { error: nameError, status: 400 };
  if (salaryPerUnit == null || salaryPerUnit < 0 || salaryPerUnit > 100000) {
    return { error: "每课时薪资必须是 0 到 100000 之间的有效数字", status: 400 };
  }
  if (!Number.isFinite(unitHours) || unitHours <= 0) {
    return { error: "课时小时数必须是大于 0 的有效数字", status: 400 };
  }
  return {
    teacher_name: teacherName,
    grade,
    subject,
    student_names: studentNames,
    salary_per_unit: moneyRound(salaryPerUnit),
    unit_hours: unitHours,
    is_active: isActive,
    notes: Object.prototype.hasOwnProperty.call(body, "notes") ? text(body.notes) : text(current.notes),
  };
}

function activeTeacherSalaryRuleConflict(rule, excludeId = 0) {
  return get(`
    SELECT *
    FROM teacher_salary_rules
    WHERE teacher_name = ?
      AND grade = ?
      AND subject = ?
      AND student_names = ?
      AND id <> ?
    LIMIT 1
  `, [rule.teacher_name, rule.grade, rule.subject, rule.student_names, Number(excludeId) || 0]);
}

function createTeacherSalaryRule(body) {
  const rule = normalizeTeacherSalaryRuleInput(body);
  if (rule.error) return rule;
  if (activeTeacherSalaryRuleConflict(rule)) {
    return { error: "相同老师、年级、科目和学生集合的薪资规则已存在", status: 409 };
  }
  const result = db.prepare(`
    INSERT INTO teacher_salary_rules(
      teacher_name, grade, subject, student_names, salary_per_unit, unit_hours, is_active, notes
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rule.teacher_name,
    rule.grade,
    rule.subject,
    rule.student_names,
    rule.salary_per_unit,
    rule.unit_hours,
    rule.is_active,
    rule.notes,
  );
  return get("SELECT * FROM teacher_salary_rules WHERE id = ?", [Number(result.lastInsertRowid)]);
}

function updateTeacherSalaryRule(id, body) {
  const current = get("SELECT * FROM teacher_salary_rules WHERE id = ?", [Number(id)]);
  if (!current) return { error: "薪资规则不存在", status: 404 };
  const rule = normalizeTeacherSalaryRuleInput(body, current);
  if (rule.error) return rule;
  if (activeTeacherSalaryRuleConflict(rule, id)) {
    return { error: "相同老师、年级、科目和学生集合的薪资规则已存在", status: 409 };
  }
  db.prepare(`
    UPDATE teacher_salary_rules
    SET teacher_name = ?, grade = ?, subject = ?, student_names = ?,
        salary_per_unit = ?, unit_hours = ?, is_active = ?, notes = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    rule.teacher_name,
    rule.grade,
    rule.subject,
    rule.student_names,
    rule.salary_per_unit,
    rule.unit_hours,
    rule.is_active,
    rule.notes,
    Number(id),
  );
  return get("SELECT * FROM teacher_salary_rules WHERE id = ?", [Number(id)]);
}

function deactivateTeacherSalaryRule(id) {
  const current = get("SELECT * FROM teacher_salary_rules WHERE id = ?", [Number(id)]);
  if (!current) return { error: "薪资规则不存在", status: 404 };
  db.prepare(`
    UPDATE teacher_salary_rules
    SET is_active = -1, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(Number(id));
  return get("SELECT * FROM teacher_salary_rules WHERE id = ?", [Number(id)]);
}

function syncTeacherSalaryRuleCandidatesFromLessons() {
  return withTransaction(() => {
    const existingKeys = new Set(teacherSalaryRules().map((rule) => teacherSalaryRuleKey(rule)));
    const seenLessonKeys = new Set();
    const skippedReasons = new Map();
    const insert = db.prepare(`
      INSERT INTO teacher_salary_rules(
        teacher_name, grade, subject, student_names, salary_per_unit, unit_hours, is_active, notes
      )
      VALUES (?, ?, ?, ?, 0, 2, 0, ?)
    `);
    let createdCount = 0;
    let existingCount = 0;
    let scannedLessonCount = 0;
    const createdRules = [];
    for (const lesson of all(`
      SELECT teacher_name, grade, subject, student_names
      FROM lessons
      ORDER BY teacher_name, grade, subject, student_names, id
    `)) {
      scannedLessonCount += 1;
      const candidate = {
        teacher_name: text(lesson.teacher_name),
        grade: text(lesson.grade),
        subject: text(lesson.subject),
        student_names: normalizedStudents(lesson.student_names),
      };
      const missing = [];
      if (!candidate.teacher_name) missing.push("缺少老师");
      if (!candidate.grade) missing.push("缺少年级");
      if (!candidate.subject) missing.push("缺少科目");
      if (!candidate.student_names) missing.push("缺少学生");
      if (missing.length) {
        const reason = missing.join("、");
        skippedReasons.set(reason, (skippedReasons.get(reason) || 0) + 1);
        continue;
      }
      const key = teacherSalaryRuleKey(candidate);
      if (seenLessonKeys.has(key)) continue;
      seenLessonKeys.add(key);
      if (existingKeys.has(key)) {
        existingCount += 1;
        continue;
      }
      const result = insert.run(
        candidate.teacher_name,
        candidate.grade,
        candidate.subject,
        candidate.student_names,
        "",
      );
      const created = get("SELECT * FROM teacher_salary_rules WHERE id = ?", [Number(result.lastInsertRowid)]);
      createdRules.push(created);
      existingKeys.add(key);
      createdCount += 1;
    }
    return {
      scannedLessonCount,
      uniqueCandidateCount: seenLessonKeys.size,
      createdCount,
      existingCount,
      skippedCount: [...skippedReasons.values()].reduce((sum, count) => sum + count, 0),
      skippedReasons: [...skippedReasons.entries()].map(([reason, count]) => ({ reason, count })),
      createdRules,
    };
  });
}

function parseLessonHours(timeSlot) {
  const range = parseTimeRange(timeSlot);
  if (!range) return null;
  const hours = (range.end - range.start) / 60;
  return Number.isFinite(hours) && hours > 0 ? hours : null;
}

function lessonSalaryUnits(timeSlot, unitHours = 2) {
  const normalizedUnitHours = optionalNumber(unitHours);
  if (normalizedUnitHours == null || normalizedUnitHours <= 0) {
    return { hours: null, units: null, warning: "规则课时口径无效" };
  }
  const hours = parseLessonHours(timeSlot);
  if (hours == null) {
    return {
      hours: null,
      units: null,
      warning: "课程时长无法识别",
    };
  }
  return { hours, units: hours / normalizedUnitHours, warning: "" };
}

function calculateTeacherSalaryFromRule(rule, lesson) {
  if (!rule) return null;
  const unitResult = lessonSalaryUnits(lesson.time_slot, rule.unit_hours);
  if (unitResult.units == null) return null;
  return {
    rule_id: Number(rule.id),
    salary: moneyRound(num(rule.salary_per_unit) * unitResult.units),
    salary_per_unit: num(rule.salary_per_unit),
    unit_hours: num(rule.unit_hours),
    lesson_hours: unitResult.hours,
    lesson_units: unitResult.units,
    warning: unitResult.warning,
  };
}

function teacherSalaryMatchDiagnostics(lesson, rules, matchingRules = []) {
  const teacher = text(lesson.teacher_name);
  const grade = text(lesson.grade);
  const subject = text(lesson.subject);
  const students = normalizedStudents(lesson.student_names);
  const sameTeacher = rules.filter((rule) => text(rule.teacher_name) === teacher);
  const sameGrade = sameTeacher.filter((rule) => text(rule.grade) === grade);
  const sameSubject = sameGrade.filter((rule) => text(rule.subject) === subject);
  const reference = matchingRules[0] || sameSubject[0] || sameGrade[0] || sameTeacher[0] || null;
  const activation = reference ? teacherSalaryRuleActivation(reference) : null;
  const dateState = reference ? teacherSalaryRuleDateState(reference, lesson) : null;
  const duration = parseLessonHours(lesson.time_slot);
  return {
    teacher: sameTeacher.length ? "匹配" : "不匹配",
    grade: sameGrade.length ? "匹配" : "不匹配",
    subject: sameSubject.length ? "匹配" : "不匹配",
    students: sameSubject.some((rule) => normalizedStudents(rule.student_names) === students) ? "匹配" : "不匹配",
    rule_status: activation ? (activation.enabled ? "启用" : "停用") : "无规则",
    rule_date: dateState?.status || "无规则",
    lesson_duration: duration == null ? "无法识别" : "可计算",
    course_status: isCompletedLesson(lesson) ? "参与计薪" : "不参与计薪",
  };
}

function resolveTeacherSalaryRuleForLesson(lesson, rules = null) {
  const availableRules = rules || teacherSalaryRules();
  const matchingRules = matchingTeacherSalaryRulesForLesson(lesson, availableRules);
  const diagnostics = teacherSalaryMatchDiagnostics(lesson, availableRules, matchingRules);
  const payrollEligible = isCompletedLesson(lesson);
  if (!matchingRules.length) {
    let reason = "未找到教师、年级、科目和学生集合完全一致的规则";
    if (diagnostics.teacher === "不匹配") reason = "未找到教师完全一致的规则";
    else if (diagnostics.grade === "不匹配") reason = "未找到年级完全一致的规则";
    else if (diagnostics.subject === "不匹配") reason = "未找到科目完全一致的规则";
    else if (diagnostics.students === "不匹配") reason = "未找到学生集合完全一致的规则";
    return {
      status: "not_matched",
      reason,
      calculation: null,
      rule: null,
      payroll_eligible: payrollEligible,
      diagnostics,
    };
  }
  const usableRules = [];
  let firstUnavailable = null;
  for (const candidate of matchingRules) {
    const activation = teacherSalaryRuleActivation(candidate);
    const dateState = teacherSalaryRuleDateState(candidate, lesson);
    const amount = optionalNumber(candidate.salary_per_unit);
    const unitHours = optionalNumber(candidate.unit_hours);
    if (!activation.enabled) {
      firstUnavailable ||= { rule: candidate, reason: "规则已停用" };
    } else if (!dateState.usable) {
      firstUnavailable ||= { rule: candidate, reason: dateState.reason };
    } else if (amount == null || amount < 0) {
      firstUnavailable ||= { rule: candidate, reason: "规则金额无效" };
    } else if (unitHours == null || unitHours <= 0) {
      firstUnavailable ||= { rule: candidate, reason: "规则课时口径无效" };
    } else {
      usableRules.push(candidate);
    }
  }
  if (usableRules.length > 1) {
    return {
      status: "ambiguous",
      reason: "存在多条完全匹配的有效规则",
      calculation: null,
      rule: null,
      payroll_eligible: payrollEligible,
      diagnostics: { ...diagnostics, rule_status: "多条有效规则" },
    };
  }
  const rule = usableRules[0] || null;
  if (!rule) {
    return {
      status: "rule_unavailable",
      reason: firstUnavailable?.reason || "匹配规则当前不可用",
      calculation: null,
      rule: firstUnavailable?.rule || matchingRules[0],
      payroll_eligible: payrollEligible,
      diagnostics,
    };
  }
  const calculation = calculateTeacherSalaryFromRule(rule, lesson);
  if (!calculation) {
    return {
      status: "calculation_error",
      reason: parseLessonHours(lesson.time_slot) == null ? "课程时长无法识别" : "规则薪资无法计算",
      calculation: null,
      rule,
      payroll_eligible: payrollEligible,
      diagnostics,
    };
  }
  return {
    status: "matched",
    reason: payrollEligible ? "" : "当前课程状态不参与教师计薪",
    calculation,
    rule,
    payroll_eligible: payrollEligible,
    diagnostics,
  };
}

function teacherDetailLessonRuleData(lesson, rules = null) {
  const resolved = resolveTeacherSalaryRuleForLesson(lesson, rules);
  const calculated = resolved.calculation;
  return {
    ...lesson,
    teacher_salary_rule_status: resolved.status,
    teacher_salary_rule_reason: resolved.reason,
    rule_match_status: resolved.status,
    rule_match_reason: resolved.reason,
    payroll_eligible: resolved.payroll_eligible,
    rule_match_diagnostics: resolved.diagnostics,
    rule_salary: calculated ? calculated.salary : null,
    rule_salary_per_2h: calculated
      ? moneyRound(calculated.salary_per_unit * (2 / calculated.unit_hours))
      : null,
    rule_id: calculated ? calculated.rule_id : (resolved.rule ? Number(resolved.rule.id) : null),
    rule_salary_rule_id: calculated ? calculated.rule_id : (resolved.rule ? Number(resolved.rule.id) : null),
    rule_salary_per_unit: calculated ? calculated.salary_per_unit : optionalNumber(resolved.rule?.salary_per_unit),
    rule_salary_unit_hours: calculated ? calculated.unit_hours : optionalNumber(resolved.rule?.unit_hours),
    rule_salary_lesson_hours: calculated ? calculated.lesson_hours : null,
    rule_salary_warning: calculated ? calculated.warning : "",
  };
}

function teacherDetailLessonRows(rows = []) {
  const rules = teacherSalaryRules();
  return rows.map((lesson) => ({ ...teacherDetailLessonRuleData(lesson, rules), ...salaryStore.resolve(lesson, rules) }));
}

function resolvedTeacherSalaryForLesson(data, options = {}) {
  if (!isCompletedLesson(data)) {
    return {
      teacher_salary: 0,
      teacher_salary_source: "empty",
      teacher_salary_rule_id: null,
      warning: "",
    };
  }
  const teacherSalary = optionalNumber(data.teacher_salary);
  const explicitSalary = data.teacher_salary_present === true
    || (
      data.teacher_salary_present !== false
      && Object.prototype.hasOwnProperty.call(data, "teacher_salary")
      && teacherSalary !== null
    );
  if (explicitSalary && teacherSalary !== null) {
    return {
      teacher_salary: teacherSalary,
      teacher_salary_source: text(data.teacher_salary_source) || text(options.explicitSource) || "manual",
      teacher_salary_rule_id: optionalNumber(data.teacher_salary_rule_id),
      warning: "",
    };
  }
  if (options.autoTeacherSalary !== false) {
    const rule = activeTeacherSalaryRuleForLesson(data);
    const calculated = calculateTeacherSalaryFromRule(rule, data);
    if (calculated) {
      return {
        teacher_salary: calculated.salary,
        teacher_salary_source: "auto",
        teacher_salary_rule_id: calculated.rule_id,
        warning: calculated.warning,
      };
    }
  }
  return {
    teacher_salary: null,
    teacher_salary_source: "empty",
    teacher_salary_rule_id: null,
    warning: "",
  };
}

function lessonAllowedForTeacherDetail(user, lesson) {
  if (!lesson) return false;
  if (canonicalRole(user?.role) === "teacher") {
    const bindings = new Set(userTeacherBindings(user?.id));
    if (!bindings.size && text(user?.teacher_name)) bindings.add(text(user.teacher_name));
    if (!bindings.has(text(lesson.teacher_name))) return false;
  }
  const preset = rolePrefilterForView(user, "teacherDetail");
  return lessonMatchesRolePrefilter(lesson, preset);
}

function normalizeSelectedLessonIds(lessonIds) {
  const inputs = Array.isArray(lessonIds) ? lessonIds : [];
  const seen = new Set();
  const normalized = [];
  for (const rawId of inputs) {
    const rawKey = typeof rawId === "string" ? rawId.trim() : String(rawId);
    const numberId = Number(rawId);
    const valid = Number.isSafeInteger(numberId) && numberId > 0 && rawKey !== "";
    const key = valid ? `id:${numberId}` : `invalid:${rawKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push({ raw_id: rawId, lesson_id: valid ? numberId : null, valid });
  }
  return normalized;
}

function applyTeacherSalaryRulesToLessons(lessonIds, user) {
  const selected = normalizeSelectedLessonIds(lessonIds);
  if (!selected.length) return { error: "请至少选择一条课程记录", status: 400 };
  if (selected.length > 500) return { error: "单次最多处理 500 条课程记录", status: 400 };
  const existingLessons = selected
    .filter((item) => item.valid)
    .map((item) => get("SELECT * FROM lessons WHERE id = ?", [item.lesson_id]))
    .filter(Boolean);
  const unauthorized = existingLessons.filter((lesson) => !lessonAllowedForTeacherDetail(user, lesson));
  if (unauthorized.length) {
    return {
      error: `无权更新所选课程：${unauthorized.map((lesson) => `#${lesson.id}`).join("、")}`,
      status: 403,
    };
  }
  return withTransaction(() => {
    const rules = teacherSalaryRules();
    const results = [];
    const updatedLessons = [];
    for (const selectedItem of selected) {
      if (!selectedItem.valid) {
        results.push({
          lesson_id: selectedItem.raw_id == null ? "" : String(selectedItem.raw_id),
          status: "failed",
          old_salary: null,
          new_salary: null,
          rule_id: null,
          reason: "无效课程ID",
        });
        continue;
      }
      const id = selectedItem.lesson_id;
      const lesson = get("SELECT * FROM lessons WHERE id = ?", [id]);
      if (!lesson) {
        results.push({
          lesson_id: id,
          status: "failed",
          old_salary: null,
          new_salary: null,
          rule_id: null,
          reason: "课程不存在",
        });
        continue;
      }
      if (SalaryWorkflow.matchTable(salaryStore.context(), lesson.date, salaryStore.context().teacherIds.get(lesson.teacher_name))) {
        results.push({ lesson_id: id, status: "skipped", old_salary: lesson.teacher_salary, new_salary: null, rule_id: null, reason: "已由薪资表管理，请在班级课程中恢复自动薪资" });
        continue;
      }
      const resolved = resolveTeacherSalaryRuleForLesson(lesson, rules);
      if (resolved.status !== "matched" || !resolved.payroll_eligible) {
        results.push({
          lesson_id: id,
          date: text(lesson.date),
          teacher_name: text(lesson.teacher_name),
          grade: text(lesson.grade),
          subject: text(lesson.subject),
          student_names: text(lesson.student_names),
          status: "skipped",
          old_salary: moneyRound(lesson.teacher_salary),
          new_salary: null,
          rule_id: resolved.rule ? Number(resolved.rule.id) : null,
          reason: resolved.reason || "当前课程状态不参与教师计薪",
        });
        continue;
      }
      const calculated = resolved.calculation;
      const oldSalary = moneyRound(lesson.teacher_salary);
      if (Math.abs(oldSalary - calculated.salary) < 0.005 && lesson.teacher_base_salary_source !== "manual") {
        results.push({
          lesson_id: id,
          date: text(lesson.date),
          teacher_name: text(lesson.teacher_name),
          grade: text(lesson.grade),
          subject: text(lesson.subject),
          student_names: text(lesson.student_names),
          status: "unchanged",
          old_salary: oldSalary,
          new_salary: calculated.salary,
          rule_id: calculated.rule_id,
          reason: "",
          warning: calculated.warning,
        });
        continue;
      }
      db.prepare(`
        UPDATE lessons
        SET teacher_salary = ?, teacher_salary_source = 'auto',
            teacher_base_salary_override = NULL, teacher_base_salary_source = 'auto',
            teacher_salary_rule_id = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(calculated.salary, calculated.rule_id, id);
      const updated = get("SELECT * FROM lessons WHERE id = ?", [id]);
      updatedLessons.push(updated);
      results.push({
        lesson_id: id,
        date: text(lesson.date),
        teacher_name: text(lesson.teacher_name),
        grade: text(lesson.grade),
        subject: text(lesson.subject),
        student_names: text(lesson.student_names),
        status: "updated",
        old_salary: oldSalary,
        new_salary: calculated.salary,
        rule_id: calculated.rule_id,
        reason: "",
        warning: calculated.warning,
      });
    }
    const count = (status) => results.filter((item) => item.status === status).length;
    const updatedCount = count("updated");
    const unchangedCount = count("unchanged");
    const skippedCount = count("skipped");
    const failedCount = count("failed");
    const warnings = results.filter((item) => item.warning).map((item) => ({ lesson_id: item.lesson_id, warning: item.warning }));
    return {
      selected_count: selected.length,
      updated_count: updatedCount,
      unchanged_count: unchangedCount,
      skipped_count: skippedCount,
      failed_count: failedCount,
      results,
      updatedCount,
      unchangedCount,
      skippedCount,
      failedCount,
      updatedLessons,
      skippedReasons: results.filter((item) => item.status === "skipped").map((item) => ({ lesson_id: item.lesson_id, reason: item.reason })),
      warnings,
    };
  });
}

function courseCompletionKey(row) {
  return [
    text(row.grade),
    text(row.subject),
    normalizedStudents(row.student_names),
    text(row.teacher_name),
    text(row.date),
    text(row.time_slot),
  ].join("+");
}

function sendObjectDefaultGreeting(item) {
  if (item.send_object_type !== "1V1个人群") return "各位家长您们好！";
  const student = text(item.students).replace(/\s+/g, "");
  const shortName = student.length === 2 ? student : student.slice(-2) || student;
  return `${shortName}妈妈您好！`;
}

function teacherNoticeDefaultGreeting(item) {
  const teacher = text(item.teachers?.[0] || item.teacher_name || item.send_object_name).replace(/老师课程$/, "");
  return `${teacher}老师你好！`;
}

function courseNoticeLesson(row, classMap = classGroupLookupMap()) {
  const students = normalizedStudents(row.student_names);
  const lesson = {
    id: row.id,
    teacher_name: text(row.teacher_name),
    date: text(row.date),
    lesson_status: text(row.lesson_status),
    status: deriveStatus(row),
    weekday: weekdayCn(row.date),
    time_slot: text(row.time_slot),
    classroom: text(row.classroom),
    grade: text(row.grade),
    subject: text(row.subject),
    student_names: students,
    course_type: text(row.course_type),
    notes: text(row.notes),
    class_key: courseClassKey(row),
    completion_key: courseCompletionKey(row),
  };
  lesson.display_student_names = decorateLessonClassName(lesson, classMap);
  return lesson;
}

function lessonClassNameOnly(lesson = {}) {
  const display = text(lesson.display_student_names);
  const match = display.match(/^(.+?)[：:]/);
  return text(match?.[1]);
}

function mergedClassCourseNoticeObjects(groupMap) {
  return [...groupMap.values()]
    .map((item) => {
      const subjects = uniqueNames(item.subjects);
      if (subjects.length <= 1) return null;
      const classNames = uniqueNames(item.class_names);
      const classTitle = classNames.length === 1
        ? classNames[0]
        : `${item.grades[0] || "未设置"}-${item.students}`;
      item.lessons.sort((a, b) => `${a.date} ${a.time_slot} ${String(a.id).padStart(8, "0")}`.localeCompare(`${b.date} ${b.time_slot} ${String(b.id).padStart(8, "0")}`, "zh-Hans-CN"));
      return {
        send_object_key: item.send_object_key,
        send_object_name: `${classTitle}合并课程`,
        send_object_type: "班级合并发送",
        students: item.students,
        student_count: splitStudents(item.students).length,
        teachers: uniqueNames(item.teachers),
        grades: uniqueNames(item.grades),
        subjects,
        lessons: item.lessons,
      };
    })
    .filter(Boolean);
}

function courseNoticeData(start, end, onlyTeaching = false) {
  const rows = lessonsInDateRange(start, end);
  if (!rows) return null;
  const classMap = classGroupLookupMap();
  const lessons = rows
    .filter((row) => !onlyTeaching || deriveStatus(row) === "已上")
    .map((row) => courseNoticeLesson(row, classMap));
  const dailyClassMap = new Map();
  const mergedClassMap = new Map();
  const personalStudents = new Set();
  for (const lesson of lessons) {
    const students = splitStudents(lesson.student_names);
    for (const student of students) personalStudents.add(student);
    if (students.length >= 2) {
      const key = `CLASS|${lesson.class_key}`;
      if (!dailyClassMap.has(key)) {
        dailyClassMap.set(key, {
          send_object_key: key,
          send_object_name: `${lesson.grade}${lesson.subject}-${lesson.display_student_names || lesson.student_names}`,
          send_object_type: "班级群",
          students: lesson.student_names,
          teachers: [lesson.teacher_name],
          grades: [lesson.grade],
          subjects: [lesson.subject],
          lessons: [],
        });
      }
      dailyClassMap.get(key).lessons.push(lesson);
      const mergedKey = [
        "CLASS_MERGED",
        text(lesson.grade),
        normalizedStudents(lesson.student_names),
      ].join("|");
      if (!mergedClassMap.has(mergedKey)) {
        mergedClassMap.set(mergedKey, {
          send_object_key: mergedKey,
          students: lesson.student_names,
          teachers: [],
          grades: [lesson.grade],
          subjects: [],
          class_names: [],
          lessons: [],
        });
      }
      const mergedItem = mergedClassMap.get(mergedKey);
      mergedItem.teachers.push(lesson.teacher_name);
      mergedItem.grades.push(lesson.grade);
      mergedItem.subjects.push(lesson.subject);
      mergedItem.class_names.push(lessonClassNameOnly(lesson));
      mergedItem.lessons.push(lesson);
    }
  }

  const objects = [];
  for (const student of [...personalStudents].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"))) {
    const studentLessons = lessons.filter((lesson) => splitStudents(lesson.student_names).includes(student));
    const teachers = uniqueNames(studentLessons.map((lesson) => lesson.teacher_name));
    const grades = uniqueNames(studentLessons.map((lesson) => lesson.grade));
    const subjects = uniqueNames(studentLessons.map((lesson) => lesson.subject));
    objects.push({
      send_object_key: `PERSONAL_ALL|${student}`,
      send_object_name: `${student}个人课程`,
      send_object_type: "1V1个人群",
      students: student,
      teachers,
      grades,
      subjects,
      lessons: studentLessons,
    });
  }
  objects.push(...dailyClassMap.values(), ...mergedClassCourseNoticeObjects(mergedClassMap));

  const completionKeys = new Set(all("SELECT unique_key FROM course_notice_completion_records").map((row) => row.unique_key));
  const greetingRows = new Map(all("SELECT * FROM parent_message_greetings").map((row) => [row.send_object_key, row]));
  const globalTail = getSetting("course_notice_global_tail") || "这是我们本周的上课安排哦[玫瑰]";

  return {
    range: { start, end },
    only_teaching: Boolean(onlyTeaching),
    mode: "daily",
    global_tail: globalTail,
    send_objects: objects
      .map((item) => {
        const saved = greetingRows.get(item.send_object_key);
        const greeting = text(saved?.greeting) || sendObjectDefaultGreeting(item);
        const lessonKeys = item.lessons.map((lesson) => lesson.completion_key);
        const completedCount = lessonKeys.filter((key) => completionKeys.has(key)).length;
        const completed = lessonKeys.length > 0 && completedCount === lessonKeys.length;
        const partial_completed = completedCount > 0 && !completed;
        return {
          ...item,
          teachers: uniqueNames(item.teachers),
          grades: uniqueNames(item.grades),
          subjects: uniqueNames(item.subjects),
          greeting,
          global_tail: globalTail,
          full_message: `${greeting}\n${globalTail}`,
          completed,
          partial_completed,
          completed_count: completedCount,
          lesson_count: item.lessons.length,
        };
      })
      .sort((a, b) => [
        a.send_object_type === "1V1个人群" ? "0" : a.send_object_type === "班级群" ? "1" : "2",
        a.send_object_name,
      ].join("|").localeCompare([
        b.send_object_type === "1V1个人群" ? "0" : b.send_object_type === "班级群" ? "1" : "2",
        b.send_object_name,
      ].join("|"), "zh-Hans-CN")),
  };
}

function teacherCourseNoticeData(start, end, onlyTeaching = false) {
  const rows = lessonsInDateRange(start, end);
  if (!rows) return null;
  const classMap = classGroupLookupMap();
  const lessons = rows
    .filter((row) => !onlyTeaching || deriveStatus(row) === "已上")
    .map((row) => {
      const lesson = courseNoticeLesson(row, classMap);
      lesson.completion_key = `TEACHER|${lesson.teacher_name}|${lesson.completion_key}`;
      return lesson;
    })
    .filter((lesson) => text(lesson.teacher_name));
  const teacherMap = new Map();
  for (const lesson of lessons) {
    const teacher = text(lesson.teacher_name);
    const key = `TEACHER|${teacher}`;
    if (!teacherMap.has(key)) {
      teacherMap.set(key, {
        send_object_key: key,
        send_object_name: `${teacher}老师课程`,
        send_object_type: "老师课程通知",
        students: "",
        teachers: [teacher],
        grades: [],
        subjects: [],
        lessons: [],
      });
    }
    const item = teacherMap.get(key);
    item.grades.push(lesson.grade);
    item.subjects.push(lesson.subject);
    item.lessons.push(lesson);
  }

  const completionKeys = new Set(all("SELECT unique_key FROM course_notice_completion_records WHERE send_object_key LIKE 'TEACHER|%'").map((row) => row.unique_key));
  const greetingRows = new Map(all("SELECT * FROM parent_message_greetings WHERE send_object_key LIKE 'TEACHER|%'").map((row) => [row.send_object_key, row]));
  const globalTail = getSetting("teacher_course_notice_global_tail") || "这是我们本周的上课安排哦[玫瑰]";

  return {
    range: { start, end },
    only_teaching: Boolean(onlyTeaching),
    global_tail: globalTail,
    send_objects: [...teacherMap.values()]
      .map((item) => {
        item.lessons.sort((a, b) => `${a.date} ${a.time_slot} ${String(a.id).padStart(8, "0")}`.localeCompare(`${b.date} ${b.time_slot} ${String(b.id).padStart(8, "0")}`, "zh-Hans-CN"));
        const saved = greetingRows.get(item.send_object_key);
        const greeting = text(saved?.greeting) || teacherNoticeDefaultGreeting(item);
        const lessonKeys = item.lessons.map((lesson) => lesson.completion_key);
        const completedCount = lessonKeys.filter((key) => completionKeys.has(key)).length;
        const completed = lessonKeys.length > 0 && completedCount === lessonKeys.length;
        const partial_completed = completedCount > 0 && !completed;
        return {
          ...item,
          grades: uniqueNames(item.grades),
          subjects: uniqueNames(item.subjects),
          greeting,
          global_tail: globalTail,
          full_message: `${greeting}\n${globalTail}`,
          completed,
          partial_completed,
          completed_count: completedCount,
          lesson_count: item.lessons.length,
        };
      })
      .sort((a, b) => a.send_object_name.localeCompare(b.send_object_name, "zh-Hans-CN")),
  };
}

function saveCourseNoticeGreeting(body) {
  const sendObjectKey = text(body.send_object_key);
  if (!sendObjectKey) return { error: "send_object_key is required", status: 400 };
  const globalTail = text(body.global_tail) || getSetting("course_notice_global_tail") || "这是我们本周的上课安排哦[玫瑰]";
  const greeting = text(body.greeting);
  db.prepare(`
    INSERT INTO parent_message_greetings(
      send_object_key, send_object_name, send_object_type, students, greeting, global_tail, full_message, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(send_object_key) DO UPDATE SET
      send_object_name = excluded.send_object_name,
      send_object_type = excluded.send_object_type,
      students = excluded.students,
      greeting = excluded.greeting,
      global_tail = excluded.global_tail,
      full_message = excluded.full_message,
      updated_at = CURRENT_TIMESTAMP
  `).run(
    sendObjectKey,
    text(body.send_object_name),
    text(body.send_object_type),
    normalizedStudents(body.students),
    greeting,
    globalTail,
    `${greeting}\n${globalTail}`,
  );
  return { ok: true };
}

function completeCourseNoticeObject(user, body) {
  const lessons = Array.isArray(body.lessons) ? body.lessons : [];
  if (!text(body.send_object_key) || !lessons.length) return { error: "send_object_key and lessons are required", status: 400 };
  const stmt = db.prepare(`
    INSERT INTO course_notice_completion_records(
      unique_key, grade, subject, students, teacher, date, time, status, classroom,
      send_object_key, send_object_name, send_object_type, completed_at, completed_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)
    ON CONFLICT(unique_key) DO UPDATE SET
      status = excluded.status,
      classroom = excluded.classroom,
      send_object_key = excluded.send_object_key,
      send_object_name = excluded.send_object_name,
      send_object_type = excluded.send_object_type,
      completed_at = CURRENT_TIMESTAMP,
      completed_by = excluded.completed_by
  `);
  let count = 0;
  withTransaction(() => {
    for (const lesson of lessons) {
      const row = {
        grade: text(lesson.grade),
        subject: text(lesson.subject),
        student_names: normalizedStudents(lesson.student_names || lesson.students),
        teacher_name: text(lesson.teacher_name || lesson.teacher),
        date: text(lesson.date),
        time_slot: text(lesson.time_slot || lesson.time),
        status: text(lesson.status || lesson.lesson_status),
        classroom: text(lesson.classroom),
      };
      const key = text(lesson.completion_key) || courseCompletionKey(row);
      if (!key) continue;
      stmt.run(
        key,
        row.grade,
        row.subject,
        row.student_names,
        row.teacher_name,
        row.date,
        row.time_slot,
        row.status,
        row.classroom,
        text(body.send_object_key),
        text(body.send_object_name),
        text(body.send_object_type),
        text(user.display_name || user.username),
      );
      count += 1;
    }
  });
  return { ok: true, completed: count };
}

function acceptsGzip(req) {
  return (req.headers["accept-encoding"] || "").split(",").some(token => {
    const match = /^gzip(?:\s*;\s*q\s*=\s*([\d.]+))?$/i.exec(token.trim());
    return match && Number(match[1] ?? 1) > 0;
  });
}

function sendJson(res, data, status = 200) {
  const body = JSON.stringify(data);
  const headers = { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" };
  const send = payload => {
    res.writeHead(status, { ...headers, "content-length": Buffer.byteLength(payload) });
    res.end(payload);
  };
  if (body.length < 200_000 || res.req.method !== "GET" || !acceptsGzip(res.req)) return send(body);
  zlib.gzip(body, { level: 1 }, (error, compressed) => {
    if (res.destroyed) return;
    if (error) return send(body);
    headers["content-encoding"] = "gzip";
    headers.vary = "Accept-Encoding";
    send(compressed);
  });
}

function sendBuffer(res, buffer, contentType, filename) {
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": buffer.length,
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "cache-control": "no-store, no-cache, must-revalidate, private",
    "pragma": "no-cache",
    "expires": "0",
  });
  res.end(buffer);
}

function sendFileDownload(res, filePath, contentType, filename) {
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": stat.size,
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    "cache-control": "no-store, no-cache, must-revalidate, private",
    "pragma": "no-cache",
    "expires": "0",
  });
  const stream = fs.createReadStream(filePath);
  res.once("close", () => stream.destroy());
  stream.on("error", () => { if (!res.destroyed) res.destroy(); });
  stream.pipe(res);
  return stream;
}

function csvEscape(value) {
  const textValue = value == null ? "" : String(value);
  return /[",\r\n]/.test(textValue) ? `"${textValue.replaceAll('"', '""')}"` : textValue;
}

function sendCsv(res, rows, filename) {
  const csv = "\ufeff" + rows.map((row) => row.map(csvEscape).join(",")).join("\r\n");
  sendBuffer(res, Buffer.from(csv, "utf8"), "text/csv; charset=utf-8", filename);
}

function sendText(res, content, filename) {
  const body = "\ufeff" + String(content || "");
  sendBuffer(res, Buffer.from(body, "utf8"), "text/plain; charset=utf-8", filename);
}

function sendError(res, status, message) {
  sendJson(res, { error: message }, status);
}

function safeDataPreflight(options = {}) {
  try { return runDataPreflight(db, options); }
  catch (error) {
    return {
      ok: false,
      check_failed: true,
      checked_at_utc: new Date().toISOString(),
      issue_count: 0,
      issue_types: 0,
      issues: [],
      user_message: "数据完整性预检暂时无法完成，请稍后重新检查",
      error_code: String(error?.code || "BACKUP_DATA_PREFLIGHT_CHECK_FAILED").replace(/[^A-Z0-9_-]/gi, "_").slice(0, 100),
    };
  }
}

function sendDataPreflightFailure(res, error, fallbackMessage, fallbackStatus = 500) {
  if (error instanceof DataPreflightError || error?.code === "BACKUP_DATA_PREFLIGHT_FAILED") {
    const preflight = error?.details?.preflight || safeDataPreflight();
    return sendJson(res, { error: preflight.user_message || fallbackMessage, code: "BACKUP_DATA_PREFLIGHT_FAILED", preflight }, 422);
  }
  return sendError(res, fallbackStatus, fallbackMessage);
}

function dataPreflightCsvRows(result) {
  const rows = [["问题代码", "问题类型", "记录ID", "账号", "姓名", "当前角色ID", "当前角色代码", "当前角色名称", "错误原因", "处理建议", "学生姓名", "当前年级", "阶段A", "阶段A起始", "阶段A截止", "阶段B", "阶段B起始", "阶段B截止", "重叠起始", "重叠截止", "冲突原因", "关联记录", "说明"]];
  for (const issue of result.issues || []) for (const record of issue.records || []) rows.push([
    issue.code,
    issue.label,
    record.record_id ?? "",
    record.username ?? "",
    record.display_name ?? "",
    record.current_role_id ?? "",
    record.current_role_code ?? "",
    record.current_role_name ?? "",
    record.invalid_reason ?? "",
    record.suggestion ?? "",
    record.student_name ?? "",
    record.current_grade ?? record.grade ?? "",
    record.stage_a ?? "",
    record.start_a ?? "",
    record.end_a ?? "",
    record.stage_b ?? "",
    record.start_b ?? "",
    record.end_b ?? "",
    record.overlap_start ?? "",
    record.overlap_end ?? "",
    record.reason ?? "",
    record.record_ids ?? "",
    record.requires_confirmation ? "必须由老板确认后修复" : "",
  ]);
  return rows;
}

function setSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
}

function auditJson(value) {
  if (value == null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ error: "unserializable" });
  }
}

function requestIp(req) {
  return text(String(req.headers["x-forwarded-for"] || "").split(",")[0]) || text(req.socket?.remoteAddress);
}

function recordAuditEvent(req, actor, { action, entity_type, entity_id = "", before = null, after = null }) {
  if (!actor || !action || !entity_type) return;
  db.prepare(`
    INSERT INTO audit_events(
      actor_user_id, actor_username, actor_role, action, entity_type, entity_id,
      before_json, after_json, ip, user_agent
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    Number(actor.id) || null,
    text(actor.username),
    text(actor.role),
    text(action),
    text(entity_type),
    text(entity_id),
    auditJson(before),
    auditJson(after),
    requestIp(req),
    text(req.headers["user-agent"]),
  );
}

const OPERATION_LOG_SENSITIVE_KEY = /(password|passcode|token|secret|cookie|authorization|session|sid)/i;
const OPERATION_LOG_PHONE_KEY = /(phone|mobile|telephone|tel)$/i;

function maskOperationPhone(value) {
  const raw = text(value);
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return raw;
  if (digits.length <= 8) return `${digits.slice(0, 2)}****${digits.slice(-2)}`;
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

function redactOperationText(value) {
  return text(value)
    .replace(/\b1\d{2}[ -]?\d{4}[ -]?\d{4}\b/g, (phone) => maskOperationPhone(phone))
    .replace(/\b(password|passcode|token|secret|cookie|authorization|session|sid)\s*[:=]\s*[^\s,，;；]+/gi, "$1=[已脱敏]")
    .slice(0, 2000);
}

function safeOperationJson(value) {
  if (value == null) return "";
  try {
    return JSON.stringify(value, (key, item) => {
      if (OPERATION_LOG_SENSITIVE_KEY.test(key)) return "[已脱敏]";
      if (OPERATION_LOG_PHONE_KEY.test(key)) return maskOperationPhone(item);
      if (typeof item === "string") return redactOperationText(item).slice(0, 500);
      return item;
    }).slice(0, 4000);
  } catch {
    return JSON.stringify({ error: "日志详情无法序列化" });
  }
}

const OPERATION_LOG_FIELD_LABELS = {
  date: "日期",
  start_date: "开始日期",
  end_date: "结束日期",
  month_key: "月份",
  teacher_name: "老师",
  time_slot: "时间",
  classroom: "教室",
  status: "状态",
  grade: "年级",
  subject: "科目",
  student_name: "学生",
  student_names: "学生",
  name: "姓名",
  cur_recharge: "实际充值",
  cur_gift: "赠送",
  amount: "金额",
  filename: "文件",
  source_file: "文件",
};

function operationLogValue(field, value) {
  if (value == null || value === "") return "空";
  if (OPERATION_LOG_SENSITIVE_KEY.test(field)) return "[已脱敏]";
  if (OPERATION_LOG_PHONE_KEY.test(field)) return maskOperationPhone(value);
  if (["cur_recharge", "cur_gift", "amount", "unit_price", "custom_price"].includes(field)) {
    const amount = Number(value);
    return Number.isFinite(amount) ? `¥${amount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : redactOperationText(value);
  }
  if (Array.isArray(value)) return value.map((item) => redactOperationText(item)).filter(Boolean).join("、") || "空";
  if (typeof value === "object") return "已更新";
  return redactOperationText(value);
}

function operationLogChanges(details = {}) {
  const before = details.before && typeof details.before === "object" ? details.before : null;
  const after = details.after && typeof details.after === "object" ? details.after : null;
  if (!before && !after) return "";
  const preferred = Array.isArray(details.changed_fields) ? details.changed_fields : [];
  const fields = preferred.length ? preferred : [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
    .filter((field) => !["id", "created_at", "updated_at"].includes(field));
  const changes = fields.filter((field) => {
    if (OPERATION_LOG_SENSITIVE_KEY.test(field)) return false;
    return JSON.stringify(before?.[field] ?? "") !== JSON.stringify(after?.[field] ?? "");
  }).slice(0, 8).map((field) => {
    const label = OPERATION_LOG_FIELD_LABELS[field] || field;
    return `${label}由 ${operationLogValue(field, before?.[field])} 改为 ${operationLogValue(field, after?.[field])}`;
  });
  return changes.join("；");
}

function operationLogDetailSummary(row = {}, details = {}) {
  const parts = [];
  const changes = details.semantic_version === 1 ? "" : operationLogChanges(details);
  if (changes) parts.push(changes);
  const filename = details.filename || details.source_file;
  if (filename) parts.push(`文件 ${path.basename(text(filename))}`);
  const rangeStart = details.start_date || details.start;
  const rangeEnd = details.end_date || details.end;
  if (rangeStart || rangeEnd) parts.push(`日期范围 ${rangeStart || "未设置"} 至 ${rangeEnd || "未设置"}`);
  const countLabels = {
    count: "数量",
    total: "总数",
    created: "新增",
    createdCount: "新增",
    updated: "成功更新",
    updatedCount: "成功更新",
    deleted: "删除",
    success: "成功",
    succeeded: "成功",
    failed: "失败",
    failure: "失败",
    skipped: "跳过",
    skippedCount: "跳过",
    conflict_count: "冲突",
  };
  const seenLabels = new Set();
  for (const [key, label] of Object.entries(countLabels)) {
    if (details[key] == null || seenLabels.has(label)) continue;
    const number = Number(details[key]);
    if (!Number.isFinite(number)) continue;
    parts.push(`${label} ${number} 条`);
    seenLabels.add(label);
  }
  if (details.role && !text(row.operation_content).includes(text(details.role))) parts.push(`角色 ${roleLabel(details.role)}`);
  if (details.reason && !text(row.operation_content).includes(text(details.reason))) parts.push(`原因 ${redactOperationText(details.reason)}`);
  if (Array.isArray(details.changed_labels) && details.changed_labels.length) {
    parts.push(`配置项 ${details.changed_labels.map(redactOperationText).join("、")}`);
  }
  if (["登录系统", "退出系统"].includes(text(row.operation_type)) && row.client_ip) {
    parts.push(`IP ${redactOperationText(row.client_ip)}`);
  }
  return [...new Set(parts.filter(Boolean))].join("；");
}

function operationLogDisplayContent(row = {}) {
  let details = {};
  try {
    details = row.extra_json ? JSON.parse(row.extra_json) : {};
  } catch {
    details = {};
  }
  const type = redactOperationText(row.operation_type) || "操作";
  const content = redactOperationText(row.operation_content);
  const summary = operationLogDetailSummary(row, details);
  const base = content.startsWith(type) ? content : `${type}：${content || "已完成"}`;
  return `${base}${summary ? `；${summary}` : ""}`.slice(0, 2000);
}

const CLIENT_OPERATION_TYPES = {
  month_switch: "切换月份",
  schedule_mode_start: "开始排课",
  schedule_mode_end: "结束排课",
  parent_notice_generate: "生成家长课程通知",
  parent_notice_copy_message: "复制家长课程文案",
  parent_notice_copy_image: "复制家长课程截图",
  parent_notice_download_image: "下载家长课程截图",
  teacher_notice_generate: "生成老师课程通知",
  teacher_notice_copy_message: "复制老师课程文案",
  teacher_notice_copy_image: "复制老师课程截图",
  teacher_notice_download_image: "下载老师课程截图",
  appearance_theme_change: "修改外观主题",
  appearance_palette_change: "修改外观配色",
};

function writeOperationLog(operator, {
  operation_type,
  operation_content = "",
  target_type = "",
  target_id = "",
  result_status = "success",
  details = null,
  operator_account = "",
} = {}, req = null) {
  if (!operation_type) return false;
  try {
    db.prepare(`
      INSERT INTO operation_logs(
        campus_name, operator_name, operator_account, operation_type, operation_content,
        target_type, target_id, result_status, client_ip, user_agent, extra_json
      )
      VALUES ('黎明教育', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      text(operator?.display_name || operator?.username || "未登录访客").slice(0, 120),
      maskOperationPhone(operator?.username || operator_account).slice(0, 120),
      text(operation_type).slice(0, 120),
      redactOperationText(operation_content),
      text(target_type).slice(0, 120),
      text(target_id).slice(0, 240),
      result_status === "failure" ? "failure" : "success",
      req ? requestIp(req).slice(0, 120) : "",
      req ? text(req.headers["user-agent"]).slice(0, 500) : "",
      safeOperationJson(details),
    );
    return true;
  } catch (error) {
    // Audit persistence must never turn a successful business operation into a failure.
    console.warn(`操作日志写入失败: ${error.message}`);
    return false;
  }
}

function weekdayOperationLabel(value) {
  const names = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const index = Number(value);
  return Number.isInteger(index) && names[index] ? names[index] : `周${text(value)}`;
}

function backupOperationText(row = {}) {
  return `${row.filename || "未命名备份"}，${num(row.included_months)} 个月份，${num(row.file_size)} 字节，状态 ${row.status || "未知"}`;
}

function settingOperationLabel(key) {
  return ({
    custom_classrooms: "教室字典",
    custom_subjects: "科目字典",
    custom_time_slots: "时间段字典",
    course_status_colors: "课程状态配色",
    student_grade_colors: "学生年级配色",
    course_subject_colors: "课程科目配色",
    custom_course_statuses: "课程状态字典",
    course_notice_global_tail: "家长群课程通知尾句",
    teacher_course_notice_global_tail: "教师课程通知尾句",
    month_key: "当前月份",
  })[key] || text(key);
}

function settingsOperationType(keys = []) {
  if (keys.length !== 1) return "修改基础数据";
  return ({
    course_status_colors: "修改状态配色",
    student_grade_colors: "修改年级配色",
    course_subject_colors: "修改科目配色",
  })[keys[0]] || "修改基础数据";
}

function parseSettingJsonValue(value, fallback) {
  try {
    const parsed = JSON.parse(text(value));
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function settingsOperationContent(keys = [], beforeValues = {}, afterValues = {}) {
  if (keys.length !== 1) return `修改基础数据：${keys.map(settingOperationLabel).join("、")}`;
  const key = keys[0];
  const label = settingOperationLabel(key);
  if (["course_status_colors", "student_grade_colors", "course_subject_colors"].includes(key)) {
    const before = parseSettingJsonValue(beforeValues[key], {});
    const after = parseSettingJsonValue(afterValues[key], {});
    const names = uniqueSorted([...Object.keys(before), ...Object.keys(after)]);
    const changed = names.filter((name) => JSON.stringify(before[name] || null) !== JSON.stringify(after[name] || null));
    const sample = changed.slice(0, 4).map((name) => {
      const color = after[name] || {};
      return `${name}${color.background ? `，背景色 ${color.background}` : ""}${color.color ? `，文字色 ${color.color}` : ""}`;
    }).join("；");
    return `保存基础数据配色：${label}，共 ${Object.keys(after).length} 项${sample ? `；${sample}` : "，无颜色变更"}${changed.length > 4 ? `；另有 ${changed.length - 4} 项` : ""}`;
  }
  const before = Array.isArray(parseSettingJsonValue(beforeValues[key], [])) ? parseSettingJsonValue(beforeValues[key], []) : [];
  const after = Array.isArray(parseSettingJsonValue(afterValues[key], [])) ? parseSettingJsonValue(afterValues[key], []) : [];
  const added = after.filter((value) => !before.includes(value));
  const removed = before.filter((value) => !after.includes(value));
  return `修改基础数据：${label}${added.length ? `，新增 ${added.join("、")}` : ""}${removed.length ? `，删除 ${removed.join("、")}` : ""}${!added.length && !removed.length ? "，内容已规范化" : ""}`;
}

function lessonOperationText(row = {}) {
  return [row.date, row.teacher_name, row.time_slot, row.subject, row.student_names]
    .map(text)
    .filter(Boolean)
    .join(" ");
}

const LESSON_OPERATION_FIELDS = Object.keys(LESSON_FIELDS);

function lessonOperationDetails(before = {}, after = {}, extra = {}) {
  const changed_fields = LESSON_OPERATION_FIELDS.filter((field) => text(before?.[field]) !== text(after?.[field]));
  const pick = (row) => Object.fromEntries(LESSON_OPERATION_FIELDS.map((field) => [field, text(row?.[field])]).filter(([, value]) => value));
  return { before: pick(before), after: pick(after), changed_fields, ...extra };
}

function lessonOperationChangeText(before = {}, after = {}) {
  const changes = formatAuditChange(before, after);
  const context = [after.date, after.time_slot, after.teacher_name ? `老师 ${after.teacher_name}` : ""]
    .map(text)
    .filter(Boolean)
    .join("，");
  return changes.length ? `${context}${context ? "，" : ""}${changes}` : lessonOperationText(after);
}

function userOperationText(row = {}) {
  return [row.username, row.display_name, roleLabel(row.role), row.teacher_name, row.status]
    .map(text)
    .filter(Boolean)
    .join(" ");
}

function teacherOperationText(row = {}) {
  return [row.name, row.phone, row.status]
    .map(text)
    .filter(Boolean)
    .join(" ");
}

function studentOperationText(row = {}) {
  return [row.name || row.student_name, row.grade, row.phone, row.status]
    .map(text)
    .filter(Boolean)
    .join(" ");
}

function pricingOperationText(row = {}) {
  return [row.grade, row.student_count ? `${row.student_count}人` : "", row.unit_price != null ? `¥${row.unit_price}` : "", row.description]
    .map(text)
    .filter(Boolean)
    .join(" ");
}

function auditedPatchTable(req, actor, table, idField, idValue, allowedFields, data, entityType = table) {
  const before = get(`SELECT * FROM ${table} WHERE ${idField} = ?`, [idValue]);
  patchTable(table, idField, idValue, allowedFields, data);
  const after = get(`SELECT * FROM ${table} WHERE ${idField} = ?`, [idValue]);
  recordAuditEvent(req, actor, { action: "update", entity_type: entityType, entity_id: String(idValue), before, after });
  return after;
}

function auditedDelete(req, actor, table, idField, idValue, entityType = table) {
  const before = get(`SELECT * FROM ${table} WHERE ${idField} = ?`, [idValue]);
  const result = db.prepare(`DELETE FROM ${table} WHERE ${idField} = ?`).run(idValue);
  recordAuditEvent(req, actor, { action: "delete", entity_type: entityType, entity_id: String(idValue), before, after: { deleted: (result.changes || 0) > 0 } });
  return result;
}

function uniqueSorted(values) {
  const result = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const item = typeof value === "number" && Number.isFinite(value) ? value : text(value);
    if (item === "") continue;
    const key = `${typeof item}:${item}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result.sort((a, b) => {
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b), "zh-Hans-CN", { numeric: true });
  });
}

function normalizedIdList(values, limit = 500) {
  return [...new Set((Array.isArray(values) ? values : [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0))]
    .slice(0, limit);
}

function deleteRechargeRecordsBatch(ids) {
  const idList = normalizedIdList(ids);
  if (!idList.length) return { error: "ids is required", status: 400 };
  return withTransaction(() => {
    const placeholders = idList.map(() => "?").join(",");
    const rows = all(`SELECT * FROM recharge_records WHERE id IN (${placeholders}) ORDER BY id`, idList);
    const found = new Set(rows.map((row) => Number(row.id)));
    const missing = idList.filter((id) => !found.has(id));
    if (rows.length) {
      db.prepare(`DELETE FROM recharge_records WHERE id IN (${placeholders})`).run(...rows.map((row) => Number(row.id)));
    }
    const carryOver = uniqueSorted(rows.map((row) => row.month_key).filter(validMonthKey))
      .map((monthKey) => refreshCarryOverAfter(monthKey));
    return {
      ok: true,
      deleted: rows.length,
      missing,
      rows,
      carry_over: carryOver,
    };
  });
}

function deleteOpeningBalancesBatch(ids) {
  const idList = normalizedIdList(ids);
  if (!idList.length) return { error: "ids is required", status: 400 };
  return withTransaction(() => {
    const placeholders = idList.map(() => "?").join(",");
    const rows = all(`SELECT * FROM student_opening_balances WHERE id IN (${placeholders}) ORDER BY id`, idList);
    const found = new Set(rows.map((row) => Number(row.id)));
    const missing = idList.filter((id) => !found.has(id));
    if (rows.length) {
      db.prepare(`DELETE FROM student_opening_balances WHERE id IN (${placeholders})`).run(...rows.map((row) => Number(row.id)));
    }
    return {
      ok: true,
      deleted: rows.length,
      missing,
      rows,
    };
  });
}

function deleteTeacherProfileCore(id) {
  const row = get("SELECT * FROM teachers WHERE id = ?", [Number(id)]);
  if (!row) return null;
  const disabledAccounts = disableTeacherAccountsByName(row.name);
  if (teacherHasHistory(row.name) || get("SELECT id FROM salary_tables WHERE teacher_id=? LIMIT 1", [row.id])) {
    const exitDateResolution = resolveTeacherExitDate(db, row.name);
    db.prepare("UPDATE teachers SET status = '离职', left_at = COALESCE(NULLIF(left_at, ''), ?) WHERE id = ?")
      .run(exitDateResolution.found ? exitDateResolution.date : "", Number(id));
    return {
      deleted: false,
      soft_deleted: true,
      exit_date_resolution: exitDateResolution,
      row: get("SELECT * FROM teachers WHERE id = ?", [Number(id)]),
      disabled_accounts_before: disabledAccounts.before,
      disabled_accounts: disabledAccounts.after,
      disabled_account_count: disabledAccounts.count,
    };
  }
  db.prepare("DELETE FROM teacher_monthly_performance WHERE teacher_name = ?").run(row.name);
  db.prepare("DELETE FROM teacher_adjustments_monthly WHERE teacher_name = ?").run(row.name);
  db.prepare("DELETE FROM teacher_adjustments WHERE teacher_name = ?").run(row.name);
  db.prepare("DELETE FROM teacher_travel_fees WHERE teacher_name = ?").run(row.name);
  db.prepare("DELETE FROM teachers WHERE id = ?").run(Number(id));
  return {
    deleted: true,
    soft_deleted: false,
    disabled_accounts_before: disabledAccounts.before,
    disabled_accounts: disabledAccounts.after,
    disabled_account_count: disabledAccounts.count,
  };
}

function deleteTeacherProfilesBatch(ids) {
  const idList = normalizedIdList(ids);
  if (!idList.length) return { error: "ids is required", status: 400 };
  return withTransaction(() => {
    const before = all(`SELECT * FROM teachers WHERE id IN (${idList.map(() => "?").join(",")}) ORDER BY id`, idList);
    const beforeById = new Map(before.map((row) => [Number(row.id), row]));
    const results = [];
    const missing = [];
    for (const id of idList) {
      if (!beforeById.has(id)) {
        missing.push(id);
        continue;
      }
      results.push({ id, before: beforeById.get(id), result: deleteTeacherProfileCore(id) });
    }
    return {
      ok: true,
      deleted: results.filter((item) => item.result?.deleted).length,
      soft_deleted: results.filter((item) => item.result?.soft_deleted).length,
      missing,
      results,
    };
  });
}

function deleteStudentProfilesBatch(ids) {
  const idList = normalizedIdList(ids);
  if (!idList.length) return { error: "ids is required", status: 400 };
  return withTransaction(() => {
    const before = all(`SELECT * FROM students WHERE id IN (${idList.map(() => "?").join(",")}) ORDER BY id`, idList);
    const beforeById = new Map(before.map((row) => [Number(row.id), row]));
    const results = [];
    const missing = [];
    for (const id of idList) {
      if (!beforeById.has(id)) {
        missing.push(id);
        continue;
      }
      results.push({ id, before: beforeById.get(id), result: deleteStudentProfile(id) });
    }
    const names = results.map((item) => text(item.before?.name)).filter(Boolean);
    return {
      ok: true,
      deleted: results.filter((item) => item.result?.deleted).length,
      soft_deleted: results.filter((item) => item.result?.soft_deleted).length,
      missing,
      names,
      results,
    };
  });
}

function normalizedOpeningBalancePayload(body) {
  const studentName = text(body.student_name);
  if (!studentName) return { error: "学生姓名不能为空", status: 400 };
  const profile = get("SELECT grade FROM students WHERE name = ?", [studentName]);
  const payload = {
    student_name: studentName,
    grade: text(body.grade) || text(profile?.grade),
    opening_actual_balance: num(body.opening_actual_balance),
    opening_gift_balance: num(body.opening_gift_balance),
    notes: text(body.notes).replace(/[\r\n]+/g, " "),
  };
  if (Math.abs(payload.opening_actual_balance) > 100000) return { error: "期初现金余额超出合理范围", status: 400 };
  if (Math.abs(payload.opening_gift_balance) > 100000) return { error: "期初赠送余额超出合理范围", status: 400 };
  if (payload.opening_gift_balance < 0) return { error: "期初赠送余额不能为负数", status: 400 };
  if (payload.opening_actual_balance < 0 && payload.opening_gift_balance > 0) {
    return { error: "期初现金欠费与赠送余额不能同时存在，请先核对历史账本", status: 400 };
  }
  return { payload };
}

function createOpeningBalance(body) {
  const normalized = normalizedOpeningBalancePayload(body);
  if (normalized.error) return normalized;
  const payload = normalized.payload;
  if (payload.opening_actual_balance === 0 && payload.opening_gift_balance === 0) {
    return { error: "期初现金余额和期初赠送余额不能同时为 0", status: 400 };
  }
  if (get("SELECT id FROM student_opening_balances WHERE student_name = ?", [payload.student_name])) {
    return { error: "该学生已存在期初余额，请直接编辑原记录。", status: 409 };
  }
  const result = db.prepare(`
    INSERT INTO student_opening_balances(
      student_name, grade, opening_actual_balance, opening_gift_balance, notes
    )
    VALUES (?, ?, ?, ?, ?)
  `).run(
    payload.student_name,
    payload.grade,
    payload.opening_actual_balance,
    payload.opening_gift_balance,
    payload.notes,
  );
  upsertStudent(payload.student_name, payload.grade);
  return { ok: true, id: result.lastInsertRowid, row: get("SELECT * FROM student_opening_balances WHERE id = ?", [result.lastInsertRowid]) };
}

function updateOpeningBalance(id, body) {
  const before = get("SELECT * FROM student_opening_balances WHERE id = ?", [id]);
  if (!before) return { error: "未找到期初余额记录", status: 404 };
  const normalized = normalizedOpeningBalancePayload({ ...before, ...body });
  if (normalized.error) return normalized;
  const payload = normalized.payload;
  if (payload.opening_actual_balance === 0 && payload.opening_gift_balance === 0) {
    db.prepare("DELETE FROM student_opening_balances WHERE id = ?").run(id);
    return { ok: true, deleted: true, before };
  }
  const duplicate = get("SELECT id FROM student_opening_balances WHERE student_name = ? AND id <> ?", [payload.student_name, id]);
  if (duplicate) return { error: "该学生已存在期初余额，请直接编辑原记录。", status: 409 };
  db.prepare(`
    UPDATE student_opening_balances
    SET student_name = ?,
        grade = ?,
        opening_actual_balance = ?,
        opening_gift_balance = ?,
        notes = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(
    payload.student_name,
    payload.grade,
    payload.opening_actual_balance,
    payload.opening_gift_balance,
    payload.notes,
    id,
  );
  upsertStudent(payload.student_name, payload.grade);
  return { ok: true, row: get("SELECT * FROM student_opening_balances WHERE id = ?", [id]), before };
}

function parseCookies(req) {
  const cookies = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function normalizedPhoneAccount(value) {
  return text(value).replace(/\D/g, "");
}

function rawTeacherNameList(value) {
  const splitValue = (item) => String(item || "").split(/[,，、；;\n\r]+/);
  const raw = Array.isArray(value) ? value.flatMap(splitValue) : splitValue(value);
  return uniqueNames(raw.map(text));
}

function normalizeTeacherNameList(value) {
  return rawTeacherNameList(value).filter(isValidTeacherName);
}

function invalidTeacherNameList(value) {
  return rawTeacherNameList(value).filter((name) => !isValidTeacherName(name));
}

function teacherProfileNameSet() {
  if (!tableExists("teachers")) return new Set();
  return new Set(all("SELECT name FROM teachers WHERE TRIM(name) <> ''").map((row) => text(row.name)));
}

function unknownTeacherNameList(value) {
  const known = teacherProfileNameSet();
  return normalizeTeacherNameList(value).filter((name) => !known.has(name));
}

function userTeacherBindings(userId) {
  if (!userId || !tableExists("user_teacher_bindings")) return [];
  return all(`
    SELECT teacher_name
    FROM user_teacher_bindings
    WHERE user_id = ?
    ORDER BY teacher_name
  `, [Number(userId)]).map((row) => text(row.teacher_name)).filter(Boolean);
}

function setUserTeacherBindings(userId, teacherNames = []) {
  const names = normalizeTeacherNameList(teacherNames);
  const insert = db.prepare("INSERT OR IGNORE INTO user_teacher_bindings(user_id, teacher_name) VALUES (?, ?)");
  withTransaction(() => {
    db.prepare("DELETE FROM user_teacher_bindings WHERE user_id = ?").run(Number(userId));
    for (const name of names) insert.run(Number(userId), name);
    db.prepare("UPDATE users SET teacher_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(names[0] || "", Number(userId));
  });
  return names;
}

function parseStoredJson(value, fallback = null) {
  if (!text(value)) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function beijingDateKey(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function utcDateKey(date) {
  return date.toISOString().slice(0, 10);
}

function resolveDatePreset(rule, fixedDate = "", now = new Date()) {
  const config = rule && typeof rule === "object"
    ? rule
    : { type: rule === "fixed" ? "fixed" : "relative", value: rule };
  const type = text(config.type);
  const value = text(config.value);
  if (type === "fixed" || value === "fixed") return validDateKey(fixedDate || value) ? text(fixedDate || value) : "";
  if (!value || value === "unlimited" || !DATE_PRESET_RULES.has(value)) return "";

  const today = new Date(`${beijingDateKey(now)}T00:00:00Z`);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const dayOffset = (today.getUTCDay() + 6) % 7;
  const weekDate = (weekOffset, weekdayOffset) => {
    const date = new Date(today);
    date.setUTCDate(today.getUTCDate() - dayOffset + weekOffset * 7 + weekdayOffset);
    return utcDateKey(date);
  };
  const monthDate = (monthOffset, lastDay = false) => utcDateKey(new Date(Date.UTC(
    year,
    month + monthOffset + (lastDay ? 1 : 0),
    lastDay ? 0 : 1,
  )));

  if (value === "today") return beijingDateKey(now);
  if (value === "yesterday") return utcDateKey(new Date(today.getTime() - 86400000));
  if (value === "tomorrow") return utcDateKey(new Date(today.getTime() + 86400000));
  if (value === "this_week_monday") return weekDate(0, 0);
  if (value === "last_week_monday") return weekDate(-1, 0);
  if (value === "next_week_monday") return weekDate(1, 0);
  if (value === "this_week_sunday") return weekDate(0, 6);
  if (value === "last_week_sunday") return weekDate(-1, 6);
  if (value === "next_week_sunday") return weekDate(1, 6);
  if (value === "this_month_first") return monthDate(0);
  if (value === "last_month_first") return monthDate(-1);
  if (value === "next_month_first") return monthDate(1);
  if (value === "this_month_last") return monthDate(0, true);
  if (value === "last_month_last") return monthDate(-1, true);
  if (value === "next_month_last") return monthDate(1, true);
  if (value === "this_year_first") return `${year}-01-01`;
  if (value === "this_year_last") return `${year}-12-31`;
  return "";
}

function normalizeDatePresetValue(rawValue) {
  if (rawValue == null || rawValue === "") return null;
  if (typeof rawValue === "string") {
    const value = text(rawValue);
    if (validDateKey(value)) return { type: "fixed", value };
    if (DATE_PRESET_RULES.has(value) && value !== "fixed" && value !== "unlimited") {
      return { type: "relative", value };
    }
    return null;
  }
  if (typeof rawValue !== "object" || Array.isArray(rawValue)) return null;
  const type = text(rawValue.type);
  const value = text(rawValue.value);
  if (type === "fixed") return validDateKey(value) ? { type: "fixed", value } : null;
  if (type === "relative" && DATE_PRESET_RULES.has(value) && value !== "fixed" && value !== "unlimited") {
    return { type: "relative", value };
  }
  return null;
}

function isBoundTeacherPreset(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    && (text(value.mode) === "bound_teachers" || (text(value.type) === "dynamic" && text(value.value) === "bound_teachers"));
}

function resolveFilterPreset(preset = {}, now = new Date(), dynamicTeacherNames = []) {
  const resolved = {};
  for (const [filterKey, rawValue] of Object.entries(preset || {})) {
    if (FILTER_PRESET_DATE_KEYS.has(filterKey)) {
      const dateValue = normalizeDatePresetValue(rawValue);
      resolved[filterKey] = dateValue
        ? resolveDatePreset(dateValue, dateValue.type === "fixed" ? dateValue.value : "", now)
        : "";
      continue;
    }
    if (FILTER_PRESET_TEACHER_KEYS.has(filterKey) && isBoundTeacherPreset(rawValue)) {
      resolved[filterKey] = normalizeTeacherNameList(dynamicTeacherNames);
      continue;
    }
    resolved[filterKey] = rawValue;
  }
  return resolved;
}

function resolveFilterPresets(presets = {}, now = new Date(), dynamicTeacherNames = []) {
  return Object.fromEntries(Object.entries(presets || {}).map(([viewKey, preset]) => [
    viewKey,
    resolveFilterPreset(preset, now, dynamicTeacherNames),
  ]));
}

function storedFilterPresets(whereSql, params = []) {
  const presets = {};
  for (const row of all(`
    SELECT view_key, filter_key, filter_value_json
    FROM ${whereSql}
    ORDER BY view_key, filter_key
  `, params)) {
    const viewKey = text(row.view_key);
    const filterKey = text(row.filter_key);
    if (!viewKey || !filterKey) continue;
    if (!presets[viewKey]) presets[viewKey] = {};
    presets[viewKey][filterKey] = parseStoredJson(row.filter_value_json, "");
  }
  return presets;
}

function userFilterPresets(userId) {
  if (!userId || !tableExists("user_filter_presets")) return {};
  return storedFilterPresets("user_filter_presets WHERE user_id = ?", [Number(userId)]);
}

function roleFilterPresets(role) {
  const roleCode = canonicalRole(role);
  if (!roleCode || !tableExists("role_filter_presets")) return {};
  return storedFilterPresets("role_filter_presets WHERE role_code = ?", [roleCode]);
}

function normalizeFilterPresets(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const normalized = {};
  for (const [viewKey, filters] of Object.entries(source)) {
    const cleanView = text(viewKey);
    if (!cleanView || !FILTER_PRESET_VIEW_KEYS.includes(cleanView)) continue;
    const filterObj = filters && typeof filters === "object" && !Array.isArray(filters) ? filters : {};
    for (const [filterKey, rawValue] of Object.entries(filterObj)) {
      const key = text(filterKey);
      if (!key) continue;
      let value = "";
      if (FILTER_PRESET_DATE_KEYS.has(key)) {
        value = normalizeDatePresetValue(rawValue);
      } else if (FILTER_PRESET_TEACHER_KEYS.has(key)) {
        value = isBoundTeacherPreset(rawValue)
          ? { mode: "bound_teachers" }
          : normalizeTeacherNameList(rawValue);
      } else {
        value = rawValue === null || rawValue === undefined ? "" : rawValue;
      }
      if (FILTER_PRESET_DATE_KEYS.has(key) && !value) continue;
      if (Array.isArray(value) && !value.length) continue;
      if (!Array.isArray(value) && !text(value)) continue;
      if (!normalized[cleanView]) normalized[cleanView] = {};
      normalized[cleanView][key] = value;
    }
  }
  return normalized;
}

function setRoleFilterPresets(role, presets = {}) {
  const roleCode = canonicalRole(role);
  const normalized = normalizeFilterPresets(presets);
  const insert = db.prepare(`
    INSERT INTO role_filter_presets(role_code, view_key, filter_key, filter_value_json, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(role_code, view_key, filter_key) DO UPDATE SET
      filter_value_json = excluded.filter_value_json,
      updated_at = CURRENT_TIMESTAMP
  `);
  withTransaction(() => {
    db.prepare("DELETE FROM role_filter_presets WHERE role_code = ?").run(roleCode);
    for (const [viewKey, filters] of Object.entries(normalized)) {
      for (const [filterKey, value] of Object.entries(filters)) {
        insert.run(roleCode, viewKey, filterKey, JSON.stringify(value));
      }
    }
  });
  return normalized;
}

function setUserFilterPresets(userId, presets = {}) {
  const normalized = normalizeFilterPresets(presets);
  const insert = db.prepare(`
    INSERT INTO user_filter_presets(user_id, view_key, filter_key, filter_value_json, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, view_key, filter_key) DO UPDATE SET
      filter_value_json = excluded.filter_value_json,
      updated_at = CURRENT_TIMESTAMP
  `);
  withTransaction(() => {
    db.prepare("DELETE FROM user_filter_presets WHERE user_id = ?").run(Number(userId));
    for (const [viewKey, filters] of Object.entries(normalized)) {
      for (const [filterKey, value] of Object.entries(filters)) {
        insert.run(Number(userId), viewKey, filterKey, JSON.stringify(value));
      }
    }
  });
  return normalized;
}

function setUserPermissionOverride(userId, enabled, permissions = []) {
  const overrideEnabled = Number(enabled) === 1 || enabled === true ? 1 : 0;
  const keys = normalizePermissionKeys(permissions);
  const insert = db.prepare(`
    INSERT INTO user_page_permissions(user_id, permission_key, enabled, updated_at)
    VALUES (?, ?, 1, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, permission_key) DO UPDATE SET enabled = 1, updated_at = CURRENT_TIMESTAMP
  `);
  withTransaction(() => {
    db.prepare("UPDATE users SET permission_override_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(overrideEnabled, Number(userId));
    db.prepare("DELETE FROM user_page_permissions WHERE user_id = ?").run(Number(userId));
    if (overrideEnabled) {
      for (const key of keys) insert.run(Number(userId), key);
    }
  });
  return overrideEnabled ? keys : null;
}

function publicUser(row) {
  if (!row) return null;
  const role = canonicalRole(row.role);
  const boundTeacherNames = userTeacherBindings(row.id);
  const permissions = userPermissionKeys(row);
  const readonly = userReadonly(row) ? 1 : 0;
  const rolePresets = roleFilterPresets(role);
  const legacyUserPresets = Object.keys(rolePresets).length ? {} : userFilterPresets(row.id);
  const filterPresets = resolveFilterPresets(
    Object.keys(rolePresets).length ? rolePresets : legacyUserPresets,
    new Date(),
    boundTeacherNames,
  );
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name || row.username,
    status: row.status || "active",
    role,
    raw_role: row.role,
    role_label: roleLabel(role),
    teacher_name: row.teacher_name || "",
    bound_teacher_names: boundTeacherNames,
    teacher_names: boundTeacherNames,
    teacherNames: boundTeacherNames,
    readonly,
    readonly_override: row.readonly_override === null || row.readonly_override === undefined ? null : Number(row.readonly_override),
    permission_override_enabled: Number(row.permission_override_enabled || 0),
    permissions,
    role_permissions: rolePermissionKeys(role),
    first_accessible_view: firstAccessibleViewFor(role, permissions),
    firstAccessibleView: firstAccessibleViewFor(role, permissions),
    filter_presets: filterPresets,
    filter_preset_source: Object.keys(rolePresets).length ? "role" : (Object.keys(legacyUserPresets).length ? "legacy_user" : ""),
  };
}

function permissionDiagnostics(current) {
  const warnings = [];
  const validPermissionKeys = permissionKeySet();
  const roleRecords = tableExists("roles")
    ? all("SELECT code, name, description, is_system, readonly FROM roles ORDER BY code")
    : SYSTEM_ROLE_DEFS;
  const invalidRolePermissions = tableExists("role_permissions")
    ? all("SELECT role_code, permission_key FROM role_permissions WHERE enabled = 1 ORDER BY role_code, permission_key")
      .filter((row) => !validPermissionKeys.has(text(row.permission_key)))
    : [];
  const invalidUserPermissions = tableExists("user_page_permissions")
    ? all(`
      SELECT u.username, upp.permission_key
      FROM user_page_permissions upp
      JOIN users u ON u.id = upp.user_id
      WHERE upp.enabled = 1
      ORDER BY u.username, upp.permission_key
    `).filter((row) => !validPermissionKeys.has(text(row.permission_key)))
    : [];

  for (const row of invalidRolePermissions) {
    warnings.push({
      type: "unknown_permission_key",
      role: text(row.role_code),
      permission_key: text(row.permission_key),
      message: `角色 ${text(row.role_code)} 包含前端不存在的权限 key：${text(row.permission_key)}`,
    });
  }
  for (const row of invalidUserPermissions) {
    warnings.push({
      type: "unknown_permission_key",
      username: text(row.username),
      permission_key: text(row.permission_key),
      message: `账号 ${text(row.username)} 包含前端不存在的权限 key：${text(row.permission_key)}`,
    });
  }

  const roles = roleRecords.map((row) => {
    const code = text(row.code);
    const canonicalCode = canonicalRole(code);
    const mapped = SYSTEM_ROLE_CODES.includes(canonicalCode);
    const permissions = mapped ? rolePermissionKeys(canonicalCode) : [];
    if (!mapped) {
      warnings.push({
        type: "unmapped_role_code",
        role: code,
        message: `角色 code ${code} 不是内置角色，且没有历史角色映射`,
      });
    }
    if (!permissions.length) {
      warnings.push({
        type: "role_without_permissions",
        role: code,
        canonical_role: canonicalCode,
        message: `角色 ${code} 没有任何可用页面权限`,
      });
    }
    return {
      code,
      canonical_code: canonicalCode,
      name: row.name || roleLabel(canonicalCode),
      readonly: mapped ? (roleReadonly(canonicalCode) ? 1 : 0) : Number(row.readonly || 0),
      permission_count: permissions.length,
      permissions,
      first_accessible_view: firstAccessibleViewFor(canonicalCode, permissions),
      is_legacy_code: mapped && code !== canonicalCode,
    };
  });

  const accounts = (tableExists("users") ? all("SELECT * FROM users ORDER BY username") : []).map((row) => {
    const rawRole = text(row.role);
    const role = canonicalRole(rawRole);
    const validRole = SYSTEM_ROLE_CODES.includes(role);
    const overrideEnabled = Number(row.permission_override_enabled || 0) === 1;
    const overridePermissions = overrideEnabled && tableExists("user_page_permissions")
      ? normalizePermissionKeys(all(`
        SELECT permission_key
        FROM user_page_permissions
        WHERE user_id = ? AND enabled = 1
        ORDER BY permission_key
      `, [Number(row.id)]).map((item) => item.permission_key))
      : [];
    const rolePermissions = validRole ? rolePermissionKeys(role) : [];
    const permissions = validRole ? userPermissionKeys(row) : [];
    const firstAccessibleView = firstAccessibleViewFor(role, permissions);
    if (!validRole) {
      warnings.push({
        type: "account_role_missing",
        username: text(row.username),
        role: rawRole,
        message: `账号 ${text(row.username)} 的角色 ${rawRole} 不存在且没有兼容映射`,
      });
    }
    if (text(row.status) !== "active") {
      warnings.push({
        type: "account_inactive",
        username: text(row.username),
        status: text(row.status),
        message: `账号 ${text(row.username)} 当前状态不是 active`,
      });
    }
    if (!firstAccessibleView) {
      warnings.push({
        type: "account_without_accessible_view",
        username: text(row.username),
        role,
        message: `账号 ${text(row.username)} 没有任何可访问页面`,
      });
    }
    if (overrideEnabled && !overridePermissions.length) {
      warnings.push({
        type: "empty_permission_override",
        username: text(row.username),
        role,
        message: `账号 ${text(row.username)} 已开启账号级权限覆盖但没有有效页面权限，系统已回退到角色权限`,
      });
    }
    return {
      username: row.username,
      raw_role: rawRole,
      role: rawRole,
      normalized_role: role,
      role_label: roleLabel(role),
      status: row.status,
      readonly: userReadonly(row) ? 1 : 0,
      permission_override_enabled: Number(row.permission_override_enabled || 0),
      permission_source: overrideEnabled && overridePermissions.length ? "user_override" : "role",
      user_permission_count: overridePermissions.length,
      role_permission_count: rolePermissions.length,
      permission_count: permissions.length,
      permissions,
      first_accessible_view: firstAccessibleView,
    };
  });

  const currentPermissions = normalizePermissionKeys(current?.permissions || []);
  return {
    app_version: APP_VERSION,
    current_user: current
      ? {
        username: current.username,
        raw_role: current.raw_role,
        role: current.role,
        normalized_role: canonicalRole(current.role),
        role_label: current.role_label,
        status: current.status,
        readonly: current.readonly,
        permission_override_enabled: Number(current.permission_override_enabled || 0),
        permission_count: currentPermissions.length,
        permissions: currentPermissions,
        first_accessible_view: firstAccessibleViewFor(current.role, currentPermissions),
      }
      : null,
    roles,
    accounts,
    warnings,
  };
}

function currentUser(req) {
  const sid = parseCookies(req).liming_session;
  const session = sid ? sessions.get(sid) : null;
  if (!session || session.expires_at < Date.now()) {
    if (sid) sessions.delete(sid);
    return null;
  }
  const row = get("SELECT * FROM users WHERE id = ? AND status = 'active'", [session.user_id]);
  if (!row) {
    sessions.delete(sid);
    return null;
  }
  return publicUser(row);
}

function setSessionCookie(res, sid) {
  const secure = secureCookies ? "; Secure" : "";
  res.setHeader("set-cookie", `liming_session=${encodeURIComponent(sid)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}`);
}

function clearSessionCookie(res) {
  const secure = secureCookies ? "; Secure" : "";
  res.setHeader("set-cookie", `liming_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`);
}

function loginUser(username, password) {
  const row = get("SELECT * FROM users WHERE username = ? AND status = 'active'", [text(username)]);
  if (!row || !verifyPassword(password, row.password_hash)) return null;
  return row;
}

function actorCanManageUser(actor, targetRole = "") {
  if (!actor) return false;
  const actorRole = canonicalRole(actor.role);
  const target = canonicalRole(targetRole);
  if (isSuperRole(actorRole)) return true;
  if (actorRole === "academic") return target === "teacher";
  return false;
}

function userRows(actor) {
  const rows = all(`
    SELECT id, username, display_name, role, teacher_name, readonly_override, permission_override_enabled, status, created_at, updated_at
    FROM users
    WHERE status <> 'deleted'
    ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'academic' THEN 2 WHEN 'finance' THEN 3 ELSE 4 END, display_name, username
  `);
  const visibleRows = canonicalRole(actor.role) === "academic" ? rows.filter((row) => canonicalRole(row.role) === "teacher") : rows;
  return visibleRows.map((row) => ({
    ...row,
    ...publicUser(row),
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

function ensureValidUserRole(role) {
  const value = canonicalRole(role || "teacher");
  return roleExists(value) ? value : "";
}

function createUser(actor, body) {
  const role = ensureValidUserRole(body.role);
  if (!role) return { error: "role is invalid", status: 400 };
  if (!actorCanManageUser(actor, role)) return { error: "当前角色不能任命该权限", status: 403 };
  const username = text(body.username);
  const displayName = text(body.display_name) || username;
  const invalidTeacherNames = invalidTeacherNameList(body.teacher_names || body.teacher_name);
  if (invalidTeacherNames.length) return { error: teacherNameError(invalidTeacherNames[0]), status: 400 };
  const unknownTeacherNames = unknownTeacherNameList(body.teacher_names || body.teacher_name);
  if (unknownTeacherNames.length) return { error: `绑定老师必须来自教师档案：${unknownTeacherNames.join("、")}`, status: 400 };
  const teacherNames = normalizeTeacherNameList(body.teacher_names || body.teacher_name);
  const teacherName = text(teacherNames[0] || "");
  const password = String(body.password || "");
  if (!username || password.length < 6) return { error: "username and password(>=6) are required", status: 400 };
  if (get("SELECT id FROM users WHERE username = ?", [username])) return { error: "username already exists", status: 409 };
  const result = db.prepare(`
    INSERT INTO users(username, display_name, role, teacher_name, password_hash, status)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(username, displayName, role, teacherName, passwordHash(password), text(body.status || "active"));
  const userId = Number(result.lastInsertRowid);
  setUserTeacherBindings(userId, teacherNames);
  return publicUser(get("SELECT * FROM users WHERE id = ?", [userId]));
}

function patchUser(actor, id, body) {
  const current = get("SELECT * FROM users WHERE id = ?", [Number(id)]);
  if (!current) return { error: "user not found", status: 404 };
  if (current.status === "deleted") return { error: "已删除账号不能直接修改", status: 409 };
  const nextRole = Object.prototype.hasOwnProperty.call(body, "role") ? ensureValidUserRole(body.role) : current.role;
  if (!nextRole) return { error: "role is invalid", status: 400 };
  if (!actorCanManageUser(actor, current.role) || !actorCanManageUser(actor, nextRole)) {
    return { error: "当前角色不能修改该账号权限", status: 403 };
  }
  if (Number(actor.id) === Number(id) && text(body.status) && text(body.status) !== "active") {
    return { error: "不能停用当前登录账号", status: 400 };
  }
  const payload = {};
  for (const field of ["username", "display_name", "role", "teacher_name", "status"]) {
    if (field === "teacher_name" && (Object.prototype.hasOwnProperty.call(body, "teacher_names") || Object.prototype.hasOwnProperty.call(body, "teacher_name"))) continue;
    if (Object.prototype.hasOwnProperty.call(body, field)) payload[field] = text(body[field]);
  }
  const hasTeacherBindingPayload = Object.prototype.hasOwnProperty.call(body, "teacher_names") || Object.prototype.hasOwnProperty.call(body, "teacher_name");
  const invalidTeacherNames = hasTeacherBindingPayload ? invalidTeacherNameList(body.teacher_names || body.teacher_name) : [];
  if (invalidTeacherNames.length) return { error: teacherNameError(invalidTeacherNames[0]), status: 400 };
  const unknownTeacherNames = hasTeacherBindingPayload ? unknownTeacherNameList(body.teacher_names || body.teacher_name) : [];
  if (unknownTeacherNames.length) return { error: `绑定老师必须来自教师档案：${unknownTeacherNames.join("、")}`, status: 400 };
  const nextTeacherNames = hasTeacherBindingPayload ? normalizeTeacherNameList(body.teacher_names || body.teacher_name) : null;
  if (Object.prototype.hasOwnProperty.call(body, "readonly_override")) {
    payload.readonly_override = normalizeReadonlyOverride(body.readonly_override);
  }
  if (Object.prototype.hasOwnProperty.call(body, "permission_override_enabled")) {
    payload.permission_override_enabled = Number(body.permission_override_enabled) ? 1 : 0;
  }
  payload.updated_at = new Date().toISOString();
  patchTable("users", "id", Number(id), ["username", "display_name", "role", "teacher_name", "readonly_override", "permission_override_enabled", "status", "updated_at"], payload);
  if (hasTeacherBindingPayload) setUserTeacherBindings(Number(id), nextTeacherNames || []);
  return publicUser(get("SELECT * FROM users WHERE id = ?", [Number(id)]));
}

function resetUserPassword(actor, id, password) {
  const current = get("SELECT * FROM users WHERE id = ?", [Number(id)]);
  if (!current) return { error: "user not found", status: 404 };
  if (current.status === "deleted") return { error: "已删除账号不能重置密码", status: 409 };
  if (!actorCanManageUser(actor, current.role)) return { error: "当前角色不能重置该账号密码", status: 403 };
  const next = String(password || "");
  if (next.length < 6) return { error: "password must be at least 6 chars", status: 400 };
  db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(passwordHash(next), new Date().toISOString(), Number(id));
  return { ok: true };
}

function updateUserAccessConfig(actor, id, body = {}) {
  const current = get("SELECT * FROM users WHERE id = ?", [Number(id)]);
  if (!current) return { error: "user not found", status: 404 };
  if (current.status === "deleted") return { error: "已删除账号不能修改权限", status: 409 };
  if (!actorCanManageUser(actor, current.role)) return { error: "当前角色不能修改该账号权限", status: 403 };
  const updates = {};
  if (Object.prototype.hasOwnProperty.call(body, "readonly_override")) {
    updates.readonly_override = normalizeReadonlyOverride(body.readonly_override);
  }
  if (Object.keys(updates).length) {
    updates.updated_at = new Date().toISOString();
    patchTable("users", "id", Number(id), ["readonly_override", "updated_at"], updates);
  }
  if (Object.prototype.hasOwnProperty.call(body, "permission_override_enabled") || Object.prototype.hasOwnProperty.call(body, "permissions")) {
    const enabled = Object.prototype.hasOwnProperty.call(body, "permission_override_enabled")
      ? body.permission_override_enabled
      : true;
    setUserPermissionOverride(Number(id), enabled, body.permissions || []);
  }
  if (Object.prototype.hasOwnProperty.call(body, "teacher_names") || Object.prototype.hasOwnProperty.call(body, "teacher_name")) {
    const invalidTeacherNames = invalidTeacherNameList(body.teacher_names || body.teacher_name);
    if (invalidTeacherNames.length) return { error: teacherNameError(invalidTeacherNames[0]), status: 400 };
    const unknownTeacherNames = unknownTeacherNameList(body.teacher_names || body.teacher_name);
    if (unknownTeacherNames.length) return { error: `绑定老师必须来自教师档案：${unknownTeacherNames.join("、")}`, status: 400 };
    setUserTeacherBindings(Number(id), normalizeTeacherNameList(body.teacher_names || body.teacher_name));
  }
  if (Object.prototype.hasOwnProperty.call(body, "filter_presets")) {
    setUserFilterPresets(Number(id), body.filter_presets || {});
  }
  return publicUser(get("SELECT * FROM users WHERE id = ?", [Number(id)]));
}

function deleteUser(actor, id) {
  if (!isSuperRole(actor?.role)) return { error: "只有老板账号可以删除账号", status: 403 };
  const targetId = Number(id);
  const current = get("SELECT * FROM users WHERE id = ?", [targetId]);
  if (!current) return { error: "user not found", status: 404 };
  if (current.status === "deleted") return { error: "账号已删除", status: 409 };
  if (Number(actor.id) === targetId) return { error: "不能删除当前登录账号", status: 400 };
  if (isSuperRole(current.role)) {
    return { error: "老板账号不可删除", status: 403 };
  }
  db.prepare("UPDATE users SET status = 'deleted', updated_at = ? WHERE id = ?")
    .run(new Date().toISOString(), targetId);
  for (const [sid, session] of sessions.entries()) {
    if (Number(session.user_id) === targetId) sessions.delete(sid);
  }
  return {
    ok: true,
    deleted: true,
    soft_deleted: true,
    status: "deleted",
    user: {
      ...publicUser(get("SELECT * FROM users WHERE id = ?", [targetId])),
      status: "deleted",
    },
  };
}

function changeOwnPassword(user, currentPassword, nextPassword) {
  const row = get("SELECT * FROM users WHERE id = ? AND status = 'active'", [Number(user.id)]);
  if (!row || !verifyPassword(currentPassword, row.password_hash)) return { error: "当前密码不正确", status: 400 };
  const next = String(nextPassword || "");
  if (next.length < 6) return { error: "新密码至少 6 位", status: 400 };
  db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(passwordHash(next), new Date().toISOString(), Number(user.id));
  return { ok: true };
}

const USER_IMPORT_HEADERS = ["手机号/账号", "显示姓名", "角色", "绑定老师", "初始密码", "是否只读", "状态"];

const USER_IMPORT_HEADER_ALIASES = {
  username: [/账号|用户名|手机号|手机|电话/],
  display_name: [/显示姓名|姓名|名称|昵称/],
  role: [/角色|权限/],
  teacher_name: [/绑定老师|绑定教师|授课老师|教师姓名|老师姓名|老师/],
  password: [/初始密码|密码/],
  readonly: [/是否只读|只读|readonly/],
  status: [/状态|启用/],
};

const USER_IMPORT_ROLE_ALIASES = new Map([
  ["boss", "owner"],
  ["owner", "owner"],
  ["qing", "owner"],
  ["老板", "owner"],
  ["admin", "owner"],
  ["管理员", "owner"],
  ["jiaowu", "academic"],
  ["academic", "academic"],
  ["教务", "academic"],
  ["finance", "helper"],
  ["财务", "helper"],
  ["helper", "helper"],
  ["xiaozhushou", "helper"],
  ["小助手", "helper"],
  ["teacher", "teacher"],
  ["老师", "teacher"],
  ["教师", "teacher"],
  ["assistant", "assistant"],
  ["助教", "assistant"],
]);

const USER_IMPORT_STATUS_ALIASES = new Map([
  ["active", "active"],
  ["启用", "active"],
  ["正常", "active"],
  ["disabled", "disabled"],
  ["停用", "disabled"],
  ["禁用", "disabled"],
]);

function userImportTemplateSheets() {
  return [
    {
      name: "账号导入",
      rows: [
        USER_IMPORT_HEADERS,
        ["13800000000", "张老师", "老师", "张老师", "", "是", "active"],
      ],
    },
    {
      name: "填写说明",
      rows: [
        ["字段", "说明"],
        ["手机号/账号", "必填，建议老师账号使用手机号；旧模板中的手机号列也可以识别。"],
        ["显示姓名", "账号显示名称；旧模板中的教师姓名列会同时作为显示姓名和绑定老师。"],
        ["角色", "仅保留五类：老板、教务、小助手、助教、老师。"],
        ["绑定老师", "老师账号必填，必须和课程表中的授课老师名称一致。"],
        ["初始密码", "可填写；为空且账号是手机号时，默认使用手机号后 6 位。"],
        ["是否只读", "老板、教务默认否；小助手、助教、老师默认是。"],
        ["状态", "可填 active/disabled，或中文：启用、停用。"],
      ],
    },
  ];
}

function normalizedUserImportHeader(value) {
  return text(value).replace(/\s+/g, "").replace(/[：:]/g, "");
}

function userImportHeaderField(value) {
  const header = normalizedUserImportHeader(value);
  for (const [field, patterns] of Object.entries(USER_IMPORT_HEADER_ALIASES)) {
    if (patterns.some((pattern) => pattern.test(header))) return field;
  }
  return "";
}

function readUserImportSheet(buffer) {
  const entries = unzipXlsx(buffer);
  const sheets = workbookSheets(entries).filter((sheet) => sheet.state !== "hidden" && sheet.state !== "veryHidden");
  const preferredNames = new Set(["账号导入", "老师账号", "教师账号", "账号导入模板"]);
  const preferred = sheets.filter((sheet) => preferredNames.has(sheet.name));
  const candidates = [...preferred, ...sheets.filter((sheet) => !preferredNames.has(sheet.name))];
  for (const sheetInfo of candidates) {
    const sheet = readXlsxSheetRows(buffer, sheetInfo.name);
    if (sheet.rows.some((row) => row.values.some((value) => text(value)))) return sheet;
  }
  return candidates[0] ? readXlsxSheetRows(buffer, candidates[0].name) : { sheet_name: "", rows: [] };
}

function userImportHeader(rows) {
  for (const row of rows.slice(0, 20)) {
    const columns = {};
    for (const [index, value] of row.values.entries()) {
      const field = userImportHeaderField(value);
      if (field && columns[field] == null) columns[field] = index;
    }
    if (columns.username != null || (columns.display_name != null && columns.teacher_name != null)) {
      return { source_row: row.source_row, columns };
    }
  }
  return null;
}

function userImportCell(row, columns, field) {
  const index = columns[field];
  return index == null ? "" : row.values[index];
}

function normalizeImportedUserRole(value, fallback = "teacher") {
  const raw = text(value || fallback);
  const key = raw.toLowerCase();
  return USER_IMPORT_ROLE_ALIASES.get(raw) || USER_IMPORT_ROLE_ALIASES.get(key) || ensureValidUserRole(raw) || fallback;
}

function normalizeImportedUserStatus(value) {
  const raw = text(value || "active");
  const key = raw.toLowerCase();
  return USER_IMPORT_STATUS_ALIASES.get(raw) || USER_IMPORT_STATUS_ALIASES.get(key) || "active";
}

function normalizeImportedReadonly(value, role) {
  const raw = text(value);
  if (!raw) return defaultRoleReadonly(role);
  if (["是", "yes", "true", "1", "只读"].includes(raw.toLowerCase())) return true;
  if (["否", "no", "false", "0", "可编辑", "不是"].includes(raw.toLowerCase())) return false;
  return defaultRoleReadonly(role);
}

function importUsername(rawValue) {
  const raw = text(rawValue).replace(/\s+/g, "");
  const digits = normalizedPhoneAccount(raw);
  return digits.length >= 6 && /^[\d\-()+]+$/.test(raw) ? digits : raw;
}

function importedInitialPassword(rawPassword, username) {
  const explicit = String(rawPassword || "");
  if (explicit) return explicit.length >= 6 ? explicit : "123456";
  const phone = normalizedPhoneAccount(username);
  return phone.length >= 6 && phone === username ? phone.slice(-6) : "123456";
}

function teacherTemplateRows() {
  const templatePath = path.join(dataDir, "templates", "teacher_template.xlsx");
  if (!fs.existsSync(templatePath)) return [];
  const buffer = fs.readFileSync(templatePath);
  const sheet = readUserImportSheet(buffer);
  const header = userImportHeader(sheet.rows);
  if (!header) return [];
  const rows = [];
  for (const row of sheet.rows.filter((item) => item.source_row > header.source_row)) {
    if (!row.values.some((value) => text(value))) continue;
    const username = importUsername(userImportCell(row, header.columns, "username"));
    const displayName = text(userImportCell(row, header.columns, "display_name")) || text(userImportCell(row, header.columns, "teacher_name")) || username;
    const role = normalizeImportedUserRole(userImportCell(row, header.columns, "role"), "teacher");
    const teacherName = role === "teacher"
      ? (text(userImportCell(row, header.columns, "teacher_name")) || displayName)
      : text(userImportCell(row, header.columns, "teacher_name"));
    if (teacherName && invalidTeacherNameList(teacherName).length) continue;
    const initialPassword = importedInitialPassword(userImportCell(row, header.columns, "password"), username);
    const status = normalizeImportedUserStatus(userImportCell(row, header.columns, "status"));
    const readonly = normalizeImportedReadonly(userImportCell(row, header.columns, "readonly"), role);
    if (username && displayName) {
      rows.push({
        username,
        display_name: displayName,
        role,
        teacher_name: teacherName,
        initial_password: initialPassword,
        readonly,
        status,
        sheet: sheet.sheet_name,
        source_row: row.source_row,
      });
    }
  }
  const seen = new Set();
  return rows.filter((row) => {
    const key = row.username;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function importTeacherUsersFromTemplate(actor, options = {}) {
  if (!actorCanManageUser(actor, "teacher")) return { error: "当前角色不能创建老师账号", status: 403 };
  const resetPassword = options.reset_password === true;
  const rows = teacherTemplateRows();
  const backup = backupDb("pre_teacher_accounts");
  let created = 0;
  let updated = 0;
  let skippedDeleted = 0;
  let skippedMissingTeachers = 0;
  const accounts = [];
  const knownTeachers = teacherProfileNameSet();
  for (const row of rows) {
    if (!actorCanManageUser(actor, row.role)) continue;
    const teacherNames = normalizeTeacherNameList(row.teacher_name);
    if (teacherNames.some((name) => !knownTeachers.has(name))) {
      skippedMissingTeachers += 1;
      continue;
    }
    const username = row.username;
    const initialPassword = row.initial_password;
    const existing = get("SELECT * FROM users WHERE username = ?", [username]);
    if (existing?.status === "deleted") {
      skippedDeleted += 1;
      continue;
    }
    if (existing) {
      const payload = {
        display_name: row.display_name,
        role: row.role,
        teacher_name: teacherNames[0] || "",
        status: row.status,
        updated_at: new Date().toISOString(),
      };
      if (resetPassword) payload.password_hash = passwordHash(initialPassword);
      patchTable("users", "id", existing.id, ["display_name", "role", "teacher_name", "status", "updated_at", "password_hash"], payload);
      setUserTeacherBindings(Number(existing.id), teacherNames);
      updated += 1;
    } else {
      const result = db.prepare(`
        INSERT INTO users(username, display_name, role, teacher_name, password_hash, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(username, row.display_name, row.role, teacherNames[0] || "", passwordHash(initialPassword), row.status);
      setUserTeacherBindings(Number(result.lastInsertRowid), teacherNames);
      created += 1;
    }
    accounts.push({ username, display_name: row.display_name, role: row.role, teacher_name: row.teacher_name, status: row.status, readonly: row.readonly });
  }
  return { ok: true, created, updated, skipped_deleted: skippedDeleted, skipped_missing_teachers: skippedMissingTeachers, total: rows.length, accounts, backup };
}

function syncTeacherAccountsFromProfiles(actor) {
  if (!actorCanManageUser(actor, "teacher")) return { error: "当前角色不能创建老师账号", status: 403 };
  const teacherRows = all("SELECT id, name, phone FROM teachers ORDER BY name");
  const groups = new Map();
  let skippedInvalid = 0;
  for (const teacher of teacherRows) {
    const phone = normalizedPhoneAccount(teacher.phone);
    if (phone.length < 6) {
      skippedInvalid += 1;
      continue;
    }
    if (!groups.has(phone)) groups.set(phone, []);
    groups.get(phone).push(teacher);
  }

  let created = 0;
  let existing = 0;
  let conflicts = 0;
  const createdAccounts = [];
  const conflictAccounts = [];
  const duplicateMerged = [...groups.values()].reduce((sum, rows) => sum + Math.max(0, rows.length - 1), 0);
  const bindTeacher = db.prepare("INSERT OR IGNORE INTO user_teacher_bindings(user_id, teacher_name) VALUES (?, ?)");

  withTransaction(() => {
    for (const [phone, teachers] of groups.entries()) {
      const primaryTeacher = teachers[0];
      const displayName = text(primaryTeacher.name) || phone;
      const existingUser = get("SELECT * FROM users WHERE username = ?", [phone]);
      if (existingUser) {
        if (canonicalRole(existingUser.role) !== "teacher") {
          conflicts += 1;
          conflictAccounts.push({ username: phone, role: canonicalRole(existingUser.role), teachers: teachers.map((row) => row.name) });
          continue;
        }
        for (const teacher of teachers) bindTeacher.run(Number(existingUser.id), text(teacher.name));
        db.prepare("UPDATE users SET teacher_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(text(primaryTeacher.name), Number(existingUser.id));
        existing += 1;
        continue;
      }
      const result = db.prepare(`
        INSERT INTO users(username, display_name, role, teacher_name, password_hash, status)
        VALUES (?, ?, 'teacher', ?, ?, 'active')
      `).run(phone, displayName, displayName, passwordHash(phone.slice(-6)));
      for (const teacher of teachers) bindTeacher.run(Number(result.lastInsertRowid), text(teacher.name));
      created += 1;
      createdAccounts.push({
        id: Number(result.lastInsertRowid),
        username: phone,
        display_name: displayName,
        teachers: teachers.map((row) => row.name),
      });
    }
  });

  const skipped = skippedInvalid + existing + conflicts;
  return {
    ok: true,
    total_teachers: teacherRows.length,
    valid_phone_count: groups.size,
    created,
    existing,
    conflicts,
    skipped_invalid: skippedInvalid,
    skipped,
    duplicate_merged: duplicateMerged,
    created_accounts: createdAccounts,
    conflict_accounts: conflictAccounts,
  };
}

function roleCan(user, area, action = "read") {
  if (!user) return false;
  const role = canonicalRole(user.role);
  if (isSuperRole(role)) return true;
  if (role === "teacher") {
    if (action !== "read") return false;
    return userCanAreaByPermissions(user, area);
  }
  if (role === "academic") {
    if (["roles", "audit", "coreExport", "staff", "expenses"].includes(area)) return false;
    if (action !== "read" && ["finance", "operationLogs"].includes(area)) return false;
    return userCanAreaByPermissions(user, area);
  }
  if (role === "helper") {
    if (action !== "read" && !["schedule", "students", "recharges"].includes(area)) return false;
    return userCanAreaByPermissions(user, area);
  }
  if (role === "assistant") {
    if (action !== "read" && !["schedule"].includes(area)) return false;
    return userCanAreaByPermissions(user, area);
  }
  if (area === "roles") return false;
  if (action !== "read" && ["finance", "teacherSalary", "staff", "audit", "coreExport", "users"].includes(area)) return false;
  return userCanAreaByPermissions(user, area);
}

function apiArea(req, url) {
  const p = url.pathname;
  if ((p.startsWith("/api/salary-tables") || p.startsWith("/api/salary-templates")) || p === "/api/teacher-monthly-performance") return "teacherSalary";
  if (p.startsWith("/api/teacher-detail")) return p.includes("/salary/") ? "teacherSalary" : "profiles";
  if (p.startsWith("/api/data-center")) return "coreExport";
  if (p.startsWith("/api/roles")) return "roles";
  if (p.startsWith("/api/student-grade-stages")) return "students";
  if (p.startsWith("/api/class-groups")) return "students";
  if (p === "/api/dashboard") return "dashboard";
  if (p.startsWith("/api/users")) return "users";
  if (p.startsWith("/api/backups")) return "coreExport";
  if (p.startsWith("/api/export/finance") || p === "/api/finance-summary") return "finance";
  if (p === "/api/teacher-adjustments" || p === "/api/teacher-travel-fees") return "teacherTransport";
  if (p.includes("teacher-salary")) return "teacherSalary";
  if (p.startsWith("/api/operating-expenses")) return "expenses";
  if (p.startsWith("/api/staff")) return "staff";
  if (p.startsWith("/api/reconcile")) return "audit";
  if (p.startsWith("/api/audit") || p === "/api/source-workbooks" || p === "/api/import/source-workbook") return "audit";
  if (p === "/api/operation-logs") return "operationLogs";
  if (p === "/api/recharges" || p.startsWith("/api/recharges/")) return "recharges";
  if (p.startsWith("/api/opening-balances")) return "students";
  if (p.includes("/statement") || p.includes("student-statement")) return "studentBilling";
  if (p.includes("pricing")) return "pricing";
  if (p.includes("student") || p.startsWith("/api/fee-overrides")) return "students";
  if (p.startsWith("/api/course-notice") || p.startsWith("/api/teacher-course-notice")) return "schedule";
  if (p.includes("lessons") || p.includes("months") || p.includes("schedule-conflicts") || p === "/api/settings") return "schedule";
  if (p.startsWith("/api/teachers")) return "profiles";
  return "schedule";
}

function apiPagePermissionKeys(req, url) {
  const p = url.pathname;
  if ((p.startsWith("/api/salary-tables") || p.startsWith("/api/salary-templates"))) return ["teacherDetail"];
  if (p === "/api/teacher-monthly-performance") return ["teacherSalary"];
  if (p.startsWith("/api/teacher-detail")) return ["teacherDetail"];
  if (p === "/api/teacher-salary-rules/apply-selected") return ["teacherDetail"];
  if (p.startsWith("/api/data-center")) return ["audit"];
  if (p === "/api/dashboard") return ["dashboard"];
  if (p.startsWith("/api/users") || p.startsWith("/api/roles")) return ["userAdmin"];
  if (p.startsWith("/api/class-groups")) return ["classGroups"];
  if (p.startsWith("/api/student-grade-stages")) return ["studentProfiles"];
  if (req.method === "GET" && (p === "/api/student-pricing-query" || /^\/api\/student-pricing\/\d+\/courses$/.test(p))) return ["studentPricing", "studentQuery"];
  if (p.startsWith("/api/student-pricing")) return ["studentPricing"];
  if (p === "/api/students/batch-delete") return ["studentProfiles"];
  if (p.startsWith("/api/course-notice")) return ["courseNotice"];
  if (p.startsWith("/api/teacher-course-notice")) return ["teacherCourseNotice"];
  if (p === "/api/lessons-range") {
    return ["lessons", "weekMatrix", "feeDetails", "summary", "studentQuery", "teacherSalary", "teacherDetail"];
  }
  if (p === "/api/schedule-conflicts") return ["lessons", "weekMatrix"];
  if (p.startsWith("/api/lessons")) return ["lessons"];
  if (p.startsWith("/api/recharges")) return ["recharges"];
  if (p.startsWith("/api/opening-balances")) return ["openingBalances"];
  if (p.startsWith("/api/teachers")) {
    return [
      "teacherProfiles",
      "lessons",
      "weekMatrix",
      "courseNotice",
      "teacherCourseNotice",
      "teacherSalary",
      "teacherTravelFees",
      "teacherDetail",
      "teacherSalaryRules",
    ];
  }
  if (p === "/api/teacher-adjustments" || p === "/api/teacher-travel-fees") return ["teacherTravelFees"];
  if (p === "/api/teacher-salary-notes") return ["teacherSalary"];
  if (p.startsWith("/api/teacher-salary-rules")) return ["teacherSalaryRules"];
  if (p.startsWith("/api/finance-summary")) return ["finance"];
  if (p.startsWith("/api/operation-logs")) return ["operationLogs"];
  if (p.startsWith("/api/backups")) return ["audit"];
  if (p.startsWith("/api/staff-salary")) return ["staffPayroll"];
  if (p.startsWith("/api/staff-attendance")) return ["staffAttendance"];
  if (p.startsWith("/api/operating-expenses")) return ["expenses"];
  return [];
}

function authorizeApi(user, req, url) {
  const area = apiArea(req, url);
  const method = req.method;
  const accessAction = method === "GET" || isReadonlySafeMutation(req, url) ? "read" : "write";
  const role = canonicalRole(user.role);
  if (method === "GET" && ["/api/bootstrap", "/api/months"].includes(url.pathname)) return true;
  if (isSuperRole(role)) return true;
  if (url.pathname.startsWith('/api/tuoguan/')) return userHasAnyPermission(user,require('./domain/tuoguan_permissions').pages);
  if (url.pathname.startsWith("/api/data-center/preflight")) return canViewDataPreflight(user);
  if (url.pathname.startsWith("/api/data-center")) return canManageDataCenter(user);
  const pageKeys = apiPagePermissionKeys(req, url);
  if (pageKeys.length && !userHasAnyPermission(user, pageKeys)) return false;
  if (pageKeys.length && accessAction === "read") return true;
  if (area === "roles") return false;
  if (area === "dashboard") return method === "GET" && userHasAnyPermission(user, ["dashboard"]);
  if (url.pathname === "/api/teacher-salary-rules/batch" && role === "teacher" && !userReadonly(user)) return true;
  return roleCan(user, area, accessAction);
}

function isWriteMethod(method) {
  return !["GET", "HEAD", "OPTIONS"].includes(String(method || "GET").toUpperCase());
}

const READONLY_SAFE_MUTATION_PATHS = new Set([
  "/api/course-notice/complete",
  "/api/teacher-course-notice/complete",
]);

function isReadonlySafeMutation(req, url) {
  const method = String(req.method || "").toUpperCase();
  if (method === "POST" && READONLY_SAFE_MUTATION_PATHS.has(url.pathname)) return true;
  const dataCenterManagerMutations = new Set([
    "PUT /api/data-center/baidu/config",
    "PUT /api/data-center/baidu/settings",
    "POST /api/data-center/baidu/authorize",
    "POST /api/data-center/baidu/test",
    "POST /api/data-center/baidu/backups",
    "POST /api/data-center/jobs/export",
    "POST /api/data-center/jobs/preflight",
    "POST /api/data-center/backups/batch-download",
  ]);
  return dataCenterManagerMutations.has(`${method} ${url.pathname}`);
}

const READONLY_WRITE_MESSAGE = "当前账号为只读，不能修改数据";

function teacherNamesFromUrl(url) {
  return normalizeTeacherNameList([
    ...url.searchParams.getAll("teacher_names"),
    ...url.searchParams.getAll("teacher_names[]"),
    ...url.searchParams.getAll("teacher"),
  ]);
}

function filterLessonsByTeacherNames(rows, teacherNames = []) {
  const names = normalizeTeacherNameList(teacherNames);
  if (!names.length) return rows || [];
  const allowed = new Set(names);
  return (rows || []).filter((row) => allowed.has(text(row.teacher_name)));
}

// 学生参数使用重复 query 参数或逗号/顿号分隔均可；空格只做首尾清理，
// 不把姓名中的空格当作分隔符，保证 URL 解码后仍按原姓名匹配。
function studentNamesFromUrl(url) {
  const rawValues = [
    ...url.searchParams.getAll("student_names"),
    ...url.searchParams.getAll("student_names[]"),
    ...url.searchParams.getAll("student"),
  ];
  const seen = new Set();
  const names = [];
  for (const rawValue of rawValues) {
    for (const item of text(rawValue).split(/[、,，;；\n\r]+/)) {
      const name = text(item);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
  }
  return names.sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

// 多名学生采用“任意命中”而非“全部命中”。角色预筛选会在调用方先完成，
// 因而此处只收窄已授权的数据池。
function filterLessonsByStudentNames(rows, studentNames = []) {
  const names = studentNames || [];
  if (!names.length) return rows || [];
  const allowed = new Set(names);
  return (rows || []).filter((row) => splitStudents(row.student_names).some((name) => allowed.has(name)));
}

function rolePrefilterForView(user, viewKey) {
  const presets = user?.filter_presets || {};
  const preset = presets[text(viewKey)];
  return preset && typeof preset === "object" && !Array.isArray(preset) ? preset : {};
}

function prefilterHas(preset, key) {
  return Object.prototype.hasOwnProperty.call(preset || {}, key);
}

function textIncludes(value, filter) {
  const needle = text(filter).toLowerCase();
  if (!needle) return true;
  return text(value).toLowerCase().includes(needle);
}

function listIncludesText(values, filter) {
  const needle = text(filter).toLowerCase();
  if (!needle) return true;
  return (values || []).some((value) => text(value).toLowerCase().includes(needle));
}

function lessonMatchesRolePrefilter(row, preset = {}) {
  if (!preset || !Object.keys(preset).length) return true;
  if (prefilterHas(preset, "teacher_names") || prefilterHas(preset, "teacher")) {
    const teacherNames = normalizeTeacherNameList(preset.teacher_names || preset.teacher || []);
    if (!teacherNames.length) return false;
    if (!teacherNames.includes(text(row.teacher_name))) return false;
  }
  if (prefilterHas(preset, "start_date") && validDateKey(preset.start_date) && (!row.date || row.date < preset.start_date)) return false;
  if (prefilterHas(preset, "end_date") && validDateKey(preset.end_date) && (!row.date || row.date > preset.end_date)) return false;
  if (prefilterHas(preset, "student") && !listIncludesText(splitStudents(row.student_names), preset.student)) return false;
  if (prefilterHas(preset, "classroom") && !textIncludes(row.classroom, preset.classroom)) return false;
  if (prefilterHas(preset, "grade") && !textIncludes(row.grade, preset.grade)) return false;
  if (prefilterHas(preset, "subject") && !textIncludes(row.subject, preset.subject)) return false;
  if (prefilterHas(preset, "status") && !textIncludes(deriveStatus(row), preset.status)) return false;
  if (prefilterHas(preset, "query")) {
    const haystack = [row.student_names, row.notes, row.classroom, row.subject].join(" ");
    if (!textIncludes(haystack, preset.query)) return false;
  }
  return true;
}

function filterLessonsByRolePrefilter(rows, user, viewKey) {
  const preset = rolePrefilterForView(user, viewKey);
  if (!Object.keys(preset).length) return rows || [];
  return (rows || []).filter((row) => lessonMatchesRolePrefilter(row, preset));
}

function prefilterViewFromUrl(url, fallback = "lessons") {
  const viewKey = text(url.searchParams.get("view"));
  return FILTER_PRESET_VIEW_KEYS.includes(viewKey) ? viewKey : fallback;
}

function sanitizeLessonRows(rows, user) {
  const output = rows || [];
  const canSeeTeacherSalary = isSuperRole(user.role)
    || userHasAnyPermission(user, ["teacherDetail", "teacherSalary", "teacherSalaryRules"]);
  if (canSeeTeacherSalary) return output;
  return output.map((row) => ({
    ...row,
    teacher_salary: 0,
    teacher_base_salary: null,
    teacher_base_salary_override: null,
    teacher_base_salary_source: "",
    teacher_base_salary_display_source: "",
    teacher_payroll_amount: null,
    teacher_payroll_pending: null,
    performance_base: null,
    salary_table_id: null,
    salary_rule_expression: "",
    salary_rule_reason: "",
    salary_rule_missing: null,
    rule_base_salary: null,
    teacher_salary_source: "",
    teacher_salary_rule_id: null,
    teacher_salary_rule_status: "",
    teacher_salary_rule_reason: "",
    rule_match_status: "",
    rule_match_reason: "",
    payroll_eligible: null,
    rule_match_diagnostics: null,
    rule_salary: null,
    rule_salary_per_2h: null,
    rule_id: null,
    rule_salary_rule_id: null,
    rule_salary_per_unit: null,
    rule_salary_unit_hours: null,
    rule_salary_lesson_hours: null,
    rule_salary_warning: "",
  }));
}

function sanitizeBootstrap(data, user) {
  const role = canonicalRole(user.role);
  if (isSuperRole(role)) return { ...data, user };
  const permissions = new Set(Array.isArray(user.permissions) ? user.permissions : userPermissionKeys(user));
  const canSeeStudentMoney = ["feeDetails", "summary", "recharges", "openingBalances", "studentQuery", "studentPricing", "finance"]
    .some((key) => permissions.has(key));
  const canSeeTeacherSalary = ["teacherSalary", "teacherSalaryRules"].some((key) => permissions.has(key));
  const canSeeTeacherTransport = permissions.has("teacherTravelFees");
  const sanitized = {
    ...data,
    user,
    lessons: sanitizeLessonRows(data.lessons, user),
    teachers: data.teachers,
    recharges: permissions.has("recharges") ? data.recharges : [],
    opening_balances: permissions.has("openingBalances") ? data.opening_balances : [],
    student_pricing: permissions.has("studentPricing") ? data.student_pricing : [],
    derived: {
      ...data.derived,
      teacher_summary: !canSeeTeacherSalary && (role === "academic" || canSeeTeacherTransport)
        ? (data.derived.teacher_summary || []).map((row) => ({
          ...row,
          salary_total: 0,
          base_salary: 0,
          performance_base: 0,
          performance_coefficient: null,
          performance_score: null,
          performance_actual: null,
          salary_pending_reason: "",
          missing_salary_rules: 0,
          total_salary: num(row.transport_total),
        }))
        : canSeeTeacherSalary ? data.derived.teacher_summary : [],
    },
  };
  if (role === "teacher") {
    const allowedTeachers = new Set(uniqueNames([...(user.bound_teacher_names || []), user.teacher_name]));
    if (permissions.has("studentPricing") && data.student_pricing) sanitized.student_pricing = studentPricingRows(data.settings?.month_key || "", null, user);
    sanitized.teachers = (sanitized.teachers || []).filter((row) => allowedTeachers.has(text(row.name)));
    sanitized.derived.teacher_summary = (sanitized.derived.teacher_summary || []).filter((row) => allowedTeachers.has(text(row.teacher_name)));
  }
  if (!canSeeStudentMoney || role === "teacher") {
    sanitized.derived = {
      ...sanitized.derived,
      fee_details: [],
      student_summary: [],
      student_summary_to_date: [],
    };
  }
  return sanitized;
}

function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let raw = "";
    // Preserve Chinese characters split between network chunks in pasted JSON.
    req.setEncoding('utf8');
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > limit) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function readRawBody(req, limit = 50_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    req.on("data", (chunk) => {
      length += chunk.length;
      if (length > limit) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipart(req, body) {
  const contentType = req.headers["content-type"] || "";
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!match) throw new Error("multipart boundary is required");
  const boundary = Buffer.from(`--${match[1] || match[2]}`);
  const parts = {};
  let cursor = body.indexOf(boundary);
  while (cursor !== -1) {
    let start = cursor + boundary.length;
    if (body.slice(start, start + 2).toString() === "--") break;
    if (body.slice(start, start + 2).toString() === "\r\n") start += 2;
    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), start);
    if (headerEnd === -1) break;
    const headers = body.slice(start, headerEnd).toString("utf8");
    const next = body.indexOf(boundary, headerEnd + 4);
    if (next === -1) break;
    let contentEnd = next;
    if (body.slice(contentEnd - 2, contentEnd).toString() === "\r\n") contentEnd -= 2;
    const content = body.slice(headerEnd + 4, contentEnd);
    const disposition = headers.match(/content-disposition:\s*form-data;([^\r\n]+)/i)?.[1] || "";
    const name = disposition.match(/name="([^"]+)"/)?.[1];
    const filename = disposition.match(/filename="([^"]*)"/)?.[1] || "";
    if (name) parts[name] = { filename, content, headers };
    cursor = next;
  }
  return parts;
}

function backupDb(prefix = "pre_audit") {
  const backupDir = path.join(dataDir, "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  let target = path.join(backupDir, `${prefix}_${stamp}.sqlite`);
  let suffix = 1;
  while (fs.existsSync(target)) {
    target = path.join(backupDir, `${prefix}_${stamp}_${suffix}.sqlite`);
    suffix += 1;
  }
  db.exec("PRAGMA wal_checkpoint(FULL)");
  fs.copyFileSync(dbPath, target);
  return target;
}

function writeTimeSlotMigrationAudit({ entity, before = "", after = "", status = "resolved", notes = "" }) {
  db.prepare(`
    INSERT INTO audit_logs(run_id, issue_key, source, severity, entity, field, before_value, after_value, status, notes)
    VALUES (?, ?, 'time_slot_normalization', ?, ?, 'time_slot', ?, ?, ?, ?)
  `).run(
    TIME_SLOT_MIGRATION_KEY,
    `${TIME_SLOT_MIGRATION_KEY}|${text(entity)}|${text(before)}`,
    status === "skipped" ? "WARN" : "INFO",
    text(entity),
    text(before),
    text(after),
    status,
    text(notes),
  );
}

// One-time, additive migration. It deliberately changes only safely parsed slots;
// raw values that cannot be understood stay untouched and are auditable.
function migrateHistoricalTimeSlots() {
  if (text(getSetting(TIME_SLOT_MIGRATION_KEY)) === "1") {
    return { ok: true, executed: false, reason: "already_migrated", backup: "", lessons_updated: 0, custom_time_slots_updated: false, legacy_invalid_time_slots_preserved: false, skipped: [] };
  }

  const lessonUpdates = [];
  const skipped = [];
  for (const row of all("SELECT id, time_slot FROM lessons ORDER BY id")) {
    const raw = text(row.time_slot);
    if (!raw) continue;
    const normalized = normalizeTimeSlot(raw);
    if (!normalized) {
      skipped.push({ entity: `lesson:${row.id}`, value: raw, reason: "unparseable_lesson_time" });
      continue;
    }
    if (normalized !== raw) lessonUpdates.push({ id: Number(row.id), before: raw, after: normalized });
  }

  let customTimeSlotsUpdate = null;
  let legacyInvalidTimeSlotsUpdate = null;
  const customTimeSlotsRaw = getSetting("custom_time_slots");
  if (text(customTimeSlotsRaw)) {
    try {
      const parsed = JSON.parse(customTimeSlotsRaw);
      if (!Array.isArray(parsed)) {
        skipped.push({ entity: "settings:custom_time_slots", value: customTimeSlotsRaw, reason: "custom_time_slots_not_array" });
      } else {
        const validSlots = [];
        const invalidSlots = [];
        const seenValid = new Set();
        const seenInvalid = new Set();
        for (const item of parsed) {
          const raw = text(item);
          if (!raw) continue;
          const normalized = normalizeTimeSlot(raw);
          if (normalized) {
            if (!seenValid.has(normalized)) {
              seenValid.add(normalized);
              validSlots.push(normalized);
            }
          } else if (!seenInvalid.has(raw)) {
            // 异常原值进入独立的保留设置和审计，不混入正常候选，也不会被后续
            // 基础数据保存操作悄然删除。
            seenInvalid.add(raw);
            invalidSlots.push(raw);
            skipped.push({ entity: "settings:custom_time_slots", value: raw, reason: "unparseable_custom_time" });
          }
        }
        const serialized = JSON.stringify(normalizeTimeSlotList(validSlots));
        if (serialized !== customTimeSlotsRaw) customTimeSlotsUpdate = { before: customTimeSlotsRaw, after: serialized };
        const legacyRaw = getSetting(TIME_SLOT_LEGACY_INVALID_SETTING_KEY);
        const legacySerialized = JSON.stringify(invalidSlots);
        if ((invalidSlots.length || legacyRaw) && legacySerialized !== legacyRaw) {
          legacyInvalidTimeSlotsUpdate = { before: legacyRaw, after: legacySerialized };
        }
      }
    } catch {
      skipped.push({ entity: "settings:custom_time_slots", value: customTimeSlotsRaw, reason: "custom_time_slots_invalid_json" });
    }
  }

  const hasDataChanges = lessonUpdates.length > 0 || !!customTimeSlotsUpdate || !!legacyInvalidTimeSlotsUpdate;
  const backup = hasDataChanges ? backupDb("pre_time_slot_normalization_v1") : "";
  withTransaction(() => {
    const updateLesson = db.prepare("UPDATE lessons SET time_slot = ? WHERE id = ?");
    for (const row of lessonUpdates) {
      updateLesson.run(row.after, row.id);
      writeTimeSlotMigrationAudit({ entity: `lesson:${row.id}`, before: row.before, after: row.after });
    }
    if (customTimeSlotsUpdate) {
      setSetting("custom_time_slots", customTimeSlotsUpdate.after);
      writeTimeSlotMigrationAudit({
        entity: "settings:custom_time_slots",
        before: customTimeSlotsUpdate.before,
        after: customTimeSlotsUpdate.after,
      });
    }
    if (legacyInvalidTimeSlotsUpdate) {
      setSetting(TIME_SLOT_LEGACY_INVALID_SETTING_KEY, legacyInvalidTimeSlotsUpdate.after);
      writeTimeSlotMigrationAudit({
        entity: `settings:${TIME_SLOT_LEGACY_INVALID_SETTING_KEY}`,
        before: legacyInvalidTimeSlotsUpdate.before,
        after: legacyInvalidTimeSlotsUpdate.after,
        notes: "unparseable_custom_time_preserved",
      });
    }
    for (const item of skipped) {
      writeTimeSlotMigrationAudit({ entity: item.entity, before: item.value, status: "skipped", notes: item.reason });
    }
    setSetting(TIME_SLOT_MIGRATION_KEY, "1");
  });

  const report = {
    ok: true,
    executed: true,
    backup,
    lessons_updated: lessonUpdates.length,
    custom_time_slots_updated: !!customTimeSlotsUpdate,
    legacy_invalid_time_slots_preserved: !!legacyInvalidTimeSlotsUpdate,
    skipped,
  };
  console.info(`[time normalization][migration] ${JSON.stringify({
    lessons_updated: report.lessons_updated,
    custom_time_slots_updated: report.custom_time_slots_updated,
    legacy_invalid_time_slots_preserved: report.legacy_invalid_time_slots_preserved,
    skipped: skipped.length,
    backup,
  })}`);
  return report;
}

function recentAuditLogs(limit = 200) {
  return all(`
    SELECT *
    FROM audit_logs
    WHERE id IN (
      SELECT MAX(id)
      FROM audit_logs
      GROUP BY COALESCE(
        NULLIF(issue_key, ''),
        COALESCE(source, '') || '|' || COALESCE(severity, '') || '|' || COALESCE(entity, '') || '|' ||
        COALESCE(field, '') || '|' || COALESCE(before_value, '') || '|' || COALESCE(after_value, '') || '|' ||
        COALESCE(notes, '')
      )
    )
    ORDER BY run_at DESC, id DESC
    LIMIT ?
  `, [limit]);
}

function canonicalStudents(value) {
  return [...new Set(splitStudents(value))].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")).join("、");
}

function addXlsxIssue(issues, issue) {
  issues.push({
    source: issue.source || "xlsx",
    severity: issue.severity || "WARN",
    type: issue.type || "",
    entity: issue.entity || "",
    field: issue.field || "",
    xlsx_value: text(issue.xlsx_value),
    db_value: text(issue.db_value),
    lesson_id: issue.lesson_id || null,
    xlsx_row: issue.xlsx_row || null,
    message: issue.message || "",
    patch: issue.patch || null,
    data: issue.data || {},
  });
}

function xlsxLessonKey(row) {
  return [text(row.date), text(row.teacher_name), text(row.time_slot)].join("\u0001");
}

function xlsxLessonSalaryPreserveKey(row) {
  return [
    text(row.date),
    text(row.teacher_name),
    text(row.time_slot),
    text(row.classroom),
    text(row.grade),
    text(row.subject),
    normalizedStudents(row.student_names),
  ].join("\u0001");
}

function compareXlsxLessons(monthKey, xlsxRows, options = {}) {
  const issues = [];
  const dbRows = all("SELECT * FROM lessons WHERE month_key = ?", [monthKey]);
  const dbByKey = new Map();
  for (const row of dbRows) {
    const key = xlsxLessonKey(row);
    if (!dbByKey.has(key)) dbByKey.set(key, []);
    dbByKey.get(key).push(row);
  }
  const sourceKeyCounts = new Map();
  for (const row of xlsxRows) {
    const key = xlsxLessonKey(row);
    sourceKeyCounts.set(key, (sourceKeyCounts.get(key) || 0) + 1);
  }
  const sourceDuplicateCount = [...sourceKeyCounts.values()].filter((count) => count > 1).length;
  const dbDuplicateCount = [...dbByKey.values()].filter((rows) => rows.length > 1).length;
  const matchedDbIds = new Set();
  const xlsxKeys = new Set();
  const stats = {
    month: monthKey.slice(0, 7),
    sourceCourseCount: xlsxRows.length,
    dbCourseCountBefore: options.dbCourseCountBefore ?? dbRows.length,
    dbCourseCountAfter: options.dbCourseCountAfter ?? dbRows.length,
    matched: 0,
    sourceOnly: 0,
    internalOnly: 0,
    changed: 0,
    unchanged: 0,
    skipped: 0,
    duplicates: 0,
    sourceDuplicateGroups: sourceDuplicateCount,
    dbDuplicateGroups: dbDuplicateCount,
  };
  for (const xrow of xlsxRows) {
    const key = xlsxLessonKey(xrow);
    xlsxKeys.add(key);
    if (!text(xrow.date) || !text(xrow.teacher_name) || !text(xrow.time_slot)) {
      stats.skipped += 1;
    }
    const matches = dbByKey.get(key) || [];
    if (!matches.length) {
      stats.sourceOnly += 1;
      addXlsxIssue(issues, {
        severity: "HIGH",
        type: "source-only",
        entity: `xlsx_row_${xrow.source_row}`,
        field: "lesson",
        xlsx_value: `${xrow.date} ${xrow.teacher_name} ${xrow.time_slot}`,
        db_value: "数据库缺失",
        xlsx_row: xrow.source_row,
        message: "xlsx 中存在课程，但数据库未找到 date+teacher+time_slot 完全匹配的记录",
        patch: { type: "insert_lesson", lesson: { ...xrow, month_key: monthKey } },
      });
      continue;
    }
    if (matches.length > 1) {
      stats.duplicates += 1;
      addXlsxIssue(issues, {
        severity: "HIGH",
        type: "duplicate",
        entity: `xlsx_row_${xrow.source_row}`,
        field: "lesson",
        xlsx_value: `${xrow.date} ${xrow.teacher_name} ${xrow.time_slot}`,
        db_value: `匹配到 ${matches.length} 条数据库记录`,
        xlsx_row: xrow.source_row,
        message: "数据库存在重复三元组，无法唯一定位课程",
      });
      continue;
    }
    const dbRow = matches[0];
    matchedDbIds.add(dbRow.id);
    stats.matched += 1;
    let changed = false;
    for (const field of ["teacher_name", "date", "lesson_status", "time_slot", "classroom", "grade", "subject", "notes", "course_status"]) {
      const xval = text(xrow[field]);
      const dval = text(dbRow[field]);
      if (xval !== dval) {
        changed = true;
        const severity = {
          teacher_name: "CRITICAL",
          date: "HIGH",
          lesson_status: "MEDIUM",
          time_slot: "HIGH",
          classroom: "HIGH",
          grade: "CRITICAL",
          subject: "CRITICAL",
          notes: "LOW",
          course_status: "MEDIUM",
        }[field] || "WARN";
        addXlsxIssue(issues, {
          severity,
          type: "changed",
          entity: `lesson_${dbRow.id}`,
          field,
          xlsx_value: xval,
          db_value: dval,
          lesson_id: dbRow.id,
          xlsx_row: xrow.source_row,
          patch: { type: "lesson", id: dbRow.id, [field]: xval },
        });
      }
    }
    const xSalary = moneyRound(num(xrow.teacher_salary));
    const dbSalary = moneyRound(num(dbRow.teacher_salary));
    if (xrow.teacher_salary_present && xSalary !== dbSalary) {
      changed = true;
      addXlsxIssue(issues, {
        severity: "MEDIUM",
        type: "changed",
        entity: `lesson_${dbRow.id}`,
        field: "teacher_salary",
        xlsx_value: xSalary,
        db_value: dbSalary,
        lesson_id: dbRow.id,
        xlsx_row: xrow.source_row,
        message: "教师薪资与 xlsx 权威源不一致",
        patch: { type: "lesson", id: dbRow.id, teacher_salary: xSalary },
      });
    }
    const xstudents = canonicalStudents(xrow.student_names);
    const dstudents = canonicalStudents(dbRow.student_names);
    if (xstudents !== dstudents) {
      changed = true;
      addXlsxIssue(issues, {
        severity: "CRITICAL",
        type: "changed",
        entity: `lesson_${dbRow.id}`,
        field: "student_names",
        xlsx_value: xstudents,
        db_value: dstudents,
        lesson_id: dbRow.id,
        xlsx_row: xrow.source_row,
        message: "学生名单成员不一致，已按去空白、去重、排序后比较",
        patch: { type: "lesson", id: dbRow.id, student_names: xrow.student_names },
      });
    }
    const dbCount = splitStudents(dbRow.student_names).length;
    if (xrow.student_count !== dbCount) {
      changed = true;
      addXlsxIssue(issues, {
        severity: "CRITICAL",
        type: "changed",
        entity: `lesson_${dbRow.id}`,
        field: "student_count",
        xlsx_value: xrow.student_count,
        db_value: dbCount,
        lesson_id: dbRow.id,
        xlsx_row: xrow.source_row,
        message: "学生人数由学生名单拆分后计算",
      });
    }
    if (changed) stats.changed += 1;
    else stats.unchanged += 1;
  }
  const internalOnlyRows = [];
  for (const dbRow of dbRows) {
    const key = xlsxLessonKey(dbRow);
    if (!matchedDbIds.has(dbRow.id) && !xlsxKeys.has(key)) {
      stats.internalOnly += 1;
      internalOnlyRows.push(dbRow);
      addXlsxIssue(issues, {
        severity: "HIGH",
        type: "internal-only",
        entity: `lesson_${dbRow.id}`,
        field: "lesson",
        xlsx_value: "xlsx 无对应课程",
        db_value: `${dbRow.date || ""} ${dbRow.teacher_name || ""} ${dbRow.time_slot || ""}`,
        lesson_id: dbRow.id,
        message: "系统中存在，但源文件中不存在；不会自动删除，请人工确认是否为内部多余课程",
        data: {
          id: dbRow.id,
          teacher_name: dbRow.teacher_name,
          date: dbRow.date,
          time_slot: dbRow.time_slot,
          classroom: dbRow.classroom,
          grade: dbRow.grade,
          subject: dbRow.subject,
          student_names: dbRow.student_names,
          course_status: dbRow.course_status,
          created_at: dbRow.created_at,
          updated_at: dbRow.updated_at,
        },
      });
    }
  }
  console.info(`[reconcile][course records][summary] ${JSON.stringify(stats)}`);
  for (const row of internalOnlyRows) {
    console.info(`[reconcile][course records][internal-only] ${JSON.stringify({
      courseId: row.id,
      student: row.student_names || "",
      teacher: row.teacher_name || "",
      date: row.date || "",
      time: row.time_slot || "",
      subject: row.subject || "",
      classroom: row.classroom || "",
      grade: row.grade || "",
      courseStatus: row.course_status || "",
      teacherSalary: row.teacher_salary || 0,
      createdAt: row.created_at || "",
      updatedAt: row.updated_at || "",
      reason: "exists in DB but no matching source row",
    })}`);
  }
  return { issues, summary: stats };
}

function lessonCleanupSummary(row) {
  return {
    id: Number(row.id),
    lessonId: Number(row.id),
    date: row.date || "",
    student: row.student_names || "",
    student_names: row.student_names || "",
    teacher: row.teacher_name || "",
    teacher_name: row.teacher_name || "",
    time_slot: row.time_slot || "",
    subject: row.subject || "",
    classroom: row.classroom || "",
    grade: row.grade || "",
    lesson_status: row.lesson_status || "",
    course_status: row.course_status || "",
    teacher_salary: num(row.teacher_salary),
    amount: num(row.teacher_salary),
    created_at: row.created_at || "",
    updated_at: row.updated_at || "",
  };
}

function sourceRowsForInternalOnly(monthKey, filename = "") {
  const sourcePath = filename ? safeSourceWorkbookPath(filename) : sourceWorkbookPathByMonth(monthKey);
  if (!sourcePath) throw new Error(`未找到 ${monthKey.slice(0, 7)} 对应的源工作簿`);
  const { sheet_name: sheetName, rows } = readXlsxTotalSheet(fs.readFileSync(sourcePath), monthKey);
  return { sourcePath, sheetName, rows };
}

function currentInternalOnlyLessons(monthKey, sourceRows) {
  const dbRows = all("SELECT * FROM lessons WHERE month_key = ? ORDER BY date, time_slot, teacher_name, classroom, sort_order, id", [monthKey]);
  const dbByKey = new Map();
  for (const row of dbRows) {
    const key = xlsxLessonKey(row);
    if (!dbByKey.has(key)) dbByKey.set(key, []);
    dbByKey.get(key).push(row);
  }
  const matchedDbIds = new Set();
  const xlsxKeys = new Set();
  for (const xrow of sourceRows) {
    const key = xlsxLessonKey(xrow);
    xlsxKeys.add(key);
    const matches = dbByKey.get(key) || [];
    if (matches.length === 1) matchedDbIds.add(matches[0].id);
  }
  return dbRows.filter((row) => {
    const key = xlsxLessonKey(row);
    return !matchedDbIds.has(row.id) && !xlsxKeys.has(key);
  });
}

function internalOnlyLessonPreview(body = {}) {
  const monthKey = normalizeExportMonthKey(body.month || body.month_key);
  if (!monthKey) return { error: "month must be YYYY-MM or YYYY-MM-01", status: 400 };
  const filename = text(body.filename || body.sourceWorkbookId || body.source_workbook || "");
  const source = sourceRowsForInternalOnly(monthKey, filename);
  const lessons = currentInternalOnlyLessons(monthKey, source.rows).map(lessonCleanupSummary);
  console.info(`[reconcile][internal-only][preview] ${JSON.stringify({
    month: monthKey.slice(0, 7),
    count: lessons.length,
    lessonIds: lessons.map((row) => `lesson_${row.id}`).join(","),
    sourceWorkbook: path.basename(source.sourcePath),
  })}`);
  return {
    month_key: monthKey,
    source_file: path.basename(source.sourcePath),
    sheet_name: source.sheetName,
    internalOnlyCount: lessons.length,
    lessons,
    warning: lessons.length
      ? "这些课程存在于系统数据库中，但不在当前月份源文件中。确认后将只按课程 ID 删除 lessons 表记录。"
      : "当前没有系统多余课程。",
    canApply: lessons.length > 0,
  };
}

function rejectInternalOnlyApply(reason, status, details = {}) {
  console.warn(`[reconcile][internal-only][apply][reject] ${JSON.stringify({ reason, ...details })}`);
  return { error: reason, status, ...details };
}

function applyInternalOnlyLessonCleanup(req, user, body = {}) {
  const monthKey = normalizeExportMonthKey(body.month || body.month_key);
  const rawLessonIds = Array.isArray(body.lessonIds) ? body.lessonIds : body.lesson_ids;
  const lessonIds = [...new Set((Array.isArray(rawLessonIds) ? rawLessonIds : []).map(Number).filter(Boolean))];
  const expectedCount = body.expectedCount == null ? null : Number(body.expectedCount);
  const filename = text(body.filename || body.sourceWorkbookId || body.source_workbook || "");
  if (!monthKey) return rejectInternalOnlyApply("month must be YYYY-MM or YYYY-MM-01", 400, { month: text(body.month || body.month_key) });
  if (body.confirm !== true) return rejectInternalOnlyApply("confirm must be true", 400, { month: monthKey, lessonIds });
  if (!lessonIds.length) return rejectInternalOnlyApply("lessonIds must not be empty", 400, { month: monthKey, lessonIds });

  const source = sourceRowsForInternalOnly(monthKey, filename);
  const internalOnlyRows = currentInternalOnlyLessons(monthKey, source.rows);
  const internalOnlyIds = new Set(internalOnlyRows.map((row) => Number(row.id)));
  const currentCount = internalOnlyRows.length;
  console.info(`[reconcile][internal-only][apply][before] ${JSON.stringify({
    month: monthKey.slice(0, 7),
    expectedCount,
    currentCount,
    lessonIds: lessonIds.map((id) => `lesson_${id}`).join(","),
    sourceWorkbook: path.basename(source.sourcePath),
  })}`);

  if (expectedCount != null && expectedCount !== currentCount) {
    return rejectInternalOnlyApply("系统多余课程数量已变化，请重新对账后再处理", 409, {
      month: monthKey,
      expectedCount,
      currentCount,
      lessonIds,
    });
  }
  const requestedRows = lessonIds.map((id) => get("SELECT * FROM lessons WHERE id = ?", [id]));
  const missingIds = lessonIds.filter((id, index) => !requestedRows[index]);
  if (missingIds.length) return rejectInternalOnlyApply("部分课程已不存在，请重新对账", 409, { month: monthKey, lessonIds, missingIds });
  const wrongMonthIds = requestedRows.filter((row) => row && row.month_key !== monthKey).map((row) => Number(row.id));
  if (wrongMonthIds.length) return rejectInternalOnlyApply("部分课程不属于当前月份，拒绝删除", 400, { month: monthKey, lessonIds, wrongMonthIds });
  const notInternalOnlyIds = lessonIds.filter((id) => !internalOnlyIds.has(id));
  if (notInternalOnlyIds.length) {
    return rejectInternalOnlyApply("部分课程当前不再是系统多余课程，请重新对账", 409, {
      month: monthKey,
      lessonIds,
      notInternalOnlyIds,
    });
  }

  const deleteRows = internalOnlyRows.filter((row) => lessonIds.includes(Number(row.id)));
  const backup = backupDb("pre_internal_only_cleanup");
  const result = withTransaction(() => {
    const deletedLessons = [];
    for (const row of deleteRows) {
      const before = get("SELECT * FROM lessons WHERE id = ? AND month_key = ?", [Number(row.id), monthKey]);
      if (!before) throw new Error(`课程 ${row.id} 已不存在或不属于 ${monthKey}`);
      const deleted = db.prepare("DELETE FROM lessons WHERE id = ? AND month_key = ?").run(Number(row.id), monthKey);
      if (deleted.changes !== 1) throw new Error(`课程 ${row.id} 删除失败`);
      deletedLessons.push(lessonCleanupSummary(before));
    }
    recordAuditEvent(req, user, {
      action: "delete-internal-only-lessons",
      entity_type: "lessons",
      entity_id: monthKey,
      before: deletedLessons,
      after: {
        month_key: monthKey,
        source_file: path.basename(source.sourcePath),
        deletedCount: deletedLessons.length,
        deletedLessonIds: deletedLessons.map((row) => row.id),
      },
    });
    writeOperationLog(user, {
      operation_type: "清理系统多余课程",
      operation_content: `${monthKey.slice(0, 7)} 删除 ${deletedLessons.length} 条源文件不存在课程：${deletedLessons.map((row) => `#${row.id}`).join("、")}`,
      target_type: "lessons",
      target_id: monthKey,
    });
    return { deletedLessons };
  });
  console.info(`[reconcile][internal-only][apply][after] ${JSON.stringify({
    month: monthKey.slice(0, 7),
    deletedCount: result.deletedLessons.length,
    deletedLessonIds: result.deletedLessons.map((row) => `lesson_${row.id}`).join(","),
    sourceWorkbook: path.basename(source.sourcePath),
  })}`);
  const audit = runNodeXlsxAudit(source.sourcePath, monthKey, {
    dbCourseCountBefore: countByMonth("lessons", monthKey) + result.deletedLessons.length,
    dbCourseCountAfter: countByMonth("lessons", monthKey),
  });
  return {
    ok: true,
    month_key: monthKey,
    source_file: path.basename(source.sourcePath),
    deletedCount: result.deletedLessons.length,
    deletedLessons: result.deletedLessons,
    backup,
    audit,
  };
}

function xlsxStudentCrossChecks(xlsxRows) {
  const issues = [];
  const appearances = new Map();
  for (const row of xlsxRows) {
    for (const student of splitStudents(row.student_names)) {
      if (!appearances.has(student)) appearances.set(student, []);
      appearances.get(student).push({ row_idx: row.source_row, grade: row.grade, subject: row.subject, count: row.student_count });
    }
  }
  const students = new Map(all("SELECT * FROM students").map((row) => [row.name, row]));
  const pricingByStudent = new Map();
  for (const row of all("SELECT * FROM student_pricing")) {
    if (!pricingByStudent.has(row.student_name)) pricingByStudent.set(row.student_name, []);
    pricingByStudent.get(row.student_name).push(row);
  }
  for (const [student, rows] of appearances.entries()) {
    const gradeRows = rows.filter((row) => row.grade);
    const grades = new Set(gradeRows.map((row) => row.grade));
    if (grades.size > 1) {
      addXlsxIssue(issues, {
        source: "student_cross",
        severity: "CRITICAL",
        entity: `student_${student}`,
        field: "grade",
        xlsx_value: gradeRows.map((row) => `${row.grade}@row${row.row_idx}`).join("; "),
        db_value: students.get(student)?.grade || "",
        message: "同一学生在 xlsx 本月课程中出现多个年级",
      });
    }
    const latestGrade = [...gradeRows].reverse().find((row) => row.grade)?.grade || "";
    const dbGrade = text(students.get(student)?.grade);
    if (latestGrade && dbGrade && latestGrade !== dbGrade) {
      addXlsxIssue(issues, {
        source: "student_cross",
        severity: "CRITICAL",
        entity: `student_${student}`,
        field: "student_grade",
        xlsx_value: latestGrade,
        db_value: dbGrade,
        message: "students 表年级与 xlsx 最新出现年级不一致",
        patch: { type: "student", name: student, grade: latestGrade },
      });
    }
    for (const pricing of pricingByStudent.get(student) || []) {
      const match = [...rows].reverse().find((row) => row.subject === pricing.subject && row.grade);
      if (!match) continue;
      const std = standardPrice(match.grade, match.count);
      const custom = num(pricing.custom_price);
      if (std > 0 && Math.abs(custom - std) / std > 0.5) {
        addXlsxIssue(issues, {
          source: "student_cross",
          severity: "WARN",
          entity: `pricing_${pricing.id}`,
          field: "custom_price",
          xlsx_value: `标准价 ${std}`,
          db_value: custom,
          message: `${student}-${pricing.subject} 学生单价规则与按 ${match.grade}/${match.count} 人计算的标准价差额超过 50%`,
        });
      }
    }
  }
  return issues;
}

function runNodeXlsxAudit(uploadPath, monthKey, options = {}) {
  if (!validMonthKey(monthKey)) throw new Error("month must be YYYY-MM-01");
  const runId = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const { sheet_name: sheetName, rows } = readXlsxTotalSheet(fs.readFileSync(uploadPath), monthKey, { log: true });
  const lessonCompare = compareXlsxLessons(monthKey, rows, {
    dbCourseCountBefore: options.dbCourseCountBefore ?? countByMonth("lessons", monthKey),
    dbCourseCountAfter: options.dbCourseCountAfter ?? countByMonth("lessons", monthKey),
  });
  const issues = visibleAuditIssues([
    ...lessonCompare.issues,
    ...xlsxStudentCrossChecks(rows),
  ], "xlsx");
  const report = {
    run_id: runId,
    month_key: monthKey,
    source_file: path.resolve(uploadPath),
    sheet_name: sheetName,
    scanned_lessons: rows.length,
    reconcile: lessonCompare.summary,
    issue_count: issues.length,
    counts: severityCounts(issues),
    issues,
  };
  recordAuditIssues(runId, issues, "xlsx");
  return report;
}

function runXlsxAuditFromUpload(req, url) {
  const monthKey = resolveMonthKey(url);
  const body = spawnSafeReadRaw(req);
  return body.then((raw) => {
    const parts = parseMultipart(req, raw);
    const file = parts.file || parts.xlsx || Object.values(parts).find((part) => part.filename);
    if (!file || !file.content?.length) throw new Error("请先选择 xlsx 文件");
    const uploadDir = path.join(dataDir, "uploads");
    fs.mkdirSync(uploadDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
    const uploadPath = path.join(uploadDir, `audit_${monthKey}_${stamp}.xlsx`);
    fs.writeFileSync(uploadPath, file.content);
    return runNodeXlsxAudit(uploadPath, monthKey);
  });
}

function sourceWorkbookDir() {
  return path.join(dataDir, "source-workbooks");
}

function safeSourceWorkbookPath(filename) {
  const base = path.basename(text(filename));
  if (!base || base !== text(filename) || !base.toLowerCase().endsWith(".xlsx")) {
    throw new Error("请选择 data/source-workbooks 下的 xlsx 文件");
  }
  const fullPath = path.resolve(sourceWorkbookDir(), base);
  const root = path.resolve(sourceWorkbookDir());
  if (!fullPath.startsWith(root + path.sep)) throw new Error("source workbook path is outside data/source-workbooks");
  if (!fs.existsSync(fullPath)) throw new Error(`未找到源工作簿：${base}`);
  return fullPath;
}

function sourceWorkbooks() {
  const dir = sourceWorkbookDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((filename) => filename.toLowerCase().endsWith(".xlsx") && !filename.startsWith("~$"))
    .map((filename) => {
      const fullPath = path.join(dir, filename);
      const stat = fs.statSync(fullPath);
      return {
        filename,
        month_key: monthKeyFromFilename(filename),
        size: stat.size,
        updated_at: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => text(b.month_key).localeCompare(text(a.month_key)) || a.filename.localeCompare(b.filename, "zh-Hans-CN"));
}

function insertRechargeFromWorkbook(row, monthKey, sourceLabel) {
  const studentName = text(row.values[0]);
  if (!studentName) return false;
  const grade = text(row.values[1]);
  const curRecharge = num(row.values[4]);
  const curGift = num(row.values[5]);
  if (curRecharge === 0 && curGift === 0) return false;
  const normalized = normalizeHistoricalRecharge({ recharge_date: isoDateValue(row.values[6]), month_key: monthKey });
  if (!rechargeMonth(normalized.recharge_date)) throw new Error("充值日期无效且无法从原业务月份补全");
  db.prepare(`
    INSERT INTO recharge_records(
      student_name, grade, prev_actual, prev_gift, cur_recharge, cur_gift,
      recharge_date, notes, source, month_key
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    studentName,
    grade,
    num(row.values[2]),
    num(row.values[3]),
    curRecharge,
    curGift,
    normalized.recharge_date,
    text(row.values[7]),
    sourceLabel,
    normalized.month_key,
  );
  upsertStudent(studentName, grade);
  return true;
}

function importRechargesFromWorkbook(buffer, monthKey, sourceLabel, replace = true) {
  const sheet = readXlsxSheetRows(buffer, "充值记录");
  if (replace && sheet.rows.length) db.prepare("DELETE FROM recharge_records WHERE month_key = ?").run(monthKey);
  let count = 0;
  for (const row of sheet.rows.filter((item) => item.source_row >= 3)) {
    if (insertRechargeFromWorkbook(row, monthKey, sourceLabel)) count += 1;
  }
  return count;
}

function sourceFeeRowCountsForBilling(lessonStatus, courseStatus) {
  if (lessonStatus === "试课" || lessonStatus === "考试" || lessonStatus === "请假") return false;
  if (courseStatus === "已上" || courseStatus === "未缴费") return true;
  return lessonStatus === "上课（未缴费）";
}

function findLessonForFeeOverride(row, monthKey) {
  const studentName = text(row.values[0]);
  const date = isoDateValue(row.values[2]);
  const teacherName = text(row.values[1]);
  const timeSlot = text(row.values[5]);
  const classroom = text(row.values[6]);
  const grade = text(row.values[7]);
  const subject = text(row.values[8]);
  if (!studentName || !date || !teacherName || !timeSlot) return null;
  const lessonMonthKey = monthKeyFromDate(date) || monthKey;
  const candidates = all(`
    SELECT id, student_names
    FROM lessons
    WHERE month_key = ?
      AND date = ?
      AND teacher_name = ?
      AND time_slot = ?
      AND classroom = ?
      AND grade = ?
      AND subject = ?
    ORDER BY sort_order, id
  `, [lessonMonthKey, date, teacherName, timeSlot, classroom, grade, subject]);
  return candidates.find((lesson) => splitStudents(lesson.student_names).includes(studentName)) || null;
}

function importFeeOverridesFromWorkbook(buffer, monthKey) {
  const sheet = readXlsxSheetRows(buffer, "学生费用明细");
  let count = 0;
  let unmatched = 0;
  const upsert = db.prepare(`
    INSERT INTO fee_overrides(lesson_id, student_name, unit_price, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(lesson_id, student_name) DO UPDATE SET
      unit_price = excluded.unit_price,
      updated_at = CURRENT_TIMESTAMP
  `);
  for (const row of sheet.rows.filter((item) => item.source_row >= 3)) {
    const studentName = text(row.values[0]);
    const hasFeeCell = row.values[10] != null && row.values[10] !== "";
    if (!studentName || !hasFeeCell) continue;
    if (!sourceFeeRowCountsForBilling(text(row.values[3]), text(row.values[11]))) continue;
    const lesson = findLessonForFeeOverride(row, monthKey);
    if (!lesson) {
      unmatched += 1;
      continue;
    }
    upsert.run(lesson.id, studentName, num(row.values[10]));
    count += 1;
  }
  return { count, unmatched };
}

function importStudentPricingFromWorkbook(buffer) {
  const sheet = readXlsxSheetRows(buffer, "学生单价表");
  let count = 0;
  for (const row of sheet.rows.filter((item) => item.source_row >= 3)) {
    let studentName = text(row.values[0]);
    let subject = text(row.values[1]);
    const helper = text(row.values[7]);
    if ((!studentName || !subject) && helper.includes("|")) {
      const [helperName, helperSubject] = helper.split("|", 2);
      studentName = studentName || text(helperName);
      subject = subject || text(helperSubject);
    }
    if (!studentName || !subject || row.values[2] == null || row.values[2] === "") continue;
    db.prepare(`
      INSERT INTO student_pricing(student_name, grade, subject, student_names, custom_price, notes)
      VALUES (?, '', ?, '', ?, ?)
      ON CONFLICT(student_name, grade, subject, student_names) DO UPDATE SET
        custom_price = excluded.custom_price,
        notes = excluded.notes
    `).run(studentName, subject, num(row.values[2]), text(row.values[5]));
    count += 1;
  }
  return count;
}

function importPricingStandardsFromWorkbook(buffer) {
  const sheet = readXlsxSheetRows(buffer, "费用标准");
  let count = 0;
  for (const row of sheet.rows.filter((item) => item.source_row >= 3)) {
    const grade = text(row.values[0]);
    const studentCount = Math.trunc(num(row.values[1]));
    if (!grade || !studentCount || row.values[2] == null || row.values[2] === "") continue;
    db.prepare(`
      INSERT INTO pricing_standards(grade, student_count, unit_price, description)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(grade, student_count) DO UPDATE SET
        unit_price = excluded.unit_price,
        description = excluded.description
    `).run(grade, studentCount, num(row.values[2]), text(row.values[4]));
    count += 1;
  }
  return count;
}

function validTeacherName(value) {
  const name = text(value);
  if (!isValidTeacherName(name) || name === "合计" || name.startsWith("#")) return "";
  if (/^\d{1,2}\.\d{1,2}[-－~～]\d{1,2}\.\d{1,2}$/.test(name)) return "";
  if (/^\d+月/.test(name) || /学生费用汇总$/.test(name)) return "";
  return name;
}

function teacherSalaryHeaderMap(sheet) {
  const header = sheet.rows.find((row) => row.source_row === 2)
    || sheet.rows.find((row) => row.values.some((value) => /教师.*姓名|老师.*姓名/.test(text(value))));
  const labels = header?.values || [];
  const teacherNameColumn = labels.findIndex((value) => /教师.*姓名|老师.*姓名/.test(text(value)));
  if (teacherNameColumn < 0) {
    throw new Error(`教师薪资汇总未找到「教师姓名」表头。当前表头：${labels.map(text).filter(Boolean).join("、") || "空"}`);
  }
  const transportColumns = labels
    .map((value, index) => ({ label: text(value), index }))
    .filter((item) => /(车票|交通|补贴)/.test(item.label) && !/(合计|总计|小计|薪资|工资)/.test(item.label))
    .map((item) => item.index);
  const notesColumn = labels.findIndex((value) => /备注/.test(text(value)));
  const salaryTotalColumn = labels.findIndex((value) => /(薪资|工资).*合计|合计.*(薪资|工资)/.test(text(value)));
  return {
    header_row: header?.source_row || 0,
    labels,
    teacher_name_column: teacherNameColumn,
    transport_columns: transportColumns.length ? transportColumns : [3, 4, 5, 6],
    notes_column: notesColumn,
    salary_total_column: salaryTotalColumn,
  };
}

function teacherSalaryTransportValues(row, headerMap) {
  const values = headerMap.transport_columns.map((column) => num(row.values[column]));
  return [
    values[0] || 0,
    values[1] || 0,
    values[2] || 0,
    values.slice(3).reduce((sum, value) => moneyRound(sum + num(value)), 0),
  ];
}

function teacherSalaryRowKind(rawTeacherName) {
  const normalized = text(rawTeacherName).replace(/\s+/g, "");
  if (["合计", "总计", "小计", "汇总"].includes(normalized)) return "summary";
  if (/^(备注|说明|注[:：]?)/.test(normalized)) return "note";
  return "";
}

function cellRefParts(ref) {
  const letters = String(ref || "").match(/[A-Z]+/i)?.[0] || "";
  const row = Number(String(ref || "").match(/\d+/)?.[0] || 0);
  return { column: cellColumnIndex(letters), row };
}

function mergeInfoForCell(mergeCells, row, column) {
  for (const range of mergeCells || []) {
    const [startRef, endRef] = String(range).split(":");
    if (!endRef) continue;
    const start = cellRefParts(startRef);
    const end = cellRefParts(endRef);
    if (row >= start.row && row <= end.row && column >= start.column && column <= end.column) {
      return {
        range,
        source_cell: startRef,
        is_continuation: row !== start.row || column !== start.column,
      };
    }
  }
  return null;
}

function teacherSalaryRowDebug(sheet, row, headerMap, options = {}) {
  const rawTeacherName = text(row.values[headerMap.teacher_name_column]);
  const normalizedTeacherName = validTeacherName(rawTeacherName);
  const transports = teacherSalaryTransportValues(row, headerMap);
  const notes = headerMap.notes_column >= 0 ? text(row.values[headerMap.notes_column]) : "";
  const rowKind = teacherSalaryRowKind(rawTeacherName);
  const mergeInfo = mergeInfoForCell(sheet.merge_cells, row.source_row, headerMap.teacher_name_column);
  const matched = normalizedTeacherName
    ? get("SELECT id, name FROM teachers WHERE name = ?", [normalizedTeacherName])
    : null;
  const hasDataReasons = [];
  headerMap.transport_columns.forEach((column, index) => {
    if (num(row.values[column])) hasDataReasons.push(`${columnName(column)}${row.source_row}=transport${index + 1}:${num(row.values[column])}`);
  });
  if (notes) hasDataReasons.push(`${columnName(headerMap.notes_column)}${row.source_row}=notes`);
  return {
    file: options.filename || "",
    month: options.month_key || "",
    sheet: sheet.sheet_name,
    sheetHidden: sheet.sheet_state && sheet.sheet_state !== "visible",
    range: sheet.dimension,
    excelRow: row.source_row,
    rowHidden: row.hidden,
    nonEmptyCells: row.cells.map((cell) => ({
      column: columnName(cell.column),
      address: cell.address,
      value: cell.value,
      formula: cell.formula,
      type: cell.type,
      style: cell.style,
    })),
    expectedTeacherNameColumn: columnName(headerMap.teacher_name_column),
    rawTeacherName,
    normalizedTeacherName,
    matchedTeacherId: matched?.id || "",
    matchedTeacherName: matched?.name || "",
    hasDataReason: hasDataReasons.join("; ") || "no transport/notes data",
    isSummaryRow: rowKind === "summary",
    isNoteRow: rowKind === "note",
    isMergedContinuation: !!mergeInfo?.is_continuation,
    mergedSourceCell: mergeInfo?.source_cell || "",
    inheritedTeacherName: "",
    headerMap: {
      headerRow: headerMap.header_row,
      teacherNameColumn: columnName(headerMap.teacher_name_column),
      transportColumns: headerMap.transport_columns.map(columnName),
      salaryTotalColumn: headerMap.salary_total_column >= 0 ? columnName(headerMap.salary_total_column) : "",
      notesColumn: headerMap.notes_column >= 0 ? columnName(headerMap.notes_column) : "",
    },
  };
}

function logTeacherSalarySheetSnapshot(label, sheet, headerMap, options = {}) {
  const rows = sheet.rows
    .filter((row) => row.source_row >= 18 && row.source_row <= 26)
    .map((row) => teacherSalaryRowDebug(sheet, row, headerMap, options));
  console.info(`[source import][teacher salary][${label}] ${JSON.stringify({
    file: options.filename || "",
    month: options.month_key || "",
    sheet: sheet.sheet_name,
    sheetHidden: sheet.sheet_state && sheet.sheet_state !== "visible",
    range: sheet.dimension,
    mergeCells: sheet.merge_cells,
    headerMap: rows[0]?.headerMap || {
      headerRow: headerMap.header_row,
      teacherNameColumn: columnName(headerMap.teacher_name_column),
      transportColumns: headerMap.transport_columns.map(columnName),
      salaryTotalColumn: headerMap.salary_total_column >= 0 ? columnName(headerMap.salary_total_column) : "",
      notesColumn: headerMap.notes_column >= 0 ? columnName(headerMap.notes_column) : "",
    },
    rows,
  })}`);
}

function sourceWorkbookPathByMonth(monthKey) {
  const workbook = sourceWorkbooks().find((item) => item.month_key === monthKey);
  return workbook ? path.join(sourceWorkbookDir(), workbook.filename) : "";
}

function logTeacherSalaryPreviousMonthCompare(monthKey) {
  const previousMonth = previousMonthKey(monthKey);
  const previousPath = previousMonth ? sourceWorkbookPathByMonth(previousMonth) : "";
  if (!previousPath) return;
  try {
    const previousSheet = readXlsxSheetRowsDetailed(fs.readFileSync(previousPath), "教师薪资汇总");
    const previousHeaderMap = teacherSalaryHeaderMap(previousSheet);
    logTeacherSalarySheetSnapshot("compare", previousSheet, previousHeaderMap, {
      filename: path.basename(previousPath),
      month_key: previousMonth,
    });
  } catch (error) {
    console.warn(`[source import][teacher salary][compare] failed: ${error.message}`);
  }
}

function importTeacherAdjustmentsFromWorkbook(buffer, monthKey, replace = true, options = {}) {
  const sheet = readXlsxSheetRowsDetailed(buffer, "教师薪资汇总");
  const headerMap = teacherSalaryHeaderMap(sheet);
  logTeacherSalarySheetSnapshot("debug", sheet, headerMap, { filename: options.filename || "", month_key: monthKey });
  logTeacherSalaryPreviousMonthCompare(monthKey);
  if (headerMap.transport_columns.length > 4) {
    console.warn(`[source import][teacher salary][debug] ${JSON.stringify({
      file: options.filename || "",
      month: monthKey,
      sheet: sheet.sheet_name,
      message: "教师薪资汇总包含超过4个车票/交通补贴列；由于系统当前仅有4个周车票字段，第4列及之后会合并写入第四周车票。",
      transportColumns: headerMap.transport_columns.map(columnName),
    })}`);
  }
  if (replace) {
    db.prepare("DELETE FROM teacher_adjustments_monthly WHERE month_key = ?").run(monthKey);
    db.prepare("DELETE FROM teacher_travel_fees WHERE month_key = ?").run(monthKey);
  }
  const weeks = teacherMonthWeeks(monthKey);
  const upsertTravel = db.prepare(`
    INSERT INTO teacher_travel_fees(
      month_key, teacher_name, week_index, week_start, week_end, amount, notes, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(month_key, teacher_name, week_index) DO UPDATE SET
      week_start = excluded.week_start,
      week_end = excluded.week_end,
      amount = excluded.amount,
      notes = excluded.notes,
      updated_at = CURRENT_TIMESTAMP
  `);
  let count = 0;
  for (const row of sheet.rows.filter((item) => item.source_row >= 3)) {
    const rawTeacherName = text(row.values[headerMap.teacher_name_column]);
    const rowKind = teacherSalaryRowKind(rawTeacherName);
    if (rowKind === "summary" || rowKind === "note") continue;
    const teacherName = validTeacherName(rawTeacherName);
    const transports = teacherSalaryTransportValues(row, headerMap);
    const notes = headerMap.notes_column >= 0 ? text(row.values[headerMap.notes_column]) : "";
    if (!teacherName) {
      if (!transports.some(Boolean) && !notes) continue;
      const debug = teacherSalaryRowDebug(sheet, row, headerMap, { filename: options.filename || "", month_key: monthKey });
      console.error(`[source import][teacher salary][error] ${JSON.stringify({ ...debug, errorLocation: "importTeacherAdjustmentsFromWorkbook" })}`);
      throw new Error(
        `教师薪资汇总第 ${row.source_row} 行有车票/备注数据，但教师姓名为空或不是有效姓名。`
        + ` 教师姓名列=${columnName(headerMap.teacher_name_column)}，有数据依据=${debug.hasDataReason}。`,
      );
    }
    if (!transports.some(Boolean) && !notes) continue;
    upsertTeacher(teacherName);
    db.prepare(`
      INSERT INTO teacher_adjustments_monthly(
        teacher_name, month_key, week1_transport, week2_transport, week3_transport, week4_transport, notes
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(teacher_name, month_key) DO UPDATE SET
        week1_transport = excluded.week1_transport,
        week2_transport = excluded.week2_transport,
        week3_transport = excluded.week3_transport,
        week4_transport = excluded.week4_transport,
        notes = excluded.notes
    `).run(teacherName, monthKey, transports[0], transports[1], transports[2], transports[3], notes);
    for (const week of weeks) {
      upsertTravel.run(
        monthKey,
        teacherName,
        week.week_index,
        week.start,
        week.end,
        num(transports[week.week_index - 1]),
        notes,
      );
    }
    count += 1;
  }
  return count;
}

function importLessonsFromWorkbook(buffer, monthKey, replace = true) {
  const { sheet_name: sheetName, rows } = readXlsxTotalRowsForImport(buffer, monthKey);
  const existingByKey = new Map();
  const existingBySalaryPreserveKey = new Map();
  for (const row of all("SELECT * FROM lessons WHERE month_key = ?", [monthKey])) {
    const key = xlsxLessonKey(row);
    if (!existingByKey.has(key)) existingByKey.set(key, []);
    existingByKey.get(key).push(row);
    const salaryPreserveKey = xlsxLessonSalaryPreserveKey(row);
    if (!existingBySalaryPreserveKey.has(salaryPreserveKey)) existingBySalaryPreserveKey.set(salaryPreserveKey, []);
    existingBySalaryPreserveKey.get(salaryPreserveKey).push(row);
  }
  if (replace) {
    const seen = new Set();
    const deleteByDate = db.prepare("DELETE FROM lessons WHERE date = ? AND month_key = ?");
    for (const row of rows) {
      if (!row.date) continue;
      const key = `${row.date}|${row.month_key}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deleteByDate.run(row.date, row.month_key);
    }
    if (!seen.size) db.prepare("DELETE FROM lessons WHERE month_key = ?").run(monthKey);
  }
  let count = 0;
  for (const row of rows) {
    upsertTeacher(row.teacher_name);
    for (const name of splitStudents(row.student_names)) upsertStudent(name, row.grade);
    const lessonData = { ...row };
    if (row.teacher_salary_present) {
      lessonData.teacher_salary_source = "import";
      lessonData.teacher_salary_rule_id = null;
    } else {
      const exactMatches = existingBySalaryPreserveKey.get(xlsxLessonSalaryPreserveKey(row)) || [];
      const existingMatches = exactMatches.length === 1 ? exactMatches : (existingByKey.get(xlsxLessonKey(row)) || []);
      const existing = existingMatches.length === 1 ? existingMatches[0] : null;
      const existingSalary = optionalNumber(existing?.teacher_salary);
      if (existing && existingSalary !== null) {
        lessonData.teacher_salary = existingSalary;
        lessonData.teacher_salary_present = true;
        lessonData.teacher_salary_source = text(existing.teacher_salary_source) || "legacy";
        lessonData.teacher_salary_rule_id = optionalNumber(existing.teacher_salary_rule_id);
      } else {
        lessonData.teacher_salary = null;
        lessonData.teacher_salary_present = false;
        lessonData.teacher_salary_source = "empty";
        lessonData.teacher_salary_rule_id = null;
      }
    }
    insertLesson({
      ...lessonData,
      month_key: lessonData.month_key,
      sort_order: lessonData.source_row,
    }, { autoTeacherSalary: false, explicitSource: "import" });
    count += 1;
  }
  return { sheet_name: sheetName, lessons: count, rows };
}

function importSourceWorkbook(filename, monthKey = "", options = {}) {
  const sourcePath = safeSourceWorkbookPath(filename);
  const resolvedMonthKey = text(monthKey) || monthKeyFromFilename(sourcePath);
  if (!validMonthKey(resolvedMonthKey)) throw new Error("month_key must be YYYY-MM-01");
  const buffer = fs.readFileSync(sourcePath);
  const sourceLabel = `source-workbook:${path.basename(sourcePath)}`;
  const dbLessonCountBefore = countByMonth("lessons", resolvedMonthKey);
  const backup = backupDb("pre_import");
  const summary = withTransaction(() => {
    setSetting("month_key", resolvedMonthKey);
    const lessonResult = importLessonsFromWorkbook(buffer, resolvedMonthKey, options.append !== true);
    const recharges = importRechargesFromWorkbook(buffer, resolvedMonthKey, sourceLabel, options.append !== true);
    const feeOverrides = importFeeOverridesFromWorkbook(buffer, resolvedMonthKey);
    const studentPrices = importStudentPricingFromWorkbook(buffer);
    const standards = importPricingStandardsFromWorkbook(buffer);
    const teacherAdjustments = options.skip_teacher_adjustments
      ? 0
      : importTeacherAdjustmentsFromWorkbook(buffer, resolvedMonthKey, options.append !== true, { filename: path.basename(sourcePath) });
    const carryOver = refreshCarryOverAfter(resolvedMonthKey);
    return {
      source_file: sourcePath,
      month_key: resolvedMonthKey,
      backup,
      sheet_name: lessonResult.sheet_name,
      lessons: lessonResult.lessons,
      recharges,
      fee_overrides: feeOverrides.count,
      fee_override_unmatched: feeOverrides.unmatched,
      student_prices: studentPrices,
      pricing_standards: standards,
      teacher_adjustments: teacherAdjustments,
      carry_over: carryOver,
    };
  });
  const dbLessonCountAfter = countByMonth("lessons", resolvedMonthKey);
  const audit = runNodeXlsxAudit(sourcePath, resolvedMonthKey, {
    dbCourseCountBefore: dbLessonCountBefore,
    dbCourseCountAfter: dbLessonCountAfter,
  });
  console.info(`[source import][course records][summary] ${JSON.stringify({
    file: path.basename(sourcePath),
    month: resolvedMonthKey.slice(0, 7),
    sourceCourseCount: audit.scanned_lessons,
    parsedCourseCount: summary.lessons,
    dbCourseCountBefore: dbLessonCountBefore,
    dbCourseCountAfter: dbLessonCountAfter,
    reconcile: audit.reconcile,
  })}`);
  return { ...summary, audit };
}

function spawnSafeReadRaw(req) {
  return readRawBody(req, 10_000_000);
}


function timeSlotSortValue(value) {
  return parseTimeRange(value)?.start ?? Number.MAX_SAFE_INTEGER;
}

function normalizeTimeSlotList(values) {
  const seen = new Set();
  const normalized = [];
  for (const value of values || []) {
    const slot = normalizeTimeSlot(value);
    if (!slot || seen.has(slot)) continue;
    seen.add(slot);
    normalized.push(slot);
  }
  return normalized.sort((a, b) => timeSlotSortValue(a) - timeSlotSortValue(b) || a.localeCompare(b));
}

function normalizeCustomTimeSlotSetting(value) {
  let values = value;
  if (typeof values === "string") {
    try {
      values = JSON.parse(values);
    } catch {
      return { error: "常用时间必须是 JSON 数组，时间格式示例：08:30-10:30" };
    }
  }
  if (!Array.isArray(values)) return { error: "常用时间必须是数组，时间格式示例：08:30-10:30" };
  const invalid = values.map(text).filter((item) => item && !normalizeTimeSlot(item));
  if (invalid.length) {
    return {
      error: `常用时间格式无效：${invalid.slice(0, 3).join("、")}。请使用 HH:mm-HH:mm，例如 08:30-10:30`,
      invalid,
    };
  }
  const slots = normalizeTimeSlotList(values);
  return { slots, serialized: JSON.stringify(slots) };
}

function timeSlotValidationError(value) {
  return `课程时间格式无效：${text(value) || "空"}。请使用 HH:mm-HH:mm，例如 08:30-10:30`;
}

// 所有课程写入口在落库前经过这一处：时间写为标准格式，学生名单按系统
// 既有的去空、去重、排序、顿号分隔口径保存。空时间仍允许快速建行补录，
// 但只要填写了时间，就不能把无法识别的原始值静默写入数据库。
function normalizeLessonPersistenceInput(data = {}, { allowLegacyUnpaid = false, current = null } = {}) {
  const next = { ...data };
  // Class metadata aliases are not persisted lesson identity fields.
  delete next.teacher;
  delete next.students_key;
  delete next.students_display;
  if (!allowLegacyUnpaid && ["status", "lesson_status"].some(key => CourseStatus.isLegacyUnpaid(data[key]) && data[key] !== current?.[key])) {
    return { error: "未缴费属于历史财务标记，请选择课程状态" };
  }
  if (Object.hasOwn(data, "status")) {
    next.status = text(data.status);
    if (!next.status) return { error: "请选择课程状态，状态不能为空" };
  }
  if (Object.prototype.hasOwnProperty.call(data, "time_slot")) {
    const rawTime = text(data.time_slot);
    if (rawTime) {
      const normalizedTime = normalizeTimeSlot(rawTime);
      if (!normalizedTime) return { error: timeSlotValidationError(rawTime) };
      next.time_slot = normalizedTime;
    } else {
      next.time_slot = "";
    }
  }
  if (Object.prototype.hasOwnProperty.call(data, "student_names")) {
    next.student_names = normalizedStudents(data.student_names);
  }
  return { data: next };
}

function isScheduleActive(row) {
  const lessonStatus = text(row.lesson_status);
  const courseStatus = text(row.course_status);
  if (lessonStatus === "休息") return false;
  if (courseStatus.startsWith("暂停")) return false;
  return deriveStatus(row) !== "请假";
}

function lessonScheduleLabel(row) {
  const students = splitStudents(row.student_names).join("、") || "未填学生";
  return `${row.date || "未填日期"} ${weekdayCn(row.date)} ${row.time_slot || "未填时间"} ${row.teacher_name || "未填老师"} ${row.classroom || "未填教室"} ${row.grade || ""}${row.subject || ""} ${students}`;
}

function conflictLessonDetail(row) {
  return {
    id: row.id,
    date: row.date || "",
    weekday: weekdayCn(row.date),
    time_slot: row.time_slot || "",
    teacher_name: row.teacher_name || "",
    classroom: row.classroom || "",
    grade: row.grade || "",
    subject: row.subject || "",
    student_names: row.student_names || "",
    status: deriveStatus(row),
    notes: row.notes || "",
  };
}

function normalizeRoom(value) {
  return text(value);
}

function isVirtualRoomOne(value) {
  const room = normalizeRoom(value);
  return room === "1" || room === "1.0";
}

function scheduleConflicts(monthKey, options = {}) {
  if (!validMonthKey(monthKey)) throw new Error("month must be YYYY-MM-01");
  const lessons = all(
    "SELECT * FROM lessons WHERE month_key = ? ORDER BY date, time_slot, teacher_name, classroom, sort_order, id",
    [monthKey],
  ).filter(isScheduleActive);
  const issues = [];
  let ignored_room_one_count = 0;
  const parsed = [];
  const pushIssue = (issue) => issues.push({
    severity: issue.severity || "HIGH",
    type: issue.type,
    date: issue.date || "",
    time_slot: issue.time_slot || "",
    entity: issue.entity || "",
    lesson_ids: issue.lesson_ids || [],
    message: issue.message || "",
    lessons: issue.lessons || [],
    lesson_details: issue.lesson_details || [],
  });

  for (const lesson of lessons) {
    const range = parseTimeRange(lesson.time_slot);
    if (!lesson.date || !range) {
      pushIssue({
        severity: "MEDIUM",
        type: "invalid_time",
        date: lesson.date,
        time_slot: lesson.time_slot,
        entity: `lesson_${lesson.id}`,
        lesson_ids: [lesson.id],
        message: "课程日期或时间段无法识别，无法参与冲突判断",
        lessons: [lessonScheduleLabel(lesson)],
        lesson_details: [conflictLessonDetail(lesson)],
      });
      continue;
    }
    parsed.push({ lesson, ...range });
  }

  for (let i = 0; i < parsed.length; i += 1) {
    for (let j = i + 1; j < parsed.length; j += 1) {
      const a = parsed[i];
      const b = parsed[j];
      if (a.lesson.date !== b.lesson.date) continue;
      if (!(a.start < b.end && b.start < a.end)) continue;
      const sharedStudents = splitStudents(a.lesson.student_names)
        .filter((name) => splitStudents(b.lesson.student_names).includes(name));
      const lessonIds = [a.lesson.id, b.lesson.id];
      const lessonsText = [lessonScheduleLabel(a.lesson), lessonScheduleLabel(b.lesson)];
      const lessonDetails = [conflictLessonDetail(a.lesson), conflictLessonDetail(b.lesson)];
      if (text(a.lesson.teacher_name) && text(a.lesson.teacher_name) === text(b.lesson.teacher_name)) {
        pushIssue({
          type: "teacher",
          date: a.lesson.date,
          time_slot: `${a.lesson.time_slot} / ${b.lesson.time_slot}`,
          entity: a.lesson.teacher_name,
          lesson_ids: lessonIds,
          message: `${a.lesson.teacher_name} 在同一时间段有两节课`,
          lessons: lessonsText,
          lesson_details: lessonDetails,
        });
      }
      const roomA = normalizeRoom(a.lesson.classroom);
      const roomB = normalizeRoom(b.lesson.classroom);
      if (roomA && roomA === roomB) {
        if (options.ignoreRoomOneConflict && isVirtualRoomOne(roomA) && isVirtualRoomOne(roomB)) {
          ignored_room_one_count += 1;
        } else {
          pushIssue({
            type: "classroom",
            date: a.lesson.date,
            time_slot: `${a.lesson.time_slot} / ${b.lesson.time_slot}`,
            entity: roomA,
            lesson_ids: lessonIds,
            message: `${roomA} 在同一时间段被重复占用`,
            lessons: lessonsText,
            lesson_details: lessonDetails,
          });
        }
      }
      if (sharedStudents.length) {
        pushIssue({
          type: "student",
          date: a.lesson.date,
          time_slot: `${a.lesson.time_slot} / ${b.lesson.time_slot}`,
          entity: sharedStudents.join("、"),
          lesson_ids: lessonIds,
          message: `${sharedStudents.join("、")} 在同一时间段有重复课程`,
          lessons: lessonsText,
          lesson_details: lessonDetails,
        });
      }
    }
  }

  const counts = { teacher: 0, student: 0, classroom: 0, invalid_time: 0 };
  for (const issue of issues) counts[issue.type] = (counts[issue.type] || 0) + 1;
  return { month_key: monthKey, issue_count: issues.length, ignored_room_one_count, counts, issues };
}

// 单条课程保存时使用与月度冲突报告相同的时间段重叠口径。该检查不依赖前端
// 候选状态，避免旧请求、旧页面数据或直接调用接口绕过最终确认。
function lessonSaveConflicts(candidate = {}, { excludeLessonId = 0 } = {}) {
  const target = {
    ...candidate,
    date: text(candidate.date),
    time_slot: text(candidate.time_slot),
    teacher_name: text(candidate.teacher_name),
    classroom: normalizeRoom(candidate.classroom),
    student_names: normalizedStudents(candidate.student_names),
  };
  const issues = [];
  const rawTime = text(candidate.time_slot);
  const normalizedTime = rawTime ? normalizeTimeSlot(rawTime) : "";
  if (rawTime && !normalizedTime) {
    return {
      issue_count: 1,
      issues: [{
        severity: "MEDIUM",
        type: "invalid_time",
        date: target.date,
        time_slot: rawTime,
        entity: "candidate",
        lesson_ids: [],
        message: timeSlotValidationError(rawTime),
        lessons: [],
        lesson_details: [],
      }],
    };
  }
  target.time_slot = normalizedTime;
  if (!isScheduleActive(target) || !target.date || !normalizedTime) {
    return { issue_count: 0, issues };
  }
  const targetRange = parseTimeRange(normalizedTime);
  if (!targetRange) return { issue_count: 0, issues };
  const targetStudents = new Set(splitStudents(target.student_names));
  const existing = all(
    "SELECT * FROM lessons WHERE date = ? AND id <> ? ORDER BY time_slot, teacher_name, classroom, sort_order, id",
    [target.date, Number(excludeLessonId) || 0],
  ).filter(isScheduleActive);
  const push = (type, entity, row, message) => {
    issues.push({
      severity: "HIGH",
      type,
      date: target.date,
      time_slot: `${normalizedTime} / ${row.time_slot || ""}`.replace(/\s*\/\s*$/, ""),
      entity,
      lesson_ids: Number(row.id) ? [Number(row.id)] : [],
      message,
      lessons: [lessonScheduleLabel(row)],
      lesson_details: [conflictLessonDetail(row)],
    });
  };
  for (const row of existing) {
    const rowRange = parseTimeRange(row.time_slot);
    if (!rowRange || !(targetRange.start < rowRange.end && rowRange.start < targetRange.end)) continue;
    if (target.teacher_name && target.teacher_name === text(row.teacher_name)) {
      push("teacher", target.teacher_name, row, `${target.teacher_name} 在重叠时间段已有课程`);
    }
    const room = normalizeRoom(row.classroom);
    if (target.classroom && room && target.classroom === room) {
      push("classroom", target.classroom, row, `${target.classroom} 在重叠时间段已被占用`);
    }
    const sharedStudents = splitStudents(row.student_names).filter((name) => targetStudents.has(name));
    for (const student of sharedStudents) {
      push("student", student, row, `学生 ${student} 在重叠时间段已有课程`);
    }
  }
  return { issue_count: issues.length, issues };
}

function applyAuditPatch(issue) {
  const patch = issue.patch || {};
  if (patch.type === "insert_lesson" && patch.lesson) {
    if (patch.lesson.teacher_name) upsertTeacher(patch.lesson.teacher_name);
    for (const name of splitStudents(patch.lesson.student_names)) upsertStudent(name, patch.lesson.grade || "");
    insertLesson({
      ...patch.lesson,
      teacher_salary_source: patch.lesson.teacher_salary_present ? "import" : "empty",
      teacher_salary_rule_id: null,
    }, { autoTeacherSalary: false, explicitSource: "import" });
    return true;
  }
  if (patch.type === "lesson" && patch.id) {
    const allowed = [
      "teacher_name", "date", "lesson_status", "time_slot", "classroom", "grade", "subject",
      "student_names", "notes", "course_status", "status", "teacher_salary",
      "teacher_salary_source", "teacher_salary_rule_id",
    ];
    const payload = {};
    for (const field of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, field)) payload[field] = patch[field];
    }
    if (Object.keys(payload).length) {
      const normalized = normalizeLessonPersistenceInput(payload, { allowLegacyUnpaid: true });
      if (normalized.error) return false;
      Object.assign(payload, normalized.data);
      if (Object.prototype.hasOwnProperty.call(payload, "status")) Object.assign(payload, legacyStatusFields(payload.status));
      if (Object.prototype.hasOwnProperty.call(payload, "teacher_salary")) {
        payload.teacher_salary_source = "import";
        payload.teacher_salary_rule_id = null;
      }
      patchTable("lessons", "id", Number(patch.id), [...allowed, "month_key", "sort_order", "updated_at"], { ...payload, updated_at: new Date().toISOString() });
      return true;
    }
  }
  if (patch.type === "student" && patch.name) {
    db.prepare(`
      INSERT INTO students(name, grade) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET grade = excluded.grade
    `).run(text(patch.name), text(patch.grade));
    return true;
  }
  return false;
}

function applyAuditIssues(issues, confirmCritical = false) {
  const backup = backupDb();
  const result = withTransaction(() => {
    let fixed = 0;
    let skipped = 0;
    const affectedMonths = new Set();
    for (const issue of issues) {
      if (issue.severity === "CRITICAL" && !confirmCritical) {
        skipped += 1;
        continue;
      }
      const patch = issue.patch || {};
      const lesson = patch.lesson || {};
      if (lesson.month_key) affectedMonths.add(lesson.month_key);
      if (patch.id && (patch.student_names || patch.date || patch.course_status || patch.lesson_status)) {
        const row = get("SELECT month_key FROM lessons WHERE id = ?", [Number(patch.id)]);
        if (row?.month_key) affectedMonths.add(row.month_key);
      }
      if (applyAuditPatch(issue)) {
        fixed += 1;
        if (issue.audit_log_id) db.prepare("UPDATE audit_logs SET status = 'fixed' WHERE id = ?").run(Number(issue.audit_log_id));
      } else {
        skipped += 1;
      }
    }
    const carryOver = [];
    for (const monthKey of affectedMonths) {
      if (validMonthKey(monthKey)) carryOver.push(refreshCarryOverAfter(monthKey));
    }
    return { fixed, skipped, carry_over: carryOver };
  });
  return { ok: true, ...result, backup };
}

function ignoreAuditIssues(ids, issueKeys = []) {
  const backup = backupDb();
  const result = withTransaction(() => {
    let ignored = 0;
    const keys = new Set(issueKeys.map(text).filter(Boolean));
    for (const id of ids.map(Number).filter(Boolean)) {
      const log = get("SELECT * FROM audit_logs WHERE id = ?", [id]);
      if (!log) continue;
      const issueKey = text(log.issue_key) || auditLogFallbackKey(log);
      keys.add(issueKey);
      const update = db.prepare("UPDATE audit_logs SET status = 'ignored', issue_key = ? WHERE id = ?").run(issueKey, id);
      ignored += update.changes || 0;
    }
    for (const issueKey of keys) {
      const log = get("SELECT * FROM audit_logs WHERE issue_key = ? ORDER BY id DESC LIMIT 1", [issueKey]) || {};
      db.prepare(`
        INSERT INTO audit_ignores(issue_key, source, entity, field, notes)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(issue_key) DO UPDATE SET
          ignored_at = CURRENT_TIMESTAMP,
          source = excluded.source,
          entity = excluded.entity,
          field = excluded.field,
          notes = excluded.notes
      `).run(
        issueKey,
        log.source || "",
        log.entity || "",
        log.field || "",
        log.notes || "",
      );
      db.prepare("UPDATE audit_logs SET status = 'ignored' WHERE issue_key = ?").run(issueKey);
    }
    return { ignored, ignored_keys: keys.size };
  });
  return { ok: true, ...result, backup };
}

function lessonWarnings(lesson) {
  const warnings = [];
  const names = splitStudents(lesson.student_names);
  for (const studentName of names) {
    const rows = all(`
      SELECT id, grade FROM lessons
      WHERE month_key = ? AND id <> ? AND student_names LIKE ?
    `, [lesson.month_key, lesson.id || 0, `%${studentName}%`]);
    const conflicts = rows.filter((row) => text(row.grade) && text(row.grade) !== text(lesson.grade));
    if (conflicts.length) {
      warnings.push({
        type: "grade_inconsistency",
        message: `⚠ ${studentName} 在其它 ${conflicts.length} 节课中仍为 ${conflicts[0].grade}，确认变更？`,
        action: { label: "同步修正其它记录", type: "sync_lesson_grade", student_name: studentName, grade: lesson.grade },
      });
    }
  }
  return warnings;
}

function studentWarnings(studentName, grade) {
  const rows = all("SELECT id, grade FROM lessons WHERE student_names LIKE ?", [`%${studentName}%`]);
  const conflicts = rows.filter((row) => text(row.grade) && text(row.grade) !== text(grade));
  if (!conflicts.length) return [];
  return [{
    type: "grade_inconsistency",
    message: `⚠ ${studentName} 在其它 ${conflicts.length} 节课中仍为 ${conflicts[0].grade}，确认变更？`,
  }];
}

function pricingWarnings({ student_name, subject, custom_price, notes }) {
  const warnings = [];
  const rows = monthLessonStudents(getSetting("month_key"))
    .filter((item) => item.studentName === student_name && item.lesson.subject === subject);
  const latest = rows[rows.length - 1];
  if (latest) {
    const std = standardPrice(latest.lesson.grade, latest.student_count);
    const custom = num(custom_price);
    if (std > 0 && Math.abs(custom - std) / std > 0.5 && !text(notes)) {
      warnings.push({
        type: "price_outlier",
        message: "⚠ 学生单价规则与标准价差额较大，建议在备注里说明原因",
      });
    }
  }
  return warnings;
}

function patchTable(table, idField, idValue, allowedFields, data) {
  const fields = Object.keys(data).filter((field) => allowedFields.includes(field));
  if (!fields.length) return;
  const assignments = fields.map((field) => `${field} = ?`).join(", ");
  const params = fields.map((field) => data[field]);
  db.prepare(`UPDATE ${table} SET ${assignments} WHERE ${idField} = ?`).run(...params, idValue);
}

function courseTypeSettings() {
  return Object.fromEntries(all("SELECT key,value FROM settings WHERE key IN ('custom_course_types_junior','custom_course_types_senior')").map(row => [row.key, row.value]));
}

function courseTypeInferenceContext(target = null) {
  const settings = courseTypeSettings();
  // A cheap necessary condition keeps legacy whitespace intact. The history
  // index still checks exact normalized identities, including the full student set.
  const filter = target ? "AND instr(teacher_name,?) AND instr(grade,?) AND instr(subject,?)" : "";
  const params = target ? [target.teacher_name, target.grade, target.subject].map(text) : [];
  const rows = all(`SELECT id,teacher_name,grade,subject,student_names,date,time_slot,course_type
    FROM lessons WHERE course_type <> '' ${filter}`, params);
  return { settings, history: buildCourseTypeHistory(rows, settings) };
}

function resolveCourseType(data, current = null, context = null) {
  if (current) {
    const identityChanged = classGroupLookupKey(current) !== classGroupLookupKey(data);
    const protectedType = current.course_type_source !== "auto" || isEffective(current)
      || (["manual", "import", "legacy"].includes(text(current.teacher_salary_source)) && optionalNumber(current.teacher_salary) !== null)
      || (current.teacher_base_salary_source === "manual" && optionalNumber(current.teacher_base_salary_override) !== null);
    if (["manual", "legacy"].includes(current.course_type_source) && text(current.grade) !== text(data.grade)
      && !courseTypeOptions(data.grade, context?.settings || courseTypeSettings()).includes(text(current.course_type))) {
      throw new Error("人工课程类型不适用于新年级，请先在班级管理调整类型");
    }
    if (!identityChanged || protectedType) return text(current.course_type);
  }
  const value = current ? "" : text(data.course_type);
  if (value) {
    if (!courseTypeOptions(data.grade, context?.settings || courseTypeSettings()).includes(value)) throw new Error("课程类型不属于当前年级的候选范围");
    return value;
  }
  context ||= courseTypeInferenceContext(data);
  return context.history({ ...data, id: current?.id }, current?.id)
    || defaultCourseType(data.grade, data.student_names || data.students_key);
}

function insertLesson(data, options = {}) {
  const normalizedInput = normalizeLessonPersistenceInput(data, { allowLegacyUnpaid: options.allowLegacyUnpaid || options.explicitSource === "import" });
  if (normalizedInput.error) throw new Error(normalizedInput.error);
  data = normalizedInput.data;
  const monthKey = data.month_key || getSetting("month_key");
  data.date = text(data.date || monthKey);
  const status = text(data.status) || deriveStatus(data);
  const legacy = legacyStatusFields(status);
  const courseType = options.preserveCourseType ? text(data.course_type) : options.explicitSource === "import" && !text(data.course_type)
    ? defaultCourseType(data.grade, data.student_names) // Historical imports retain their original compatibility rules.
    : resolveCourseType(data, null, options.courseTypeContext);
  const salary = resolvedTeacherSalaryForLesson({ ...data, course_type: courseType }, options);
  const result = db.prepare(`
    INSERT INTO lessons(
      teacher_name, date, lesson_status, time_slot, classroom, grade, subject,
      student_names, notes, course_status, status, teacher_salary, teacher_salary_source,
      teacher_salary_rule_id, month_key, sort_order, course_type, course_type_source, student_fee_mode
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    text(data.teacher_name),
    text(data.date || monthKey),
    text(data.lesson_status || legacy.lesson_status),
    text(data.time_slot),
    text(data.classroom),
    text(data.grade),
    text(data.subject),
    text(data.student_names),
    text(data.notes),
    text(data.course_status || legacy.course_status),
    status,
    salary.teacher_salary,
    salary.teacher_salary_source,
    salary.teacher_salary_rule_id,
    text(monthKey),
    num(data.sort_order),
    courseType,
    options.preserveCourseType ? (data.course_type_source || "legacy") : (text(data.course_type) ? "legacy" : "auto"),
    options.explicitSource === "import" ? "standard" : "rule",
  );
  const lesson = get("SELECT * FROM lessons WHERE id = ?", [Number(result.lastInsertRowid)]);
  return salary.warning ? { ...lesson, teacher_salary_warning: salary.warning } : lesson;
}

function lessonStatusPatchPayload(current, nextData) {
  const payload = {};
  // Saving a displayed "已上" must not settle a historical receivable implicitly.
  if (isUnpaid(current) && ["已上", current.status].includes(nextData.status)) {
    return {
      status: current.status, lesson_status: current.lesson_status, course_status: current.course_status,
      ...(!Object.hasOwn(nextData, "teacher_salary") ? { teacher_salary: current.teacher_salary, teacher_salary_source: current.teacher_salary_source, teacher_salary_rule_id: current.teacher_salary_rule_id } : {}),
    };
  }
  if (Object.prototype.hasOwnProperty.call(nextData, "status")) {
    Object.assign(payload, legacyStatusFields(nextData.status));
  } else if (Object.prototype.hasOwnProperty.call(nextData, "lesson_status") || Object.prototype.hasOwnProperty.call(nextData, "course_status")) {
    payload.status = deriveStatus({ ...current, ...nextData });
  }
  const statusChanged = ["status", "lesson_status", "course_status"].some((field) => Object.prototype.hasOwnProperty.call(nextData, field));
  if (!statusChanged) return payload;
  const nextLesson = { ...current, ...nextData, ...payload };
  if (!isCompletedLesson(nextLesson)) {
    return {
      ...payload,
      teacher_salary: 0,
      teacher_salary_source: "empty",
      teacher_salary_rule_id: null,
    };
  }
  if (Object.prototype.hasOwnProperty.call(nextData, "teacher_salary")) return payload;
  const currentSource = text(current.teacher_salary_source);
  if (!currentSource || currentSource === "empty" || currentSource === "auto") {
    const salary = resolvedTeacherSalaryForLesson({
      ...nextLesson,
      teacher_salary_present: false,
    });
    return {
      ...payload,
      teacher_salary: salary.teacher_salary,
      teacher_salary_source: salary.teacher_salary_source,
      teacher_salary_rule_id: salary.teacher_salary_rule_id,
    };
  }
  return payload;
}

// Shared derived-field preparation for ordinary single and batch edits.
function commonLessonPatch(current, incoming, courseTypeContext = null) {
  const payload = { updated_at: new Date().toISOString() };
  payload.course_type = resolveCourseType({ ...current, ...incoming }, current, courseTypeContext);
  if (Object.hasOwn(incoming, 'date')) payload.month_key = monthKeyFromDate(incoming.date);
  const matching = ['teacher_name', 'date', 'grade', 'subject', 'student_names', 'time_slot'];
  if (matching.some(field => Object.hasOwn(incoming, field)) && ['', 'empty', 'auto'].includes(text(current.teacher_salary_source))) {
    Object.assign(payload, resolvedTeacherSalaryForLesson({ ...current, ...incoming, course_type: payload.course_type, teacher_salary_present: false }));
    delete payload.warning;
  }
  Object.assign(payload, lessonStatusPatchPayload(current, { ...incoming, course_type: payload.course_type }));
  return payload;
}

function batchMarkLessonsCompleted(ids) {
  const lessonIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))];
  if (!lessonIds.length) return { error: "ids required", status: 400 };
  if (lessonIds.length > 500) return { error: "single batch capped at 500 rows", status: 400 };
  return withTransaction(() => {
    const placeholders = lessonIds.map(() => "?").join(",");
    const rows = all(`SELECT * FROM lessons WHERE id IN (${placeholders})`, lessonIds);
    const byId = new Map(rows.map((row) => [Number(row.id), row]));
    const missing = lessonIds.filter((id) => !byId.has(id));
    if (missing.length) return { error: `课程不存在：${missing.slice(0, 5).join(", ")}`, status: 404 };
    const invalid = lessonIds.map((id) => byId.get(id)).filter((row) => deriveStatus(row) !== "待上");
    if (invalid.length) {
      const details = invalid.slice(0, 5)
        .map((row) => `${text(row.date)} ${text(row.teacher_name)} ${text(row.student_names)}：${deriveStatus(row)}`)
        .join("\n");
      return { error: `只能将“待上”课程批量标记为“已上”，请先取消选择非待上课程。${details ? `\n${details}` : ""}`, status: 400 };
    }
    const updatedRows = [];
    const allowed = [
      "lesson_status", "course_status", "status", "teacher_salary", "teacher_salary_source",
      "teacher_salary_rule_id", "updated_at",
    ];
    const updatedAt = new Date().toISOString();
    for (const id of lessonIds) {
      const current = byId.get(id);
      const payload = {
        status: "已上",
        updated_at: updatedAt,
        ...lessonStatusPatchPayload(current, { status: "已上" }),
      };
      patchTable("lessons", "id", id, allowed, payload);
      updatedRows.push(get("SELECT * FROM lessons WHERE id = ?", [id]));
    }
    return { ok: true, updated: updatedRows.length, lessons: updatedRows };
  });
}

function copyLessons(body) {
  const resetStatus = body.reset_status !== false;
  const pairs = Array.isArray(body.pairs)
    ? body.pairs.map((pair) => ({
      source_id: Number(pair.source_id || pair.id || pair.source_lesson_id),
      target_date: text(pair.target_date || pair.date),
    })).filter((pair) => pair.source_id && validDateKey(pair.target_date))
    : [];
  let copyPairs = pairs;
  if (!copyPairs.length) {
    const sourceIds = Array.isArray(body.source_lesson_ids) ? body.source_lesson_ids.map(Number).filter(Boolean) : [];
    const targetDates = Array.isArray(body.target_dates) ? body.target_dates.map(text).filter(validDateKey) : [];
    copyPairs = sourceIds.flatMap((sourceId) => targetDates.map((targetDate) => ({ source_id: sourceId, target_date: targetDate })));
  }
  if (!copyPairs.length) return { error: "source_lesson_ids and target_dates required", status: 400 };
  if (copyPairs.length > 200) return { error: "single copy capped at 200 rows", status: 400 };

  // 先在事务外校验所有源课程时间，避免某个历史异常时间导致复制到一半才失败。
  const normalizedSources = new Map();
  for (const pair of copyPairs) {
    if (normalizedSources.has(pair.source_id)) continue;
    const source = get("SELECT * FROM lessons WHERE id = ?", [pair.source_id]);
    if (!source) continue;
    const normalized = normalizeLessonPersistenceInput({
      time_slot: source.time_slot,
      student_names: source.student_names,
    });
    if (normalized.error) {
      return { error: `源课程 ${pair.source_id}：${normalized.error}`, status: 400 };
    }
    normalizedSources.set(pair.source_id, { ...source, ...normalized.data });
  }

  return withTransaction(() => {
    const created = [];
    const nextOrderByDate = new Map();
    for (const pair of copyPairs) {
      const src = normalizedSources.get(pair.source_id);
      if (!src || pair.target_date === src.date) continue;
      if (!nextOrderByDate.has(pair.target_date)) {
        const maxOrder = num(get(
          "SELECT COALESCE(MAX(sort_order), 0) AS m FROM lessons WHERE date = ?",
          [pair.target_date],
        )?.m);
        nextOrderByDate.set(pair.target_date, maxOrder + 1);
      }
      const sortOrder = nextOrderByDate.get(pair.target_date);
      nextOrderByDate.set(pair.target_date, sortOrder + 1);
      created.push(insertLesson({
        teacher_name: src.teacher_name,
        date: pair.target_date,
        lesson_status: resetStatus ? "上课" : src.lesson_status,
        time_slot: src.time_slot,
        classroom: src.classroom,
        course_type: src.course_type,
        course_type_source: src.course_type_source,
        grade: src.grade,
        subject: src.subject,
        student_names: src.student_names,
        notes: src.notes || "",
        course_status: resetStatus ? "未上" : src.course_status,
        status: resetStatus ? "待上" : (text(src.status) || deriveStatus(src)),
        month_key: monthKeyFromDate(pair.target_date),
        sort_order: sortOrder,
      }, { preserveCourseType: true, allowLegacyUnpaid: true }));
    }
    return { created: created.length, lessons: created };
  });
}

function deleteLessonsBatch(ids) {
  const lessonIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(Boolean))];
  if (!lessonIds.length) return { error: "ids required", status: 400 };
  if (lessonIds.length > 500) return { error: "single batch capped at 500 rows", status: 400 };
  return withTransaction(() => {
    const placeholders = lessonIds.map(() => "?").join(",");
    const rows = all(`SELECT * FROM lessons WHERE id IN (${placeholders}) ORDER BY date, teacher_name, time_slot, id`, lessonIds);
    const foundIds = new Set(rows.map((row) => Number(row.id)));
    const missing = lessonIds.filter((id) => !foundIds.has(id));
    const del = db.prepare("DELETE FROM lessons WHERE id = ?");
    for (const row of rows) del.run(Number(row.id));
    return { ok: true, deleted: rows.length, missing, lessons: rows };
  });
}

function createLessonsBatch(rows) {
  const items = Array.isArray(rows) ? rows : [];
  if (!items.length) return { error: "lessons required", status: 400 };
  if (items.length > 200) return { error: "single batch capped at 200 rows", status: 400 };
  const normalizedItems = [];
  const ids = [...new Set(items.filter(item => item.source_id).map(item => Number(item.source_id)))];
  const sources = new Map(ids.length ? all(`SELECT id,teacher_name,grade,subject,student_names,course_type,course_type_source
    FROM lessons WHERE id IN (${ids.map(() => "?").join(",")})`, ids).map(row => [row.id, row]) : []);
  for (const item of items) {
    const normalized = normalizeLessonPersistenceInput(item);
    if (normalized.error) return { error: normalized.error, status: 400 };
    const nameError = teacherNameError(normalized.data.teacher_name);
    if (nameError) return { error: nameError, status: 400 };
    if (!validDateKey(text(normalized.data.date))) return { error: `目标日期无效：${text(normalized.data.date) || "空"}`, status: 400 };
    const source = sources.get(Number(item.source_id));
    if (text(item.course_type) && (!source || source.course_type !== item.course_type)) return { error: "复制只能保留原课程类型，人工修改请在班级管理操作", status: 400 };
    const preserve = Boolean(source && classGroupLookupKey(source) === classGroupLookupKey(normalized.data));
    normalizedItems.push({ data: { ...normalized.data, course_type: preserve ? source.course_type : "", course_type_source: preserve ? source.course_type_source : "auto" }, preserve });
  }
  return withTransaction(() => {
    const created = [];
    // Snapshot before any insertion, including explicit copies in this batch.
    const courseTypeContext = normalizedItems.some(item => !item.preserve) ? courseTypeInferenceContext() : null;
    for (const { data: item, preserve } of normalizedItems) {
      created.push(insertLesson({
        ...item,
        month_key: text(item.month_key) || monthKeyFromDate(item.date) || getSetting("month_key"),
      }, { preserveCourseType: preserve, courseTypeContext }));
    }
    return { ok: true, created: created.length, lessons: created };
  });
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/version") {
    return sendJson(res, { app_version: APP_VERSION, git_commit: APP_GIT_COMMIT, source_dirty: APP_SOURCE_DIRTY });
  }
  if (req.method === "GET" && url.pathname === "/api/auth/me") {
    const user = currentUser(req);
    return sendJson(res, {
      app_version: APP_VERSION,
      user,
      role: user?.role || "",
      role_label: user?.role_label || "",
      permissions: user?.permissions || [],
      first_accessible_view: user?.first_accessible_view || "",
      firstAccessibleView: user?.firstAccessibleView || "",
      roles: roleLabels(),
      permission_tree: PERMISSION_TREE,
    });
  }
  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    const body = await readBody(req);
    const username = text(body.username).slice(0, 120);
    const account = username ? get("SELECT * FROM users WHERE username = ?", [username]) : null;
    const failureReason = !username || !text(body.password)
      ? "参数缺失"
      : !account
        ? "账号不存在"
        : account.status !== "active"
          ? "账号禁用"
          : !verifyPassword(body.password, account.password_hash)
            ? "密码错误"
            : "";
    const row = failureReason ? null : account;
    if (!row) {
      writeOperationLog(null, {
        operation_type: "登录系统",
        operation_content: `账号 ${username || "（空）"} 登录失败：${failureReason}`,
        target_type: "auth",
        target_id: username,
        result_status: "failure",
        operator_account: username,
        details: { username, result: "failure", reason: failureReason, app_version: APP_VERSION },
      }, req);
      return sendError(res, 401, "用户名或密码错误");
    }
    const sid = crypto.randomBytes(32).toString("hex");
    sessions.set(sid, { user_id: row.id, expires_at: Date.now() + 7 * 86400000 });
    setSessionCookie(res, sid);
    writeOperationLog(row, {
      operation_type: "登录系统",
      operation_content: `账号 ${row.username} 登录成功`,
      target_type: "auth",
      target_id: String(row.id),
      details: { username: row.username, display_name: row.display_name, user_id: row.id, role: canonicalRole(row.role), result: "success", app_version: APP_VERSION },
    }, req);
    return sendJson(res, { app_version: APP_VERSION, user: publicUser(row) });
  }
  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    const logoutUser = currentUser(req);
    const sid = parseCookies(req).liming_session;
    if (sid) sessions.delete(sid);
    clearSessionCookie(res);
    writeOperationLog(logoutUser, {
      operation_type: "退出系统",
      operation_content: logoutUser ? `账号 ${logoutUser.username} 退出成功` : "无有效会话的退出请求",
      target_type: "auth",
      target_id: logoutUser ? String(logoutUser.id) : "",
      result_status: logoutUser ? "success" : "failure",
      details: { username: logoutUser?.username || "", user_id: logoutUser?.id || null, result: logoutUser ? "success" : "failure", reason: logoutUser ? "主动退出" : "会话无效或已过期", app_version: APP_VERSION },
    }, req);
    return sendJson(res, { ok: true });
  }
  // The OAuth redirect comes from another site, while the login cookie is
  // deliberately SameSite=Strict. The short-lived, one-use state is the
  // callback capability; starting authorization remains owner-only below.
  if (req.method === "GET" && url.pathname === "/api/data-center/baidu/callback") {
    if (url.searchParams.get("error")) { res.writeHead(302, { location: "/?baidu=denied", "cache-control": "no-store" }); return res.end(); }
    try { await baiduBackupManager().finishAuthorization(url.searchParams.get("code"), url.searchParams.get("state")); res.writeHead(302, { location: "/?baidu=connected", "cache-control": "no-store" }); return res.end(); }
    catch { res.writeHead(302, { location: "/?baidu=failed", "cache-control": "no-store" }); return res.end(); }
  }
  const terminalJobMatch = url.pathname.match(/^\/api\/data-center\/jobs\/([a-f0-9-]+)$/);
  if (req.method === 'GET' && terminalJobMatch && req.headers['x-task-receipt']) {
    dataJobs?.prune();
    const job = dataJobs?.jobs.get(terminalJobMatch[1]);
    if (job?.kind === 'restore' && job.status === 'success' && req.headers['x-task-receipt'] === job.receipt) return sendJson(res, dataJobs.public(job));
  }
  const user = currentUser(req);
  if (!user) return sendError(res, 401, "请先登录");
  if (dataImportMaintenance && isWriteMethod(req.method) && !url.pathname.startsWith('/api/data-center/jobs/')) return sendError(res, 409, '系统正在恢复数据，请稍后再修改');
  if (req.method === "POST" && url.pathname === "/api/operation-logs/client") {
    const body = await readBody(req);
    const action = text(body.action);
    const operationType = CLIENT_OPERATION_TYPES[action];
    if (!operationType) return sendError(res, 400, "不支持的客户端日志类型");
    writeOperationLog(user, {
      operation_type: operationType,
      operation_content: text(body.content) || operationType,
      target_type: text(body.target_type) || "client_action",
      target_id: text(body.target_id),
      details: { ...(body.details && typeof body.details === "object" ? body.details : {}), action, app_version: APP_VERSION },
    }, req);
    return sendJson(res, { ok: true });
  }
  if (req.method === "POST" && url.pathname === "/api/auth/change-password") {
    const body = await readBody(req);
    const result = changeOwnPassword(user, body.current_password, body.new_password);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "change_password", entity_type: "users", entity_id: String(user.id), before: null, after: { id: user.id, username: user.username } });
    writeOperationLog(user, { operation_type: "修改密码", operation_content: `修改了账号 ${user.username} 的登录密码`, target_type: "users", target_id: String(user.id) });
    return sendJson(res, result);
  }
  if (req.method === "GET" && url.pathname === "/api/debug/permissions") {
    if (!isSuperRole(user.role)) return sendError(res, 403, "仅老板账号可查看权限诊断");
    return sendJson(res, permissionDiagnostics(user));
  }
  if (isWriteMethod(req.method) && userReadonly(user) && !isReadonlySafeMutation(req, url)) {
    return sendError(res, 403, READONLY_WRITE_MESSAGE);
  }
  if (!authorizeApi(user, req, url)) return sendError(res, 403, "当前角色无权访问此功能");
  if (req.method !== "GET") {
    req.invalidatesDerivedCache = true;
    clearDerivedCache(`${req.method} ${url.pathname}`);
  }

  if (url.pathname.startsWith('/api/tuoguan/')) {
    const action=url.pathname.slice('/api/tuoguan/'.length);
    const has = key => isSuperRole(user.role) || userHasAnyPermission(user,[key]);
    const finance=has('tgSummary') || has('tgLedger');
    const attendanceAction=['attendance','batch-attendance'].includes(action);
    const required = ({attendance:'tgAttendance','batch-attendance':'tgAttendance','add-dates':'tgAttendance','remove-dates':'tgAttendance','create-member':'tgAttendance','join-month':'tgAttendance',participants:'tgAttendance',student:'tgStudents',period:'tgStudents','remove-students':has('tgAttendance')?'tgAttendance':'tgStudents',money:'tgLedger','money-edit':'tgLedger','money-delete':'tgLedger',rule:'tgSettings',calendar:'tgSettings'})[action];
    const transfer=['transfer-export','transfer-preview','transfer-confirm','preview','import'].includes(action);
    if ((required && !has(required)) || (transfer && !require('../public/tuoguan_config').management.every(has))) return sendError(res,403,'无此托管操作权限');
    if (!required && !transfer && !['snapshot','student-history','student-detail','student-statement'].includes(action)) return sendError(res,404,'不支持的托管操作');
    try {
      if(req.method==='GET' && action==='student-statement') {
        if(!has('tgStudents') && !has('tgSummary')) return sendError(res,403,'无托管账单查看权限');
        return sendJson(res,tuoguanStore.studentStatement(Number(url.searchParams.get('student_id')),{mode:url.searchParams.get('mode') || 'all',start:url.searchParams.get('start') || '',end:url.searchParams.get('end') || ''}));
      }
      if(req.method==='GET' && action==='participants') return sendJson(res,tuoguanStore.participationSnapshot(url.searchParams.get('month')));
      if(req.method==='GET' && action==='student-detail') {
        const summary=url.searchParams.get('summary')==='1';
        if(summary ? !has('tgSummary') : !(has('tgStudents') || has('tgSummary'))) return sendError(res,403,'无托管详情查看权限');
        return sendJson(res,tuoguanStore.studentDetail(Number(url.searchParams.get('student_id')),url.searchParams.get('month'),summary));
      }
      if(req.method==='GET' && action==='student-history') {
        if(!finance && !has('tgStudents')) return sendError(res,403,'无托管详情查看权限');
        const id=Number(url.searchParams.get('student_id'));
        if(!Number.isSafeInteger(id) || !tuoguanStore.get('SELECT id FROM tg_students WHERE id=?',id))return sendError(res,404,'托管学生不存在');
        return sendJson(res,{records:tuoguanStore.all("SELECT id,student_id,date,kind,amount,actual_amount,gift_amount,method,notes FROM tg_ledger WHERE student_id=? AND attendance_id IS NULL AND kind IN ('充值','退款') AND voided_at IS NULL ORDER BY date DESC,id DESC",id)});
      }
      if(req.method==='GET'&&action==='snapshot') {
        const view = url.searchParams.get('students_only')==='1' ? 'tgStudents' : url.searchParams.get('ledger_only')==='1' ? 'tgLedger' : url.searchParams.get('calendar_only')==='1' ? 'tgAttendance' : url.searchParams.get('view') || (has('tgSummary') ? 'tgSummary' : require('./domain/tuoguan_permissions').pages.find(has));
        if(!require('./domain/tuoguan_permissions').pages.includes(view) || !has(view)) return sendError(res,403,'无此托管页面权限');
        const month=url.searchParams.get('month');
        if(view==='tgLedger')return sendJson(res,tuoguanStore.ledgerSnapshot(month,url.searchParams.get('start'),url.searchParams.get('end')));
        if(url.searchParams.get('students_only')==='1')return sendJson(res,tuoguanStore.participationSnapshot(month));
        if(url.searchParams.get('calendar_only')==='1')return sendJson(res,tuoguanStore.calendarSnapshot(month));
        if(view==='tgSettings')return sendJson(res,{students:[],periods:[],rules:tuoguanStore.all('SELECT * FROM tg_rules ORDER BY effective_date DESC,id DESC')});
        const snapshot=tuoguanStore.snapshot(month,view==='tgSummary',{profiles:view==='tgStudents'});
        if(view==='tgSummary' && (url.searchParams.has('view') || !isSuperRole(user.role))){delete snapshot.ledger;delete snapshot.rules;}
        return sendJson(res,snapshot);
      }
      if(req.method!=='POST') return sendError(res,405,'不支持的请求方法');
      const body=await readBody(req,action.startsWith('transfer-')?14_000_000:2_000_000), actor=String(user.username||user.id);
      const mutation=['create-member','join-month'].includes(action) ? require('./domain/tuoguan_permissions').attendanceMutation(action,body) : action;
      if(action==='transfer-export') {const bundle=TuoguanTransfer.exportData(db);writeOperationLog(user,{operation_type:'复制托管信息',operation_content:`复制${bundle.records.tg_students.length}名学生、${bundle.records.tg_attendance.length}条考勤和${bundle.records.tg_ledger.length}条流水`,target_type:'tuoguan'},req);return sendJson(res,{text:JSON.stringify(bundle,null,2)});}
      if(action==='transfer-preview') {
        for(const [key,p] of custodyTransferPreviews)if(p.expires<Date.now())custodyTransferPreviews.delete(key);
        if(custodyTransferPreviews.size>=20)return sendError(res,429,'预览过多，请稍后重试');
        const bundle=TuoguanTransfer.parse(db,body.text),plan=TuoguanTransfer.plan(db,bundle),token=crypto.randomUUID();
        custodyTransferPreviews.set(token,{text:body.text,signature:TuoguanTransfer.signature(db),user_id:user.id,expires:Date.now()+600000});
        return sendJson(res,{token,allowed:!plan.conflicts.length,summary:plan.summary,conflicts:plan.conflicts});
      }
      if(action==='transfer-confirm') {
        const p=custodyTransferPreviews.get(body.token);
        if(!p||p.user_id!==user.id||p.expires<Date.now()||body.confirm!==true)return sendError(res,409,'预览已失效，请重新预览');
        const result=await TuoguanTransfer.confirm(db,p.text,p.signature,path.join(dataDir,'backups'),actor);
        custodyTransferPreviews.delete(body.token);
        const {backup,...summary}=result;
        if(result.created||result.updated||result.deleted)writeOperationLog(user,{operation_type:'导入托管信息',operation_content:'托管数据合并完成',target_type:'tuoguan',details:summary},req);
        return sendJson(res,{ok:true,...summary});
      }
      if(action==='preview') {
        if(typeof body.base64!=='string'||body.base64.length>16000000) return sendError(res,400,'文件过大或无效');
        return sendJson(res,TuoguanImport.stage(tuoguanStore,TuoguanImport.preview(Buffer.from(body.base64,'base64')),actor));
      }
      if(action==='import') return sendJson(res,TuoguanImport.commit(tuoguanStore,body,actor));
      if(['money','money-edit'].includes(action) && body.channel !== undefined) {
        const channel=normalizeRechargeChannel(body.channel,body.channel_other);
        if(channel.error) return sendError(res,400,channel.error);
        body.method=({wechat:'微信',cash:'现金',alipay:'支付宝',other:'其他'})[channel.channel]+(channel.channel==='other'?'：'+channel.channel_other:'');
      }
      const replay=tuoguanStore.get('SELECT key FROM tg_requests WHERE key=?',String(body.request_id||''));
      const auditStart=tuoguanStore.get("SELECT COALESCE(MAX(id),0) id FROM tg_audit").id;
      const result=tuoguanStore.mutate(mutation,body,actor);
      if(!replay) {
        const entry=require('./domain/tuoguan_log').describe(db,mutation,tuoguanStore.all('SELECT * FROM tg_audit WHERE id>? ORDER BY id',auditStart));
        if(entry){if(attendanceAction)entry.details={custody_audit_start:auditStart,custody_audit_end:tuoguanStore.get('SELECT MAX(id) id FROM tg_audit').id,count:entry.details.changes.length};writeOperationLog(user,{...entry,target_type:'tuoguan'},req);}
      }
      return sendJson(res,!finance&&attendanceAction?{ok:true,rows:result.map(({fee,reference_fee,rule_json,...row})=>row)}:result);
    }catch(error){if(req.method==='POST')writeOperationLog(user,{operation_type:'托管操作失败',operation_content:action+'：操作未完成',target_type:'tuoguan',result_status:'failure'},req);return sendError(res,error.status||400,error.message);}
  }


  if (req.method === "GET" && url.pathname === "/api/roles") {
    return sendJson(res, {
      roles: roleRows().map((role) => ({
        ...role,
        permissions: rolePermissionKeys(role.code),
        filter_presets: roleFilterPresets(role.code),
        user_count: roleUsageCount(role.code),
      })),
      permission_tree: PERMISSION_TREE,
      role_permissions: rolePermissionMap(),
    });
  }
  if (req.method === "POST" && url.pathname === "/api/roles") {
    const result = createRole(await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "create", entity_type: "roles", entity_id: result.code, before: null, after: result });
    writeOperationLog(user, { operation_type: "新增角色", operation_content: `${result.name} (${result.code})`, target_type: "roles", target_id: result.code });
    return sendJson(res, result, 201);
  }
  const roleMatch = url.pathname.match(/^\/api\/roles\/([A-Za-z0-9_-]+)$/);
  if (roleMatch && req.method === "PATCH") {
    const roleCode = canonicalRole(roleMatch[1]);
    const before = get("SELECT * FROM roles WHERE code = ?", [roleCode]);
    const beforePermissions = rolePermissionKeys(roleCode);
    const beforeFilterPresets = roleFilterPresets(roleCode);
    const body = await readBody(req);
    const result = updateRole(roleCode, body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, {
      action: "update",
      entity_type: "roles",
      entity_id: roleCode,
      before: { ...before, permissions: beforePermissions, filter_presets: beforeFilterPresets },
      after: result,
    });
    if (Object.prototype.hasOwnProperty.call(body, "permissions")) {
      writeOperationLog(user, {
        operation_type: "修改角色权限",
        operation_content: `${result.name} (${result.code}) 权限 ${result.permissions.length} 项`,
        target_type: "roles",
        target_id: result.code,
      });
    }
    if (Object.prototype.hasOwnProperty.call(body, "filter_presets")) {
      writeOperationLog(user, {
        operation_type: "修改角色预筛选",
        operation_content: `${result.name} (${result.code}) 预筛选 ${Object.keys(result.filter_presets || {}).length} 页`,
        target_type: "roles",
        target_id: result.code,
      });
    }
    if (Object.prototype.hasOwnProperty.call(body, "readonly")) {
      writeOperationLog(user, {
        operation_type: "修改角色只读",
        operation_content: `${result.name} (${result.code}) ${Number(result.readonly) ? "只读" : "可编辑"}`,
        target_type: "roles",
        target_id: result.code,
      });
    }
    return sendJson(res, result);
  }
  if (roleMatch && req.method === "DELETE") {
    const roleCode = canonicalRole(roleMatch[1]);
    const before = get("SELECT * FROM roles WHERE code = ?", [roleCode]);
    const result = deleteRole(roleCode);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "delete", entity_type: "roles", entity_id: roleCode, before, after: result });
    writeOperationLog(user, { operation_type: "删除角色", operation_content: `${before?.name || roleCode} (${roleCode})`, target_type: "roles", target_id: roleCode });
    return sendJson(res, result);
  }
  if (req.method === "GET" && url.pathname === "/api/dashboard") {
    const result = dashboardData(url, user);
    if (result.error) return sendError(res, result.status || 400, result.error);
    return sendJson(res, result);
  }

  if (req.method === "GET" && url.pathname === "/api/teacher-salary-rules") {
    return sendJson(res, { rules: teacherSalaryRules() });
  }
  if (req.method === "PATCH" && url.pathname === "/api/teacher-salary-rules/batch") {
    const body = await readBody(req);
    const rawIds = Array.isArray(body.ids) ? body.ids : [];
    const ids = [...new Set(rawIds.map(Number))];
    const salary = Number(body.salary);
    const validMoney = Number.isFinite(salary) && salary >= 0 && salary <= 100000
      && Math.abs(salary * 100 - Math.round(salary * 100)) < 1e-8;
    if (!rawIds.length || ids.length > 500 || ids.some((id) => !Number.isInteger(id) || id <= 0) || !validMoney) {
      return sendJson(res, {
        ok: false,
        processed: rawIds.length,
        success: 0,
        failed: [{ code: "INVALID_BATCH_REQUEST", message: "规则 ID 和薪资必须有效；金额范围为 0 到 100000 元，最多两位小数，单次最多 500 条" }],
        rows: [],
      }, 400);
    }
    const placeholders = ids.map(() => "?").join(",");
    const before = all(`SELECT * FROM teacher_salary_rules WHERE id IN (${placeholders}) ORDER BY id`, ids);
    const foundIds = new Set(before.map((row) => Number(row.id)));
    const missing = ids.filter((id) => !foundIds.has(id));
    if (missing.length) {
      return sendJson(res, {
        ok: false,
        processed: ids.length,
        success: 0,
        failed: missing.map((id) => ({ id, teacher_name: "", grade: "", subject: "", code: "RULE_NOT_FOUND", message: "薪资规则不存在" })),
        rows: [],
      }, 404);
    }
    if (canonicalRole(user.role) === "teacher") {
      const allowedTeachers = new Set(uniqueNames([...(user.bound_teacher_names || []), user.teacher_name]));
      const forbidden = before.filter((row) => !allowedTeachers.has(text(row.teacher_name)));
      if (forbidden.length) {
        return sendJson(res, {
          ok: false,
          processed: ids.length,
          success: 0,
          failed: forbidden.map((row) => ({ id: row.id, teacher_name: row.teacher_name, grade: row.grade, subject: row.subject, code: "RULE_OUT_OF_SCOPE", message: "不能修改其他老师的薪资规则" })),
          rows: [],
        }, 403);
      }
    }
    withTransaction(() => {
      const statement = db.prepare("UPDATE teacher_salary_rules SET salary_per_unit=?, updated_at=CURRENT_TIMESTAMP WHERE id=?");
      for (const id of ids) statement.run(moneyRound(salary), id);
    });
    const rows = all(`SELECT * FROM teacher_salary_rules WHERE id IN (${placeholders}) ORDER BY id`, ids);
    const result = { ok: true, processed: ids.length, success: rows.length, failed: [], rows };
    recordAuditEvent(req, user, { action: "batch_update_salary", entity_type: "teacher_salary_rules", entity_id: ids.join(","), before, after: rows });
    writeOperationLog(user, {
      operation_type: "批量修改教师薪资",
      operation_content: `批量更新 ${rows.length} 条薪资规则为 ¥${moneyRound(salary)}`,
      target_type: "teacher_salary_rules",
      target_id: ids.join(","),
      details: { processed: ids.length, success: rows.length },
    });
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/teacher-salary-rules") {
    const body = await readBody(req);
    const rule = createTeacherSalaryRule(body);
    if (rule.error) return sendError(res, rule.status || 400, rule.error);
    recordAuditEvent(req, user, { action: "create", entity_type: "teacher_salary_rules", entity_id: String(rule.id), before: null, after: rule });
    writeOperationLog(user, {
      operation_type: "新增薪资规则",
      operation_content: `${rule.teacher_name} ${rule.grade} ${rule.subject} ${rule.student_names} ${rule.salary_per_unit}/${rule.unit_hours}小时`,
      target_type: "teacher_salary_rules",
      target_id: String(rule.id),
    });
    return sendJson(res, rule, 201);
  }
  if (req.method === "POST" && url.pathname === "/api/teacher-salary-rules/sync-candidates") {
    const result = syncTeacherSalaryRuleCandidatesFromLessons();
    recordAuditEvent(req, user, {
      action: "sync_candidates",
      entity_type: "teacher_salary_rules",
      entity_id: "lessons",
      before: null,
      after: result,
    });
    writeOperationLog(user, {
      operation_type: "同步薪资规则候选",
      operation_content: `扫描 ${result.scannedLessonCount} 节历史课，新增 ${result.createdCount} 条，已有 ${result.existingCount} 条，跳过 ${result.skippedCount} 条`,
      target_type: "teacher_salary_rules",
      target_id: result.createdRules.map((row) => row.id).join(","),
    });
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/teacher-salary-rules/apply-selected") {
    const body = await readBody(req);
    const ids = Array.isArray(body.lesson_ids) ? body.lesson_ids : [];
    const before = ids.length
      ? all(
        `SELECT * FROM lessons WHERE id IN (${normalizeSelectedLessonIds(ids).filter((item) => item.valid).map(() => "?").join(",") || "NULL"}) ORDER BY id`,
        normalizeSelectedLessonIds(ids).filter((item) => item.valid).map((item) => item.lesson_id),
      )
      : [];
    const result = applyTeacherSalaryRulesToLessons(ids, user);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, {
      action: "apply_selected",
      entity_type: "teacher_salary_rules",
      entity_id: "lessons",
      before,
      after: result,
    });
    writeOperationLog(user, {
      operation_type: "按规则更新教师薪资",
      operation_content: `所选 ${result.selected_count} 条，更新 ${result.updated_count} 条，无需更新 ${result.unchanged_count} 条，跳过 ${result.skipped_count} 条，失败 ${result.failed_count} 条`,
      target_type: "lessons",
      target_id: result.updatedLessons.map((row) => row.id).join(","),
      details: {
        selected_count: result.selected_count,
        updated_count: result.updated_count,
        unchanged_count: result.unchanged_count,
        skipped_count: result.skipped_count,
        failed_count: result.failed_count,
      },
    });
    return sendJson(res, result);
  }
  const teacherSalaryRuleMatch = url.pathname.match(/^\/api\/teacher-salary-rules\/(\d+)$/);
  if (teacherSalaryRuleMatch && req.method === "PUT") {
    const id = Number(teacherSalaryRuleMatch[1]);
    const before = get("SELECT * FROM teacher_salary_rules WHERE id = ?", [id]);
    const rule = updateTeacherSalaryRule(id, await readBody(req));
    if (rule.error) return sendError(res, rule.status || 400, rule.error);
    recordAuditEvent(req, user, { action: "update", entity_type: "teacher_salary_rules", entity_id: String(id), before, after: rule });
    writeOperationLog(user, {
      operation_type: "修改薪资规则",
      operation_content: `${rule.teacher_name} ${rule.grade} ${rule.subject} ${rule.student_names} ${rule.salary_per_unit}/${rule.unit_hours}小时`,
      target_type: "teacher_salary_rules",
      target_id: String(id),
    });
    return sendJson(res, rule);
  }
  if (teacherSalaryRuleMatch && req.method === "DELETE") {
    const id = Number(teacherSalaryRuleMatch[1]);
    const before = get("SELECT * FROM teacher_salary_rules WHERE id = ?", [id]);
    const rule = deactivateTeacherSalaryRule(id);
    if (rule.error) return sendError(res, rule.status || 400, rule.error);
    recordAuditEvent(req, user, { action: "deactivate", entity_type: "teacher_salary_rules", entity_id: String(id), before, after: rule });
    writeOperationLog(user, {
      operation_type: "移除薪资规则匹配",
      operation_content: `${rule.teacher_name} ${rule.grade} ${rule.subject} ${rule.student_names}`,
      target_type: "teacher_salary_rules",
      target_id: String(id),
    });
    return sendJson(res, rule);
  }

  if (req.method === "GET" && url.pathname === "/api/users") {
    return sendJson(res, { users: userRows(user), roles: Object.fromEntries(manageableRoles(user).map((role) => [role.code, role.name])), all_roles: roleRows() });
  }
  if (req.method === "GET" && url.pathname === "/api/users/import-template.xlsx") {
    return sendBuffer(
      res,
      multiSheetXlsxBuffer(userImportTemplateSheets()),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "黎明教育_账号导入模板.xlsx",
    );
  }
  if (req.method === "POST" && url.pathname === "/api/users") {
    const result = createUser(user, await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "create", entity_type: "users", entity_id: String(result.id), before: null, after: result });
    writeOperationLog(user, { operation_type: "新增账号", operation_content: userOperationText(result), target_type: "users", target_id: String(result.id) });
    return sendJson(res, result, 201);
  }
  if (req.method === "POST" && url.pathname === "/api/users/import-teachers-template") {
    const result = importTeacherUsersFromTemplate(user, await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "import_teacher_users", entity_type: "users", entity_id: "teacher_template", before: null, after: { created: result.created, updated: result.updated, total: result.total, backup: result.backup } });
    writeOperationLog(user, {
      operation_type: "从模板导入账号",
      operation_content: `处理 ${result.total || 0} 行，新增 ${result.created || 0} 个账号，更新 ${result.updated || 0} 个账号`,
      target_type: "users",
      target_id: "teacher_template",
    });
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/users/sync-teacher-accounts") {
    const result = syncTeacherAccountsFromProfiles(user);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "sync_teacher_accounts", entity_type: "users", entity_id: "teacher_phone", before: null, after: { created: result.created, skipped: result.skipped, duplicate_merged: result.duplicate_merged, conflicts: result.conflicts } });
    writeOperationLog(user, {
      operation_type: "同步老师账号",
      operation_content: `自动创建老师账号 ${result.created || 0} 个，跳过 ${result.skipped || 0} 个，重复手机号合并 ${result.duplicate_merged || 0} 个`,
      target_type: "users",
      target_id: "teacher_phone",
    });
    return sendJson(res, result);
  }
  const userAccessMatch = url.pathname.match(/^\/api\/users\/(\d+)\/access$/);
  if (userAccessMatch && req.method === "PATCH") {
    const targetId = Number(userAccessMatch[1]);
    const before = publicUser(get("SELECT * FROM users WHERE id = ?", [targetId]));
    const body = await readBody(req);
    const result = updateUserAccessConfig(user, targetId, body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "update_access", entity_type: "users", entity_id: String(targetId), before, after: result });
    const beforeTeachers = new Set(before?.bound_teacher_names || []);
    const afterTeachers = new Set(result.bound_teacher_names || []);
    const addedTeachers = [...afterTeachers].filter((name) => !beforeTeachers.has(name));
    const removedTeachers = [...beforeTeachers].filter((name) => !afterTeachers.has(name));
    writeOperationLog(user, {
      operation_type: addedTeachers.length || removedTeachers.length ? "修改账号绑定老师" : "修改账号权限",
      operation_content: `${result.username} 权限 ${result.permissions.length} 项，新增绑定 ${addedTeachers.join(",") || "无"}，解除绑定 ${removedTeachers.join(",") || "无"}`,
      target_type: "users",
      target_id: String(targetId),
      details: { before: { permissions: before?.permissions || [], bound_teacher_names: [...beforeTeachers] }, after: { permissions: result.permissions || [], bound_teacher_names: [...afterTeachers] }, added_teachers: addedTeachers, removed_teachers: removedTeachers },
    }, req);
    return sendJson(res, result);
  }
  const userMatch = url.pathname.match(/^\/api\/users\/(\d+)$/);
  if (userMatch && req.method === "PATCH") {
    const before = get("SELECT id, username, display_name, role, teacher_name, status, created_at, updated_at FROM users WHERE id = ?", [Number(userMatch[1])]);
    const body = await readBody(req);
    const result = patchUser(user, Number(userMatch[1]), body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "update", entity_type: "users", entity_id: String(userMatch[1]), before, after: result });
    const operationType = before?.status !== result.status
      ? (result.status === "active" ? "启用账号" : "禁用账号")
      : before?.role !== result.role
        ? "修改账号角色"
        : "修改账号";
    writeOperationLog(user, { operation_type: operationType, operation_content: userOperationText(result), target_type: "users", target_id: String(userMatch[1]), details: { before, after: { id: result.id, username: result.username, display_name: result.display_name, role: result.role, teacher_name: result.teacher_name, status: result.status } } }, req);
    return sendJson(res, result);
  }
  if (userMatch && req.method === "DELETE") {
    const targetId = Number(userMatch[1]);
    const before = get("SELECT id, username, display_name, role, teacher_name, status, created_at, updated_at FROM users WHERE id = ?", [targetId]);
    const result = deleteUser(user, targetId);
    if (result.error) {
      if (result.error.includes("老板")) {
        writeOperationLog(user, {
          operation_type: "拒绝删除账号",
          operation_content: `${before?.username || targetId} ${result.error}`,
          target_type: "users",
          target_id: String(targetId),
        });
      }
      return sendError(res, result.status || 400, result.error);
    }
    recordAuditEvent(req, user, { action: "soft_delete", entity_type: "users", entity_id: String(targetId), before, after: result.user });
    writeOperationLog(user, {
      operation_type: "删除账号",
      operation_content: `${before?.username || targetId} ${before?.display_name || ""}，保留教师档案、课程和绑定历史`,
      target_type: "users",
      target_id: String(targetId),
    });
    return sendJson(res, result);
  }
  const userPasswordMatch = url.pathname.match(/^\/api\/users\/(\d+)\/password$/);
  if (userPasswordMatch && req.method === "POST") {
    const body = await readBody(req);
    const result = resetUserPassword(user, Number(userPasswordMatch[1]), body.password);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "reset_password", entity_type: "users", entity_id: String(userPasswordMatch[1]), before: null, after: { ok: true } });
    const target = get("SELECT id, username, display_name FROM users WHERE id = ?", [Number(userPasswordMatch[1])]);
    writeOperationLog(user, { operation_type: "重置密码", operation_content: `重置了账号 ${target?.username || userPasswordMatch[1]} 的密码`, target_type: "users", target_id: String(userPasswordMatch[1]) });
    return sendJson(res, result);
  }

  if (req.method === "GET" && url.pathname === "/api/months") return sendJson(res, availableMonths());
  if (req.method === "POST" && url.pathname === "/api/months") {
    const body = await readBody(req);
    const monthKey = text(body.month_key);
    if (!/^\d{4}-\d{2}-01$/.test(monthKey)) return sendError(res, 400, "month_key must be YYYY-MM-01");
    const result = createMonth(monthKey);
    writeOperationLog(user, { operation_type: "创建月份", operation_content: `月份 ${monthKey}`, target_type: "months", target_id: monthKey });
    return sendJson(res, result, result.created ? 201 : 200);
  }
  const monthMatch = url.pathname.match(/^\/api\/months\/(\d{4}-\d{2}-01)$/);
  if (monthMatch && req.method === "DELETE") {
    const monthKey = monthMatch[1];
    const result = deleteMonth(monthKey, url.searchParams.get("force") === "1");
    if (result.blocked && result.reason === "has_data") return sendJson(res, { counts: result.counts }, 409);
    if (result.blocked) return sendJson(res, { error: result.reason, counts: result.counts }, 400);
    writeOperationLog(user, { operation_type: "删除月份", operation_content: `月份 ${monthKey}${url.searchParams.get("force") === "1" ? " (强制)" : ""}`, target_type: "months", target_id: monthKey });
    return sendJson(res, result);
  }
  const custodyLogDetails=url.pathname.match(/^\/api\/operation-logs\/(\d+)\/custody-details$/);
  if(req.method==='GET' && custodyLogDetails) {
    const row=get('SELECT extra_json FROM operation_logs WHERE id=?',[Number(custodyLogDetails[1])]);
    if(!row)return sendError(res,404,'日志不存在');
    const meta=JSON.parse(row.extra_json || '{}');
    if(!Number.isSafeInteger(meta.custody_audit_start)||!Number.isSafeInteger(meta.custody_audit_end))return sendJson(res,{changes:[]});
    const entry=require('./domain/tuoguan_log').describe(db,'batch-attendance',tuoguanStore.all("SELECT * FROM tg_audit WHERE id>? AND id<=? AND action='考勤' ORDER BY id",meta.custody_audit_start,meta.custody_audit_end));
    return sendJson(res,entry?.details || {changes:[]});
  }
  if (req.method === "GET" && url.pathname === "/api/operation-logs") {
    const conditions = [];
    const params = [];
    const operator = text(url.searchParams.get("operator") || "");
    const operator_account = text(url.searchParams.get("operator_account") || "");
    const operation_type = text(url.searchParams.get("operation_type") || "");
    const result_status = text(url.searchParams.get("result_status") || "");
    const content = text(url.searchParams.get("content") || "");
    const start_date = text(url.searchParams.get("start_date") || "");
    const end_date = text(url.searchParams.get("end_date") || "");
    if (operator) { conditions.push("operator_name LIKE ?"); params.push(`%${operator}%`); }
    if (operator_account) { conditions.push("operator_account LIKE ?"); params.push(`%${operator_account}%`); }
    if (operation_type) { conditions.push("operation_type LIKE ?"); params.push(`%${operation_type}%`); }
    if (result_status) { conditions.push("result_status = ?"); params.push(result_status); }
    if (content) {
      conditions.push("(operation_content LIKE ? OR extra_json LIKE ?)");
      params.push(`%${content}%`, `%${content}%`);
    }
    if (start_date) { conditions.push("datetime(created_at, '+8 hours') >= ?"); params.push(`${start_date} 00:00:00`); }
    if (end_date) { conditions.push("datetime(created_at, '+8 hours') <= ?"); params.push(`${end_date} 23:59:59`); }
    const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    const page_size = Math.min(100, Math.max(1, Number(url.searchParams.get("page_size")) || 10));
    const total = Number(get(`SELECT COUNT(*) AS count FROM operation_logs ${whereClause}`, params)?.count) || 0;
    const offset = (page - 1) * page_size;
    const items = all(
      `SELECT * FROM operation_logs ${whereClause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      [...params, page_size, offset],
    ).map((row) => ({
      ...row,
      operator_account: maskOperationPhone(row.operator_account),
      operation_content: redactOperationText(row.operation_content),
      display_content: operationLogDisplayContent(row),
    }));
    const operation_types = all("SELECT DISTINCT operation_type FROM operation_logs WHERE operation_type <> '' ORDER BY operation_type")
      .map((row) => row.operation_type);
    return sendJson(res, { items, total, page, page_size, operation_types, result_statuses: ["success", "failure"] });
  }
  if (req.method === "GET" && url.pathname === "/api/audit/logs") {
    const logs = recentAuditLogs(Number(url.searchParams.get("limit") || 200));
    writeOperationLog(user, { operation_type: "查看历史审计", operation_content: `查看历史审计 ${logs.length} 条`, target_type: "audit_logs", target_id: "list", details: { count: logs.length } }, req);
    return sendJson(res, { logs });
  }
  if (req.method === "GET" && url.pathname === "/api/audit/events") {
    return sendJson(res, {
      events: all(`
        SELECT *
        FROM audit_events
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `, [Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 200)))]),
    });
  }
  if (req.method === "GET" && url.pathname === "/api/source-workbooks") {
    return sendJson(res, { workbooks: sourceWorkbooks() });
  }
  if (req.method === "POST" && url.pathname === "/api/import/source-workbook") {
    const body = await readBody(req);
    const result = importSourceWorkbook(body.filename, text(body.month_key) || text(url.searchParams.get("month")), {
      append: body.append === true,
      skip_teacher_adjustments: body.skip_teacher_adjustments === true,
    });
    recordAuditEvent(req, user, { action: "import", entity_type: "source_workbook", entity_id: text(body.filename), before: null, after: result });
    writeOperationLog(user, {
      operation_type: body.append === true ? "追加导入月份数据" : "覆盖导入月份数据",
      operation_content: `${path.basename(text(body.filename))} ${result.month_key}：课程 ${result.lessons || 0} 条，充值 ${result.recharges || 0} 条，学生单价 ${result.student_prices || 0} 条，费用标准 ${result.pricing_standards || 0} 条`,
      target_type: "source_workbook",
      target_id: text(body.filename),
    });
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/reconcile/internal-only-lessons/preview") {
    try {
      const result = internalOnlyLessonPreview(await readBody(req));
      if (result.error) return sendError(res, result.status || 400, result.error);
      return sendJson(res, result);
    } catch (error) {
      return sendError(res, 400, error.message || "预览系统多余课程失败");
    }
  }
  if (req.method === "POST" && url.pathname === "/api/reconcile/internal-only-lessons/apply") {
    try {
      const result = applyInternalOnlyLessonCleanup(req, user, await readBody(req));
      if (result.error) return sendError(res, result.status || 400, result.error);
      return sendJson(res, result);
    } catch (error) {
      console.error("internal-only lesson cleanup failed", error);
      return sendError(res, 500, error.message || "清理系统多余课程失败");
    }
  }
  if (req.method === "GET" && url.pathname === "/api/audit/internal-checks") {
    const monthKey = resolveMonthKey(url);
    const result = internalAudit(monthKey, { log: url.searchParams.get("log") !== "0" });
    writeOperationLog(user, { operation_type: "运行内部校验", operation_content: `校验月份 ${monthKey}，发现 ${result.issue_count || result.issues?.length || 0} 项`, target_type: "audit", target_id: monthKey, details: { month_key: monthKey, issue_count: result.issue_count || result.issues?.length || 0 } }, req);
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/audit/xlsx-diff") {
    const result = await runXlsxAuditFromUpload(req, url);
    writeOperationLog(user, { operation_type: "数据检查", operation_content: `Excel 数据检查，发现 ${result.issue_count || result.issues?.length || 0} 项`, target_type: "audit", target_id: text(result.run_id || "xlsx"), details: { run_id: result.run_id || "", issue_count: result.issue_count || result.issues?.length || 0, source_file: path.basename(text(result.source_file)) } }, req);
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/audit/apply") {
    const body = await readBody(req);
    const result = applyAuditIssues(body.issues || [], body.confirm_critical === true);
    recordAuditEvent(req, user, { action: "audit_apply", entity_type: "audit_logs", entity_id: "batch", before: { issues: (body.issues || []).length }, after: result });
    writeOperationLog(user, {
      operation_type: "应用对账修复",
      operation_content: `处理 ${body.issues?.length || 0} 项，修复 ${result.fixed || 0} 项，跳过 ${result.skipped || 0} 项`,
      target_type: "audit_logs",
      target_id: "batch",
    });
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/audit/ignore") {
    const body = await readBody(req);
    const result = ignoreAuditIssues(body.ids || [], body.issue_keys || []);
    writeOperationLog(user, { operation_type: "忽略对账项", operation_content: `忽略 ${result.ignored || 0} 条对账项`, target_type: "audit_logs", target_id: "batch", details: { requested: (body.ids || []).length, ignored: result.ignored || 0 } }, req);
    return sendJson(res, result);
  }
  if (req.method === "GET" && url.pathname === "/api/schedule-conflicts") {
    const report = scheduleConflicts(resolveMonthKey(url), {
      ignoreRoomOneConflict: url.searchParams.get("ignore_room_one") === "1",
    });
    return sendJson(res, report);
  }
  if (req.method === "GET" && url.pathname === "/api/bootstrap") {
    const monthKey = resolveMonthKey(url);
    const includeInactiveRows = url.searchParams.get("include_inactive") === "1";
    const payload = url.searchParams.get("lite") === "1"
      ? buildBootstrapLite(monthKey, includeInactiveRows)
      : bootstrap(monthKey, includeInactiveRows);
    return sendJson(res, sanitizeBootstrap(payload, user));
  }
  if (req.method === "GET" && url.pathname === "/api/student-pricing-query") {
    const student = text(url.searchParams.get("student"));
    const range = studentStatementRangeFromUrl(url);
    if (!student || !range) return sendError(res, 400, "学生和有效日期范围不能为空");
    if (url.searchParams.get("include_courses") === "flat") return sendJson(res, {student_name:student,range,lessons:studentQueryCourseDetails(student,user,range),can_edit_fee:!userReadonly(user)&&roleCan(user,"students","write")});
    const rules = studentPricingRows(resolveMonthKey(url), null, user, { student, ...range });
    if (url.searchParams.get('include_courses') === 'money') return sendJson(res,{student_name:student,range,rules,lessons:studentQueryCourseDetails(student,user,range)});
    const courses = url.searchParams.get("include_courses") === "1" ? Object.fromEntries(studentRuleCourseDetails(rules, user, range, true)) : undefined;
    return sendJson(res, { student_name: student, range, rules, courses, can_edit_fee: !userReadonly(user) && roleCan(user, "students", "write"), can_edit_rule: userHasAnyPermission(user, ["studentPricing"]) && !userReadonly(user) && roleCan(user, "students", "write") });
  }
  const studentPricingCoursesMatch = url.pathname.match(/^\/api\/student-pricing\/(\d+)\/courses$/);
  if (req.method === "GET" && studentPricingCoursesMatch) {
    const rule = get("SELECT * FROM student_pricing WHERE id=?", [Number(studentPricingCoursesMatch[1])]);
    if (!rule || !isCompleteStudentPricingRule(rule)) return sendError(res, 404, "学生单价规则不存在");
    const range = studentStatementRangeFromUrl(url);
    if (!range) return sendError(res, 400, "无效日期范围");
    if (url.searchParams.has("student") && text(url.searchParams.get("student")) !== rule.student_name) return sendError(res, 400, "学生与规则不匹配");
    const scopedRange = url.searchParams.has("start") || url.searchParams.has("end");
    const lessons = studentRuleCourseDetails([rule], user, scopedRange ? range : null, scopedRange).get(Number(rule.id)) || [];
    if (canonicalRole(user.role) === "teacher" && !lessons.length) return sendError(res, 404, "规则不在可见课程范围内");
    return sendJson(res, { rule_id: rule.id, student_name: rule.student_name, can_edit_fee: !userReadonly(user) && roleCan(user, "students", "write"), scope: scopedRange ? "当前范围全部课程" : "全历史已上课程", lessons });
  }
  if (req.method === "GET" && url.pathname === "/api/student-pricing-page") {
    return sendError(res, 410, "独立学生单价页面已下线，请通过学生查询管理规则费用");
  }
  if (req.method === "GET" && url.pathname === "/api/lessons-range") {
    const viewKey = prefilterViewFromUrl(url, "lessons");
    const rangeLessons = lessonsInDateRange(text(url.searchParams.get("start")), text(url.searchParams.get("end")));
    const filteredLessons = rangeLessons
      ? filterLessonsByStudentNames(
        filterLessonsByTeacherNames(filterLessonsByRolePrefilter(rangeLessons, user, viewKey), teacherNamesFromUrl(url)),
        studentNamesFromUrl(url),
      )
      : null;
    if (!filteredLessons) return sendError(res, 400, "start/end must be YYYY-MM-DD and start must be before end");
    const lessons = viewKey === "teacherDetail" ? teacherDetailLessonRows(filteredLessons) : filteredLessons;
    return sendJson(res, { lessons: sanitizeLessonRows(lessons, user) });
  }
  if (req.method === "GET" && url.pathname === "/api/course-notice") {
    const data = courseNoticeData(
      text(url.searchParams.get("start")),
      text(url.searchParams.get("end")),
      url.searchParams.get("only_teaching") === "1",
    );
    if (!data) return sendError(res, 400, "start/end must be YYYY-MM-DD and start must be before end");
    return sendJson(res, data);
  }
  if (req.method === "GET" && url.pathname === "/api/class-groups") {
    return sendJson(res, { class_groups: classGroupRows(user) });
  }
  if (req.method === "GET" && url.pathname === "/api/class-groups/courses") {
    const key = text(url.searchParams.get("key"));
    const lessons = classGroupCourseRows(user).filter(row => SalaryWorkflow.classKey(row) === key);
    return sendJson(res, { lessons: sanitizeLessonRows(lessons, user) });
  }
  if (req.method === "PATCH" && url.pathname === "/api/class-groups/course-type") {
    if (!["owner", "academic"].includes(canonicalRole(user.role))) return sendError(res, 403, "仅负责人或教务可修改课程类型");
    const body = await readBody(req);
    const ids = [...new Set(Array.isArray(body.lesson_ids) ? body.lesson_ids : [])];
    if (!ids.length || ids.length > 10000 || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) return sendError(res, 400, "请选择有效课程");
    const key = text(body.group_key), type = text(body.course_type);
    const rows = classGroupCourseRows(user).filter(row => SalaryWorkflow.classKey(row) === key);
    const wanted = new Set(ids), selected = rows.filter(row => wanted.has(row.id));
    if (selected.length !== ids.length) return sendError(res, 409, "班级课程已变化或不在权限范围，请刷新后重试");
    if (!["class", "lesson", "selection"].includes(body.mode) || (body.mode === "lesson" && ids.length !== 1) || (body.mode === "class" && rows.length !== ids.length)) return sendError(res, 409, "班级课程数量已变化，请刷新后重新确认");
    const expected = new Map((Array.isArray(body.expected) ? body.expected : []).filter(e=>e && Number.isSafeInteger(e.id)).map(e=>[e.id,e]));
    if (body.mode === 'selection' && (expected.size !== selected.length || body.expected.length !== selected.length || selected.some(row => expected.get(row.id)?.course_type !== row.course_type || expected.get(row.id)?.updated_at !== row.updated_at))) return sendError(res,409,'课程已变化，请重新打开详情');
    const settings = Object.fromEntries(all("SELECT key,value FROM settings").map(row => [row.key, row.value]));
    if (!type || selected.some(row => !courseTypeOptions(row.grade, settings).includes(type))) return sendError(res, 400, "课程类型不属于当前年级的候选范围");
    withTransaction(() => {
      const update = db.prepare("UPDATE lessons SET course_type=?,course_type_source='manual',updated_at=CURRENT_TIMESTAMP WHERE id=? AND course_type=? AND updated_at=?");
      for (const row of selected) if (update.run(type, row.id, row.course_type, row.updated_at).changes !== 1) throw Object.assign(new Error('课程已变化，本批未修改'), {status:409});
      const first = selected[0];
      const description = body.mode !== "lesson"
        ? `修改班级类型：${first.grade}${first.subject}班由“${SalaryWorkflow.courseTypes(selected).join("、")}”调整为“${type}”，共更新${selected.length}节课程`
        : `修改课程类型：${first.date} ${first.grade}${first.subject}由“${first.course_type}”调整为“${type}”`;
      writeOperationLog(user, { operation_type: body.mode === "class" ? "修改班级类型" : "修改课程类型", operation_content: description, target_type: "lessons", target_id: ids.join(","), details:{changes:selected.map(row=>({id:row.id,before:row.course_type,after:type}))} });
    });
    clearDerivedCache("class course type updated");
    return sendJson(res, { ok: true, updated: selected.length, class_groups: classGroupRows(user) });
  }
  const classGroupMatch = url.pathname.match(/^\/api\/class-groups\/(\d+)$/);
  if (classGroupMatch && (req.method === "PATCH" || req.method === "PUT")) {
    const body = await readBody(req);
    const result = updateClassGroupName({ ...body, id: Number(classGroupMatch[1]) });
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, {
      action: "update",
      entity_type: "class_groups",
      entity_id: String(classGroupMatch[1]),
      before: result.before,
      after: result.after,
    });
    writeOperationLog(user, {
      operation_type: "修改班级名称",
      operation_content: `${result.after.teacher} ${result.after.grade} ${result.after.subject} ${result.after.students_display}：${result.after.class_name || "未命名"}`,
      target_type: "class_groups",
      target_id: String(classGroupMatch[1]),
    });
    return sendJson(res, { ok: true, row: result.after });
  }
  if (req.method === "PUT" && url.pathname === "/api/class-groups") {
    const result = updateClassGroupName(await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, {
      action: result.before ? "update" : "create",
      entity_type: "class_groups",
      entity_id: String(result.after.id),
      before: result.before,
      after: result.after,
    });
    writeOperationLog(user, {
      operation_type: result.before ? "修改班级名称" : "新增班级名称",
      operation_content: `${result.after.teacher} ${result.after.grade} ${result.after.subject} ${result.after.students_display}：${result.after.class_name || "未命名"}`,
      target_type: "class_groups",
      target_id: String(result.after.id),
    });
    return sendJson(res, { ok: true, row: result.after });
  }
  if (req.method === "POST" && url.pathname === "/api/course-notice/greeting") {
    const result = saveCourseNoticeGreeting(await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/course-notice/global-tail") {
    const body = await readBody(req);
    const globalTail = text(body.global_tail) || "这是我们本周的上课安排哦[玫瑰]";
    setSetting("course_notice_global_tail", globalTail);
    db.prepare("UPDATE parent_message_greetings SET global_tail = ?, full_message = greeting || char(10) || ?, updated_at = CURRENT_TIMESTAMP WHERE send_object_key NOT LIKE 'TEACHER|%'").run(globalTail, globalTail);
    return sendJson(res, { ok: true, global_tail: globalTail });
  }
  if (req.method === "POST" && url.pathname === "/api/course-notice/complete") {
    const body = await readBody(req);
    const result = completeCourseNoticeObject(user, body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "complete", entity_type: "course_notice", entity_id: text(body.send_object_key), before: null, after: result });
    return sendJson(res, result);
  }
  if (req.method === "DELETE" && url.pathname === "/api/course-notice/completions") {
    const before = get("SELECT COUNT(*) AS count FROM course_notice_completion_records WHERE send_object_key NOT LIKE 'TEACHER|%'");
    const result = db.prepare("DELETE FROM course_notice_completion_records WHERE send_object_key NOT LIKE 'TEACHER|%'").run();
    recordAuditEvent(req, user, {
      action: "clear_completions",
      entity_type: "course_notice",
      entity_id: "all",
      before,
      after: { deleted: result.changes || 0 },
    });
    return sendJson(res, { ok: true, deleted: result.changes || 0 });
  }
  if (req.method === "GET" && url.pathname === "/api/teacher-course-notice") {
    const data = teacherCourseNoticeData(
      text(url.searchParams.get("start")),
      text(url.searchParams.get("end")),
      url.searchParams.get("only_teaching") === "1",
    );
    if (!data) return sendError(res, 400, "start/end must be YYYY-MM-DD and start must be before end");
    return sendJson(res, data);
  }
  if (req.method === "POST" && url.pathname === "/api/teacher-course-notice/greeting") {
    const result = saveCourseNoticeGreeting(await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/teacher-course-notice/global-tail") {
    const body = await readBody(req);
    const globalTail = text(body.global_tail) || "这是我们本周的上课安排哦[玫瑰]";
    setSetting("teacher_course_notice_global_tail", globalTail);
    db.prepare("UPDATE parent_message_greetings SET global_tail = ?, full_message = greeting || char(10) || ?, updated_at = CURRENT_TIMESTAMP WHERE send_object_key LIKE 'TEACHER|%'").run(globalTail, globalTail);
    return sendJson(res, { ok: true, global_tail: globalTail });
  }
  if (req.method === "POST" && url.pathname === "/api/teacher-course-notice/complete") {
    const body = await readBody(req);
    const result = completeCourseNoticeObject(user, body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "complete", entity_type: "teacher_course_notice", entity_id: text(body.send_object_key), before: null, after: result });
    return sendJson(res, result);
  }
  if (req.method === "DELETE" && url.pathname === "/api/teacher-course-notice/completions") {
    const before = get("SELECT COUNT(*) AS count FROM course_notice_completion_records WHERE send_object_key LIKE 'TEACHER|%'");
    const result = db.prepare("DELETE FROM course_notice_completion_records WHERE send_object_key LIKE 'TEACHER|%'").run();
    recordAuditEvent(req, user, {
      action: "clear_completions",
      entity_type: "teacher_course_notice",
      entity_id: "all",
      before,
      after: { deleted: result.changes || 0 },
    });
    return sendJson(res, { ok: true, deleted: result.changes || 0 });
  }
  if (req.method === "GET" && url.pathname === "/api/finance-summary") {
    const range = financeRangeFromUrl(url);
    if (!range) return sendError(res, 400, "start/end must be YYYY-MM-DD and start must be before end");
    return sendJson(res, financeSummary(range));
  }
  if (req.method === "GET" && url.pathname === "/api/teachers") {
    return sendJson(res, { teachers: teacherProfiles() });
  }
  const templateTransferMatch = url.pathname.match(/^\/api\/salary-templates\/(export|import-preview|import-confirm)$/);
  if (templateTransferMatch) {
    if (!["owner", "academic"].includes(canonicalRole(user.role))) return sendError(res, 403, "仅负责人或有薪资权限的教务可使用薪资模板");
    const fullScope = isSuperRole(user.role) || ["teacherDetail", "teacherSalary", "teacherSalaryRules"].every(key => Object.keys(rolePrefilterForView(user, key)).length === 0);
    try {
      const action = templateTransferMatch[1];
      if (action === "export" && req.method === "GET") {
        const ids = url.searchParams.has("ids") ? url.searchParams.get("ids").split(",").map(Number) : null;
        const bundle = SalaryTransfer.exportTemplates(salaryStore, ids);
        writeOperationLog(user, { operation_type: "导出薪资模板", operation_content: `导出${bundle.templates.length}个机构薪资模板`, target_type: "salary_table_templates" });
        return sendJson(res, { text: JSON.stringify(bundle, null, 2) });
      }
      if (req.method !== "POST") return sendError(res, 405, "不支持的模板操作");
      if (!fullScope) return sendError(res, 403, "薪资模板需要完整薪资管理范围");
      const body = await readBody(req);
      for (const [token, item] of pendingSalaryImports) if (item.expires < Date.now()) pendingSalaryImports.delete(token);
      if (action === "import-preview") {
        const preview = SalaryTransfer.previewTemplates(salaryStore, body.text);
        const token = preview.allowed ? crypto.randomUUID() : null;
        if (token) pendingSalaryImports.set(token, { kind: "templates", owner: user.id, expires: Date.now() + 10 * 60_000, preview });
        return sendJson(res, { ...preview, token });
      }
      const pending = pendingSalaryImports.get(text(body.token));
      if (!pending || pending.kind !== "templates" || pending.owner !== user.id || body.confirm !== true) return sendError(res, 400, "导入预览已失效，请重新校验并确认");
      const result = SalaryTransfer.importTemplates(salaryStore, pending.preview);
      pendingSalaryImports.delete(text(body.token)); clearDerivedCache("salary template import");
      writeOperationLog(user, { operation_type: "导入薪资模板", operation_content: `导入${result.count}个机构薪资模板，跳过${result.skipped}个相同模板`, target_type: "salary_table_templates" });
      return sendJson(res, { ok: true, ...result });
    } catch (error) { return sendError(res, 400, error.message); }
  }
  const templateMatch = url.pathname.match(/^\/api\/salary-templates(?:\/(\d+)\/(use))?$/);
  if (templateMatch) {
    if (!["owner", "academic"].includes(canonicalRole(user.role))) return sendError(res, 403, "仅负责人或有薪资权限的教务可使用薪资模板");
    const fullScope = isSuperRole(user.role) || ["teacherDetail", "teacherSalary", "teacherSalaryRules"].every(key => Object.keys(rolePrefilterForView(user, key)).length === 0);
    if (req.method === "GET" && !templateMatch[1]) return sendJson(res, { templates: salaryStore.templates() });
    if (req.method !== "POST") return sendError(res, 405, "不支持的模板操作");
    if (!fullScope) return sendError(res, 403, "薪资模板需要完整薪资管理范围");
    try {
      let template;
      if (templateMatch[1]) {
        template = salaryStore.templates().find(row => row.id === Number(templateMatch[1]));
        if (!template) return sendError(res, 404, "薪资模板不存在");
      } else template = salaryStore.saveTemplate(await readBody(req));
      writeOperationLog(user, { operation_type: templateMatch[1] ? "使用薪资模板" : "新增薪资模板", operation_content: templateMatch[1] ? `在薪资表中使用模板：“${template.name}”` : `新增薪资模板：“${template.name}”`, target_type: "salary_table_templates", target_id: String(template.id) });
      return sendJson(res, { ok: true, template });
    } catch (error) { return sendError(res, 400, error.message); }
  }
  const salaryTransferMatch = url.pathname.match(/^\/api\/salary-tables\/(export|import-preview|import-confirm)$/);
  if (salaryTransferMatch) {
    if (!["owner", "academic"].includes(canonicalRole(user.role))) return sendError(res, 403, "仅负责人或教务可管理薪资表");
    try {
      const action = salaryTransferMatch[1];
      if (action === "export" && req.method === "GET") {
        const teacher = salaryTableTeacher(user, Number(url.searchParams.get("teacher_id")), false);
        const bundle = SalaryTransfer.exportTables(salaryStore, teacher);
        writeOperationLog(user, { operation_type: "导出薪资表", operation_content: `导出“${teacher.name}”的 ${bundle.tables.length} 张薪资表`, target_type: "salary_tables", target_id: String(teacher.id) });
        return sendJson(res, { text: JSON.stringify(bundle, null, 2) });
      }
      if (req.method !== "POST") return sendError(res, 405, "不支持的薪资表传输操作");
      const body = await readBody(req);
      for (const [token, item] of pendingSalaryImports) if (item.expires < Date.now()) pendingSalaryImports.delete(token);
      if (action === "import-preview") {
        const preview = SalaryTransfer.previewTables(salaryStore, all("SELECT id,name FROM teachers"), body.text, body.teacher_id);
        salaryTableTeacher(user, preview.teacher.id, true);
        const token = crypto.randomUUID();
        pendingSalaryImports.set(token, { owner: user.id, expires: Date.now() + 10 * 60_000, preview });
        return sendJson(res, { ...preview, token });
      }
      if (action === "import-confirm") {
        const pending = pendingSalaryImports.get(text(body.token));
        if (!pending || pending.kind || pending.owner !== user.id || body.confirm !== true) return sendError(res, 400, "导入预览已失效，请重新校验并确认");
        const teacher = salaryTableTeacher(user, pending.preview.teacher.id, true);
        if (teacher.name !== pending.preview.teacher.name) return sendError(res, 400, "教师信息已变化，请重新校验薪资表");
        const tables = SalaryTransfer.importTables(salaryStore, pending.preview);
        pendingSalaryImports.delete(text(body.token)); clearDerivedCache("salary table import");
        writeOperationLog(user, { operation_type: "导入薪资表", operation_content: `为“${teacher.name}”导入${tables.length}张薪资表`, target_type: "salary_tables", target_id: String(teacher.id) });
        return sendJson(res, { ok: true, teacher, count: tables.length });
      }
    } catch (error) { return sendJson(res, { error: error.message, candidates: error.candidates }, error.status || 400); }
  }
  const salaryTableMatch = url.pathname.match(/^\/api\/salary-tables(?:\/(\d+)(?:\/(impact))?)?$/);
  const baseSalaryMatch = url.pathname.match(/^\/api\/teacher-detail\/salary\/(\d+)$/);
  const monthlyPerformance = url.pathname === "/api/teacher-monthly-performance";
  if (salaryTableMatch || baseSalaryMatch || monthlyPerformance) {
    // Teacher ownership is checked on every read and mutation, including IDs.
    if (!["owner", "academic"].includes(canonicalRole(user.role))) return sendError(res, 403, "仅负责人或有薪资权限的教务可管理薪资");
    try {
      const id = Number(salaryTableMatch?.[1] || baseSalaryMatch?.[1] || 0);
      if (salaryTableMatch && req.method === "GET") {
        const stored = id ? get("SELECT * FROM salary_tables WHERE id=?", [id]) : null;
        if (id && !stored) return sendError(res, 404, "薪资表不存在");
        const teacher = salaryTableTeacher(user, stored?.teacher_id || Number(url.searchParams.get("teacher_id")), false);
        let canManage = true; try { salaryTableTeacher(user, teacher.id, true); } catch { canManage = false; }
        return sendJson(res, salaryTableMatch[2] ? salaryStore.impact(id) : id ? salaryStore.list(teacher.id).find(row => row.id === id) : { teacher, tables: salaryStore.list(teacher.id), can_manage: canManage, unassigned_count: isSuperRole(user.role) ? get("SELECT COUNT(*) n FROM salary_tables WHERE teacher_id IS NULL").n : 0 });
      }
      const body = await readBody(req);
      let tableTeacher = null;
      if (salaryTableMatch) {
        const stored = id ? get("SELECT * FROM salary_tables WHERE id=?", [id]) : null;
        if (id && !stored) return sendError(res, 404, "薪资表不存在");
        tableTeacher = salaryTableTeacher(user, stored?.teacher_id || Number(body.teacher_id), true);
        if (body.teacher_id != null && Number(body.teacher_id) !== tableTeacher.id) return sendError(res, 400, "不可改变薪资表教师归属");
        body.teacher_id = tableTeacher.id;
      }
      let result, operation, target;
      if (salaryTableMatch && !salaryTableMatch[2] && ((req.method === "POST" && !id) || (["PATCH", "PUT"].includes(req.method) && id))) {
        result = salaryStore.save(body, id || null);
        operation = `为“${tableTeacher.name}”${id ? "修改" : "新增"}薪资表：${result.effective_start} 至 ${result.effective_end}`;
        target = "salary_tables";
      } else if (salaryTableMatch && id && req.method === "DELETE") {
        result = salaryStore.remove(id, body);
        operation = `删除“${tableTeacher.name}”薪资表：${result.effective_start} 至 ${result.effective_end}，影响 ${result.affected} 节课程，保留特殊薪资`;
        target = "salary_tables";
      } else if (monthlyPerformance && ["PUT", "PATCH"].includes(req.method)) {
        const teacher = text(body.teacher_name), month = text(body.month_key);
        if (!teacherDetailTeacherCandidates(user, true).some(row => row.name === teacher)) return sendError(res, 403, "教师不在可管理范围内");
        const hasScore = Object.hasOwn(body, "performance_score");
        if (hasScore === Object.hasOwn(body, "coefficient")) return sendError(res, 400, "请仅提交绩效分数或系数其中一项");
        result = hasScore ? salaryStore.score(teacher, month, body.performance_score) : salaryStore.coefficient(teacher, month, body.coefficient);
        const kText = value => value == null ? "默认1.00" : Number(value).toFixed(2);
        operation = `修改${teacher}${month.slice(0, 7)}绩效系数：${kText(result.before)} → ${kText(result.coefficient)}`;
        if (hasScore) operation += `；绩效分数 ${result.previous_score ?? "未填写"} → ${result.performance_score ?? "清空（保留系数）"}`;
        target = "teacher_monthly_performance";
      } else if (baseSalaryMatch && req.method === "PATCH") {
        const lesson = get("SELECT * FROM lessons WHERE id=?", [id]);
        if (!lesson) return sendError(res, 404, "课程不存在");
        if (!teacherDetailTeacherCandidates(user, true).some(row => row.name === lesson.teacher_name) || !filterLessonsByRolePrefilter([lesson], user, "teacherDetail").length) return sendError(res, 403, "课程不在可管理范围内");
        result = salaryStore.override(id, body);
        operation = result.source === "auto" ? `恢复课程 #${id} 自动基础课薪` : `将课程 #${id} 教师基础课薪调整为 ¥${result.amount.toFixed(2)}`;
        target = "lessons";
      } else return sendError(res, 405, "不支持的薪资操作");
      clearDerivedCache("salary workflow mutation");
      writeOperationLog(user, { operation_type: operation.split("：")[0], operation_content: operation, target_type: target, target_id: String(result.id || result.teacher_name || "") });
      return sendJson(res, { ok: true, ...result, before: undefined });
    } catch (error) { return sendError(res, error.status || 400, error.message); }
  }
  if (req.method === "GET" && url.pathname === "/api/teacher-detail/workflow") {
    const start = text(url.searchParams.get("start")), end = text(url.searchParams.get("end")), teacher = text(url.searchParams.get("teacher"));
    if (!SalaryWorkflow.validDate(start) || !SalaryWorkflow.validDate(end) || start > end) return sendError(res, 400, "请选择有效的日期范围");
    if (!teacherDetailTeacherCandidates(user, true).some(row => row.name === teacher)) return sendError(res, 403, "教师不在可查看范围内");
    const lessons = teacherDetailLessonRows(filterLessonsByRolePrefilter(all("SELECT * FROM lessons WHERE teacher_name=? AND date BETWEEN ? AND ? ORDER BY date,time_slot,id", [teacher, start, end]), user, "teacherDetail"));
    // Allocate complete months first so partial-range totals retain monthly rounding.
    const payrollRows = all("SELECT * FROM lessons WHERE teacher_name=? AND month_key BETWEEN ? AND ? ORDER BY date,teacher_name,time_slot,sort_order,id", [teacher, monthKeyFromDate(start), monthKeyFromDate(end)]);
    const coefficients = new Map(all("SELECT * FROM teacher_monthly_performance WHERE teacher_name=? AND month_key BETWEEN ? AND ?", [teacher, monthKeyFromDate(start), monthKeyFromDate(end)]).map(row => [JSON.stringify([row.teacher_name, row.month_key]), row.coefficient]));
    const allocated = salaryStore.allocate(payrollRows, coefficients);
    for (const lesson of lessons) Object.assign(lesson, allocated.get(lesson.id));
    const ctx = salaryStore.context();
    const teacherId = ctx.teacherIds.get(teacher);
    const tables = ctx.tables.filter(table => table.teacher_id === teacherId && table.effective_start <= end && table.effective_end >= start).map(({ id, name, effective_start, effective_end }) => ({ id, name, effective_start, effective_end }));
    const groups = new Map();
    for (const lesson of lessons) {
      const key = SalaryWorkflow.classKey(lesson);
      if (!groups.has(key)) groups.set(key, { key, teacher_name: lesson.teacher_name, grade: lesson.grade, subject: lesson.subject, course_type: lesson.course_type, student_names: normalizeStoredStudentSet(lesson.student_names), lesson_ids: [], rules: {} });
      const group = groups.get(key);
      SalaryWorkflow.addClassLesson(group, lesson);
      // The existing resolver reports missing/unavailable/ambiguous rules; do
      // not infer history from uncovered dates or persisted salary amounts.
      if (lesson.rule_match_status !== "not_matched") group.has_legacy_rule = true;
      group.rules.legacy = group.has_legacy_rule ? "历史规则" : "-";
      const table = SalaryWorkflow.matchTable(ctx, lesson.date, teacherId);
      if (table) {
        const column = String(table.id);
        group.rule_types ||= Object.create(null);
        group.rule_types[column] ||= Object.create(null);
        if (!Object.hasOwn(group.rule_types[column], lesson.course_type)) {
          const rule = SalaryWorkflow.tableRule(ctx, table, lesson, 120);
          group.rule_types[column][lesson.course_type] = rule.matched ? rule.expression : "无规则";
          const types = SalaryWorkflow.courseTypes(Object.keys(group.rule_types[column]));
          group.rules[column] = types.map(type => `${types.length > 1 ? type + "：" : ""}${group.rule_types[column][type]}`).join("；");
        }
      }
    }
    return sendJson(res, { tables, classes: [...groups.values()], lessons: sanitizeLessonRows(lessons, user) });
  }
  if (req.method === "GET" && url.pathname === "/api/teacher-detail/teachers") {
    return sendJson(res, { teachers: teacherDetailTeacherCandidates(user, url.searchParams.get("include_inactive") === "1") });
  }
  if (req.method === "POST" && url.pathname === "/api/teachers") {
    const result = createTeacherProfile(await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "create", entity_type: "teachers", entity_id: String(result.id), before: null, after: result });
    writeOperationLog(user, { operation_type: "新增老师", operation_content: teacherOperationText(result), target_type: "teachers", target_id: String(result.id) });
    return sendJson(res, result, 201);
  }
  if (req.method === "POST" && url.pathname === "/api/teachers/backfill-joined-at") {
    const result = backfillTeacherJoinedAt();
    recordAuditEvent(req, user, { action: "backfill_joined_at", entity_type: "teachers", entity_id: "batch", before: null, after: result });
    writeOperationLog(user, {
      operation_type: "补齐老师入职日期",
      operation_content: `补齐 ${result.updated} 条，保持空 ${result.skipped_without_lessons} 条`,
      target_type: "teachers",
      target_id: "batch",
    });
    return sendJson(res, result);
  }

  const studentHistoryMatch = url.pathname.match(/^\/api\/student\/([^/]+)\/history$/);
  if (studentHistoryMatch && req.method === "GET") {
    const studentName = decodeURIComponent(studentHistoryMatch[1]);
    return sendJson(res, { student_name: studentName, history: studentHistoryRows(studentName) });
  }

  if (req.method === "GET" && url.pathname === "/api/students") return sendJson(res, { students: studentProfiles() });
  if (req.method === "GET" && url.pathname === "/api/student-grade-stages/conflicts") {
    const conflicts = studentGradeStageConflictsForUser(user);
    return sendJson(res, {
      conflicts,
      student_count: new Set(conflicts.map((item) => Number(item.student_id) || item.student_name)).size,
      conflict_count: conflicts.length,
    });
  }
  if (req.method === "GET" && url.pathname === "/api/student-grade-stages") {
    const studentName = text(url.searchParams.get("student") || url.searchParams.get("student_name"));
    return sendJson(res, { student_name: studentName, stages: studentGradeStages(studentName) });
  }
  if ((req.method === "PUT" || req.method === "PATCH") && url.pathname === "/api/student-grade-stages") {
    const body = await readBody(req);
    if (Array.isArray(body.stages)) {
      const result = upsertStudentGradeStageSet(body);
      if (result.error) return sendJson(res, { error: result.error, ...(result.code ? { code: result.code } : {}), ...(result.conflicts ? { conflicts: result.conflicts } : {}) }, result.status || 400);
      recordAuditEvent(req, user, {
        action: "upsert_set",
        entity_type: "student_grade_stages",
        entity_id: text(body.student_name || body.name),
        before: result.before,
        after: result.after,
      });
      writeOperationLog(user, {
        operation_type: "修改学生年级阶段",
        operation_content: `${text(body.student_name || body.name)} 修改 ${(result.after || []).length} 个年级阶段`,
        target_type: "student_grade_stages",
        target_id: (result.after || []).map((row) => `${row.student_name}|${row.stage}`).join(","),
      });
      return sendJson(res, { ok: true, rows: result.after, student: result.student });
    }
    const result = upsertStudentGradeStage(body);
    if (result.error) return sendJson(res, { error: result.error, ...(result.code ? { code: result.code } : {}), ...(result.conflicts ? { conflicts: result.conflicts } : {}) }, result.status || 400);
    recordAuditEvent(req, user, {
      action: "upsert",
      entity_type: "student_grade_stages",
      entity_id: `${result.after.student_name}|${result.after.stage}`,
      before: result.before,
      after: result.after,
    });
    writeOperationLog(user, {
      operation_type: "修改学生年级阶段",
      operation_content: `${result.after.student_name} ${result.after.stage} ${result.after.start_date || "未设起始"}${result.after.end_date ? ` 至 ${result.after.end_date}` : ""}`,
      target_type: "student_grade_stages",
      target_id: `${result.after.student_name}|${result.after.stage}`,
    });
    return sendJson(res, { ok: true, row: result.after, student: result.student });
  }
  if (req.method === "POST" && url.pathname === "/api/student-grade-stages/batch") {
    const result = batchUpdateStudentGradeStages(await readBody(req));
    if (result.error) return sendJson(res, { error: result.error, ...(result.code ? { code: result.code } : {}), ...(result.conflicts ? { conflicts: result.conflicts } : {}) }, result.status || 400);
    recordAuditEvent(req, user, {
      action: "batch_upsert",
      entity_type: "student_grade_stages",
      entity_id: "batch",
      before: result.before,
      after: result.rows,
    });
    writeOperationLog(user, {
      operation_type: "批量修改学生年级阶段",
      operation_content: `${result.updated || 0} 名学生 ${result.stage} ${result.start_date || "未设起始"}${result.end_date ? ` 至 ${result.end_date}` : ""}`,
      target_type: "student_grade_stages",
      target_id: (result.rows || []).map((row) => `${row.student_name}|${row.stage}`).join(","),
    });
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/students") {
    const result = createStudentProfile(await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "create", entity_type: "students", entity_id: String(result.id), before: null, after: result });
    writeOperationLog(user, { operation_type: "新增学生", operation_content: studentOperationText(result), target_type: "students", target_id: String(result.id) });
    return sendJson(res, { ...result, warnings: studentWarnings(result.name, result.grade) }, 201);
  }
  if (req.method === "POST" && url.pathname === "/api/students/backfill-joined-at") {
    const result = backfillStudentJoinedAt();
    recordAuditEvent(req, user, { action: "backfill_joined_at", entity_type: "students", entity_id: "batch", before: null, after: result });
    writeOperationLog(user, {
      operation_type: "补齐学生入学日期",
      operation_content: `补齐 ${result.updated} 条，保持空 ${result.skipped_without_lessons} 条`,
      target_type: "students",
      target_id: "batch",
    });
    return sendJson(res, result);
  }

  if (req.method === "GET" && url.pathname === "/api/staff") return sendJson(res, { staff: staffRows() });
  if (req.method === "POST" && url.pathname === "/api/staff") {
    const result = createStaff(await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "create", entity_type: "staff", entity_id: String(result.id), before: null, after: result });
    writeOperationLog(user, { operation_type: "新增员工", operation_content: [result.name, result.role, result.status].map(text).filter(Boolean).join(" "), target_type: "staff", target_id: String(result.id) });
    return sendJson(res, result, 201);
  }
  const staffMatch = url.pathname.match(/^\/api\/staff\/(\d+)$/);
  if (staffMatch && req.method === "PATCH") {
    const before = get("SELECT * FROM staff WHERE id = ?", [Number(staffMatch[1])]);
    const result = patchStaff(Number(staffMatch[1]), await readBody(req));
    if (!result) return sendError(res, 404, "staff not found");
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "update", entity_type: "staff", entity_id: String(staffMatch[1]), before, after: result });
    writeOperationLog(user, { operation_type: "修改员工", operation_content: [result.name, result.role, result.status].map(text).filter(Boolean).join(" "), target_type: "staff", target_id: String(staffMatch[1]) });
    return sendJson(res, result);
  }
  if (staffMatch && req.method === "DELETE") {
    const before = get("SELECT * FROM staff WHERE id = ?", [Number(staffMatch[1])]);
    const result = deleteStaff(Number(staffMatch[1]));
    if (!result) return sendError(res, 404, "staff not found");
    recordAuditEvent(req, user, { action: "delete", entity_type: "staff", entity_id: String(staffMatch[1]), before, after: result });
    writeOperationLog(user, { operation_type: "删除员工", operation_content: [before?.name, before?.role].map(text).filter(Boolean).join(" "), target_type: "staff", target_id: String(staffMatch[1]) });
    return sendJson(res, result);
  }

  if (req.method === "GET" && url.pathname === "/api/staff-salary") {
    const monthKey = resolveMonthKey(url);
    if (!validMonthKey(monthKey)) return sendError(res, 400, "month must be YYYY-MM-01");
    return sendJson(res, { rows: staffSalaryRows(monthKey) });
  }
  if (req.method === "POST" && url.pathname === "/api/staff-salary") {
    const body = await readBody(req);
    const before = get("SELECT * FROM staff_salary_monthly WHERE staff_id = ? AND month_key = ?", [Number(body.staff_id), text(body.month_key || getSetting("month_key"))]);
    const result = upsertStaffSalary(body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "upsert", entity_type: "staff_salary", entity_id: `${body.staff_id}|${text(body.month_key || getSetting("month_key"))}`, before, after: result });
    writeOperationLog(user, { operation_type: before ? "修改员工薪资" : "新增员工薪资", operation_content: `员工ID ${body.staff_id} ${text(body.month_key || getSetting("month_key"))}`, target_type: "staff_salary", target_id: `${body.staff_id}|${text(body.month_key || getSetting("month_key"))}` });
    return sendJson(res, result);
  }
  const staffSalaryMatch = url.pathname.match(/^\/api\/staff-salary\/(\d+)$/);
  if (staffSalaryMatch && req.method === "DELETE") {
    const before = get("SELECT * FROM staff_salary_monthly WHERE id = ?", [Number(staffSalaryMatch[1])]);
    const result = auditedDelete(req, user, "staff_salary_monthly", "id", Number(staffSalaryMatch[1]), "staff_salary");
    writeOperationLog(user, { operation_type: "删除员工薪资", operation_content: `员工ID ${before?.staff_id || ""} ${before?.month_key || ""}`, target_type: "staff_salary", target_id: String(staffSalaryMatch[1]) });
    return sendJson(res, { deleted: (result.changes || 0) > 0 });
  }

  if (req.method === "GET" && url.pathname === "/api/staff-attendance") {
    const monthKey = resolveMonthKey(url);
    if (!validMonthKey(monthKey)) return sendError(res, 400, "month must be YYYY-MM-01");
    return sendJson(res, { rows: staffAttendanceRows(monthKey) });
  }
  if (req.method === "POST" && url.pathname === "/api/staff-attendance") {
    const body = await readBody(req);
    const before = get("SELECT * FROM staff_attendance WHERE staff_id = ? AND attendance_date = ?", [Number(body.staff_id), text(body.attendance_date)]);
    const result = upsertStaffAttendance(body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "upsert", entity_type: "staff_attendance", entity_id: `${body.staff_id}|${text(body.attendance_date)}`, before, after: result });
    writeOperationLog(user, { operation_type: before ? "修改员工考勤" : "新增员工考勤", operation_content: `员工ID ${body.staff_id} ${text(body.attendance_date)} ${text(body.status)}`, target_type: "staff_attendance", target_id: `${body.staff_id}|${text(body.attendance_date)}` });
    return sendJson(res, result, 201);
  }
  if (req.method === "DELETE" && url.pathname === "/api/staff-attendance") {
    const before = get("SELECT * FROM staff_attendance WHERE staff_id = ? AND attendance_date = ?", [Number(url.searchParams.get("staff_id")), text(url.searchParams.get("date"))]);
    const result = deleteStaffAttendance(Number(url.searchParams.get("staff_id")), url.searchParams.get("date"));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "delete", entity_type: "staff_attendance", entity_id: `${url.searchParams.get("staff_id")}|${url.searchParams.get("date")}`, before, after: result });
    writeOperationLog(user, { operation_type: "删除员工考勤", operation_content: `员工ID ${url.searchParams.get("staff_id")} ${url.searchParams.get("date")}`, target_type: "staff_attendance", target_id: `${url.searchParams.get("staff_id")}|${url.searchParams.get("date")}` });
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/staff-attendance-batch") {
    const body = await readBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    if (!items.length || items.length > 1000) return sendError(res, 400, "items must contain 1-1000 records");
    const result = withTransaction(() => {
      let upserted = 0;
      let deleted = 0;
      const errors = [];
      items.forEach((item, index) => {
        if (item && item._delete) {
          const outcome = deleteStaffAttendanceRow(Number(item.staff_id), item.attendance_date || item.date);
          if (outcome.error) errors.push({ index, error: outcome.error });
          else if (outcome.deleted) deleted += 1;
          return;
        }
        const outcome = upsertStaffAttendanceRow(item || {});
        if (outcome.error) errors.push({ index, error: outcome.error });
        else upserted += 1;
      });
      return { upserted, deleted, errors };
    });
    recordAuditEvent(req, user, { action: "batch_attendance", entity_type: "staff_attendance", entity_id: "batch", before: { count: items.length }, after: result });
    writeOperationLog(user, { operation_type: "批量修改员工考勤", operation_content: `处理 ${items.length} 条，新增/修改 ${result.upserted || 0} 条，删除 ${result.deleted || 0} 条`, target_type: "staff_attendance", target_id: "batch" });
    return sendJson(res, result);
  }

  if (req.method === "GET" && url.pathname === "/api/operating-expenses") return sendJson(res, { expenses: expenseRows(url) });
  if (req.method === "POST" && url.pathname === "/api/operating-expenses") {
    const result = createExpense(await readBody(req));
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "create", entity_type: "operating_expenses", entity_id: String(result.id), before: null, after: result });
    writeOperationLog(user, { operation_type: "新增日常开销", operation_content: `${result.expense_date} ${result.category} ¥${result.amount} ${text(result.vendor)}`, target_type: "operating_expenses", target_id: String(result.id) });
    return sendJson(res, result, 201);
  }
  const expenseMatch = url.pathname.match(/^\/api\/operating-expenses\/(\d+)$/);
  if (expenseMatch && req.method === "PATCH") {
    const before = get("SELECT * FROM operating_expenses WHERE id = ?", [Number(expenseMatch[1])]);
    const result = patchExpense(Number(expenseMatch[1]), await readBody(req));
    if (!result) return sendError(res, 404, "expense not found");
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "update", entity_type: "operating_expenses", entity_id: String(expenseMatch[1]), before, after: result });
    writeOperationLog(user, { operation_type: "修改日常开销", operation_content: `${result.expense_date} ${result.category} ¥${result.amount} ${text(result.vendor)}`, target_type: "operating_expenses", target_id: String(expenseMatch[1]) });
    return sendJson(res, result);
  }
  if (expenseMatch && req.method === "DELETE") {
    const before = get("SELECT * FROM operating_expenses WHERE id = ?", [Number(expenseMatch[1])]);
    const result = auditedDelete(req, user, "operating_expenses", "id", Number(expenseMatch[1]), "operating_expenses");
    writeOperationLog(user, { operation_type: "删除日常开销", operation_content: `${before?.expense_date || ""} ${before?.category || ""} ¥${before?.amount || 0}`, target_type: "operating_expenses", target_id: String(expenseMatch[1]) });
    return sendJson(res, { deleted: (result.changes || 0) > 0 });
  }

  const dataJobRoute = url.pathname.match(/^\/api\/data-center\/jobs\/([a-z0-9-]+)(?:\/(download))?$/);
  if (dataJobRoute) {
    const manager = dataJobManager(), action = dataJobRoute[1];
    if (req.method === 'GET') {
      const job = manager.get(user.id, action);
      if (!job) return sendError(res, 404, '任务不存在或已过期');
      if (dataJobRoute[2]) {
        const internal = manager.jobs.get(action);
        if (job.kind !== 'export' || job.status !== 'success' || !internal.artifact) return sendError(res, 409, '文件尚未生成');
        return sendFileDownload(res, internal.artifact, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', job.result.filename);
      }
      return sendJson(res, job);
    }
    if (req.method !== 'POST' || !['export', 'preview', 'restore', 'preflight'].includes(action)) return sendError(res, 405, '不支持的任务操作');
    let pending, uploadId, inputPath, key, body;
    try {
      if (action === 'preview') {
        cleanupPendingDataImports();
        const parts = parseMultipart(req, await readRawBody(req)); const file = parts.file;
        if (!file?.content?.length || !/\.xlsx$/i.test(file.filename || '')) return sendError(res, 400, '必须上传xlsx文件');
        key = 'preview:' + crypto.createHash('sha256').update(file.content).digest('hex');
        const active = [...manager.jobs.values()].find(job => job.owner === user.id && job.key === key && ['pending', 'running'].includes(job.status));
        if (active) return sendJson(res, manager.public(active), 202);
        uploadId = crypto.randomUUID();
        const dir = path.join(dataDir, 'uploads', 'data-center'); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        inputPath = path.join(dir, uploadId + '.xlsx'); await fs.promises.writeFile(inputPath, file.content, { flag: 'wx', mode: 0o600 });
        const duplicate = [...manager.jobs.values()].find(job => job.owner === user.id && job.key === key && ['pending', 'running'].includes(job.status));
        if (duplicate) { await fs.promises.unlink(inputPath); return sendJson(res, manager.public(duplicate), 202); }
        pendingDataImports.set(uploadId, { path: inputPath, user_id: user.id, created_at: Date.now(), preview: null });
        body = {};
      } else body = await readBody(req);
      if (action === 'restore') {
        uploadId = text(body.upload_id); pending = pendingDataImports.get(uploadId);
        if (!pending || pending.user_id !== user.id || !pending.preview) return sendError(res, 404, '请先上传并完成预检');
        if (!['initialize', 'overwrite'].includes(body.mode)) return sendError(res, 400, '导入模式无效');
        const expected = body.mode === 'overwrite' ? '覆盖导入' : '初始化导入';
        const account = get('SELECT password_hash FROM users WHERE id=?', [user.id]);
        if (!account || !verifyPassword(body.password, account.password_hash)) return sendError(res, 401, '密码验证失败');
        if (text(body.confirmation) !== expected) return sendError(res, 400, `请输入确认文字：${expected}`);
        key = 'restore:' + uploadId; inputPath = pending.path;
        const active = [...manager.jobs.values()].find(job => job.owner === user.id && job.key === key && ['pending', 'running'].includes(job.status));
        if (active) return sendJson(res, manager.public(active), 202);
        if (dataImportMaintenance) return sendError(res, 409, '系统正在恢复数据');
      }
      const job = manager.start(user.id, key || action + ':' + (body.include_operation_logs !== false), { kind: action, owner: user.id, dbPath, dataDir, appVersion: APP_VERSION, inputPath, uploadId, mode: body.mode, includeOperationLogs: body.include_operation_logs !== false }, {
        success: (job) => {
          if (action === 'preview') pendingDataImports.get(uploadId).preview = job.result;
          if (action === 'restore') { sessions.clear(); pendingSalaryImports.clear(); clearDerivedCache('data job restore'); }
          if (action === 'export' || action === 'restore') writeOperationLog(user, { operation_type: action === 'export' ? '导出全量数据Excel' : '导入全量数据', operation_content: action === 'export' ? '后台导出完整 Excel 成功' : '后台导入成功，已清除登录会话', target_type: 'data_center', target_id: job.id });
        },
        finish: job => {
          if (action === 'restore') dataImportMaintenance = false;
          if ((action === 'preview' && job.status === 'failed') || action === 'restore') { if (inputPath) { try { fs.rmSync(inputPath, { force: true }); } catch {} } pendingDataImports.delete(uploadId); }
          if (job.status === 'failed') writeOperationLog(user, { operation_type: '数据中心任务失败', operation_content: job.error.message, target_type: 'data_center', target_id: job.id, result_status: 'failure' });
        },
      });
      if (action === 'restore' && ['pending', 'running'].includes(job.status)) dataImportMaintenance = true;
      return sendJson(res, job, 202);
    } catch (error) {
      if (action === 'preview' && inputPath) { try { fs.rmSync(inputPath, { force: true }); } catch {} pendingDataImports.delete(uploadId); }
      return sendError(res, error.code === 'JOB_BUSY' ? 409 : 400, error.message || '任务创建失败');
    }
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/export.xlsx") {
    try {
      const includeOperationLogs = url.searchParams.get("include_operation_logs") !== "0";
      const { artifact, result } = await runDataRequest(user, "export", { includeOperationLogs });
      const { filename, file_size } = result;
      let buffer;
      try { buffer = await fs.promises.readFile(artifact); }
      finally { await fs.promises.rm(artifact, { force: true }); }
      if (!dataRequestUser(req, url, user)) {
        throw Object.assign(new Error("登录状态或导出权限已变化"), { code: "EXPORT_ACCESS_CHANGED" });
      }
      writeOperationLog(user, {
        operation_type: "导出全量数据Excel",
        operation_content: `导出文件 ${filename}`,
        target_type: "full_data_export",
        target_id: "all",
        details: { filename, file_size, operation_logs_included: includeOperationLogs },
      }, req);
      return sendBuffer(res, buffer, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename);
    } catch (error) {
      console.error("full data Excel export failed", error.code || error.name || "error");
      writeOperationLog(user, { operation_type: "导出全量数据Excel", operation_content: "全量数据导出失败", target_type: "full_data_export", target_id: "all", result_status: "failure", details: { code: error.code || "FULL_EXCEL_EXPORT_FAILED" } }, req);
      return sendDataPreflightFailure(res, error, `导出全量数据失败：${error.message || "未知错误"}`, error.code === "JOB_BUSY" ? 409 : error.code === "EXPORT_ACCESS_CHANGED" ? 403 : 500);
    }
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/template.xlsx") {
    writeOperationLog(user, { operation_type: "下载全量数据模板", operation_content: `下载 ${TEMPLATE_FILENAME}`, target_type: "data_center", target_id: "template" }, req);
    return sendBuffer(res, createTemplateBuffer(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", TEMPLATE_FILENAME);
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/preflight") {
    return sendJson(res, safeDataPreflight());
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/preflight/details") {
    return sendJson(res, safeDataPreflight({ sampleLimit: 1000 }));
  }

  const preflightRecordMatch = url.pathname.match(/^\/api\/data-center\/preflight\/issues\/([A-Z0-9_-]+)\/records\/(\d+)$/i);
  if (preflightRecordMatch && req.method === "GET") {
    const result = safeDataPreflight({ sampleLimit: 1000 });
    const issue = (result.issues || []).find((item) => item.code === preflightRecordMatch[1].toUpperCase());
    const record = issue?.records?.find((item) => Number(item.record_id) === Number(preflightRecordMatch[2]));
    if (!issue || !record) return sendError(res, 404, "未找到该数据完整性问题记录，请重新检查");
    return sendJson(res, {
      checked_at_utc: result.checked_at_utc,
      issue: { code: issue.code, label: issue.label, count: issue.count },
      record,
    });
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/preflight.csv") {
    return sendCsv(res, dataPreflightCsvRows(safeDataPreflight({ sampleLimit: 1000 })), `数据完整性问题_${exportTimestamp()}.csv`);
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/baidu/status") {
    const settings = loadFullBackupSettings(dbPath);
    const remote = baiduBackupManager().configurationStatus();
    return sendJson(res, { ...remote, redirect_uri: remote.redirect_uri || baiduCallbackUrl(req), remote_directory: settings.remote_directory });
  }

  const cleanupJobMatch = url.pathname.match(/^\/api\/data-center\/cleanup\/preview\/([a-f0-9]{32})$/);
  if ((req.method === "POST" && ["/api/data-center/cleanup/preview/start", "/api/data-center/cleanup/preview"].includes(url.pathname)) || (req.method === "GET" && cleanupJobMatch)) {
    if (!isSuperRole(user.role)) return sendError(res, 403, "仅老板可以清理多余备份文件");
    if (!backupCleanupJobs) backupCleanupJobs = new CleanupPreviewJobs({ cleanup: backupCleanupService() });
    try {
      const result = req.method === "GET" ? backupCleanupJobs.get(user.id, cleanupJobMatch[1]) : backupCleanupJobs.start(user.id);
      if (!result) return sendError(res, 404, "扫描任务不存在或已过期");
      if (req.method === "POST") writeOperationLog(user, { operation_type: "扫描多余备份文件", operation_content: "已提交后台清理预览任务", target_type: "backup_cleanup", details: { job_id: result.job_id, status: result.status } }, req);
      return sendJson(res, result, req.method === "POST" ? 202 : 200);
    } catch { return sendError(res, 409, "已有扫描正在运行，请稍后重试"); }
  }

  if (req.method === "POST" && url.pathname === "/api/data-center/cleanup/execute") {
    if (!isSuperRole(user.role)) return sendError(res, 403, "仅老板可以清理多余备份文件");
    const body = await readBody(req);
    try {
      const result = await backupCleanupService().execute(user.id, body.preview_id, body.confirmed === true);
      const summary = { scanned_files: result.scanned_files, deleted_files: result.deleted_files, failed_files: result.failed_files, local_bytes: result.local_bytes, remote_bytes: result.remote_bytes, orphan_files: result.orphan_files, backup_ids: result.results.map(row => row.backup_id).filter(Boolean), ok: result.ok };
      writeOperationLog(user, { operation_type: "清理多余备份文件", operation_content: `删除${result.deleted_files}个文件，失败${result.failed_files}个`, target_type: "backup_cleanup", result_status: !result.ok ? "failure" : "success", details: summary }, req);
      return sendJson(res, result);
    } catch (error) {
      return sendJson(res, { error: "清理未完成，请重新扫描或稍后重试", code: /^[A-Z0-9_]+$/.test(error.code || "") ? error.code : "CLEANUP_FAILED" }, 409);
    }
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/files/local-excel") {
    try {
      const service = backupService();
      const result = await listManagedLocalExcel({ dataDir, records: service.listForFileBrowser() });
      return sendJson(res, result);
    } catch (error) {
      return sendJson(res, {
        error: error.message || "本地 Excel 文件列表读取失败",
        code: String(error.code || "MANAGED_FILE_LIST_FAILED").slice(0, 100),
      }, error instanceof ManagedFileBrowserError ? 400 : 500);
    }
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/files/local-excel/download") {
    try {
      const file = await resolveManagedLocalExcel(dataDir, url.searchParams.get("path") || "");
      writeOperationLog(user, {
        operation_type: "下载本地托管Excel",
        operation_content: `下载 ${file.filename}`,
        target_type: "managed_excel_file",
        target_id: file.relative_path,
        details: { relative_path: file.relative_path },
      }, req);
      return sendFileDownload(res, file.absolute_path, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", file.filename);
    } catch (error) {
      return sendJson(res, {
        error: error.message || "本地 Excel 文件下载失败",
        code: String(error.code || "MANAGED_FILE_DOWNLOAD_FAILED").slice(0, 100),
      }, error.code === "MANAGED_FILE_NOT_FOUND" ? 404 : 400);
    }
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/files/baidu-excel") {
    try {
      const settings = loadFullBackupSettings(dbPath);
      const result = await baiduBackupManager().listManagedExcel(settings.remote_directory, {
        cursor: url.searchParams.get("cursor") || "",
        limit: Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 100)),
      });
      const records = backupService().listForFileBrowser();
      const root = safeRemotePath(settings.remote_directory);
      const items = result.items.map((item) => {
        const remotePath = `${root}/${item.relative_path}`;
        const record = records.find((candidate) => candidate.remote_path === remotePath) || null;
        return {
          ...item,
          remote_file_status: record ? "recorded" : "orphan",
          backup_record: record ? {
            id: Number(record.id),
            status: String(record.remote_status || record.status || ""),
            backup_time: String(record.backup_time || ""),
            created_by_label: String(record.created_by_label || ""),
          } : null,
        };
      });
      return sendJson(res, { ...result, items });
    } catch (error) {
      return sendJson(res, {
        error: error.message || "百度 Excel 文件列表读取失败",
        code: String(error.code || "BAIDU_FILE_LIST_FAILED").slice(0, 100),
      }, ["BAIDU_NOT_CONFIGURED", "BAIDU_AUTHORIZATION_REQUIRED", "BAIDU_AUTHORIZATION_EXPIRED"].includes(error.code) ? 409 : 400);
    }
  }

  if (req.method === "GET" && url.pathname === "/api/data-center") {
    cleanupPendingDataImports();
    const service = backupService();
    const remote = baiduBackupManager().configurationStatus();
    const settings = loadFullBackupSettings(dbPath);
    const baiduSchedule = remoteDueState(dbPath, settings, new Date(), remote);
    const page = service.listPage(url.searchParams.get("page"), url.searchParams.get("page_size"));
    return sendJson(res, {
      ...page,
      records: page.records.map(row => dataCenterBackupDto(row, user)),
      settings: { ...settings, managed_directory: "backups/full-excel", local_storage_status: service.rootStatus().status, remote_status: remote.status },
      baidu: { ...remote, redirect_uri: remote.redirect_uri || baiduCallbackUrl(req), remote_directory: settings.remote_directory },
      baidu_schedule: baiduSchedule,
      preflight: safeDataPreflight(),
      maintenance: dataImportMaintenance,
    });
  }

  if (req.method === "POST" && url.pathname === "/api/data-center/backups/batch-download") {
    try {
      const body = await readBody(req);
      if (Object.keys(body).some(key => key !== "backup_ids")) return sendJson(res, { error: "只接受备份 ID 列表", code: "BACKUP_SELECTION_INVALID" }, 400);
      const result = await backupDownloads().prepare(body.backup_ids, { userId: user.id, allowRemote: isSuperRole(user.role) });
      writeOperationLog(user, { operation_type: "准备批量下载备份", operation_content: `已准备 ${result.summary.ready} 份，失败 ${result.summary.failed} 份`, target_type: "backup", target_id: "batch_download", details: { summary: result.summary, results: result.results.map(item => ({ backup_id: item.backup_id, status: item.status, source: item.source, code: item.code || "" })) } }, req);
      return sendJson(res, result);
    } catch (error) {
      writeOperationLog(user, { operation_type: "准备批量下载备份", operation_content: "备份下载准备未完成", target_type: "backup", target_id: "batch_download", result_status: "failure", details: { code: error.code || "BACKUP_DOWNLOAD_FAILED" } }, req);
      return sendJson(res, { error: error.status ? error.message : "下载准备失败，请稍后重试", code: error.code || "BACKUP_DOWNLOAD_FAILED" }, error.status || 400);
    }
  }

  if (req.method === "GET" && /^\/api\/data-center\/backups\/batch-download\/[a-f0-9-]{36}$/.test(url.pathname)) {
    const token = url.pathname.split("/").pop(); const manager = backupDownloads(); let artifact;
    try {
      artifact = manager.claim(token, { userId: user.id, allowRemote: isSuperRole(user.role) });
      const stream = sendFileDownload(res, artifact.path, artifact.contentType, artifact.filename);
      stream.once("close", () => manager.remove(token));
      res.once("close", () => {
        stream.destroy();
        writeOperationLog(user, { operation_type: "批量下载备份", operation_content: res.writableFinished ? "备份文件已传输" : "备份下载中断", target_type: "backup", target_id: "batch_download", result_status: res.writableFinished ? "success" : "failure", details: { backup_ids: artifact.backupIds, completed: res.writableFinished } }, req);
      });
      return;
    } catch (error) {
      if (artifact) manager.remove(token);
      if (res.headersSent) return res.destroy();
      return sendJson(res, { error: error.status ? error.message : "文件无法下载", code: error.code || "BACKUP_DOWNLOAD_FAILED" }, error.status || 400);
    }
  }

  if (req.method === "PUT" && url.pathname === "/api/data-center/settings") {
    try {
      const body = validateBackupSettingsPatch(await readBody(req), "local");
      const settings = saveFullBackupSettings(dbPath, body);
      writeOperationLog(user, { operation_type: "修改服务器备份设置", operation_content: `本地自动备份${settings.enabled ? "已启用" : "已关闭"}，时间 ${settings.time} ${settings.timezone}`, target_type: "data_center", target_id: "local_backup_settings", details: { enabled: settings.enabled, time: settings.time, timezone: settings.timezone, daily_retention: settings.daily_retention, monthly_retention: settings.monthly_retention, manual_retention: settings.manual_retention, total_retention: settings.total_retention, retry_count: settings.retry_count, operation_logs_included: settings.local_include_operation_logs } }, req);
      return sendJson(res, { ok: true, settings });
    } catch (error) { return sendJson(res, { error: error.message || "本地备份设置无效", code: error.code || "BACKUP_SETTINGS_INVALID" }, 400); }
  }

  if (req.method === "GET" && url.pathname === "/api/data-center/baidu/schedule") {
    const settings = loadFullBackupSettings(dbPath);
    const remote = baiduBackupManager().configurationStatus();
    return sendJson(res, { enabled: settings.remote_enabled, frequency: settings.remote_frequency, state: remoteDueState(dbPath, settings, new Date(), remote) });
  }

  if (req.method === "PUT" && url.pathname === "/api/data-center/baidu/settings") {
    try {
      const body = validateBackupSettingsPatch(await readBody(req), "remote"); const remote = baiduBackupManager().configurationStatus(); const current = loadFullBackupSettings(dbPath);
      const merged = { ...current, ...body };
      if (merged.remote_enabled && remote.missing_items.length) return sendJson(res, { error: `尚缺少：${remote.missing_items.join("、")}`, code: "BAIDU_CONFIGURATION_INCOMPLETE", baidu: remote }, 400);
      if (merged.remote_enabled && !remote.authorized) return sendJson(res, { error: "请先完成百度网盘授权并测试连接", code: "BAIDU_AUTHORIZATION_REQUIRED", baidu: remote }, 400);
      if (merged.remote_enabled && !remote.test_passed) return sendJson(res, { error: "请先完成百度网盘明文文件与 SHA-256 校验测试", code: "BAIDU_CONNECTION_TEST_REQUIRED", baidu: remote }, 400);
      if (merged.remote_enabled && !merged.remote_plaintext_acknowledged) return sendJson(res, { error: "启用前必须确认百度网盘将保存未加密的完整 Excel 备份", code: "BAIDU_PLAINTEXT_RISK_ACK_REQUIRED" }, 400);
      const settings = saveFullBackupSettings(dbPath, body);
      writeOperationLog(user, { operation_type: "修改百度备份设置", operation_content: `百度自动备份${settings.remote_enabled ? "已启用" : "已关闭"}，频率 ${settings.remote_frequency}`, target_type: "data_center", target_id: "baidu_backup_settings", details: { remote_enabled: settings.remote_enabled, remote_frequency: settings.remote_frequency, remote_time: settings.remote_time, remote_weekday: settings.remote_weekday, remote_monthday: settings.remote_monthday, remote_retention: settings.remote_retention, remote_retry_count: settings.remote_retry_count, operation_logs_included: settings.remote_include_operation_logs } }, req);
      return sendJson(res, { ok: true, settings });
    } catch (error) { writeOperationLog(user, { operation_type: "修改百度备份设置", operation_content: "百度备份设置保存失败", target_type: "data_center", target_id: "baidu_backup_settings", result_status: "failure", details: { code: error.code || "BACKUP_SETTINGS_INVALID" } }, req); return sendJson(res, { error: error.message || "百度备份设置无效", code: error.code || "BACKUP_SETTINGS_INVALID" }, 400); }
  }

  if (req.method === "POST" && url.pathname === "/api/data-center/backups") {
    try {
      const settings = loadFullBackupSettings(dbPath);
      const { result } = await runDataRequest(user, "local-backup", { includeOperationLogs: settings.local_include_operation_logs });
      writeOperationLog(user, { operation_type: "创建全量数据备份", operation_content: `服务器备份成功：${result.record.filename}`, target_type: "backup_records", target_id: String(result.record.id), details: { id: result.record.id, backup_format: result.record.backup_format, sha256: result.record.sha256 } }, req);
      const current = dataRequestUser(req, url, user);
      if (!current) return sendError(res, 403, "登录状态或备份权限已变化");
      return sendJson(res, { ...result, record: dataCenterBackupDto(result.record, current), records: backupService().list().map(row => dataCenterBackupDto(row, current)) }, 201);
    } catch (error) {
      writeOperationLog(user, { operation_type: "创建全量数据备份", operation_content: "服务器备份失败", target_type: "backup_records", target_id: "manual", result_status: "failure", details: { code: error.code || "BACKUP_FAILED" } }, req);
      return sendDataPreflightFailure(res, error, error.message || "备份失败", ["BACKUP_ALREADY_RUNNING", "JOB_BUSY"].includes(error.code) ? 409 : 500);
    }
  }

  if (req.method === "POST" && url.pathname === "/api/data-center/baidu/backups") {
    try {
      const settings = loadFullBackupSettings(dbPath); const manager = baiduBackupManager(); const status = manager.configurationStatus();
      if (!status.authorized || !status.test_passed || !settings.remote_plaintext_acknowledged) throw Object.assign(new Error("请先完成百度配置、授权、连接测试和风险确认"), { code: "BAIDU_BACKUP_NOT_READY" });
      const queued = backupService().queueRemoteManual({ createdByUserId: user.id, includeOperationLogs: settings.remote_include_operation_logs });
      if (queued.created) startRemoteManualBackupWorker(queued.record.id);
      const record = dataCenterBackupDto(backupService().list(500).find((item) => Number(item.id) === Number(queued.record.id)) || queued.record, user);
      writeOperationLog(user, { operation_type: "立即百度网盘备份", operation_content: queued.created ? `百度备份任务已入队：${record.id}` : `复用进行中的百度备份任务：${record.id}`, target_type: "backup_records", target_id: String(record.id), details: { job_status: record.job_status, duplicate_request: !queued.created, operation_logs_included: record.operation_logs_included } }, req);
      return sendJson(res, { ok: true, accepted: true, duplicate: !queued.created, backup_id: record.id, job_id: record.id, status: record.job_status || "queued", record }, 202);
    } catch (error) { writeOperationLog(user, { operation_type: "立即百度网盘备份", operation_content: "百度备份失败", target_type: "backup_records", target_id: "manual", result_status: "failure", details: { code: error.code || "BAIDU_BACKUP_FAILED" } }, req); return sendDataPreflightFailure(res, error, error.message || "百度备份失败", 400); }
  }

  const dataBackupJob = url.pathname.match(/^\/api\/data-center\/backups\/(\d+)\/job$/);
  if (req.method === "GET" && dataBackupJob) {
    const service = backupService(); const database = service.database(); let row;
    try { row = service.record(database, Number(dataBackupJob[1])); } finally { database.close(); }
    if (!row) return sendError(res, 404, "备份任务不存在");
    const record = dataCenterBackupDto(service.dto(row), user);
    return sendJson(res, { ok: true, job_id: record.id, backup_id: record.id, status: record.job_status || record.status, terminal: ["success", "partial_failed", "failed"].includes(record.job_status), record });
  }

  const dataBackupVerify = url.pathname.match(/^\/api\/data-center\/backups\/(\d+)\/verify$/);
  if (req.method === "POST" && dataBackupVerify) {
    try {
      const { result: record } = await runDataRequest(user, "verify-backup", { backupId: Number(dataBackupVerify[1]) });
      writeOperationLog(user, { operation_type: "验证全量数据备份", operation_content: `验证成功：${record.filename}`, target_type: "backup_records", target_id: String(record.id) }, req);
      const current = dataRequestUser(req, url, user);
      if (!current) return sendError(res, 403, "登录状态或备份权限已变化");
      return sendJson(res, { ok: true, record: dataCenterBackupDto(record, current) });
    } catch (error) { return sendError(res, error.code === "JOB_BUSY" ? 409 : 400, error.message || "验证失败"); }
  }
  const dataBackupMetadata = url.pathname.match(/^\/api\/data-center\/backups\/(\d+)$/);
  if (req.method === "PATCH" && dataBackupMetadata) {
    const body = await readBody(req); const record = backupService().updateMetadata(Number(dataBackupMetadata[1]), { note: body.note, pinned: body.pinned });
    writeOperationLog(user, { operation_type: "修改备份备注", operation_content: `更新备份 ${record.id} 的备注或固定状态`, target_type: "backup_records", target_id: String(record.id) }, req); return sendJson(res, { ok: true, record: dataCenterBackupDto(record, user) });
  }
  const dataBackupDownload = url.pathname.match(/^\/api\/data-center\/backups\/(\d+)\/download$/);
  if (req.method === "GET" && dataBackupDownload) {
    try { const service = backupService(); const database = service.database(); let row; try { row = service.record(database, Number(dataBackupDownload[1])); } finally { database.close(); } if (!row) return sendError(res, 404, "备份记录不存在"); const filename = service.managedPath(row); writeOperationLog(user, { operation_type: "下载全量数据备份", operation_content: `下载备份 ${row.id}`, target_type: "backup_records", target_id: String(row.id) }, req); return sendFileDownload(res, filename, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", row.filename); }
    catch (error) { return sendError(res, 400, error.message || "下载失败"); }
  }

  const dataBackupRemoteRetry = url.pathname.match(/^\/api\/data-center\/backups\/(\d+)\/remote-retry$/);
  if (req.method === "POST" && dataBackupRemoteRetry) {
    if (!isSuperRole(user.role)) return sendError(res, 403, "只有老板可以重试百度网盘上传");
    try { const settings = loadFullBackupSettings(dbPath); if (!baiduBackupManager().configured()) throw Object.assign(new Error("百度网盘配置尚未完成"), { code: "BAIDU_CONFIGURATION_INCOMPLETE" }); const record = await backupService().retryRemote(Number(dataBackupRemoteRetry[1]), settings.remote_directory); writeOperationLog(user, { operation_type: "重试百度网盘备份", operation_content: `备份 ${record.id} 远端上传成功`, target_type: "backup_records", target_id: String(record.id) }, req); return sendJson(res, { ok: true, record: dataCenterBackupDto(record, user) }); }
    catch (error) { return sendError(res, 400, error.message || "百度网盘上传失败"); }
  }

  const dataBackupRemoteDownload = url.pathname.match(/^\/api\/data-center\/backups\/(\d+)\/remote-download$/);
  if (req.method === "GET" && dataBackupRemoteDownload) {
    if (!isSuperRole(user.role)) return sendError(res, 403, "只有老板可以下载远端完整备份");
    const backupId = Number(dataBackupRemoteDownload[1]);
    try {
      const service = backupService(); const database = service.database(); let row;
      try { row = service.record(database, backupId); } finally { database.close(); }
      if (!row) return sendError(res, 404, "备份记录不存在");
      const downloaded = await baiduBackupManager().downloadVerified(service.dto(row));
      service.markRemoteIntegrity(backupId, "verified");
      writeOperationLog(user, { operation_type: "下载百度网盘完整备份", operation_content: `远端 Excel 与 SHA-256 校验通过：备份 ${row.id}`, target_type: "backup_records", target_id: String(row.id) }, req);
      return sendBuffer(res, downloaded.excel, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", row.filename || path.posix.basename(row.remote_path));
    } catch (error) {
      if (error.code !== "BACKUP_NOT_FOUND") try { backupService().markRemoteIntegrity(backupId, "failed", error.code); } catch {}
      return sendJson(res, { error: error.message || "远端备份下载或校验失败", code: String(error.code || "BAIDU_FILE_DOWNLOAD_FAILED").slice(0, 100) }, 400);
    }
  }

  if (req.method === "POST" && url.pathname === "/api/data-center/backups/batch-delete") {
    if (!isSuperRole(user.role)) return sendError(res, 403, "仅老板可以批量删除完整备份");
    const body = await readBody(req);
    const rawIds = Array.isArray(body.backup_ids) ? body.backup_ids : [];
    if (!rawIds.length) {
      return sendJson(res, { error: "backup_ids 至少需要一条记录", code: "BACKUP_BATCH_EMPTY", results: [] }, 400);
    }
    if (rawIds.length > 100) {
      return sendJson(res, { error: "单次最多处理100条备份记录", code: "BACKUP_BATCH_LIMIT", results: [] }, 400);
    }
    const seenIds = new Set();
    const validIds = [];
    const results = [];
    rawIds.forEach((rawId, inputIndex) => {
      const id = Number(rawId);
      if (!Number.isInteger(id) || id <= 0) {
        results.push({
          backup_id: null,
          input_index: inputIndex,
          status: "invalid",
          code: "INVALID_BACKUP_ID",
          reason: "备份ID必须是正整数",
          cleanup: {},
        });
        return;
      }
      if (seenIds.has(id)) return;
      seenIds.add(id);
      validIds.push(id);
    });
    const service = backupService();
    const protectedCodes = new Set(["BACKUP_PINNED", "BACKUP_BUSY", "BACKUP_LAST_VALID", "BACKUP_ALREADY_RUNNING", "BACKUP_PATH_UNMANAGED"]);
    for (const backupId of validIds) {
      let before = null;
      const database = service.database();
      try { before = service.record(database, backupId); } finally { database.close(); }
      const safeRecord = before ? service.dto(before) : null;
      if (!before) {
        results.push({
          backup_id: backupId,
          filename: "",
          backup_time: "",
          created_by_label: "",
          status: "failed",
          code: "BACKUP_NOT_FOUND",
          reason: "备份记录不存在",
          cleanup: {},
        });
        continue;
      }
      try {
        const deleted = await service.deleteBackup(backupId, { remoteDeleter: (record) => baiduBackupManager().delete(record) });
        results.push({
          backup_id: backupId,
          filename: safeRecord.filename || "",
          backup_time: safeRecord.backup_time || "",
          created_by_label: safeRecord.created_by_label || "",
          status: deleted.deleted ? "deleted" : "failed",
          code: deleted.deleted ? "" : "BACKUP_DELETE_PARTIAL",
          reason: deleted.deleted ? "" : "备份组件删除未完成，记录已保留",
          cleanup: deleted.cleanup || {},
        });
      } catch (error) {
        const code = String(error.code || "BACKUP_DELETE_FAILED").slice(0, 100);
        results.push({
          backup_id: backupId,
          filename: safeRecord.filename || "",
          backup_time: safeRecord.backup_time || "",
          created_by_label: safeRecord.created_by_label || "",
          status: protectedCodes.has(code) ? "protected" : "failed",
          code,
          reason: protectedCodes.has(code) || code === "BACKUP_NOT_FOUND" ? (error.message || "备份受安全规则保护") : "删除备份失败",
          cleanup: {},
        });
      }
    }
    const deletedCount = results.filter((item) => item.status === "deleted").length;
    const protectedCount = results.filter((item) => item.status === "protected").length;
    const failedCount = results.length - deletedCount - protectedCount;
    const response = {
      ok: failedCount === 0 && protectedCount === 0,
      selected_count: results.length,
      deleted_count: deletedCount,
      failed_count: failedCount,
      protected_count: protectedCount,
      results,
    };
    const safeLogResults = results.map((item) => ({
      backup_id: item.backup_id,
      status: item.status,
      code: item.code,
      cleanup: item.cleanup,
    }));
    writeOperationLog(user, {
      operation_type: "批量删除全量数据备份",
      operation_content: `选择 ${response.selected_count} 条，删除 ${deletedCount} 条，失败 ${failedCount} 条，受保护 ${protectedCount} 条；ID摘要 ${validIds.slice(0, 20).join(",")}${validIds.length > 20 ? ` 等${validIds.length}条` : ""}`,
      target_type: "backup_records",
      target_id: validIds.slice(0, 100).join(","),
      result_status: failedCount || protectedCount ? "failure" : "success",
      details: {
        selected_count: response.selected_count,
        deleted_count: deletedCount,
        failed_count: failedCount,
        protected_count: protectedCount,
        results: safeLogResults,
      },
    }, req);
    return sendJson(res, response);
  }

  const dataBackupDelete = url.pathname.match(/^\/api\/data-center\/backups\/(\d+)$/);
  if (req.method === "DELETE" && dataBackupDelete) {
    if (!isSuperRole(user.role)) return sendError(res, 403, "仅老板可以删除完整备份");
    const backupId = Number(dataBackupDelete[1]);
    try {
      const service = backupService(); const database = service.database(); let before;
      try { before = service.record(database, backupId); } finally { database.close(); }
      if (!before) return sendError(res, 404, "备份记录不存在");
      const result = await service.deleteBackup(backupId, { remoteDeleter: (record) => baiduBackupManager().delete(record) });
      const cleanup = result.cleanup || {};
      writeOperationLog(user, {
        operation_type: "删除全量数据备份",
        operation_content: `${before.filename || `备份 ${backupId}`}：本地 Excel ${cleanup.local_excel}，本地 SHA-256 ${cleanup.local_checksum}，百度 Excel ${cleanup.remote_excel}，百度 SHA-256 ${cleanup.remote_checksum}`,
        target_type: "backup_records",
        target_id: String(backupId),
        result_status: result.deleted ? "success" : "failure",
        details: { backup_id: backupId, filename: before.filename || "", deleted: Boolean(result.deleted), cleanup },
      }, req);
      return sendJson(res, result.deleted ? result : { ...result, error: "备份组件删除未完成，请根据逐组件状态重试" }, result.deleted ? 200 : 409);
    } catch (error) {
      writeOperationLog(user, { operation_type: "删除全量数据备份", operation_content: `备份 ${backupId} 删除失败`, target_type: "backup_records", target_id: String(backupId), result_status: "failure", details: { backup_id: backupId, code: error.code || "BACKUP_DELETE_FAILED" } }, req);
      return sendJson(res, { error: error.message || "删除备份失败", code: String(error.code || "BACKUP_DELETE_FAILED").slice(0, 100) }, error.code === "BACKUP_NOT_FOUND" ? 404 : 400);
    }
  }

  if (req.method === "POST" && url.pathname === "/api/data-center/baidu/authorize") {
    if (!canManageDataCenter(user)) return sendError(res, 403, "当前账号不能连接百度网盘");
    try { return sendJson(res, baiduBackupManager().beginAuthorization()); } catch (error) { return sendError(res, 400, error.message || "百度网盘未配置"); }
  }
  if (req.method === "POST" && url.pathname === "/api/data-center/baidu/test") {
    if (!canManageDataCenter(user)) return sendError(res, 403, "当前账号不能测试百度网盘");
    const body = await readBody(req);
    try {
      if (Object.hasOwn(body, "remote_directory")) safeRemotePath(body.remote_directory);
      const result = await baiduBackupManager().testConnection(body.remote_directory || loadFullBackupSettings(dbPath).remote_directory);
      writeOperationLog(user, { operation_type: "测试百度网盘连接", operation_content: result.cleanup_ok ? "连接、完整性与测试文件清理均通过" : "连接及完整性通过，测试文件清理不完整", target_type: "data_center", target_id: "baidu", details: { code: result.warning_code || "SUCCESS", cleanup_ok: result.cleanup_ok } }, req);
      return sendJson(res, result);
    } catch (error) {
      const safe = safeBaiduTestFailure(error); writeOperationLog(user, { operation_type: "测试百度网盘连接", operation_content: `连接测试失败：${safe.stage}`, target_type: "data_center", target_id: "baidu", result_status: "failure", details: { code: safe.code, stage: safe.stage, provider_code: safe.provider_code, http_status: safe.http_status, cleanup_complete: Boolean(safe.cleanup?.complete) } }, req);
      return sendJson(res, safe, 400);
    }
  }
  if (req.method === "POST" && url.pathname === "/api/data-center/baidu/disconnect") {
    if (!isSuperRole(user.role)) return sendError(res, 403, "只有老板可以解除百度授权");
    const result = baiduBackupManager().disconnect(); writeOperationLog(user, { operation_type: "解除百度网盘授权", operation_content: "已删除本地受保护的百度授权凭据", target_type: "data_center", target_id: "baidu" }, req); return sendJson(res, result);
  }

  if (req.method === "PUT" && url.pathname === "/api/data-center/baidu/config") {
    if (!canManageDataCenter(user)) return sendError(res, 403, "当前账号不能保存百度配置");
    const body = await readBody(req);
    try {
      const status = baiduBackupManager().saveConfiguration({ appKey: body.app_key, appSecret: body.app_secret, redirectUri: baiduCallbackUrl(req) });
      writeOperationLog(user, { operation_type: "保存百度网盘配置", operation_content: "百度应用已配置，需继续授权并完成明文文件与 SHA-256 测试", target_type: "data_center", target_id: "baidu" }, req);
      return sendJson(res, { ok: true, status: { ...status, redirect_uri: baiduCallbackUrl(req) } });
    } catch (error) { writeOperationLog(user, { operation_type: "保存百度网盘配置", operation_content: "百度应用配置保存失败", target_type: "data_center", target_id: "baidu", result_status: "failure", details: { code: error.code || "BAIDU_CONFIGURATION_INVALID" } }, req); return sendJson(res, { error: error.message || "百度配置保存失败", code: error.code || "BAIDU_CONFIGURATION_INVALID" }, 400); }
  }

  if (req.method === "DELETE" && url.pathname === "/api/data-center/baidu/config") {
    if (!isSuperRole(user.role)) return sendError(res, 403, "只有老板可以清除百度配置");
    const body = await readBody(req); const account = get("SELECT password_hash FROM users WHERE id=?", [user.id]);
    if (!account || !verifyPassword(body.password, account.password_hash)) return sendError(res, 401, "当前密码不正确");
    if (text(body.confirmation) !== "清除百度配置") return sendError(res, 400, "请输入确认文字：清除百度配置");
    const status = baiduBackupManager().clearConfiguration();
    saveFullBackupSettings(dbPath, { ...loadFullBackupSettings(dbPath), remote_enabled: false });
    writeOperationLog(user, { operation_type: "清除百度网盘配置", operation_content: "百度配置和本地授权已清除", target_type: "data_center", target_id: "baidu" }, req);
    return sendJson(res, { ok: true, status: { ...status, redirect_uri: baiduCallbackUrl(req) } });
  }

  if (req.method === "POST" && url.pathname === "/api/data-center/import/preview") {
    cleanupPendingDataImports(); const body = await readRawBody(req); const parts = parseMultipart(req, body); const file = parts.file;
    if (!file?.content?.length || !/\.xlsx$/i.test(file.filename || "")) return sendError(res, 400, "必须上传xlsx文件");
    try {
      const preview = previewImport(file.content, { appVersion: APP_VERSION }); const uploadDir = path.join(dataDir, "uploads", "data-center"); fs.mkdirSync(uploadDir, { recursive: true, mode: 0o700 }); const uploadId = crypto.randomUUID(); const uploadPath = path.join(uploadDir, `${uploadId}.xlsx`); fs.writeFileSync(uploadPath, file.content, { flag: "wx", mode: 0o600 }); pendingDataImports.set(uploadId, { path: uploadPath, user_id: user.id, created_at: Date.now(), preview }); return sendJson(res, { ...preview, upload_id: uploadId });
    } catch (error) { return sendError(res, 400, error.message || "Excel验证失败"); }
  }

  if (req.method === "POST" && url.pathname === "/api/data-center/import/execute") {
    const body = await readBody(req); const pending = pendingDataImports.get(text(body.upload_id)); const mode = text(body.mode);
    if (!pending || pending.user_id !== user.id) return sendError(res, 404, "上传文件已失效");
    const expected = mode === "overwrite" ? "覆盖导入" : "初始化导入";
    const account = get("SELECT password_hash FROM users WHERE id=?", [user.id]);
    if (!account || !verifyPassword(body.password, account.password_hash)) return sendError(res, 401, "密码验证失败");
    if (text(body.confirmation) !== expected) return sendError(res, 400, `请输入确认文字：${expected}`);
    if (dataImportMaintenance) return sendError(res, 409, "系统正在执行数据导入");
    dataImportMaintenance = true; let importLock = "";
    try {
      const service = backupService(); let before = null;
      if (mode === "overwrite") before = await service.create({ trigger: "pre_restore", retentionClass: "pre_restore", createdByUserId: user.id });
      importLock = service.acquireLock();
      const result = importFullExcel({ dbPath, inputPath: pending.path, mode, preBackupSatisfied: !!before, appVersion: APP_VERSION });
      writeOperationLog(user, { operation_type: mode === "overwrite" ? "覆盖导入全量数据" : "初始化导入全量数据", operation_content: `全量数据导入成功，模式 ${mode}`, target_type: "data_center", target_id: mode, details: { counts: result.preview_counts, pre_backup_id: before?.record?.id || null } }, req);
      sessions.clear(); pendingSalaryImports.clear(); clearSessionCookie(res); return sendJson(res, { ...result, pre_backup: before?.record || result.pre_backup, sessions_cleared: true });
    } catch (error) {
      writeOperationLog(user, { operation_type: "导入全量数据", operation_content: "全量数据导入失败并回滚", target_type: "data_center", target_id: mode, result_status: "failure", details: { code: error.code || "FULL_EXCEL_IMPORT_FAILED" } }, req); return sendError(res, 400, error.message || "导入失败");
    } finally { if (importLock) backupService().releaseLock(importLock); dataImportMaintenance = false; try { fs.rmSync(pending.path, { force: true }); } catch {} pendingDataImports.delete(text(body.upload_id)); }
  }

  if (req.method === "GET" && url.pathname === "/api/backups") {
    const records = backupRecords();
    if (url.searchParams.get("log") === "1") {
      writeOperationLog(user, {
        operation_type: "查看备份记录",
        operation_content: `查看历史备份 ${records.length} 条`,
        target_type: "backup_records",
        target_id: "list",
        details: { count: records.length },
      }, req);
    }
    return sendJson(res, { settings: { enabled: false, legacy: true }, records, auto_check: { checked: false, reason: "legacy_scheduler_retired" } });
  }

  const backupDownloadMatch = url.pathname.match(/^\/api\/backups\/(\d+)\/download$/);
  if (req.method === "GET" && backupDownloadMatch) {
    const result = backupRecordForDownload(Number(backupDownloadMatch[1]));
    if (result.error) return sendError(res, result.status || 400, result.error);
    writeOperationLog(user, {
      operation_type: "下载备份文件",
      operation_content: backupOperationText(result.row),
      target_type: "backup_records",
      target_id: String(result.row.id || backupDownloadMatch[1]),
      details: backupRecordDto(result.row),
    }, req);
    return sendBuffer(res, fs.readFileSync(result.filePath), "application/zip", result.row.filename || path.basename(result.filePath));
  }

  if (req.method === "GET" && url.pathname === "/api/export/teacher-salary.xlsx") {
    const monthKey = resolveMonthKey(url);
    const filename = `teacher-salary-${monthKey}.xlsx`;
    const buffer = xlsxBuffer("薪资汇总", teacherSalaryRows(monthKey));
    writeOperationLog(user, { operation_type: "导出教师薪资", operation_content: `导出月份 ${monthKey}，文件 ${filename}`, target_type: "teacher_salary", target_id: monthKey, details: { month_key: monthKey, filename, file_size: buffer.length } }, req);
    return sendBuffer(
      res,
      buffer,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      filename,
    );
  }

  if (req.method === "GET" && url.pathname === "/api/export/student-statement.xlsx") {
    const monthKey = resolveMonthKey(url);
    const studentName = text(url.searchParams.get("student"));
    if (!studentName) return sendError(res, 400, "student is required");
    const range = studentStatementRangeFromUrl(url);
    if (!range) return sendError(res, 400, "start/end must be YYYY-MM-DD and start must be before end");
    const rows = studentStatementRows(monthKey, studentName, range);
    if (!rows) return sendError(res, 404, "student statement not found");
    const filename = `student-statement-${studentName}-${range.start}_${range.end}.xlsx`;
    const buffer = xlsxBuffer("学生账单", rows);
    writeOperationLog(user, { operation_type: "导出学生账单", operation_content: `${studentName} ${range.start} 至 ${range.end}，文件 ${filename}`, target_type: "student_statement", target_id: studentName, details: { student_name: studentName, month_key: monthKey, start: range.start, end: range.end, filename, file_size: buffer.length } }, req);
    return sendBuffer(
      res,
      buffer,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      filename,
    );
  }

  if (req.method === "GET" && url.pathname === "/api/opening-balances/template.xlsx") {
    return sendBuffer(
      res,
      xlsxBuffer("期初余额", openingBalanceTemplateRows()),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "期初余额导入模板.xlsx",
    );
  }

  if (req.method === "GET" && url.pathname === "/api/opening-balances/export.xlsx") {
    const filename = openingBalanceExportFilename();
    const rows = openingBalanceExportRows();
    const buffer = xlsxBuffer("期初余额", rows);
    writeOperationLog(user, { operation_type: "导出学生期初余额", operation_content: `导出 ${Math.max(0, rows.length - 1)} 条期初余额，文件 ${filename}`, target_type: "student_opening_balances", target_id: "xlsx", details: { count: Math.max(0, rows.length - 1), filename, file_size: buffer.length } }, req);
    return sendBuffer(
      res,
      buffer,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      filename,
    );
  }

  if (req.method === "POST" && url.pathname === "/api/opening-balances/import") {
    try {
      const result = await importOpeningBalancesFromUpload(req);
      recordAuditEvent(req, user, {
        action: "import",
        entity_type: "student_opening_balances",
        entity_id: "xlsx",
        before: null,
        after: {
          imported: result.imported,
          skipped: result.skipped,
          failed: result.failed,
          sheet_name: result.sheet_name,
        },
      });
      writeOperationLog(user, {
        operation_type: "导入学生期初余额",
        operation_content: `文件 ${result.filename || "期初余额.xlsx"}，成功 ${result.imported || 0} 条，跳过 ${result.skipped || 0} 条，失败 ${result.failed || 0} 条`,
        target_type: "student_opening_balances",
        target_id: "xlsx",
        details: { filename: result.filename || "", success: result.imported || 0, skipped: result.skipped || 0, failed: result.failed || 0 },
      }, req);
      return sendJson(res, result);
    } catch (error) {
      return sendError(res, 400, error.message || "导入期初余额失败");
    }
  }

  const studentStatementMatch = url.pathname.match(/^\/api\/student\/(.+)\/statement$/);
  if (studentStatementMatch && req.method === "GET") {
    const studentName = decodeURIComponent(studentStatementMatch[1]);
    const range = studentStatementRangeFromUrl(url);
    if (!range) return sendError(res, 400, "start/end must be YYYY-MM-DD and start must be before end");
    if (url.searchParams.get("refresh") === "1") clearDerivedCache("student statement refresh");
    const report = studentStatementData(studentName, range);
    if (!report) return sendJson(res, { student_name: studentName, range, summary: null, details: [], month_rows: [], recharges: [] });
    return sendJson(res, report);
  }

  if (req.method === "GET" && url.pathname === "/api/export/finance-summary.csv") {
    const range = financeRangeFromUrl(url);
    if (!range) return sendError(res, 400, "start/end must be YYYY-MM-DD and start must be before end");
    const summary = financeSummary(range);
    return sendCsv(res, financeCsvRows(summary), `经营概览_${summary.range.start}_至_${summary.range.end}.csv`);
  }

  if (req.method === "GET" && url.pathname === "/api/opening-balances") {
    const legacyMonthIgnored = url.searchParams.has("month_key") || url.searchParams.has("month");
    return sendJson(res, {
      scope: "global",
      opening_balances: openingBalanceRows(),
      ...(legacyMonthIgnored ? { deprecated_fields: ["month_key"], deprecation_notice: "期初余额已改为全局数据，月份参数已忽略" } : {}),
    });
  }
  if (req.method === "POST" && url.pathname === "/api/opening-balances") {
    const body = await readBody(req);
    const result = createOpeningBalance(body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "create", entity_type: "student_opening_balances", entity_id: String(result.id), before: null, after: result.row });
    writeOperationLog(user, { operation_type: "新增学生期初余额", operation_content: studentOperationText(result.row), target_type: "student_opening_balances", target_id: String(result.id) });
    return sendJson(res, {
      ...result,
      ...(Object.prototype.hasOwnProperty.call(body, "month_key") ? { deprecated_fields: ["month_key"], deprecation_notice: "期初余额月份字段已忽略且未写入" } : {}),
    }, 201);
  }
  if (req.method === "POST" && url.pathname === "/api/opening-balances/batch-delete") {
    const body = await readBody(req);
    const result = deleteOpeningBalancesBatch(body.ids);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, {
      action: "batch_delete",
      entity_type: "student_opening_balances",
      entity_id: "batch",
      before: result.rows,
      after: { deleted: result.deleted, missing: result.missing },
    });
    writeOperationLog(user, {
      operation_type: "批量删除期初余额",
      operation_content: `批量删除期初余额 ${result.deleted || 0} 条${result.missing?.length ? `，未找到 ${result.missing.length} 条` : ""}`,
      target_type: "student_opening_balances",
      target_id: result.rows.map((row) => row.id).join(","),
    });
    return sendJson(res, result);
  }
  const openingBalanceMatch = url.pathname.match(/^\/api\/opening-balances\/(\d+)$/);
  if (openingBalanceMatch && req.method === "PUT") {
    const id = Number(openingBalanceMatch[1]);
    const body = await readBody(req);
    const result = updateOpeningBalance(id, body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, {
      action: result.deleted ? "delete_zero" : "update",
      entity_type: "student_opening_balances",
      entity_id: String(id),
      before: result.before,
      after: result.deleted ? { deleted: true } : result.row,
    });
    writeOperationLog(user, { operation_type: result.deleted ? "删除学生期初余额" : "修改学生期初余额", operation_content: studentOperationText(result.row || result.before), target_type: "student_opening_balances", target_id: String(id) });
    return sendJson(res, {
      ...result,
      ...(Object.prototype.hasOwnProperty.call(body, "month_key") ? { deprecated_fields: ["month_key"], deprecation_notice: "期初余额月份字段已忽略且未写入" } : {}),
    });
  }
  if (openingBalanceMatch && req.method === "DELETE") {
    const id = Number(openingBalanceMatch[1]);
    const before = get("SELECT * FROM student_opening_balances WHERE id = ?", [id]);
    const result = auditedDelete(req, user, "student_opening_balances", "id", id, "student_opening_balances");
    writeOperationLog(user, { operation_type: "删除学生期初余额", operation_content: studentOperationText(before), target_type: "student_opening_balances", target_id: String(id) });
    return sendJson(res, { ok: true, deleted: (result.changes || 0) > 0 });
  }

  if (req.method === "POST" && url.pathname === "/api/settings") {
    const body = await readBody(req);
    if (Object.hasOwn(body, "custom_course_statuses")) {
      let values;
      try { values = typeof body.custom_course_statuses === "string" ? JSON.parse(body.custom_course_statuses) : body.custom_course_statuses; }
      catch { return sendError(res, 400, "课程状态配置必须是数组"); }
      if (!Array.isArray(values) || values.some(value => typeof value !== "string")) return sendError(res, 400, "课程状态配置必须是名称数组");
      const previous = jsonArraySetting("custom_course_statuses");
      if (values.some(value => CourseStatus.isLegacyUnpaid(value) && !previous.includes(value))) return sendError(res, 400, "未缴费属于历史财务标记，不能新增为课程状态");
      body.custom_course_statuses = JSON.stringify(values);
    }
    if (Object.prototype.hasOwnProperty.call(body, "custom_time_slots")) {
      const normalized = normalizeCustomTimeSlotSetting(body.custom_time_slots);
      if (normalized.error) return sendError(res, 400, normalized.error);
      body.custom_time_slots = normalized.serialized;
    }
    for (const key of ["custom_course_types_junior", "custom_course_types_senior"]) {
      if (!Object.hasOwn(body, key)) continue;
      let values;
      try { values = typeof body[key] === "string" ? JSON.parse(body[key]) : body[key]; } catch { return sendError(res, 400, "课程类型配置必须是数组"); }
      if (!Array.isArray(values) || values.length > 100 || values.some(value => typeof value !== "string" || !value.trim() || value.trim().length > 40)) return sendError(res, 400, "课程类型须为最多100个非空名称，每项不超过40字");
      body[key] = JSON.stringify([...new Set(values.map(value => value.trim()))]);
    }
    const changedKeys = Object.keys(body).filter((key) => key !== "month_key");
    const beforeSettings = Object.fromEntries(changedKeys.map((key) => [key, getSetting(key)]));
    for (const [key, value] of Object.entries(body)) setSetting(key, text(value));
    if (changedKeys.length) {
      writeOperationLog(user, {
        operation_type: settingsOperationType(changedKeys),
        operation_content: settingsOperationContent(changedKeys, beforeSettings, body),
        target_type: "settings",
        target_id: changedKeys.join(","),
        details: { changed_keys: changedKeys, changed_labels: changedKeys.map(settingOperationLabel) },
      }, req);
    }
    return sendJson(res, sanitizeBootstrap(bootstrap(text(body.month_key) || getSetting("month_key"), url.searchParams.get("include_inactive") === "1"), user));
  }

  if (req.method === "POST" && url.pathname === "/api/lessons/copy") {
    const body = await readBody(req);
    const result = copyLessons(body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "copy", entity_type: "lessons", entity_id: "batch", before: body, after: result });
    writeOperationLog(user, {
      operation_type: body.pairs ? "整周复制课程" : "批量复制课程",
      operation_content: `提交 ${body.pairs ? (body.pairs || []).length : (body.lessons || []).length} 条，复制新增 ${result.created || 0} 节课程`,
      target_type: "lessons",
      target_id: (result.lessons || []).map((row) => row.id).join(","),
    });
    return sendJson(res, result, 201);
  }

  if (req.method === "POST" && url.pathname === "/api/lessons/batch-delete") {
    const body = await readBody(req);
    const result = deleteLessonsBatch(body.ids || body.lesson_ids);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "batch_delete", entity_type: "lessons", entity_id: "batch", before: { ids: body.ids || body.lesson_ids || [] }, after: { deleted: result.deleted, missing: result.missing } });
    const deletedDates = uniqueSorted((result.lessons || []).map((row) => text(row.date)).filter(Boolean));
    const deletedRange = deletedDates.length ? `${deletedDates[0]} 至 ${deletedDates[deletedDates.length - 1]}` : "无有效日期";
    writeOperationLog(user, {
      operation_type: "批量删除课程",
      operation_content: `删除 ${result.deleted || 0} 节课程，日期范围 ${deletedRange}${result.missing?.length ? `，失败 ${result.missing.length} 条` : ""}`,
      target_type: "lessons",
      target_id: (result.lessons || []).map((row) => row.id).join(","),
      details: { deleted: result.deleted || 0, failed: result.missing?.length || 0, start_date: deletedDates[0] || "", end_date: deletedDates[deletedDates.length - 1] || "" },
    }, req);
    return sendJson(res, result);
  }

  if (req.method === "POST" && url.pathname === "/api/lessons/batch-mark-completed") {
    const body = await readBody(req);
    const result = batchMarkLessonsCompleted(body.ids);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "batch_mark_completed", entity_type: "lessons", entity_id: "batch", before: { ids: body.ids || [] }, after: { updated: result.updated } });
    writeOperationLog(user, { operation_type: "批量标记已上", operation_content: `已将 ${result.updated} 节课程标记为已上`, target_type: "lessons", target_id: (body.ids || []).map(Number).filter(Boolean).join(",") });
    return sendJson(res, result);
  }

  if (req.method === "POST" && url.pathname === "/api/lessons/batch-create") {
    const body = await readBody(req);
    const result = createLessonsBatch(body.lessons || body.rows);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "batch_create", entity_type: "lessons", entity_id: "batch", before: { count: (body.lessons || body.rows || []).length }, after: { created: result.created } });
    writeOperationLog(user, {
      operation_type: "批量复制课程",
      operation_content: `批量新增课程 ${result.created || 0} 条`,
      target_type: "lessons",
      target_id: (result.lessons || []).map((row) => row.id).join(","),
    });
    return sendJson(res, result, 201);
  }

  if (req.method === "POST" && url.pathname === "/api/lessons") {
    const body = await readBody(req);
    if (text(body.course_type) || Object.hasOwn(body, "course_type_source")) return sendError(res, 400, "新课程类型由系统推断，人工修改请在班级管理操作");
    const nameError = teacherNameError(body.teacher_name);
    if (nameError) return sendError(res, 400, nameError);
    const normalized = normalizeLessonPersistenceInput(body);
    if (normalized.error) return sendError(res, 400, normalized.error);
    const lessonData = { ...normalized.data };
    delete lessonData.teacher_salary_source;
    delete lessonData.teacher_salary_rule_id;
    delete lessonData.allow_conflicts;
    const conflictReport = lessonSaveConflicts(lessonData);
    if (conflictReport.issue_count && !body.allow_conflicts) {
      return sendJson(res, {
        error: "检测到课程冲突，请确认后再保存",
        schedule_conflicts: conflictReport,
      }, 409);
    }
    const lesson = insertLesson(lessonData);
    recordAuditEvent(req, user, { action: "create", entity_type: "lessons", entity_id: String(lesson.id), before: null, after: lesson });
    writeOperationLog(user, {
      operation_type: body.allow_conflicts ? "允许冲突创建课程" : "创建课程",
      operation_content: `课程#${lesson.id} ${lessonOperationText(lesson)}`,
      target_type: "lessons",
      target_id: String(lesson.id),
      details: lessonOperationDetails({}, lesson, { allow_conflicts: body.allow_conflicts === true, conflict_count: conflictReport.issue_count || 0 }),
    }, req);
    return sendJson(res, { ...lesson, warnings: lessonWarnings(lesson), schedule_conflicts: conflictReport }, 201);
  }

  if (req.method === "PATCH" && url.pathname === "/api/lessons/batch") {
    const body = await readBody(req);
    const allowed = ['teacher_name', 'date', 'time_slot', 'classroom', 'status', 'grade', 'subject', 'notes'];
    if (userReadonly(user) || !roleCan(user, 'lessons', 'write')) return sendError(res, 403, '无权修改课程');
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 500 || body.ids.some(id => !Number.isSafeInteger(id) || id <= 0)) return sendError(res, 400, '请选择 1～500 个有效课程 ID');
    const ids = [...new Set(body.ids)];
    const changes = body.changes;
    if (Object.keys(body).some(key => !['ids', 'changes', 'lesson_changes', 'allow_conflicts', 'conflict_token'].includes(key))) return sendError(res, 400, '不允许的批量字段');
    if (Object.hasOwn(body, 'allow_conflicts') && typeof body.allow_conflicts !== 'boolean') return sendError(res, 400, '忽略冲突必须明确确认');
    if (Object.hasOwn(body, 'conflict_token') && (typeof body.conflict_token !== 'string' || !/^[a-f0-9]{64}$/.test(body.conflict_token))) return sendError(res, 400, '冲突确认无效');
    const lookups = bootstrapLookups();
    lookups.classrooms = uniqueNames([...lookups.classrooms, ...mergeLookupValues([], 'custom_classrooms')]);
    lookups.subjects = uniqueNames([...lookups.subjects, ...mergeLookupValues([], 'custom_subjects')]);
    const validateChanges = value => {
      if (!value || Array.isArray(value) || typeof value !== 'object' || !Object.keys(value).length || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('请选择允许修改的公共字段');
      if (Object.values(value).some(item => typeof item !== 'string')) throw new Error('字段值必须为文本');
      const normalized = normalizeLessonPersistenceInput(value);
      if (normalized.error) throw new Error(normalized.error);
      const incoming = normalized.data;
      for (const key of Object.keys(incoming)) incoming[key] = text(incoming[key]);
      if (Object.hasOwn(incoming, 'date') && !SalaryWorkflow.validDate(incoming.date)) throw new Error('日期无效');
      if (Object.hasOwn(incoming, 'time_slot') && !incoming.time_slot) throw new Error('时间不能为空');
      if (Object.hasOwn(incoming, 'teacher_name') && (!incoming.teacher_name || teacherNameError(incoming.teacher_name) || !get('SELECT id FROM teachers WHERE name=?', [incoming.teacher_name]))) throw new Error('请选择有效教师');
      for (const [field, values] of [['classroom', lookups.classrooms], ['grade', lookups.grades], ['subject', lookups.subjects], ['status', courseStatusValues()]]) {
        if (Object.hasOwn(incoming, field) && !(values || []).includes(incoming[field])) throw new Error(`${field} 不在可选范围内`);
      }
      if (incoming.notes?.length > 5000) throw new Error('备注不得超过 5000 字符');
      return incoming;
    };
    let incoming, localChanges;
    try {
      incoming = validateChanges(changes);
      if (body.lesson_changes != null && (!Array.isArray(body.lesson_changes) || body.lesson_changes.length > ids.length)) throw new Error('逐课草稿无效');
      localChanges = new Map();
      for (const item of body.lesson_changes || []) {
        if (!item || !ids.includes(item.id) || localChanges.has(item.id) || Object.keys(item).some(key => !['id', 'changes'].includes(key))) throw new Error('仅可编辑本次选中的课程');
        localChanges.set(item.id, validateChanges(item.changes));
      }
    } catch (error) { return sendError(res, 400, error.message); }
    db.exec('SAVEPOINT batch_lesson_edit');
    try {
      const courseTypeContext = [incoming, ...localChanges.values()].some(change => ['teacher_name', 'grade', 'subject'].some(key => Object.hasOwn(change, key))) ? courseTypeInferenceContext() : null;
      const patches = ids.map(id => {
        const current = get('SELECT * FROM lessons WHERE id=?', [id]);
        if (!current) throw new Error(`课程 #${id} 不存在`);
        const individual = { ...incoming, ...(localChanges.get(id) || {}) };
        const payload = { ...individual, ...commonLessonPatch(current, individual, courseTypeContext) };
        if (canonicalRole(user.role) === 'teacher' && ![current.teacher_name, payload.teacher_name || current.teacher_name].every(name => uniqueNames([...(user.bound_teacher_names || []), user.teacher_name]).includes(name))) throw Object.assign(new Error('课程超出教师范围'), { status: 403 });
        if (!filterLessonsByRolePrefilter([current], user, 'lessons').length || !filterLessonsByRolePrefilter([{ ...current, ...payload }], user, 'lessons').length) throw Object.assign(new Error('课程超出可修改范围'), { status: 403 });
        return { id, current, payload };
      });
      // Uncommitted final state is visible only inside this synchronous transaction.
      // Checking this state catches conflicts among selected rows as well as other rows.
      for (const patch of patches) patchTable('lessons', 'id', patch.id, [...allowed, 'course_type', 'month_key', 'updated_at', 'lesson_status', 'course_status', 'teacher_salary', 'teacher_salary_source', 'teacher_salary_rule_id'], patch.payload);
      const issues = [], seen = new Set();
      if ([incoming, ...localChanges.values()].some(change => Object.keys(change).some(key => key !== 'notes'))) {
        for (const patch of patches) {
          const candidate = { ...patch.current, ...patch.payload };
          for (const issue of lessonSaveConflicts(candidate, { excludeLessonId: patch.id }).issues) {
            if (!['teacher', 'classroom', 'student'].includes(issue.type)) throw new Error(issue.message);
            const lessonIds = [patch.id, ...issue.lesson_ids].sort((a, b) => a - b);
            const key = JSON.stringify([issue.type, issue.entity, lessonIds]);
            if (seen.has(key)) continue;
            seen.add(key);
            issues.push({ ...issue, lesson_ids: lessonIds, lesson_details: [conflictLessonDetail(candidate), ...issue.lesson_details].map(row => ({ ...row, selected: ids.includes(Number(row.id)) })) });
          }
        }
      }
      const counts = { teacher: 0, classroom: 0, student: 0 };
      for (const issue of issues) counts[issue.type]++;
      const report = { issue_count: issues.length, counts, issues };
      const relatedIds = [...new Set(issues.flatMap(issue => issue.lesson_ids))].filter(id => !ids.includes(id)).sort((a, b) => a - b);
      // Original selected records and related persisted records make confirmation
      // stale after any concurrent edit; computed updated_at is deliberately excluded.
      const token = crypto.createHash('sha256').update(JSON.stringify({ user: user.id, patches: patches.map(patch => ({ id: patch.id, before: patch.current })), changes: incoming, local: [...localChanges], related: relatedIds.map(id => get('SELECT * FROM lessons WHERE id=?', [id])), issues })).digest('hex');
      if (issues.length && (body.allow_conflicts !== true || body.conflict_token !== token)) {
        throw Object.assign(new Error(body.allow_conflicts ? '冲突或课程内容已变化，请重新核对并确认，整批未保存' : '存在排课冲突，整批未保存'), { status: 409, report, token });
      }
      const details = { ids, fields: Object.keys(incoming), lesson_changes: [...localChanges.keys()], conflict_types: Object.keys(counts).filter(type => counts[type]), conflict_count: issues.length, conflict_confirmed: issues.length > 0 && body.allow_conflicts === true };
      recordAuditEvent(req, user, { action: 'batch_update', entity_type: 'lessons', entity_id: 'batch', before: { ids }, after: { ...details, count: ids.length } });
      writeOperationLog(user, { operation_type: '批量修改课程', operation_content: `修改 ${ids.length} 节课程：${Object.keys(incoming).join('、')}；确认忽略冲突 ${issues.length} 项`, target_type: 'lessons', target_id: ids.join(','), details }, req);
      db.exec('RELEASE batch_lesson_edit');
      clearDerivedCache('batch lesson edit');
      salaryStore.invalidate();
      return sendJson(res, { updated: ids.length, ids });
    } catch (error) {
      db.exec('ROLLBACK TO batch_lesson_edit; RELEASE batch_lesson_edit');
      if (error.report) return sendJson(res, { error: error.message, schedule_conflicts: error.report, conflict_token: error.token }, 409);
      return sendError(res, error.status || 400, error.message);
    }
  }

  const lessonMatch = url.pathname.match(/^\/api\/lessons\/(\d+)$/);
  if (lessonMatch && req.method === "PATCH") {
    const body = await readBody(req);
    if (Object.hasOwn(body, "course_type") || Object.hasOwn(body, "course_type_source")) return sendError(res, 400, "课程类型请在班级管理中修改");
    const current = get("SELECT * FROM lessons WHERE id = ?", [Number(lessonMatch[1])]) || {};
    const normalized = normalizeLessonPersistenceInput(body, { current });
    if (normalized.error) return sendError(res, 400, normalized.error);
    const incoming = normalized.data;
    if (Object.prototype.hasOwnProperty.call(incoming, "teacher_name")) {
      const nameError = teacherNameError(incoming.teacher_name);
      if (nameError) return sendError(res, 400, nameError);
    }
    const payload = { ...incoming, updated_at: new Date().toISOString() };
    delete payload.teacher_salary_source;
    delete payload.teacher_salary_rule_id;
    delete payload.teacher_base_salary_override;
    delete payload.teacher_base_salary_source;
    delete payload.allow_conflicts;
    if (Object.prototype.hasOwnProperty.call(incoming, "teacher_salary")) {
      try { payload.course_type = resolveCourseType({ ...current, ...incoming }, current); }
      catch (error) { return sendError(res, 400, error.message); }
      const manualSalary = optionalNumber(incoming.teacher_salary);
      payload.teacher_salary = manualSalary;
      payload.teacher_salary_source = manualSalary === null ? "empty" : "manual";
      payload.teacher_salary_rule_id = null;
      if (current.teacher_base_salary_source || SalaryWorkflow.matchTable(salaryStore.context(), payload.date || current.date, salaryStore.context().teacherIds.get(payload.teacher_name || current.teacher_name))) {
        if (!["owner", "academic"].includes(canonicalRole(user.role)) || !roleCan(user, "teacherSalary", "write")) return sendError(res, 403, "无权调整教师基础课薪");
        try {
          payload.teacher_base_salary_override = manualSalary == null ? null : SalaryWorkflow.Formula.cents(manualSalary) / 100;
          if (payload.teacher_base_salary_override > 100000) return sendError(res, 400, "单节基础课薪不得超过 100000 元");
        } catch (error) { return sendError(res, 400, error.message); }
        payload.teacher_base_salary_source = manualSalary == null ? "auto" : "manual";
      }
      Object.assign(payload, lessonStatusPatchPayload(current, { ...incoming, course_type: payload.course_type }));
    } else {
      try { Object.assign(payload, commonLessonPatch(current, incoming)); }
      catch (error) { return sendError(res, 400, error.message); }
    }
    const conflictReport = lessonSaveConflicts({ ...current, ...payload }, { excludeLessonId: Number(lessonMatch[1]) });
    if (conflictReport.issue_count && !body.allow_conflicts) {
      return sendJson(res, {
        error: "检测到课程冲突，请确认后再保存",
        schedule_conflicts: conflictReport,
      }, 409);
    }
    auditedPatchTable(req, user, "lessons", "id", Number(lessonMatch[1]), [
      "teacher_name", "date", "lesson_status", "time_slot", "classroom", "grade", "subject",
      "student_names", "notes", "course_status", "status", "teacher_salary", "teacher_salary_source",
      "teacher_salary_rule_id", "month_key", "sort_order", "updated_at", "course_type",
      "teacher_base_salary_override", "teacher_base_salary_source",
    ], payload, "lessons");
    const updated = get("SELECT * FROM lessons WHERE id = ?", [Number(lessonMatch[1])]);
    const studentNamesChanged = Object.prototype.hasOwnProperty.call(incoming, "student_names") && text(current.student_names) !== text(updated.student_names);
    writeOperationLog(user, {
      operation_type: body.allow_conflicts ? "允许冲突保存课程" : studentNamesChanged ? "排课模式修改学生" : "修改课程",
      operation_content: `课程#${lessonMatch[1]}：${lessonOperationChangeText(current, updated)}`,
      target_type: "lessons",
      target_id: String(lessonMatch[1]),
      details: lessonOperationDetails(current, updated, { semantic_version: 1, allow_conflicts: body.allow_conflicts === true, conflict_count: conflictReport.issue_count || 0 }),
    }, req);
    return sendJson(res, { ...updated, warnings: lessonWarnings(updated), schedule_conflicts: conflictReport });
  }
  if (lessonMatch && req.method === "DELETE") {
    const before = get("SELECT * FROM lessons WHERE id = ?", [Number(lessonMatch[1])]);
    auditedDelete(req, user, "lessons", "id", Number(lessonMatch[1]), "lessons");
    writeOperationLog(user, { operation_type: "删除课程", operation_content: `课程#${lessonMatch[1]} ${lessonOperationText(before)}`, target_type: "lessons", target_id: String(lessonMatch[1]), details: lessonOperationDetails(before, {}) }, req);
    return sendJson(res, { ok: true });
  }

  if (req.method === "POST" && url.pathname === "/api/teachers/batch-delete") {
    const body = await readBody(req);
    const result = deleteTeacherProfilesBatch(body.ids);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, {
      action: "batch_delete",
      entity_type: "teachers",
      entity_id: "batch",
      before: result.results.map((item) => item.before),
      after: {
        deleted: result.deleted,
        soft_deleted: result.soft_deleted,
        missing: result.missing,
      },
    });
    writeOperationLog(user, {
      operation_type: "批量删除老师档案",
      operation_content: `批量删除老师档案 ${result.deleted || 0} 条，改为离职 ${result.soft_deleted || 0} 条${result.missing?.length ? `，未找到 ${result.missing.length} 条` : ""}`,
      target_type: "teachers",
      target_id: result.results.map((item) => item.id).join(","),
    });
    return sendJson(res, result);
  }

  const teacherIdMatch = url.pathname.match(/^\/api\/teachers\/(\d+)$/);
  if (teacherIdMatch && req.method === "PATCH") {
    const body = await readBody(req);
    const current = get("SELECT * FROM teachers WHERE id = ?", [Number(teacherIdMatch[1])]);
    if (!current) return sendError(res, 404, "teacher not found");
    if (Object.prototype.hasOwnProperty.call(body, "name")) {
      const nameError = teacherNameError(body.name, { required: true });
      if (nameError) return sendError(res, 400, nameError);
    }
    const payload = {};
    for (const field of ["name", "phone", "notes", "status", "joined_at", "left_at"]) {
      if (Object.prototype.hasOwnProperty.call(body, field)) payload[field] = text(body[field]);
    }
    let exitDateResolution = null;
    if (payload.status === "离职" && text(current.status) !== "离职") {
      exitDateResolution = resolveTeacherExitDate(db, payload.name || current.name);
      payload.left_at = exitDateResolution.found ? exitDateResolution.date : "";
    }
    const after = auditedPatchTable(req, user, "teachers", "id", Number(teacherIdMatch[1]), ["name", "phone", "notes", "status", "joined_at", "left_at"], payload, "teachers");
    const changed = (field) => Object.prototype.hasOwnProperty.call(payload, field) && text(current[field]) !== text(after[field]);
    const operationType = changed("status")
      ? "修改教师状态"
      : changed("left_at")
        ? "修改教师离职日期"
        : changed("joined_at")
          ? (text(current.joined_at) ? "修改教师入职日期" : "补齐教师入职日期")
          : "修改教师档案";
    writeOperationLog(user, { operation_type: operationType, operation_content: teacherOperationText(after), target_type: "teachers", target_id: String(teacherIdMatch[1]), details: { before: current, after, changed_fields: Object.keys(payload).filter(changed), exit_date_resolution: exitDateResolution } }, req);
    return sendJson(res, { ...after, ...(exitDateResolution ? { exit_date_resolution: exitDateResolution } : {}) });
  }
  if (teacherIdMatch && req.method === "DELETE") {
    const before = get("SELECT * FROM teachers WHERE id = ?", [Number(teacherIdMatch[1])]);
    const result = deleteTeacherProfile(Number(teacherIdMatch[1]));
    if (!result) return sendError(res, 404, "teacher not found");
    recordAuditEvent(req, user, { action: "delete", entity_type: "teachers", entity_id: String(teacherIdMatch[1]), before, after: result });
    writeOperationLog(user, { operation_type: "删除老师", operation_content: teacherOperationText(before), target_type: "teachers", target_id: String(teacherIdMatch[1]) });
    return sendJson(res, result);
  }

  if (req.method === "POST" && url.pathname === "/api/students/batch-delete") {
    const body = await readBody(req);
    const result = deleteStudentProfilesBatch(body.ids);
    if (result.error) return sendError(res, result.status || 400, result.error);
    const sampleNames = (result.names || []).slice(0, 8).join("、");
    const moreText = (result.names || []).length > 8 ? ` 等 ${result.names.length} 名` : "";
    recordAuditEvent(req, user, {
      action: "batch_delete",
      entity_type: "students",
      entity_id: "batch",
      before: result.results.map((item) => item.before),
      after: {
        deleted: result.deleted,
        soft_deleted: result.soft_deleted,
        missing: result.missing,
      },
    });
    writeOperationLog(user, {
      operation_type: "批量删除学生档案",
      operation_content: `批量删除学生档案 ${result.deleted || 0} 条，改为已流出 ${result.soft_deleted || 0} 条：${sampleNames}${moreText}${result.missing?.length ? `，未找到 ${result.missing.length} 条` : ""}`,
      target_type: "students",
      target_id: result.results.map((item) => item.id).join(","),
    });
    return sendJson(res, result);
  }

  const studentIdMatch = url.pathname.match(/^\/api\/students\/(\d+)$/);
  if (studentIdMatch && req.method === "PATCH") {
    const body = await readBody(req);
    const current = get("SELECT * FROM students WHERE id = ?", [Number(studentIdMatch[1])]);
    if (!current) return sendError(res, 404, "student not found");
    if (Object.prototype.hasOwnProperty.call(body, "name") && !text(body.name)) return sendError(res, 400, "name is required");
    const payload = {};
    for (const field of ["name", "grade", "phone", "guardian", "notes", "status", "joined_at", "left_at"]) {
      if (Object.prototype.hasOwnProperty.call(body, field)) payload[field] = text(body[field]);
    }
    if (Object.prototype.hasOwnProperty.call(payload, "status")) {
      payload.status = normalizeStudentStatus(payload.status);
      if (!STUDENT_STATUS_VALUES.includes(payload.status)) return sendError(res, 400, "学生状态仅支持在读、暂停、已毕业、已流出");
    }
    let exitDateResolution = null;
    if (STUDENT_EXIT_STATUSES.has(payload.status) && text(current.status) !== payload.status) {
      exitDateResolution = resolveStudentExitDate(db, payload.name || current.name);
      payload.left_at = exitDateResolution.found ? exitDateResolution.date : "";
    }
    const row = auditedPatchTable(req, user, "students", "id", Number(studentIdMatch[1]), [
      "name", "grade", "phone", "guardian", "notes", "status", "joined_at", "left_at",
    ], payload, "students");
    const changed = (field) => Object.prototype.hasOwnProperty.call(payload, field) && text(current[field]) !== text(row[field]);
    const operationType = changed("status")
      ? "修改学生状态"
      : changed("left_at")
        ? "修改学生离校日期"
        : changed("joined_at")
          ? (text(current.joined_at) ? "修改学生入学日期" : "补齐学生入学日期")
          : "修改学生档案";
    writeOperationLog(user, { operation_type: operationType, operation_content: studentOperationText(row), target_type: "students", target_id: String(studentIdMatch[1]), details: { before: current, after: row, changed_fields: Object.keys(payload).filter(changed), exit_date_resolution: exitDateResolution } }, req);
    return sendJson(res, { ...row, warnings: studentWarnings(row.name, row.grade), ...(exitDateResolution ? { exit_date_resolution: exitDateResolution } : {}) });
  }
  if (studentIdMatch && req.method === "DELETE") {
    const before = get("SELECT * FROM students WHERE id = ?", [Number(studentIdMatch[1])]);
    const result = deleteStudentProfile(Number(studentIdMatch[1]));
    if (!result) return sendError(res, 404, "student not found");
    recordAuditEvent(req, user, { action: "delete", entity_type: "students", entity_id: String(studentIdMatch[1]), before, after: result });
    writeOperationLog(user, { operation_type: "删除学生", operation_content: studentOperationText(before), target_type: "students", target_id: String(studentIdMatch[1]) });
    return sendJson(res, result);
  }

  const studentMatch = url.pathname.match(/^\/api\/students\/(.+)$/);
  if (studentMatch && req.method === "PATCH") {
    const studentName = decodeURIComponent(studentMatch[1]);
    const body = await readBody(req);
    const grade = text(body.grade);
    backupDb();
    const before = get("SELECT * FROM students WHERE name = ?", [studentName]);
    db.prepare(`
      INSERT INTO students(name, grade) VALUES (?, ?)
      ON CONFLICT(name) DO UPDATE SET grade = excluded.grade
    `).run(studentName, grade);
    const after = get("SELECT * FROM students WHERE name = ?", [studentName]);
    recordAuditEvent(req, user, { action: "upsert", entity_type: "students", entity_id: studentName, before, after });
    writeOperationLog(user, { operation_type: "修改学生年级", operation_content: studentOperationText(after), target_type: "students", target_id: studentName });
    return sendJson(res, { ok: true, student_name: studentName, grade, warnings: studentWarnings(studentName, grade) });
  }

  const pricingMatch = url.pathname.match(/^\/api\/pricing-standards\/(\d+)$/);
  if (pricingMatch && req.method === "PATCH") {
    const body = await readBody(req);
    const row = auditedPatchTable(req, user, "pricing_standards", "id", Number(pricingMatch[1]), ["unit_price", "description"], body, "pricing_standards");
    writeOperationLog(user, { operation_type: "修改费用标准", operation_content: pricingOperationText(row), target_type: "pricing_standards", target_id: String(pricingMatch[1]) });
    return sendJson(res, row);
  }

  if (req.method === "POST" && url.pathname === "/api/pricing-recompute") {
    const body = await readBody(req);
    const result = recomputePricing(body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "recompute", entity_type: "pricing", entity_id: "batch", before: body, after: result });
    writeOperationLog(user, { operation_type: "重新计算费用", operation_content: `重算结果：${JSON.stringify(result).slice(0, 180)}`, target_type: "pricing", target_id: "batch" });
    return sendJson(res, result);
  }

  if (req.method === "POST" && url.pathname === "/api/student-pricing/apply-selected") {
    const body = await readBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    const result = applyStudentPricingRulesToDetails(items);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, { action: "apply_selected", entity_type: "student_pricing", entity_id: "fee_overrides", before: body, after: result });
    writeOperationLog(user, {
      operation_type: "按规则更新学生费用",
      operation_content: `所选 ${items.length} 条，更新 ${result.updatedCount} 条，跳过 ${result.skippedCount} 条`,
      target_type: "fee_overrides",
      target_id: result.updatedDetails.map((row) => `${row.lesson_id}:${row.student_name}`).join(","),
    });
    return sendJson(res, result);
  }

  if (req.method === "POST" && url.pathname === "/api/student-pricing") {
    const body = await readBody(req);
    const payload = {
      student_name: text(body.student_name),
      grade: text(body.grade),
      subject: text(body.subject),
      student_names: normalizedStudents(body.student_names),
      custom_price: num(body.custom_price),
      notes: text(body.notes),
    };
    if (!payload.student_name || !payload.subject) return sendError(res, 400, "student_name and subject are required");
    if (!Number.isFinite(payload.custom_price) || payload.custom_price < 0 || payload.custom_price > 100000) {
      return sendError(res, 400, "学生单价必须是 0 到 100000 之间的有效金额；0 元规则仅作为未设置候选");
    }
    const result = db.prepare(`
      INSERT INTO student_pricing(student_name, grade, subject, student_names, custom_price, notes)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(student_name, grade, subject, student_names) DO UPDATE SET
        custom_price = excluded.custom_price,
        notes = excluded.notes
    `).run(payload.student_name, payload.grade, payload.subject, payload.student_names, payload.custom_price, payload.notes);
    const row = get(`
      SELECT *
      FROM student_pricing
      WHERE student_name = ? AND grade = ? AND subject = ? AND student_names = ?
    `, [payload.student_name, payload.grade, payload.subject, payload.student_names]);
    recordAuditEvent(req, user, { action: "upsert", entity_type: "student_pricing", entity_id: `${payload.student_name}|${payload.grade}|${payload.subject}|${payload.student_names}`, before: null, after: row });
    writeOperationLog(user, { operation_type: result.changes ? "新增/修改学生单价" : "修改学生单价", operation_content: `${payload.student_name} ${payload.grade} ${payload.subject} ${payload.student_names} ¥${payload.custom_price}`, target_type: "student_pricing", target_id: String(row.id) });
    const enriched = studentPricingRow(resolveMonthKey(url), row.id) || row;
    return sendJson(res, { ...enriched, ok: true, warnings: pricingWarnings(row) }, 201);
  }
  if (req.method === "PATCH" && url.pathname === "/api/student-pricing/batch") {
    const body = await readBody(req);
    const rawIds = Array.isArray(body.ids) ? body.ids : [];
    const ids = [...new Set(rawIds.map(Number))];
    const price = Number(body.price);
    const validMoney = ["string", "number"].includes(typeof body.price) && String(body.price).trim() !== "" && Number.isFinite(price) && price >= 0 && price <= 100000
      && Math.abs(price * 100 - Math.round(price * 100)) < 1e-8;
    if (!rawIds.length || ids.length > 500 || ids.some((id) => !Number.isInteger(id) || id <= 0) || !validMoney) {
      return sendJson(res, {
        ok: false,
        processed: rawIds.length,
        success: 0,
        failed: [{ code: "INVALID_BATCH_REQUEST", message: "规则 ID 和单价必须有效；金额范围为 0 到 100000 元，最多两位小数，单次最多 500 条" }],
        rows: [],
      }, 400);
    }
    if (!studentPricingWriteScopeAllowed(url, ids, user)) return sendError(res, 403, "规则不在当前学生及日期范围内");
    const placeholders = ids.map(() => "?").join(",");
    const before = all(`SELECT * FROM student_pricing WHERE id IN (${placeholders}) ORDER BY id`, ids);
    const foundIds = new Set(before.map((row) => Number(row.id)));
    const missing = ids.filter((id) => !foundIds.has(id));
    if (missing.length) {
      return sendJson(res, {
        ok: false,
        processed: ids.length,
        success: 0,
        failed: missing.map((id) => ({ id, student_name: "", grade: "", subject: "", code: "RULE_NOT_FOUND", message: "学生单价规则不存在" })),
        rows: [],
      }, 404);
    }
    // Recheck actual courses: selections can outlive a course deletion in another tab.
    const scopedLessons = studentPricingScopedLessons(all(`
      SELECT teacher_name, grade, subject, student_names, date, time_slot,
             classroom, status, course_status, lesson_status FROM lessons
    `), user);
    const completedStatuses = new Set(historicalCourseStatusValues());
    const courseKeys = new Set(scopedLessons.filter(lesson => deriveStatus(lesson, completedStatuses) === "已上").flatMap(lesson =>
      splitStudents(lesson.student_names).map(student_name => studentPricingRuleKey({ ...lesson, student_name }))));
    if (before.some(row => !courseKeys.has(studentPricingRuleKey(row)))) {
      return sendJson(res, {
        ok: false, processed: ids.length, success: 0,
        failed: [{ code: "RULE_NO_COURSES", message: "所选规则已无可见已上课程，请刷新列表" }], rows: [],
      }, 409);
    }
    withTransaction(() => {
      if (body.expected_prices !== undefined) {
        const expected=Array.isArray(body.expected_prices) ? new Map(body.expected_prices.map(row=>[Number(row?.id),row?.custom_price])) : new Map();
        const current=all(`SELECT id,custom_price FROM student_pricing WHERE id IN (${placeholders})`,ids);
        if (expected.size!==ids.length || current.length!==ids.length || current.some(row=>!expected.has(Number(row.id)) || Number(expected.get(Number(row.id)))!==Number(row.custom_price)))
          throw Object.assign(new Error('规则费用已变化，请刷新核对后重新修改'),{status:409});
      }
      const statement = db.prepare("UPDATE student_pricing SET custom_price=? WHERE id=?");
      for (const id of ids) statement.run(moneyRound(price), id);
    });
    const monthKey = resolveMonthKey(url);
    const idSet = new Set(ids);
    const rows = studentPricingRows(monthKey).filter((row) => idSet.has(Number(row.id)));
    const result = { ok: true, processed: ids.length, success: rows.length, failed: [], rows };
    recordAuditEvent(req, user, { action: "batch_update_price", entity_type: "student_pricing", entity_id: ids.join(","), before, after: rows });
    writeOperationLog(user, {
      operation_type: "批量修改学生单价",
      operation_content: `批量更新 ${rows.length} 条学生单价规则为 ¥${moneyRound(price)}`,
      target_type: "student_pricing",
      target_id: ids.join(","),
      details: { processed: ids.length, success: rows.length },
    });
    return sendJson(res, result);
  }
  const studentPricingMatch = url.pathname.match(/^\/api\/student-pricing\/(\d+)$/);
  if (studentPricingMatch && req.method === "PATCH") {
    if (!studentPricingWriteScopeAllowed(url, [Number(studentPricingMatch[1])], user)) return sendError(res, 403, "规则不在当前学生及日期范围内");
    const body = await readBody(req);
    if (Object.prototype.hasOwnProperty.call(body, "custom_price")
      && (!Number.isFinite(Number(body.custom_price)) || num(body.custom_price) < 0 || num(body.custom_price) > 100000 || Math.abs(Number(body.custom_price) * 100 - Math.round(Number(body.custom_price) * 100)) >= 1e-8)) {
      return sendError(res, 400, "学生单价必须是 0 到 100000 之间的有效金额；0 元规则仅作为未设置候选");
    }
    const payload = { ...body };
    if (Object.prototype.hasOwnProperty.call(payload, "student_names")) payload.student_names = normalizedStudents(payload.student_names);
    const row = withTransaction(()=>{
      if (body.expected_price !== undefined) {
        const current=get('SELECT custom_price FROM student_pricing WHERE id=?',[Number(studentPricingMatch[1])]);
        if(!current || Number(current.custom_price)!==Number(body.expected_price))throw Object.assign(new Error('规则费用已变化，请刷新核对后重新修改'),{status:409});
      }
      return auditedPatchTable(req, user, "student_pricing", "id", Number(studentPricingMatch[1]), ["student_name", "grade", "subject", "student_names", "custom_price", "notes"], payload, "student_pricing");
    });
    writeOperationLog(user, { operation_type: "修改学生单价", operation_content: `${row.student_name} ${row.grade} ${row.subject} ${row.student_names} ¥${row.custom_price}`, target_type: "student_pricing", target_id: String(studentPricingMatch[1]) });
    const enriched = studentPricingRow(resolveMonthKey(url), row.id) || row;
    return sendJson(res, { ...enriched, warnings: pricingWarnings(row) });
  }
  if (studentPricingMatch && req.method === "DELETE") {
    const before = get("SELECT * FROM student_pricing WHERE id = ?", [Number(studentPricingMatch[1])]);
    auditedDelete(req, user, "student_pricing", "id", Number(studentPricingMatch[1]), "student_pricing");
    writeOperationLog(user, { operation_type: "删除学生单价", operation_content: `${before?.student_name || ""} ${before?.grade || ""} ${before?.subject || ""} ${before?.student_names || ""}`, target_type: "student_pricing", target_id: String(studentPricingMatch[1]) });
    return sendJson(res, { ok: true });
  }

  const rechargeRecordMatch = url.pathname.match(/^\/api\/recharges\/(\d+)$/);
  const rechargeChannelMatch = url.pathname.match(/^\/api\/recharges\/(\d+)\/channel$/);
  if (req.method === "GET" && url.pathname === "/api/recharges") {
    const monthKey = resolveMonthKey(url);
    return sendJson(res, {
      month_key: monthKey,
      recharges: all(
        `SELECT * FROM recharge_records WHERE month_key = ? AND ${REAL_RECHARGE_SQL} ORDER BY student_name, recharge_date, id`,
        [monthKey],
      ),
    });
  }
  if (req.method === "POST" && url.pathname === "/api/recharges/batch-delete") {
    const body = await readBody(req);
    const result = deleteRechargeRecordsBatch(body.ids);
    if (result.error) return sendError(res, result.status || 400, result.error);
    recordAuditEvent(req, user, {
      action: "batch_delete",
      entity_type: "recharge_records",
      entity_id: "batch",
      before: result.rows,
      after: { deleted: result.deleted, missing: result.missing, carry_over: result.carry_over },
    });
    writeOperationLog(user, {
      operation_type: "批量删除充值记录",
      operation_content: `批量删除充值记录 ${result.deleted || 0} 条${result.missing?.length ? `，未找到 ${result.missing.length} 条` : ""}`,
      target_type: "recharge_records",
      target_id: result.rows.map((row) => row.id).join(","),
    });
    return sendJson(res, result);
  }
  if (req.method === "POST" && url.pathname === "/api/recharges") {
    const body = await readBody(req);
    const monthKey = rechargeMonth(text(body.recharge_date));
    const studentName = text(body.student_name);
    if (!studentName) return sendError(res, 400, "学生姓名不能为空");
    if (!validMonthKey(monthKey)) return sendError(res, 400, "请填写有效的充值日期（YYYY-MM-DD）");
    const curRecharge = num(body.cur_recharge);
    const curGift = num(body.cur_gift);
    if (Math.abs(curRecharge) > 100000) return sendError(res, 400, "充值金额超出合理范围");
    if (Math.abs(curGift) > 100000) return sendError(res, 400, "赠送金额超出合理范围");
    if (curRecharge === 0 && curGift === 0) return sendError(res, 400, "实际充值和赠送充值不能同时为 0");
    const channel = normalizeRechargeChannel(body.channel, body.channel_other, { defaultWechat: true });
    if (channel.error) return sendError(res, 400, channel.error);
    const canEditOpeningBalance = !previousDataMonth(monthKey);
    const created = withTransaction(() => {
      const result = db.prepare(`
        INSERT INTO recharge_records(
          student_name, grade, prev_actual, prev_gift, cur_recharge, cur_gift, recharge_date, notes, source, channel, channel_other, month_key
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        studentName,
        text(body.grade),
        canEditOpeningBalance ? num(body.prev_actual) : 0,
        canEditOpeningBalance ? num(body.prev_gift) : 0,
        curRecharge,
        curGift,
        text(body.recharge_date),
        text(body.notes),
        text(body.source),
        channel.channel,
        channel.channel_other,
        monthKey,
      );
      upsertStudent(studentName, text(body.grade));
      const row = get("SELECT * FROM recharge_records WHERE id = ?", [Number(result.lastInsertRowid)]);
      return { row, carry_over: refreshCarryOverAfter(monthKey) };
    });
    recordAuditEvent(req, user, { action: "create", entity_type: "recharge_records", entity_id: String(created.row?.id || ""), before: null, after: created });
    writeOperationLog(user, {
      operation_type: "新增充值记录",
      operation_content: `学生 ${studentName}，实际充值 ¥${curRecharge.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}，赠送 ¥${curGift.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}`,
      target_type: "recharge_records",
      target_id: String(created.row?.id || ""),
      details: { student_name: studentName, month_key: monthKey, cur_recharge: curRecharge, cur_gift: curGift, recharge_date: text(body.recharge_date), channel: channel.channel, channel_other: channel.channel_other },
    }, req);
    return sendJson(res, { ok: true, row: created.row, carry_over: created.carry_over }, 201);
  }

  if (rechargeChannelMatch && req.method === "PATCH") {
    const id = Number(rechargeChannelMatch[1]);
    const before = get("SELECT * FROM recharge_records WHERE id = ?", [id]);
    if (!before) return sendError(res, 404, "充值记录不存在");
    const body = await readBody(req);
    const unsupportedFields = Object.keys(body || {}).filter((key) => !["channel", "channel_other"].includes(key));
    if (unsupportedFields.length) return sendError(res, 400, "渠道局部更新只允许提交 channel 和 channel_other");
    const channel = normalizeRechargeChannel(body.channel, body.channel_other);
    if (channel.error) return sendError(res, 400, channel.error);
    db.prepare(`
      UPDATE recharge_records
      SET channel = ?, channel_other = ?
      WHERE id = ?
    `).run(channel.channel, channel.channel_other, id);
    const row = get("SELECT * FROM recharge_records WHERE id = ?", [id]);
    const beforeChannel = { id, channel: text(before.channel), channel_other: text(before.channel_other) };
    const afterChannel = { id, channel: text(row.channel), channel_other: text(row.channel_other) };
    recordAuditEvent(req, user, {
      action: "update_channel",
      entity_type: "recharge_records",
      entity_id: String(id),
      before: beforeChannel,
      after: afterChannel,
    });
    writeOperationLog(user, {
      operation_type: "修改充值渠道",
      operation_content: `充值记录 ${id} 的来源/渠道已更新为 ${channel.channel === "other" ? `其他：${channel.channel_other}` : channel.channel}`,
      target_type: "recharge_records",
      target_id: String(id),
      details: { changed_fields: ["channel", "channel_other"], before: beforeChannel, after: afterChannel },
    }, req);
    return sendJson(res, { ok: true, row });
  }

  if (rechargeRecordMatch && req.method === "PATCH") {
    const id = Number(rechargeRecordMatch[1]);
    const before = get("SELECT * FROM recharge_records WHERE id = ?", [id]);
    if (!before) return sendError(res, 404, "充值记录不存在");
    const body = await readBody(req);
    const rechargeDate = body.recharge_date === undefined ? text(before.recharge_date) : text(body.recharge_date);
    const monthKey = rechargeMonth(rechargeDate);
    const studentName = text(body.student_name || before.student_name);
    if (!studentName) return sendError(res, 400, "学生姓名不能为空");
    if (!validMonthKey(monthKey)) return sendError(res, 400, "请填写有效的充值日期（YYYY-MM-DD）");
    const curRecharge = body.cur_recharge === undefined ? num(before.cur_recharge) : num(body.cur_recharge);
    const curGift = body.cur_gift === undefined ? num(before.cur_gift) : num(body.cur_gift);
    if (Math.abs(curRecharge) > 100000) return sendError(res, 400, "充值金额超出合理范围");
    if (Math.abs(curGift) > 100000) return sendError(res, 400, "赠送金额超出合理范围");
    const grade = body.grade === undefined ? text(before.grade) : text(body.grade);
    const source = body.source === undefined ? text(before.source) : text(body.source);
    const notes = body.notes === undefined ? text(before.notes) : text(body.notes);
    const channel = normalizeRechargeChannel(
      body.channel === undefined ? before.channel : body.channel,
      body.channel_other === undefined ? before.channel_other : body.channel_other,
      { allowEmpty: body.channel === undefined && !text(before.channel) },
    );
    if (channel.error) return sendError(res, 400, channel.error);
    if (curRecharge === 0 && curGift === 0) {
      const deleted = withTransaction(() => {
        db.prepare("DELETE FROM recharge_records WHERE id = ?").run(id);
        return refreshCarryOverAfter(before.month_key);
      });
      recordAuditEvent(req, user, { action: "delete_zero_recharge", entity_type: "recharge_records", entity_id: String(id), before, after: { row: null, carry_over: deleted } });
      writeOperationLog(user, { operation_type: "删除充值记录", operation_content: `${before.student_name} ${before.month_key}`, target_type: "recharge_records", target_id: String(id) });
      return sendJson(res, { ok: true, deleted: true, carry_over: deleted });
    }
    const updated = withTransaction(() => {
      db.prepare(`
        UPDATE recharge_records
        SET student_name = ?,
            grade = ?,
            cur_recharge = ?,
            cur_gift = ?,
            recharge_date = ?,
            notes = ?,
            source = ?,
            channel = ?,
            channel_other = ?,
            month_key = ?
        WHERE id = ?
      `).run(studentName, grade, curRecharge, curGift, rechargeDate, notes, source, channel.channel, channel.channel_other, monthKey, id);
      upsertStudent(studentName, grade);
      const row = get("SELECT * FROM recharge_records WHERE id = ?", [id]);
      const carryOver = [before.month_key, monthKey]
        .filter((item, index, list) => validMonthKey(item) && list.indexOf(item) === index)
        .map((item) => refreshCarryOverAfter(item));
      return { row, carry_over: carryOver };
    });
    recordAuditEvent(req, user, { action: "update", entity_type: "recharge_records", entity_id: String(id), before, after: updated });
    writeOperationLog(user, {
      operation_type: "修改充值记录",
      operation_content: `学生 ${studentName}，实际充值 ¥${curRecharge.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}，赠送 ¥${curGift.toLocaleString("zh-CN", { minimumFractionDigits: 2 })}`,
      target_type: "recharge_records",
      target_id: String(id),
      details: { before, after: updated.row, changed_fields: ["student_name", "month_key", "cur_recharge", "cur_gift", "recharge_date", "channel", "channel_other"].filter((field) => text(before[field]) !== text(updated.row[field])) },
    }, req);
    return sendJson(res, { ok: true, row: updated.row, carry_over: updated.carry_over });
  }

  if (rechargeRecordMatch && req.method === "DELETE") {
    const id = Number(rechargeRecordMatch[1]);
    const before = get("SELECT * FROM recharge_records WHERE id = ?", [id]);
    if (!before) return sendError(res, 404, "充值记录不存在");
    const result = withTransaction(() => {
      db.prepare("DELETE FROM recharge_records WHERE id = ?").run(id);
      return refreshCarryOverAfter(before.month_key);
    });
    recordAuditEvent(req, user, { action: "delete", entity_type: "recharge_records", entity_id: String(id), before, after: { row: null, carry_over: result } });
    writeOperationLog(user, { operation_type: "删除充值记录", operation_content: `${before.student_name} ${before.month_key}`, target_type: "recharge_records", target_id: String(id) });
    return sendJson(res, { ok: true, deleted: true, carry_over: result });
  }

  if (req.method === "POST" && url.pathname === "/api/fee-overrides/restore-rule") {
    if (userReadonly(user) || !roleCan(user,'students','write')) return sendError(res,403,'无实际费用修改权限');
    const body=await readBody(req);
    try {
      if (body.action === 'preview') {
        const ids=[...new Set((Array.isArray(body.lesson_ids) ? body.lesson_ids : []).map(Number))].sort((a,b)=>a-b);
        const student=text(body.student_name), range=studentStatementRangeFromUrl(url);
        if (!ids.length || ids.length>1000 || ids.some(id=>!Number.isSafeInteger(id)||id<=0) || !student || !range) return sendError(res,400,'学生、课程ID和日期范围必须有效，单次最多1000节');
        const mode=body.mode || 'restore';
        if (!['restore','set_actual'].includes(mode) || (mode === 'set_actual' && ids.length !== body.lesson_ids.length)) return sendError(res,400,'操作方式无效或课程身份重复');
        const plan=feeRestorePlan(ids,student,user,range,mode), token=crypto.randomUUID();
        for (const [key,value] of feeRestorePreviews) if(value.expires<Date.now()) feeRestorePreviews.delete(key);
        if (feeRestorePreviews.size>=100) feeRestorePreviews.delete(feeRestorePreviews.keys().next().value);
        feeRestorePreviews.set(token,{owner:user.id,ids,student,range,mode,signature:plan.signature,expires:Date.now()+300000});
        return sendJson(res,{token,items:plan.items.map(({fingerprint,...item})=>item),mode,warning:mode === 'set_actual' ? '将保存本次规则金额为人工费用覆盖，影响历史消费和余额；不改变课程收费来源。' : '清除单节覆盖，恢复当前课程自动收费；影响历史消费和余额。'});
      }
      if (body.action !== 'apply') return sendError(res,400,'无效操作');
      const preview=feeRestorePreviews.get(body.token);
      if (!preview || preview.owner!==user.id || preview.expires<Date.now()) return sendError(res,409,'预览已过期，请重新预览并确认');
      const result=withTransaction(()=>{
        const plan=feeRestorePlan(preview.ids,preview.student,user,preview.range,preview.mode);
        if(plan.signature!==preview.signature) throw Object.assign(new Error('课程、费用或规则已变化，请重新预览并确认'),{status:409});
        const changed=plan.items.filter(item=>['restore','set'].includes(item.action));
        for(const item of changed) {
          const before=get('SELECT * FROM fee_overrides WHERE lesson_id=? AND student_name=?',[item.lesson_id,item.student_name]);
          saveStudentFeeOverride(item.lesson_id,item.student_name,item.action === 'set' ? item.target : null);
          const after=get('SELECT * FROM fee_overrides WHERE lesson_id=? AND student_name=?',[item.lesson_id,item.student_name]) || null;
          recordAuditEvent(req,user,{action:item.action === 'set' ? 'set_actual_to_rule' : 'restore_rule',entity_type:'fee_overrides',entity_id:`${item.lesson_id}|${item.student_name}`,before,after});
          writeOperationLog(user,{operation_type:item.action === 'set' ? '批量设置学生实际费用' : '批量恢复学生规则收费',operation_content:`课程ID ${item.lesson_id} ${item.student_name}：${item.actual} → ${item.target}；${item.action === 'set' ? '保存规则金额快照，收费来源不变' : '清除单节覆盖'}`,target_type:'fee_overrides',target_id:`${item.lesson_id}|${item.student_name}`});
        }
        return {rows:changed.map(item=>({lesson_id:item.lesson_id,student_name:item.student_name,unit_price:item.target,rule_fee:item.target})),updated:changed.length,unchanged:plan.items.filter(item=>item.action==='unchanged').length,skipped:plan.items.filter(item=>item.action==='skip').length};
      });
      feeRestorePreviews.delete(body.token);
      return sendJson(res,{ok:true,...result});
    } catch(error) { return sendError(res,error.status || 500,error.status ? error.message : '批量费用修改失败，整批已回滚'); }
  }

  if (req.method === "POST" && url.pathname === "/api/fee-overrides") {
    const body = await readBody(req);
    const lessonId = Number(body.lesson_id);
    const studentName = text(body.student_name);
    if (!lessonId || !studentName) return sendError(res, 400, "lesson_id and student_name are required");
    const lesson = get("SELECT * FROM lessons WHERE id=?", [lessonId]);
    if (!lesson || !splitStudents(lesson.student_names).includes(studentName)) return sendError(res, 404, "课程或学生不存在");
    if (!studentPricingScopedLessons([lesson], user).length || !filterLessonsByRolePrefilter([lesson], user, "feeDetails").length) return sendError(res, 403, "课程不在可修改范围内");
    const empty = body.unit_price === "" || body.unit_price == null;
    const unitPrice = empty ? null : Number(body.unit_price);
    if (!empty && (!["number", "string"].includes(typeof body.unit_price) || String(body.unit_price).trim() === "" || !Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 10000 || Math.abs(unitPrice * 100 - Math.round(unitPrice * 100)) > 0.000001)) return sendError(res, 400, "单价须为0至10000元且最多两位小数");
    const actualPrice = () => unitPriceFor({studentName, subject:lesson.subject, grade:lesson.grade, studentCount:splitStudents(lesson.student_names).length, lessonId, status:deriveStatus(lesson, new Set(historicalCourseStatusValues())), studentNames:normalizedStudents(lesson.student_names)});
    const previousPrice = actualPrice().unit_price;
    const before = get("SELECT * FROM fee_overrides WHERE lesson_id = ? AND student_name = ?", [lessonId, studentName]);
    saveStudentFeeOverride(lessonId,studentName,unitPrice);
    const after = get("SELECT * FROM fee_overrides WHERE lesson_id = ? AND student_name = ?", [lessonId, studentName]);
    recordAuditEvent(req, user, { action: after ? "upsert" : "delete", entity_type: "fee_overrides", entity_id: `${lessonId}|${studentName}`, before, after });
    writeOperationLog(user, { operation_type: after ? "修改学生课次费用" : "删除学生课次费用", operation_content: `课程ID ${lessonId} ${studentName}：${previousPrice} → ${actualPrice().unit_price}`, target_type: "fee_overrides", target_id: `${lessonId}|${studentName}` });
    return sendJson(res, { ok: true, lesson_id: lessonId, student_name: studentName, ...actualPrice() });
  }

  if (req.method === "PATCH" && url.pathname === "/api/teacher-salary-notes") {
    const body = await readBody(req);
    const result = updateTeacherSalaryNotes(body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    const monthKey = text(body.month_key || getSetting("month_key"));
    const teacherName = text(body.teacher_name);
    recordAuditEvent(req, user, {
      action: "update_notes",
      entity_type: "teacher_salary_notes",
      entity_id: `${teacherName}|${monthKey}`,
      before: result.before,
      after: result.after,
    });
    writeOperationLog(user, {
      operation_type: "修改薪资汇总备注",
      operation_content: `${teacherName} ${monthKey}：${text(body.notes) || "清空备注"}`,
      target_type: "teacher_salary_notes",
      target_id: `${teacherName}|${monthKey}`,
    });
    return sendJson(res, { ok: true, row: result.after });
  }

  if (req.method === "GET" && url.pathname === "/api/teacher-travel-fees") {
    const monthKey = resolveMonthKey(url);
    return sendJson(res, teacherTravelFeeRows(monthKey, url.searchParams.get("include_inactive") !== "0"));
  }

  if (req.method === "PUT" && url.pathname === "/api/teacher-travel-fees") {
    const body = await readBody(req);
    const result = upsertTeacherTravelFees(body);
    if (result.error) return sendError(res, result.status || 400, result.error);
    const monthKey = text(body.month_key || getSetting("month_key"));
    const teacherName = text(body.teacher_name);
    const total = (result.after?.fees || []).reduce((sum, row) => sum + num(row.amount), 0);
    recordAuditEvent(req, user, { action: "upsert", entity_type: "teacher_travel_fees", entity_id: `${teacherName}|${monthKey}`, before: result.before, after: result.after });
    writeOperationLog(user, {
      operation_type: result.before?.fees?.length || result.before?.monthly ? "修改车费明细" : "新增车费明细",
      operation_content: `${teacherName} ${monthKey} 合计 ${total}`,
      target_type: "teacher_travel_fees",
      target_id: `${teacherName}|${monthKey}`,
    });
    return sendJson(res, { ok: true, row: result.after });
  }

  if (req.method === "POST" && url.pathname === "/api/teacher-adjustments") {
    const body = await readBody(req);
    const result = upsertTeacherTravelFees({
      ...body,
      fees: [1, 2, 3, 4].map((index) => ({
        week_index: index,
        amount: body[teacherTravelField(index)],
      })),
    });
    if (result.error) return sendError(res, result.status || 400, result.error);
    const monthKey = text(body.month_key || getSetting("month_key"));
    const teacherName = text(body.teacher_name);
    const total = (result.after?.fees || []).reduce((sum, row) => sum + num(row.amount), 0);
    recordAuditEvent(req, user, { action: "upsert", entity_type: "teacher_adjustments", entity_id: `${teacherName}|${monthKey}`, before: result.before, after: result.after });
    writeOperationLog(user, { operation_type: result.before?.monthly ? "修改教师交通补贴" : "新增教师交通补贴", operation_content: `${teacherName} ${monthKey} 合计 ${total}`, target_type: "teacher_adjustments", target_id: `${teacherName}|${monthKey}` });
    return sendJson(res, { ok: true });
  }

  sendError(res, 404, "API not found");
}

const compressedAssets = new Map();
const gzipAsset = require("node:util").promisify(zlib.gzip);
async function serveStatic(req, res, url) {
  let filePath = path.join(publicDir, decodeURIComponent(url.pathname));
  if (filePath !== publicDir && !filePath.startsWith(publicDir + path.sep)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }
  if (url.pathname === "/salary-formula.js") filePath = path.join(__dirname, "domain", "salary_formula.js");
  if (url.pathname === "/vendor/pinyin-pro.js") filePath = require.resolve("pinyin-pro");
  let stat = await fs.promises.stat(filePath, { throwIfNoEntry: false });
  if (!stat || stat.isDirectory()) {
    filePath = path.join(publicDir, "index.html");
    stat = await fs.promises.stat(filePath);
  }
  const ext = url.pathname === "/vendor/pinyin-pro.js" ? ".js" : path.extname(filePath).toLowerCase();
  const mime = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
  }[ext] || "application/octet-stream";
  const headers = { "content-type": mime };
  let body;
  if (ext === ".js" || ext === ".css") {
    const tag = `W/"${stat.size}-${stat.mtimeMs}-${stat.ctimeMs}"`;
    headers["cache-control"] = "no-cache";
    headers.vary = "Accept-Encoding";
    headers.etag = tag;
    if (req.headers["if-none-match"] === tag) {
      res.writeHead(304, headers);
      return res.end();
    }
    if (stat.size >= 2048 && acceptsGzip(req)) {
      let entry = compressedAssets.get(filePath);
      if (entry?.tag !== tag) {
        if (compressedAssets.size >= 40) compressedAssets.delete(compressedAssets.keys().next().value);
        entry = { tag, body: fs.promises.readFile(filePath).then(bytes => gzipAsset(bytes, { level: 4 })) };
        compressedAssets.set(filePath, entry);
      }
      try { body = await entry.body; headers["content-encoding"] = "gzip"; }
      catch { compressedAssets.delete(filePath); }
    }
  } else if (ext === ".html") {
    headers["cache-control"] = "no-cache, no-store, must-revalidate";
  }
  body ||= await fs.promises.readFile(filePath);
  headers["content-length"] = body.length;
  res.writeHead(200, headers);
  res.end(body);
}

function verifyStudentBalanceCases() {
  const lesson = (unitPrice, date = "2026-06-20", id = 1) => ({
    id: `${id}:1`,
    lesson_id: id,
    student_index: 1,
    date,
    time_slot: "10:00-12:00",
    unit_price: unitPrice,
    effective: true,
  });
  const runCase = (name, options, expected) => {
    const result = calculateStudentAccountTimeline({
      studentName: name,
      monthKey: "2026-06-01",
      details: [lesson(options.fee)],
      recharges: options.recharges || [],
      openingActual: options.cash,
      openingGift: options.gift,
    });
    const actual = {
      actual_balance: result.actual_balance,
      gift_balance: result.gift_balance,
      debt: result.debt,
    };
    if (actual.actual_balance !== expected.actual_balance || actual.gift_balance !== expected.gift_balance) {
      throw new Error(`${name} failed: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
    if (expected.warningType && !result.balance_warnings.some((warning) => warning.type === expected.warningType)) {
      throw new Error(`${name} failed: missing warning ${expected.warningType}`);
    }
    return { name, ...actual, warnings: result.balance_warnings };
  };

  const results = [
    runCase("A_negative_gift_repair", {
      cash: 0,
      gift: 0,
      fee: 0,
      recharges: [
        { id: 1, recharge_date: "2026-06-01", cur_recharge: 250, cur_gift: 0 },
        { id: 2, recharge_date: "2026-06-02", cur_recharge: 0, cur_gift: -250 },
      ],
    }, {
      actual_balance: 0,
      gift_balance: 0,
      warningType: "gift_overdraw_converted_to_cash",
    }),
    runCase("B_cash_250_fee_500", { cash: 250, gift: 0, fee: 500 }, { actual_balance: -250, gift_balance: 0 }),
    runCase("C_cash_250_gift_250_fee_500", { cash: 250, gift: 250, fee: 500 }, { actual_balance: 0, gift_balance: 0 }),
    runCase("D_cash_250_gift_250_fee_600", { cash: 250, gift: 250, fee: 600 }, { actual_balance: -100, gift_balance: 0 }),
    runCase("E_cash_120_gift_250_fee_370", { cash: 120, gift: 250, fee: 370 }, { actual_balance: 0, gift_balance: 0 }),
    runCase("F_cash_100_gift_300_fee_250", { cash: 100, gift: 300, fee: 250 }, { actual_balance: 0, gift_balance: 150 }),
  ];

  const realSequence = calculateStudentAccountTimeline({
    studentName: "秦小沫",
    monthKey: "2026-06-01",
    openingActual: -1270,
    openingGift: 0,
    details: [
      lesson(370, "2026-06-07", 2814),
      lesson(370, "2026-06-10", 2845),
      lesson(370, "2026-06-12", 2847),
      lesson(370, "2026-06-13", 2853),
    ],
    recharges: [
      {
        id: 807,
        recharge_date: "2026-06-19",
        cur_recharge: 2500,
        cur_gift: 250,
      },
    ],
    trace: true,
  });
  const realSequenceExpected = {
    total_fee: 1480,
    actual_consumption: 1230,
    gift_consumption: 250,
    actual_balance: 0,
    gift_balance: 0,
  };
  for (const [field, expected] of Object.entries(realSequenceExpected)) {
    if (num(realSequence[field]) !== expected) {
      throw new Error(`G_qin_xiaomo_real_sequence failed: ${field} expected ${expected}, got ${realSequence[field]}`);
    }
  }
  const realSequenceInvariant = (realSequence.trace || [])
    .flatMap((event) => event.invariant_issues || []);
  if (realSequenceInvariant.length) {
    throw new Error(`G_qin_xiaomo_real_sequence invariant failed: ${JSON.stringify(realSequenceInvariant)}`);
  }
  const repairEvent = (realSequence.trace || []).find((event) => (
    event.type === "recharge"
    && event.id === 807
    && num(event.debt_settlement?.gift_offset) === 250
  ));
  if (!repairEvent) {
    throw new Error(`G_qin_xiaomo_real_sequence missing recharge debt settlement: ${JSON.stringify(realSequence.trace)}`);
  }
  results.push({
    name: "G_qin_xiaomo_real_sequence",
    ...realSequenceExpected,
    recharge_debt_settlement: repairEvent.debt_settlement,
  });

  const ledger = [];
  addStudentAccountBatch(ledger, {
    id: 1,
    recharge_date: "2026-06-01",
    cur_recharge: 100,
    cur_gift: 50,
  }, "2026-06-01");
  addStudentAccountBatch(ledger, {
    id: 2,
    recharge_date: "2026-06-02",
    cur_recharge: 200,
    cur_gift: 100,
  }, "2026-06-01");
  const charge = consumeStudentBalance(ledger, 180);
  const balance = studentAccountBatchBalance(ledger);
  const fcfsPassed = ledger.length === 2
    && num(ledger[0].actual_balance) === 0
    && num(ledger[0].gift_balance) === 0
    && num(ledger[1].actual_balance) === 170
    && num(ledger[1].gift_balance) === 100
    && balance.actual === 170
    && balance.gift === 100;
  if (!fcfsPassed) throw new Error(`H_fcfs failed: ${JSON.stringify({ ledger, charge, balance })}`);
  results.push({
    name: "H_fcfs",
    actual_balance: balance.actual,
    gift_balance: balance.gift,
    ledger,
    cashUsed: charge.cashUsed,
    giftUsed: charge.giftUsed,
    debt: charge.debt,
  });
  const invariantTypes = new Set(studentBalanceInvariantIssues([
    { student_name: "正现负赠", actual_balance: 250, gift_balance: -250 },
    { student_name: "负现正赠", actual_balance: -100, gift_balance: 100 },
    { student_name: "现金非数值", actual_balance: "invalid", gift_balance: 0 },
    { student_name: "赠送非数值", actual_balance: 0, gift_balance: "invalid" },
  ], "2026-06-01").map((issue) => issue.type));
  const expectedInvariantTypes = [
    "cash_positive_gift_negative",
    "cash_negative_gift_positive",
    "cash_balance_not_numeric",
    "gift_balance_not_numeric",
  ];
  if (!expectedInvariantTypes.every((type) => invariantTypes.has(type))) {
    throw new Error(`I_invariant_scanner failed: ${JSON.stringify([...invariantTypes])}`);
  }
  results.push({ name: "I_invariant_scanner", issue_types: [...invariantTypes].sort() });

  const pricingLookups = feePricingLookups();
  let pricingComparisonCount = 0;
  for (const lessonRow of all("SELECT * FROM lessons ORDER BY id")) {
    const studentNames = splitStudents(lessonRow.student_names);
    for (const studentName of studentNames) {
      const input = {
        studentName,
        subject: lessonRow.subject,
        grade: lessonRow.grade,
        studentCount: studentNames.length,
        lessonId: lessonRow.id,
        status: deriveStatus(lessonRow),
        studentNames: lessonRow.student_names,
      };
      const direct = unitPriceFor(input);
      const preloaded = unitPriceFor(input, pricingLookups);
      const fields = ["unit_price", "source", "rule_price", "pricing_rule_id"];
      if (fields.some((field) => direct[field] !== preloaded[field])) {
        throw new Error(`J_fee_pricing_lookup_parity failed: ${JSON.stringify({ input, direct, preloaded })}`);
      }
      pricingComparisonCount += 1;
    }
  }
  results.push({ name: "J_fee_pricing_lookup_parity", compared_student_lessons: pricingComparisonCount });
  return results;
}

function buildStudentBalanceTrace(studentName) {
  const name = text(studentName);
  if (!name) return null;
  const profile = get("SELECT id, name, grade, status, joined_at, left_at FROM students WHERE name = ?", [name]);
  const openingRows = all(
    `SELECT id, student_name, grade, opening_actual_balance, opening_gift_balance, notes, created_at, updated_at
     FROM student_opening_balances
     WHERE student_name = ?
     ORDER BY id`,
    [name],
  );
  const recharges = all(
    `SELECT id, month_key, recharge_date, student_name, grade, prev_actual, prev_gift, cur_recharge, cur_gift, notes, source
     FROM recharge_records
     WHERE student_name = ? AND ${REAL_RECHARGE_SQL}
     ORDER BY month_key, recharge_date, id`,
    [name],
  );
  const opening = openingBalanceMap().get(name) || {};
  let actualBalance = moneyRound(opening.actual_balance);
  let giftBalance = moneyRound(opening.gift_balance);
  const months = [];
  const courseRows = [];
  const allInvariantEvents = [];
  const monthKeys = allPartitionedMonths().sort((a, b) => a.localeCompare(b));
  const rechargesByMonth = new Map();
  for (const recharge of recharges) {
    if (!rechargesByMonth.has(recharge.month_key)) rechargesByMonth.set(recharge.month_key, []);
    rechargesByMonth.get(recharge.month_key).push(recharge);
  }

  for (const monthKey of monthKeys) {
    const details = feeDetails(monthKey).filter((row) => row.student_name === name);
    courseRows.push(...details.map((row) => ({
      id: row.lesson_id,
      date: row.date,
      status: row.status,
      lesson_status: row.lesson_status,
      course_status: row.course_status,
      time: row.time_slot,
      teacher: row.teacher_name,
      subject: row.subject,
      grade: row.grade,
      fee: row.unit_price,
      effective: row.effective,
      price_source: row.price_source,
    })));
    const monthRecharges = rechargesByMonth.get(monthKey) || [];
    const account = calculateStudentAccountTimeline({
      studentName: name,
      monthKey,
      details,
      recharges: monthRecharges,
      openingActual: actualBalance,
      openingGift: giftBalance,
      trace: true,
    });
    const events = account.trace || [];
    for (const event of events) {
      for (const issueType of event.invariant_issues || []) {
        allInvariantEvents.push({
          month_key: monthKey,
          student_name: name,
          issue_type: issueType,
          event,
        });
      }
    }
    months.push({
      month_key: monthKey,
      prev_actual: actualBalance,
      prev_gift: giftBalance,
      cur_recharge: account.cur_recharge,
      cur_gift: account.cur_gift,
      lesson_count: account.lesson_count,
      total_fee: account.total_fee,
      actual_consumption: account.actual_consumption,
      gift_consumption: account.gift_consumption,
      actual_balance: account.actual_balance,
      gift_balance: account.gift_balance,
      debt: account.debt,
      warnings: account.balance_warnings,
      events,
    });
    actualBalance = account.actual_balance;
    giftBalance = account.gift_balance;
  }

  return {
    student_name: name,
    profile: profile || null,
    opening_balances: openingRows,
    recharges,
    courses: courseRows,
    months,
    invariant_issue_count: allInvariantEvents.length,
    invariant_events: allInvariantEvents,
    first_invariant_event: allInvariantEvents[0] || null,
  };
}

function scanAllStudentBalances() {
  const months = allPartitionedMonths().sort((a, b) => a.localeCompare(b));
  const results = [];
  const issues = [];
  const normalizedWarnings = [];
  const traceCache = new Map();
  const traceFor = (studentName) => {
    if (!traceCache.has(studentName)) traceCache.set(studentName, buildStudentBalanceTrace(studentName));
    return traceCache.get(studentName);
  };
  for (const monthKey of months) {
    const rows = studentSummary(feeDetails(monthKey), monthKey, true);
    const monthIssues = studentBalanceInvariantIssues(rows, monthKey).map((issue) => {
      const trace = traceFor(issue.student_name);
      return {
        ...issue,
        key_events: trace?.months.find((item) => item.month_key === monthKey)?.events || [],
      };
    });
    const monthWarnings = rows.flatMap((row) => (row.balance_warnings || []).map((warning) => ({
      month_key: monthKey,
      student_name: row.student_name,
      ...warning,
    })));
    issues.push(...monthIssues);
    normalizedWarnings.push(...monthWarnings);
    results.push({
      month_key: monthKey,
      students: rows.length,
      issue_count: monthIssues.length,
      normalized_warning_count: monthWarnings.length,
    });
  }
  const realDataRegressions = [];
  for (const studentName of ["秦小沫"]) {
    if (!get("SELECT id FROM students WHERE name = ?", [studentName])) continue;
    const trace = traceFor(studentName);
    const finalMonth = trace?.months[trace.months.length - 1] || {};
    const passed = !trace?.invariant_issue_count
      && !(num(finalMonth.actual_balance) < 0 && num(finalMonth.gift_balance) > 0)
      && num(finalMonth.gift_balance) >= 0;
    realDataRegressions.push({
      student_name: studentName,
      passed,
      final_month: finalMonth.month_key || "",
      actual_balance: num(finalMonth.actual_balance),
      gift_balance: num(finalMonth.gift_balance),
      invariant_issue_count: num(trace?.invariant_issue_count),
      repair_events: (trace?.months || []).flatMap((month) => month.events
        .filter((event) => num(event.debt_settlement?.gift_offset) > 0)
        .map((event) => ({ month_key: month.month_key, ...event }))),
    });
    if (!passed) {
      issues.push({
        type: "real_data_regression_failed",
        student_name: studentName,
        month_key: finalMonth.month_key || "",
        actual_balance: num(finalMonth.actual_balance),
        gift_balance: num(finalMonth.gift_balance),
        key_events: finalMonth.events || [],
      });
    }
  }
  return {
    ok: issues.length === 0,
    months: results,
    issue_count: issues.length,
    normalized_warning_count: normalizedWarnings.length,
    issues,
    normalized_warnings: normalizedWarnings,
    real_data_regressions: realDataRegressions,
  };
}

if (process.argv.includes("--verify-student-balances")) {
  try {
    console.log(JSON.stringify({ ok: true, cases: verifyStudentBalanceCases() }, null, 2));
    db.close();
    process.exit(0);
  } catch (error) {
    console.error(error.stack || error.message || error);
    db.close();
    process.exit(1);
  }
}

if (process.argv.includes("--audit-student-balances")) {
  const report = scanAllStudentBalances();
  console.log(JSON.stringify(report, null, 2));
  db.close();
  process.exit(report.ok ? 0 : 1);
}

const traceStudentArgument = process.argv.find((arg) => arg === "--trace-student-balance" || arg.startsWith("--trace-student-balance="));
if (traceStudentArgument) {
  const inlineName = traceStudentArgument.includes("=") ? traceStudentArgument.slice(traceStudentArgument.indexOf("=") + 1) : "";
  const argumentIndex = process.argv.indexOf(traceStudentArgument);
  const followingName = argumentIndex >= 0 ? text(process.argv[argumentIndex + 1]) : "";
  const studentName = text(inlineName) || (followingName.startsWith("--") ? "" : followingName) || "秦小沫";
  const report = buildStudentBalanceTrace(studentName);
  console.log(JSON.stringify(report || { student_name: studentName, error: "student not found" }, null, 2));
  db.close();
  process.exit(report?.profile ? 0 : 1);
}

const server = http.createServer(async (req, res) => {
  try {
    setSecurityHeaders(res);
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    return await serveStatic(req, res, url);
  } catch (error) {
    console.error(error);
    sendError(res, error.status || 500, error.message || "Internal server error");
  } finally {
    // A read can repopulate old balances while this request is awaiting its body.
    if (req.invalidatesDerivedCache) clearDerivedCache("write completed");
  }
});

const recoveredBackupJobs = backupService().recoverInterruptedJobs();
if (recoveredBackupJobs.length) console.warn(`Recovered interrupted backup jobs: ${recoveredBackupJobs.join(",")}`);

server.listen(port, process.env.HOST || undefined, () => {
  console.log(`App version: ${APP_VERSION}`);
  console.log(`黎明教育课程管理系统: http://localhost:${port}`);
  console.log(`SQLite: ${dbPath}`);
  console.log(`Runtime: pid=${process.pid}; cwd=${process.cwd()}; environment=${process.env.NODE_ENV || 'development (default)'}`);
  console.log(`Git: ${APP_GIT_COMMIT || 'unavailable'}${APP_SOURCE_DIRTY ? ' (working tree modified at startup)' : ''}`);
  console.log(`Database config: DATA_DIR=${process.env.DATA_DIR ? 'explicit' : 'default'}; DB_PATH=${process.env.DB_PATH ? 'explicit' : 'default'}; custody=initialized`);
  if (process.env.DATA_DIR || process.env.DB_PATH) console.log('数据库路径已被环境变量覆盖；导入前请核对上方 SQLite 路径。');
});

const backupScheduler = startBackupScheduler({ dbPath, dataDir });
server.on("close", () => backupScheduler.stop());
