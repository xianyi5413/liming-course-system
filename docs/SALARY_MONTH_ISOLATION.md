# 教师绩效月份隔离与单课类型编辑

## 2026-12-12 薪资与历史课型查询

北京时间 2026-12-12 10:51 完成。单课先筛老师、年级和科目，再复用原班级身份校验和历史排序。批量操作只在写入前读取一次所需历史。月薪资复用资格判断和批量取得的规则，保留月份隔离、手动覆盖和原课型优先级。真实快照的月薪资冷计算从 87.82 降至 22.97 ms。页面时间、缓存失效和验证范围见[全系统性能报告](performance/SYSTEM_PERFORMANCE_OPTIMIZATION.md)。

## 2026-12-09：课程类型智能推断与历史班级继承

实现与定向验收完成时间：2026-12-09 13:56（北京时间）。版本 `20261209-course-type-history`，分支 `feature/course-type-history-inference`，从已推送的 `12afae396e78c7c9de1bf58b3e73c59ad569f485` 开发。开始时工作区干净，5177已由用户重启至上一轮版本，实际PID32800、数据库为本项目 `data/liming-local.sqlite`，无环境变量覆盖；未部署正式服务器。

### 规则与优先级

原 `resolveCourseType()` 只按年级／学生变化回到人数规则，没有历史频次查询，遗漏老师和科目变化。班级元数据保留的第一种类型也无法代表混合课型班级。现将原班级身份函数移入已有 `course_type.js`，所有使用方继续复用规范化集合，不另建班级体系。

普通新课按老师、年级、科目、完整学生集合精确匹配全部已保存历史。学生顺序、分隔符和重复文本不改变身份；日期、教室、状态、班名不参与分组。仅统计当前年级有效候选，按次数最多选择，并列按日期、开始时间、ID取最近。请假、历史未缴费等状态不排除有效课型；空值、无效／停用候选及已删除记录不投票。

历史界限是目标日期之前，或同日开始时间更早的记录；开始时间相同时，新建可参考已保存记录，编辑仅参考较小ID。同日无法解析时间则不使用，较早日期仍可使用。编辑记录自身即使改到了更晚日期也排除。没有有效历史时复用 `defaultCourseType()`：初中1／2人对应1V1／1V2，3人起小班；高中1／2／3人对应1V1／1V2／1V3，4人起小班。未知年级／空集合仍保持原空值及入口校验。

人工授权指定优先，其次同一完整身份的明确源课复制，再次有效历史众数，最后人数规则。复制只改日期／时间／教室，保留源课型及来源，包括停用历史类型；四项身份变更则不再借用源类型，重新自动推断。普通新增不能指定类型，客户端来源值不能获得人工优先级；不落库的班级元数据别名也不能伪造课程身份。

已保存课程的非身份编辑保留类型。只有 `course_type_source=auto`、尚未上课且没有明确薪资保护的课程，才在身份变化时重新推断。manual／legacy、来源不明、已上、历史未缴费、非空人工／导入／历史薪资、非空人工基础课薪均保留课型。人工／历史类型跨年级不适用时继续按原规则拒绝，提示先通过授权入口调整。历史继承仍记为auto，没有新增数据库字段。

### 入口、财务与兼容

课程总表、排课及矩阵新增复用 `insertLesson()`；批量新增在第一次插入前建立固定历史索引，批量编辑在写入前建立索引，避免批次顺序改变统计。按身份／类型排序后用二分查询；不逐课重复扫描全表，不在页面渲染时扫描，不使用长期缓存，人工调整和字典修改从下一次操作生效。本轮没有盲目增加索引。批次老师／日期校验提前完成，修复后面一条非法导致前面记录已提交的问题。

插入先确定最终课型再解析薪资；单节和批量编辑、状态变更也传入最终课型。薪资表仍按保存的课型匹配。学生费用原机制是学生、年级、科目及完整集合规则，标准单价按人数，单节覆盖按课程ID；本轮不把它改造成新的课型收费算法。没有批量重算历史费用、余额或教师薪资。班级管理维持四项身份同一行、课型集合允许混合；前端显示服务端结果，老师／科目编辑后即时更新类型。家长截图沿用上一轮真实小班课隐藏姓名规则。

完整Excel恢复直接保留保存的类型、来源、候选配置及金额；旧备份缺字段迁移和历史月总表／审计导入缺课型仍用原人数兼容规则，避免同一历史导入受目标库已有课型影响。明确有效导入类型沿用原校验。Excel继续v15、托管文本继续v7。

