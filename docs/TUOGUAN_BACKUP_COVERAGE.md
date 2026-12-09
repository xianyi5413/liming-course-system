# 完整Excel v15覆盖核对清单

2026-12-09 13:28（北京时间）复核：本轮只优化标准XLSX字符串表示、CRC计算及界面／下载操作，完整Excel保持v15、托管文本保持v7。真实库一致快照11,485,184字节，包含／不包含操作日志分别导出、校验、隔离恢复及重导出；46张受管表全部字段与可见业务单元格一致，托管考勤、实际／赠送账本、余额、历史规则、角色账号、认证信息、长文本分片与来源完整，未增加扣费。旧inline v15与新共享字符串可互读，既有旧版本恢复用例继续通过。真实文件均留在忽略目录，未提交；完整数据与性能证据见[性能报告](performance/inline-excel-performance.md)。

2026-12-03 14:28（北京时间）复核：新增档案首日／上次在托修正及来源四字段，完整Excel升级v15，托管文本升级v7。可见托管学生表和隐藏关系映射均完整保留；旧v14恢复补空字段，继续读取v4–v14；文本继续读取v1–v6，并兼容v6同步基线。实际／赠送仅页面合并，备份仍是独立数值。v15恢复、模拟v14恢复、A/B重复导入、双方修改冲突、旧基线及角色账号恢复已验证，无重复扣费。真实库隔离副本两次迁移后52张表原字段内容完全一致。详见[本轮实施记录](TUOGUAN_RANGE_STATEMENT.md)。以下为历史核对记录。

2026-11-20 15:00（北京时间）复核：课程候选修正、充值统计紧凑化及金额卡合并没有新增业务字段或权限，格式保持v14。隔离导出／恢复逐表核对课程原始状态、单课费用覆盖、学生、充值、期初余额、托管学生／考勤／资金、角色及账号权限；历史欠费及custom_course_statuses原配置保留，重复初始化不增加扣费。课程核对单Excel的XML与文件名也与修改前一致，只有PNG布局基线更新。详见[本轮实施记录](FINANCE_METRICS_STATUS.md)。

2026-11-20 10:37（北京时间）复核：详情布局、页面授权范围及课程候选修复无新增字段，格式仍v14。隔离导出恢复逐表核对托管学生、参与周期、考勤、充值／退款与作废证据、角色、账号和个人页面权限、课程真实status及custom_course_statuses配置；重复初始化不增加扣费，账本和月度余额不变。v14可见表、v13兼容及年级分界恢复定向检查通过。真实本地52张表核对仅角色启动时间戳变化，未修改业务记录；未恢复或修改生产库。

2026-11-13 20:45（北京时间）复核：年级修改复用tg_students、tg_periods和tg_audit，无新字段；托管学生可见表显示所选档案年级，历史签到保留grade/rule_json，隐藏映射恢复周期分界。隔离v14恢复比对全部托管表、角色及个人权限、同步基线与来源通过，余额/历史消费一致；费用范围为实时派生，无需新增汇总Sheet。格式保持v14。

核对日期：2026-11-13。对应本轮 `feature/tuoguan-primary-pricing-audit-sync`；核对当前数据库52张业务/运行表、46张恢复源表。只记录结构，不包含学生、账户或资金明细。

