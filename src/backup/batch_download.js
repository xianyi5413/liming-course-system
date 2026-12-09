const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { once } = require("node:events");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { crc32 } = require("../excel/xlsx_codec");
const { busy } = require("./retention");

const LIMITS = Object.freeze({ count: 20, fileBytes: 32 * 1024 * 1024, totalBytes: 128 * 1024 * 1024, concurrency: 2, pending: 8, ttlMs: 5 * 60_000 });
const MIME_EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });

function backupTask(row) {
  const trigger = String(row.trigger || row.backup_type || "");
  const remote = /^remote_(manual|automatic)$/.test(trigger) || row.retention_class === "remote" || /^full-data-remote:/.test(row.schedule_key || "");
  const automatic = ["automatic", "remote_automatic", "auto"].includes(trigger) || row.backup_type === "auto" || /^full-data(?:-remote)?:/.test(row.schedule_key || "");
  if (remote) return { destination: "baidu", task_type: automatic ? "baidu_automatic" : "baidu_manual" };
  if ((row.backup_format || "legacy_core_zip") === "legacy_core_zip" || ["manual", "automatic", "auto", "pre_restore"].includes(trigger) || ["manual", "daily", "monthly", "pre_restore"].includes(row.retention_class)) {
    return { destination: "local", task_type: automatic ? "local_automatic" : "local_manual" };
  }
  return { destination: "unknown", task_type: "unknown" };
}

function downloadPolicy(row, { allowRemote = false } = {}) {
  const task = backupTask(row);
  let code = ""; let reason = "";
  // Local retention marks status/deleted_at even while a Baidu artifact remains valid.
  if (task.destination === "baidu" ? row.remote_status === "deleted" : row.deleted_at || row.status === "deleted") [code, reason] = ["BACKUP_DELETED", "备份已删除"];
  else if (busy(row)) [code, reason] = ["BACKUP_BUSY", "备份仍在处理中"];
  else if (task.destination === "unknown") [code, reason] = ["BACKUP_DESTINATION_UNKNOWN", "无法确认备份目标，请核对记录"];
  else if (task.destination === "baidu" && !allowRemote) [code, reason] = ["BACKUP_REMOTE_FORBIDDEN", "只有老板可以下载远端完整备份"];
  else if (task.destination === "baidu" && (!row.remote_path || !row.remote_checksum_path || !row.remote_file_id || !row.remote_checksum_file_id)) [code, reason] = ["BAIDU_REMOTE_FILE_ID_MISSING", "远端文件或校验文件信息不完整"];
  else if (task.destination === "local" && !["success", "delete_partial"].includes(row.status)) [code, reason] = ["BACKUP_NOT_READY", "备份尚未成功生成"];
  return { ...task, downloadable: !code, download_code: code, download_reason: reason };
}

function safeFilename(value, fallback) {
  const filename = path.posix.basename(String(value || "").replaceAll("\\", "/")).replace(/[\x00-\x1f<>:"|?*]/g, "_").replace(/[. ]+$/, "");
  return filename && filename !== "." && filename !== ".." ? filename : fallback;
}

function uniqueFilename(filename, id, used) {
  const ext = path.extname(filename); const base = filename.slice(0, filename.length - ext.length);
  let candidate = filename; let index = 0;
  while (used.has(candidate.toLowerCase())) candidate = `${base} (${id}${index++ ? `-${index}` : ""})${ext}`;
  used.add(candidate.toLowerCase()); return candidate;
}

async function copyVerified(source, target, expected, maxBytes) {
  const hash = crypto.createHash("sha256"); let bytes = 0;
  const input = fs.createReadStream(source, { flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) });
  const measure = new Transform({ transform(chunk, encoding, callback) {
    bytes += chunk.length;
    if (bytes > maxBytes) return callback(fail("BACKUP_DOWNLOAD_TOO_LARGE", "文件或所选备份总大小超过下载限制"));
    hash.update(chunk); callback(null, chunk);
  } });
  await pipeline(input, measure, fs.createWriteStream(target, { flags: "wx", mode: 0o600 }));
  const digest = hash.digest("hex");
  if (expected && digest !== expected.toLowerCase()) throw fail("BACKUP_SHA256_MISMATCH", "备份 SHA-256 不匹配");
  return { bytes, digest };
}

// XLSX is already compressed. STORE avoids recompression and keeps only one stream chunk in memory.
async function zipFiles(entries, output) {
  const writer = fs.createWriteStream(output, { flags: "wx", mode: 0o600 });
  let writeError; writer.on("error", error => { writeError = error; });
  const write = async buffer => { if (writeError) throw writeError; if (!writer.write(buffer)) await once(writer, "drain"); };
  const directory = []; let offset = 0;
  try {
    for (const entry of entries) {
      const name = Buffer.from(entry.name, "utf8"); const start = offset;
      const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x0808, 6); header.writeUInt16LE(name.length, 26);
      await write(header); await write(name); offset += header.length + name.length;
      let checksum = 0; let size = 0;
      for await (const chunk of fs.createReadStream(entry.path)) { checksum = crc32(chunk, checksum); size += chunk.length; await write(chunk); }
      const descriptor = Buffer.alloc(16); descriptor.writeUInt32LE(0x08074b50); descriptor.writeUInt32LE(checksum, 4); descriptor.writeUInt32LE(size, 8); descriptor.writeUInt32LE(size, 12);
      await write(descriptor); offset += size + descriptor.length;
      const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0808, 8); central.writeUInt32LE(checksum, 16); central.writeUInt32LE(size, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(start, 42);
      directory.push(central, name);
    }
    const centralSize = directory.reduce((size, buffer) => size + buffer.length, 0);
    for (const buffer of directory) await write(buffer);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
    await write(end); writer.end(); await once(writer, "close"); if (writeError) throw writeError;
  } catch (error) { writer.destroy(); throw error; }
}

