# 全系统性能优化与验收

## 2026-12-15 补充

北京时间 2026-12-15 17:04 完成隔离验收汇总。以 12 月 12 日最终提交重新测量，[本轮实施报告](COMPACT_PERFORMANCE.md)和 [JSON](system-performance.json) 的 compact20261215 节记录 38 个 Edge 场景、接口、Excel、并发写入和代码规模。班级管理 2.02 倍，家长群通知 3.79 倍，生产有效行减少 1.68%，332 个独立用例通过。当前分支请使用[新版 5177 核对步骤](COMPACT_PERFORMANCE.md#本地-5177-核对)。下文保留上一轮数据及历史启动步骤。

## 2026-12-12 原记录

北京时间 2026-12-12 10:51 完成。分支 `feature/system-wide-performance-optimization`，运行版本 `20261212-system-performance`。可查阅[分项聚合数据](system-performance.json)、[Excel 专项](inline-excel-performance.md)及[逐轮 Excel 数据](inline-excel-performance.json)。

## 结论与口径

矩阵课表 9.00 倍，课程总表 4.64 倍，切月 3.63 倍，经营总览页面 4.48 倍。含日志 Excel 生成 2.08 倍，已有前置备份时的覆盖导入 6.82 倍。没有全系统统一的 5–7 倍结论。最大改善之一是后台备份期间仍能查询课程。

- 基线为上轮课型分支 `a9ad0dab60c07ad4d7520f31a7baa03b143b0e19`，与当时 main 的文件树相同。最终功能提交 `724d3763c067c93dee66a8017d199cb0c0be766c`，之后只补文档。开始时 5177 无监听，未用旧常驻进程计时。HTTP 和 Edge 分别从干净工作树启动，用 /api/version 校验提交及源码状态。Excel 和计算分项在对应模块完成时取样，后续仅补请求边界保护，未修改这些计算与文件格式。
- Windows，Node 24.15.0，Ryzen 7 7735HS，16 逻辑处理器，可用物理内存约 27.7 GiB。SQLite 在线快照 11,485,184 字节，1,864 节课、10,386 条日志、18 名托管学生、649 条签到、635 条账本事件。复制到临时目录后才执行写入，隔离库停用自动调度及外部连接，使用真实登录和权限校验。所有比较均在同机、同规模、同场景内进行。真实快照、认证信息、诊断日志、CPU Profile、图片及工作簿均未入库。
- 先按慢路径排序，重点定位阻塞式备份、覆盖导入、完整导出与回读、班级表、课程总表、费用汇总、切月、首页、通知预览、矩阵、经营总览、排课和大库新增。随后分开改 Excel、服务端和浏览器，再扩大课量、测并发、检查历史结果与切换账号。各阶段和各层耗时有重叠。倍数为前值除以后值，减时为 1 减去后值与前值之比，负数表示耗时增加。
- 除特别标注，三轮独立进程取中位数。无外网延迟，开发机有其他负载，未锁定 CPU 频率或清操作系统文件缓存。早期测试负载较高。小幅变化、几毫秒级接口及个别页面的差异不能直接归因于某一行代码。12 月 9 日的数据只作历史参考。

## 浏览器页面

Edge 158.0.4370.61，1440 × 900，DPR 1，每轮新浏览器、服务、合成库。32 名教师、256 名学生、1,952 节 11–12 月课程、256 条充值、32 名托管学生、预置 1 万条操作日志。已登录的首次导航从导航起点计至首页数据就绪再过两帧，不含输入密码。随后同一会话按下表顺序调用实际页面加载或交互函数，等待数据、渲染及两帧。学生查询、经营总览和薪资等会利用前面页面的缓存。单格备注实际保存。请求数与传输量来自对应窗口完成的 Resource Timing 记录，脚本列是 CDP ScriptDuration 差值。

| 场景 | 优化前 ms | 优化后 ms | 倍数 | 减时 | 请求数 | 脚本 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 已登录首页 | 2103.9 | 1020.6 | 2.06× | 51.5% | 4 → 4 | 105.65 → 101.02 |
| 课程总表 | 3988.7 | 859.9 | 4.64× | 78.4% | 4 → 4 | 2.73 → 1.09 |
| 科目筛选 | 349.3 | 266.1 | 1.31× | 23.8% | 0 → 0 | 169.57 → 91.15 |
| 学生搜索 | 404.4 | 278.8 | 1.45× | 31.1% | 0 → 0 | 242.71 → 122.59 |
| 排课模式 | 1214.7 | 265.5 | 4.58× | 78.1% | 0 → 0 | 968.01 → 65.18 |
| 展开选人 | 122.6 | 97.3 | 1.26× | 20.6% | 0 → 0 | 21.66 → 8.03 |
| 保存单格备注 | 55 | 52.5 | 1.05× | 4.5% | 1 → 1 | 2.15 → 2.13 |
| 矩阵课表 | 1470.8 | 163.5 | 9.00× | 88.9% | 3 → 1 | 2.08 → 1.08 |
| 学生费用汇总 | 3193.8 | 909.9 | 3.51× | 71.5% | 1 → 1 | 1.35 → 1.31 |
| 切换月份 | 2259.2 | 622.1 | 3.63× | 72.5% | 2 → 1 | 2.36 → 2.45 |
| 教师薪资汇总 | 107.7 | 84.6 | 1.27× | 21.4% | 0 → 1 | 10.55 → 7.48 |
| 学生查询 | 373.3 | 113.9 | 3.28× | 69.5% | 2 → 2 | 7.72 → 7.32 |
| 经营总览 | 1459.2 | 325.8 | 4.48× | 77.7% | 1 → 1 | 0.87 → 0.6 |
| 每日签到 | 322.7 | 288.6 | 1.12× | 10.6% | 1 → 1 | 20.43 → 17.86 |
| 托管费用 | 127.2 | 79.7 | 1.60× | 37.3% | 1 → 1 | 6.04 → 4.89 |
| 托管费用详情 | 77.4 | 76.2 | 1.02× | 1.6% | 1 → 1 | 8.93 → 7.17 |
| 托管复制完成 | 119.6 | 105.2 | 1.14× | 12.0% | 0 → 0 | 2.36 → 2.08 |
| 操作日志 | 65.1 | 63.2 | 1.03× | 2.9% | 1 → 1 | 0.86 → 0.55 |
| 家长群课程通知 | 2104.9 | 2053.6 | 1.02× | 2.4% | 1 → 1 | 6.16 → 4.41 |
| 老师课程通知 | 513.2 | 426.2 | 1.20× | 17.0% | 1 → 1 | 6.64 → 6.04 |
| 充值记录 | 777.3 | 688 | 1.13× | 11.5% | 1 → 1 | 43.43 → 33.13 |
| 期初余额 | 65.4 | 47.6 | 1.37× | 27.2% | 1 → 1 | 3.94 → 1.8 |
| 班级管理 | 4639.7 | 3816.7 | 1.22× | 17.7% | 1 → 1 | 216.86 → 204.66 |
| 学生档案 | 1127.9 | 869 | 1.30× | 23.0% | 1 → 1 | 47.4 → 34.5 |
| 教师档案 | 195.5 | 129.6 | 1.51× | 33.7% | 0 → 0 | 12.03 → 6.26 |
| 车费明细 | 81.2 | 49.5 | 1.64× | 39.0% | 0 → 0 | 0.83 → 0.67 |
| 课时明细 | 188.8 | 105.5 | 1.79× | 44.1% | 2 → 2 | 6.62 → 5.32 |
| 薪资规则 | 41.7 | 32.9 | 1.27× | 21.1% | 1 → 1 | 3.05 → 2.11 |
| 员工薪资 | 227.5 | 220.7 | 1.03× | 3.0% | 3 → 3 | 0.75 → 0.46 |
| 员工考勤 | 51.6 | 48.1 | 1.07× | 6.8% | 3 → 3 | 0.75 → 0.47 |
| 日常开销 | 33.3 | 28.6 | 1.16× | 14.1% | 1 → 1 | 0.74 → 0.5 |
| 托管学生 | 112.9 | 97.1 | 1.16× | 14.0% | 1 → 1 | 4.02 → 3.52 |
| 托管流水 | 62.4 | 58.5 | 1.07× | 6.3% | 1 → 1 | 1.81 → 1.39 |
| 托管设置 | 58.9 | 46.1 | 1.28× | 21.7% | 1 → 1 | 4.37 → 2.48 |
| 基础数据 | 47.1 | 33.8 | 1.39× | 28.2% | 0 → 0 | 0.75 → 0.49 |
| 费用标准 | 38.3 | 27.3 | 1.40× | 28.7% | 0 → 0 | 0.85 → 0.56 |
| 账号与角色 | 76.2 | 74.4 | 1.02× | 2.4% | 2 → 2 | 10.48 → 10.39 |
| 数据中心 | 171.9 | 153.2 | 1.12× | 10.9% | 1 → 1 | 0.79 → 0.52 |

- 排课下拉按展开创建选项。200 行场景内容节点由 110,678 减到 7,078，少 93.6%。三轮 38 个场景中表体行数和首表列宽均一致，35 项 DOM 数量也一致。差异只在排课、选人、保存三步的隐藏选项。复用过滤和排序结果，减少列宽测量及图表重复工作。保留完整表体、冻结列、查找、选中和截图逻辑。
- 矩阵使用自己的冲突计算，进入时省掉无关请求。教师资料延迟到需要时读取，所以接着进薪资页会多 1 个请求。总请求 44 → 42，API 传输 11,390,130 → 1,218,873 B，所有资源 13,727,105 → 2,207,208 B。38 步脚本累计 1,921.41 → 759.94 ms，布局 3,989.38 → 3,527.98 ms。长任务从 27 到 25，开发中间版曾为 28，仍有明显波动。没有以整组场景的累计耗时代表单页。
- 班级管理仍需 3.82 秒，家长通知 2.05 秒，大量实际表格和预览布局值得继续定位。当前没有引入虚拟列表或强制隐藏未滚入的行，以保留 Ctrl+F、多选、打印及截图语义。

### 图片

| PNG | 尺寸 | 优化前 ms | 优化后 ms | 倍数 | 减时 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 家长 | 967×334 | 6.3 | 5.9 | 1.07× | 6.3% |
| 老师 | 1327×466 | 11.9 | 9.6 | 1.24× | 19.3% |
| 学生 | 1160×1634 | 54.1 | 48 | 1.13× | 11.3% |

每类每轮生成并编码 7 次，取轮内中位数再取三轮中位数。家长与老师 PNG 字节相同。学生图包含生成时间，常规计时摘要不同，单独固定北京时间 2026-12-12 10:00 后 29 节课的图像 SHA-256 相同。托管复制从点击计至真实写入后出现成功提示，再从系统剪贴板确认 image/png。保留一键复制、姓名隐私及分辨率。绘图本身已在几至几十毫秒，本轮沿用 Canvas 与原编码器，未采用 OffscreenCanvas 或长期图片缓存，未达到 2–5 倍。

## HTTP 和数据库

真实快照选课程最多的月，范围查询为 2026-07-01 至 07-28。托管取签到最多的学生月份。每次启动依次请求各接口，首请求只代表本轮首次调用该路径，之前接口可能已填充共享缓存。主列为后续请求的中位数，写入连续执行，每次仍会触发失效。每轮 lessons 25 次，其余各 5 次，P95 先按轮取最近秩再取三轮中位数，小样本 P95 等于该轮最大值。SQL 次数统计 exec、get、all、run 的调用，耗时还含 prepare。传输为响应体 Content-Length。聚合 JSON 还列出首请求 SQL、CPU、历史峰值 RSS 及每轮耗时。

| 接口 | 首请求 ms | 优化前 ms | 优化后 ms | 倍数 | 减时 | 每轮 P95 ms | SQL 次 | SQL ms | 传输 B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| lite | 34.11 → 25.73 | 20.9 | 16.4 | 1.27× | 21.5% | 25.82 → 18.75 | 24 → 22 | 10.14 → 8.37 | 27616 → 27616 |
| dashboard | 675.72 → 323.68 | 80.41 | 20.28 | 3.96× | 74.8% | 100.61 → 23.94 | 623 → 13 | 28.26 → 11.17 | 3509 → 3509 |
| full | 1502.54 → 462.45 | 61.34 | 56 | 1.10× | 8.7% | 79.2 → 62.11 | 7 → 7 | 0.5 → 0.43 | 2285723 → 175816 |
| finance | 1148.15 → 385.4 | 213.52 | 4.89 | 43.66× | 97.7% | 255.59 → 6.28 | 6676 → 8 | 121.76 → 1.09 | 9641 → 9641 |
| query | 103.44 → 21.51 | 68.71 | 6.49 | 10.59× | 90.6% | 81.29 → 6.99 | 10 → 10 | 2.58 → 1.1 | 29229 → 29229 |
| pricing | 21.13 → 14.46 | 21.32 | 12.69 | 1.68× | 40.5% | 24.15 → 14.73 | 17 → 16 | 6.55 → 4.59 | 3974 → 3974 |
| classes | 95.8 → 72.37 | 79.99 | 62.26 | 1.28× | 22.2% | 101.16 → 78.95 | 362 → 362 | 28.98 → 24.78 | 140955 → 140955 |
| teachers | 3.24 → 3.88 | 3.2 | 2.75 | 1.16× | 14.1% | 3.82 → 3.67 | 8 → 8 | 1.33 → 1.25 | 4745 → 4745 |
| students | 647.03 → 45.07 | 898.4 | 37.4 | 24.02× | 95.8% | 907.38 → 43.92 | 167 → 10 | 634.44 → 4.58 | 45620 → 45620 |
| salaryRules | 9.64 → 8.59 | 8.96 | 6.08 | 1.47× | 32.1% | 9.12 → 8.6 | 8 → 8 | 2.24 → 1.79 | 124282 → 124282 |
| recharges | 3.89 → 4.28 | 3.43 | 2.76 | 1.24× | 19.5% | 3.92 → 3.68 | 8 → 8 | 1.04 → 0.97 | 22879 → 22879 |
| logs | 8.64 → 6.42 | 4.73 | 4.48 | 1.06× | 5.3% | 5.73 → 5.14 | 10 → 10 | 2.35 → 2.15 | 13738 → 13737 |
| tgStatement | 13.19 → 10.42 | 4.49 | 3.17 | 1.42× | 29.4% | 4.72 → 3.39 | 12 → 12 | 1.11 → 0.86 | 3070 → 3070 |
| tgAttendance | 15.66 → 15.07 | 10.77 | 10.09 | 1.07× | 6.3% | 11.68 → 10.8 | 12 → 12 | 3.25 → 3.06 | 105921 → 105921 |
| tgStudents | 8.03 → 8.45 | 9.34 | 8.09 | 1.15× | 13.4% | 12.27 → 9.44 | 12 → 12 | 3.39 → 2.93 | 111611 → 111611 |
| tgLedger | 4.57 → 4.51 | 3.09 | 2.93 | 1.05× | 5.2% | 3.42 → 3.37 | 10 → 10 | 1.05 → 0.98 | 17866 → 17866 |
| tgSummary | 25.18 → 22.63 | 19.88 | 18.94 | 1.05× | 4.7% | 26.17 → 21.46 | 16 → 16 | 6.13 → 6.31 | 158999 → 158999 |
| tgSettings | 2.74 → 2.84 | 2.17 | 1.81 | 1.20× | 16.6% | 2.53 → 2.94 | 8 → 8 | 0.59 → 0.48 | 1622 → 1622 |
| script | 10.2 → 38.04 | 9.99 | 11.42 | 0.87× | -14.3% | 11.83 → 16.09 | 0 → 0 | 0 → 0 | 980072 → 225186 |
| styles | 5.48 → 15.57 | 6.39 | 5.83 | 1.10× | 8.8% | 6.64 → 6.21 | 0 → 0 | 0 → 0 | 356891 → 61533 |
| lessons | 33.86 → 15.46 | 15.88 | 15.5 | 1.02× | 2.4% | 30.58 → 18.37 | 8 → 8 | 5.64 → 4.73 | 341287 → 23912 |
| save | 12.24 → 13.41 | 6.71 | 6.1 | 1.10× | 9.1% | 7.09 → 6.4 | 18 → 16 | 3.08 → 3.13 | 891 → 891 |
| insert | 62.09 → 6.97 | 52.61 | 6.32 | 8.32× | 88.0% | 62.58 → 7.25 | 27 → 16 | 9.14 → 2.9 | 640 → 640 |
| 1万 lessons | 30.48 → 33.96 | 17.48 | 16.55 | 1.06× | 5.3% | 31.92 → 20.14 | 8 → 8 | 8.57 → 4.87 | 341287 → 23912 |
| 1万 save | 17.23 → 11.56 | 13.88 | 5.08 | 2.73× | 63.4% | 15.67 → 6.81 | 18 → 16 | 10.31 → 2.31 | 891 → 891 |
| 1万 insert | 319.39 → 17.47 | 219.25 | 12.79 | 17.14× | 94.2% | 259.01 → 14.24 | 27 → 16 | 40.03 → 8.73 | 641 → 641 |
| 5万 lessons | 54.77 → 33.95 | 43.97 | 16.83 | 2.61× | 61.7% | 63.73 → 21.76 | 8 → 8 | 33.16 → 4.59 | 341287 → 23912 |
| 5万 save | 53 → 10.87 | 48 | 5.31 | 9.04× | 88.9% | 53.15 → 6.37 | 18 → 16 | 44.54 → 2.59 | 891 → 891 |
| 5万 insert | 1296.79 → 40.72 | 1213.74 | 36.61 | 33.15× | 97.0% | 1374.84 → 42.84 | 27 → 16 | 215.66 → 30.23 | 641 → 641 |

- lite 和 full 为两种初始化，query 为单人账单，pricing 为学生单价，students 为学生档案。lessons 为日期范围，save 改备注，insert 为按既有身份新建一节待上课程，计入历史课型判断、薪资、事务和审计。1 万和 5 万节用相同快照扩充 2024 年历史，查询范围和返回数据量不变。新增测的是整个写入请求，不代表单独推断函数或所有班级都有相同收益。新增请求固定允许已知冲突，未改变实际服务的冲突判断。
- 单节推断先在 SQLite 对老师、年级、科目做必要条件过滤，保留旧数据前后空白，再按完整学生集合及归一化身份精确校验。历史众数、并列时日期时间和 ID、源课复制、人工锁定、停用课型保护不变。批次先建一次历史上下文，按 ID 批读源课程。档案首次上课日期改为一次遍历。班级汇总保留最早记录和可见范围。
- EXPLAIN QUERY PLAN 显示日期条件从 SCAN lessons 到 SEARCH idx_lessons_date，按月从扫描到 idx_lessons_month，部分排序仍有临时 B 树。只新增这两个幂等索引。按学生和日期读托管、日志倒序已用现有索引。测试副本建索引 11,485,184 → 11,522,048 B。相同事务纯插入 1 万行的三轮中位数 89.99 → 121.78 ms，文件 13,541,376 → 14,012,416 B。索引确实增加写入和存储成本，5 万节的实际新增请求仍显著获益。未调低 WAL、同步或外键保障。
- 静态 JS/CSS 强制重新验证，按路径、大小和文件时间复用最多 40 个 gzip 结果，支持 ETag 与 304，HTML 不存储。允许压缩的 GET 大 JSON 按 20 万字符阈值使用异步 gzip 1，接口 private, no-store。首次请求 app.js 因压缩从 10.20 增至 38.04 ms，传输减少约 77%。真实范围查询暖 CPU 从 10.6 增至 13.12 ms，传输减约 93%。保留这个带宽与 CPU 的取舍，小响应和 XLSX 不做二次压缩。沿用 Docker、Nginx 反代和连接设置，未变更生产配置。

## 计算与缓存

实际服务函数计时，去掉 HTTP 和序列化。每项预热一次，冷组每次清派生缓存共 3 次，暖组连续 7 次。月度计算按 7 月，单人账单取课次最多学生的默认期间 2026-02-01 至 10-31。prepare 为语句准备次数，不等于上节的执行次数。初始化暖命中只取已冻结快照，不能把该微小耗时视为浏览器加载速度。

| 计算范围 | 冷 ms | 冷倍数 | 暖 ms | 暖倍数 | 冷 prepare | 暖 prepare |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 月费用明细 | 246.318 → 34.214 | 7.20× | 13.468 → 0.297 | 45.35× | 3072 → 5 | 0 → 0 |
| 学生费用汇总 | 448.934 → 196.945 | 2.28× | 13.809 → 1.102 | 12.53× | 5283 → 69 | 0 → 0 |
| 截至月初汇总 | 632.907 → 295.614 | 2.14× | 0.641 → 0.489 | 1.31× | 6896 → 116 | 0 → 0 |
| 单人账单 | 942.266 → 290.673 | 3.24× | 99.29 → 6.44 | 15.42× | 6965 → 132 | 11 → 9 |
| 教师薪资 | 87.818 → 22.97 | 3.82× | 0.308 → 0.203 | 1.52× | 2442 → 8 | 0 → 0 |
| 经营总览 | 1248.12 → 443.825 | 2.81× | 192.475 → 2.729 | 70.53× | 26600 → 198 | 7464 → 1 |
| 单价规则 | 252.962 → 144.592 | 1.75× | 257.446 → 134.132 | 1.92× | 8 → 7 | 8 → 7 |
| 完整初始化 | 1634.37 → 487.914 | 3.35× | 26.838 → 0.039 | 688.15× | 12810 → 244 | 0 → 0 |

- 月度费用复用收费标准、单价及有效人员，按学生提取需要的行。教师规则批读，薪资资格避免按课重复查询。复用原余额和薪资算法，月末才保存可复用的个人余额。托管事件一次按月分组，仅在同笔签到有后续事件时保留冲正前的批次副本。50 人 × 48 月共 52,800 条合成账本事件，含冲正，预热一次后三次中位数 1,797.12 → 261.85 ms，提速 6.86 倍，结果摘要相同。小库的托管详情仍主要耗在界面及请求。
- 派生缓存默认每类最多 24 项，完整初始化 3 项，个人余额 512 项。费用明细仅对扁平值逐行复制，初始化缓存存入独立冻结副本，每次仍按用户授权裁剪。经营总览复用汇总。授权写入前及请求结束时清理缓存与薪资状态，防止等候请求体时并发读将旧余额填回。保留跨月全量失效，包含修改备注的保守失效。完整恢复后清会话、待导入状态及派生值。依赖应用写入流程，直接在外部改 SQLite 不会触发进程内失效。
- 浏览器按账号、角色和路径合并请求，最多 48 项，5 分钟过期。写入后按前缀或全量清理，防止已失效的在途请求重新填充。切页、切月、快速切矩阵日期时丢弃过期响应。退出或会话失效清理页面、账单和两类课程通知，防止旧请求重新写回。未新增跨设备权限推送，管理员改权后已打开的页面应重新登录，服务端仍逐次校验。
- 8 项计算的返回结果摘要一致。逐一比对 155 名学生 2 月 1 日至 10 月 31 日全段、6 月 12 日至 9 月 17 日跨月区间共 310 份账单，结果全部相同。 在隔离进程中对返回的明细、费用汇总、薪资、经营、账单模拟调用方修改，再读取结果。初次检查把作为输入的 range 也改写了，新旧版均告警。每次传独立范围对象后复核，未发现缓存污染。HTTP 对照排除动态时钟、登录产生的日志行及写入时间。早期新增样本包含 created_at，另在扩容测试去掉该字段核对新增结果。

## Excel v15 与后台任务

| 操作 | 含日志秒 | 倍数 | 不含日志秒 | 倍数 |
| --- | ---: | ---: | ---: | ---: |
| 实际生成并落盘 | 11.661 → 5.602 | 2.08× | 7.143 → 3.924 | 1.82× |
| 其中结构校验 | 5.968 → 1.316 | 4.54× | 3.723 → 0.757 | 4.92× |
| 独立完整校验 | 7.794 → 2.392 | 3.26× | 5.151 → 1.527 | 3.37× |
| 完整恢复 | 10.089 → 3.595 | 2.81× | 6.078 → 2.099 | 2.90× |
| 已有前置备份的覆盖导入 | 24.017 → 3.520 | 6.82× | 15.281 → 2.104 | 7.26× |

按表延后生成 XML，复用共享字符串、已配对连续单元格、关系索引和有限短值摘要，分块计算工作表摘要。复杂结构保留通用解析和 XML 栈。每次确认导入重新读文件及校验，事务写入使用本次已验证数据和预编译语句。保留宏、外链、公式、控制字符、长文本、关系、摘要、事务、外键、原子发布。两种日志设置在相同时间戳下各自逐字节相同，26 张可见、4 张深度隐藏表，46 张受管表逐行逐字段按恢复协议一致，重新导出一致，旧文件可恢复。账号、角色、历史课型来源、金额、托管账本、日志选项均按原协议，托管文本 v7 沿用。

含日志生成 CPU 12.453 → 6.234 秒，峰值 RSS 602.5 → 499.7 MiB，降 17.1%。不含日志 CPU 8.047 → 4.250 秒，峰值 432.6 → 410.3 MiB，降 5.2%。压缩与实际成品结构校验已超过 2 秒，仍有解压成员和行数组同时驻留。未达生成 0.7–1 秒和内存减少 30%–60% 的挑战目标。保留 Deflate 6，未按表创建 Worker 或更换解析库，避免增加低配机峰值与旧协议验证成本。未对第三方库做性能排名。

| 本地手动备份与并发查询 | 前 | 后 |
| --- | ---: | ---: |
| 等待备份校验发布 ms | 16,591.20 | 7,186.81 |
| 课程查询中位数 ms | 15,749.66 | 16.96 |
| 课程查询 P95 ms | 16,482.69 | 20.82 |
| 查询失败总数 | 3 / 120 | 0 / 120 |
| 主事件循环最大延迟 ms | 16,592.67 | 33.88 |
| 主进程 CPU ms | 19,453 | 672 |
| 主进程历史峰值 RSS MiB | 624.65 | 122.46 |

每轮先预热范围查询，手动备份发起后每 50 ms 启动一条同范围查询，共 40 条，取三轮中位数。失败计数单列，P95 按成功响应。备份选择沿用同一快照的本地设置。主进程用 10 ms 分辨率监控事件循环。新版主进程指标不含独立子进程，不能据此推导整机降幅。

同步等待结果的导出、手动本地备份及校验复用数据任务的单个工作槽，等待真实完成并复核当前会话与权限。成功操作仍保留审计。文件校验使用备份锁，下载断开释放流。定时与网盘任务保留既有调度和锁，不保证不同进程的所有重型任务彼此互斥。低配容器还应观察同时运行时的合计 RSS、CPU 限额和磁盘余量。

## 回归与复现

共 282 个独立叶用例通过，未解决失败 0。Excel 102、财务 27、浏览器专项 50、服务与托管等 100、新增并发保护 3。父测试、重复筛选和测试钩子不重复计数。首轮存在旧托管数据缺学段、年级生效日及文本版本差异，旧 Excel 版本断言、按名称筛选漏掉薪资前置用例，以及 Edge 对齐属性和旧卡片布局断言问题。对照基线后修正夹具和断言，补选前置用例，仅复测受影响部分。未重跑全部历史套件。

以下为执行的测试命令，省略日志重定向。Excel 生成和回读完整参数见[专项命令](inline-excel-performance.md)。

```powershell
$env:TEST_BROWSER='edge'
node --test --test-concurrency=1 --test-reporter=tap tests/export_generation_performance.test.js tests/excel_size_analysis.test.js tests/full_excel_restore.test.js tests/excel_import_template.test.js
node --test --test-concurrency=1 --test-name-pattern='shared fee calculation|400-course fixture|single writes and retained|salary tables reject|automatic base follows|missing rule is explicit|monthly coefficient accepts|small class actual|historical covers|legacy comparison uses|reserved candidates|reconciliation uses|zero completed courses|retired fee endpoint|scoped grouping|query-only page|effective counts|restoration preview|custom target mismatch|one transaction restores|new courses follow|legacy opening balance|identical legacy rows|different legacy values|global opening-balance|recharge dates override|student statement checkpoints' tests/fee_details_performance.test.js tests/student_pricing_performance.test.js tests/salary_store.test.js tests/finance_metrics_status.test.js tests/fee_reconciliation.test.js tests/student_query_integration.test.js tests/student_query_expansion.test.js tests/opening_balance_global.test.js tests/recharge_month.test.js
node --test --test-reporter=tap --test-concurrency=1 tests/lesson_large_table.test.js tests/page_first_load.test.js tests/adaptive_table_columns.test.js tests/pinyin_log_layout_permission.test.js tests/matrix_screenshot_layout.test.js tests/tuoguan_matrix_table_refine.test.js tests/search_audit_units.test.js tests/student_fee_local_updates.test.js tests/course_notice_privacy.test.js
node --test --test-reporter=tap --test-concurrency=1 --test-name-pattern='long business values|500/2000/6000' tests/pinyin_log_layout_permission.test.js tests/lesson_large_table.test.js
node --test --test-concurrency=1 tests/data_center_api.test.js tests/backup_async.test.js tests/course_type_history.test.js tests/course_type_history_integration.test.js tests/tuoguan_statement.test.js tests/tuoguan_batch.test.js tests/tuoguan_finance.test.js
node --test tests/tuoguan_finance.test.js
node --test --test-name-pattern='v7 transfer|historical grade' tests/tuoguan_finance.test.js
node --test --test-concurrency=1 --test-name-pattern='owner creates and verifies|data export jobs|export preflight failure|upload preview failures|canonical class identity|both APIs keep mixed|history indicator uses|manual corrections preserve|money changes move|replacement preserves' tests/data_center_api.test.js tests/teacher_salary_data_jobs.test.js tests/class_group_template_refinement.test.js tests/tuoguan_ledger_edit.test.js
node --test --test-concurrency=1 --test-name-pattern='teacher rules isolate|only completed lessons|text transfer validates|data export jobs|upload preview failures|manual corrections preserve|money changes move|replacement preserves' tests/teacher_salary_data_jobs.test.js tests/tuoguan_ledger_edit.test.js
node --test --test-concurrency=1 --test-name-pattern='backup completing|owner creates and verifies|a read during|student statement checkpoints|late matrix ranges|export preflight failure|versioned assets' tests/data_center_api.test.js tests/recharge_month.test.js tests/page_first_load.test.js
```

基准命令按同一参数合并展示。base 与 final 是上面的干净工作树。每轮均从关闭且无未合并 WAL 的 SQLite 在线备份复制，不能传运行库。剪贴板测试会用合成图片覆盖当前剪贴板。

```powershell
$d = '.tuoguan-local/system-perf'
$env:UI_BENCH_CLIPBOARD='1'
foreach ($version in 'base','final') {
  node scripts/benchmark_ui.js "$d/$version" "$d/edge-${version}1.json"
  foreach ($mode in 'api','10000','50000','backup') {
    node scripts/benchmark_system.js "$d/$version" "$d/before-local.sqlite" $mode
  }
}
git diff a9ad0da..HEAD --check
```

本机另用未提交的只读核对和隔离探针。以下均以 `.tuoguan-local/system-perf/` 为脚本目录，从项目根运行，复现公开场景优先用上面的仓库脚本。

```powershell
node "$d/local-check.cjs" before
node "$d/plan.cjs"
node "$d/index-writes.cjs"
node "$d/finance.cjs" before
node "$d/finance.cjs" final
node "$d/compare-finance.cjs" before allStudents
node "$d/compare-finance.cjs" after allStudents
node "$d/ledger.cjs" "$d/base"
node "$d/ledger.cjs" .
node "$d/check-student-image.cjs" "$d/final" "$d/edgepng-final.json"
node "$d/local-check.cjs" after
```

主要修改在 public/app.js、public/index.html、src/server.js、src/domain 下的 course_type、salary_store、tuoguan_account、src/excel 下的 xlsx_codec、full_backup、import_service、src/backup/data_worker.js 及相应基准和测试。22 个改动的 JS 文件通过 node --check，未新增依赖。

## 上线前边界

隔离测试完成后启动本机服务前，运行库 52 张表与快照的行摘要一致，完整性 ok，外键错误为 0。启动会按原逻辑初始化索引、刷新系统角色时间及检查当日备份。已另存并核验可能轮换的旧日备份。未向真实课程或账本写入测试数据，未部署生产或连接真实网盘。正式 Docker 内的合计峰值、Nginx 压缩与缓存头、慢网络、真实网盘任务、手机硬件和 Excel/WPS 人工打开待实际环境确认。优先跟踪班级大表、家长通知预览和低内存下的分表读取，再评估是否进一步拆分缓存或后台任务。

## 本地 5177 手工启动与核对

北京时间 2026-12-12 10:53 复核。首次推送后自动审批拒绝通过 PowerShell Start-Process 启动本地服务，返回 `blocked by policy`，没有更具体原因。没有尝试绕过。端口无监听，PID、运行版本、运行库路径均无法从进程确认，访问 /api/version 失败。磁盘前后端均为 `20261212-system-performance`，预计运行库为本项目 data/liming-local.sqlite。审批拒绝后 52 表摘要仍一致。Edge 和写入验收全部使用隔离端口及数据库。

已核对项目目录、Node 24.15.0、入口、数据库文件和版本标识，两段命令均通过 PowerShell 语法解析，尚未对真实 5177 执行成功。请使用本机 PowerShell，第一窗口前台运行并保持开启。原有定时备份已开启，启动会检查是否需要补做本地备份和按留存策略轮换。受影响的旧日备份与校验文件已另存于本机 `.tuoguan-local/system-perf/pre-start-retention/`。本次检查时未发现网盘配置及授权文件。

```powershell
$project = 'E:\Learning-学习\按软件分类\GitHubProjects\liming-course-system'
Set-Location -LiteralPath $project
if ((git branch --show-current) -ne 'feature/system-wide-performance-optimization') { throw '分支不符' }
if ((git status --porcelain) -or ((git rev-parse HEAD) -ne (git rev-parse '@{upstream}'))) { throw '请先核对本地工作区和跟踪分支' }
if (Get-NetTCPConnection -State Listen -LocalPort 5177 -ErrorAction SilentlyContinue) { throw '端口已占用，请先核对进程' }
$env:HOST = '127.0.0.1'
$env:PORT = '5177'
$env:APP_VERSION = $null
$env:APP_GIT_COMMIT = $null
$env:DATA_DIR = (Resolve-Path -LiteralPath '.\data').Path
$env:DB_PATH = (Resolve-Path -LiteralPath '.\data\liming-local.sqlite').Path
git rev-parse HEAD
node .\src\server.js
```

第二窗口执行以下检查。将监听 PID 与第一窗口 Runtime 的 pid 对照，将第一窗口 SQLite 行与项目 data 目录的文件路径对照，Git 行应与当前 HEAD 一致。若端口后来已有监听，先核实进程，不要盲目结束它。

```powershell
Set-Location -LiteralPath 'E:\Learning-学习\按软件分类\GitHubProjects\liming-course-system'
$listener = Get-NetTCPConnection -State Listen -LocalPort 5177 -ErrorAction Stop
Get-Process -Id $listener.OwningProcess | Select-Object Id, ProcessName, Path
$base = 'http://127.0.0.1:5177'
$v = Invoke-RestMethod -Uri "$base/api/version" -TimeoutSec 5
$v
if ($v.git_commit -ne (git rev-parse HEAD) -or $v.source_dirty -or $v.app_version -ne '20261212-system-performance') { throw '后端版本不符' }
$html = (Invoke-WebRequest -Uri "$base/" -UseBasicParsing).Content
if (-not $html.Contains('/app.js?v=20261212-system-performance')) { throw '前端版本不符' }
node -e "fetch('http://127.0.0.1:5177/app.js?v=20261212-system-performance').then(r=>r.arrayBuffer()).then(b=>require('node:assert/strict').deepEqual(Buffer.from(b),require('node:fs').readFileSync('public/app.js')))"
if ($LASTEXITCODE -ne 0) { throw '实际脚本不符' }
```
