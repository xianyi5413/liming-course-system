# 数据库备份、迁移与恢复流程

当前系统运行在本地 SQLite：`data/liming-local.sqlite`。正式上云前建议先保留 SQLite 备份流程，再决定云数据库目标。如果要迁到 PostgreSQL，需要同时改造服务端数据访问层；本仓库已提供数据导出脚本，便于迁移演练。

## 2026-12-09：截图隐私、数据中心与完整Excel优化

实现与定向验收完成时间：2026-12-09 13:29（北京时间）。版本 `20261209-notice-backup-optimization`，功能分支 `feature/course-notice-privacy-backup-optimization`；未部署正式服务器。

### 界面与共享逻辑

家长课程通知新增默认开启、持久化的“小班课不显示姓名”。接口透传原课程 `course_type`，共享显示函数仅在家长模式且真实课型为“小班课”时返回“小班课学生”；不按人数推断。网页、Canvas、详细／简洁模式复制和下载共用该判断；教师图、发送对象键、成员数据、称呼、尾句与完成记录不变，切换开关不重新请求课程。

数据中心沿用现有卡片和文件浏览器，减少间距，保持自然高度。两种浏览器复用 `rowIndexHeader()/renderRowIndex()`，搜索、排序及加载更多后连续编号，空表跨10列。备份表为12列；移除本地状态列和操作列，时间分成北京时间日期、时分秒两行。文件名／备注打开紧凑详情，复用原验证、备注保存、固定、远端副本下载和删除事件；只读模式仍独立限制写操作。

类型由后端 `backupTask()` 统一解释：`remote_manual/remote_automatic`、`retention_class=remote` 或 `full-data-remote:`调度键表示百度任务，普通本地任务即使上传过副本仍显示本地。无法可靠判断的旧记录显示来源未知，不猜测下载来源。列表和任务轮询同时附带来源及下载策略，避免轮询更新后显示倒退。

### 批量下载与安全边界

- `POST /api/data-center/backups/batch-download` 只接受正整数 `backup_ids`，每条重新读取记录并检查权限、状态和任务来源；返回结果清单、成功／失败数量及临时下载地址。GET再次校验数据中心权限、所属账号和远端老板权限。
- 本地仅复制受管原文件并核对SHA-256；百度复用 `downloadVerified()` 读取远端原件和校验文件。没有本地副本也可下载远端；旧加密文件或缺失远端ID明确失败，不伪装成功。
- 单选返回原Excel／旧ZIP；多选用流式STORE封装现有压缩文件，复用编码器CRC，避免原 `zipStore()` 汇集全部输入到内存。保留文件名、处理重名、附匹配摘要及 `download-results.json`。部分失败继续提供成功项，全失败无下载地址。没有新增依赖或重导Excel。
- 上限：20条、单文件32 MiB、总源文件128 MiB、全局同时准备2批、每账号1批、待下载最多8批；临时文件5分钟有效，传输完成、中断、失败、到期清理。远端仍复用现有完整校验，一次只处理一个受大小限制的原件；未重写为全流程零内存导出。
- 下载和删除资格独立，复选框允许可下载或可删除项；固定、旧体系和最后有效副本可下载，但删除继续受原规则保护。确认删除明确列出受保护数量，服务端再次校验。操作日志只记录账号、备份ID和安全结果，不包含内部数据、认证哈希、Token、下载直链或私密路径。

### Excel编码与恢复

使用同一真实库的一致隔离快照，包含／不包含操作日志分别测量。采用标准共享字符串与原生CRC（保留兼容实现），原有读取器已支持共享字符串；不改变Sheet、真实单元格值、映射摘要或恢复协议，完整Excel保持v15、托管文本保持v7。所有导出入口共用编码器，原后台任务、一致快照、预检、完整性检查、原子发布和互斥仍保留。阶段耗时、ZIP成员及压缩等级取舍见[性能记录](performance/inline-excel-performance.md)，数据范围见[完整Excel覆盖清单](TUOGUAN_BACKUP_COVERAGE.md)。

