import { create } from 'zustand';
import type {
  AvatarConfig,
  ClientToServerMessage,
  FidgetKind,
  GameActionKind,
  HandSettlementSummary,
  ProjectedRoomState,
  RoomConfig,
  ServerToClientMessage,
  ZeroSumLedgerSnapshot,
} from '@noir-holdem/shared';
import { foleySynth, type FoleyEffect } from '../audio/foleySynth';
import { spatialVoice } from '../audio/spatialVoice';
import {
  createRoomRequest,
  loadRoomPlayerToken,
  loadStoredProfile,
  normalizeRoomCode,
  readRoomCodeFromUrl,
  saveStoredProfile,
  SpeakeasyWsClient,
  writeRoomCodeToUrl,
} from '../net/wsClient';

export type ActiveDrawerTab = 'none' | 'host' | 'ledger' | 'voice';

export interface GameStoreState {
  // === Mandatory Contract State (@scene3d & HUD) ===
  connectionStatus: 'disconnected' | 'connecting' | 'connected';
  selfPlayerId: string | null;
  roomState: ProjectedRoomState | null;
  ledger: ZeroSumLedgerSnapshot | null;
  lastHandResult: HandSettlementSummary | null;
  lastError: string | null;
  peerLooks: Record<number, { y: number; p: number; updatedAt: number }>;
  peerFidgets: Record<number, { kind: FidgetKind; quickTextId?: string; seq: number }>;
  peerVoiceRms: Record<string, number>;
  peerVolumes: Record<string, number>;
  micEnabled: boolean;
  soundMuted: boolean;
  isPeeking: boolean;
  draftBetAmount: number;
  showPerfHud: boolean;
  cameraResetSeq: number;

  // === Lobby & Noir UI State ===
  nickname: string;
  avatar: AvatarConfig;
  targetRoomCode: string;
  isCreatingRoom: boolean;
  activeDrawer: ActiveDrawerTab;

  // === Mandatory Contract Actions (@scene3d & HUD) ===
  setDraftBetAmount: (amount: number) => void;
  sendGameAction: (action: GameActionKind, amount?: number) => void;
  setPeeking: (active: boolean) => void;
  sendLook: (yawDeg: number, pitchDeg: number) => void;
  sendFidget: (kind: FidgetKind, quickTextId?: string) => void;
  showCards: (cardIndices: Array<0 | 1>) => void;
  skipFoldWindow: () => void;
  requestRabbitHunt: () => void;
  takeSeat: (seatIndex: number, buyInAmount?: number, postBigBlindNow?: boolean) => void;
  leaveSeat: () => void;
  requestRebuy: (amount: number) => void;
  setSitOut: (sitOut: boolean) => void;
  hostStartOrPause: (paused: boolean) => void;
  hostResolveBuyIn: (requestId: string, approved: boolean, autoApprovePlayer?: boolean) => void;
  hostUpdateConfig: (cfg: Partial<RoomConfig>) => void;
  hostForceStandup: (targetPlayerId: string) => void;
  triggerCameraReset: () => void;
  togglePerfHud: () => void;
  toggleMic: () => Promise<void>;
  setPeerVolume: (playerId: string, gain: number) => void;
  updateListenerOrientation: (
    pos: [number, number, number],
    forward: [number, number, number],
    up: [number, number, number]
  ) => void;
  playFoley: (effect: FoleyEffect) => void;

  // === Lobby & Noir UI Actions ===
  setNickname: (nickname: string) => void;
  setAvatar: (avatar: AvatarConfig) => void;
  setTargetRoomCode: (code: string) => void;
  setActiveDrawer: (drawer: ActiveDrawerTab) => void;
  toggleSoundMute: () => void;
  clearError: () => void;
  dismissHandResult: () => void;
  createAndJoinRoom: (initialConfig?: Partial<RoomConfig>) => Promise<void>;
  joinRoom: (roomCode: string) => void;
  leaveRoomToLobby: () => void;
  hostTransfer: (targetPlayerId: string) => void;
}

