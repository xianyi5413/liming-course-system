const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const { before, after, test } = require("node:test");
const { BackupBatchDownloads, downloadPolicy, backupTask } = require("../src/backup/batch_download");
const { BackupService } = require("../src/backup/backup_service");
const { BaiduBackupManager, BaiduClient } = require("../src/backup/baidu_provider");
const { exportFullData } = require("../src/excel/full_backup");
const { readZip, zipStore } = require("../src/excel/xlsx_codec");
const { freePort } = require("./helpers/chrome_cdp");

const root = path.resolve(__dirname, "..");
let tempRoot; let database; let service; let bytes; let digest; let records; let server; let port;
before(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liming-download-test-")); database = path.join(tempRoot, "isolated.sqlite");
  const env = { ...process.env, DATA_DIR: tempRoot, DB_PATH: database, SESSION_COOKIE_SECURE: "false", BAIDU_APP_KEY: "", BAIDU_APP_SECRET: "", BAIDU_REDIRECT_URI: "" };
  const initialized = spawnSync(process.execPath, ["src/server.js", "--init-db"], { cwd: root, env, encoding: "utf8" }); assert.equal(initialized.status, 0, initialized.stderr);
  service = new BackupService({ dataDir: tempRoot, dbPath: database }); service.ensureRoot();
  const source = path.join(service.root, "source.xlsx"); exportFullData({ dbPath: database, outputPath: source }); bytes = fs.readFileSync(source); digest = crypto.createHash("sha256").update(bytes).digest("hex");
  const db = service.database();
  const password = db.prepare("SELECT password_hash FROM users WHERE username='boss'").get().password_hash;
  for (const username of ["download-reader", "other-reader"]) {
    const added = db.prepare("INSERT INTO users(username,display_name,role,readonly_override,password_hash,status,permission_override_enabled) VALUES (?,?,'teacher',1,?,'active',1)").run(username, username, password);
    db.prepare("INSERT INTO user_page_permissions(user_id,permission_key,enabled) VALUES (?,'audit',1)").run(added.lastInsertRowid);
  }
  const insert = (filename, relative, options = {}) => {
    const id = Number(db.prepare(`INSERT INTO backup_records(backup_type,filename,file_path,file_size,status,backup_format,trigger,retention_class,managed_relative_path,sha256,verified_at,pinned,remote_status,remote_path,remote_checksum_path,remote_file_id,remote_checksum_file_id,job_status)
      VALUES ('manual',?,?,?,'success',?,?,?,?,?,CURRENT_TIMESTAMP,?,?,?,?,?,?,?)`).run(filename, options.filePath || "", bytes.length, options.legacy ? "legacy_core_zip" : "full_data_excel", options.remote ? "remote_manual" : "manual", options.remote ? "remote" : "manual", relative, options.badHash ? "a".repeat(64) : options.legacy ? "" : digest, options.pinned ? 1 : 0, options.remote ? "success" : "not_configured", options.remote ? "/apps/test/remote.xlsx" : "", options.remote ? "/apps/test/remote.xlsx.sha256" : "", options.remote ? "101" : "", options.remote ? "102" : "", options.busy ? "exporting" : "").lastInsertRowid);
    if (relative && !options.missing && !options.remote) { const file = path.join(tempRoot, relative); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); }
    return id;
  };
  const legacyPath = path.join(tempRoot, "backups", "archive.zip"); fs.writeFileSync(legacyPath, zipStore([{ name: "legacy.json", data: Buffer.from("{}") }]));
  records = {
    first: insert("同名备份.xlsx", "backups/full-excel/a/same.xlsx", { pinned: true }),
    second: insert("同名备份.xlsx", "backups/full-excel/b/same.xlsx"),
    missing: insert("missing.xlsx", "backups/full-excel/missing.xlsx", { missing: true }),
    bad: insert("bad.xlsx", "backups/full-excel/bad.xlsx", { badHash: true }),
    remote: insert("remote.xlsx", "backups/full-excel/removed-local.xlsx", { remote: true }),
    busy: insert("busy.xlsx", "backups/full-excel/busy.xlsx", { busy: true }),
    legacy: insert("archive.zip", "", { legacy: true, filePath: legacyPath }),
    unsafe: insert("unsafe.xlsx", "../outside.xlsx", { missing: true }),
  };
  db.prepare("UPDATE backup_records SET job_pid=? WHERE id=?").run(process.pid, records.busy);
  // Match cleanupLocalRecord(): only the local copy is retired; Baidu remains intact.
  db.prepare("UPDATE backup_records SET status='deleted',deleted_at=CURRENT_TIMESTAMP WHERE id=?").run(records.remote);
  db.close(); port = await freePort(); server = spawn(process.execPath, ["src/server.js"], { cwd: root, env: { ...env, PORT: String(port) }, stdio: "ignore", windowsHide: true });
  for (let index = 0; index < 80; index++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/version`)).ok) return; } catch {} await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error("isolated server failed to start");
});
after(async () => {
  if (server && server.exitCode == null) { const exited = new Promise(resolve => server.once("exit", resolve)); server.kill(); await exited; }
  if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});
function manager(extra = {}) {
  return new BackupBatchDownloads({ service, remote: () => { throw new Error("real remote access prohibited in tests"); }, legacyPath: row => row.file_path, ...extra });
}
const actor = { userId: 1, allowRemote: true };
function claim(downloads, receipt, user = actor) { return downloads.claim(receipt.download_url.split("/").pop(), user); }
async function login(username) {
  const response = await fetch(`http://127.0.0.1:${port}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password: "123456" }) }); assert.equal(response.status, 200); return response.headers.get("set-cookie").split(";")[0];
}