主要文件：`public/app.js`、`public/styles.css`、`public/index.html`、`src/server.js`、`src/backup/batch_download.js`、`src/backup/baidu_provider.js`、`src/excel/xlsx_codec.js`及现有Excel性能脚本。下方SQLite迁移操作仍保留，与完整Excel下载互不替代。

### 验收结果与待确认事项

共183个独立用例通过，未解决失败0：Excel编码／完整恢复／模板100个，下载及数据中心后端73个，隐私API和界面10个，其中9个Edge用例。只重复复测修改或失败的相关用例，不累加通过数量。初次失败涉及历史版本／空库夹具、姓名排序或共享字符串唯一数量预期，均已修正；集成补测还覆盖只读请求、准备中切页、创建及轮询DTO、本地已清理的有效远端记录、后端全库删除保护与任务失败显示。

Edge验证了真实PNG剪贴板读回、下载、混合课型与教师图；数据中心12列、备注保存、两种文件序号／搜索／分页、下载结果与删除保护；1440／1024／390px、1280px的125%缩放及明暗主题正常。卡片内部文字不会横穿相邻卡片，频率变更时周／月／手动控件正确显隐。本地卡片同HTML旧／新CSS高度505→381px，百度904→855px，均自然高度且顶部对齐。

真实运行库测试前后一致性摘要对比：52张表无变化，完整性正常、外键错误0；包含1,864条课程、649条托管考勤、635条托管资金记录。所有写入测试、批量删除、恢复和性能操作均在隔离目录／数据库中执行。上线前仍需人工确认真实百度授权下载、Microsoft Excel/WPS打开，以及正式机器性能；本轮未连接正式服务器或真实百度，不以模拟结果替代线上验收。一个合成测试临时目录的清理被自动审批拒绝，未绕过，目录未进入仓库。

实际Excel命令、性能循环和阶段口径见[性能报告](performance/inline-excel-performance.md)。下载后端执行：

```powershell
node --test --test-concurrency=1 tests/backup_batch_download.test.js tests/baidu_backup.test.js
node --test --test-concurrency=1 tests/backup_batch_download.test.js tests/data_center_api.test.js tests/data_center_contract.test.js
node --test --test-concurrency=1 --test-name-pattern='owner creates and verifies' tests/data_center_api.test.js
```

后续远端清理状态修正仅复测相关3个用例；上述重复测试仍合计73个独立用例。另对14个修改／新增JavaScript文件执行 `node --check`，`git diff --check`通过。使用已忽略的 `local-check.cjs before/after`执行真实库只读摘要和一致快照核对；该工具与真实快照、截图、Excel及临时ZIP均不提交Git。

隐私及Edge实际命令：

```powershell
$env:TEST_BROWSER='edge'
node --test --test-concurrency=1 tests/course_notice_privacy.test.js
node --test --test-concurrency=1 --test-name-pattern='notice APIs' tests/course_notice_privacy.test.js
node --test --test-concurrency=1 --test-name-pattern='detailed screenshots' tests/matrix_screenshot_layout.test.js
node --test --test-concurrency=1 --test-name-pattern='compact backup records|compact data-center cards|owner opens the real|legacy remote records|backup failure reason|managed Excel browsers' tests/data_center_page.test.js
node --test --test-concurrency=1 --test-name-pattern='backup page selection' tests/backup_batch_delete.test.js
node --test --test-concurrency=1 --test-name-pattern='compact backup records|compact data-center cards' tests/data_center_page.test.js
```

布局与最后状态断言补充后，分别以 `compact data-center cards`、`compact backup records`再次定向复测；独立计数仍为10（Edge9、API1）。

### 本地5177手工更新

2026-12-09 13:31（北京时间）核对：监听PID为39000，命令为 `node src/server.js`，工作目录为本项目，进程没有DATA_DIR／DB_PATH覆盖，数据库为本项目 `data/liming-local.sqlite`。后端仍返回版本 `20261203-unified-detail-copy`、SHA `e326ba73cb3e178fdc3cd77f7d7180f54cb4bb16`；HTML中的app.js和styles.css参数已是 `20261209-notice-backup-optimization`，需重启完成前后端统一。真实52张表仍无变化。

