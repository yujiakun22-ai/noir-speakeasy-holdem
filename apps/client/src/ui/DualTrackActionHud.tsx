import React, { useCallback, useEffect, useState } from 'react';
import type { FidgetKind } from '@noir-holdem/shared';
import { computeDraftBetBounds, useGameStore } from '../store/useGameStore';
import { MiniCardBadge } from './cardFormat';

function isTextInputFocused(): boolean {
  if (typeof document === 'undefined') return false;
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    const inputType = (el as HTMLInputElement).type?.toLowerCase();
    // Allow global hotkeys even if the range slider itself has focus
    if (tag === 'input' && inputType === 'range') return false;
    return true;
  }
  return (el as HTMLElement).isContentEditable === true;
}

const FIDGET_BUTTONS: Array<{ kind: FidgetKind; label: string; icon: string }> = [
  { kind: 'CHIP_SHUFFLE', label: '切筹码', icon: '🪙' },
  { kind: 'SIP_DRINK', label: '抿威士忌', icon: '🥃' },
  { kind: 'KNOCK_TABLE', label: '敲桌催牌', icon: '👊' },
  { kind: 'SHRUG', label: '摊手', icon: '🤷' },
];

const BANTER_OPTIONS: Array<{ id: string; text: string }> = [
  { id: 'nice_hand', text: '好牌，敬一杯 (Nice hand)' },
  { id: 'bluffing', text: '闻到诈唬味了 (Bluff?)' },
  { id: 'hurry', text: '时间在走，伙计 (Clock)' },
  { id: 'cheers', text: '敬这池酒 (Cheers)' },
  { id: 'unlucky', text: '今夜发牌真冷 (Cold deck)' },
];

