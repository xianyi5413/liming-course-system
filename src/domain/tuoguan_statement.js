const { account } = require('./tuoguan_account');

const beijingToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '1900-01-01'
    && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
}
function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function monthsBetween(start, end) {
  const months = [];
  for (let month = start.slice(0, 7); month <= end.slice(0, 7);) {
    months.push(month);
    if (month === end.slice(0, 7)) break;
    const [year, m] = month.split('-').map(Number);
    month = new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 7);
  }
  return months;
}
function statement(store, id, { mode = 'all', start = '', end = '', today = beijingToday() } = {}) {
  const student = Number.isSafeInteger(id) && store.get('SELECT id,name,grade FROM tg_students WHERE id=?', id);
  if (!student) fail('托管学生不存在', 404);
  if (!['all', 'range'].includes(mode)) fail('日期范围模式无效');
  const periods = store.all('SELECT start_date,end_date,grade FROM tg_periods WHERE student_id=? ORDER BY start_date,id', id);
  if (mode === 'all') {
    const evidence = store.get('SELECT MIN(date) first,MAX(date) last FROM tg_attendance WHERE student_id=? AND date<=?', id, today);
    const starts = periods.filter(p => p.start_date <= today).map(p => p.start_date);
    const ends = periods.filter(p => p.start_date <= today).map(p => !p.end_date || p.end_date > today ? today : p.end_date);
    if (evidence.first) { starts.push(evidence.first); ends.push(evidence.last); }
    start = starts.sort()[0] || '';
    end = ends.sort().at(-1) || '';
  } else {
    if (!validDate(start) || !validDate(end)) fail('请选择有效的开始和结束日期');
    if (start > end) fail('开始日期不能晚于结束日期');
  }
  const range = { mode, start, end, empty: !start || !end };
  if (range.empty) return { student, range, summary: null, attendance: [], records: [], months: [], grades: [], periods: [] };
  const previous = new Date(Date.parse(start + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  const ledger = store.all('SELECT * FROM tg_ledger WHERE student_id=? AND date<=? ORDER BY date,id', id, end);
  const opening = account(ledger, previous.slice(0, 7), previous);
  const closing = account(ledger, end.slice(0, 7), end, { rangeStart: start });
  const summary = {
    ...closing.range,
    opening_actual: opening.actual_balance, opening_gift: opening.gift_balance,
    actual_balance: closing.actual_balance, gift_balance: closing.gift_balance,
    unpaid_current_fee: closing.unpaid_current_fee,
    unpaid_balance: Math.max(0, -closing.actual_balance),
  };
  const attendance = store.all('SELECT student_id,date,status,notes,raw_status,grade FROM tg_attendance WHERE student_id=? AND date BETWEEN ? AND ? ORDER BY date', id, start, end);
  const records = ledger.filter(r => !r.voided_at && r.date >= start && r.attendance_id == null && ['充值', '退款'].includes(r.kind))
    .map(r => ({ date: r.date, kind: r.kind, actual_amount: r.actual_amount ?? r.amount, gift_amount: r.gift_amount ?? 0, method: r.method, notes: r.notes }));
  const stages = periods.filter(p => p.start_date <= end && (!p.end_date || p.end_date >= start));
  const grades = [...new Set([...stages.map(p => p.grade), ...attendance.map(a => a.grade)].filter(Boolean))];
  return { student, range, summary, attendance, records, months: monthsBetween(start, end), grades, periods: stages };
}
module.exports = { statement, validDate, monthsBetween, beijingToday };
