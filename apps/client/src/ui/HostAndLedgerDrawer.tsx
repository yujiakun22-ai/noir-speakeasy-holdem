import React, { useEffect, useState } from 'react';
import type { AvatarConfig } from '@noir-holdem/shared';
import { useGameStore } from '../store/useGameStore';
import {
  buildWeChatBillText,
  downloadNoirBattleReportPng,
  formatSignedProfit,
  resolveDisplayLedger,
} from './battleReportCanvas';
import { NoirSilhouetteSvg } from './NoirSilhouetteSvg';

async function copyClipboardText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback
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

export const HostAndLedgerDrawer: React.FC = () => {
  const activeDrawer = useGameStore((s) => s.activeDrawer);
  const roomState = useGameStore((s) => s.roomState);
  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const ledger = useGameStore((s) => s.ledger);
  const peerVolumes = useGameStore((s) => s.peerVolumes);
  const peerVoiceRms = useGameStore((s) => s.peerVoiceRms);
  const micEnabled = useGameStore((s) => s.micEnabled);

  const setActiveDrawer = useGameStore((s) => s.setActiveDrawer);
  const hostStartOrPause = useGameStore((s) => s.hostStartOrPause);
  const hostResolveBuyIn = useGameStore((s) => s.hostResolveBuyIn);
  const hostUpdateConfig = useGameStore((s) => s.hostUpdateConfig);
  const hostForceStandup = useGameStore((s) => s.hostForceStandup);
  const hostTransfer = useGameStore((s) => s.hostTransfer);
  const setPeerVolume = useGameStore((s) => s.setPeerVolume);
  const toggleMic = useGameStore((s) => s.toggleMic);
  const playFoley = useGameStore((s) => s.playFoley);

  const effectiveCfg = roomState?.nextHandConfig ?? roomState?.config;

  const [smallBlind, setSmallBlind] = useState(1);
  const [bigBlind, setBigBlind] = useState(2);
  const [defaultBuyIn, setDefaultBuyIn] = useState(200);
  const [turnSeconds, setTurnSeconds] = useState(25);
  const [requireApproval, setRequireApproval] = useState(true);
  const [allowRabbitHunt, setAllowRabbitHunt] = useState(true);
  const [configSavedHint, setConfigSavedHint] = useState(false);
  const [copiedBillHint, setCopiedBillHint] = useState(false);

  useEffect(() => {
    if (!effectiveCfg) return;
    setSmallBlind(effectiveCfg.smallBlind);
    setBigBlind(effectiveCfg.bigBlind);
    setDefaultBuyIn(effectiveCfg.defaultBuyIn);
    setTurnSeconds(effectiveCfg.turnSeconds);
    setRequireApproval(effectiveCfg.requireApproval);
    setAllowRabbitHunt(effectiveCfg.allowRabbitHunt);
  }, [
    effectiveCfg?.smallBlind,
    effectiveCfg?.bigBlind,
    effectiveCfg?.defaultBuyIn,
    effectiveCfg?.turnSeconds,
    effectiveCfg?.requireApproval,
    effectiveCfg?.allowRabbitHunt,
  ]);

  if (activeDrawer === 'none' || !roomState) return null;

  const isHost = selfPlayerId !== null && roomState.hostPlayerId === selfPlayerId;
  const displayLedger = resolveDisplayLedger(ledger, roomState);
  const sortedLedgerRows = [...displayLedger.players].sort((a, b) => b.netProfit - a.netProfit);

  // Collect all room participants for Voice Mixer
  const voiceParticipants: Array<{
    playerId: string;
    nickname: string;
    avatar: AvatarConfig;
    tag: string;
    online: boolean;
  }> = [];

  for (const seat of roomState.seats) {
    if (!seat) continue;
    voiceParticipants.push({
      playerId: seat.playerId,
      nickname: seat.nickname,
      avatar: seat.avatar,
      tag: `#${seat.seatIndex + 1} 座`,
      online: seat.online,
    });
  }
  for (const spec of roomState.spectators) {
    if (voiceParticipants.some((p) => p.playerId === spec.playerId)) continue;
    voiceParticipants.push({
      playerId: spec.playerId,
      nickname: spec.nickname,
      avatar: spec.avatar,
      tag: '吧台旁观',
      online: spec.online,
    });
  }

  const handleSaveConfig = (e: React.FormEvent) => {
    e.preventDefault();
    playFoley('chip_clink');
    const sb = Math.max(1, Math.round(smallBlind));
    const bb = Math.max(sb * 2, Math.round(bigBlind));
    hostUpdateConfig({
      smallBlind: sb,
      bigBlind: bb,
      defaultBuyIn: Math.max(bb * 10, Math.round(defaultBuyIn)),
      turnSeconds: Math.max(8, Math.round(turnSeconds)),
      requireApproval,
      allowRabbitHunt,
    });
    setConfigSavedHint(true);
    window.setTimeout(() => setConfigSavedHint(false), 1800);
  };

  const handleCopyWeChatBill = async () => {
    playFoley('chip_clink');
    const text = buildWeChatBillText(displayLedger, roomState);
    const ok = await copyClipboardText(text);
    if (ok) {
      setCopiedBillHint(true);
      window.setTimeout(() => setCopiedBillHint(false), 2200);
    }
  };

  const handleDownloadPng = () => {
    playFoley('card_flip');
    downloadNoirBattleReportPng(displayLedger, roomState);
  };

  return (
    <aside className="pointer-events-auto fixed top-16 right-3 bottom-20 z-30 w-full max-w-lg rounded-2xl border border-noir-gold/50 bg-noir-panel/96 shadow-[0_20px_70px_rgba(0,0,0,0.9)] backdrop-blur-2xl flex flex-col overflow-hidden text-xs">
      {/* Drawer Header & Tab Switcher */}
      <div className="border-b border-noir-gold/25 bg-noir-velvet/90 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          {(
            [
              { id: 'host', label: isHost ? '👑 房主控场' : '📋 包间规则' },
              { id: 'voice', label: '🎧 空间混音' },
              { id: 'ledger', label: '⚖ 零和账本' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                if (activeDrawer !== tab.id) setActiveDrawer(tab.id);
              }}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                activeDrawer === tab.id
                  ? 'bg-noir-gold text-noir-bg shadow'
                  : 'bg-black/35 text-[#cfc5b4] hover:text-noir-goldLight'
              }`}
            >
              {tab.label}
              {tab.id === 'host' && isHost && roomState.pendingApprovals.length > 0 && (
                <span className="ml-1.5 rounded-full bg-red-600 px-1.5 py-0.5 font-mono text-[10px] text-white">
                  {roomState.pendingApprovals.length}
                </span>
              )}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setActiveDrawer('none')}
          className="rounded-lg border border-white/15 bg-black/40 px-2.5 py-1 text-sm text-[#bfb5a4] hover:text-white"
        >
          ✕
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* ==================== TAB A: HOST CONTROLS ==================== */}
        {activeDrawer === 'host' && (
          <>
            {/* Pending Buy-in / Rebuy Approvals */}
            {isHost && (
              <section className="rounded-xl border border-noir-gold/35 bg-noir-velvet/70 p-3.5">
                <div className="flex items-center justify-between mb-2.5">
                  <h3 className="font-serif text-sm text-noir-goldLight">
                    带入 / 补码待审批队列 ({roomState.pendingApprovals.length})
                  </h3>
                  <span className="text-[11px] text-[#a79c8b]">审批通过即刻写入 SQLite 零和流水</span>
                </div>

                {roomState.pendingApprovals.length === 0 ? (
                  <div className="rounded-lg border border-white/5 bg-black/30 py-3 text-center text-[#8f8575]">
                    当前无待审批带入请求
                  </div>
                ) : (
                  <div className="space-y-2">
                    {roomState.pendingApprovals.map((req) => (
                      <div
                        key={req.requestId}
                        className="rounded-lg border border-noir-gold/40 bg-black/45 p-2.5 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-semibold text-[#f5efe6]">
                            {req.nickname}{' '}
                            <span className="text-[11px] font-normal text-noir-gold">
                              ({req.requestType === 'BUY_IN' ? '上桌带入' : '补充筹码'}
                              {req.seatIndex !== undefined ? ` · #${req.seatIndex + 1}座` : ''})
                            </span>
                          </div>
                          <div className="font-mono text-noir-goldLight font-bold">
                            申请筹码: +{req.amount}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              playFoley('chip_push');
                              hostResolveBuyIn(req.requestId, true, false);
                            }}
                            className="rounded bg-emerald-600/80 border border-emerald-400 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500"
                          >
                            批准
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              playFoley('chip_push');
                              hostResolveBuyIn(req.requestId, true, true);
                            }}
                            className="rounded bg-noir-gold/25 border border-noir-gold px-2.5 py-1 font-semibold text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg"
                            title="批准本次并在本房间内对该好友后续补码自动免审"
                          >
                            批准并免审
                          </button>
                          <button
                            type="button"
                            onClick={() => hostResolveBuyIn(req.requestId, false)}
                            className="rounded bg-red-950/70 border border-red-400/60 px-2.5 py-1 text-red-200 hover:bg-red-800"
                          >
                            拒绝
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* Start / Pause Hand Flow */}
            <section className="rounded-xl border border-noir-gold/25 bg-noir-velvet/70 p-3.5 flex items-center justify-between">
              <div>
                <div className="font-serif text-sm text-noir-goldLight">牌局发牌节奏控制</div>
                <div className="text-[11px] text-[#b4a998]">
                  {roomState.paused
                    ? '已暂停自动开新局（当前手结束后停留在等待态）'
                    : '自动连续发牌中（满足 ≥ 2 名有效筹码玩家自动开局）'}
                </div>
              </div>
              {isHost && (
                <button
                  type="button"
                  onClick={() => {
                    playFoley('table_knock');
                    hostStartOrPause(!roomState.paused);
                  }}
                  className={`shrink-0 rounded-lg px-3.5 py-2 font-semibold transition ${
                    roomState.paused
                      ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                      : 'border border-amber-400/60 bg-amber-500/20 text-amber-200 hover:bg-amber-500/35'
                  }`}
                >
                  {roomState.paused ? '▶ 恢复发牌' : '⏸ 下局暂停'}
                </button>
              )}
            </section>

            {/* Room Config Form (nextHandConfig) */}
            <form
              onSubmit={handleSaveConfig}
              className="rounded-xl border border-noir-gold/25 bg-noir-velvet/70 p-3.5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-serif text-sm text-noir-goldLight">
                  盲注与高光规则 {roomState.nextHandConfig ? '(已排期下局生效)' : ''}
                </h3>
                {!isHost && <span className="text-[11px] text-[#9e9383]">仅房主可修改</span>}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <label className="block">
                  <span className="text-[11px] text-[#bfb5a4]">小盲注 (SB)</span>
                  <input
                    type="number"
                    min={1}
                    disabled={!isHost}
                    value={smallBlind}
                    onChange={(e) => setSmallBlind(Math.max(1, Number(e.target.value)))}
                    className="mt-1 w-full rounded border border-noir-gold/35 bg-noir-bg px-2.5 py-1.5 font-mono text-noir-goldLight disabled:opacity-55"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#bfb5a4]">大盲注 (BB)</span>
                  <input
                    type="number"
                    min={2}
                    disabled={!isHost}
                    value={bigBlind}
                    onChange={(e) => setBigBlind(Math.max(2, Number(e.target.value)))}
                    className="mt-1 w-full rounded border border-noir-gold/35 bg-noir-bg px-2.5 py-1.5 font-mono text-noir-goldLight disabled:opacity-55"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#bfb5a4]">默认带入额</span>
                  <input
                    type="number"
                    min={10}
                    disabled={!isHost}
                    value={defaultBuyIn}
                    onChange={(e) => setDefaultBuyIn(Math.max(10, Number(e.target.value)))}
                    className="mt-1 w-full rounded border border-noir-gold/35 bg-noir-bg px-2.5 py-1.5 font-mono text-noir-goldLight disabled:opacity-55"
                  />
                </label>
                <label className="block">
                  <span className="text-[11px] text-[#bfb5a4]">行动倒计时 (秒)</span>
                  <input
                    type="number"
                    min={8}
                    max={120}
                    disabled={!isHost}
                    value={turnSeconds}
                    onChange={(e) => setTurnSeconds(Math.max(8, Number(e.target.value)))}
                    className="mt-1 w-full rounded border border-noir-gold/35 bg-noir-bg px-2.5 py-1.5 font-mono text-noir-goldLight disabled:opacity-55"
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <label className="flex items-center justify-between rounded border border-white/10 bg-black/35 px-3 py-2 cursor-pointer">
                  <span className="text-[#d4cab8]">带入需房主审批</span>
                  <input
                    type="checkbox"
                    disabled={!isHost}
                    checked={requireApproval}
                    onChange={(e) => setRequireApproval(e.target.checked)}
                    className="accent-[#d4af37]"
                  />
                </label>
                <label className="flex items-center justify-between rounded border border-white/10 bg-black/35 px-3 py-2 cursor-pointer">
                  <span className="text-[#d4cab8]">允许猎兔看牌</span>
                  <input
                    type="checkbox"
                    disabled={!isHost}
                    checked={allowRabbitHunt}
                    onChange={(e) => setAllowRabbitHunt(e.target.checked)}
                    className="accent-[#d4af37]"
                  />
                </label>
              </div>

              {isHost && (
                <button
                  type="submit"
                  className="w-full rounded-lg border border-noir-gold bg-noir-gold/20 py-2 font-semibold text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg transition"
                >
                  {configSavedHint
                    ? '✓ 配置已同步（当前手打完平滑切换）'
                    : '保存房间规则配置'}
                </button>
              )}
            </form>

            {/* Seated Players Order Management */}
            <section className="rounded-xl border border-noir-gold/25 bg-noir-velvet/70 p-3.5">
              <h3 className="font-serif text-sm text-noir-goldLight mb-2.5">
                在座牌客秩序管理
              </h3>
              <div className="space-y-1.5">
                {roomState.seats.every((s) => s === null) && (
                  <div className="text-[#8f8575] py-2 text-center">当前桌面暂无入座牌客</div>
                )}
                {roomState.seats.map((seat) => {
                  if (!seat) return null;
                  const seatIsHost = seat.playerId === roomState.hostPlayerId;
                  return (
                    <div
                      key={seat.seatIndex}
                      className="flex items-center justify-between rounded-lg border border-white/10 bg-black/35 px-3 py-2"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-noir-gold">#{seat.seatIndex + 1}</span>
                        <span className="font-semibold text-[#f5efe6]">{seat.nickname}</span>
                        {seatIsHost && (
                          <span className="rounded bg-noir-gold/20 px-1.5 py-0.5 text-[10px] text-noir-goldLight">
                            房主
                          </span>
                        )}
                        {!seat.online && (
                          <span className="rounded bg-red-500/25 px-1.5 py-0.5 text-[10px] text-red-200">
                            离线
                          </span>
                        )}
                        <span className="font-mono text-[#bfb5a4]">码:{seat.stack}</span>
                      </div>

                      {isHost && seat.playerId !== selfPlayerId && (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => hostTransfer(seat.playerId)}
                            className="rounded border border-noir-gold/40 bg-black/40 px-2 py-1 text-[11px] text-noir-goldLight hover:bg-noir-gold/20"
                            title="移交房主权限"
                          >
                            移交房主
                          </button>
                          <button
                            type="button"
                            onClick={() => hostForceStandup(seat.playerId)}
                            className="rounded border border-red-400/50 bg-red-950/50 px-2 py-1 text-[11px] text-red-200 hover:bg-red-800"
                            title="移至旁观席并自动结算其剩余筹码至账本"
                          >
                            强制起身退码
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}

        {/* ==================== TAB B: HRTF 3D VOICE MIXER ==================== */}
        {activeDrawer === 'voice' && (
          <>
            <section className="rounded-xl border border-noir-gold/30 bg-noir-velvet/75 p-3.5 flex items-center justify-between">
              <div>
                <div className="font-serif text-sm text-noir-goldLight">
                  WebRTC P2P Mesh · HRTF 3D 空间语音
                </div>
                <div className="text-[11px] text-[#b8ae9d] mt-0.5">
                  佩戴耳机时，每位牌友声音严格来自其所坐椭圆桌 3D 方位并随你转头实时旋转。
                </div>
              </div>
              <button
                type="button"
                onClick={() => void toggleMic()}
                className={`shrink-0 rounded-lg border px-3 py-2 font-semibold transition ${
                  micEnabled
                    ? 'border-emerald-400 bg-emerald-600/30 text-emerald-200'
                    : 'border-noir-gold bg-noir-gold/20 text-noir-goldLight'
                }`}
              >
                {micEnabled ? '🎙 麦克风已开' : '🎙 点击开麦'}
              </button>
            </section>

            <section className="space-y-2">
              {voiceParticipants.map((p) => {
                const isSelf = p.playerId === selfPlayerId;
                const rms = peerVoiceRms[p.playerId] ?? 0;
                const speaking = rms > 0.04;
                const vol = peerVolumes[p.playerId] ?? 1.0;
                const pct = Math.round(vol * 100);

                return (
                  <div
                    key={p.playerId}
                    className={`rounded-xl border p-3 transition ${
                      speaking
                        ? 'border-noir-gold bg-noir-velvet shadow-[0_0_16px_rgba(212,175,55,0.2)]'
                        : 'border-white/10 bg-black/35'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <NoirSilhouetteSvg avatar={p.avatar} size={38} speaking={speaking} />
                        <div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[#f5efe6]">{p.nickname}</span>
                            <span className="rounded bg-noir-gold/15 px-1.5 py-0.5 font-mono text-[10px] text-noir-goldLight">
                              {p.tag}
                            </span>
                            {isSelf && (
                              <span className="text-[10px] text-emerald-300">(我)</span>
                            )}
                          </div>
                          {/* Live RMS Level Bar */}
                          <div className="mt-1.5 flex items-center gap-2">
                            <div className="h-1.5 w-24 rounded-full bg-black/60 overflow-hidden">
                              <div
                                className="h-full bg-gradient-to-r from-emerald-400 to-noir-goldLight transition-all duration-75"
                                style={{ width: `${Math.min(100, Math.round(rms * 100))}%` }}
                              />
                            </div>
                            <span className="text-[10px] text-[#9e9484]">
                              {!p.online ? '离线' : speaking ? '正在发言…' : '静默'}
                            </span>
                          </div>
                        </div>
                      </div>

                      {!isSelf ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="range"
                            min={0}
                            max={2}
                            step={0.05}
                            value={vol}
                            onChange={(e) => setPeerVolume(p.playerId, Number(e.target.value))}
                            className="w-24 accent-[#d4af37] cursor-pointer"
                          />
                          <button
                            type="button"
                            onClick={() => setPeerVolume(p.playerId, 1)}
                            className="w-12 rounded border border-white/10 bg-black/40 py-1 font-mono text-[11px] text-noir-goldLight hover:border-noir-gold/50"
                            title="点击重置为 100%"
                          >
                            {pct}%
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-[#9c9282]">本地防回声直采</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </section>
          </>
        )}

        {/* ==================== TAB C: ZERO-SUM LEDGER & BATTLE REPORT ==================== */}
        {activeDrawer === 'ledger' && (
          <>
            {/* Zero-Sum Invariant Verified Banner */}
            <section
              className={`rounded-xl border p-3.5 ${
                displayLedger.isZeroSumValid
                  ? 'border-emerald-400/50 bg-emerald-950/30'
                  : 'border-red-400/60 bg-red-950/40'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-serif text-sm font-bold text-noir-goldLight">
                  {displayLedger.isZeroSumValid
                    ? '✓ 零和恒等式实时校验通过 (Zero-Sum Verified)'
                    : '⚠ 账目零和校验异常'}
                </span>
                <span className="rounded bg-black/45 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                  ∑净盈亏 === 0
                </span>
              </div>
              <div className="mt-1 font-mono text-[11px] text-[#d5cbb9]">
                ∑(桌码 + 待补 + 已退码) = <strong>{displayLedger.totalAccountedSum}</strong>{' '}
                === ∑历史总带入 = <strong>{displayLedger.totalBuyInSum}</strong>
              </div>
            </section>

            {/* Export Actions: WeChat Aligned Bill & Noir Gold Canvas PNG */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleCopyWeChatBill()}
                className="rounded-xl border border-noir-gold bg-noir-gold/20 py-2.5 px-3 font-semibold text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg transition"
              >
                {copiedBillHint ? '✓ 已复制微信对账单' : '📋 复制微信对齐账单'}
              </button>
              <button
                type="button"
                onClick={handleDownloadPng}
                className="rounded-xl bg-gradient-to-r from-[#b88f21] via-noir-gold to-[#e6c45c] py-2.5 px-3 font-bold text-noir-bg shadow hover:brightness-110 transition"
              >
                🖼 导出黑金战报 PNG
              </button>
            </div>

            {/* Live Accounting Table */}
            <div className="overflow-x-auto rounded-xl border border-noir-gold/30 bg-black/40">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-noir-gold/30 bg-noir-velvet text-[11px] text-noir-gold">
                    <th className="py-2.5 px-2.5">玩家</th>
                    <th className="py-2.5 px-2 text-right">总带入</th>
                    <th className="py-2.5 px-2 text-right">桌码+待补</th>
                    <th className="py-2.5 px-2 text-right">已退码</th>
                    <th className="py-2.5 px-2 text-right">净盈亏</th>
                    <th className="py-2.5 px-2 text-right">手数</th>
                    <th className="py-2.5 px-2.5 text-right">胜场</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 font-mono text-xs">
                  {sortedLedgerRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-6 text-center font-sans text-[#8f8575]">
                        暂无已入账带入记录
                      </td>
                    </tr>
                  ) : (
                    sortedLedgerRows.map((row, idx) => {
                      const tableAndPending = row.currentStack + row.pendingRebuy;
                      return (
                        <tr key={row.playerId} className="hover:bg-white/5">
                          <td className="py-2.5 px-2.5 font-sans font-semibold text-[#f5efe6]">
                            {idx === 0 && row.netProfit > 0 ? '👑 ' : ''}
                            {row.nickname}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#cfc5b4]">
                            {row.totalBuyIn}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#cfc5b4]">
                            {tableAndPending}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#a79c8b]">
                            {row.cashedOut}
                          </td>
                          <td
                            className={`py-2.5 px-2 text-right font-bold ${
                              row.netProfit > 0
                                ? 'text-noir-goldLight'
                                : row.netProfit < 0
                                  ? 'text-red-400'
                                  : 'text-[#bdb3a3]'
                            }`}
                          >
                            {formatSignedProfit(row.netProfit)}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#a79c8b]">
                            {row.handsPlayed}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-[#a79c8b]">
                            {row.handsWon}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