目前课程仅保存规范化姓名集合，学生姓名具有唯一约束，没有可直接复用的课程学生ID关联；同名身份限制沿用现状。本轮没有引入永久班级ID或相似度匹配。人工课型接口、默认角色及页面授权未扩大；未宣称修复其他原有课程API的数据范围授权问题。

主要修改：`src/domain/course_type.js`、`src/server.js`、`public/app.js`、`public/index.html`；新增领域／集成定向测试，更新现有课型恢复测试的过时格式断言。

### 本轮定向验收与历史只读核对

共22个独立用例通过，未解决失败0：领域8、接口／恢复／Edge集成7、原课型兼容5、原薪资课型2。以下为实际首轮命令，未重跑上一轮183项无关用例：

```powershell
node --test tests/course_type_history.test.js
# 8通过
node --test --test-concurrency=1 tests/course_type_history_integration.test.js
# 7通过，含1个Edge端到端用例
node --test --test-concurrency=1 --test-name-pattern='default course types|legacy schema migration|API stores dictionaries|hidden mapping retains|batch copy preserves' tests/course_type_ui_query_backup.test.js
# 5通过
node --test --test-concurrency=1 --test-name-pattern='class IDs batch update|automatic types track' tests/salary_template_course_type.test.js
# 2通过
```

扩展同一用例中的元数据别名、批次原子性、即时刷新后，仅定向复测：

```powershell
node --test --test-reporter=tap --test-concurrency=1 --test-name-pattern='single API infers|batch inference freezes|Edge actual add modal' tests/course_type_history_integration.test.js
# 3通过，不重复计入22项
node --test --test-reporter=tap --test-concurrency=1 --test-name-pattern='single API infers' tests/course_type_history_integration.test.js
# 补充默认日期场景后1通过
node --test --test-reporter=tap --test-concurrency=1 --test-name-pattern='Edge actual add modal' tests/course_type_history_integration.test.js
# 补充教师真实PNG后1通过
```

写入均使用合成隔离库。Edge实际操作新增弹窗、排课科目及教师编辑、班级管理，并生成家长及教师Canvas PNG：三人小班课仍保存／显示小班课，家长图隐藏姓名，教师图保留姓名，浏览器错误0；图片只存于忽略的 `test-results/course-type-history/`。单元／API断言还覆盖全套人数阈值、跨年、精确集合、并列、无效候选、自身排除、明确复制、人工权限及操作日志、完成课和明确薪资保护。完整Excel合成导出／恢复核对类型、来源、字典、课程金额及薪资；缺字段旧迁移沿用原规则。

6个变更JavaScript文件执行 `node --check`，另执行 `git diff --check`。真实库用只读连接及在线一致副本比较52张表的逐行摘要，改动表0；`PRAGMA integrity_check` 为ok，外键错误0。只读统计1864节课、292个完整身份组合，其中1组混合课型、108节保存类型与人数默认值不同、235节小班课人数不超过3，当前无无效候选；这些差异不等于错误，未自动纠正任何记录。检查脚本、真实副本及摘要均留在忽略目录，不提交学生或财务数据。

历史误标可能通过多数规则延续；人工调整从下次操作生效，但少数一节不一定改变众数。完整学生集合变化必须已有对应组合才能继承。后续可按需增加混合课型核对视图；目前不需要模糊匹配、机器学习、永久班级ID或长期缓存。正式环境未部署／验收，其他既有课程API的数据范围权限不在本轮修复范围。

### 本轮5177运行状态与手工更新

2026-12-09 13:56（北京时间）：功能提交 `a6b2cd37cbf2046c0d5c9cb070ded45737c7257f` 已推送并核对远端一致。自动审批拒绝本轮受PID／版本校验保护的停止和启动命令，返回 `blocked by policy`，没有更具体原因；未改用其他方式绕过。

只读复核：5177仍为PID32800，运行目录为本项目，数据库仍为 `data/liming-local.sqlite`；后端版本 `20261209-notice-backup-optimization`，SHA `12afae396e78c7c9de1bf58b3e73c59ad569f485`，运行时source_dirty=false。首页静态资源已经是 `/app.js?v=20261209-course-type-history`，因此本地前后端暂未同步，不能认定新推断已在5177生效。上述Edge验收在新代码的独立合成服务完成。

