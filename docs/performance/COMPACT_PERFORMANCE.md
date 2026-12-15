# 极限性能、代码瘦身与界面精简

北京时间 2026-12-15 17:04 完成开发、隔离验收和汇总。版本 `20261215-compact`。本轮班级管理提速 2.02 倍，家长群通知提速 3.79 倍。含日志 Excel 峰值内存降低 18.7%。生产有效行减少 1.68%。没有场景实测达到 100 倍，安全删除量也没有达到 50%。

## 比较范围

- 开始时工作区干净，`185ebb3` 与 origin/main `91847cb` 文件树一致。5177 无监听。Git 版本描述磁盘代码，运行版本须另查进程和 /api/version。
- 同一 Windows 机器、Node 24.15.0、Edge 159.0.4402.55、同权限和相同脚本。对照检出 `185ebb3`，后台及 Excel 使用 `f6b459f`，最终 Edge 和 API 使用 `d00de13`，两者后端相同。代码规模统计至 `714667d`，包含测试和脚本，截止本次报告写入前。
- SQLite 在线备份 11,485,184 字节，1,864 节课。仅拷贝到临时目录后写入。大规模场景在复制库补历史课到指定总数，查询范围仍相同。没有将全库节数当作单次返回量。
- Edge 1440×900 合成数据，每次新建浏览器资料和隔离服务，三轮中位数。首次打开首页含静态资源，后续为同一会话内切换，等待页面数据、操作完成和两个绘制帧。班级另验可见行高，通知保留所有发送对象，离屏卡片滚动时布局。耗时包含请求和呈现，未把骨架显示计为完成。各场景并非都测了清空操作系统缓存的冷启动。
- API 每项按固定顺序先发一次，再取 5 次暖请求中位数，课程范围取 25 次。首次值可能复用先前页面的派生数据。Excel 两种日志设置分别三次独立进程。后台场景各一次，40 个查询每 50 ms 一个，并在 300、700 ms 写入签到和普通学生充值，不能与上轮纯读负载直接比较。
- [机器可读数据](system-performance.json) 的 compact20261215 节按前后顺序记录。默认单位毫秒，CDP Duration 为秒。CPU 为进程消耗时间，API 为暖请求均摊，RSS 为进程峰值。负百分比表示变慢或增加。三次样本只作方向参考。

## 功能和实现边界

| 范围 | 保留的行为与检查 |
|---|---|
| 首页、课程总表、矩阵、家长和教师通知 | 保留原课程状态、增改删和复制入口、筛选、排课、日期、冻结列、打勾及真实 PNG 复制。课程总表使用原按需选择器，未改动课程冲突规则。 |
| 班级管理、学生档案 | 班级仍按教师、年级、科目和完整学生集合识别。只在一次排序中复用类型和学生排序键。跳过完整元数据的空更新，缺失字段继续补齐。表格委托事件，班级名在点击或 Tab 后编辑。单节课型更新先核对顺序及其他行，变化则完整刷新。 |
| 费用汇总、充值、期初余额、学生查询、期间概览 | 按月取出结转候选对应记录，保留来源优先和 ID 次序。按学生分组复用原费用明细。保留账务算法、全局期初、跨月重算、薪资规则、缓存权限与失效条件。 |
| 教师薪资、车费、课时、档案、员工薪资与考勤、日常开销 | 保留模板、混合课型、历史推断及按月隔离，未改变金额或公式。 |
| 托管五页 | 每日签到、学生、流水、费用、设置，沿用同款详情、账单、统计和分账。核对只读、单页授权、防越权、冲正、重放、旧导入和 v7 冲突保护。 |
| 设置六页 | 外观、基础数据、费用标准、数据中心、日志、账号权限。保留危险操作提示、教务限制、备份校验、保留策略、批量下载。百度网盘使用模拟提供方，未接触真实网盘。 |

30 个导航页面均在 Edge 中打开，另测薪资规则和角色页签。对照 21 个快照业务请求的稳定字段摘要一致，排除了动态时间、日志列表和写入时间戳。日志和权限另有定向用例。对 155 人各比较完整和部分日期区间账单摘要，结果一致。独立输入下修改首次和命中返回值不污染后续结果。未穷举所有角色与操作组合，未在生产环境验收。

