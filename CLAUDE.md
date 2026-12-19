# CLAUDE.md

悦栖运营（YueQi Ops）：多门店连锁酒店的内部管理系统，覆盖 HR 全流程与报销/财务闭环。界面文案、错误信息和文档使用中文。

Git 提交与推送规则以 AGENTS.md 为准：

@AGENTS.md

## 常用命令（在仓库根目录执行）

```bash
npm run install:all     # 安装根目录、server、client 依赖
npm run dev:demo        # SQLite 演示模式，无需 MySQL；前端 :5173，后端 :3001
npm run dev             # MySQL 模式，需先配置 .env 并执行 db:init、db:seed
npm test                # 后端集成测试（内存 SQLite，不影响本地数据）
npm run build           # 前后端 tsc 类型检查 + 构建
npm run db:reset:demo   # 清空并重建演示库
```

- 运行单个用例：`cd server && npx tsx --test --test-name-pattern="T2-06" tests/api.test.ts`。用例共用同一个库并按顺序执行，单独运行可能缺少前置数据，最终以全量结果为准。
- 没有配置 lint，也没有前端测试；前端改动至少要通过 `npm run build`。
- 需要 Node 24（依赖内置的 `node:sqlite`）。
- MySQL 模式下 `JWT_SECRET` 至少 16 位且不能是示例值，否则拒绝启动。
- 演示账号见 README.md，统一密码 `Hotel@2026`。

## 代码结构

- `server/src/app.ts`：注册全部路由。业务逻辑和 SQL 大多直接写在 `server/src/routes/*.ts`，没有 ORM。
- `server/src/services/`：跨路由逻辑。`workflowEngine.ts` 负责审批路由与审批人解析，另有预算风控、薪资、定时任务、审批日志等。
- `server/src/config/businessRules.ts`：集中管理业务阈值与费率。
- `server/db/`：`DbAdapter` 抽象，MySQL（生产）与 SQLite（演示、测试）两套实现。
- `client/src/pages/`：每个页面一个文件；路由在 `App.tsx`，导航在 `components/Layout.tsx`，请求统一走 `lib/api.ts` 的 `apiFetch`，状态文案在 `lib/format.ts`。

## 必须遵守的约定

**数据库双方言**
- 表结构变更要同时改三处：`server/db/mysql/schema.sql`、`server/db/sqlite/schema.sql`，以及 `server/db/init.ts` 中两个方言各自的补列迁移（供已有数据库升级）。
- 新增表还要加入 `server/db/seed.ts` 的重置清单。
- SQL 须两种方言都能执行，参数用 `?` 占位。测试只跑 SQLite，MySQL 兼容性需人工核对。

**状态流转与并发**
- 统一写法：`db.transaction` 内用 `SELECT ... ${tx.forUpdateSuffix()}` 加锁，再以 `UPDATE ... WHERE status = ?` 条件更新，并校验 `affectedRows`。参照 `routes/reimbursements.ts` 的 `/:id/action`。
- 事务内只使用 `tx`，不要混用外层 `db`。

**审批流**
- 新流程用 `build*Route` 定义步骤，经 `resolveApprovalRoute` 解析审批人（处理空岗上推、同人跳过、去重），再用 `replaceApprovalSteps` 落库。
- 用 `canUserActOnStep` 判断能否审批，它会拦截自审并支持委托；不要只比较角色。
- 操作用 `logApprovalAction` 留痕；制单、复核、付款等不相容岗位用 `assertSegregation`。

**权限与数据隔离**
- 接口须经过 `authenticate`，按需加 `requireRoles`；列表用 `getScopeFilter` + `buildHotelScopeSql`，单条记录用 `canAccessHotel`。不要信任前端传入的 `hotel_id`。
- `STAFF` 的范围是 `SELF`，`buildHotelScopeSql` 会返回 `1=0`，需另写本人条件。空范围绝不能退化成全量查询。
- 薪资、银行卡、身份证等敏感字段不得返回给无权角色。

**通用工具**
- 时间一律用 `utils/numbers.ts` 的 `nowIso`、`todayStr`、`currentYearMonth`（北京时间），金额用 `roundMoney`。
- 路由用 `asyncHandler` 包裹，用 `AppError` 抛业务错误，用 Zod 校验输入，用 `buildCsv` 导出 CSV（已防公式注入）。

## 已确认的业务决策（不要擅自更改）

- 报销总经理终审后由财务直接付款，不拆成两步；1000 元阈值、对公/对私、定向退回均保留。
- 审计项 P2-06（N+1 查询）和 P2-09（SQLite 无行锁）已决定不修复。

## 测试

- 新功能和修复都在 `server/tests/api.test.ts` 补用例；涉及鉴权、数据隔离的改动必须包含越权用例。
- 测试时钟固定在 2026-11-27 12:00（北京时间，见 `api.test.ts` 顶部）：种子数据按"当天"生成（当月加班、上月已锁定薪资），不固定会与写死年月的用例冲突。新用例写死年月时避开 2026-10 和 2026-11，或改用 `currentYearMonth()`。

## 参考文档

- `README.md`：业务能力、启动方式、演示账号。审批规则有出入时以 `workflowEngine.ts` 为准。
- `docs/plan-20261127-0009.md`：任务卡（T1-01 等编号）的实施记录与决策。
- `docs/audit-report-20261126-1720.md`：审查问题（P0-01 等编号）及修复状态；修复其中问题后回填第 0 节状态列。
- 只读审查使用 `hotel-auditor` 子代理，完整规范在 `.agents/agents/hotel-auditor.md`。