test("download policy uses task destination rather than upload status and ignores deletion protection", () => {
  assert.equal(downloadPolicy({ status: "success", trigger: "manual", pinned: 1, backup_format: "full_data_excel", remote_status: "success" }).downloadable, true);
  assert.equal(backupTask({ trigger: "manual", remote_status: "success", remote_path: "/apps/copied.xlsx" }).destination, "local");
  assert.equal(backupTask({ trigger: "remote_automatic" }).task_type, "baidu_automatic");
  assert.equal(backupTask({ trigger: "", backup_format: "full_data_excel" }).destination, "unknown");
  assert.equal(downloadPolicy({ trigger: "remote_manual", status: "success" }).download_code, "BACKUP_REMOTE_FORBIDDEN");
  assert.equal(downloadPolicy({ trigger: "remote_manual", remote_status: "deleted" }, { allowRemote: true }).download_code, "BACKUP_DELETED");
  assert.equal(downloadPolicy({ status: "success", backup_format: "legacy_core_zip" }).downloadable, true);
});

test("one pinned Excel is exact original bytes; multiple duplicates produce readable collision-safe ZIP and SHA sidecars", async () => {
  const downloads = manager();
  try {
    const single = await downloads.prepare([records.first, records.first], actor); assert.deepEqual(single.summary, { selected: 1, ready: 1, failed: 0 });
    assert.deepEqual(fs.readFileSync(claim(downloads, single).path), bytes);
    const result = await downloads.prepare([records.first, records.second, records.legacy], actor); const artifact = claim(downloads, result); const archive = readZip(fs.readFileSync(artifact.path));
    const nativeCheck = spawnSync("python", ["-c", "import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert len(z.namelist()) == 6", artifact.path], { encoding: "utf8" }); assert.equal(nativeCheck.status, 0, nativeCheck.stderr);
    assert.equal(result.summary.ready, 3); const names = result.results.map(item => item.filename); assert.equal(new Set(names).size, 3);
    for (const name of names.slice(0, 2)) { assert.deepEqual(archive.get(name), bytes); assert.equal(archive.get(`${name}.sha256`).toString(), `${digest}  ${name}\n`); }
    assert.equal(readZip(archive.get("archive.zip")).get("legacy.json").toString(), "{}");
    assert.equal(JSON.parse(archive.get("download-results.json")).summary.ready, 3);
  } finally { downloads.close(); }
});

test("partial failure includes missing, checksum, busy and path failures in receipt and archive without leaking paths", async () => {
  const downloads = manager();
  try {
    const result = await downloads.prepare([records.first, records.missing, records.bad, records.busy, records.unsafe, 999999], actor);
    assert.deepEqual(result.summary, { selected: 6, ready: 1, failed: 5 });
    assert.deepEqual(result.results.slice(1).map(row => row.code), ["BACKUP_FILE_MISSING", "BACKUP_SHA256_MISMATCH", "BACKUP_BUSY", "BACKUP_PATH_INVALID", "BACKUP_NOT_FOUND"]);
    const archive = readZip(fs.readFileSync(claim(downloads, result).path)); assert.deepEqual(JSON.parse(archive.get("download-results.json")).results, result.results);
    assert.equal(JSON.stringify(result).includes(tempRoot), false);
  } finally { downloads.close(); }
});

