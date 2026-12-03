# 托管签到、区间账单与档案日期实施记录

完成时间：2026-12-03 14:28（北京时间）。版本 `20261203-range-statement`；分支 `feature/tuoguan-range-statement-matrix-refine`。

## 起点、数据与运行环境

开发从 `d4b547b689f28c9420d2ff6ff643bb980e862278` 开始，工作区干净；fetch后确认 `origin/main` 的 `ef7dce9` 已合入该版本，源码无差异。新分支保留上一轮全部有效改动，未从旧版本覆盖。

本轮开始时5177没有监听进程，无法连接；上一轮的旧PID已不存在，不能据历史记录假定服务仍在运行。配置与本地文件确认数据库为项目 `data/liming-local.sqlite`。先以SQLite只读连接做在线备份和52张表内容摘要；与上一轮备份相比，新增内容只在备份记录、操作日志，用户近期数据保留。没有把旧库恢复到真实库。

真实备份的隔离副本执行新迁移两次后，52张表的原字段内容全部一致，日期修正四字段为空默认值，外键和完整性检查通过。所有业务写入测试仅在隔离数据库中进行；本地启动核对另见交付报告。未连接生产业务API、未部署正式服务器或修改线上业务数据。

## 签到与费用表

星期和MM-DD放在同一个日期表头单元格，上方复选框不变。共用 `weekdayCn()` 按完整日期的UTC日历值计算，避免浏览器时区影响；跨年、闰日及时区切换均验证。

选择仍使用原 `selectedStudents`、`selectedDates`、`targets()`：行列淡色显示位置，只有可编辑的批量目标有更明显的内边框。悬停定位与持久选择共存，取消末个日期不会恢复为全选，切月清空选择。只在选择发生变化时更新选中类；鼠标移动继续走原定位机制。

“不适用”仅展示为无黄色底的横杠，标题和无障碍标签保留真实语义；已保存、默认状态、不在参与周期和禁用日期仍按原规则处理。单格与批量菜单保留四种完整状态，数据库没有写入横杠。

托管费用最终8列、普通学生费用汇总最终9列，同步修正表头、colgroup和空行colspan。四组实际／赠送统一使用 `actualGiftMarkup()`；托管分转元，普通汇总沿用元，每个负值独立着色。筛选、总额和底层财务数值不变。

## 共用详情与范围账单

只有一个 `studentDetail(id,{showSummary})`，继续调用 `CourseDetails.dialog`、`metrics`、`monthCalendar` 与原历史表格。学生页不显示费用汇总、范围账单和复制图片；仍按真实ID读取该页允许的签到和充值历史。同名学生的首屏日历也按ID过滤。

费用页使用 `GET /api/tuoguan/student-statement`，服务端独立检查 `tgSummary`，允许只读查看；伪造来源参数不能取得授权。只拥有学生或签到权限的账号不能读取该接口；资金修改权限和默认角色没有扩大。

“所有”取该学生真实参与周期及已保存考勤的最早／最晚证据，开放周期最多到北京时间今天。暂停后再加入的阶段完整覆盖，空档不补签到；人工档案日期不扩大或裁掉账单。指定日期使用闭区间，校验合法日期与先后关系，无有效历史时显示简洁空状态。

每次范围请求集中读取当前学生的周期、考勤、账本，复用原 `account()` 回放：开始日前一天得到期初余额，结束日得到期末余额。新增可选 `rangeStart` 只累计范围内真实事件的最终实际／赠送分配，不累加余额、不逐日回放、不按现价重算历史。后续赠送抵扣范围前旧欠费单列说明，沿用原月度结转、同日FIFO、退款校验和更正链顺序；原月度查询不受影响。

费用详情显示五卡，退款、欠费、赠送抵扣此前欠费及账户调整按需提示。切日历月份不发新范围请求，不改变金额或图片范围；查看全部充值历史只加载一次。范围请求用AbortController和序号防止乱序覆盖；加载或失败时禁止复制，关闭后取消请求。弹窗最大760px，日历继续动态4／5／6行，桌面五卡一行、手机自动换行。

## 家长版PNG

新 `tuoguan-statement.js` 只负责排版，金额全部取同一份服务端结果；复用 `setupShotCanvas`、`drawShotMetricCards`、`drawShotTable`、统一配色和PNG复制／下载。共享表格仅增加可选分段金额和完整文字绘制，原调用保持默认行为。

顺序固定为姓名／历史年级／范围／北京时间、金额卡、有效充值退款、逐月日历。资金按业务日期升序，无作废流水、自动扣费或技术冲正。图片不显示内部ID、来源与审计；现有备注缺少家长可见标识，因此全部不进入PNG，管理界面仍保留完整备注。

