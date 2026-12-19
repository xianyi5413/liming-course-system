// Run against an online SQLite backup, never the running database.
// node scripts/benchmark_system.js <checkout> <snapshot> [api|backup|10000|50000|100000]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync, StatementSync } = require('node:sqlite');
const { fork } = require('node:child_process');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { freePort } = require('../tests/helpers/chrome_cdp');

const round = n => Math.round(n * 100) / 100;
const quantile = (values, p = .5) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function responseDigest(name, body) {
  if (['script', 'styles'].includes(name)) return hash(body);
  // Compare stable fields only. Login audit IDs, current time and write timestamps vary by run.
  const value = JSON.parse(body);
  if (name === 'dashboard') delete value.current_time;
  if (name === 'logs') delete value.items;
  if (name === 'save' || name === 'insert') delete value.updated_at;
  if (name === 'insert') delete value.created_at;
  return hash(JSON.stringify(value));
}

function instrument() {
  const lag = monitorEventLoopDelay({ resolution: 10 });
  let sql = 0, sqlMs = 0, cpu;
  for (const [prototype, methods] of [[DatabaseSync.prototype, ['exec', 'prepare']], [StatementSync.prototype, ['get', 'all', 'run']]]) {
    for (const method of methods) {
      const original = prototype[method];
      prototype[method] = function (...args) {
        const start = performance.now();
        if (method !== 'prepare') sql++;
        try { return original.apply(this, args); }
        finally { sqlMs += performance.now() - start; }
      };
    }
  }
  lag.enable();
  process.on('message', action => {
    if (action === 'reset') {
      sql = sqlMs = 0;
      lag.reset();
      cpu = process.cpuUsage();
      return process.send(true);
    }
    const used = process.cpuUsage(cpu);
    process.send({ sql, sqlMs: round(sqlMs), cpuMs: round((used.user + used.system) / 1000),
      lagMax: round(lag.max / 1e6), peakMiB: round(process.resourceUsage().maxRSS / 1024) });
  });
  require(path.resolve('src/server.js'));
}

function fixture(file, scale) {
  const db = new DatabaseSync(file);
  const password = crypto.randomBytes(18).toString('hex');
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.pbkdf2Sync(password, salt, 120000, 32, 'sha256').toString('hex');
  const owner = db.prepare("SELECT id,username FROM users WHERE role IN ('boss','owner') AND status='active' ORDER BY id LIMIT 1").get();
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(['pbkdf2', salt, digest].join('$'), owner.id);
  db.exec("UPDATE settings SET value='0' WHERE key IN ('full_backup_auto_enabled','full_backup_remote_enabled')");
  const month = db.prepare('SELECT month_key FROM lessons GROUP BY month_key ORDER BY count(*) DESC,month_key LIMIT 1').get().month_key;
  const target = db.prepare("SELECT id,teacher_name,grade,subject,student_names FROM lessons WHERE month_key=? AND course_type<>'' ORDER BY id LIMIT 1").get(month);
  const student = db.prepare('SELECT student_name FROM student_pricing GROUP BY student_name ORDER BY count(*) DESC,student_name LIMIT 1').get().student_name;
  const tg = db.prepare('SELECT student_id,substr(date,1,7) AS month FROM tg_attendance GROUP BY 1,2 ORDER BY count(*) DESC,1,2 LIMIT 1').get();
  const count = () => db.prepare('SELECT COUNT(*) n FROM lessons').get().n;
  if (scale > count()) {
    const seed = db.prepare('SELECT teacher_name,grade,subject,student_names,course_type FROM lessons ORDER BY id').all();
    const add = db.prepare("INSERT INTO lessons(teacher_name,grade,subject,student_names,course_type,course_type_source,date,month_key,time_slot,status) VALUES (?,?,?,?,?,'auto','2024-01-03','2024-01-01','10:00-12:00','待上')");
    db.exec('BEGIN');
    for (let i = count(); i < scale; i++) add.run(...Object.values(seed[i % seed.length]));
    db.exec('COMMIT');
  }
  const size = count();
  db.close();
  return { size, password, username: owner.username, month, tg, target, student };
}