## 界面与组件

通知按学生建索引，消除按人重复拆分整段课程。两页共用日期、模式、尾句、打勾工具栏，保留家长小班遮名开关和教师原图。班级、费用、充值、期初去掉与筛选区重复的计数，数据中心、外观和账号页减少重复副标题。保留单位、读写限制、筛选总数和危险操作。复用测宽画布，上限 8192 个文本键，班级表头和数据定宽后再排版表体。手机导航限制高度并可滚动。

合成截图留在本机 `.tuoguan-local/extreme/`，使用 `baseui2.json`、`endui2.json` 加 `.courseNotice.png` 或 `.classGroups.png` 对照。家长通知第一张预览上沿从约 420 px 上移到 387 px。手机 390×844 深色截图中，导航下沿从约 438 px 收至 219 px。检查十个深色窄屏入口和五档表格宽度，未见页面横向溢出。图片通过环境变量按需生成，不纳入仓库。

## 实测耗时

| 模块 | 优化前 | 优化后 | 倍数 | 减少 |
|---|---:|---:|---:|---:|
| 首页 | 450.7 | 425 | 1.06× | 5.7% |
| 课程总表 | 371.9 | 350.2 | 1.06× | 5.8% |
| 筛选 | 107 | 107.9 | 0.99× | -0.8% |
| 搜索 | 134.4 | 131.7 | 1.02× | 2.0% |
| 排课模式 | 119.8 | 125.2 | 0.96× | -4.5% |
| 学生选择 | 31.7 | 31.4 | 1.01× | 0.9% |
| 单格保存 | 41.7 | 36.7 | 1.14× | 12.0% |
| 矩阵课表 | 78.2 | 72.4 | 1.08× | 7.4% |
| 学生费用汇总 | 451.2 | 439.4 | 1.03× | 2.6% |
| 切月 | 318.6 | 294.1 | 1.08× | 7.7% |
| 教师薪资 | 48.5 | 49.1 | 0.99× | -1.2% |
| 学生查询 | 57 | 50.3 | 1.13× | 11.8% |
| 经营总览 | 135 | 132.6 | 1.02× | 1.8% |
| 托管签到 | 151.4 | 149.7 | 1.01× | 1.1% |
| 托管费用 | 61.7 | 64.1 | 0.96× | -3.9% |
| 托管详情 | 46.9 | 62.5 | 0.75× | -33.3% |
| 托管复制 | 75.4 | 75.2 | 1.00× | 0.3% |
| 操作日志 | 59.8 | 44.6 | 1.34× | 25.4% |
| 家长群通知 | 874.5 | 230.6 | 3.79× | 73.6% |
| 教师通知 | 193.8 | 220.9 | 0.88× | -14.0% |
| 充值记录 | 276 | 285.7 | 0.97× | -3.5% |
| 期初余额 | 25.7 | 43.2 | 0.59× | -68.1% |
| 班级管理 | 1640.7 | 812.1 | 2.02× | 50.5% |
| 学生档案 | 436.6 | 443 | 0.99× | -1.5% |
| 教师档案 | 67.7 | 67.6 | 1.00× | 0.1% |
| 教师车费 | 28.3 | 24.3 | 1.16× | 14.1% |
| 教师课时 | 62.8 | 59.3 | 1.06× | 5.6% |
| 薪资规则 | 29.6 | 27 | 1.10× | 8.8% |
| 员工薪资 | 82.5 | 94.6 | 0.87× | -14.7% |
| 员工考勤 | 25.9 | 30.4 | 0.85× | -17.4% |
| 日常开销 | 29.4 | 27.8 | 1.06× | 5.4% |
| 托管学生 | 48.2 | 46.3 | 1.04× | 3.9% |
| 托管流水 | 45.9 | 47 | 0.98× | -2.4% |
| 托管设置 | 46.1 | 46.8 | 0.99× | -1.5% |
| 基础数据 | 29.9 | 30.3 | 0.99× | -1.3% |
| 费用标准 | 30.1 | 29.7 | 1.01× | 1.3% |
| 账号权限 | 45 | 32 | 1.41× | 28.9% |
| 数据中心 | 97.4 | 79.2 | 1.23× | 18.7% |
| parent PNG | 3 | 2.4 | 1.25× | 20.0% |
| teacher PNG | 5 | 4.8 | 1.04× | 4.0% |
| student PNG | 25.3 | 24.6 | 1.03× | 2.8% |
| 含日志生成 | 2495.17 | 2415.77 | 1.03× | 3.2% |
| 含日志结构校验 | 518.18 | 560.13 | 0.93× | -8.1% |
| 含日志完整验证 | 1008.78 | 1007.6 | 1.00× | 0.1% |
| 含日志完整恢复 | 1453.31 | 1414.87 | 1.03× | 2.6% |
| 含日志覆盖导入 | 1390.82 | 1358.88 | 1.02× | 2.3% |
| 含日志生成 CPU | 2954 | 2891 | 1.02× | 2.1% |
| 含日志峰值 MiB | 496.98 | 403.89 | 1.23× | 18.7% |
| 无日志生成 | 1537.37 | 1524.21 | 1.01× | 0.9% |
| 无日志结构校验 | 327.42 | 314.03 | 1.04× | 4.1% |
| 无日志完整验证 | 608.26 | 598.58 | 1.02× | 1.6% |
| 无日志完整恢复 | 824.49 | 836.62 | 0.99× | -1.5% |
| 无日志覆盖导入 | 838.25 | 823.74 | 1.02× | 1.7% |
| 无日志生成 CPU | 2031 | 1907 | 1.07× | 6.1% |
| 无日志峰值 MiB | 407.81 | 353.32 | 1.15× | 13.4% |
| 备份 | 3953.48 | 3688.24 | 1.07× | 6.7% |
| 查询中位 | 10.13 | 9.73 | 1.04× | 3.9% |
| 查询 P95 | 206.15 | 98.44 | 2.09× | 52.2% |
| 签到写入 | 9.78 | 10.9 | 0.90× | -11.5% |
| 充值写入 | 267.38 | 175.55 | 1.52× | 34.3% |
| 合计采样 MiB | 601.78 | 581.98 | 1.03× | 3.3% |