单张逻辑宽1160px、高度最多2600px，像素倍率最高2；超过内容按完整月历边界分张，长资金记录每24行成块，所有资金块仍在月历之前。预览显示总张数和当前页，可逐张复制或下载，不静默丢记录。打开预览即冻结数据副本，后续页面范围变化不污染已打开图片。明暗界面均生成浅色家长图片，金额不省略，负数单独着色。

## 档案日期与学生表

托管学生表保留六列：序号、学生、年级、状态、托管首日、上次在托。移除独立操作列，姓名及普通行区域仍打开共用详情；编辑档案入口放在详情内。年级生效日期及状态控件继续使用原有逻辑。

两个日期可点击编辑，复用系统日期选择器和档案保存接口。保存后仅更新当前行的日期及提示，不重绘整个学生表；点击日期、年级或状态控件不会误开详情。日期编辑支持“恢复自动日期”。

自动日期仍来自真实 `出勤` 记录的最早、最近日期，快照中的 `first_attendance_date`、`last_attendance_date` 保持原义。人工修正只影响档案显示，提示中同时说明来源和真实出勤日期，不新增考勤、不改参与周期、不改余额，也不参与账单统计范围计算。

`tg_students` 增加四个字段：

| 字段 | 含义 | 默认值 |
| --- | --- | --- |
| `first_date_override` | 托管首日的人工修正值 | `NULL`，使用真实首次出勤 |
| `last_date_override` | 上次在托的人工修正值 | `NULL`，使用真实最近出勤 |
| `date_override_actor` | 最近一次日期修正或清除的操作账号 | 空字符串 |
| `date_override_at` | 最近一次日期修正或清除的 UTC 时间 | 空字符串 |

日期编辑校验真实日期格式、不能晚于北京时间当天、首日不能晚于末日、首日不能晚于真实首次出勤、末日不能早于真实最近出勤。后续新增考勤不会自动改写已有人工修正；界面保留真实日期提示，用户可主动清除修正。备份恢复保留历史修正原值，避免因后来新增考勤而改变历史档案。

## 权限、版本与审计

复用 `student` 接口、`tgStudents` 页面授权、全局只读限制、请求幂等及档案 `version` 校验。过期版本拒绝保存，只读账号不能修改日期。日期来源由服务端写入，不能依靠请求体伪造操作者。

复用现有托管审计和操作日志，记录“档案日期修正”及前后日期；清除时记录“恢复自动考勤日期”。数据库迁移增加可空列并沿用迁移前备份流程，不回填人工日期，不重算历史资金。

## Excel 与托管文本兼容

本轮新增持久化字段及来源信息，因此完整 Excel 从 v14 升级到 v15，托管文本从 v6 升级到 v7。仅修改布局原本无需升版，此次升版用于完整识别新增数据。

Excel 的托管学生可见表增加四个中文字段，隐藏恢复映射完整保存原值。继续读取 v4–v14；v14 的五列学生表按旧定义验证，缺少的新字段恢复为自动日期模式。恢复保留真实考勤、充值退款、余额、角色及账号权限，不重复扣费。

托管文本继续读取 v1–v6，旧学生记录补入四个字段的默认值。新字段参与同步内容比较、幂等与冲突检查。v6 同步基线没有这四个字段：只有修正和来源均为默认值时，才允许按去掉新增字段后的旧哈希匹配；真实人工修改仍参与冲突判断，不能借兼容逻辑覆盖另一端的独立修改。

## 验证结果与实际命令

累计88个独立用例通过，未解决失败0：范围账单8、原账户定向回归3、档案日期5、托管文本8、完整Excel59、矩阵／表格／账单Edge5。6个Edge用例包含上述档案日期中的1个，已计入总数，不另加。

账单与账户命令（后续命令仅重跑失败夹具或新边界）：

```powershell
node --test tests/tuoguan_statement.test.js
node --test --test-name-pattern='cross-month|all range' tests/tuoguan_statement.test.js
node --test --test-name-pattern='statement API' tests/tuoguan_statement.test.js
node --test --test-name-pattern='maximum supported year' tests/tuoguan_statement.test.js
node --test --test-name-pattern='saved four states|direct pending correction|automatic historical consumption' tests/tuoguan_auto_consumption.test.js
```

覆盖单日、月中、整月、跨月跨年、末年边界、开放周期截至今天、暂停／再加入、历史学段、赠送、旧欠费抵扣、退款、作废替换、历史冲正、同名ID及只读权限。初次两项夹具问题为周末未启用和缺少参与状态，修正夹具后定向通过。