async function main() {
  const [, , checkout, snapshot, mode = 'api'] = process.argv;
  if (!snapshot || !['api', 'backup', '10000', '50000', '100000'].includes(mode) || fs.statSync(snapshot + '-wal', { throwIfNoEntry: false })?.size) {
    throw Error('Provide a closed SQLite snapshot and a supported benchmark mode');
  }
  const root = path.resolve(checkout);
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'liming-system-bench-'));
  const file = path.join(dir, 'isolated.sqlite');
  let server;
  try {
    fs.copyFileSync(snapshot, file, fs.constants.COPYFILE_EXCL);
    const { size, password, username, month, tg, target, student } = fixture(file, Number(mode));
    const port = await freePort();
    const env = { ...process.env, DATA_DIR: dir, DB_PATH: file, PORT: String(port), HOST: '127.0.0.1',
      SESSION_COOKIE_SECURE: 'false', BAIDU_APP_KEY: '', BAIDU_APP_SECRET: '', BAIDU_REDIRECT_URI: '' };
    for (const key of ['APP_GIT_COMMIT', 'APP_VERSION', 'PERF_LOG', 'DERIVED_CACHE_DEBUG']) delete env[key];
    server = fork(__filename, ['probe'], { cwd: root, env, silent: true, windowsHide: true });
    server.stdout.resume();
    server.stderr.resume();
    const base = 'http://127.0.0.1:' + port;
    let cookie = '', version;
    const request = async (url, method = 'GET', data) => {
      const start = performance.now();
      const response = await fetch(base + url, { method, headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(data) });
      const bytes = await response.arrayBuffer();
      const ms = performance.now() - start;
      if (!response.ok) throw Error(method + ' ' + url.split('?')[0].split('/').slice(0, 3).join('/') + ' HTTP ' + response.status);
      if (url === '/api/auth/login') cookie = response.headers.get('set-cookie').split(';')[0];
      return { ms, bytes: bytes.byteLength, body: Buffer.from(bytes), wire: Number(response.headers.get('content-length')) };
    };
    for (let n = 0; n < 600; n++) {
      if (server.exitCode != null) throw Error('Server startup failed');
      try { version = JSON.parse((await request('/api/version')).body); break; } catch { await delay(100); }
    }
    if (!version) throw Error('Server timed out');
    if (!version.git_commit || version.source_dirty) throw Error('Benchmark requires a clean, committed checkout');
    const stats = action => new Promise(resolve => { server.once('message', resolve); server.send(action); });
    await request('/api/auth/login', 'POST', { username, password });
    const results = { mode, size, version, month, rows: {} };
    const measure = async (name, action, n = 5) => {
      await stats('reset');
      const first = await action(0);
      const firstStats = await stats('read');
      await stats('reset');
      const times = [];
      for (let i = 1; i <= n; i++) times.push((await action(i)).ms);
      const totals = await stats('read');
      results.rows[name] = { first: round(first.ms), firstSQL: firstStats.sql, firstSQLms: firstStats.sqlMs, n,
        ms: round(quantile(times)), p95: round(quantile(times, .95)), bytes: first.bytes, wire: first.wire,
        cpuMs: round(totals.cpuMs / n), sql: round(totals.sql / n), sqlMs: round(totals.sqlMs / n), peakMiB: totals.peakMiB,
        hash: responseDigest(name, first.body) };
    };
    const range = 'start=' + month + '&end=' + month.slice(0, 8) + '28';
    const lessons = '/api/lessons-range?' + range;
    if (mode === 'backup') {
      const copy = new DatabaseSync(file, { readOnly: true });
      const cell = copy.prepare("SELECT date,student_id,status,version FROM tg_attendance WHERE student_id=? AND status='出勤' ORDER BY date DESC LIMIT 1").get(tg.student_id);
      copy.close();
      if (process.env.BENCH_PID_FILE) fs.writeFileSync(process.env.BENCH_PID_FILE, String(server.pid));
      await request(lessons);
      await stats('reset');
      const started = performance.now();
      // Give the delay monitor a timer tick before starting synchronous baseline work.
      await delay(30);
      const backup = request('/api/data-center/backups', 'POST', {});
      const writes = Promise.all([
        delay(300).then(() => request('/api/tuoguan/attendance', 'POST', { request_id: crypto.randomUUID(), date: cell.date, rows: [{ ...cell, notes: 'benchmark' }] })),
        delay(700).then(() => request('/api/recharges', 'POST', { student_name: student, grade: target.grade, recharge_date: month, cur_recharge: 100, cur_gift: 10 })),
      ]);
      const jobs = Promise.allSettled(Array.from({ length: 40 }, async (_, i) => {
        await delay(50 * (i + 1));
        return request(lessons);
      }));
      const [result, [attendance, recharge]] = await Promise.all([backup, writes]);
      results.writes = { attendanceMs: round(attendance.ms), rechargeMs: round(recharge.ms) };
      const times = (await jobs).filter(r => r.status === 'fulfilled').map(r => r.value.ms);
      if (JSON.parse(result.body).record.status !== 'success') throw Error('Backup not published');
      results.backup = { ms: round(result.ms), total: round(performance.now() - started), n: times.length,
        errors: 40 - times.length, median: round(quantile(times)), p95: round(quantile(times, .95)), ...await stats('read') };
    } else {
      if (mode === 'api') {
        const endpoints = {
          lite: '/api/bootstrap?lite=1&month=' + month, dashboard: '/api/dashboard?month=' + month + '&' + range,
          full: '/api/bootstrap?month=' + month, finance: '/api/finance-summary?' + range,
          query: '/api/student/' + encodeURIComponent(student) + '/statement?' + range,
          pricing: '/api/student-pricing-query?student=' + encodeURIComponent(student) + '&' + range,
          classes: '/api/class-groups', teachers: '/api/teachers', students: '/api/students',
          salaryRules: '/api/teacher-salary-rules', recharges: '/api/recharges?month=' + month, logs: '/api/operation-logs',
          tgStatement: '/api/tuoguan/student-statement?student_id=' + tg.student_id,
          ...Object.fromEntries(['tgAttendance', 'tgStudents', 'tgLedger', 'tgSummary', 'tgSettings'].map(view =>
            [view, '/api/tuoguan/snapshot?view=' + view + '&month=' + tg.month])),
          script: '/app.js', styles: '/styles.css'
        };
        for (const [name, url] of Object.entries(endpoints)) await measure(name, () => request(url));
      }
      await measure('lessons', () => request(lessons), 25);
      await measure('save', i => request('/api/lessons/' + target.id, 'PATCH', { notes: 'benchmark-' + i, allow_conflicts: true }));
      const { id, ...identity } = target;
      await measure('insert', () => request('/api/lessons', 'POST', { ...identity, date: '2027-01-03', month_key: '2027-01-01',
        time_slot: '10:00-12:00', allow_conflicts: true, status: '待上' }));
    }
    console.log(JSON.stringify(results));
  } finally {
    if (server && server.exitCode == null) {
      const closed = new Promise(resolve => server.once('exit', resolve));
      server.kill();
      await closed;
    }
    fs.rmSync(dir, { recursive: true, maxRetries: 10, retryDelay: 150 });
  }
}
if (process.argv[2] === 'probe') instrument();
else main().catch(error => { console.error(error.message); process.exitCode = 1; });