班级 1,952 行，DOM 46,119→44,167，脚本 79→36 ms，布局 426→223 ms，长任务 2→2，最长 759→606 ms。通知 412 个对象、1,342 行，DOM 保持 39,038，布局 427→32 ms，长任务 2→1，最长 685→116 ms。两者均为一次 API。首页 4 个 API，资源传输 1,052,262→1,043,332 字节。教师通知、期初余额、托管详情和含日志结构校验有回退。短操作会受帧间隔影响，未证明这些差异是持续回退，后续应关注高分位及滚动流畅度。

家长、老师图摘要相同。学生图含生成时间，固定北京时间 2026-12-15 10:00 后两版 29 节课的 1160×1634 图片摘要相同。托管复制经过系统剪贴板读回 image/png。

## 接口实测

| 数据和接口 | 首次 | 暖前 | 暖后 | 倍数 | 减少 | SQL 次数 | 压缩协商后字节 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 10000 lessons | 19.31→17.23 | 9.53 | 9.22 | 1.03× | 3.3% | 8→8 | 23912→23912 |
| 10000 save | 6.57→6.29 | 2.76 | 3.12 | 0.88× | -13.0% | 16→16 | 891→891 |
| 10000 insert | 7.88→7.4 | 6.9 | 7.13 | 0.97× | -3.3% | 16→16 | 641→641 |
| 50000 lessons | 17.45→16.41 | 8.8 | 9.18 | 0.96× | -4.3% | 8→8 | 23912→23912 |
| 50000 save | 5.91→7.17 | 2.96 | 3.12 | 0.95× | -5.4% | 16→16 | 891→891 |
| 50000 insert | 19.79→21.7 | 18.27 | 19.91 | 0.92× | -9.0% | 16→16 | 641→641 |
| 100000 lessons | 17.05→16.69 | 9.25 | 9.22 | 1.00× | 0.3% | 8→8 | 23912→23912 |
| 100000 save | 6.46→6.25 | 3.3 | 3.24 | 1.02× | 1.8% | 16→16 | 891→891 |
| 100000 insert | 33.93→33.19 | 31.96 | 31.37 | 1.02× | 1.8% | 16→16 | 642→642 |
| 快照 lite | 11.39→15.32 | 7.2 | 7.44 | 0.97× | -3.3% | 22→22 | 27616→27616 |
| 快照 dashboard | 137.84→142.74 | 8.74 | 9.5 | 0.92× | -8.7% | 13→13 | 3509→3509 |
| 快照 full | 213.55→210.29 | 31.29 | 30.58 | 1.02× | 2.3% | 7→7 | 175816→175816 |
| 快照 finance | 162.99→167.7 | 2.95 | 3.46 | 0.85× | -17.3% | 8→8 | 9641→9641 |
| 快照 query | 10.47→13.99 | 3.52 | 4 | 0.88× | -13.6% | 10→10 | 29229→29229 |
| 快照 pricing | 7.5→7.81 | 6.59 | 6.75 | 0.98× | -2.4% | 16→16 | 3974→3974 |
| 快照 classes | 30.51→28.01 | 35.63 | 26.27 | 1.36× | 26.3% | 362→14 | 140955→140955 |
| 快照 teachers | 3.47→2.17 | 1.37 | 1.77 | 0.77× | -29.2% | 8→8 | 4745→4745 |
| 快照 students | 32.07→19.03 | 18.41 | 17.53 | 1.05× | 4.8% | 10→10 | 45620→45620 |
| 快照 salaryRules | 4.13→4.87 | 4.09 | 4.3 | 0.95× | -5.1% | 8→8 | 124282→124282 |
| 快照 recharges | 2.43→2.36 | 2.47 | 1.59 | 1.55× | 35.6% | 8→8 | 22879→22879 |
| 快照 logs | 4.38→4.46 | 2.88 | 2.66 | 1.08× | 7.6% | 10→10 | 13737→13726 |
| 快照 tgStatement | 9.78→6.67 | 2.01 | 2.22 | 0.91× | -10.4% | 12→12 | 3070→3070 |
| 快照 tgAttendance | 7.29→8.79 | 4.74 | 4.72 | 1.00× | 0.4% | 12→12 | 105921→105921 |
| 快照 tgStudents | 5.02→4.68 | 5.19 | 4.65 | 1.12× | 10.4% | 12→12 | 111611→111611 |
| 快照 tgLedger | 2.8→3.06 | 1.99 | 1.41 | 1.41× | 29.1% | 10→10 | 17866→17866 |
| 快照 tgSummary | 10.3→9.36 | 13.64 | 8.53 | 1.60× | 37.5% | 16→16 | 158999→158999 |
| 快照 tgSettings | 2.2→1.67 | 1.27 | 0.95 | 1.34× | 25.2% | 8→8 | 1622→1622 |
| 快照 script | 27.48→22.26 | 7.87 | 6.8 | 1.16× | 13.6% | 0→0 | 225186→216173 |
| 快照 styles | 9.38→9.44 | 3.82 | 3.32 | 1.15× | 13.1% | 0→0 | 61533→61114 |
| 快照 lessons | 13.8→9.59 | 8.63 | 8.49 | 1.02× | 1.6% | 8→8 | 23912→23912 |
| 快照 save | 12.94→7.33 | 3.53 | 2.85 | 1.24× | 19.3% | 16→16 | 891→891 |
| 快照 insert | 4.06→4.26 | 3.8 | 3.44 | 1.10× | 9.5% | 16→16 | 640→640 |

