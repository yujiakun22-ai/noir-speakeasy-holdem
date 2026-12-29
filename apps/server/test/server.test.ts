import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import WebSocket from 'ws';
import {
  ServerToClientMessageSchema,
  type AvatarConfig,
  type ClientToServerMessage,
  type HandSettlementSummary,
  type ProjectedRoomState,
  type ProjectedSeatState,
  type ServerToClientMessage,
  type ZeroSumLedgerSnapshot,
} from '@noir-holdem/shared';
import { buildServer, type SpeakeasyServer } from '../src/app.js';

const DEFAULT_AVATAR: AvatarConfig = {
  hat: 'fedora',
  glasses: 'aviator',
  mask: 'none',
  suitColor: 'charcoal',
};

class TestWsClient {
  public readonly ws: WebSocket;
  public readonly rawFrames: string[] = [];
  public readonly messages: ServerToClientMessage[] = [];
  public selfPlayerId: string | null = null;
  public issuedPlayerToken: string | null = null;
  public latestState: ProjectedRoomState | null = null;
  public latestLedger: ZeroSumLedgerSnapshot | null = null;
  public lastHandResult: HandSettlementSummary | null = null;

  private readonly waiters: Array<{
    fromIndex: number;
    predicate: (msg: ServerToClientMessage) => boolean;
    resolve: (msg: ServerToClientMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.on('message', (data) => {
      const raw = typeof data === 'string' ? data : data.toString('utf8');
      this.rawFrames.push(raw);
      const parsed = ServerToClientMessageSchema.parse(JSON.parse(raw));
      this.messages.push(parsed);

      if (parsed.type === 'WELCOME') {
        this.selfPlayerId = parsed.selfPlayerId;
        this.issuedPlayerToken = parsed.issuedPlayerToken;
        this.latestState = parsed.state;
      } else if (parsed.type === 'ROOM_STATE') {
        this.latestState = parsed.state;
      } else if (parsed.type === 'LEDGER_UPDATED') {
        this.latestLedger = parsed.ledger;
      } else if (parsed.type === 'HAND_RESULT') {
        this.lastHandResult = parsed.summary;
      }

      this.flushWaiters();
    });
  }

  public static async connect(wsUrl: string): Promise<TestWsClient> {
    const ws = new WebSocket(wsUrl);
    const client = new TestWsClient(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));
    });
    return client;
  }

  public mark(): number {
    return this.messages.length;
  }

  public send(msg: ClientToServerMessage): void {
    this.ws.send(JSON.stringify(msg));
  }

  private flushWaiters(): void {
    for (let i = this.waiters.length - 1; i >= 0; i--) {
      const w = this.waiters[i]!;
      let matched: ServerToClientMessage | undefined;
      for (let idx = w.fromIndex; idx < this.messages.length; idx++) {
        const candidate = this.messages[idx]!;
        if (w.predicate(candidate)) {
          matched = candidate;
          break;
        }
      }
      if (matched) {
        clearTimeout(w.timer);
        this.waiters.splice(i, 1);
        w.resolve(matched);
      }
    }
  }

  public waitFor<T extends ServerToClientMessage = ServerToClientMessage>(
    predicate: (msg: ServerToClientMessage) => boolean,
    fromIndex = 0,
    timeoutMs = 5000
  ): Promise<T> {
    for (let idx = fromIndex; idx < this.messages.length; idx++) {
      const msg = this.messages[idx]!;
      if (predicate(msg)) {
        return Promise.resolve(msg as T);
      }
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(
          new Error(
            `Timed out waiting for WS message after ${timeoutMs}ms (received ${this.messages.length} msgs, latest phase=${this.latestState?.phase})`
          )
        );
      }, timeoutMs);

      this.waiters.push({
        fromIndex,
        predicate,
        resolve: resolve as (msg: ServerToClientMessage) => void,
        reject,
        timer,
      });
    });
  }

  public waitForState(
    predicate: (state: ProjectedRoomState) => boolean,
    fromIndex = 0,
    timeoutMs = 5000
  ): Promise<ProjectedRoomState> {
    if (fromIndex === 0 && this.latestState && predicate(this.latestState)) {
      return Promise.resolve(this.latestState);
    }
    return this.waitFor(
      (msg) =>
        (msg.type === 'WELCOME' || msg.type === 'ROOM_STATE') && predicate(msg.state),
      fromIndex,
      timeoutMs
    ).then((msg) => (msg as Extract<ServerToClientMessage, { state: ProjectedRoomState }>).state);
  }

  public async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

function extractRoomStateFromMsg(msg: ServerToClientMessage): ProjectedRoomState | null {
  if (msg.type === 'WELCOME' || msg.type === 'ROOM_STATE') {
    return msg.state;
  }
  return null;
}

