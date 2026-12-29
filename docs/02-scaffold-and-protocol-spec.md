# 02. 工程脚手架、网络协议与底层实现规范

本文档定义 `case-fp-poker` 进入编码阶段时直接遵循的 **Monorepo 包边界、WebSocket/WebRTC 消息契约、零信任底牌裁剪契约、GLSL 卷角眯牌着色器数学模型与 SQLite 账本 DDL**。

---

## 1. Monorepo 包与核心技术选型

| 工作区包 | 核心依赖规划 | 职责边界 |
| :--- | :--- | :--- |
| `packages/shared` | `zod`, `typescript` | 零运行时副作用：扑克牌编码（`0..51` / `'As'..'2c'`）、7 选 5 极速评估器、多边池切片纯函数、最小加注计算器、前后端 WebSocket Zod Schema |
| `apps/server` | `fastify`, `@fastify/websocket`, `@fastify/static`, `better-sqlite3`, `nanoid` | REST 建房接口、WebSocket 房间生命周期管理、`node:crypto` 安全洗牌、按连接视图裁剪器、WebRTC 信令中继、SQLite WAL 账本持久化 |
| `apps/client` | `react`, `three`, `@react-three/fiber`, `@react-three/drei`, `@react-three/postprocessing`, `zustand`, `tailwindcss` | 3D 酒馆场景、GLSL 卷角眯牌材质、`InstancedMesh` 筹码交互、弹簧/双骨骼 IK 角色驱动、WebRTC Mesh + HRTF 空间混音、黑金 HUD 与账单抽屉 |

---

## 2. 前后端 WebSocket 通信协议契约（`packages/shared/src/protocol`）

所有控制消息采用 UTF-8 JSON（高频视线包保持短键名单帧 `< 48 bytes`），由 Zod 统一校验。

### 2.1 客户端 -> 服务端（`ClientToServerMessage`）

```typescript
export type ClientToServerMessage =
  // 1. 房间握手与席位操作
  | { type: 'JOIN_ROOM'; roomCode: string; playerToken?: string; nickname: string; avatar: AvatarConfig }
  | { type: 'TAKE_SEAT'; seatIndex: number; buyInAmount: number }
  | { type: 'LEAVE_SEAT' } // 站起切入旁观席并结算当前桌码至账本 CashedOut
  | { type: 'REQUEST_REBUY'; amount: number }
  | { type: 'SET_SIT_OUT'; sitOut: boolean }

  // 2. 权威牌局动作 (携带 handId 与 actionSeq 防重放/防过期点击)
  | { type: 'GAME_ACTION'; handId: string; actionSeq: number; action: 'FOLD' | 'CHECK' | 'CALL' | 'BET' | 'RAISE' | 'ALL_IN'; amount?: number }
  | { type: 'SHOW_CARDS'; handId: string; cardIndices: Array<0 | 1> } // 收池高光窗内自选亮左牌/右牌/双牌
  | { type: 'RABBIT_HUNT'; handId: string }                           // 申请猎兔翻看未发公共牌

  // 3. 第一人称高频临场感与微动作
  | { type: 'LOOK'; y: number; p: number }                            // 15Hz 量化水平/俯仰角 (-127..127)
  | { type: 'PEEK_STATE'; active: boolean }                           // 是否正按住底牌掀角看牌 (马脚状态)
  | { type: 'FIDGET'; kind: 'CHIP_SHUFFLE' | 'SIP_DRINK' | 'KNOCK_TABLE' | 'SHRUG'; quickTextId?: string }

  // 4. 房主控场指令 (服务端严格校验 sender === room.hostPlayerId)
  | { type: 'HOST_START_OR_PAUSE'; paused: boolean }
  | { type: 'HOST_RESOLVE_BUYIN'; requestId: string; approved: boolean; autoApprovePlayer?: boolean }
  | { type: 'HOST_UPDATE_CONFIG'; smallBlind: number; bigBlind: number; turnSeconds: number; allowRabbitHunt: boolean; requireApproval: boolean }
  | { type: 'HOST_FORCE_STANDUP'; targetPlayerId: string }

  // 5. WebRTC P2P Mesh 语音信令定向转发
  | { type: 'RTC_SIGNAL'; toPlayerId: string; payload: { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit } };
```

### 2.2 服务端 -> 客户端（`ServerToClientMessage`）