班级暖查询 CPU 43.6→28.2 ms。SQL 少约 96.1%，请求仍需读取、分组和序列化。备份期间主进程 CPU 781→499 ms，SQL 695→520，主进程峰值 152.45→147.31 MiB。另以 Windows WorkingSet64 汇总该服务和采到的直接子进程，分别 10 和 11 次采样，最多两个子进程。合计峰值为采样估计，可能重复计共享页或遗漏短峰。两轮各 40 次查询零失败。没有扩大后台并发。

## 代码规模

统计 git ls-files 中的文本，换行统一 LF。全行注释、空白和有效行分别计数，注释数为近似值。重复行用连续 8 行去首尾空白的相同有效文本，后续出现的位置取并集。只能发现字面重复。公共前端为 app.js、tuoguan.js 之外的前端 JS，业务模块为 src/domain，二者均为子集。二进制只计文件数。表中完整 Git 截至代码和测试提交。另计本轮文档后为 228 个文件、94,670 有效行，比起点减少 556 行（0.58%）。文档包含测量数据，整个仓库文本字节略有增加。

| 类别 | 前 | 后 | 减少行 | 比例 | 文件 | 空白 | 注释 | 字节 | 重复行 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 前端 JS | 21086 | 20284 | 802 | 3.8% | 13 | 1229→1175 | 121→122 | 1130156→1089078 | 134→95 |
| 后端 JS | 23349 | 23347 | 2 | 0.0% | 46 | 1021→1014 | 174→177 | 1243175→1243041 | 254 |
| CSS | 12473 | 12319 | 154 | 1.2% | 1 | 1911→1881 | 84→85 | 342423→339603 | 360 |
| HTML | 58 | 58 | 0 | 0.0% | 1 | 0 | 0 | 2765→2718 | 0 |
| 公共前端 JS | 875 | 906 | -31 | -3.5% | 11 | 10 | 15→16 | 73947→75598 | 0 |
| 业务模块 | 5162 | 5169 | -7 | -0.1% | 28 | 79 | 63 | 215700→215890 | 0 |
| 生产源码 | 56966 | 56008 | 958 | 1.7% | 61 | 4161→4070 | 379→384 | 2718519→2674440 | 794→755 |
| 测试 | 25417 | 25458 | -41 | -0.2% | 90 | 797 | 66→69 | 1626436→1629643 | 3334 |
| 脚本 | 3146 | 3162 | -16 | -0.5% | 25 | 292 | 37 | 163303→164687 | 102 |
| 生成及锁文件 | 24 | 24 | 0 | 0.0% | 2 | 0 | 0 | 609 | 0 |
| 配置及其他 | 241 | 241 | 0 | 0.0% | 8 | 28 | 0 | 9926 | 0 |
| 文档 | 9432 | 9432 | 0 | 0.0% | 40 | 1629 | 0 | 929380 | 1457 |
| 静态 PNG | 0 | 0 | 0 | — | 1 | 0 | 0 | 0 | 0 |
| 完整 Git | 95226 | 94325 | 901 | 0.9% | 227 | 6907→6816 | 482→490 | 5448173→5408685 | 5713→5674 |
| public/app.js | 17871 | 17038 | 833 | 4.7% | 1 | 1217→1163 | 99 | 962100→919371 | 107→68 |
| src/server.js | 14857 | 14834 | 23 | 0.2% | 1 | 792→785 | 68→69 | 740514→739684 | 245 |
| public/styles.css | 12473 | 12319 | 154 | 1.2% | 1 | 1911→1881 | 84→85 | 342423→339603 | 360 |
| public/tuoguan.js | 2340 | 2340 | 0 | 0.0% | 1 | 2 | 7 | 94109 | 27 |