Edge命令：

```powershell
$env:TEST_ARTIFACT_DIR=Join-Path (Get-Location) '.tuoguan-local/range-statement/matrix-tables'
node --test --test-concurrency=1 tests/tuoguan_matrix_table_refine.test.js
```

覆盖日期表头／批量交叉区域、两张表的金额单位和结构、范围切换／乱序／失败／关闭、同名学生和无费用授权详情、55条合成资金记录加12个月日历的分张完整性。验证1440／390px及明暗主题；Edge原生剪贴板实际写入并读回PNG，同时注入剪贴板失败验证下载提示。合成截图已人工查看，PNG不包含内部备注；图片和临时数据库未入库。

所有写入均在合成临时数据库中执行。累计验证 72 个独立用例：档案日期 5 个、既有托管文本 8 个、完整 Excel 59 个，未解决失败 0 个。该数字只包含本节范围，不能与同一用例的复测次数累加。

实际命令：

```powershell
node --test --test-concurrency=1 tests/tuoguan_profile_dates.test.js
node --test --test-concurrency=1 tests/tuoguan_transfer.test.js tests/full_excel_restore.test.js
node --test --test-concurrency=1 --test-name-pattern="full export|legacy v6|legacy v4|visible workbook|visible sheet order|operation logs can|synthetic acceptance" tests/full_excel_restore.test.js
node --test --test-concurrency=1 --test-name-pattern="migration|Edge six" tests/tuoguan_profile_dates.test.js
```

首轮既有套件有六项失败，均为测试仍固定 v8/v13 或 v14 之前的可见工作表顺序。已更新当前格式断言，并在模拟 v4/v6 文件时移除当时不存在的四张托管可见表及相应摘要；只复测受影响用例，全部通过。

定向检查包括日期边界、过期版本、只读拒绝、日志来源、清除恢复自动日期、A/B 文本重复导入及双方修改冲突、v6 旧基线、v15 完整恢复、模拟 v14 恢复、旧数据库迁移两次后的考勤与资金不变。既有 Excel 测试还覆盖 v4/v6 恢复、权限恢复及恢复账号登录。

Edge 实测六列表格、年级编辑、状态保存、日期选择器、日期控件不误开详情、局部保存保留原行 DOM、清除恢复真实首日，以及无费用卡片的详情保留编辑档案入口。

另执行16个修改／新增JavaScript文件的 `node --check`、`git diff --check`，以及忽略目录内的 `node .tuoguan-local/range-statement/check-migration.cjs` 对真实备份副本做迁移与完整性核对；这些检查不计入88个独立用例。

## 主要修改文件

- `public/tuoguan.js`：签到、费用表、共用详情、学生表、日期编辑与局部更新。
- `public/app.js`、`public/styles.css`、`public/index.html`：共享星期／金额表格／Canvas扩展、样式与资源版本。
- `public/tuoguan-statement.js`：账单PNG排版、分张预览和复制。
- `src/domain/tuoguan_account.js`、`src/domain/tuoguan_statement.js`：原引擎区间累计和只读账单。
- `src/server.js`：账单接口授权与版本。
- `src/domain/tuoguan.js`：档案日期校验、持久化与来源。
- `src/domain/tuoguan_schema.js`：字段迁移及旧备份默认值。
- `src/domain/tuoguan_log.js`：日期修正日志。
- `src/domain/tuoguan_transfer.js`：v7 文本及旧基线兼容。
- `src/excel/full_backup.js`、`src/excel/field_definitions.js`：v15 Excel 与旧格式恢复。
- `tests/tuoguan_profile_dates.test.js`、`tests/full_excel_restore.test.js`：新增验证及旧测试格式维护。
- `tests/tuoguan_statement.test.js`、`tests/tuoguan_matrix_table_refine.test.js`：区间账户及Edge验收。

## 价值与后续边界

星期、列合并和持久选择直接减少查日期、横向滚动与误选成本；横杠简化视觉但不改变业务状态。区间账单和完整分张方便家长核对，仍建议发送前确认学生、范围和总张数；微信实际发送未自动操作。档案行内修改减少跳转，真实考勤与资金分离保护历史。

复用原详情、日期选择器、账户回放和Canvas，未引入依赖或第二套财务算法。维护成本主要增加在新持久字段的备份和同步兼容，已集中验证。后续值得根据实际使用反馈优化长账单分页密度、增加明确的家长可见备注字段；暂不需要重做截图框架、全模块重构、逐按钮权限、自动给家长发送或新增收费算法。正式发布与新格式跨环境使用仍由用户安排，接收端先升级。
