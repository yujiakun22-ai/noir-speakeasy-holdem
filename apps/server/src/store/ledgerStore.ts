import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type {
  AvatarConfig,
  CardCode,
  LedgerPlayerRow,
  RoomConfig,
  ZeroSumLedgerSnapshot,
} from '@noir-holdem/shared';

const FALLBACK_SCHEMA_SQL = `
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

CREATE TABLE IF NOT EXISTS ledger_transactions (
  tx_id             TEXT PRIMARY KEY,
  room_code         TEXT NOT NULL REFERENCES rooms(room_code),
  player_id         TEXT NOT NULL,
  tx_type           TEXT NOT NULL CHECK (tx_type IN ('BUY_IN', 'REBUY', 'CASH_OUT', 'ADJUST')),
  amount            INTEGER NOT NULL,
  approved_by       TEXT NOT NULL,
  created_at_ms     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS hand_histories (
  hand_id           TEXT PRIMARY KEY,
  room_code         TEXT NOT NULL REFERENCES rooms(room_code),
  hand_number       INTEGER NOT NULL,
  community_cards   TEXT NOT NULL,
  total_pot         INTEGER NOT NULL,
  ended_by_fold     INTEGER NOT NULL,
  voluntary_shows   TEXT NOT NULL,
  net_deltas_json   TEXT NOT NULL,
  finished_at_ms    INTEGER NOT NULL
);
`;

export interface StoredRoomRow {
  roomCode: string;
  hostPlayerId: string;
  config: RoomConfig;
  createdAtMs: number;
  closedAtMs: number | null;
}

export interface StoredPlayerRow {
  roomCode: string;
  playerId: string;
  playerTokenHash: string;
  nickname: string;
  avatar: AvatarConfig;
  totalBuyIn: number;
  currentStack: number;
  pendingRebuy: number;
  cashedOut: number;
  handsPlayed: number;
  handsWon: number;
}

export interface StoredLedgerTransaction {
  txId: string;
  roomCode: string;
  playerId: string;
  txType: 'BUY_IN' | 'REBUY' | 'CASH_OUT' | 'ADJUST';
  amount: number;
  approvedBy: string;
  createdAtMs: number;
}

export interface StoredHandHistory {
  handId: string;
  roomCode: string;
  handNumber: number;
  communityCards: CardCode[];
  totalPot: number;
  endedByFold: boolean;
  voluntaryShows: Array<{ playerId: string; cards: CardCode[] }>;
  netDeltas: Record<string, number>;
  finishedAtMs: number;
}

export function hashPlayerToken(playerToken: string): string {
  return createHash('sha256').update(playerToken, 'utf8').digest('hex');
}

function loadSchemaSql(): string {
  const candidates = [
    new URL('./schema.sql', import.meta.url),
    new URL('../../src/store/schema.sql', import.meta.url),
  ];
  for (const url of candidates) {
    try {
      const filePath = fileURLToPath(url);
      if (fs.existsSync(filePath)) {
        return fs.readFileSync(filePath, 'utf8');
      }
    } catch {
      // ignore and try next candidate
    }
  }
  return FALLBACK_SCHEMA_SQL;
}

function generateTxId(): string {
  return `tx_${Date.now().toString(36)}_${randomBytes(6).toString('hex')}`;
}

export class LedgerStore {
  public readonly dbPath: string;
  private readonly db: DatabaseSync;

  constructor(dbPath?: string) {
    const targetPath = dbPath ?? process.env.DB_PATH ?? 'data/speakeasy.db';
    this.dbPath = targetPath;

    if (targetPath === ':memory:') {
      this.db = new DatabaseSync(':memory:');
    } else {
      const resolvedPath = path.isAbsolute(targetPath)
        ? targetPath
        : path.resolve(process.cwd(), targetPath);
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
      this.db = new DatabaseSync(resolvedPath);
    }

    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec(loadSchemaSql());
  }