class BackupBatchDownloads {
  constructor({ service, remote, legacyPath, limits = {} } = {}) {
    this.service = service; this.remote = remote; this.legacyPath = legacyPath; this.limits = { ...LIMITS, ...limits };
    this.tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "liming-backup-download-"));
    this.artifacts = new Map(); this.active = new Set();
  }
  async prepare(backupIds, { userId, allowRemote = false } = {}) {
    if (!Array.isArray(backupIds) || !backupIds.length || backupIds.length > this.limits.count) throw fail("BACKUP_SELECTION_INVALID", `请选择 1 至 ${this.limits.count} 份备份`);
    if (backupIds.some(id => !Number.isSafeInteger(id) || id <= 0)) throw fail("INVALID_BACKUP_ID", "备份 ID 必须是正整数");
    if (this.active.has(userId) || this.active.size >= this.limits.concurrency || this.artifacts.size + this.active.size >= this.limits.pending) throw fail("BACKUP_DOWNLOAD_BUSY", "已有下载正在准备，请稍后重试", 409);
    const ids = [...new Set(backupIds)]; const token = crypto.randomUUID(); const directory = path.join(this.tempRoot, token);
    this.active.add(userId);
    const results = []; const entries = []; const used = new Set(["download-results.json"]); let total = 0;
    try {
      fs.mkdirSync(directory, { mode: 0o700 });
      for (const id of ids) {
        let source = "unknown";
        const local = path.join(directory, `record-${id}`);
        try {
          const db = this.service.database(); let row;
          try { row = this.service.record(db, id); } finally { db.close(); }
          if (!row) throw fail("BACKUP_NOT_FOUND", "备份记录不存在");
          const policy = downloadPolicy(row, { allowRemote }); source = policy.destination;
          if (!policy.downloadable) throw fail(policy.download_code, policy.download_reason, policy.download_code === "BACKUP_REMOTE_FORBIDDEN" ? 403 : 400);
          const full = row.backup_format === "full_data_excel";
          const filename = uniqueFilename(safeFilename(row.filename || (source === "baidu" ? row.remote_path : ""), `backup-${id}.${full ? "xlsx" : "zip"}`), id, used);
          const maximum = Math.min(this.limits.fileBytes, this.limits.totalBytes - total);
          if (maximum <= 0) throw fail("BACKUP_DOWNLOAD_TOO_LARGE", "文件或所选备份总大小超过下载限制");
          let digest = ""; let size;
          if (source === "baidu") {
            const downloaded = await this.remote().downloadVerified(this.service.dto(row), { maxBytes: maximum });
            size = downloaded.excel.length;
            if (size > maximum) throw fail("BACKUP_DOWNLOAD_TOO_LARGE", "文件或所选备份总大小超过下载限制");
            digest = downloaded.verification.sha256;
            fs.writeFileSync(local, downloaded.excel, { flag: "wx", mode: 0o600 });
          } else {
            const original = full ? this.service.managedPath(row) : this.legacyPath(row);
            const info = fs.lstatSync(original);
            if (!info.isFile() || info.isSymbolicLink()) throw fail("BACKUP_PATH_INVALID", "备份文件路径无效");
            if (info.size > maximum) throw fail("BACKUP_DOWNLOAD_TOO_LARGE", "文件或所选备份总大小超过下载限制");
            if (full && !/^[a-f0-9]{64}$/i.test(row.sha256 || "")) throw fail("BACKUP_CHECKSUM_MISSING", "完整备份缺少有效的 SHA-256 校验值");
            const copied = await copyVerified(original, local, row.sha256 || "", maximum);
            size = copied.bytes; digest = row.sha256 ? copied.digest : "";
          }
          entries.push({ name: filename, path: local }); total += size;
          if (digest) {
            const sidecarName = uniqueFilename(`${filename}.sha256`, id, used); const sidecarPath = `${local}.sha256`;
            fs.writeFileSync(sidecarPath, `${digest}  ${filename}\n`, { flag: "wx", mode: 0o600 }); entries.push({ name: sidecarName, path: sidecarPath });
          }
          results.push({ backup_id: id, status: "ready", source, filename });
        } catch (error) {
          fs.rmSync(local, { force: true }); fs.rmSync(`${local}.sha256`, { force: true });
          const code = /^[A-Z][A-Z0-9_]+$/.test(error.code || "") ? error.code : "BACKUP_DOWNLOAD_FAILED";
          // Provider messages and filesystem exceptions can contain secrets or absolute paths.
          const reason = error.status ? error.message : safeDownloadReason(code);
          results.push({ backup_id: id, status: "failed", source, code, reason });
        }
      }
      const ready = results.filter(result => result.status === "ready").length;
      const receipt = { ok: ready > 0, results, summary: { selected: ids.length, ready, failed: ids.length - ready }, download_url: "", filename: "", expires_at: "" };
      if (!ready) { fs.rmSync(directory, { recursive: true, force: true }); return receipt; }
      let artifact = entries[0].path; let filename = results.find(result => result.status === "ready").filename;
      let contentType = /\.xlsx$/i.test(filename) ? MIME_EXCEL : "application/zip";
      if (ids.length > 1) {
        const manifest = path.join(directory, "manifest.json"); fs.writeFileSync(manifest, JSON.stringify({ results, summary: receipt.summary }, null, 2));
        entries.push({ name: "download-results.json", path: manifest }); artifact = path.join(directory, "bundle.zip");
        await zipFiles(entries, artifact); filename = `备份打包_${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}.zip`; contentType = "application/zip";
      }
      const expires = Date.now() + this.limits.ttlMs;
      const timer = setTimeout(() => this.remove(token), this.limits.ttlMs); timer.unref();
      this.artifacts.set(token, { directory, path: artifact, filename, contentType, userId, backupIds: results.filter(result => result.status === "ready").map(result => result.backup_id), needsRemote: results.some(result => result.status === "ready" && result.source === "baidu"), expires, timer, claimed: false });
      return { ...receipt, download_url: `/api/data-center/backups/batch-download/${token}`, filename, expires_at: new Date(expires).toISOString() };
    } catch (error) { fs.rmSync(directory, { recursive: true, force: true }); throw error; }
    finally { this.active.delete(userId); }
  }
  claim(token, { userId, allowRemote = false } = {}) {
    const artifact = this.artifacts.get(token);
    if (!artifact || artifact.expires < Date.now()) throw fail("BACKUP_DOWNLOAD_EXPIRED", "下载已过期，请重新选择备份", 404);
    if (artifact.userId !== userId || (artifact.needsRemote && !allowRemote)) throw fail("BACKUP_DOWNLOAD_FORBIDDEN", "无权下载此文件", 403);
    if (artifact.claimed) throw fail("BACKUP_DOWNLOAD_BUSY", "文件正在下载", 409);
    artifact.claimed = true; clearTimeout(artifact.timer); return artifact;
  }
  remove(token) { const item = this.artifacts.get(token); if (item) { clearTimeout(item.timer); this.artifacts.delete(token); fs.rmSync(item.directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } }
  close() { for (const token of this.artifacts.keys()) this.remove(token); fs.rmSync(this.tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

function safeDownloadReason(code) {
  if (/SHA256|CHECKSUM/.test(code)) return "备份校验未通过，未提供下载";
  if (/TOO_LARGE/.test(code)) return "文件或所选备份总大小超过下载限制";
  if (/NOT_CONFIGURED|AUTHORIZATION/.test(code)) return "百度网盘未配置或授权已失效";
  if (/FILE_MISSING|ENOENT/.test(code)) return "备份文件不存在";
  if (/PATH/.test(code)) return "备份路径无法安全核实";
  if (/BAIDU/.test(code)) return "远端下载未完成，请检查配置和远端文件";
  return "备份下载失败，请稍后重试";
}

module.exports = { BackupBatchDownloads, LIMITS, backupTask, downloadPolicy, zipFiles };