describe('Noir Speakeasy Holdem Authoritative Server Integration & Security Suite', () => {
  let server: SpeakeasyServer | null = null;
  let baseUrl = '';
  let wsUrl = '';
  const openClients: TestWsClient[] = [];

  async function startTestServer(timerScale = 0.03): Promise<void> {
    server = await buildServer({
      dbPath: ':memory:',
      timerScale,
      logger: false,
    });
    const addr = await server.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = addr;
    wsUrl = addr.replace(/^http/, 'ws') + '/ws';
  }

  async function createRoomViaApi(config?: Record<string, unknown>): Promise<string> {
    const res = await fetch(`${baseUrl}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config ? { config } : {}),
    });
    assert.equal(res.status, 201);
    const data = (await res.json()) as { roomCode: string };
    assert.match(data.roomCode, /^[2-9A-HJ-NP-Z]{6}$/);
    return data.roomCode;
  }

  async function connectAndJoin(
    roomCode: string,
    nickname: string,
    playerToken?: string
  ): Promise<TestWsClient> {
    const client = await TestWsClient.connect(wsUrl);
    openClients.push(client);
    client.send({
      type: 'JOIN_ROOM',
      roomCode,
      nickname,
      avatar: DEFAULT_AVATAR,
      ...(playerToken ? { playerToken } : {}),
    });
    await client.waitFor((m) => m.type === 'WELCOME');
    return client;
  }

  afterEach(async () => {
    while (openClients.length > 0) {
      const c = openClients.pop()!;
      await c.close();
    }
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('creates unambiguous room codes, serves health & room summary, and enforces host buy-in approval + Fog-of-War pendingApprovals', async () => {
    await startTestServer(0.03);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { status: string; ok: boolean };
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.ok, true);

    const missingRes = await fetch(`${baseUrl}/api/rooms/ZZZZZZ`);
    assert.equal(missingRes.status, 404);

    // Create 15 rooms to verify 6-char unambiguous codes (no 0, O, 1, I)
    let roomCode = '';
    for (let i = 0; i < 15; i++) {
      roomCode = await createRoomViaApi({
        smallBlind: 1,
        bigBlind: 2,
        defaultBuyIn: 200,
        requireApproval: true,
      });
      assert.equal(/[0O1I]/.test(roomCode), false);
    }

    const host = await connectAndJoin(roomCode, 'DonVito');
    const guest = await connectAndJoin(roomCode, 'Sonny');
    const bystander = await connectAndJoin(roomCode, 'TomHagen');

    assert.equal(host.latestState?.hostPlayerId, host.selfPlayerId);

    // Pause before seating so we inspect exact pre-hand approval states
    let markHost = host.mark();
    host.send({ type: 'HOST_START_OR_PAUSE', paused: true });
    await host.waitForState((s) => s.paused === true, markHost);

    // Host sits immediately at seat 0
    markHost = host.mark();
    host.send({ type: 'TAKE_SEAT', seatIndex: 0, buyInAmount: 200 });
    await host.waitForState((s) => s.seats[0]?.playerId === host.selfPlayerId, markHost);

    // Non-host cannot pause or approve
    const markGuestReject = guest.mark();
    guest.send({ type: 'HOST_START_OR_PAUSE', paused: false });
    const rejected = await guest.waitFor((m) => m.type === 'ACTION_REJECTED', markGuestReject);
    assert.equal(rejected.type, 'ACTION_REJECTED');

    // Guest requests seat 1 -> queued in pendingApprovals ONLY for host!
    markHost = host.mark();
    const markBystander = bystander.mark();
    guest.send({ type: 'TAKE_SEAT', seatIndex: 1, buyInAmount: 200 });

    const hostStateWithPending = await host.waitForState(
      (s) => s.pendingApprovals.length === 1,
      markHost
    );
    const bystanderState = await bystander.waitForState(() => true, markBystander);

    assert.equal(hostStateWithPending.pendingApprovals[0]?.playerId, guest.selfPlayerId);
    assert.equal(bystanderState.pendingApprovals.length, 0, 'Non-host must never see pendingApprovals');

    // Host approves guest with autoApprovePlayer: true
    const requestId = hostStateWithPending.pendingApprovals[0]!.requestId;
    markHost = host.mark();
    host.send({
      type: 'HOST_RESOLVE_BUYIN',
      requestId,
      approved: true,
      autoApprovePlayer: true,
    });

    await host.waitForState((s) => s.seats[1]?.playerId === guest.selfPlayerId, markHost);

    const summaryRes = await fetch(`${baseUrl}/api/rooms/${roomCode}`);
    assert.equal(summaryRes.status, 200);
    const summary = (await summaryRes.json()) as {
      exists: boolean;
      seatedCount: number;
      spectatorCount: number;
    };
    assert.equal(summary.exists, true);
    assert.equal(summary.seatedCount, 2);
    assert.equal(summary.spectatorCount, 1);
  });

  it('plays a complete 3-player hand across PREFLOP, FLOP, TURN, RIVER to SHOWDOWN while enforcing strict Zero-Trust F12 hole-card masking', async () => {
    await startTestServer(0.03);
    const roomCode = await createRoomViaApi({
      smallBlind: 1,
      bigBlind: 2,
      defaultBuyIn: 200,
      turnSeconds: 30,
      requireApproval: false,
    });

    const p0 = await connectAndJoin(roomCode, 'Alpha');
    const p1 = await connectAndJoin(roomCode, 'Bravo');
    const p2 = await connectAndJoin(roomCode, 'Charlie');
    const clientsBySeat = [p0, p1, p2];

    let m0 = p0.mark();
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: true });
    await p0.waitForState((s) => s.paused === true, m0);

    for (let seatIdx = 0; seatIdx < 3; seatIdx++) {
      const c = clientsBySeat[seatIdx]!;
      const mark = c.mark();
      c.send({ type: 'TAKE_SEAT', seatIndex: seatIdx, buyInAmount: 200 });
      await c.waitForState((s) => s.seats[seatIdx]?.playerId === c.selfPlayerId, mark);
    }

    // Start the 3-player hand
    const marks = clientsBySeat.map((c) => c.mark());
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: false });

    await Promise.all(
      clientsBySeat.map((c, idx) => c.waitForState((s) => s.phase === 'PREFLOP', marks[idx]))
    );

    // Verify each player sees ONLY their own 2 cards, and opponents are strictly ['HIDDEN', 'HIDDEN']
    for (let viewerIdx = 0; viewerIdx < 3; viewerIdx++) {
      const viewerState = clientsBySeat[viewerIdx]!.latestState!;
      for (let seatIdx = 0; seatIdx < 3; seatIdx++) {
        const hole = viewerState.seats[seatIdx]?.holeCards;
        assert.ok(hole, `Seat ${seatIdx} must have holeCards`);
        if (seatIdx === viewerIdx) {
          assert.notEqual(hole[0], 'HIDDEN');
          assert.notEqual(hole[1], 'HIDDEN');
        } else {
          assert.deepEqual(hole, ['HIDDEN', 'HIDDEN']);
        }
      }
    }

    // Helper to step through a full betting street by calling/checking until next phase
    async function playStreetToPhase(targetPhase: ProjectedRoomState['phase']): Promise<void> {
      for (let guard = 0; guard < 12; guard++) {
        const state = p0.latestState!;
        if (state.phase === targetPhase) return;
        assert.notEqual(state.actingSeat, null, `Expected actingSeat while waiting for ${targetPhase}`);
        const actorIdx = state.actingSeat!;
        const actor = clientsBySeat[actorIdx]!;

        // Test stale actionSeq rejection once on first action of preflop
        if (state.phase === 'PREFLOP' && guard === 0) {
          const rejMark = actor.mark();
          actor.send({
            type: 'GAME_ACTION',
            handId: state.handId!,
            actionSeq: state.actionSeq + 99,
            action: 'CALL',
          });
          const rej = await actor.waitFor((m) => m.type === 'ACTION_REJECTED', rejMark);
          assert.equal(rej.type, 'ACTION_REJECTED');
        }

        const stepMarks = clientsBySeat.map((c) => c.mark());
        if (state.phase === 'FLOP' && guard === 0 && state.currentBet === 0) {
          // Make a real bet on the Flop so everyone calls a postflop bet
          actor.send({
            type: 'GAME_ACTION',
            handId: state.handId!,
            actionSeq: state.actionSeq,
            action: 'BET',
            amount: 6,
          });
        } else {
          const action = state.toCallForActing > 0 ? 'CALL' : 'CHECK';
          actor.send({
            type: 'GAME_ACTION',
            handId: state.handId!,
            actionSeq: state.actionSeq,
            action,
          });
        }

        await Promise.all(
          clientsBySeat.map((c, idx) =>
            c.waitFor(
              (m) => m.type === 'ROOM_STATE' && (m.state.actionSeq > state.actionSeq || m.state.phase !== state.phase),
              stepMarks[idx]
            )
          )
        );
      }
      assert.equal(p0.latestState?.phase, targetPhase);
    }

    await playStreetToPhase('FLOP');
    assert.equal(p0.latestState?.communityCards.length, 3);

    await playStreetToPhase('TURN');
    assert.equal(p0.latestState?.communityCards.length, 4);

    await playStreetToPhase('RIVER');
    assert.equal(p0.latestState?.communityCards.length, 5);

    // Zero-Trust F12 Audit across ALL frames received BEFORE Showdown:
    for (let viewerIdx = 0; viewerIdx < 3; viewerIdx++) {
      const viewer = clientsBySeat[viewerIdx]!;
      for (const raw of viewer.rawFrames) {
        assert.equal(raw.includes('"deckStub"'), false, 'Raw WS frame must NEVER contain deckStub');
        assert.equal(
          raw.includes('"secretHoleCards"'),
          false,
          'Raw WS frame must NEVER contain secretHoleCards'
        );
      }
      for (const msg of viewer.messages) {
        const st = extractRoomStateFromMsg(msg);
        if (!st || st.phase === 'SHOWDOWN' || st.phase === 'ALLIN_RUNOUT') continue;
        for (let seatIdx = 0; seatIdx < 3; seatIdx++) {
          if (seatIdx === viewerIdx) continue;
          const seatView: ProjectedSeatState | null | undefined = st.seats[seatIdx];
          if (seatView?.holeCards) {
            assert.deepEqual(
              seatView.holeCards,
              ['HIDDEN', 'HIDDEN'],
              `Opponent seat ${seatIdx} leaked to viewer ${viewerIdx} in phase ${st.phase}`
            );
          }
        }
      }
    }

    // Play River to SHOWDOWN and verify settlement + Zero-Sum Ledger
    const handResultMark = p0.mark();
    await playStreetToPhase('SHOWDOWN');
    const handResultMsg = await p0.waitFor((m) => m.type === 'HAND_RESULT', handResultMark);
    assert.equal(handResultMsg.type, 'HAND_RESULT');
    assert.equal(handResultMsg.summary.endedByFold, false);
    assert.equal(handResultMsg.summary.totalPot, 3 * (2 + 6)); // 2 preflop + 6 flop = 8 each -> 24

    const deltaSum = Object.values(handResultMsg.summary.netDeltas).reduce((a, b) => a + b, 0);
    assert.equal(deltaSum, 0);

    const ledger = server!.ledgerStore.getLedgerSnapshot(roomCode, true);
    assert.equal(ledger.isZeroSumValid, true);
    assert.equal(ledger.totalBuyInSum, 600);
    assert.equal(ledger.totalAccountedSum, 600);
  });

  it('executes 3-way multi-level ALLIN_RUNOUT with side pots, uncalled bet refund, live equityPct, and riverSweatActive peel', async () => {
    await startTestServer(0.03);
    const roomCode = await createRoomViaApi({
      smallBlind: 1,
      bigBlind: 2,
      defaultBuyIn: 200,
      turnSeconds: 30,
      requireApproval: false,
    });

    const p0 = await connectAndJoin(roomCode, 'ShortStack');
    const p1 = await connectAndJoin(roomCode, 'MidStack');
    const p2 = await connectAndJoin(roomCode, 'DeepStack');
    const clients = [p0, p1, p2];

    let m = p0.mark();
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: true });
    await p0.waitForState((s) => s.paused === true, m);

    // Seat with stacks 60, 120, 200
    const buyIns = [60, 120, 200];
    for (let i = 0; i < 3; i++) {
      const mark = clients[i]!.mark();
      clients[i]!.send({ type: 'TAKE_SEAT', seatIndex: i, buyInAmount: buyIns[i]! });
      await clients[i]!.waitForState((s) => s.seats[i]?.stack === buyIns[i], mark);
    }

    const startMark = p0.mark();
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: false });
    await p0.waitForState((s) => s.phase === 'PREFLOP', startMark);

    // Pause next hand so we can inspect final showdown state cleanly without immediate redeal
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: true });

    // All 3 players shove ALL_IN in turn order
    const runoutStartMark = p0.mark();
    for (let turn = 0; turn < 3; turn++) {
      await p0.waitForState((s) => s.phase === 'PREFLOP' && s.actingSeat !== null);
      const st = p0.latestState!;
      const actor = clients[st.actingSeat!]!;
      const stepMarks = clients.map((c) => c.mark());
      actor.send({
        type: 'GAME_ACTION',
        handId: st.handId!,
        actionSeq: st.actionSeq,
        action: 'ALL_IN',
      });
      await Promise.all(
        clients.map((c, idx) => c.waitFor((msg) => msg.type === 'ROOM_STATE', stepMarks[idx]))
      );
    }

    // Verify ALLIN_RUNOUT activated with main pot (180) + side pot (120) and 80 uncalled refund to seat 2!
    const runoutState = await p0.waitForState((s) => s.phase === 'ALLIN_RUNOUT', runoutStartMark);
    assert.equal(runoutState.pots.length, 2);
    assert.equal(runoutState.pots[0]?.amount, 180); // 60 * 3
    assert.deepEqual(runoutState.pots[0]?.eligibleSeatIndices.sort(), [0, 1, 2]);
    assert.equal(runoutState.pots[1]?.amount, 120); // (120 - 60) * 2
    assert.deepEqual(runoutState.pots[1]?.eligibleSeatIndices.sort(), [1, 2]);
    assert.equal(runoutState.seats[2]?.stack, 80, 'Uncalled top 80 chips must be refunded to DeepStack');

    // Contenders hole cards revealed & equityPct present
    let equitySum = 0;
    for (let i = 0; i < 3; i++) {
      const seat = runoutState.seats[i]!;
      assert.notEqual(seat.holeCards?.[0], 'HIDDEN');
      assert.notEqual(seat.holeCards?.[1], 'HIDDEN');
      assert.equal(typeof seat.equityPct, 'number');
      equitySum += seat.equityPct!;
    }
    assert.ok(Math.abs(equitySum - 100) < 1.5, `Expected equityPct sum ~100, got ${equitySum}`);

    // Wait for River Sweat slow-peel frame (riverSweatActive: true with 5 community cards)
    const sweatState = await p0.waitForState(
      (s) => s.phase === 'ALLIN_RUNOUT' && s.riverSweatActive === true && s.communityCards.length === 5,
      runoutStartMark
    );
    assert.equal(sweatState.riverSweatActive, true);
    assert.equal(sweatState.communityCards.length, 5);

    // Wait for final SHOWDOWN & HAND_RESULT
    const resultMsg = await p0.waitFor((msg) => msg.type === 'HAND_RESULT', runoutStartMark);
    assert.equal(resultMsg.type, 'HAND_RESULT');
    assert.equal(resultMsg.summary.totalPot, 300); // 180 + 120

    const ledger = server!.ledgerStore.getLedgerSnapshot(roomCode, true);
    assert.equal(ledger.isZeroSumValid, true);
    assert.equal(ledger.totalBuyInSum, 380);
    assert.equal(ledger.totalAccountedSum, 380);
  });

  it('supports FOLD_WIN_WINDOW single-card bluff SHOW_CARDS + RABBIT_HUNT without leaking unshown card or altering settlement', async () => {
    await startTestServer(0.04);
    const roomCode = await createRoomViaApi({
      smallBlind: 1,
      bigBlind: 2,
      defaultBuyIn: 200,
      allowRabbitHunt: true,
      requireApproval: false,
    });

    const p0 = await connectAndJoin(roomCode, 'Bluffer');
    const p1 = await connectAndJoin(roomCode, 'Folder');

    let m = p0.mark();
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: true });
    await p0.waitForState((s) => s.paused === true, m);

    let m0 = p0.mark();
    p0.send({ type: 'TAKE_SEAT', seatIndex: 0, buyInAmount: 200 });
    await p0.waitForState((s) => s.seats[0]?.playerId === p0.selfPlayerId, m0);

    let m1 = p1.mark();
    p1.send({ type: 'TAKE_SEAT', seatIndex: 1, buyInAmount: 200 });
    await p1.waitForState((s) => s.seats[1]?.playerId === p1.selfPlayerId, m1);

    const dealMark0 = p0.mark();
    const dealMark1 = p1.mark();
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: false });
    await Promise.all([
      p0.waitForState((s) => s.phase === 'PREFLOP', dealMark0),
      p1.waitForState((s) => s.phase === 'PREFLOP', dealMark1),
    ]);

    // Pause next hand so fold-win transitions cleanly to WAITING after window
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: true });

    const preState = p0.latestState!;
    const handId = preState.handId!;
    const actingSeat = preState.actingSeat!;
    const folderClient = actingSeat === 0 ? p0 : p1;
    const winnerClient = actingSeat === 0 ? p1 : p0;
    const winnerSeatIdx = actingSeat === 0 ? 1 : 0;

    const winnerTrueCards = winnerClient.latestState!.seats[winnerSeatIdx]!.holeCards!;
    assert.notEqual(winnerTrueCards[0], 'HIDDEN');
    assert.notEqual(winnerTrueCards[1], 'HIDDEN');

    // Acting player folds preflop -> triggers FOLD_WIN_WINDOW
    const foldMarkWinner = winnerClient.mark();
    const foldMarkFolder = folderClient.mark();
    folderClient.send({
      type: 'GAME_ACTION',
      handId,
      actionSeq: preState.actionSeq,
      action: 'FOLD',
    });

    const foldWinStateOnFolder = await folderClient.waitForState(
      (s) => s.phase === 'FOLD_WIN_WINDOW',
      foldMarkFolder
    );
    await winnerClient.waitForState((s) => s.phase === 'FOLD_WIN_WINDOW', foldMarkWinner);

    assert.equal(foldWinStateOnFolder.winnerSeatOnFold, winnerSeatIdx);
    assert.equal(foldWinStateOnFolder.canRabbitHunt, true);
    // Before SHOW_CARDS, winner's cards are STILL ['HIDDEN', 'HIDDEN'] to folder!
    assert.deepEqual(foldWinStateOnFolder.seats[winnerSeatIdx]?.holeCards, ['HIDDEN', 'HIDDEN']);

    const stackBeforeRabbit = winnerClient.latestState!.seats[winnerSeatIdx]!.stack;

    // Winner reveals ONLY left card [0] (single-card bluff) AND folder triggers RABBIT_HUNT!
    const showMark = folderClient.mark();
    winnerClient.send({
      type: 'SHOW_CARDS',
      handId,
      cardIndices: [0],
    });
    const shownState = await folderClient.waitForState(
      (s) => s.seats[winnerSeatIdx]?.voluntarilyRevealed[0] === true,
      showMark
    );

    assert.equal(shownState.seats[winnerSeatIdx]?.holeCards?.[0], winnerTrueCards[0]);
    assert.equal(
      shownState.seats[winnerSeatIdx]?.holeCards?.[1],
      'HIDDEN',
      'Second card must remain strictly HIDDEN when only index [0] is shown'
    );

    const rabbitMark = folderClient.mark();
    folderClient.send({
      type: 'RABBIT_HUNT',
      handId,
    });
    const huntedState = await folderClient.waitForState(
      (s) => s.rabbitCards.length === 5,
      rabbitMark
    );

    assert.equal(huntedState.rabbitCards.length, 5);
    assert.equal(huntedState.canRabbitHunt, false);
    assert.equal(
      huntedState.seats[winnerSeatIdx]?.stack,
      stackBeforeRabbit,
      'Rabbit hunt must NEVER alter stacks or settlement'
    );

    // Winner skips remainder of fold window
    const skipMark = winnerClient.mark();
    winnerClient.send({ type: 'SKIP_FOLD_WINDOW', handId });
    await winnerClient.waitForState((s) => s.phase === 'WAITING', skipMark);

    const histories = server!.ledgerStore.getHandHistories(roomCode);
    assert.equal(histories.length, 1);
    assert.equal(histories[0]?.endedByFold, true);
    assert.deepEqual(histories[0]?.voluntaryShows, [
      { playerId: winnerClient.selfPlayerId!, cards: [winnerTrueCards[0]] },
    ]);
  });

  it('restores exact playerId, seat, holeCards, and ledger on token reconnect, relays social/RTC signals, and preserves Zero-Sum Ledger across rebuy & cash-out', async () => {
    await startTestServer(0.03);
    const roomCode = await createRoomViaApi({
      smallBlind: 1,
      bigBlind: 2,
      defaultBuyIn: 200,
      turnSeconds: 40,
      requireApproval: false,
    });

    const host = await connectAndJoin(roomCode, 'HostPlayer');
    let player2 = await connectAndJoin(roomCode, 'ReconnectAce');

    const savedPlayer2Id = player2.selfPlayerId!;
    const savedPlayer2Token = player2.issuedPlayerToken!;

    let m = host.mark();
    host.send({ type: 'HOST_START_OR_PAUSE', paused: true });
    await host.waitForState((s) => s.paused === true, m);

    let mh = host.mark();
    host.send({ type: 'TAKE_SEAT', seatIndex: 0, buyInAmount: 200 });
    await host.waitForState((s) => s.seats[0]?.playerId === host.selfPlayerId, mh);

    let mp2 = player2.mark();
    player2.send({ type: 'TAKE_SEAT', seatIndex: 3, buyInAmount: 200 });
    await player2.waitForState((s) => s.seats[3]?.playerId === savedPlayer2Id, mp2);

    // Start hand so both players hold live holeCards
    const startMarkH = host.mark();
    const startMarkP2 = player2.mark();
    host.send({ type: 'HOST_START_OR_PAUSE', paused: false });
    await Promise.all([
      host.waitForState((s) => s.phase === 'PREFLOP', startMarkH),
      player2.waitForState((s) => s.phase === 'PREFLOP', startMarkP2),
    ]);
    host.send({ type: 'HOST_START_OR_PAUSE', paused: true });

    const originalCards = player2.latestState!.seats[3]!.holeCards;
    assert.ok(originalCards && originalCards[0] !== 'HIDDEN');

    // Request a mid-hand REBUY (150 chips -> queued in pendingRebuy)
    const rebuyMark = player2.mark();
    player2.send({ type: 'REQUEST_REBUY', amount: 150 });
    await player2.waitForState((s) => s.seats[3]?.pendingRebuy === 150, rebuyMark);

    let snap = server!.ledgerStore.getLedgerSnapshot(roomCode, true);
    assert.equal(snap.isZeroSumValid, true);
    assert.equal(snap.totalBuyInSum, 550);
    assert.equal(snap.totalAccountedSum, 550);

    // Social & WebRTC directional relay check
    const lookMark = host.mark();
    player2.send({ type: 'LOOK', y: -42, p: 15 });
    const lookMsg = await host.waitFor((msg) => msg.type === 'PEER_LOOK', lookMark);
    assert.deepEqual(lookMsg, { type: 'PEER_LOOK', seatIndex: 3, y: -42, p: 15 });

    const peekMark = host.mark();
    player2.send({ type: 'PEEK_STATE', active: true });
    await host.waitForState((s) => s.seats[3]?.isPeeking === true, peekMark);

    const rtcMark = host.mark();
    player2.send({
      type: 'RTC_SIGNAL',
      toPlayerId: host.selfPlayerId!,
      payload: { candidate: { candidate: 'candidate:1 1 UDP 2122252543 127.0.0.1 55000 typ host' } },
    });
    const rtcMsg = await host.waitFor((msg) => msg.type === 'RTC_SIGNAL', rtcMark);
    assert.equal(rtcMsg.type, 'RTC_SIGNAL');
    assert.equal(rtcMsg.fromPlayerId, savedPlayer2Id);

    // Disconnect player2 mid-hand and reconnect with issuedPlayerToken!
    const offMark = host.mark();
    await player2.close();
    await host.waitForState((s) => s.seats[3]?.online === false, offMark);

    player2 = await connectAndJoin(roomCode, 'ReconnectAce', savedPlayer2Token);
    assert.equal(player2.selfPlayerId, savedPlayer2Id);
    assert.equal(player2.latestState?.seats[3]?.playerId, savedPlayer2Id);
    assert.equal(player2.latestState?.seats[3]?.online, true);
    assert.deepEqual(player2.latestState?.seats[3]?.holeCards, originalCards);
    assert.equal(player2.latestState?.seats[3]?.pendingRebuy, 150);

    // Finish hand by folding -> pendingRebuy (150) is applied between hands!
    const st = host.latestState!;
    const actor = st.actingSeat === 0 ? host : player2;
    const waitMark = player2.mark();
    actor.send({
      type: 'GAME_ACTION',
      handId: st.handId!,
      actionSeq: st.actionSeq,
      action: 'FOLD',
    });
    await player2.waitForState((s) => s.phase === 'FOLD_WIN_WINDOW', waitMark);

    const afterWindowMark = player2.mark();
    host.send({ type: 'SKIP_FOLD_WINDOW' });
    const waitingState = await player2.waitForState((s) => s.phase === 'WAITING', afterWindowMark);
    assert.equal(waitingState.seats[3]?.pendingRebuy, 0);
    assert.ok((waitingState.seats[3]?.stack ?? 0) >= 348);

    // Player 2 leaves seat (cash-out) and Host force-stands-up self or checks zero-sum ledger
    const leaveMark = player2.mark();
    player2.send({ type: 'LEAVE_SEAT' });
    await player2.waitForState((s) => s.seats[3] === null, leaveMark);

    const forceMark = host.mark();
    host.send({ type: 'HOST_FORCE_STANDUP', targetPlayerId: host.selfPlayerId! });
    await host.waitForState((s) => s.seats[0] === null, forceMark);

    // Verify final Zero-Sum SQLite Ledger invariant after buy-in + rebuy + hand + cash-outs!
    snap = server!.ledgerStore.getLedgerSnapshot(roomCode, true);
    assert.equal(snap.isZeroSumValid, true);
    assert.equal(snap.totalBuyInSum, 550);
    assert.equal(snap.totalAccountedSum, 550);
    const totalCashedOut = snap.players.reduce((acc, p) => acc + p.cashedOut, 0);
    const totalRemainingStacks = snap.players.reduce((acc, p) => acc + p.currentStack, 0);
    assert.equal(totalCashedOut, 550);
    assert.equal(totalRemainingStacks, 0);
    const netProfitSum = snap.players.reduce((acc, p) => acc + p.netProfit, 0);
    assert.equal(netProfitSum, 0);
  });

  it('handles turn timeout auto-check/auto-fold, mid-hand HOST_UPDATE_CONFIG nextHandConfig, HOST_TRANSFER, and host disconnect auto-transfer', async () => {
    await startTestServer(0.02);
    const roomCode = await createRoomViaApi({
      smallBlind: 1,
      bigBlind: 2,
      defaultBuyIn: 200,
      turnSeconds: 5, // 5s * 0.02 = 100ms timeout
      requireApproval: false,
    });

    const p0 = await connectAndJoin(roomCode, 'Boss');
    const p1 = await connectAndJoin(roomCode, 'Capo');

    let m = p0.mark();
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: true });
    await p0.waitForState((s) => s.paused === true, m);

    let m0 = p0.mark();
    p0.send({ type: 'TAKE_SEAT', seatIndex: 0, buyInAmount: 200 });
    await p0.waitForState((s) => s.seats[0]?.playerId === p0.selfPlayerId, m0);

    let m1 = p1.mark();
    p1.send({ type: 'TAKE_SEAT', seatIndex: 1, buyInAmount: 200 });
    await p1.waitForState((s) => s.seats[1]?.playerId === p1.selfPlayerId, m1);

    const dealMark = p0.mark();
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: false });
    await p0.waitForState((s) => s.phase === 'PREFLOP', dealMark);

    // Queue HOST_UPDATE_CONFIG during active hand -> stored in nextHandConfig while current config stays 1/2
    const cfgMark = p0.mark();
    p0.send({
      type: 'HOST_UPDATE_CONFIG',
      smallBlind: 5,
      bigBlind: 10,
    });
    const withNextCfg = await p0.waitForState((s) => s.nextHandConfig?.bigBlind === 10, cfgMark);
    assert.equal(withNextCfg.config.bigBlind, 2);
    assert.equal(withNextCfg.nextHandConfig?.smallBlind, 5);

    // Let preflop SB/BTN time out facing toCall = 1 -> must auto-FOLD into FOLD_WIN_WINDOW, then next hand applies 5/10 blinds!
    const nextHandMark = p0.mark();
    const hand2State = await p0.waitForState(
      (s) => s.handNumber === 2 && s.phase === 'PREFLOP',
      nextHandMark
    );
    assert.equal(hand2State.config.smallBlind, 5);
    assert.equal(hand2State.config.bigBlind, 10);
    assert.equal(hand2State.nextHandConfig, undefined);

    // Pause future hands, call preflop so BB has toCall === 0 and verify BB auto-CHECKs on timeout to FLOP!
    p0.send({ type: 'HOST_START_OR_PAUSE', paused: true });
    const sbActor = hand2State.actingSeat === 0 ? p0 : p1;
    const callMark = p0.mark();
    sbActor.send({
      type: 'GAME_ACTION',
      handId: hand2State.handId!,
      actionSeq: hand2State.actionSeq,
      action: 'CALL',
    });
    // Do NOT send BB action -> BB has toCall === 0 so timeout must auto-CHECK to FLOP!
    const flopState = await p0.waitForState((s) => s.phase === 'FLOP', callMark);
    assert.equal(flopState.communityCards.length, 3);

    // Test explicit HOST_TRANSFER to p1, and auto-transfer back to p0 when p1 disconnects!
    const transferMark = p0.mark();
    p0.send({ type: 'HOST_TRANSFER', targetPlayerId: p1.selfPlayerId! });
    await p0.waitForState((s) => s.hostPlayerId === p1.selfPlayerId, transferMark);

    const autoTransferMark = p0.mark();
    await p1.close();
    await p0.waitForState((s) => s.hostPlayerId === p0.selfPlayerId, autoTransferMark);
  });

  it('preserves strict Zero-Sum SQLite invariant during mid-hand HOST_FORCE_STANDUP and supports ?roomCode= WS query', async () => {
    await startTestServer(0.03);
    const roomCode = await createRoomViaApi({
      smallBlind: 1,
      bigBlind: 2,
      defaultBuyIn: 200,
      turnSeconds: 30,
      requireApproval: false,
    });

    // Connect using ?roomCode= query parameter
    const host = await TestWsClient.connect(`${wsUrl}?roomCode=${roomCode}`);
    openClients.push(host);
    host.send({
      type: 'JOIN_ROOM',
      roomCode,
      nickname: 'Host',
      avatar: DEFAULT_AVATAR,
    });
    await host.waitFor((m) => m.type === 'WELCOME');

    const p1 = await connectAndJoin(roomCode, 'Guest1');
    const p2 = await connectAndJoin(roomCode, 'Guest2');
    const all = [host, p1, p2];

    let m = host.mark();
    host.send({ type: 'HOST_START_OR_PAUSE', paused: true });
    await host.waitForState((s) => s.paused === true, m);

    for (let i = 0; i < 3; i++) {
      const mark = all[i]!.mark();
      all[i]!.send({ type: 'TAKE_SEAT', seatIndex: i, buyInAmount: 200 });
      await all[i]!.waitForState((s) => s.seats[i]?.playerId === all[i]!.selfPlayerId, mark);
    }

    const startMark = host.mark();
    host.send({ type: 'HOST_START_OR_PAUSE', paused: false });
    await host.waitForState((s) => s.phase === 'PREFLOP', startMark);
    host.send({ type: 'HOST_START_OR_PAUSE', paused: true });

    // Force stand-up seat 2 (BB who has already posted 2 chips into the pot!) mid-hand
    const forceMark = host.mark();
    host.send({ type: 'HOST_FORCE_STANDUP', targetPlayerId: p2.selfPlayerId! });
    await host.waitForState((s) => s.seats[2] === null, forceMark);

    // Mid-hand zero-sum check: p2 cashed out 198 unbet chips, 2 committed dead-money chips remain tracked!
    const midLedger = server!.ledgerStore.getLedgerSnapshot(roomCode, true);
    assert.equal(midLedger.isZeroSumValid, true);
    assert.equal(midLedger.totalBuyInSum, 600);
    assert.equal(midLedger.totalAccountedSum, 600);

    // Remaining acting player folds -> hand settles cleanly including p2's 2 dead-money chips!
    const cur = host.latestState!;
    const actor = cur.actingSeat === 0 ? host : p1;
    const endMark = host.mark();
    actor.send({
      type: 'GAME_ACTION',
      handId: cur.handId!,
      actionSeq: cur.actionSeq,
      action: 'FOLD',
    });
    await host.waitFor((msg) => msg.type === 'HAND_RESULT', endMark);

    const postLedger = server!.ledgerStore.getLedgerSnapshot(roomCode, true);
    assert.equal(postLedger.isZeroSumValid, true);
    assert.equal(postLedger.totalBuyInSum, 600);
    assert.equal(postLedger.totalAccountedSum, 600);
    const p2Row = postLedger.players.find((r) => r.playerId === p2.selfPlayerId);
    assert.equal(p2Row?.cashedOut, 198);
    assert.equal(p2Row?.currentStack, 0);
    assert.equal(p2Row?.netProfit, -2);
  });
});