请在无备份／恢复任务时，手工在PowerShell执行下面步骤。命令会验证当前监听PID与旧版本；如果校验失败，先重新查看实际运行状态，不要替换PID盲目终止进程。历史备份表有两条9月／10月遗留creating记录，无worker PID，本轮未更改这些记录。

```powershell
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath 'E:\Learning-学习\按软件分类\GitHubProjects\liming-course-system'
$projectPath = (Get-Location).Path
$listenerIds = @(Get-NetTCPConnection -LocalPort 5177 -State Listen |
  Select-Object -ExpandProperty OwningProcess -Unique)
if ($listenerIds.Count -ne 1 -or $listenerIds[0] -ne 32800) {
  throw '5177进程已变化，请先核对'
}
$version = Invoke-RestMethod http://127.0.0.1:5177/api/version
if ($version.git_commit -ne '12afae396e78c7c9de1bf58b3e73c59ad569f485') {
  throw '运行版本已变化，请先核对'
}
$serverProcess = Get-CimInstance Win32_Process -Filter 'ProcessId=32800'
if ($serverProcess.Name -ne 'node.exe' -or $serverProcess.CommandLine -notmatch 'src[\\/]server\.js') {
  throw '不是预期Node服务'
}
$taskHead = (git rev-parse HEAD).Trim()
$taskNode = (Get-Command node.exe).Source
$env:PORT = '5177'
$env:DATA_DIR = Join-Path $projectPath 'data'
$env:DB_PATH = Join-Path $projectPath 'data\liming-local.sqlite'
$env:APP_VERSION = '20261209-course-type-history'
$env:APP_GIT_COMMIT = $taskHead
New-Item -ItemType Directory -Force -Path '.tuoguan-local\course-type-history' | Out-Null
Stop-Process -Id 32800
Wait-Process -Id 32800 -ErrorAction SilentlyContinue
Start-Process -FilePath $taskNode -ArgumentList 'src/server.js' -WorkingDirectory $projectPath -WindowStyle Hidden -RedirectStandardOutput (Join-Path $projectPath '.tuoguan-local\course-type-history\server.stdout.log') -RedirectStandardError (Join-Path $projectPath '.tuoguan-local\course-type-history\server.stderr.log')
Start-Sleep -Seconds 3
$updatedVersion = Invoke-RestMethod http://127.0.0.1:5177/api/version
$updatedVersion
if ($updatedVersion.git_commit -ne $taskHead -or $updatedVersion.app_version -ne '20261209-course-type-history' -or $updatedVersion.source_dirty) {
  throw '版本未核对通过，请查看启动日志'
}
Get-NetTCPConnection -LocalPort 5177 -State Listen | Select-Object OwningProcess
```

通过后浏览器重新登录并刷新；前端资源参数应为 `20261209-course-type-history`。本轮没有部署正式服务器，也没有对线上真实课程进行验收。

## 2026-11-12 课时详情精确批量类型

完成时间：2026-11-12 11:13（北京时间）。类型选定后使用共享弹窗选择“仅修改本节／修改当前弹窗全部／取消”。范围来自当前教师、日期筛选下实际展示的课程ID；取消不提交，弹窗之外的课程、教师和学生集合不变。

ClassCourseUI.saveType与原PATCH接口最小扩展selection模式，提交ID、原类型、updated_at，后端校验角色／范围／同组／年级候选，更新条件再次核对原值；任一行冲突整批回滚，日志记录逐课前后类型。旧class和lesson模式保留。成功刷新课程、课时、基础课薪、绩效基数和财务汇总，不拆班、不重复新增班级。

两项Edge定向测试通过：`--test-name-pattern='selection course type|monthly salary UI' tests/salary_workflow_api.test.js`；旧模式`--test-name-pattern='class IDs' tests/salary_template_course_type.test.js`一项通过，均加node --test --test-concurrency=1前缀。覆盖取消、单节、受日期筛选的两节批量、其他月份和教师隔离、无效类型、权限、过期快照，以及事务第二行失败后第一行也回滚。合成两节从1V1统一为1V2后基础课薪360、绩效基数40，另一月仍140，财务口径一致。未改写真实历史薪资。

以下为上一轮月份隔离及单课功能的历史记录，当前类型交互以上述选择范围为准。