```typescript
export type MaskedCard = CardCode | 'HIDDEN'; // 例如 'As' | 'Th' | 'HIDDEN'

export interface ProjectedSeatState {
  seatIndex: number;
  playerId: string;
  nickname: string;
  avatar: AvatarConfig;
  online: boolean;
  sitOut: boolean;
  stack: number;
  pendingRebuy: number;
  currentBet: number;
  totalCommittedThisHand: number;
  status: 'IDLE' | 'ACTIVE' | 'FOLDED' | 'ALL_IN';
  /** 零信任裁剪字段：仅本人或已进入公开摊牌/主动亮牌时下发真实牌面，其余恒为 ['HIDDEN', 'HIDDEN'] */
  holeCards: [MaskedCard, MaskedCard] | null;
  isPeeking: boolean;
  equityPct?: number; // 仅 ALLIN_RUNOUT 阶段下发精确胜率 (0..100)
}

export type ServerToClientMessage =
  | { type: 'WELCOME'; selfPlayerId: string; issuedPlayerToken: string; state: ProjectedRoomState }
  | { type: 'ROOM_STATE'; state: ProjectedRoomState }
  | { type: 'PEER_LOOK'; seatIndex: number; y: number; p: number }
  | { type: 'PEER_FIDGET'; seatIndex: number; kind: string; quickTextId?: string }
  | { type: 'HAND_RESULT'; summary: HandSettlementSummary }
  | { type: 'LEDGER_UPDATED'; ledger: ZeroSumLedgerSnapshot }
  | { type: 'RTC_SIGNAL'; fromPlayerId: string; payload: unknown }
  | { type: 'ACTION_REJECTED'; reason: string };
```

---

## 3. 零信任视图裁剪器规范（`FogOfWarProjector`）

服务端内存中维护包含完整 `deckStub: CardCode[]` 与所有玩家明文 `secretHoleCards: [CardCode, CardCode]` 的 `AuthoritativeRoomState`。任何下发通道**严禁**直接序列化该对象，必须调用纯函数：

```typescript
export function projectRoomStateForViewer(
  auth: AuthoritativeRoomState,
  viewerPlayerId: string
): ProjectedRoomState {
  const isShowdown = auth.phase === 'SHOWDOWN' || auth.phase === 'ALLIN_RUNOUT';

  return {
    roomCode: auth.roomCode,
    hostPlayerId: auth.hostPlayerId,
    phase: auth.phase,
    handId: auth.handId,
    actionSeq: auth.actionSeq,
    dealerSeat: auth.dealerSeat,
    smallBlindSeat: auth.smallBlindSeat,
    bigBlindSeat: auth.bigBlindSeat,
    actingSeat: auth.actingSeat,
    turnDeadlineMs: auth.turnDeadlineMs,
    communityCards: [...auth.communityCards],
    rabbitCards: [...auth.rabbitCards],
    pots: structuredClone(auth.pots),
    minRaiseTo: auth.minRaiseTo,
    seats: auth.seats.map((seat) => {
      if (!seat) return null;
      let holeCards: [MaskedCard, MaskedCard] | null = null;
      if (seat.secretHoleCards) {
        const isSelf = seat.playerId === viewerPlayerId;
        const canSeeAll = isSelf || (isShowdown && seat.status !== 'FOLDED');
        holeCards = [
          canSeeAll || seat.voluntarilyRevealed[0] ? seat.secretHoleCards[0] : 'HIDDEN',
          canSeeAll || seat.voluntarilyRevealed[1] ? seat.secretHoleCards[1] : 'HIDDEN',
        ];
      }
      return {
        ...omitSecretFields(seat),
        holeCards,
      };
    }),
    spectators: auth.spectators.map(toPublicSpectator),
    pendingApprovals: viewerPlayerId === auth.hostPlayerId ? auth.pendingApprovals : [],
  };
}
```

---

## 4. GLSL 卷角眯牌着色器数学模型（`PeekableHoleCards.tsx`）

为在 Web 端用纯代码实现堪比真牌手感的“按住右下/左下角卷起偷瞄点数”，采用圆弧柱面映射算法：

