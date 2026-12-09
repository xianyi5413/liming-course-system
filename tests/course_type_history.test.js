'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { defaultCourseType, classGroupIdentity, classGroupLookupKey, buildCourseTypeHistory } = require('../src/domain/course_type');

const base = { teacher_name: '合成老师', grade: '高三', subject: '数学', student_names: '甲、乙、丙' };
const lesson = (id, course_type, extra = {}) => ({ ...base, id, course_type, date: '2025-09-01', time_slot: '09:00-11:00', ...extra });
const target = (extra = {}) => ({ ...base, date: '2026-12-01', time_slot: '13:00-15:00', ...extra });

test('new class fallback retains grade rules and counts the normalized effective set', () => {
  for (const grade of ['初一', '初二', '初三', '高一', '高二', '高三']) {
    for (let count = 1; count <= 5; count++) {
      const students = Array.from({ length: count }, (_, index) => `合成${index}`);
      const expected = count <= (grade.startsWith('初') ? 2 : 3) ? `1V${count}` : '小班课';
      assert.equal(defaultCourseType(grade, [...students, ...students]), expected);
    }
  }
  assert.equal(defaultCourseType('新高三', ['甲']), '');
  assert.equal(defaultCourseType('高三', []), '');
  assert.equal(defaultCourseType('初三', '甲 乙、甲乙, 丙；丙'), '1V2');
  assert.equal(buildCourseTypeHistory([])(target()), '');
});

test('class identity reuses set normalization across order, delimiters, duplicates and metadata aliases', () => {
  const stored = classGroupIdentity(base);
  const shuffled = { teacher: ' 合成老师 ', grade: '高三', subject: '数学', students_key: '["丙","甲","乙","甲"]' };
  assert.deepEqual(classGroupIdentity(shuffled), stored);
  assert.equal(classGroupLookupKey({ ...base, student_names: ' 丙；乙，甲\n丙' }), classGroupLookupKey(base));
  const history = buildCourseTypeHistory([lesson(1, '小班课')]);
  assert.equal(history({ ...target(), ...shuffled }), '小班课');
  for (const change of [{ teacher_name: '其他老师' }, { grade: '高二' }, { subject: '物理' }, { student_names: '甲、乙' }]) {
    assert.equal(history(target(change)), '', JSON.stringify(change));
  }
});

test('whole-history mode selects frequency rather than class metadata, latest-only or lesson status', () => {
  const rows = [
    lesson(1, '小班课', { date: '2024-01-01', status: '请假' }),
    lesson(2, '小班课', { date: '2025-01-01', status: '未缴费' }),
    lesson(3, '1V3', { date: '2026-11-01', status: '已上' }),
  ];
  assert.equal(buildCourseTypeHistory(rows)(target()), '小班课');
  const junior = rows.map(row => ({ ...row, grade: '初二', student_names: '甲、乙', course_type: row.course_type === '1V3' ? '1V2' : row.course_type }));
  assert.equal(buildCourseTypeHistory(junior)(target({ grade: '初二', student_names: '乙,甲' })), '小班课');
  const senior = [...rows, lesson(4, '1V3'), lesson(5, '1V3')];
  assert.equal(buildCourseTypeHistory(senior)(target()), '1V3');
});

test('equal frequencies choose the latest date, start time and stable ID regardless of input order', () => {
  const cases = [
    [lesson(8, '小班课', { date: '2026-01-01' }), lesson(2, '1V3', { date: '2026-02-01' })],
    [lesson(8, '小班课', { time_slot: '9-11' }), lesson(2, '1V3', { time_slot: '13：00至15：00' })],
    [lesson(2, '小班课'), lesson(8, '1V3')],
  ];
  for (const rows of cases) {
    assert.equal(buildCourseTypeHistory(rows)(target()), '1V3');
    assert.equal(buildCourseTypeHistory([...rows].reverse())(target()), '1V3');
  }
});

test('future and same-day later lessons are excluded; equal start time uses the editing ID boundary', () => {
  const rows = [
    lesson(1, '小班课', { date: '2026-12-01', time_slot: '09:00-11:00' }),
    lesson(5, '1V3', { date: '2026-12-01', time_slot: '13:00-15:00' }),
    lesson(9, '1V3', { date: '2026-12-01', time_slot: '15:00-17:00' }),
    lesson(10, '1V3', { date: '2027-01-01' }),
  ];
  const history = buildCourseTypeHistory(rows);
  assert.equal(history(target({ time_slot: '11-13' })), '小班课');
  assert.equal(history(target(), 5), '小班课');
  assert.equal(history(target(), 4), '小班课');
  assert.equal(history(target()), '1V3');
  assert.equal(history(target({ date: '2026-11-01' })), '');
});

test('editing excludes the original row even after its date moves, while its batch snapshot stays immutable', () => {
  const rows = [lesson(1, '小班课'), lesson(2, '1V3', { date: '2025-10-01' })];
  const history = buildCourseTypeHistory(rows);
  assert.equal(history(target()), '1V3');
  assert.equal(history(target(), 2), '小班课');
  assert.equal(history(target(), 1), '1V3');
  rows.push(lesson(3, '小班课'), lesson(4, '小班课'));
  rows[1].course_type = '小班课';
  assert.equal(history(target()), '1V3', 'new batch rows and mutations do not change the captured operation history');
  assert.equal(buildCourseTypeHistory(rows)(target()), '小班课', 'the next operation observes persisted changes');
});

test('only current valid types participate, including custom types, without mutating retired history', () => {
  const rows = [lesson(1, '高中特训'), lesson(2, '高中特训'), lesson(3, '1V3')];
  const original = structuredClone(rows);
  assert.equal(buildCourseTypeHistory(rows, { custom_course_types_senior: '["高中特训"]' })(target()), '高中特训');
  assert.equal(buildCourseTypeHistory(rows)(target()), '1V3');
  assert.equal(buildCourseTypeHistory(rows.slice(0, 2))(target()), '');
  assert.equal(buildCourseTypeHistory([lesson(4, '1V3', { grade: '初二' })])(target({ grade: '初二' })), '');
  assert.deepEqual(rows, original);
});

test('deleted, empty, invalid-date and incomplete identities do not vote; unknown times use earlier dates only', () => {
  const ignored = [
    lesson(1, '小班课', { deleted_at: '2026-11-01' }),
    lesson(2, '小班课', { deleted: true }),
    lesson(3, ''), lesson(4, '无效课型'),
    lesson(5, '小班课', { date: '2025-02-30' }),
    lesson(6, '小班课', { teacher_name: '' }),
    lesson(7, '小班课', { student_names: '[]' }),
  ];
  assert.equal(buildCourseTypeHistory(ignored)(target()), '');
  const rows = [lesson(8, '1V3', { date: '2026-11-30', time_slot: '待定' }), lesson(9, '小班课', { date: '2026-12-01', time_slot: '待定' })];
  const history = buildCourseTypeHistory(rows);
  assert.equal(history(target()), '1V3');
  assert.equal(history(target({ time_slot: '待定' })), '1V3');
  assert.equal(history(target({ date: '' })), '');
  assert.equal(history(target({ date: '2026-12-02' })), '小班课');
});