export function computeDraftBetBounds(
  room: ProjectedRoomState | null,
  selfPlayerId: string | null
): { minTotal: number; maxTotal: number; selfCurrentBet: number; selfStack: number } {
  if (!room) {
    return { minTotal: 2, maxTotal: 200, selfCurrentBet: 0, selfStack: 0 };
  }
  const selfSeat = selfPlayerId
    ? room.seats.find((s) => s !== null && s.playerId === selfPlayerId) ?? null
    : null;
  if (!selfSeat) {
    return {
      minTotal: room.config.bigBlind,
      maxTotal: room.config.defaultBuyIn,
      selfCurrentBet: 0,
      selfStack: 0,
    };
  }

  const maxTotal = Math.max(0, selfSeat.currentBet + selfSeat.stack);
  const minCandidate =
    room.currentBet === 0
      ? Math.max(room.config.bigBlind, room.minRaiseTo || room.config.bigBlind)
      : Math.max(room.minRaiseTo, room.currentBet + room.config.bigBlind);
  const minTotal = Math.min(minCandidate, maxTotal);

  return {
    minTotal,
    maxTotal,
    selfCurrentBet: selfSeat.currentBet,
    selfStack: selfSeat.stack,
  };
}

// Look throttling state (15 Hz / 66 ms, > 1.2 deg delta threshold) kept outside Zustand state
// to avoid unnecessary React component re-renders on 60fps mouse camera movement.
let lastSentYawDeg = 0;
let lastSentPitchDeg = 0;
let lastLookSentAtMs = 0;
let trailingLookTimerId: number | null = null;
let pendingQuantizedLook: { yawDeg: number; pitchDeg: number; y: number; p: number } | null = null;
let fidgetSeqCounter = 1;
let riverPulseTimerId: number | null = null;

function resetLookThrottleState(): void {
  lastSentYawDeg = 0;
  lastSentPitchDeg = 0;
  lastLookSentAtMs = 0;
  pendingQuantizedLook = null;
  if (trailingLookTimerId !== null && typeof window !== 'undefined') {
    window.clearTimeout(trailingLookTimerId);
    trailingLookTimerId = null;
  }
}

const initialProfile = loadStoredProfile();
const urlRoomCode = readRoomCodeFromUrl();

let wsClient: SpeakeasyWsClient | null = null;