test("selection, file and total limits, concurrency, ownership and expiry clean temporary files", async () => {
  const downloads = manager({ limits: { fileBytes: bytes.length, totalBytes: bytes.length, ttlMs: 30 } });
  try {
    await assert.rejects(downloads.prepare([], actor), { code: "BACKUP_SELECTION_INVALID" });
    await assert.rejects(downloads.prepare(["../outside.xlsx"], actor), { code: "INVALID_BACKUP_ID" });
    await assert.rejects(downloads.prepare(Array(21).fill(records.first), actor), { code: "BACKUP_SELECTION_INVALID" });
    const result = await downloads.prepare([records.first, records.second], actor); assert.equal(result.results[1].code, "BACKUP_DOWNLOAD_TOO_LARGE");
    assert.throws(() => claim(downloads, result, { userId: 9 }), { code: "BACKUP_DOWNLOAD_FORBIDDEN" });
    await new Promise(resolve => setTimeout(resolve, 70)); assert.equal(downloads.artifacts.size, 0); assert.deepEqual(fs.readdirSync(downloads.tempRoot), []);
    const failure = await downloads.prepare([records.missing], actor); assert.equal(failure.download_url, ""); assert.deepEqual(fs.readdirSync(downloads.tempRoot), []);
  } finally { downloads.close(); }
  const small = manager({ limits: { fileBytes: 1 } }); try { assert.equal((await small.prepare([records.first], actor)).results[0].code, "BACKUP_DOWNLOAD_TOO_LARGE"); } finally { small.close(); }
});

test("remote preparation uses verified remote bytes with absent local copy; preserves authorization and handles corrupt remote pair", async () => {
  const remote = new BaiduBackupManager({ dataDir: tempRoot, appKey: "test", appSecret: "test", redirectUri: "https://example.test" });
  let release; let corrupt = false; let wait = new Promise(resolve => { release = resolve; }); let calls = 0;
  remote.client.downloadFile = async ({ fileId, maxBytes }) => { calls++; assert.ok(Number.isFinite(maxBytes)); await wait; return fileId === "101" ? bytes : Buffer.from(`${corrupt ? "0".repeat(64) : digest}  remote.xlsx\n`); };
  const downloads = manager({ remote: () => remote });
  try {
    const denied = await downloads.prepare([records.remote], { userId: 2 }); assert.equal(denied.results[0].code, "BACKUP_REMOTE_FORBIDDEN"); assert.equal(calls, 0);
    const pending = downloads.prepare([records.remote], actor);
    await assert.rejects(downloads.prepare([records.first], actor), { code: "BACKUP_DOWNLOAD_BUSY" });
    const concurrent = downloads.prepare([records.remote], { ...actor, userId: 3 });
    await assert.rejects(downloads.prepare([records.first], { ...actor, userId: 4 }), { code: "BACKUP_DOWNLOAD_BUSY" }); release(); await concurrent;
    const result = await pending; assert.equal(result.results[0].source, "baidu"); assert.deepEqual(fs.readFileSync(claim(downloads, result).path), bytes);
    corrupt = true; const bad = await downloads.prepare([records.remote], actor); assert.equal(bad.results[0].code, "BAIDU_REMOTE_SHA256_MISMATCH"); assert.equal(bad.download_url, "");
  } finally { downloads.close(); }
});

test("provider enforces byte limit on streamed downloads even without content length", async () => {
  let cancelled = false;
  const client = new BaiduClient({ tokenStore: { read: () => ({ access_token: "mock", expires_at: Date.now() + 3600000 }) }, fetchImpl: async () => new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(8)); }, cancel() { cancelled = true; } })) });
  await assert.rejects(client.downloadFromMetadata({ dlink: "https://example.test/file" }, { remotePath: "/apps/test/file.xlsx", maxBytes: 10 }), { code: "BACKUP_DOWNLOAD_TOO_LARGE" });
  assert.equal(cancelled, true);
});

