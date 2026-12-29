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