export const useGameStore = create<GameStoreState>((set, get) => {
  const triggerFoleyIfUnmuted = (effect: FoleyEffect) => {
    if (!get().soundMuted) {
      foleySynth.play(effect);
    }
  };

  const evaluateRoomTransitionFoley = (
    prev: ProjectedRoomState | null,
    next: ProjectedRoomState,
    selfId: string | null
  ) => {
    if (get().soundMuted) return;

    if (!prev || prev.roomCode !== next.roomCode) {
      if (next.handId && next.phase !== 'WAITING') {
        triggerFoleyIfUnmuted('card_deal');
      }
      return;
    }

    // 1. New hand dealt
    if (next.handId && next.handId !== prev.handId) {
      triggerFoleyIfUnmuted('card_deal');
    } else if (
      next.communityCards.length > prev.communityCards.length ||
      next.rabbitCards.length > prev.rabbitCards.length
    ) {
      triggerFoleyIfUnmuted(next.riverSweatActive ? 'card_peek' : 'card_deal');
    }

    // 2. River Sweat heartbeat cue
    if (next.riverSweatActive && !prev.riverSweatActive) {
      triggerFoleyIfUnmuted('river_heartbeat');
      if (typeof window !== 'undefined') {
        if (riverPulseTimerId !== null) window.clearTimeout(riverPulseTimerId);
        riverPulseTimerId = window.setTimeout(() => {
          riverPulseTimerId = null;
          if (get().roomState?.riverSweatActive) {
            triggerFoleyIfUnmuted('river_heartbeat');
          }
        }, 650);
      }
    }

    // 3. Turn alert when action freshly arrives at local player
    if (selfId && next.actingSeat !== null) {
      const selfSeat = next.seats[next.actingSeat];
      if (
        selfSeat &&
        selfSeat.playerId === selfId &&
        (prev.actingSeat !== next.actingSeat ||
          prev.handId !== next.handId ||
          prev.phase !== next.phase)
      ) {
        triggerFoleyIfUnmuted('turn_alert');
      }
    }

    // 4. Showdown or voluntary single/double bluff reveal flip
    let flippedReveal = next.phase === 'SHOWDOWN' && prev.phase !== 'SHOWDOWN';
    if (!flippedReveal) {
      for (let i = 0; i < next.seats.length; i += 1) {
        const sNext = next.seats[i];
        const sPrev = prev.seats[i];
        if (!sNext || !sPrev) continue;
        if (
          (sNext.voluntarilyRevealed[0] && !sPrev.voluntarilyRevealed[0]) ||
          (sNext.voluntarilyRevealed[1] && !sPrev.voluntarilyRevealed[1])
        ) {
          flippedReveal = true;
          break;
        }
      }
    }
    if (flippedReveal) {
      triggerFoleyIfUnmuted('card_flip');
    }

    // 5. Remote players' betting / check / fold sound cues
    if (next.actionSeq !== prev.actionSeq && next.handId === prev.handId) {
      for (let i = 0; i < next.seats.length; i += 1) {
        const sNext = next.seats[i];
        const sPrev = prev.seats[i];
        if (!sNext || !sPrev || sNext.playerId === selfId) continue;

        if (sNext.status === 'FOLDED' && sPrev.status !== 'FOLDED') {
          triggerFoleyIfUnmuted('card_fold');
          break;
        }
        if (sNext.totalCommittedThisHand > sPrev.totalCommittedThisHand) {
          triggerFoleyIfUnmuted('chip_push');
          break;
        }
        if (
          sNext.lastAction?.action === 'CHECK' &&
          prev.actingSeat === sNext.seatIndex &&
          next.actingSeat !== sNext.seatIndex
        ) {
          triggerFoleyIfUnmuted('table_knock');
          break;
        }
      }
    }
  };

  const applyIncomingRoomState = (
    nextRoom: ProjectedRoomState,
    explicitSelfId?: string | null
  ) => {
    const state = get();
    const selfId = explicitSelfId !== undefined ? explicitSelfId : state.selfPlayerId;
    const prevRoom = state.roomState;

    evaluateRoomTransitionFoley(prevRoom, nextRoom, selfId);
    spatialVoice.syncWithRoomState(selfId, nextRoom);

    const bounds = computeDraftBetBounds(nextRoom, selfId);
    const streetOrHandChanged =
      !prevRoom ||
      prevRoom.handId !== nextRoom.handId ||
      prevRoom.phase !== nextRoom.phase ||
      prevRoom.currentBet !== nextRoom.currentBet ||
      prevRoom.minRaiseTo !== nextRoom.minRaiseTo;

    const nextDraftBet = streetOrHandChanged
      ? bounds.minTotal
      : Math.max(0, Math.min(bounds.maxTotal, state.draftBetAmount || bounds.minTotal));

    // Clear stale hand result banner once a new hand deals cards
    const nextLastHandResult =
      prevRoom &&
      nextRoom.handId &&
      nextRoom.handId !== prevRoom.handId &&
      nextRoom.phase !== 'WAITING' &&
      nextRoom.phase !== 'FOLD_WIN_WINDOW'
        ? null
        : state.lastHandResult;

    // Reset local peek flag if no longer holding live hole cards
    const selfSeat = selfId
      ? nextRoom.seats.find((s) => s !== null && s.playerId === selfId) ?? null
      : null;
    const canStillPeek = Boolean(selfSeat && selfSeat.holeCards && nextRoom.phase !== 'WAITING');

    set({
      ...(explicitSelfId !== undefined ? { selfPlayerId: explicitSelfId } : {}),
      roomState: nextRoom,
      draftBetAmount: nextDraftBet,
      lastHandResult: nextLastHandResult,
      ...(canStillPeek ? {} : { isPeeking: false }),
    });
  };

  const handleServerMessage = (msg: ServerToClientMessage) => {
    switch (msg.type) {
      case 'WELCOME': {
        applyIncomingRoomState(msg.state, msg.selfPlayerId);
        set({ lastError: null });
        break;
      }
      case 'ROOM_STATE': {
        applyIncomingRoomState(msg.state);
        break;
      }
      case 'PEER_LOOK': {
        set((s) => ({
          peerLooks: {
            ...s.peerLooks,
            [msg.seatIndex]: {
              y: msg.y,
              p: msg.p,
              updatedAt: Date.now(),
            },
          },
        }));
        break;
      }
      case 'PEER_FIDGET': {
        const kind = msg.kind as FidgetKind;
        fidgetSeqCounter += 1;
        const seq = fidgetSeqCounter;
        set((s) => ({
          peerFidgets: {
            ...s.peerFidgets,
            [msg.seatIndex]: {
              kind,
              ...(msg.quickTextId ? { quickTextId: msg.quickTextId } : {}),
              seq,
            },
          },
        }));
        if (kind === 'CHIP_SHUFFLE') triggerFoleyIfUnmuted('chip_clink');
        else if (kind === 'SIP_DRINK') triggerFoleyIfUnmuted('whiskey_clink');
        else if (kind === 'KNOCK_TABLE') triggerFoleyIfUnmuted('table_knock');
        break;
      }
      case 'HAND_RESULT': {
        triggerFoleyIfUnmuted('chip_push');
        set({ lastHandResult: msg.summary });
        break;
      }
      case 'LEDGER_UPDATED': {
        set({ ledger: msg.ledger });
        break;
      }
      case 'RTC_SIGNAL': {
        void spatialVoice.handleIncomingSignal(msg.fromPlayerId, msg.payload);
        break;
      }
      case 'ACTION_REJECTED': {
        if (!get().roomState) {
          wsClient?.disconnect();
          writeRoomCodeToUrl(null);
        }
        set({ lastError: msg.reason });
        break;
      }
    }
  };

  const ensureClient = (): SpeakeasyWsClient => {
    if (!wsClient) {
      wsClient = new SpeakeasyWsClient({
        onStatusChange: (status) => {
          set({ connectionStatus: status });
          if (status === 'disconnected') {
            spatialVoice.closeAllPeers();
          }
        },
        onMessage: handleServerMessage,
        onTransportError: (reason) => {
          set({ lastError: reason });
        },
      });
    }
    return wsClient;
  };

  spatialVoice.configureCallbacks({
    sendSignal: (toPlayerId, payload) => {
      ensureClient().send({
        type: 'RTC_SIGNAL',
        toPlayerId,
        payload,
      });
    },
    onRmsChange: (rmsMap) => {
      set({ peerVoiceRms: rmsMap });
    },
  });

  // Seamless page-refresh auto-reconnect if URL has ?room=XXXXXX AND a stored playerToken exists
  if (typeof window !== 'undefined' && urlRoomCode) {
    const existingToken = loadRoomPlayerToken(urlRoomCode);
    if (existingToken) {
      window.setTimeout(() => {
        const current = get();
        if (current.connectionStatus === 'disconnected' && !current.roomState) {
          current.joinRoom(urlRoomCode);
        }
      }, 0);
    }
  }

  return {
    connectionStatus: 'disconnected',
    selfPlayerId: null,
    roomState: null,
    ledger: null,
    lastHandResult: null,
    lastError: null,
    peerLooks: {},
    peerFidgets: {},
    peerVoiceRms: {},
    peerVolumes: {},
    micEnabled: false,
    soundMuted: false,
    isPeeking: false,
    draftBetAmount: 4,
    showPerfHud: false,
    cameraResetSeq: 0,

    nickname: initialProfile.nickname,
    avatar: initialProfile.avatar,
    targetRoomCode: urlRoomCode ?? '',
    isCreatingRoom: false,
    activeDrawer: 'none',

    setNickname: (nickname) => {
      const cleaned = nickname.slice(0, 18);
      set({ nickname: cleaned });
      saveStoredProfile(cleaned, get().avatar);
    },

    setAvatar: (avatar) => {
      set({ avatar });
      saveStoredProfile(get().nickname, avatar);
    },

    setTargetRoomCode: (code) => {
      set({ targetRoomCode: normalizeRoomCode(code) });
    },

    setActiveDrawer: (drawer) => {
      set((s) => ({ activeDrawer: s.activeDrawer === drawer ? 'none' : drawer }));
    },

    toggleSoundMute: () => {
      const next = !get().soundMuted;
      spatialVoice.setSoundMuted(next);
      set({ soundMuted: next });
    },

    clearError: () => {
      set({ lastError: null });
    },

    dismissHandResult: () => {
      set({ lastHandResult: null });
    },

    createAndJoinRoom: async (initialConfig) => {
      const { nickname, avatar, isCreatingRoom } = get();
      if (isCreatingRoom) return;
      const trimmedName = nickname.trim() || '神秘庄家';
      set({ isCreatingRoom: true, lastError: null, nickname: trimmedName });
      saveStoredProfile(trimmedName, avatar);

      try {
        const { roomCode } = await createRoomRequest(initialConfig);
        set({ targetRoomCode: roomCode, isCreatingRoom: false });
        writeRoomCodeToUrl(roomCode);
        ensureClient().connect({
          roomCode,
          nickname: trimmedName,
          avatar,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '创建包间失败，请稍后重试';
        set({ isCreatingRoom: false, lastError: msg });
      }
    },

    joinRoom: (roomCode) => {
      const code = normalizeRoomCode(roomCode);
      if (code.length !== 6) {
        set({ lastError: '请输入完整的 6 位私密包间号' });
        return;
      }
      const { nickname, avatar } = get();
      const trimmedName = nickname.trim() || '神秘牌客';
      set({
        nickname: trimmedName,
        targetRoomCode: code,
        lastError: null,
      });
      saveStoredProfile(trimmedName, avatar);
      ensureClient().connect({
        roomCode: code,
        nickname: trimmedName,
        avatar,
      });
    },

    leaveRoomToLobby: () => {
      resetLookThrottleState();
      spatialVoice.disposeAll();
      ensureClient().disconnect();
      writeRoomCodeToUrl(null);
      set({
        connectionStatus: 'disconnected',
        selfPlayerId: null,
        roomState: null,
        ledger: null,
        lastHandResult: null,
        peerLooks: {},
        peerFidgets: {},
        peerVoiceRms: {},
        micEnabled: false,
        isPeeking: false,
        activeDrawer: 'none',
        targetRoomCode: '',
      });
    },

    setDraftBetAmount: (amount) => {
      if (!Number.isFinite(amount)) return;
      const { roomState, selfPlayerId } = get();
      const bounds = computeDraftBetBounds(roomState, selfPlayerId);
      const clamped = Math.max(0, Math.min(bounds.maxTotal, Math.round(amount)));
      set({ draftBetAmount: clamped });
    },

    sendGameAction: (action, amount) => {
      const { roomState } = get();
      if (!roomState || !roomState.handId) return;

      const msg: ClientToServerMessage = {
        type: 'GAME_ACTION',
        handId: roomState.handId,
        actionSeq: roomState.actionSeq,
        action,
        ...(amount !== undefined ? { amount: Math.round(amount) } : {}),
      };
      ensureClient().send(msg);
    },

    setPeeking: (active) => {
      const prev = get().isPeeking;
      if (prev === active) return;
      set({ isPeeking: active });
      if (active) {
        triggerFoleyIfUnmuted('card_peek');
      }
      ensureClient().send({
        type: 'PEEK_STATE',
        active,
      });
    },

    sendLook: (yawDeg, pitchDeg) => {
      if (!Number.isFinite(yawDeg) || !Number.isFinite(pitchDeg)) return;
      if (get().connectionStatus !== 'connected') return;

      const clampedYaw = Math.max(-110, Math.min(110, yawDeg));
      const clampedPitch = Math.max(-45, Math.min(45, pitchDeg));

      const deltaYaw = Math.abs(clampedYaw - lastSentYawDeg);
      const deltaPitch = Math.abs(clampedPitch - lastSentPitchDeg);
      if (deltaYaw <= 1.2 && deltaPitch <= 1.2) {
        return;
      }

      const quantY = Math.max(-127, Math.min(127, Math.round((clampedYaw / 110) * 127)));
      const quantP = Math.max(-127, Math.min(127, Math.round((clampedPitch / 45) * 127)));

      const now = performance.now();
      const elapsed = now - lastLookSentAtMs;

      if (elapsed >= 66) {
        if (trailingLookTimerId !== null && typeof window !== 'undefined') {
          window.clearTimeout(trailingLookTimerId);
          trailingLookTimerId = null;
        }
        pendingQuantizedLook = null;
        lastSentYawDeg = clampedYaw;
        lastSentPitchDeg = clampedPitch;
        lastLookSentAtMs = now;
        ensureClient().send({ type: 'LOOK', y: quantY, p: quantP });
      } else {
        pendingQuantizedLook = {
          yawDeg: clampedYaw,
          pitchDeg: clampedPitch,
          y: quantY,
          p: quantP,
        };
        if (trailingLookTimerId === null && typeof window !== 'undefined') {
          const remaining = Math.max(10, Math.ceil(66 - elapsed));
          trailingLookTimerId = window.setTimeout(() => {
            trailingLookTimerId = null;
            if (!pendingQuantizedLook || get().connectionStatus !== 'connected') return;
            const latest = pendingQuantizedLook;
            pendingQuantizedLook = null;
            if (
              Math.abs(latest.yawDeg - lastSentYawDeg) <= 1.2 &&
              Math.abs(latest.pitchDeg - lastSentPitchDeg) <= 1.2
            ) {
              return;
            }
            lastSentYawDeg = latest.yawDeg;
            lastSentPitchDeg = latest.pitchDeg;
            lastLookSentAtMs = performance.now();
            ensureClient().send({ type: 'LOOK', y: latest.y, p: latest.p });
          }, remaining);
        }
      }
    },

    sendFidget: (kind, quickTextId) => {
      const { roomState, selfPlayerId } = get();
      const selfSeat =
        roomState && selfPlayerId
          ? roomState.seats.find((s) => s !== null && s.playerId === selfPlayerId) ?? null
          : null;

      if (selfSeat) {
        fidgetSeqCounter += 1;
        const seq = fidgetSeqCounter;
        set((s) => ({
          peerFidgets: {
            ...s.peerFidgets,
            [selfSeat.seatIndex]: {
              kind,
              ...(quickTextId ? { quickTextId } : {}),
              seq,
            },
          },
        }));
      }

      if (kind === 'CHIP_SHUFFLE') triggerFoleyIfUnmuted('chip_clink');
      else if (kind === 'SIP_DRINK') triggerFoleyIfUnmuted('whiskey_clink');
      else if (kind === 'KNOCK_TABLE') triggerFoleyIfUnmuted('table_knock');

      ensureClient().send({
        type: 'FIDGET',
        kind,
        ...(quickTextId ? { quickTextId } : {}),
      });
    },

    showCards: (cardIndices) => {
      const { roomState } = get();
      if (!roomState || !roomState.handId || cardIndices.length === 0) return;
      triggerFoleyIfUnmuted('card_flip');
      ensureClient().send({
        type: 'SHOW_CARDS',
        handId: roomState.handId,
        cardIndices,
      });
    },

    skipFoldWindow: () => {
      const { roomState } = get();
      if (!roomState) return;
      ensureClient().send({
        type: 'SKIP_FOLD_WINDOW',
        ...(roomState.handId ? { handId: roomState.handId } : {}),
      });
    },

    requestRabbitHunt: () => {
      const { roomState } = get();
      if (!roomState || !roomState.handId) return;
      triggerFoleyIfUnmuted('card_deal');
      ensureClient().send({
        type: 'RABBIT_HUNT',
        handId: roomState.handId,
      });
    },

    takeSeat: (seatIndex, buyInAmount, postBigBlindNow) => {
      const { roomState } = get();
      const fallbackBuyIn = roomState?.config.defaultBuyIn ?? 200;
      const resolvedAmount = Math.max(1, Math.round(buyInAmount ?? fallbackBuyIn));
      ensureClient().send({
        type: 'TAKE_SEAT',
        seatIndex,
        buyInAmount: resolvedAmount,
        ...(postBigBlindNow !== undefined ? { postBigBlindNow } : {}),
      });
    },

    leaveSeat: () => {
      set({ isPeeking: false });
      ensureClient().send({ type: 'LEAVE_SEAT' });
    },

    requestRebuy: (amount) => {
      const clean = Math.max(1, Math.round(amount));
      ensureClient().send({
        type: 'REQUEST_REBUY',
        amount: clean,
      });
    },

    setSitOut: (sitOut) => {
      ensureClient().send({
        type: 'SET_SIT_OUT',
        sitOut,
      });
    },

    hostStartOrPause: (paused) => {
      ensureClient().send({
        type: 'HOST_START_OR_PAUSE',
        paused,
      });
    },

    hostResolveBuyIn: (requestId, approved, autoApprovePlayer) => {
      ensureClient().send({
        type: 'HOST_RESOLVE_BUYIN',
        requestId,
        approved,
        ...(autoApprovePlayer !== undefined ? { autoApprovePlayer } : {}),
      });
    },

    hostUpdateConfig: (cfg) => {
      const { roomState } = get();
      const base: RoomConfig = roomState?.nextHandConfig ??
        roomState?.config ?? {
          smallBlind: 1,
          bigBlind: 2,
          defaultBuyIn: 200,
          turnSeconds: 25,
          allowRabbitHunt: true,
          requireApproval: true,
        };

      const merged: RoomConfig = {
        smallBlind: Math.max(1, Math.round(cfg.smallBlind ?? base.smallBlind)),
        bigBlind: Math.max(2, Math.round(cfg.bigBlind ?? base.bigBlind)),
        defaultBuyIn: Math.max(10, Math.round(cfg.defaultBuyIn ?? base.defaultBuyIn)),
        turnSeconds: Math.max(8, Math.round(cfg.turnSeconds ?? base.turnSeconds)),
        allowRabbitHunt: cfg.allowRabbitHunt ?? base.allowRabbitHunt,
        requireApproval: cfg.requireApproval ?? base.requireApproval,
      };

      ensureClient().send({
        type: 'HOST_UPDATE_CONFIG',
        smallBlind: merged.smallBlind,
        bigBlind: merged.bigBlind,
        defaultBuyIn: merged.defaultBuyIn,
        turnSeconds: merged.turnSeconds,
        allowRabbitHunt: merged.allowRabbitHunt,
        requireApproval: merged.requireApproval,
      });
    },

    hostForceStandup: (targetPlayerId) => {
      ensureClient().send({
        type: 'HOST_FORCE_STANDUP',
        targetPlayerId,
      });
    },

    hostTransfer: (targetPlayerId) => {
      ensureClient().send({
        type: 'HOST_TRANSFER',
        targetPlayerId,
      });
    },

    triggerCameraReset: () => {
      resetLookThrottleState();
      ensureClient().send({ type: 'LOOK', y: 0, p: 0 });
      set((s) => ({ cameraResetSeq: s.cameraResetSeq + 1 }));
    },

    togglePerfHud: () => {
      set((s) => ({ showPerfHud: !s.showPerfHud }));
    },

    toggleMic: async () => {
      const result = await spatialVoice.toggleMic();
      set({
        micEnabled: result.enabled,
        ...(result.error ? { lastError: result.error } : {}),
      });
    },

    setPeerVolume: (playerId, gain) => {
      const clamped = Math.max(0, Math.min(2, gain));
      spatialVoice.setPeerVolume(playerId, clamped);
      set((s) => ({
        peerVolumes: {
          ...s.peerVolumes,
          [playerId]: clamped,
        },
      }));
    },

    updateListenerOrientation: (pos, forward, up) => {
      spatialVoice.updateListenerOrientation(pos, forward, up);
    },

    playFoley: (effect) => {
      triggerFoleyIfUnmuted(effect);
    },
  };
});