test("HTTP gates anonymous/page/remote access, allows readonly local download, binds receipt owner, retains protected deletion and cleans downloads", async () => {
  const owner = await login("boss"); const reader = await login("download-reader"); const other = await login("other-reader"); const teacher = await login("teacher");
  const post = (body, cookie) => fetch(`http://127.0.0.1:${port}/api/data-center/backups/batch-download`, { method: "POST", headers: { ...(cookie ? { cookie } : {}), "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await post({ backup_ids: [records.first] })).status, 401);
  assert.equal((await post({ backup_ids: [records.first] }, teacher)).status, 403);
  assert.equal((await post({ backup_ids: [records.first], path: "../secret" }, owner)).status, 400);
  assert.equal((await post({ backup_ids: ["1"] }, owner)).status, 400);
  const page = await (await fetch(`http://127.0.0.1:${port}/api/data-center?page_size=50`, { headers: { cookie: reader } })).json();
  assert.equal(page.records.find(row => row.id === records.first).downloadable, true);
  assert.equal(page.records.find(row => row.id === records.remote).downloadable, false);
  const remoteDenied = await (await post({ backup_ids: [records.remote] }, reader)).json(); assert.equal(remoteDenied.results[0].code, "BACKUP_REMOTE_FORBIDDEN");
  const local = await post({ backup_ids: [records.first] }, reader); assert.equal(local.status, 200); const receipt = await local.json(); assert.equal(receipt.summary.ready, 1);
  assert.equal((await fetch(`http://127.0.0.1:${port}${receipt.download_url}`, { headers: { cookie: other } })).status, 403);
  const download = await fetch(`http://127.0.0.1:${port}${receipt.download_url}`, { headers: { cookie: reader } }); assert.equal(download.status, 200); assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal((await fetch(`http://127.0.0.1:${port}${receipt.download_url}`, { headers: { cookie: reader } })).status, 404);
  const deletion = await fetch(`http://127.0.0.1:${port}/api/data-center/backups/${records.first}`, { method: "DELETE", headers: { cookie: owner } }); assert.equal((await deletion.json()).code, "BACKUP_PINNED");
  const readonlyDelete = await fetch(`http://127.0.0.1:${port}/api/data-center/backups/${records.first}`, { method: "DELETE", headers: { cookie: reader } }); assert.equal(readonlyDelete.status, 403);
  const unconfigured = await (await post({ backup_ids: [records.remote] }, owner)).json(); assert.match(unconfigured.results[0].code, /BAIDU_(?:AUTHORIZATION_REQUIRED|NOT_CONFIGURED)/);
  const db = new DatabaseSync(database, { readOnly: true }); let logs;
  try { logs = db.prepare("SELECT * FROM operation_logs WHERE operation_type='准备批量下载备份'").all(); } finally { db.close(); }
  assert.ok(logs.length); assert.equal(JSON.stringify(logs).includes(tempRoot), false); assert.doesNotMatch(JSON.stringify(logs), /access_token|app_secret|dlink|password/i);
});

test("HTTP interruption removes its prepared file and records a failed transfer", async () => {
  const filename = path.join(tempRoot, "backups", "abort-test.zip");
  fs.writeFileSync(filename, zipStore([{ name: "synthetic.bin", data: crypto.randomBytes(4 * 1024 * 1024) }]));
  const db = new DatabaseSync(database); let id;
  try { id = Number(db.prepare("INSERT INTO backup_records(backup_type,filename,file_path,file_size,status,backup_format) VALUES ('manual','abort-test.zip',?,?,'success','legacy_core_zip')").run(filename, fs.statSync(filename).size).lastInsertRowid); } finally { db.close(); }
  const cookie = await login("boss");
  const prepared = await fetch(`http://127.0.0.1:${port}/api/data-center/backups/batch-download`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ backup_ids: [id] }) });
  const receipt = await prepared.json(); assert.equal(receipt.summary.ready, 1);
  const response = await fetch(`http://127.0.0.1:${port}${receipt.download_url}`, { headers: { cookie } });
  const reader = response.body.getReader(); await reader.read(); await reader.cancel();
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal((await fetch(`http://127.0.0.1:${port}${receipt.download_url}`, { headers: { cookie } })).status, 404);
  const check = new DatabaseSync(database, { readOnly: true });
  try { assert.equal(check.prepare("SELECT result_status FROM operation_logs WHERE operation_type='批量下载备份' ORDER BY id DESC LIMIT 1").get().result_status, "failure"); } finally { check.close(); }
});