| 来源表 | 人工查看位置 | 恢复位置/说明 |
|---|---|---|
| tg_students | 托管学生 | __关系映射 |
| tg_legacy_student_map | 隐藏恢复数据 | __关系映射 |
| tg_periods | 隐藏恢复数据 | __关系映射 |
| tg_rules | 托管收费规则 | __关系映射 |
| tg_calendar | 隐藏恢复数据 | __关系映射 |
| tg_attendance | 托管每日签到 | __关系映射 |
| tg_ledger | 托管充值流水 | __关系映射；含扣费/冲正/作废/替代，显示表只列有效充值/退款 |
| tg_requests | 隐藏恢复数据 | __关系映射 |
| tg_audit | 隐藏恢复数据 | __关系映射；包含原始审计及origin_json |
| tg_imports | 隐藏恢复数据 | __关系映射 |
| tg_import_sources | 隐藏恢复数据 | __关系映射 |
| tg_transfer_meta | 隐藏恢复数据 | __关系映射 |
| tg_transfer_keys | 隐藏恢复数据 | __关系映射 |
| tg_transfer_baselines | 隐藏恢复数据 | __关系映射；目标同步基线与移除标记 |
| settings | 系统设置 | 可见表＋__关系映射；只纳入业务设置白名单，排除凭据/外部配置 |
| teachers | 教师档案 | 可见表＋__关系映射 |
| students | 学生档案 | 可见表＋__关系映射 |
| student_grade_stages | 隐藏恢复数据 | __关系映射 |
| pricing_standards | 费用标准 | 可见表＋__关系映射 |
| student_pricing | 所有学生单价 | 可见表＋__关系映射 |
| teacher_salary_rules | 所有教师薪资规则 | 可见表＋__关系映射 |
| salary_tables | 隐藏恢复数据 | __关系映射 |
| salary_table_rules | 隐藏恢复数据 | __关系映射 |
| teacher_monthly_performance | 隐藏恢复数据 | __关系映射 |
| salary_table_templates | 隐藏恢复数据 | __关系映射 |
| salary_table_template_rules | 隐藏恢复数据 | __关系映射 |
| class_groups | 所有班级管理 | 可见表＋__关系映射 |
| lessons | 所有课程数据 | 可见表＋__关系映射 |
| fee_overrides | 隐藏恢复数据 | __关系映射 |
| recharge_records | 所有充值记录 | 可见表＋__关系映射 |
| student_opening_balances | 期初余额 | 可见表＋__关系映射 |
| teacher_adjustments | 隐藏恢复数据 | __关系映射 |
| teacher_adjustments_monthly | 隐藏恢复数据 | __关系映射 |
| teacher_travel_fees | 所有教师车费明细 | 可见表＋__关系映射 |
| staff | 员工 | 可见表＋__关系映射 |
| staff_salary_monthly | 所有员工薪资 | 可见表＋__关系映射 |
| staff_attendance | 所有员工考勤 | 可见表＋__关系映射 |
| operating_expenses | 所有日常开销 | 可见表＋__关系映射 |
| roles | 角色管理 | 可见表＋__关系映射 |
| role_permissions | 隐藏恢复数据 | __关系映射 |
| role_filter_presets | 隐藏恢复数据 | __关系映射 |
| users | 账号管理 | 可见表＋__关系映射；认证哈希在__账号认证数据 |
| user_teacher_bindings | 隐藏恢复数据 | __关系映射 |
| user_page_permissions | 隐藏恢复数据 | __关系映射 |
| user_filter_presets | 隐藏恢复数据 | __关系映射 |
| operation_logs | 操作日志 | 可见表＋__关系映射；按包含操作日志选项 |

所有学生费用明细、所有课时明细等计算查看表由源数据生成；不替代课程、费用规则、覆盖金额和工资数据。四张托管查看表不参与修改式恢复，原始整数分、ID、快照与完整历史始终由隐藏映射还原。长文本保留在__长文本分片，__恢复元数据校验各表摘要。

## 明确排除的表

| 表 | 原因 |
|---|---|
| backup_records | 外部文件路径不能随Excel恢复。 |
| audit_events | 包含原始请求前后快照，非核心业务恢复源。 |
| audit_logs | 可以重新执行数据检查生成。 |
| audit_ignores | 不影响核心业务恢复。 |
| parent_message_greetings | 不属于核心教务数据。 |
| course_notice_completion_records | 不属于核心教务数据。 |

操作日志可选不等于托管审计可选：tg_audit始终保留。会话、Token、外部云盘授权不应通过业务Excel传播。实际导出/校验/隔离恢复、权限及金额逐条比对见[TUOGUAN_MANAGEMENT.md](TUOGUAN_MANAGEMENT.md)。