结合静态调用、字符串入口、事件、旧 API 和测试查找，删除 54 个无调用的顶层函数、0 个文件。清除旧趋势图、价格审核、周签、旧账号弹窗及相关 CSS。保留迁移和兼容代码。生产重复行比例 1.39%→1.35%，净减 44,079 字节。角色、金额、校验、旧格式和真实交互仍占主体。未引入新依赖，也未把代码外移或压缩来凑比例。

## 定向验收

去重后 332 个独立叶用例通过，未解决失败 0。UI 44、第二轮新增覆盖 8、Excel 103、财务 27、综合新增覆盖 148、补充 2。重复、父用例与基线诊断不累加。下列为实际命令，省略日志重定向。

```powershell
$env:TEST_BROWSER='edge'
node --test --test-reporter=tap --test-concurrency=1 tests/class_sorting.test.js tests/class_group_template_refinement.test.js tests/course_notice_privacy.test.js tests/adaptive_table_columns.test.js tests/page_first_load.test.js tests/pinyin_log_layout_permission.test.js tests/lesson_large_table.test.js tests/matrix_screenshot_layout.test.js
node --test --test-reporter=tap --test-concurrency=1 --test-name-pattern='Edge parent previews|detailed screenshots remove|long business values' tests/course_notice_privacy.test.js tests/matrix_screenshot_layout.test.js tests/pinyin_log_layout_permission.test.js
node --test --test-reporter=tap --test-concurrency=1 tests/export_generation_performance.test.js tests/excel_size_analysis.test.js tests/full_excel_restore.test.js tests/excel_import_template.test.js
node --test --test-reporter=tap --test-concurrency=1 --test-name-pattern='shared fee calculation|400-course fixture|single writes and retained|salary tables reject|automatic base follows|missing rule is explicit|monthly coefficient accepts|small class actual|historical covers|legacy comparison uses|reserved candidates|reconciliation uses|zero completed courses|retired fee endpoint|scoped grouping|query-only page|effective counts|restoration preview|custom target mismatch|one transaction restores|new courses follow|legacy opening balance|identical legacy rows|different legacy values|global opening-balance|recharge dates override|student statement checkpoints' tests/fee_details_performance.test.js tests/student_pricing_performance.test.js tests/salary_store.test.js tests/finance_metrics_status.test.js tests/fee_reconciliation.test.js tests/student_query_integration.test.js tests/student_query_expansion.test.js tests/opening_balance_global.test.js tests/recharge_month.test.js
node --test --test-reporter=tap --test-concurrency=1 tests/class_group_template_refinement.test.js tests/adaptive_table_columns.test.js tests/unified_filters.test.js tests/table_index_compact.test.js
node --test --test-reporter=tap --test-concurrency=1 tests/class_group_template_refinement.test.js
node --test --test-reporter=tap --test-concurrency=1 tests/class_group_template_refinement.test.js
node --test --test-reporter=tap --test-concurrency=1 tests/class_group_template_refinement.test.js tests/adaptive_table_columns.test.js tests/unified_filters.test.js tests/course_type_history.test.js tests/course_type_history_integration.test.js tests/data_center_api.test.js tests/backup_async.test.js tests/backup_batch_download.test.js tests/baidu_backup.test.js tests/tuoguan_finance.test.js tests/tuoguan_statement.test.js tests/tuoguan_batch.test.js tests/tuoguan_protection.test.js tests/student_fee_local_updates.test.js tests/tuoguan_matrix_table_refine.test.js
node --test --test-reporter=tap --test-concurrency=1 --test-name-pattern='Edge unified detail|role page boundaries|failed publication leaves' tests/tuoguan_matrix_table_refine.test.js tests/tuoguan_detail_permission_status.test.js tests/backup_service.test.js
node --test --test-reporter=tap --test-concurrency=1 --test-name-pattern='backup completing|owner creates and verifies|managed backup download|remote download refuses|legacy list endpoint|old text normalizes' tests/data_center_api.test.js tests/tuoguan_protection.test.js
```

