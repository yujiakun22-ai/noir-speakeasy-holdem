import React, { useState } from 'react';
import type { RoomPhase } from '@noir-holdem/shared';
import { buildInviteUrl } from '../net/wsClient';
import { useGameStore } from '../store/useGameStore';

const PHASE_LABELS: Record<RoomPhase, string> = {
  WAITING: '等待发牌',
  PREFLOP: '翻牌前 Preflop',
  FLOP: '翻牌圈 Flop',
  TURN: '转牌圈 Turn',
  RIVER: '河牌圈 River',
  ALLIN_RUNOUT: 'All-in 跑马',
  SHOWDOWN: '摊牌比牌',
  FOLD_WIN_WINDOW: '收池秀牌窗',
};

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return true;
  } catch {
    return false;
  }
}

export const TopBar: React.FC = () => {
  const roomState = useGameStore((s) => s.roomState);
  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const connectionStatus = useGameStore((s) => s.connectionStatus);
  const micEnabled = useGameStore((s) => s.micEnabled);
  const soundMuted = useGameStore((s) => s.soundMuted);
  const showPerfHud = useGameStore((s) => s.showPerfHud);
  const activeDrawer = useGameStore((s) => s.activeDrawer);
  const peerVoiceRms = useGameStore((s) => s.peerVoiceRms);

  const takeSeat = useGameStore((s) => s.takeSeat);
  const leaveSeat = useGameStore((s) => s.leaveSeat);
  const requestRebuy = useGameStore((s) => s.requestRebuy);
  const setSitOut = useGameStore((s) => s.setSitOut);
  const toggleMic = useGameStore((s) => s.toggleMic);
  const toggleSoundMute = useGameStore((s) => s.toggleSoundMute);
  const togglePerfHud = useGameStore((s) => s.togglePerfHud);
  const setActiveDrawer = useGameStore((s) => s.setActiveDrawer);
  const leaveRoomToLobby = useGameStore((s) => s.leaveRoomToLobby);
  const triggerCameraReset = useGameStore((s) => s.triggerCameraReset);
  const playFoley = useGameStore((s) => s.playFoley);

  const [copiedInvite, setCopiedInvite] = useState(false);
  const [showRebuyMenu, setShowRebuyMenu] = useState(false);
  const [showSeatMenu, setShowSeatMenu] = useState(false);
  const [showGestureHelp, setShowGestureHelp] = useState(false);
  const [rebuyInput, setRebuyInput] = useState<number>(200);
  const [buyInInput, setBuyInInput] = useState<number>(200);
  const [postBBNow, setPostBBNow] = useState(true);

  if (!roomState) return null;

  const selfSeat = selfPlayerId
    ? roomState.seats.find((s) => s !== null && s.playerId === selfPlayerId) ?? null
    : null;
  const isHost = selfPlayerId !== null && roomState.hostPlayerId === selfPlayerId;
  const pendingCount = roomState.pendingApprovals.length;
  const selfRms = selfPlayerId ? (peerVoiceRms[selfPlayerId] ?? 0) : 0;
  const isSpeaking = micEnabled && selfRms > 0.04;

  const totalPot =
    roomState.pots.reduce((acc, p) => acc + p.amount, 0) +
    roomState.seats.reduce((acc, s) => acc + (s ? s.currentBet : 0), 0);

  const handleCopyInvite = async () => {
    playFoley('chip_clink');
    const url = buildInviteUrl(roomState.roomCode);
    const ok = await copyTextSafe(url);
    if (ok) {
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 2000);
    }
  };

  const openSeats: number[] = [];
  for (let i = 0; i < 8; i += 1) {
    if (!roomState.seats[i]) openSeats.push(i);
  }

  return (
    <header className="pointer-events-auto relative z-30 w-full px-3 pt-2.5">
      <div className="mx-auto flex flex-wrap items-center justify-between gap-2 rounded-xl border border-noir-gold/35 bg-noir-panel/90 px-3.5 py-2 shadow-[0_10px_35px_rgba(0,0,0,0.7)] backdrop-blur-md text-xs">
        {/* Left: Exit + Room Code + Copy Invite + Blinds & Hand Info */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={leaveRoomToLobby}
            className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1.5 text-[#bfb5a3] hover:border-red-400/60 hover:text-red-200 transition"
            title="退出包间返回大厅"
          >
            ← 大厅
          </button>

          <div className="flex items-center rounded-lg border border-noir-gold/45 bg-noir-velvet px-2.5 py-1">
            <span className="text-[11px] text-[#b4a894] mr-1.5">包间</span>
            <span className="font-mono text-sm font-bold tracking-widest text-noir-goldLight">
              #{roomState.roomCode}
            </span>
            <button
              type="button"
              onClick={() => void handleCopyInvite()}
              className="ml-2 rounded bg-noir-gold/20 border border-noir-gold/50 px-2 py-0.5 text-[11px] text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg transition"
            >
              {copiedInvite ? '已复制链接 ✓' : '复制邀请链接'}
            </button>
          </div>

          <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/35 px-3 py-1.5 text-[#d9d0c0]">
            <span className="font-mono text-noir-goldLight font-semibold">
              盲注 {roomState.config.smallBlind}/{roomState.config.bigBlind}
            </span>
            <span className="text-white/25">|</span>
            <span>第 #{roomState.handNumber} 手</span>
            <span className="text-white/25">|</span>
            <span className="text-noir-gold">{PHASE_LABELS[roomState.phase]}</span>
            {totalPot > 0 && (
              <>
                <span className="text-white/25">|</span>
                <span className="font-mono text-emerald-300 font-semibold">底池 {totalPot}</span>
              </>
            )}
            {roomState.paused && (
              <span className="ml-1 rounded bg-amber-500/20 border border-amber-400/50 px-1.5 py-0.5 text-[10px] text-amber-200">
                下局暂停
              </span>
            )}
            {connectionStatus !== 'connected' && (
              <span className="ml-1 rounded bg-red-500/25 border border-red-400/50 px-1.5 py-0.5 text-[10px] text-red-200 animate-pulse">
                重连中…
              </span>
            )}
          </div>
        </div>

        {/* Center: Spectator Rail Badge / Seated Stack + Rebuy + Stand-up */}
        <div className="relative flex items-center gap-2">
          {!selfSeat ? (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-noir-gold/40 bg-noir-gold/10 px-3 py-1.5 text-noir-goldLight">
                <span>🍸 吧台旁观席</span>
                <span className="hidden xl:inline text-[11px] text-[#bfb5a4]">
                  (可直接点击 3D 桌面空位入座)
                </span>
              </span>

              {openSeats.length > 0 && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      playFoley('chip_clink');
                      setBuyInInput(roomState.config.defaultBuyIn);
                      setShowSeatMenu((v) => !v);
                    }}
                    className="rounded-lg border border-noir-gold bg-noir-gold/25 px-3 py-1.5 font-semibold text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg transition"
                  >
                    选座带入 ({openSeats.length} 空位)
                  </button>

                  {showSeatMenu && (
                    <div className="absolute right-0 mt-2 w-72 rounded-xl border border-noir-gold/50 bg-noir-panel/98 p-3.5 shadow-2xl backdrop-blur-xl z-40">
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-serif text-sm text-noir-goldLight">
                          选择席位并申请带入
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowSeatMenu(false)}
                          className="text-[#9e9484] hover:text-white"
                        >
                          ✕
                        </button>
                      </div>

                      <div className="mb-2.5">
                        <label className="block text-[11px] text-[#b9ae9c] mb-1">
                          带入筹码额 (默认 {roomState.config.defaultBuyIn})
                        </label>
                        <input
                          type="number"
                          min={roomState.config.bigBlind * 10}
                          step={roomState.config.bigBlind * 5}
                          value={buyInInput}
                          onChange={(e) => setBuyInInput(Math.max(1, Number(e.target.value)))}
                          className="w-full rounded border border-noir-gold/40 bg-noir-bg px-2.5 py-1.5 font-mono text-noir-goldLight focus:outline-none"
                        />
                      </div>

                      {roomState.phase !== 'WAITING' && (
                        <label className="flex items-center gap-2 text-[11px] text-[#cfc5b4] mb-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={postBBNow}
                            onChange={(e) => setPostBBNow(e.target.checked)}
                            className="accent-[#d4af37]"
                          />
                          <span>下局立即补交 1 BB 入局 (否则等自然大盲)</span>
                        </label>
                      )}

                      <div className="grid grid-cols-4 gap-1.5">
                        {openSeats.map((idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => {
                              playFoley('chip_push');
                              takeSeat(idx, buyInInput, postBBNow);
                              setShowSeatMenu(false);
                            }}
                            className="rounded border border-noir-gold/45 bg-noir-velvet py-1.5 font-mono text-xs text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg transition"
                          >
                            #{idx + 1} 座
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <div className="rounded-lg border border-noir-gold/35 bg-black/45 px-2.5 py-1.5 flex items-center gap-2">
                <span className="text-[#b8ad9b]">#{selfSeat.seatIndex + 1} 座</span>
                <span className="font-mono font-bold text-noir-goldLight">
                  筹码 {selfSeat.stack}
                </span>
                {selfSeat.pendingRebuy > 0 && (
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    +待补 {selfSeat.pendingRebuy}
                  </span>
                )}
              </div>

              {/* Rebuy Popover */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    playFoley('chip_clink');
                    setRebuyInput(roomState.config.defaultBuyIn);
                    setShowRebuyMenu((v) => !v);
                  }}
                  className="rounded-lg border border-noir-gold/40 bg-noir-velvet px-2.5 py-1.5 text-noir-goldLight hover:border-noir-gold hover:bg-noir-gold/20 transition"
                >
                  + 补码
                </button>

                {showRebuyMenu && (
                  <div className="absolute right-0 mt-2 w-60 rounded-xl border border-noir-gold/50 bg-noir-panel/98 p-3 shadow-2xl backdrop-blur-xl z-40">
                    <div className="text-xs font-serif text-noir-goldLight mb-2">
                      申请补充筹码 (下局生效)
                    </div>
                    <div className="flex gap-1.5 mb-2">
                      {[
                        roomState.config.defaultBuyIn / 2,
                        roomState.config.defaultBuyIn,
                        roomState.config.defaultBuyIn * 2,
                      ].map((amt) => {
                        const rounded = Math.max(roomState.config.bigBlind, Math.round(amt));
                        return (
                          <button
                            key={rounded}
                            type="button"
                            onClick={() => setRebuyInput(rounded)}
                            className="flex-1 rounded border border-noir-gold/30 bg-black/40 py-1 font-mono text-[11px] text-noir-goldLight hover:border-noir-gold"
                          >
                            +{rounded}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="number"
                        min={1}
                        value={rebuyInput}
                        onChange={(e) => setRebuyInput(Math.max(1, Number(e.target.value)))}
                        className="w-full rounded border border-noir-gold/40 bg-noir-bg px-2 py-1 font-mono text-noir-goldLight focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          playFoley('chip_push');
                          requestRebuy(rebuyInput);
                          setShowRebuyMenu(false);
                        }}
                        className="shrink-0 rounded bg-noir-gold px-3 py-1 font-semibold text-noir-bg hover:brightness-110"
                      >
                        提交
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => setSitOut(!selfSeat.sitOut)}
                className={`rounded-lg border px-2.5 py-1.5 transition ${
                  selfSeat.sitOut
                    ? 'border-amber-400 bg-amber-500/25 text-amber-200 font-semibold'
                    : 'border-white/15 bg-black/35 text-[#c7bca9] hover:border-noir-gold/40'
                }`}
              >
                {selfSeat.sitOut ? '回到牌局' : '暂离留座'}
              </button>

              <button
                type="button"
                onClick={leaveSeat}
                className="rounded-lg border border-white/15 bg-black/35 px-2.5 py-1.5 text-[#c7bca9] hover:border-red-400/60 hover:text-red-200 transition"
                title="站起切回吧台旁观席，当前桌码自动结余至零和账本"
              >
                起身退码
              </button>
            </div>
          )}
        </div>

        {/* Right: Audio, F3 Perf, Host & Ledger Drawers, Gesture Help */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={triggerCameraReset}
            className="rounded-lg border border-white/15 bg-black/35 px-2.5 py-1.5 text-[#c7bca9] hover:border-noir-gold/50 hover:text-noir-goldLight transition"
            title="视角回正 (快捷键 Tab / 双击右键)"
          >
            回正 [Tab]
          </button>

          <button
            type="button"
            onClick={() => void toggleMic()}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 transition ${
              micEnabled
                ? isSpeaking
                  ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200 shadow-[0_0_14px_rgba(52,211,153,0.45)]'
                  : 'border-emerald-500/50 bg-emerald-950/50 text-emerald-200'
                : 'border-white/15 bg-black/35 text-[#bfb5a4] hover:border-noir-gold/40'
            }`}
            title="切换 3D 空间语音麦克风"
          >
            <span>{micEnabled ? '🎙 语音中' : '🎙 闭麦'}</span>
          </button>

          <button
            type="button"
            onClick={toggleSoundMute}
            className={`rounded-lg border px-2.5 py-1.5 transition ${
              soundMuted
                ? 'border-red-400/50 bg-red-950/40 text-red-200'
                : 'border-white/15 bg-black/35 text-[#c7bca9] hover:border-noir-gold/40'
            }`}
            title="全局静音切换"
          >
            {soundMuted ? '🔇 静音' : '🔊 音效'}
          </button>

          <button
            type="button"
            onClick={togglePerfHud}
            className={`rounded-lg border px-2.5 py-1.5 font-mono transition ${
              showPerfHud
                ? 'border-noir-gold bg-noir-gold/25 text-noir-goldLight'
                : 'border-white/15 bg-black/35 text-[#b8ad9b] hover:border-noir-gold/40'
            }`}
            title="切换 3D 帧率 / Draw Calls 监视器 (快捷键 F3)"
          >
            F3
          </button>

          <button
            type="button"
            onClick={() => setActiveDrawer('voice')}
            className={`rounded-lg border px-2.5 py-1.5 transition ${
              activeDrawer === 'voice'
                ? 'border-noir-gold bg-noir-gold/25 text-noir-goldLight font-semibold'
                : 'border-white/15 bg-black/35 text-[#d8cfbf] hover:border-noir-gold/45'
            }`}
          >
            混音
          </button>

          <button
            type="button"
            onClick={() => setActiveDrawer('host')}
            className={`relative rounded-lg border px-2.5 py-1.5 transition ${
              activeDrawer === 'host'
                ? 'border-noir-gold bg-noir-gold/25 text-noir-goldLight font-semibold'
                : 'border-noir-gold/35 bg-noir-velvet text-noir-goldLight hover:border-noir-gold'
            }`}
          >
            <span>{isHost ? '👑 房主控场' : '包间规则'}</span>
            {isHost && pendingCount > 0 && (
              <span className="ml-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 font-mono text-[10px] font-bold text-white animate-bounce">
                {pendingCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveDrawer('ledger')}
            className={`rounded-lg border px-2.5 py-1.5 transition ${
              activeDrawer === 'ledger'
                ? 'border-noir-gold bg-noir-gold/25 text-noir-goldLight font-semibold'
                : 'border-noir-gold/35 bg-noir-velvet text-noir-goldLight hover:border-noir-gold'
            }`}
          >
            ⚖ 零和账本
          </button>

          {/* 3D Gesture Quick Guide Tooltip */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowGestureHelp((v) => !v)}
              className="rounded-lg border border-noir-gold/35 bg-black/40 px-2.5 py-1.5 font-mono text-noir-goldLight hover:border-noir-gold transition"
              title="3D 拟真手势与快捷键说明"
            >
              ?
            </button>

            {showGestureHelp && (
              <div className="absolute right-0 mt-2 w-80 rounded-xl border border-noir-gold/50 bg-noir-panel/98 p-4 shadow-2xl backdrop-blur-xl z-40 text-xs space-y-2">
                <div className="flex items-center justify-between border-b border-noir-gold/25 pb-1.5">
                  <span className="font-serif text-sm text-noir-goldLight">
                    双轨 3D 桌面手势与快捷键
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowGestureHelp(false)}
                    className="text-[#9e9484] hover:text-white"
                  >
                    ✕
                  </button>
                </div>
                <ul className="space-y-1.5 text-[#d4cab8] leading-relaxed">
                  <li>
                    <strong className="text-noir-goldLight">掀角眯牌：</strong>
                    左键按住面前底牌向上拖（或按住 <code className="text-noir-gold">Space</code>）
                  </li>
                  <li>
                    <strong className="text-noir-goldLight">叩桌过牌：</strong>
                    可过牌时双击面前空白丝绒桌面（或按 <code className="text-noir-gold">C</code>）
                  </li>
                  <li>
                    <strong className="text-noir-goldLight">推码入池：</strong>
                    悬停右侧筹码堆滚轮调额，拖过烫金下注线释放（或按 <code className="text-noir-gold">R</code>）
                  </li>
                  <li>
                    <strong className="text-noir-goldLight">甩牌弃牌：</strong>
                    按住底牌向前快速划出（或按 <code className="text-noir-gold">F</code>）
                  </li>
                  <li>
                    <strong className="text-noir-goldLight">环顾盯人：</strong>
                    按住鼠标右键自由转头凝视，滚轮微眯放大，<code className="text-noir-gold">Tab</code> 回中
                  </li>
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
