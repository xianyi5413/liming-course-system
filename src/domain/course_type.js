const { splitStoredStudents, normalizeStoredStudentSet } = require('./teacher_salary_rule');
const { parseTimeRange } = require('./lesson_time');
const { validDate } = require('./salary_workflow');

const text = value => String(value ?? '').trim();

const COURSE_TYPE_GRADES = Object.freeze({ 初一: 'junior', 初二: 'junior', 初三: 'junior', 高一: 'senior', 高二: 'senior', 高三: 'senior' });
const COURSE_TYPE_DEFAULTS = Object.freeze({ junior: ['1V1', '1V2', '小班课'], senior: ['1V1', '1V2', '1V3', '小班课'] });
function defaultCourseType(grade, students) {
  const scope = COURSE_TYPE_GRADES[String(grade || '').trim()];
  const count = splitStoredStudents(normalizeStoredStudentSet(students)).length;
  if (!scope || !count) return '';
  return count <= (scope === 'junior' ? 2 : 3) ? `1V${count}` : '小班课';
}
function courseTypeOptions(grade, settings = {}) {
  const scope = COURSE_TYPE_GRADES[String(grade || '').trim()];
  if (!scope) return [];
  let custom = settings[`custom_course_types_${scope}`] || [];
  if (typeof custom === 'string') { try { custom = JSON.parse(custom); } catch { custom = []; } }
  return [...new Set([...COURSE_TYPE_DEFAULTS[scope], ...(Array.isArray(custom) ? custom : [])].map(v => String(v).trim()).filter(value => value && !(scope === 'junior' && value === '1V3')))];
}

function classGroupIdentity(row = {}) {
  const teacher = text(row.teacher || row.teacher_name);
  const grade = text(row.grade);
  const subject = text(row.subject);
  const studentsKey = normalizeStoredStudentSet(row.students_key || row.student_names || row.students_display);
  return { teacher, grade, subject, students_key: studentsKey, students_display: studentsKey };
}

function classGroupLookupKey(row = {}) {
  return identityKey(classGroupIdentity(row));
}

function identityKey(identity) {
  return [identity.teacher, identity.grade, identity.subject, identity.students_key].join('\u0001');
}

function compareHistoryOrder(left, right) {
  return left.date.localeCompare(right.date) || left.time - right.time || left.id - right.id;
}

// One immutable index per write operation. Each type has a sorted timeline, so
// a batch queries only matching types with binary searches, never the full table.
function buildCourseTypeHistory(rows, settings = {}) {
  const groups = new Map();
  const byId = new Map();
  const choices = new Map();
  for (const row of rows || []) {
    const identity = classGroupIdentity(row);
    const date = text(row.date), type = text(row.course_type), id = Number(row.id);
    if (!identity.teacher || !identity.grade || !identity.subject || !identity.students_key
      || !validDate(date) || !Number.isSafeInteger(id) || id <= 0 || row.deleted_at || row.deleted === true) continue;
    if (!choices.has(identity.grade)) choices.set(identity.grade, new Set(courseTypeOptions(identity.grade, settings)));
    if (!choices.get(identity.grade).has(type)) continue;
    const key = identityKey(identity);
    if (!groups.has(key)) groups.set(key, new Map());
    const types = groups.get(key);
    if (!types.has(type)) types.set(type, []);
    // Unknown times can contribute on earlier dates, but never on the target day.
    const entry = { date, time: parseTimeRange(row.time_slot)?.start ?? Infinity, id, key, type };
    types.get(type).push(entry);
    byId.set(id, entry);
  }
  for (const types of groups.values()) for (const timeline of types.values()) timeline.sort(compareHistoryOrder);

  return function historyCourseType(data, excludeId = null) {
    const date = text(data.date);
    if (!validDate(date)) return '';
    const key = classGroupLookupKey(data), types = groups.get(key);
    if (!types) return '';
    const currentId = Number(excludeId);
    const boundary = { date, time: parseTimeRange(data.time_slot)?.start ?? -Infinity,
      id: Number.isSafeInteger(currentId) && currentId > 0 ? currentId : Infinity };
    const excluded = byId.get(currentId);
    let winner = '', highestCount = 0, latest = null;
    for (const [type, timeline] of types) {
      let low = 0, high = timeline.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (compareHistoryOrder(timeline[middle], boundary) < 0) low = middle + 1;
        else high = middle;
      }
      const omit = excluded?.key === key && excluded.type === type && compareHistoryOrder(excluded, boundary) < 0;
      const count = low - Number(omit);
      if (!count) continue;
      const last = timeline[low - 1].id === currentId ? timeline[low - 2] : timeline[low - 1];
      if (count > highestCount || (count === highestCount && compareHistoryOrder(last, latest) > 0)) {
        winner = type; highestCount = count; latest = last;
      }
    }
    return winner;
  };
}
function migrateCourseTypes(db, { backfill = true } = {}) {
  const report = { lessons: 0, class_groups: 0 };
  db.exec('SAVEPOINT course_types_migration');
  try {
    for (const [table, students] of [['lessons', 'student_names'], ['class_groups', 'students_key']]) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
      if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === 'course_type')) db.exec(`ALTER TABLE ${table} ADD COLUMN course_type TEXT DEFAULT ''`);
      if (table === 'lessons') {
        if (!db.prepare('PRAGMA table_info(lessons)').all().some(c => c.name === 'course_type_source')) {
          db.exec("ALTER TABLE lessons ADD COLUMN course_type_source TEXT NOT NULL DEFAULT ''");
          // Existing nonempty types have unknown provenance; preserve them.
          db.exec("UPDATE lessons SET course_type_source='legacy' WHERE TRIM(COALESCE(course_type,''))<>''");
        }
      }
      if (!backfill) continue;
      const update = db.prepare(`UPDATE ${table} SET course_type=? WHERE id=? AND TRIM(COALESCE(course_type,''))=''`);
      for (const row of db.prepare(`SELECT id,grade,${students} AS students FROM ${table} WHERE TRIM(COALESCE(course_type,''))=''`).all()) {
        const value = defaultCourseType(row.grade, row.students);
        if (value) report[table] += Number(update.run(value, row.id).changes);
      }
    }
    if (backfill && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lessons'").get()) db.exec("UPDATE lessons SET course_type_source='auto' WHERE course_type_source='' AND TRIM(COALESCE(course_type,''))<>''");
    db.exec('RELEASE course_types_migration');
    return report;
  } catch (error) { db.exec('ROLLBACK TO course_types_migration; RELEASE course_types_migration'); throw error; }
}
module.exports = { COURSE_TYPE_GRADES, COURSE_TYPE_DEFAULTS, defaultCourseType, courseTypeOptions, classGroupIdentity, classGroupLookupKey, buildCourseTypeHistory, migrateCourseTypes };