初次通知页丢失局部变量导致三项失败，恢复后原断言通过。班级名测试发现程序点击并不保证聚焦，已同时处理点击和 focusin，补验 Tab、保存读回和只读。一次 Edge CDP 启动超时单项重测通过。相邻备份用例共用秒级目标名，第二个成功用例仅在重名时等下一秒，另测同名拒绝覆盖。旧托管测试在基线也要求原文重放报冲突，现行同步规则保留单方编辑。调整为验证重放不恢复已移除的日期和学生、不扣费，并用双方修改同一档案验证冲突及整批回滚。没有修改生产同步协议。

基准命令中的目录指向本机临时检出和已关闭的快照，重测需新建输出目录。UI 剪贴板选项会写入合成图。仅用含学生定价、签到样本和可用课程的隔离快照。原始结果、快照、账号、账单及 Excel 不提交。

```powershell
$d='.tuoguan-local/extreme'
$env:UI_BENCH_CLIPBOARD='1'
# 在基线和优化版分别运行。第二轮额外设置 UI_BENCH_SCREENSHOTS=1
node scripts/benchmark_ui.js "$d/end" "$d/endui2.json"
node scripts/benchmark_system.js "$d/end" "$d/before-local.sqlite" api
foreach ($mode in '10000','50000','100000','backup') {
  node scripts/benchmark_system.js "$d/final" "$d/before-local.sqlite" $mode
}
node scripts/excel_backup/benchmark_generation.js --snapshot "$d/before-local.sqlite" --output "$d/finalexcel1" --measure-readback
node scripts/excel_backup/benchmark_generation.js --snapshot "$d/before-local.sqlite" --output "$d/restore-with" --restore
# 两条 Excel 命令均另加 --without-logs 运行。计时各三轮，恢复核对各一轮。
```