1. **网格准备**：每张扑克牌为 `PlaneGeometry(0.063, 0.088, 32, 48)`（真实德扑宽牌尺寸 `63mm × 88mm`），平躺于桌面局部坐标系 `XZ` 平面。
2. **卷曲轴方程**：设鼠标拖拽归一化进度 `c = clamp(uCurlAmount, 0.0, 1.0)`，卷曲轴法向单位向量 $\vec{n} = (\cos\theta, \sin\theta)$（默认沿牌角 `-45°` 斜线），卷曲切入线距牌角距离随 $c$ 从 `0` 推进至 `0.052 m`，卷曲圆柱半径 $R = \text{mix}(0.028, 0.011, c)$。
3. **顶点变形（Vertex Shader）**：
   - 计算当前顶点 $(x, z)$ 到卷曲切入直线的有符号越界距离 $d$；
   - 若 $d \le 0$（尚未卷起部分）：保持紧贴桌面 $y = 0$；
   - 若 $d > 0$（越过折痕的牌角部分）：计算弧度角 $\alpha = \min(d / R, \pi \cdot 0.92)$，将顶点映射至圆柱弧面：
     $$\Delta_{\parallel} = R \sin\alpha - d, \quad y = R (1 - \cos\alpha)$$
   - 同步旋转顶点法线 $\vec{N}$ 以驱动真实高光反射，并在片元着色器中根据 `gl_FrontFacing` 切换渲染**牌背花纹 UV** 与**高清正面点数图集 UV**（水平镜像校正），无需双层网格即可零穿模呈现正反面！

---

## 5. SQLite 零和账本持久化表结构（`apps/server/src/store/schema.sql`）

开启 `PRAGMA journal_mode = WAL;` 与 `PRAGMA foreign_keys = ON;`，确保单机并发读写与崩溃零丢账：

```sql
-- 1. 私密房间主表
CREATE TABLE IF NOT EXISTS rooms (
  room_code         TEXT PRIMARY KEY,
  host_player_id    TEXT NOT NULL,
  small_blind       INTEGER NOT NULL DEFAULT 1,
  big_blind         INTEGER NOT NULL DEFAULT 2,
  default_buy_in    INTEGER NOT NULL DEFAULT 200,
  turn_seconds      INTEGER NOT NULL DEFAULT 20,
  require_approval  INTEGER NOT NULL DEFAULT 1,
  allow_rabbit_hunt INTEGER NOT NULL DEFAULT 1,
  created_at_ms     INTEGER NOT NULL,
  closed_at_ms      INTEGER
);

-- 2. 房间玩家会话与累计账目表
CREATE TABLE IF NOT EXISTS room_players (
  room_code         TEXT NOT NULL REFERENCES rooms(room_code),
  player_id         TEXT NOT NULL,
  player_token_hash TEXT NOT NULL,
  nickname          TEXT NOT NULL,
  avatar_json       TEXT NOT NULL,
  total_buy_in      INTEGER NOT NULL DEFAULT 0,
  current_stack     INTEGER NOT NULL DEFAULT 0,
  pending_rebuy     INTEGER NOT NULL DEFAULT 0,
  cashed_out        INTEGER NOT NULL DEFAULT 0,
  hands_played      INTEGER NOT NULL DEFAULT 0,
  hands_won         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_code, player_id)
);

-- 3. 带入/补码/退码审计流水表 (支撑零和对账单追溯)
CREATE TABLE IF NOT EXISTS ledger_transactions (
  tx_id             TEXT PRIMARY KEY,
  room_code         TEXT NOT NULL REFERENCES rooms(room_code),
  player_id         TEXT NOT NULL,
  tx_type           TEXT NOT NULL CHECK (tx_type IN ('BUY_IN', 'REBUY', 'CASH_OUT', 'ADJUST')),
  amount            INTEGER NOT NULL,
  approved_by       TEXT NOT NULL,
  created_at_ms     INTEGER NOT NULL
);

-- 4. 每手牌结算快照表 (支撑最大单池、MVP、诈唬亮牌战报统计)
CREATE TABLE IF NOT EXISTS hand_histories (
  hand_id           TEXT PRIMARY KEY,
  room_code         TEXT NOT NULL REFERENCES rooms(room_code),
  hand_number       INTEGER NOT NULL,
  community_cards   TEXT NOT NULL, -- JSON array
  total_pot         INTEGER NOT NULL,
  ended_by_fold     INTEGER NOT NULL,
  voluntary_shows   TEXT NOT NULL, -- JSON array of { playerId, cards }
  net_deltas_json   TEXT NOT NULL, -- JSON map { playerId: +120, ... }, sum === 0
  finished_at_ms    INTEGER NOT NULL
);
```