export const DualTrackActionHud: React.FC = () => {
  const roomState = useGameStore((s) => s.roomState);
  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const isPeeking = useGameStore((s) => s.isPeeking);
  const draftBetAmount = useGameStore((s) => s.draftBetAmount);
  const lastError = useGameStore((s) => s.lastError);

  const setDraftBetAmount = useGameStore((s) => s.setDraftBetAmount);
  const sendGameAction = useGameStore((s) => s.sendGameAction);
  const setPeeking = useGameStore((s) => s.setPeeking);
  const sendFidget = useGameStore((s) => s.sendFidget);
  const togglePerfHud = useGameStore((s) => s.togglePerfHud);
  const triggerCameraReset = useGameStore((s) => s.triggerCameraReset);
  const clearError = useGameStore((s) => s.clearError);
  const playFoley = useGameStore((s) => s.playFoley);

  const [confirmFreeFold, setConfirmFreeFold] = useState(false);
  const [showBanterMenu, setShowBanterMenu] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const selfSeat =
    roomState && selfPlayerId
      ? roomState.seats.find((s) => s !== null && s.playerId === selfPlayerId) ?? null
      : null;

  const isMyTurn = Boolean(
    roomState &&
      selfSeat &&
      roomState.actingSeat === selfSeat.seatIndex &&
      (roomState.phase === 'PREFLOP' ||
        roomState.phase === 'FLOP' ||
        roomState.phase === 'TURN' ||
        roomState.phase === 'RIVER')
  );

  const toCall = roomState && isMyTurn ? Math.max(0, roomState.toCallForActing) : 0;
  const callChips = selfSeat ? Math.min(toCall, selfSeat.stack) : 0;

  const bounds = computeDraftBetBounds(roomState, selfPlayerId);
  const canRaiseOrBet = Boolean(
    isMyTurn &&
      roomState &&
      selfSeat &&
      selfSeat.stack > toCall &&
      (roomState.currentBet === 0 || roomState.canActingRaise)
  );

  const sliderValue = Math.max(
    bounds.minTotal,
    Math.min(bounds.maxTotal, draftBetAmount || bounds.minTotal)
  );

  // Reset 2-step free-check fold confirmation whenever turn/action changes
  useEffect(() => {
    setConfirmFreeFold(false);
  }, [roomState?.handId, roomState?.phase, roomState?.actionSeq, isMyTurn]);

  // Smooth turn timer ticker when turnDeadlineMs is active
  useEffect(() => {
    if (!roomState?.turnDeadlineMs) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [roomState?.turnDeadlineMs]);

  const executeFold = useCallback(() => {
    if (!isMyTurn) return;
    if (toCall === 0 && !confirmFreeFold) {
      playFoley('chip_clink');
      setConfirmFreeFold(true);
      return;
    }
    setConfirmFreeFold(false);
    playFoley('card_fold');
    sendGameAction('FOLD');
  }, [isMyTurn, toCall, confirmFreeFold, playFoley, sendGameAction]);

  const executeCheckOrCall = useCallback(() => {
    if (!isMyTurn || !selfSeat) return;
    setConfirmFreeFold(false);
    if (toCall === 0) {
      playFoley('table_knock');
      sendGameAction('CHECK');
    } else if (toCall >= selfSeat.stack) {
      playFoley('chip_push');
      sendGameAction('ALL_IN');
    } else {
      playFoley('chip_push');
      sendGameAction('CALL');
    }
  }, [isMyTurn, selfSeat, toCall, playFoley, sendGameAction]);

  const executeBetOrRaise = useCallback(() => {
    if (!canRaiseOrBet || !roomState) return;
    setConfirmFreeFold(false);
    playFoley('chip_push');
    if (sliderValue >= bounds.maxTotal) {
      sendGameAction('ALL_IN');
    } else if (roomState.currentBet === 0) {
      sendGameAction('BET', sliderValue);
    } else {
      sendGameAction('RAISE', sliderValue);
    }
  }, [canRaiseOrBet, roomState, sliderValue, bounds.maxTotal, playFoley, sendGameAction]);

  // Global keyboard bindings: Space (hold peek), F, C, R, F3, Tab
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F3') {
        e.preventDefault();
        togglePerfHud();
        return;
      }

      if (isTextInputFocused()) return;

      if (e.key === 'Tab') {
        e.preventDefault();
        triggerCameraReset();
        return;
      }

      if (e.code === 'Space') {
        if (selfSeat && selfSeat.holeCards) {
          e.preventDefault();
          if (!e.repeat) {
            setPeeking(true);
          }
        }
        return;
      }

      if (e.repeat) return;
      const lower = e.key.toLowerCase();
      if (lower === 'f') {
        executeFold();
      } else if (lower === 'c') {
        executeCheckOrCall();
      } else if (lower === 'r') {
        executeBetOrRaise();
      } else if (e.key === 'Escape' && confirmFreeFold) {
        setConfirmFreeFold(false);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setPeeking(false);
      }
    };

    const onWindowBlur = () => {
      setPeeking(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [
    selfSeat,
    confirmFreeFold,
    togglePerfHud,
    triggerCameraReset,
    setPeeking,
    executeFold,
    executeCheckOrCall,
    executeBetOrRaise,
  ]);

  if (!roomState) return null;

  // Calculate pot-fraction presets accurately
  const collectedPot = roomState.pots.reduce((acc, p) => acc + p.amount, 0);
  const streetBetsSum = roomState.seats.reduce((acc, s) => acc + (s ? s.currentBet : 0), 0);
  // Avoid double-counting if server pots already fold in current street bets
  const livePotBeforeCall = Math.max(collectedPot, collectedPot + streetBetsSum);
  const potAfterCall = livePotBeforeCall + toCall;

  const computePotPreset = (fraction: number): number => {
    const rawTarget = roomState.currentBet + Math.round(potAfterCall * fraction);
    return Math.max(bounds.minTotal, Math.min(bounds.maxTotal, rawTarget));
  };

  const remainingSec =
    roomState.turnDeadlineMs !== null
      ? Math.max(0, Math.ceil((roomState.turnDeadlineMs - nowMs) / 1000))
      : null;

  const actingPlayer =
    roomState.actingSeat !== null ? roomState.seats[roomState.actingSeat] : null;

  return (
    <div className="pointer-events-none relative z-20 w-full px-3 pb-3 flex flex-col items-center gap-2">
      {/* Transient Action Rejected / Toast Error Pill */}
      {lastError && (
        <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-red-400/60 bg-red-950/90 px-3.5 py-1.5 text-xs text-red-100 shadow-lg backdrop-blur-md">
          <span>⚠ {lastError}</span>
          <button
            type="button"
            onClick={clearError}
            className="text-red-300 hover:text-white font-mono"
          >
            ✕
          </button>
        </div>
      )}

      {/* 2-Step Free-Check Fold Protection Confirmation Pill */}
      {confirmFreeFold && isMyTurn && toCall === 0 && (
        <div className="pointer-events-auto flex flex-wrap items-center gap-2.5 rounded-xl border border-amber-400/80 bg-[#1a130e]/95 px-4 py-2 text-xs text-amber-100 shadow-[0_10px_30px_rgba(0,0,0,0.85)] backdrop-blur-xl">
          <span className="font-semibold text-amber-300">
            ⚠ 当前可免费过牌 (Check)，确定要直接弃牌吗？
          </span>
          <button
            type="button"
            onClick={() => {
              setConfirmFreeFold(false);
              playFoley('card_fold');
              sendGameAction('FOLD');
            }}
            className="rounded-lg border border-red-400/70 bg-red-900/60 px-3 py-1 font-semibold text-red-100 hover:bg-red-700 transition"
          >
            确认弃牌 [F]
          </button>
          <button
            type="button"
            onClick={executeCheckOrCall}
            className="rounded-lg border border-emerald-400/70 bg-emerald-900/60 px-3 py-1 font-semibold text-emerald-100 hover:bg-emerald-700 transition"
          >
            改为免费过牌 [C]
          </button>
          <button
            type="button"
            onClick={() => setConfirmFreeFold(false)}
            className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1 text-[#cfc5b4] hover:text-white"
          >
            取消
          </button>
        </div>
      )}

      {/* Main Frosted Black-Gold Bottom Action Bar */}
      {selfSeat ? (
        <div
          className={`pointer-events-auto w-full max-w-6xl rounded-2xl border px-3.5 py-2.5 backdrop-blur-xl shadow-[0_14px_45px_rgba(0,0,0,0.82)] transition ${
            isMyTurn
              ? 'border-noir-gold bg-noir-panel/92 shadow-[0_0_28px_rgba(212,175,55,0.25)]'
              : 'border-noir-gold/30 bg-noir-panel/82'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Left: Hold-to-Peek + Live Hole Card Glance + Turn Status */}
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={!selfSeat.holeCards}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setPeeking(true);
                }}
                onPointerUp={() => setPeeking(false)}
                onPointerCancel={() => setPeeking(false)}
                onLostPointerCapture={() => setPeeking(false)}
                className={`select-none rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                  isPeeking
                    ? 'border-noir-gold bg-noir-gold text-noir-bg shadow-[0_0_18px_rgba(212,175,55,0.5)]'
                    : 'border-noir-gold/45 bg-noir-velvet text-noir-goldLight hover:border-noir-gold'
                } disabled:opacity-35 disabled:pointer-events-none`}
                title="按住掀角偷瞄底牌 (对手可见你低头护牌动作，绝不可见牌面)"
              >
                {isPeeking ? '👁 正在眯牌…' : '👁 按住看牌 [Space]'}
              </button>

              {/* Show hole card rank badges ONLY while peeking or during all-in/showdown */}
              {selfSeat.holeCards && (
                <div className="flex items-center gap-1">
                  <MiniCardBadge
                    card={
                      isPeeking ||
                      roomState.phase === 'ALLIN_RUNOUT' ||
                      roomState.phase === 'SHOWDOWN' ||
                      selfSeat.voluntarilyRevealed[0]
                        ? selfSeat.holeCards[0]
                        : 'HIDDEN'
                    }
                    size="sm"
                  />
                  <MiniCardBadge
                    card={
                      isPeeking ||
                      roomState.phase === 'ALLIN_RUNOUT' ||
                      roomState.phase === 'SHOWDOWN' ||
                      selfSeat.voluntarilyRevealed[1]
                        ? selfSeat.holeCards[1]
                        : 'HIDDEN'
                    }
                    size="sm"
                  />
                </div>
              )}

              {/* Turn Timer / Acting Indicator */}
              <div className="hidden sm:flex flex-col text-[11px] leading-tight pl-1">
                {isMyTurn ? (
                  <span className="font-semibold text-noir-goldLight animate-pulse">
                    ✦ 轮到你行动 {remainingSec !== null ? `(${remainingSec}s)` : ''}
                  </span>
                ) : actingPlayer ? (
                  <span className="text-[#b8ad9b]">
                    等待 {actingPlayer.nickname} 思考{' '}
                    {remainingSec !== null ? `(${remainingSec}s)` : ''}
                  </span>
                ) : (
                  <span className="text-[#9e9382]">
                    {roomState.phase === 'WAITING'
                      ? '等待至少 2 位有效筹码牌客发牌'
                      : '牌局结算演进中'}
                  </span>
                )}
                <span className="text-[10px] text-[#8d8373] font-mono">
                  已投 {selfSeat.currentBet} · 余码 {selfSeat.stack}
                </span>
              </div>
            </div>

            {/* Center: Betting Actions + Presets + Slider */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Fold */}
              <button
                type="button"
                disabled={!isMyTurn}
                onClick={executeFold}
                className="rounded-xl border border-red-400/45 bg-red-950/45 px-3.5 py-2 text-xs font-semibold text-red-200 hover:border-red-400 hover:bg-red-900/60 disabled:opacity-30 disabled:pointer-events-none transition"
              >
                弃牌 Fold [F]
              </button>

              {/* Check / Call */}
              <button
                type="button"
                disabled={!isMyTurn}
                onClick={executeCheckOrCall}
                className="rounded-xl border border-emerald-400/50 bg-emerald-950/50 px-4 py-2 text-xs font-semibold text-emerald-200 hover:border-emerald-300 hover:bg-emerald-800/60 disabled:opacity-30 disabled:pointer-events-none transition"
              >
                {toCall === 0
                  ? '过牌 Check [C]'
                  : toCall >= selfSeat.stack
                    ? `全下跟注 ${selfSeat.stack} [C]`
                    : `跟注 Call ${callChips} [C]`}
              </button>

              {/* Sizing Presets + Slider + Bet/Raise */}
              <div
                className={`flex flex-wrap items-center gap-1.5 rounded-xl border border-noir-gold/25 bg-black/40 px-2.5 py-1.5 ${
                  canRaiseOrBet ? '' : 'opacity-35 pointer-events-none'
                }`}
              >
                {[
                  { label: '1/3池', val: computePotPreset(1 / 3) },
                  { label: '1/2池', val: computePotPreset(0.5) },
                  { label: '满池', val: computePotPreset(1) },
                  { label: 'All-in', val: bounds.maxTotal },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    disabled={!canRaiseOrBet}
                    onClick={() => {
                      playFoley('chip_clink');
                      setDraftBetAmount(preset.val);
                    }}
                    className={`rounded-md border px-2 py-1 text-[11px] font-mono transition ${
                      sliderValue === preset.val
                        ? 'border-noir-gold bg-noir-gold/25 text-noir-goldLight font-semibold'
                        : 'border-white/10 bg-noir-velvet text-[#cfc5b4] hover:border-noir-gold/50'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}

                <input
                  type="range"
                  min={bounds.minTotal}
                  max={Math.max(bounds.minTotal, bounds.maxTotal)}
                  step={Math.max(1, roomState.config.smallBlind)}
                  value={sliderValue}
                  disabled={!canRaiseOrBet}
                  onChange={(e) => {
                    setDraftBetAmount(Number(e.target.value));
                  }}
                  className="w-24 sm:w-28 accent-[#d4af37] cursor-pointer"
                />

                <button
                  type="button"
                  disabled={!canRaiseOrBet}
                  onClick={executeBetOrRaise}
                  className="rounded-lg bg-gradient-to-r from-[#b88f21] via-noir-gold to-[#e6c45c] px-3.5 py-1.5 text-xs font-bold text-noir-bg shadow hover:brightness-110 transition font-mono"
                >
                  {sliderValue >= bounds.maxTotal
                    ? `All-in ${bounds.maxTotal} [R]`
                    : roomState.currentBet === 0
                      ? `下注 ${sliderValue} [R]`
                      : `加注至 ${sliderValue} [R]`}
                </button>
              </div>
            </div>

            {/* Right: Fidget & Banter Strip */}
            <div className="relative flex items-center gap-1">
              {FIDGET_BUTTONS.map((f) => (
                <button
                  key={f.kind}
                  type="button"
                  onClick={() => sendFidget(f.kind)}
                  className="rounded-lg border border-white/10 bg-black/35 px-2 py-1.5 text-xs text-[#cfc5b4] hover:border-noir-gold/50 hover:text-noir-goldLight transition"
                  title={f.label}
                >
                  <span className="mr-0.5">{f.icon}</span>
                  <span className="hidden xl:inline text-[11px]">{f.label}</span>
                </button>
              ))}

              <button
                type="button"
                onClick={() => setShowBanterMenu((v) => !v)}
                className="rounded-lg border border-noir-gold/30 bg-noir-velvet px-2 py-1.5 text-[11px] text-noir-goldLight hover:border-noir-gold transition"
                title="发送牌桌暗语"
              >
                💬
              </button>

              {showBanterMenu && (
                <div className="absolute bottom-full right-0 mb-2 w-44 rounded-xl border border-noir-gold/50 bg-noir-panel/98 p-2 shadow-2xl backdrop-blur-xl z-40 space-y-1">
                  {BANTER_OPTIONS.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        sendFidget('SIP_DRINK', b.id);
                        setShowBanterMenu(false);
                      }}
                      className="w-full text-left rounded-lg px-2.5 py-1.5 text-xs text-[#e5dccb] hover:bg-noir-gold/20 hover:text-noir-goldLight transition"
                    >
                      “{b.text}”
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        /* Unseated Spectator Minimal Bottom Hint Strip */
        <div className="pointer-events-auto rounded-full border border-noir-gold/30 bg-noir-panel/80 px-4 py-1.5 text-xs text-[#cfc5b4] backdrop-blur-md">
          🍸 当前位于后排吧台旁观席 · 按住右键环顾牌桌 · 直接点击 3D 空座位铭牌或顶部「选座带入」即可上桌
        </div>
      )}
    </div>
  );
};