## 结论和后续

优先保留有证据的改动。Excel 用 UTF-8 分块编码，比额外的延迟解压和重读试验更简单，后者没有进一步降低实测峰值。仍需完整压缩、解码、校验摘要、逐字段恢复和事务。暂不改协议，不新增独立工作进程池、虚拟化全表或长期金额缓存。后续优先检查班级长任务、教师通知排版和低配置机器备份峰值。小于几十毫秒的常规查询不宜再加缓存。网盘真机、正式服务器及全角色全操作组合仍需按需人工确认。

## 本地 5177 核对

以下命令用于服务尚未运行时。启动会按原设置检查补备份和轮换，本轮已在本机另存可能受影响的旧备份及校验文件。若端口被占用，先核对进程，不结束未知进程。第一窗口保持运行。

~~~powershell
$project = 'E:\Learning-学习\按软件分类\GitHubProjects\liming-course-system'
Set-Location -LiteralPath $project
if ((git branch --show-current) -ne 'feature/extreme-performance-codebase-simplification') { throw '分支不符' }
if ((git status --porcelain) -or ((git rev-parse HEAD) -ne (git rev-parse '@{upstream}'))) { throw '请核对工作区和跟踪分支' }
if (Get-NetTCPConnection -State Listen -LocalPort 5177 -ErrorAction SilentlyContinue) { throw '端口已占用' }
$env:HOST='127.0.0.1'
$env:PORT='5177'
$env:APP_VERSION=$null
$env:APP_GIT_COMMIT=$null
$env:DATA_DIR=(Resolve-Path -LiteralPath '.\data').Path
$env:DB_PATH=(Resolve-Path -LiteralPath '.\data\liming-local.sqlite').Path
git rev-parse HEAD
node .\src\server.js
~~~

第二窗口比对监听 PID 和第一窗口 Runtime 的 pid，第一窗口 SQLite 应指向项目 data 下的 liming-local.sqlite。再核对实际服务与磁盘文件。

~~~powershell
Set-Location -LiteralPath 'E:\Learning-学习\按软件分类\GitHubProjects\liming-course-system'
$listener=Get-NetTCPConnection -State Listen -LocalPort 5177 -ErrorAction Stop
Get-Process -Id $listener.OwningProcess | Select-Object Id,ProcessName,Path
$base='http://127.0.0.1:5177'
$v=Invoke-RestMethod -Uri "$base/api/version" -TimeoutSec 5
$v
if ($v.git_commit -ne (git rev-parse HEAD) -or $v.source_dirty -or $v.app_version -ne '20261215-compact') { throw '后端版本不符' }
$html=(Invoke-WebRequest -Uri "$base/" -UseBasicParsing).Content
foreach($name in 'app.js','course-details.js','styles.css') {
  if (-not $html.Contains("/$name?v=20261215-compact")) { throw "前端引用不符 $name" }
  node -e "fetch('$base/$name?v=20261215-compact').then(r=>r.arrayBuffer()).then(b=>require('node:assert/strict').deepEqual(Buffer.from(b),require('node:fs').readFileSync('public/$name')))"
  if ($LASTEXITCODE) { throw "资源内容不符 $name" }
}
~~~