自动审批拒绝“停止已核实的PID39000并隐藏启动新版5177”，仅返回 `blocked by policy`，没有更具体说明；没有换工具重试或绕过。因此本轮无法声称本地5177后端已更新，需用户自行执行以下PowerShell步骤。若版本或PID已变，命令会停止，请重新核对进程，勿盲目结束其他程序。

```powershell
Set-Location -LiteralPath 'E:\Learning-学习\按软件分类\GitHubProjects\liming-course-system'
$oldVersion = Invoke-RestMethod http://127.0.0.1:5177/api/version
$oldListener = Get-NetTCPConnection -LocalPort 5177 -State Listen
if ($oldVersion.git_commit -ne 'e326ba73cb3e178fdc3cd77f7d7180f54cb4bb16' -or $oldListener.OwningProcess -ne 39000) { throw '运行版本已变，请重新核对进程' }
Stop-Process -Id 39000
Wait-Process -Id 39000 -Timeout 10 -ErrorAction SilentlyContinue
$env:PORT = '5177'
$env:DATA_DIR = Join-Path (Get-Location) 'data'
$env:DB_PATH = Join-Path $env:DATA_DIR 'liming-local.sqlite'
$env:APP_VERSION = '20261209-notice-backup-optimization'
$env:APP_GIT_COMMIT = (git rev-parse HEAD).Trim()
New-Item -ItemType Directory -Force '.tuoguan-local/backup-optimization' | Out-Null
Start-Process -FilePath 'D:\Program Files\nodejs\node.exe' -ArgumentList 'src/server.js' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -RedirectStandardOutput '.tuoguan-local/backup-optimization/5177.stdout.log' -RedirectStandardError '.tuoguan-local/backup-optimization/5177.stderr.log'
Start-Sleep -Seconds 2
Invoke-RestMethod http://127.0.0.1:5177/api/version
Get-NetTCPConnection -LocalPort 5177 -State Listen | Select-Object LocalPort,OwningProcess
Get-Content -Encoding UTF8 '.tuoguan-local/backup-optimization/5177.stdout.log'
```

应看到新版本、当前 `git rev-parse HEAD`、本项目数据库路径及新PID，再刷新Edge。另发现两条9／10月的历史备份记录仍标为creating，均无job PID且没有运行中的导出进程，本轮未修改或删除，后续可人工核对。

## 备份

```powershell
npm run db:backup
```

脚本会用 SQLite `VACUUM INTO` 生成一致性备份，输出到 `data/backups/manual_YYYYMMDDHHMMSS.sqlite`，并生成同名 `.json` 记录来源与时间。

## 导出迁移数据

导出 JSON：

```powershell
npm run db:export-json
```

生成 PostgreSQL 导入 SQL：

```powershell
npm run db:export-postgres
```

SQL 会输出到 `data/migrations/postgres_import_YYYYMMDDHHMMSS.sql`。上线前需要在测试库执行一遍，检查字段类型、主键、自增序列和索引。

## 恢复本地 SQLite

恢复会覆盖当前数据库。执行前先停止 Node 服务。

```powershell
node scripts/restore_sqlite_backup.js data/backups/manual_YYYYMMDDHHMMSS.sqlite
```

脚本会先把当前数据库复制到 `data/backups/pre_restore_YYYYMMDDHHMMSS.sqlite`，再替换为指定备份。

## 迁到云数据库的建议步骤

1. 在本地执行 `npm run db:backup`，保留迁移前备份。
2. 执行 `npm run db:export-json` 和 `npm run db:export-postgres`。
3. 在云端创建 PostgreSQL 测试库，导入生成的 SQL。
4. 校验关键表数量：课程、充值、学生、老师、账号、教师车票。
5. 改造服务端数据库适配层，把 `node:sqlite` 替换为 PostgreSQL 客户端，并把 SQL 占位符从 `?` 改成 `$1/$2` 风格。
6. 灰度上线：先只读访问云库，再开放写入。
7. 正式切换前再次备份 SQLite，导入云库，冻结本地写入。

生产环境必须额外配置：HTTPS、强密码策略、定期自动备份、数据库访问白名单、日志审计和恢复演练。
