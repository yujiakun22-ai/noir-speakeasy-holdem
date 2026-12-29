import React from 'react';
import { useGameStore } from '../store/useGameStore';
import { MiniCardBadge } from './cardFormat';

export const HighlightsOverlay: React.FC = () => {
  const roomState = useGameStore((s) => s.roomState);
  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const lastHandResult = useGameStore((s) => s.lastHandResult);

  const showCards = useGameStore((s) => s.showCards);
  const skipFoldWindow = useGameStore((s) => s.skipFoldWindow);
  const requestRabbitHunt = useGameStore((s) => s.requestRabbitHunt);
  const dismissHandResult = useGameStore((s) => s.dismissHandResult);

  if (!roomState) return null;

  const selfSeat = selfPlayerId
    ? roomState.seats.find((s) => s !== null && s.playerId === selfPlayerId) ?? null
    : null;

  const isFoldWinPhase = roomState.phase === 'FOLD_WIN_WINDOW';
  const foldWinnerSeat =
    roomState.winnerSeatOnFold !== undefined && roomState.winnerSeatOnFold !== null
      ? roomState.seats[roomState.winnerSeatOnFold] ?? null
      : null;
  const isLocalFoldWinner = Boolean(
    isFoldWinPhase && selfSeat && foldWinnerSeat && selfSeat.seatIndex === foldWinnerSeat.seatIndex
  );

  // Contenders with live equity during ALLIN_RUNOUT
  const allInContenders =
    roomState.phase === 'ALLIN_RUNOUT'
      ? roomState.seats.filter(
          (s): s is NonNullable<typeof s> =>
            s !== null && s.status !== 'FOLDED' && s.status !== 'IDLE'
        )
      : [];

  const showRabbitButton = Boolean(roomState.canRabbitHunt && roomState.rabbitCards.length === 0);

  return (
    <>
      {/* Dramatic River Sweat Dark-Gold Vignette Overlay */}
      {roomState.riverSweatActive && (
        <div className="pointer-events-none fixed inset-0 z-10 river-sweat-vignette flex items-start justify-center pt-16">
          <div className="rounded-full border border-noir-gold/80 bg-[#1a0d10]/90 px-5 py-1.5 text-xs font-serif tracking-[0.25em] text-noir-goldLight shadow-[0_0_35px_rgba(212,175,55,0.45)] animate-pulse">
            ♥ RIVER SWEAT · 河牌悬念慢翻揭晓中 ♥
          </div>
        </div>
      )}

      {/* Center-Top Floating Highlight Stack (pointer-events-none container, auto on interactive cards) */}
      <div className="pointer-events-none fixed inset-x-0 top-16 z-20 flex flex-col items-center gap-2.5 px-4">
        {/* 1. ALLIN_RUNOUT Live Equity Ticker */}
        {allInContenders.length > 0 && (
          <div className="pointer-events-auto w-full max-w-2xl rounded-xl border border-noir-gold/60 bg-noir-panel/92 px-4 py-2.5 shadow-[0_12px_40px_rgba(0,0,0,0.8)] backdrop-blur-xl">
            <div className="flex items-center justify-between text-[11px] uppercase tracking-widest text-noir-gold mb-2">
              <span>⚡ ALL-IN SHOWDOWN · 实时精确胜率</span>
              <span>
                公共牌 ({roomState.communityCards.length}/5)
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {allInContenders.map((seat) => {
                const pct = seat.equityPct ?? 0;
                return (
                  <div
                    key={seat.seatIndex}
                    className="rounded-lg border border-noir-gold/25 bg-noir-velvet/90 px-3 py-2 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-semibold text-[#f5efe6] truncate">
                          {seat.nickname}
                        </span>
                        <span className="font-mono font-bold text-noir-goldLight">
                          {pct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-black/60 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-[#b88f21] to-noir-goldLight transition-all duration-500"
                          style={{ width: `${Math.max(2, Math.min(100, pct))}%` }}
                        />
                      </div>
                    </div>
                    {seat.holeCards && (
                      <div className="flex items-center gap-1 shrink-0">
                        <MiniCardBadge card={seat.holeCards[0]} size="sm" />
                        <MiniCardBadge card={seat.holeCards[1]} size="sm" />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 2. FOLD_WIN_WINDOW Spotlight Bar (Show Left / Show Right / Show Both / Muck) */}
        {isFoldWinPhase && (
          <div className="pointer-events-auto rounded-2xl border border-noir-gold bg-gradient-to-r from-[#17121c]/95 via-[#211912]/95 to-[#17121c]/95 px-5 py-3 shadow-[0_0_40px_rgba(212,175,55,0.3)] backdrop-blur-xl max-w-3xl w-full">
            {isLocalFoldWinner && selfSeat ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  {selfSeat.holeCards && (
                    <div className="flex items-center gap-1.5">
                      <MiniCardBadge
                        card={selfSeat.holeCards[0]}
                        highlighted={selfSeat.voluntarilyRevealed[0]}
                      />
                      <MiniCardBadge
                        card={selfSeat.holeCards[1]}
                        highlighted={selfSeat.voluntarilyRevealed[1]}
                      />
                    </div>
                  )}
                  <div>
                    <div className="font-serif text-sm font-bold text-noir-goldLight">
                      ✦ 全桌弃牌收池！5 秒高光秀牌窗口
                    </div>
                    <div className="text-[11px] text-[#cfc5b4]">
                      可单亮一张空气牌诛心嘲讽，或直接盖牌进入下一手（亦可直接点击 3D 底牌翻开）
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    disabled={selfSeat.voluntarilyRevealed[0]}
                    onClick={() => showCards([0])}
                    className="rounded-lg border border-noir-gold/60 bg-noir-gold/15 px-3 py-1.5 font-semibold text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg disabled:opacity-40 transition"
                  >
                    {selfSeat.voluntarilyRevealed[0] ? '左牌已亮 ✓' : '亮左牌 Show Left'}
                  </button>
                  <button
                    type="button"
                    disabled={selfSeat.voluntarilyRevealed[1]}
                    onClick={() => showCards([1])}
                    className="rounded-lg border border-noir-gold/60 bg-noir-gold/15 px-3 py-1.5 font-semibold text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg disabled:opacity-40 transition"
                  >
                    {selfSeat.voluntarilyRevealed[1] ? '右牌已亮 ✓' : '亮右牌 Show Right'}
                  </button>
                  <button
                    type="button"
                    disabled={
                      selfSeat.voluntarilyRevealed[0] && selfSeat.voluntarilyRevealed[1]
                    }
                    onClick={() => showCards([0, 1])}
                    className="rounded-lg bg-gradient-to-r from-[#b88f21] to-noir-goldLight px-3 py-1.5 font-bold text-noir-bg hover:brightness-110 disabled:opacity-40 transition"
                  >
                    双牌拍桌 Show Both
                  </button>
                  <button
                    type="button"
                    onClick={skipFoldWindow}
                    className="rounded-lg border border-white/20 bg-black/45 px-3 py-1.5 text-[#d8cfbf] hover:border-white/40 transition"
                  >
                    盖牌下一手 Muck
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="text-noir-goldLight">
                  🎩 <strong>{foldWinnerSeat?.nickname ?? '赢家'}</strong> 迫使全员弃牌收池 ·
                  正在决定是否亮牌展示…
                </div>
                {foldWinnerSeat?.holeCards &&
                  (foldWinnerSeat.voluntarilyRevealed[0] ||
                    foldWinnerSeat.voluntarilyRevealed[1]) && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-noir-gold mr-1">赢家主动亮牌:</span>
                      <MiniCardBadge card={foldWinnerSeat.holeCards[0]} size="sm" />
                      <MiniCardBadge card={foldWinnerSeat.holeCards[1]} size="sm" />
                    </div>
                  )}
              </div>
            )}
          </div>
        )}

        {/* 3. RABBIT_HUNT Trigger Button & Ghost Cards Display */}
        {(showRabbitButton || roomState.rabbitCards.length > 0) && (
          <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-noir-gold/65 bg-[#131018]/90 px-4 py-2 backdrop-blur-md shadow-lg">
            {showRabbitButton && (
              <button
                type="button"
                onClick={requestRabbitHunt}
                className="rounded-lg border border-noir-gold bg-noir-gold/20 px-3.5 py-1.5 text-xs font-semibold text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg transition"
              >
                🐇 猎兔看牌 (Rabbit Hunt)
              </button>
            )}

            {roomState.rabbitCards.length > 0 && (
              <div className="flex items-center gap-2.5">
                <span className="rounded bg-noir-gold/20 border border-noir-gold/50 px-2 py-0.5 text-[11px] font-semibold text-noir-goldLight">
                  🐇 猎兔虚影 · 不计入结算
                </span>
                <div className="flex items-center gap-1.5">
                  {roomState.rabbitCards.map((card, idx) => (
                    <MiniCardBadge key={`${card}-${idx}`} card={card} ghost size="sm" />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 4. Hand Settlement Winner Banner */}
        {lastHandResult && !isLocalFoldWinner && (
          <div className="pointer-events-auto relative rounded-xl border border-noir-gold/45 bg-noir-panel/92 px-4 py-2.5 shadow-xl backdrop-blur-md max-w-2xl w-full text-xs">
            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-serif text-noir-goldLight font-bold">
                  🏆 第 #{lastHandResult.handNumber} 手结算 (总池 {lastHandResult.totalPot})
                </span>
                {lastHandResult.winners.map((w, idx) => (
                  <span
                    key={`${w.playerId}-${w.potIndex}-${idx}`}
                    className="inline-flex items-center gap-1.5 rounded bg-noir-gold/15 border border-noir-gold/30 px-2 py-0.5 text-[#f5efe6]"
                  >
                    <strong>{w.nickname}</strong>
                    <span className="font-mono font-bold text-noir-goldLight">
                      +{w.amountWon}
                    </span>
                    {w.handLabel && (
                      <span className="text-[11px] text-[#cfc5b4]">· {w.handLabel}</span>
                    )}
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={dismissHandResult}
                className="text-[#9e9484] hover:text-white font-mono"
                title="关闭横幅"
              >
                ✕
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
};