  public close(): void {
    this.db.close();
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure if already rolled back
      }
      throw error;
    }
  }

  public createRoom(params: {
    roomCode: string;
    hostPlayerId: string;
    config: RoomConfig;
    createdAtMs?: number;
  }): void {
    const createdAtMs = params.createdAtMs ?? Date.now();
    const stmt = this.db.prepare(`
      INSERT INTO rooms (
        room_code, host_player_id, small_blind, big_blind,
        default_buy_in, turn_seconds, require_approval, allow_rabbit_hunt, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
      params.roomCode,
      params.hostPlayerId,
      params.config.smallBlind,
      params.config.bigBlind,
      params.config.defaultBuyIn,
      params.config.turnSeconds,
      params.config.requireApproval ? 1 : 0,
      params.config.allowRabbitHunt ? 1 : 0,
      createdAtMs
    );
  }

  public getRoom(roomCode: string): StoredRoomRow | null {
    const stmt = this.db.prepare(`SELECT * FROM rooms WHERE room_code = ?`);
    const row = stmt.get(roomCode) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      roomCode: String(row.room_code),
      hostPlayerId: String(row.host_player_id),
      config: {
        smallBlind: Number(row.small_blind),
        bigBlind: Number(row.big_blind),
        defaultBuyIn: Number(row.default_buy_in),
        turnSeconds: Number(row.turn_seconds),
        requireApproval: Number(row.require_approval) === 1,
        allowRabbitHunt: Number(row.allow_rabbit_hunt) === 1,
      },
      createdAtMs: Number(row.created_at_ms),
      closedAtMs: row.closed_at_ms === null || row.closed_at_ms === undefined ? null : Number(row.closed_at_ms),
    };
  }

  public updateRoomHost(roomCode: string, hostPlayerId: string): void {
    const stmt = this.db.prepare(`UPDATE rooms SET host_player_id = ? WHERE room_code = ?`);
    stmt.run(hostPlayerId, roomCode);
  }

  public updateRoomConfig(roomCode: string, config: RoomConfig): void {
    const stmt = this.db.prepare(`
      UPDATE rooms
      SET small_blind = ?, big_blind = ?, default_buy_in = ?,
          turn_seconds = ?, require_approval = ?, allow_rabbit_hunt = ?
      WHERE room_code = ?
    `);
    stmt.run(
      config.smallBlind,
      config.bigBlind,
      config.defaultBuyIn,
      config.turnSeconds,
      config.requireApproval ? 1 : 0,
      config.allowRabbitHunt ? 1 : 0,
      roomCode
    );
  }

  public closeRoom(roomCode: string, closedAtMs = Date.now()): void {
    const stmt = this.db.prepare(`UPDATE rooms SET closed_at_ms = ? WHERE room_code = ?`);
    stmt.run(closedAtMs, roomCode);
  }

  private mapPlayerRow(row: Record<string, unknown>): StoredPlayerRow {
    return {
      roomCode: String(row.room_code),
      playerId: String(row.player_id),
      playerTokenHash: String(row.player_token_hash),
      nickname: String(row.nickname),
      avatar: JSON.parse(String(row.avatar_json)) as AvatarConfig,
      totalBuyIn: Number(row.total_buy_in),
      currentStack: Number(row.current_stack),
      pendingRebuy: Number(row.pending_rebuy),
      cashedOut: Number(row.cashed_out),
      handsPlayed: Number(row.hands_played),
      handsWon: Number(row.hands_won),
    };
  }

  public findPlayerByTokenHash(roomCode: string, tokenHash: string): StoredPlayerRow | null {
    const stmt = this.db.prepare(`
      SELECT * FROM room_players
      WHERE room_code = ? AND player_token_hash = ?
      LIMIT 1
    `);
    const row = stmt.get(roomCode, tokenHash) as Record<string, unknown> | undefined;
    return row ? this.mapPlayerRow(row) : null;
  }

  public getPlayer(roomCode: string, playerId: string): StoredPlayerRow | null {
    const stmt = this.db.prepare(`
      SELECT * FROM room_players
      WHERE room_code = ? AND player_id = ?
      LIMIT 1
    `);
    const row = stmt.get(roomCode, playerId) as Record<string, unknown> | undefined;
    return row ? this.mapPlayerRow(row) : null;
  }

  public listRoomPlayers(roomCode: string): StoredPlayerRow[] {
    const stmt = this.db.prepare(`
      SELECT * FROM room_players
      WHERE room_code = ?
      ORDER BY rowid ASC
    `);
    const rows = stmt.all(roomCode) as Array<Record<string, unknown>>;
    return rows.map((row) => this.mapPlayerRow(row));
  }

  public upsertPlayer(params: {
    roomCode: string;
    playerId: string;
    playerTokenHash: string;
    nickname: string;
    avatar: AvatarConfig;
  }): StoredPlayerRow {
    return this.runInTransaction(() => {
      const existing = this.getPlayer(params.roomCode, params.playerId);
      const avatarJson = JSON.stringify(params.avatar);
      if (existing) {
        const updateStmt = this.db.prepare(`
          UPDATE room_players
          SET nickname = ?, avatar_json = ?, player_token_hash = ?
          WHERE room_code = ? AND player_id = ?
        `);
        updateStmt.run(
          params.nickname,
          avatarJson,
          params.playerTokenHash,
          params.roomCode,
          params.playerId
        );
      } else {
        const insertStmt = this.db.prepare(`
          INSERT INTO room_players (
            room_code, player_id, player_token_hash, nickname, avatar_json,
            total_buy_in, current_stack, pending_rebuy, cashed_out, hands_played, hands_won
          ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0)
        `);
        insertStmt.run(
          params.roomCode,
          params.playerId,
          params.playerTokenHash,
          params.nickname,
          avatarJson
        );
      }
      this.getLedgerSnapshot(params.roomCode, true);
      return this.getPlayer(params.roomCode, params.playerId)!;
    });
  }

  /**
   * Computes the ledger snapshot for a room and optionally enforces the strict zero-sum assertion:
   * sum(current_stack) + sum(pending_rebuy) + sum(cashed_out) === sum(total_buy_in)
   */
  public getLedgerSnapshot(roomCode: string, assertValid = true): ZeroSumLedgerSnapshot {
    const stmt = this.db.prepare(`
      SELECT * FROM room_players
      WHERE room_code = ?
      ORDER BY rowid ASC
    `);
    const rows = stmt.all(roomCode) as Array<Record<string, unknown>>;

    let totalBuyInSum = 0;
    let totalAccountedSum = 0;
    let hasNegativeComponent = false;

    const players: LedgerPlayerRow[] = rows.map((raw) => {
      const totalBuyIn = Number(raw.total_buy_in);
      const currentStack = Number(raw.current_stack);
      const pendingRebuy = Number(raw.pending_rebuy);
      const cashedOut = Number(raw.cashed_out);
      const handsPlayed = Number(raw.hands_played);
      const handsWon = Number(raw.hands_won);

      if (totalBuyIn < 0 || currentStack < 0 || pendingRebuy < 0 || cashedOut < 0) {
        hasNegativeComponent = true;
      }

      const accounted = currentStack + pendingRebuy + cashedOut;
      const netProfit = accounted - totalBuyIn;

      totalBuyInSum += totalBuyIn;
      totalAccountedSum += accounted;

      return {
        playerId: String(raw.player_id),
        nickname: String(raw.nickname),
        totalBuyIn,
        currentStack,
        pendingRebuy,
        cashedOut,
        netProfit,
        handsPlayed,
        handsWon,
      };
    });

    const isZeroSumValid = !hasNegativeComponent && totalAccountedSum === totalBuyInSum;

    if (assertValid && !isZeroSumValid) {
      throw new Error(
        `Zero-sum invariant failed for room ${roomCode}: accounted=${totalAccountedSum}, totalBuyIn=${totalBuyInSum}, negativeComponent=${hasNegativeComponent}`
      );
    }

    return {
      roomCode,
      isZeroSumValid,
      totalBuyInSum,
      totalAccountedSum,
      players,
    };
  }

  public recordBuyIn(params: {
    roomCode: string;
    playerId: string;
    amount: number;
    approvedBy: string;
    createdAtMs?: number;
  }): ZeroSumLedgerSnapshot {
    if (!Number.isInteger(params.amount) || params.amount <= 0) {
      throw new Error(`Invalid buy-in amount: ${params.amount}`);
    }
    return this.runInTransaction(() => {
      const updateStmt = this.db.prepare(`
        UPDATE room_players
        SET total_buy_in = total_buy_in + ?, current_stack = current_stack + ?
        WHERE room_code = ? AND player_id = ?
      `);
      const res = updateStmt.run(params.amount, params.amount, params.roomCode, params.playerId);
      if (Number(res.changes) !== 1) {
        throw new Error(`Player ${params.playerId} not found in room ${params.roomCode}`);
      }

      const txStmt = this.db.prepare(`
        INSERT INTO ledger_transactions (
          tx_id, room_code, player_id, tx_type, amount, approved_by, created_at_ms
        ) VALUES (?, ?, ?, 'BUY_IN', ?, ?, ?)
      `);
      txStmt.run(
        generateTxId(),
        params.roomCode,
        params.playerId,
        params.amount,
        params.approvedBy,
        params.createdAtMs ?? Date.now()
      );

      return this.getLedgerSnapshot(params.roomCode, true);
    });
  }

  public recordRebuy(params: {
    roomCode: string;
    playerId: string;
    amount: number;
    approvedBy: string;
    applyImmediately: boolean;
    createdAtMs?: number;
  }): ZeroSumLedgerSnapshot {
    if (!Number.isInteger(params.amount) || params.amount <= 0) {
      throw new Error(`Invalid rebuy amount: ${params.amount}`);
    }
    return this.runInTransaction(() => {
      const sql = params.applyImmediately
        ? `
          UPDATE room_players
          SET total_buy_in = total_buy_in + ?, current_stack = current_stack + ?
          WHERE room_code = ? AND player_id = ?
        `
        : `
          UPDATE room_players
          SET total_buy_in = total_buy_in + ?, pending_rebuy = pending_rebuy + ?
          WHERE room_code = ? AND player_id = ?
        `;
      const res = this.db.prepare(sql).run(
        params.amount,
        params.amount,
        params.roomCode,
        params.playerId
      );
      if (Number(res.changes) !== 1) {
        throw new Error(`Player ${params.playerId} not found in room ${params.roomCode}`);
      }

      const txStmt = this.db.prepare(`
        INSERT INTO ledger_transactions (
          tx_id, room_code, player_id, tx_type, amount, approved_by, created_at_ms
        ) VALUES (?, ?, ?, 'REBUY', ?, ?, ?)
      `);
      txStmt.run(
        generateTxId(),
        params.roomCode,
        params.playerId,
        params.amount,
        params.approvedBy,
        params.createdAtMs ?? Date.now()
      );

      return this.getLedgerSnapshot(params.roomCode, true);
    });
  }

  public applyPendingRebuys(roomCode: string): {
    appliedByPlayer: Record<string, number>;
    ledger: ZeroSumLedgerSnapshot;
  } {
    return this.runInTransaction(() => {
      const pendingRows = this.db
        .prepare(`SELECT player_id, pending_rebuy FROM room_players WHERE room_code = ? AND pending_rebuy > 0`)
        .all(roomCode) as Array<Record<string, unknown>>;

      const appliedByPlayer: Record<string, number> = {};
      if (pendingRows.length > 0) {
        const updateStmt = this.db.prepare(`
          UPDATE room_players
          SET current_stack = current_stack + pending_rebuy, pending_rebuy = 0
          WHERE room_code = ? AND player_id = ?
        `);
        for (const row of pendingRows) {
          const pid = String(row.player_id);
          const amt = Number(row.pending_rebuy);
          appliedByPlayer[pid] = amt;
          updateStmt.run(roomCode, pid);
        }
      }

      return {
        appliedByPlayer,
        ledger: this.getLedgerSnapshot(roomCode, true),
      };
    });
  }

  public recordCashOut(params: {
    roomCode: string;
    playerId: string;
    unbetStackAmount: number;
    includePendingRebuy?: boolean;
    approvedBy: string;
    createdAtMs?: number;
  }): { totalCashedOutNow: number; ledger: ZeroSumLedgerSnapshot } {
    if (!Number.isInteger(params.unbetStackAmount) || params.unbetStackAmount < 0) {
      throw new Error(`Invalid cash-out amount: ${params.unbetStackAmount}`);
    }
    return this.runInTransaction(() => {
      const player = this.getPlayer(params.roomCode, params.playerId);
      if (!player) {
        throw new Error(`Player ${params.playerId} not found in room ${params.roomCode}`);
      }
      if (params.unbetStackAmount > player.currentStack) {
        throw new Error(
          `Cash-out amount ${params.unbetStackAmount} exceeds DB current_stack ${player.currentStack}`
        );
      }

      const pendingToCash = (params.includePendingRebuy ?? true) ? player.pendingRebuy : 0;
      const totalCashedOutNow = params.unbetStackAmount + pendingToCash;

      const updateStmt = this.db.prepare(`
        UPDATE room_players
        SET current_stack = current_stack - ?,
            pending_rebuy = pending_rebuy - ?,
            cashed_out = cashed_out + ?
        WHERE room_code = ? AND player_id = ?
      `);
      updateStmt.run(
        params.unbetStackAmount,
        pendingToCash,
        totalCashedOutNow,
        params.roomCode,
        params.playerId
      );

      const txStmt = this.db.prepare(`
        INSERT INTO ledger_transactions (
          tx_id, room_code, player_id, tx_type, amount, approved_by, created_at_ms
        ) VALUES (?, ?, ?, 'CASH_OUT', ?, ?, ?)
      `);
      txStmt.run(
        generateTxId(),
        params.roomCode,
        params.playerId,
        totalCashedOutNow,
        params.approvedBy,
        params.createdAtMs ?? Date.now()
      );

      return {
        totalCashedOutNow,
        ledger: this.getLedgerSnapshot(params.roomCode, true),
      };
    });
  }

  public recordHandSettlement(params: {
    handId: string;
    roomCode: string;
    handNumber: number;
    communityCards: CardCode[];
    totalPot: number;
    endedByFold: boolean;
    voluntaryShows: Array<{ playerId: string; cards: CardCode[] }>;
    netDeltas: Record<string, number>;
    winnerPlayerIds: string[];
    finishedAtMs?: number;
  }): ZeroSumLedgerSnapshot {
    const entries = Object.entries(params.netDeltas);
    const deltaSum = entries.reduce((sum, [, delta]) => sum + delta, 0);
    if (deltaSum !== 0) {
      throw new Error(`Hand ${params.handId} netDeltas sum is ${deltaSum} (must be 0)`);
    }

    return this.runInTransaction(() => {
      const winnerSet = new Set(params.winnerPlayerIds);
      const updatePlayerStmt = this.db.prepare(`
        UPDATE room_players
        SET current_stack = current_stack + ?,
            hands_played = hands_played + 1,
            hands_won = hands_won + ?
        WHERE room_code = ? AND player_id = ?
      `);

      for (const [playerId, delta] of entries) {
        if (!Number.isInteger(delta)) {
          throw new Error(`Non-integer delta ${delta} for player ${playerId}`);
        }
        const wonInc = winnerSet.has(playerId) ? 1 : 0;
        const res = updatePlayerStmt.run(delta, wonInc, params.roomCode, playerId);
        if (Number(res.changes) !== 1) {
          throw new Error(`Player ${playerId} missing during hand settlement in ${params.roomCode}`);
        }
      }

      const insertHistoryStmt = this.db.prepare(`
        INSERT INTO hand_histories (
          hand_id, room_code, hand_number, community_cards, total_pot,
          ended_by_fold, voluntary_shows, net_deltas_json, finished_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertHistoryStmt.run(
        params.handId,
        params.roomCode,
        params.handNumber,
        JSON.stringify(params.communityCards),
        params.totalPot,
        params.endedByFold ? 1 : 0,
        JSON.stringify(params.voluntaryShows),
        JSON.stringify(params.netDeltas),
        params.finishedAtMs ?? Date.now()
      );

      return this.getLedgerSnapshot(params.roomCode, true);
    });
  }

  public updateHandVoluntaryShows(
    handId: string,
    voluntaryShows: Array<{ playerId: string; cards: CardCode[] }>
  ): void {
    const stmt = this.db.prepare(`
      UPDATE hand_histories
      SET voluntary_shows = ?
      WHERE hand_id = ?
    `);
    stmt.run(JSON.stringify(voluntaryShows), handId);
  }

  public getLedgerTransactions(roomCode: string): StoredLedgerTransaction[] {
    const rows = this.db
      .prepare(`SELECT * FROM ledger_transactions WHERE room_code = ? ORDER BY created_at_ms ASC, rowid ASC`)
      .all(roomCode) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      txId: String(r.tx_id),
      roomCode: String(r.room_code),
      playerId: String(r.player_id),
      txType: String(r.tx_type) as StoredLedgerTransaction['txType'],
      amount: Number(r.amount),
      approvedBy: String(r.approved_by),
      createdAtMs: Number(r.created_at_ms),
    }));
  }

  public getHandHistories(roomCode: string): StoredHandHistory[] {
    const rows = this.db
      .prepare(`SELECT * FROM hand_histories WHERE room_code = ? ORDER BY hand_number ASC`)
      .all(roomCode) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      handId: String(r.hand_id),
      roomCode: String(r.room_code),
      handNumber: Number(r.hand_number),
      communityCards: JSON.parse(String(r.community_cards)) as CardCode[],
      totalPot: Number(r.total_pot),
      endedByFold: Number(r.ended_by_fold) === 1,
      voluntaryShows: JSON.parse(String(r.voluntary_shows)) as Array<{
        playerId: string;
        cards: CardCode[];
      }>,
      netDeltas: JSON.parse(String(r.net_deltas_json)) as Record<string, number>,
      finishedAtMs: Number(r.finished_at_ms),
    }));
  }
}
