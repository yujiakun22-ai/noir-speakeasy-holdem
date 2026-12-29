# Noir Speakeasy Hold'em — 第一人称多人在线德州扑克

一款基于 **PC 浏览器 Web 3D 即开即玩** 的私密熟人包间第一人称德州扑克游戏。免下载、免注册，点击邀请链接即可化身为复古地下爵士酒馆中的神秘牌客（礼帽、墨镜、面具与西装剪影），以落座第一人称自由环顾全场，亲手**掀角眯牌、推筹码、双击桌面过牌**，在 **3D 空间实时语音** 与 **实时视线凝视/低头看牌物理马脚** 中与好友展开心理博弈，并内置完整的**房主带入审批与零和记分账单**。

---

## 核心特性概览

- **即开即玩私密包间**：纯熟人邀请链接 / 6 位房号直达，2–8 人黄金椭圆赌桌 + 桌后高脚吧台第一人称旁观席（纯真人对局，无公共大厅干扰）。
- **落座第一人称 + 双轨操控**：
  - **3D 拟真手势轨**：GLSL 自定义卷角着色器实现鼠标按住底牌边角丝滑掀起眯牌（松手自动扣平）、拖拽筹码推入底池、双击桌面轻叩过牌、前滑甩牌弃牌。
  - **黑金快捷 HUD 轨**：底部毛玻璃快捷操作条（`1/3 池`、`1/2 池`、`满池`、`All-in` 预设 + 无级滑条 + 键盘快捷键 `Space / F / C / R`），兼顾沉浸仪式感与长局操作效率。
- **物理马脚与 3D 空间语音**：
  - `15 Hz` 实时头部/视线追踪同步（谁在隔着墨镜死死盯你、谁在偷瞄你的筹码一目了然）；
  - 低头掀牌姿态同步（`Peek Tell`：对手能看到你双手护牌掀角看牌的动作，但服务端物理隔离牌面数据）；
  - P2P Mesh WebRTC + Web Audio `HRTF` 3D 空间语音（声源随座位方位与你转头角度实时旋转）+ 切筹码/举威士忌酒杯微动作。
- **三大熟人局高光机制**：
  1. **赢家自选秀牌（Show One / Show Both）**：全员弃牌收池后 5 秒窗口，可亲手只翻开单张底牌或双牌拍桌炫耀空气诈唬；
  2. **All-in 胜率仪与河牌悬念慢翻（Sweat River Peel）**：实时展示各家精确胜率百分比，河牌阶段灯光微暗、心跳渐强并采用中央掀角慢翻演出；
  3. **猎兔看牌（Rabbit Hunting）**：提前弃牌结束时可点牌靴虚影翻看“如果没弃牌原本会发出的公共牌”。
- **零信任防作弊与零和账单**：Node.js 服务端加密洗牌 + 按座位裁剪视图（物理杜绝 Chrome F12 抓包透视底牌）+ SQLite 持久化房主审批带入流水与赛后一键对账战报。

---

## 文档导航

1. **[完整游戏设计与技术架构规范](./docs/01-game-design-and-architecture.md)**：体验设计、第一人称摄像机与双轨交互、马脚与空间音频、德扑规则边界、防作弊拓扑与三阶段研发路线图。
2. **[工程脚手架、网络协议与状态契约规范](./docs/02-scaffold-and-protocol-spec.md)**：TypeScript Monorepo 目录蓝图、WebSocket & WebRTC 消息 Schema、零信任裁剪函数契约、GLSL 卷角眯牌着色器数学模型与 SQLite 账本表结构 DDL。

---

## 工程目录结构（TypeScript Monorepo）

```text
case-fp-poker/
├── package.json                # npm Workspaces 根配置（typecheck / test / dev / build）
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── Dockerfile                  # 多阶段生产容器构建模板（通用公开配置）
├── docker-compose.yml          # 单机应用 + 可选 coturn TURN 容器编排模板
├── coturn.conf.example         # WebRTC 对称 NAT 穿透 TURN 示例配置
├── README.md
├── docs/
│   ├── 01-game-design-and-architecture.md
│   └── 02-scaffold-and-protocol-spec.md
├── packages/
│   └── shared/                 # @noir-holdem/shared：Zod 协议契约、7选5比牌器、多边池、最小加注与胜率引擎
└── apps/
    ├── server/                 # @noir-holdem/server：Fastify + WebSocket 权威状态机、零信任视图裁剪、SQLite WAL 零和账本
    └── client/                 # @noir-holdem/client：Vite + React + Three.js (R3F) + GLSL 卷角着色器 + WebRTC HRTF 空间语音
```

---

## 快速开始（Quick Start）

> 环境要求：**Node.js >= 24.0.0**（内置原生 `node:sqlite` 支持，无需本地 C++ 编译工具链）与 **npm >= 10**。

```bash
# 1. 安装全工作区依赖
npm install

# 2. 全工作区 TypeScript 严格类型检查
npm run typecheck

# 3. 运行共享规则引擎单测 + 服务端权威牌局/防作弊/零和账本集成测试
npm test

# 4. 启动本地联调开发环境（服务端 Fastify :3001 + 客户端 Vite :5173 热更新代理）
npm run dev

# 5. 构建前端生产静态产物与后端编译产物
npm run build
```

生产模式单进程启动（构建完成后由后端统一托管前端静态资源与 `/api`、`/ws`）：

```bash
npm --workspace @noir-holdem/server run start
```

通用容器化构建与启动（可选）：

```bash
docker compose up -d --build
```

## 研发里程碑（Phased Roadmap）

- **Phase 1（MVP 可开黑版）**：`shared` 规则引擎与单测 -> `server` 权威房间/防作弊裁剪/断线重连/房主零和账本 -> `client` 第一人称椭圆牌桌、GLSL 卷角眯牌、推码/敲桌/弃牌双轨操控。
- **Phase 2（灵魂社交版）**：复古爵士神秘半身像换装（礼帽/墨镜/面具）与中央荷官 -> `15 Hz` 视线凝视与低头看牌马脚同步 -> WebRTC P2P Mesh + HRTF 3D 空间语音 + 切筹码/举杯微动作 + 桌后旁观席。
- **Phase 3（高光完整版）**：赢家自选亮单/双张牌炫耀 -> All-in 胜率计算与河牌中央慢翻特写 -> 猎兔看牌 -> 程序化 ASMR 拟音与赛后高清 PNG/文本战报导出 + Docker 部署脚本。