完成时间：2026-11-12 01:02（北京时间）。本轮仅修正前端月份归属、请求竞态和共享编辑接入，没有新增绩效表或改写历史薪资。

## 根因与修复证据

现有 `teacher_monthly_performance` 的主键是教师姓名与月份；`salary_store.js` 的 `coefficient()`、`score()` 及服务器PUT接口均按这两个条件读写。后端没有跨月UPDATE，缺失月份默认系数1.00，分数为空；缓存读取包含月份，写入沿用原缓存失效机制。

真实可复现的问题有两个：

1. 切换到10月时，全局 `state.settings.month_key` 先变化，9月输入框可能仍在等待加载期间显示。旧change处理器保存时读取这个可变月份，导致9月框里的值写到10月。修复后渲染时将行所属月份写入 `data-month`，保存立即捕获教师、月份、账号及会话版本，整个请求不再读取可变月份。保存期间禁用本框；失败恢复该输入原值。
2. `refreshDerivedForActiveMonth()` 未检查响应归属。连续切月时先发出的旧月请求可能后返回，将旧汇总、月份和输入值覆盖到新页面，造成跨月同步的观感。现在请求捕获月份、页面、账号及加载序号，只接受仍属于当前上下文的响应；切月立即使旧请求失效。

两项回归直接执行实际前端函数，修改前分别复现错误月份写入和旧响应覆盖，修改后通过。Edge另延迟10月bootstrap返回，在仍可见的9月输入框修改85分，数据库结果为9月85分、10月仍95分；释放加载后页面显示10月95分。刷新和月份来回切换仍保持各月独立。

## 保留的计算与清空规则

- 分数0—100整数；80分及以上系数为分数/100，60—79分为0.50，低于60分为0，沿用既有换算。
- 有分数时系数只读；清空分数保留该月已有系数，之后可手工调整。
- 清空手工系数删除该教师该月的绩效记录，回到该月默认1.00；其他月份不变，不复制上月分数。
- 跨月课程按各课程所属月份取系数并按原分摊、舍入规则计算。薪资汇总含车费，课时明细及经营概览的教师成本不含车费；比较时使用同一口径。

## 课时类型编辑

教师课时详情使用 `ClassCourseUI.typeCell` 和共享 `bindTypes()`，与班级管理共用原行内选择器及 `/api/class-groups/course-type`。保持原角色、班级管理页面权限和只读限制，类型候选按年级限制；提交 `mode: lesson` 和单个lesson ID，只更新这一节课。

班级身份仍由教师、年级、科目和归一化学生集合组成，不包含课程类型，因此类型修改不会拆班。请求成功使课程加载范围和派生缓存失效，重新读取教师详情及汇总；已关闭或切换的详情不被迟到结果重开。保留手工基础课薪优先级及原有学生收费规则。

合成验收使用两个月同班各一节课：1V1公式100+40K，1V2公式180+20K；9月K=0.50、10月默认1.00。仅将9月改成1V2后，仍是一行班级，9月工资190、10月140，详情、月度汇总及财务教师成本一致。原班级类型、批量类型、年级限制和只读交互也通过回归。

## 历史只读核对与验证范围

日常库9月只有1条绩效记录，分数NULL、系数0.30；10月没有已保存记录。3条相关操作日志均属于9月，最后一次为0.30，与库值一致。未找到10月曾保存其他分数的可靠证据；本轮未猜测原分数、未补造月份记录，也未改写历史绩效或课程工资字段。若机构另有可靠工资表显示不同数值，应先核对教师与月份再人工处理。

覆盖同教师两月不同分数、双向修改隔离、双月系数修改、分别清空、无记录默认、不继承、两教师隔离、刷新持久化、快速切月、旧响应、跨月课程计算及类型修改后的汇总一致性。定向命令：

```powershell
node --test tests/salary_month_isolation.test.js
# 3通过，0失败
$env:TEST_BROWSER='edge'
node --test --test-concurrency=1 --test-name-pattern='monthly salary UI' tests/salary_workflow_api.test.js
# 1通过，0失败；包含上述多场景断言
node --test --test-concurrency=1 --test-name-pattern='templates validate|class IDs|automatic types|Chromium template' tests/salary_template_course_type.test.js
# 4通过，0失败
```

真实数据只读，所有编辑验证使用隔离合成库。实际迁移、全库备份和未完成的托管历史核对见 [托管实施记录](TUOGUAN_MANAGEMENT.md)。
