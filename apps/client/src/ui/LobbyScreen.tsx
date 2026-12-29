import React, { useState } from 'react';
import type { AvatarConfig, RoomConfig } from '@noir-holdem/shared';
import { useGameStore } from '../store/useGameStore';
import { NoirSilhouetteSvg } from './NoirSilhouetteSvg';

const NOIR_ALIASES = [
  '老克勒·维克多',
  '波本公爵',
  '天鹅绒杰克',
  '黑桃夫人',
  '芝加哥幽灵',
  '午夜萨克斯',
  '金怀表卢卡',
  '迷雾法兰克',
];

const HAT_OPTIONS: Array<{ value: AvatarConfig['hat']; label: string }> = [
  { value: 'fedora', label: '软呢礼帽' },
  { value: 'bowler', label: '圆顶礼帽' },
  { value: 'flatcap', label: '报童鸭舌' },
  { value: 'none', label: '免冠暗影' },
];

const GLASSES_OPTIONS: Array<{ value: AvatarConfig['glasses']; label: string }> = [
  { value: 'aviator', label: '飞行员金丝' },
  { value: 'round', label: '爵士圆框' },
  { value: 'clubmaster', label: '半框眉线' },
];

const MASK_OPTIONS: Array<{ value: AvatarConfig['mask']; label: string }> = [
  { value: 'none', label: '素颜暗角' },
  { value: 'half', label: '歌剧半面' },
  { value: 'domino', label: '假面舞会' },
];

const SUIT_OPTIONS: Array<{ value: AvatarConfig['suitColor']; label: string; swatch: string }> = [
  { value: 'charcoal', label: '炭黑礼服', swatch: '#232228' },
  { value: 'burgundy', label: '勃艮第绒', swatch: '#5c192a' },
  { value: 'navy', label: '午夜深蓝', swatch: '#172946' },
  { value: 'pinstripe', label: '黑帮细纹', swatch: '#1d1d22' },
];

const BLIND_PRESETS: Array<{ label: string; sb: number; bb: number; buyIn: number }> = [
  { label: '1 / 2 · 带入 200', sb: 1, bb: 2, buyIn: 200 },
  { label: '2 / 5 · 带入 500', sb: 2, bb: 5, buyIn: 500 },
  { label: '5 / 10 · 带入 1000', sb: 5, bb: 10, buyIn: 1000 },
];

export const LobbyScreen: React.FC = () => {
  const nickname = useGameStore((s) => s.nickname);
  const avatar = useGameStore((s) => s.avatar);
  const targetRoomCode = useGameStore((s) => s.targetRoomCode);
  const isCreatingRoom = useGameStore((s) => s.isCreatingRoom);
  const connectionStatus = useGameStore((s) => s.connectionStatus);
  const lastError = useGameStore((s) => s.lastError);

  const setNickname = useGameStore((s) => s.setNickname);
  const setAvatar = useGameStore((s) => s.setAvatar);
  const setTargetRoomCode = useGameStore((s) => s.setTargetRoomCode);
  const createAndJoinRoom = useGameStore((s) => s.createAndJoinRoom);
  const joinRoom = useGameStore((s) => s.joinRoom);
  const clearError = useGameStore((s) => s.clearError);
  const playFoley = useGameStore((s) => s.playFoley);

  const [presetIdx, setPresetIdx] = useState(0);
  const [requireApproval, setRequireApproval] = useState(true);
  const [allowRabbitHunt, setAllowRabbitHunt] = useState(true);
  const [turnSeconds, setTurnSeconds] = useState(25);

  const isBusy = isCreatingRoom || connectionStatus === 'connecting';

  const pickRandomAlias = () => {
    playFoley('chip_clink');
    const candidate =
      NOIR_ALIASES[Math.floor(Math.random() * NOIR_ALIASES.length)] ?? '神秘牌客';
    setNickname(candidate);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    playFoley('chip_push');
    const preset = BLIND_PRESETS[presetIdx] ?? BLIND_PRESETS[0]!;
    const cfg: Partial<RoomConfig> = {
      smallBlind: preset.sb,
      bigBlind: preset.bb,
      defaultBuyIn: preset.buyIn,
      turnSeconds,
      requireApproval,
      allowRabbitHunt,
    };
    await createAndJoinRoom(cfg);
  };

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    playFoley('table_knock');
    joinRoom(targetRoomCode);
  };

  return (
    <div className="fixed inset-0 z-20 overflow-y-auto bg-noir-bg text-[#f5efe6] flex items-center justify-center p-4 md:p-8 noir-speakeasy-backdrop">
      <div className="relative w-full max-w-5xl rounded-2xl border border-noir-gold/40 bg-noir-panel/95 shadow-[0_25px_90px_rgba(0,0,0,0.85)] backdrop-blur-xl p-6 md:p-9">
        {/* Art-Deco Ornamental Corner Frames */}
        <span className="pointer-events-none absolute top-3 left-3 h-5 w-5 border-t-2 border-l-2 border-noir-gold/70" />
        <span className="pointer-events-none absolute top-3 right-3 h-5 w-5 border-t-2 border-r-2 border-noir-gold/70" />
        <span className="pointer-events-none absolute bottom-3 left-3 h-5 w-5 border-b-2 border-l-2 border-noir-gold/70" />
        <span className="pointer-events-none absolute bottom-3 right-3 h-5 w-5 border-b-2 border-r-2 border-noir-gold/70" />

        {/* Header */}
        <header className="text-center border-b border-noir-gold/25 pb-5 mb-6">
          <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.35em] text-noir-gold/85 mb-1.5">
            <span>❖</span>
            <span>EST. 1928 · UNDERGROUND VIP PARLOR</span>
            <span>❖</span>
          </div>
          <h1 className="font-serif text-3xl md:text-4xl font-bold tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-noir-goldLight via-noir-gold to-[#b68d24]">
            NOIR SPEAKEASY HOLD&apos;EM
          </h1>
          <p className="mt-1.5 text-xs md:text-sm text-[#cfc5b4]/80">
            第一人称 3D 私密熟人德扑包间 · 掀角眯牌手势 · 15Hz 视线马脚 · HRTF 空间语音
          </p>
        </header>

        {/* Error Banner */}
        {lastError && (
          <div className="mb-5 flex items-center justify-between rounded-lg border border-red-500/50 bg-red-950/50 px-4 py-2.5 text-xs md:text-sm text-red-200">
            <span>⚠ {lastError}</span>
            <button
              type="button"
              onClick={clearError}
              className="ml-4 text-red-300 hover:text-white font-mono"
            >
              ✕
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-7">
          {/* Left Column: Noir Silhouette Customizer */}
          <section className="lg:col-span-6 rounded-xl border border-noir-gold/25 bg-noir-velvet/75 p-5 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-serif text-lg text-noir-goldLight tracking-wide">
                  Ⅰ. 神秘牌客伪装定制
                </h2>
                <span className="text-[11px] text-[#b9ae9c]">规避真容 · 仅露礼帽墨镜与双手</span>
              </div>

              {/* Live SVG Preview */}
              <div className="flex flex-col sm:flex-row items-center gap-5 bg-[#0c0a10]/85 rounded-xl border border-noir-gold/20 p-4 mb-4">
                <div className="shrink-0">
                  <NoirSilhouetteSvg avatar={avatar} size={156} />
                </div>

                <div className="w-full space-y-2.5">
                  <label className="block text-xs uppercase tracking-wider text-noir-gold/90">
                    酒馆代号 / 昵称
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      maxLength={18}
                      value={nickname}
                      onChange={(e) => setNickname(e.target.value)}
                      placeholder="输入牌桌代号…"
                      className="w-full rounded-lg border border-noir-gold/35 bg-noir-bg px-3 py-2 text-sm text-[#f7f1e3] placeholder-[#7d7467] focus:border-noir-gold focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={pickRandomAlias}
                      className="shrink-0 rounded-lg border border-noir-gold/35 bg-noir-panel px-3 py-2 text-xs text-noir-goldLight hover:border-noir-gold hover:bg-noir-gold/15 transition"
                      title="随机生成复古黑帮代号"
                    >
                      随机
                    </button>
                  </div>
                  <p className="text-[11px] text-[#9e9484] leading-relaxed">
                    房间级加密令牌自动保存于本地浏览器，断线或刷新页面秒回原座位与账本。
                  </p>
                </div>
              </div>

              {/* 4 Customization Rows */}
              <div className="space-y-3 text-xs">
                {/* Hat */}
                <div>
                  <span className="block text-[#c7bca9] mb-1.5">礼帽 (Hat)</span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {HAT_OPTIONS.map((opt) => {
                      const active = avatar.hat === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            playFoley('card_peek');
                            setAvatar({ ...avatar, hat: opt.value });
                          }}
                          className={`rounded-md py-1.5 px-2 border text-center transition ${
                            active
                              ? 'border-noir-gold bg-noir-gold/20 text-noir-goldLight font-semibold shadow-[0_0_12px_rgba(212,175,55,0.2)]'
                              : 'border-white/10 bg-black/30 text-[#bfb5a4] hover:border-noir-gold/40'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Glasses */}
                <div>
                  <span className="block text-[#c7bca9] mb-1.5">墨镜 (Glasses)</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {GLASSES_OPTIONS.map((opt) => {
                      const active = avatar.glasses === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            playFoley('card_peek');
                            setAvatar({ ...avatar, glasses: opt.value });
                          }}
                          className={`rounded-md py-1.5 px-2 border text-center transition ${
                            active
                              ? 'border-noir-gold bg-noir-gold/20 text-noir-goldLight font-semibold shadow-[0_0_12px_rgba(212,175,55,0.2)]'
                              : 'border-white/10 bg-black/30 text-[#bfb5a4] hover:border-noir-gold/40'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Mask */}
                <div>
                  <span className="block text-[#c7bca9] mb-1.5">面具 (Mask)</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {MASK_OPTIONS.map((opt) => {
                      const active = avatar.mask === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            playFoley('card_peek');
                            setAvatar({ ...avatar, mask: opt.value });
                          }}
                          className={`rounded-md py-1.5 px-2 border text-center transition ${
                            active
                              ? 'border-noir-gold bg-noir-gold/20 text-noir-goldLight font-semibold shadow-[0_0_12px_rgba(212,175,55,0.2)]'
                              : 'border-white/10 bg-black/30 text-[#bfb5a4] hover:border-noir-gold/40'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Suit */}
                <div>
                  <span className="block text-[#c7bca9] mb-1.5">西装剪裁 (Suit)</span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {SUIT_OPTIONS.map((opt) => {
                      const active = avatar.suitColor === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            playFoley('card_peek');
                            setAvatar({ ...avatar, suitColor: opt.value });
                          }}
                          className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 px-2 border transition ${
                            active
                              ? 'border-noir-gold bg-noir-gold/20 text-noir-goldLight font-semibold shadow-[0_0_12px_rgba(212,175,55,0.2)]'
                              : 'border-white/10 bg-black/30 text-[#bfb5a4] hover:border-noir-gold/40'
                          }`}
                        >
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-full border border-noir-gold/60"
                            style={{ backgroundColor: opt.swatch }}
                          />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Right Column: Join or Create Private Speakeasy Room */}
          <section className="lg:col-span-6 flex flex-col justify-between gap-5">
            {/* Join by 6-char Room Code */}
            <form
              onSubmit={handleJoinSubmit}
              className="rounded-xl border border-noir-gold/30 bg-noir-velvet/75 p-5"
            >
              <div className="flex items-center justify-between mb-2">
                <h2 className="font-serif text-lg text-noir-goldLight tracking-wide">
                  Ⅱ. 凭 6 位暗号推门入席
                </h2>
                {targetRoomCode.length === 6 && (
                  <span className="rounded-full bg-noir-gold/20 border border-noir-gold/50 px-2.5 py-0.5 text-[11px] text-noir-goldLight">
                    暗号就绪 #{targetRoomCode}
                  </span>
                )}
              </div>
              <p className="text-xs text-[#b7ad9c] mb-3.5">
                收到好友邀请链接将自动填入房号；入房后可自由落座或留在后排吧台旁观聊天。
              </p>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={targetRoomCode}
                  onChange={(e) => setTargetRoomCode(e.target.value)}
                  placeholder="输入 6 位包间号 (如 A8K9Q2)"
                  maxLength={6}
                  className="flex-1 rounded-lg border border-noir-gold/40 bg-noir-bg px-4 py-2.5 font-mono text-base uppercase tracking-[0.32em] text-noir-goldLight placeholder:tracking-normal placeholder:text-xs placeholder:text-[#787062] focus:border-noir-gold focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={isBusy || targetRoomCode.length !== 6}
                  className="rounded-lg border border-noir-gold bg-noir-gold/20 px-5 py-2.5 font-semibold text-sm text-noir-goldLight hover:bg-noir-gold hover:text-noir-bg disabled:opacity-40 disabled:pointer-events-none transition"
                >
                  {connectionStatus === 'connecting' ? '推门连线中…' : '推门入席 →'}
                </button>
              </div>
            </form>

            {/* Create Private Speakeasy Room */}
            <form
              onSubmit={handleCreateSubmit}
              className="flex-1 rounded-xl border border-noir-gold/35 bg-gradient-to-b from-noir-velvet/90 to-[#100d14] p-5 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h2 className="font-serif text-lg text-noir-goldLight tracking-wide">
                    Ⅲ. 开设新私密包间 (成为房主)
                  </h2>
                  <span className="text-[11px] font-mono text-noir-gold/80">2–8 人椭圆桌</span>
                </div>
                <p className="text-xs text-[#b7ad9c] mb-4">
                  纯熟人私密积分桌，支持房主带入审批、盲注平滑调控与赛后一键零和微信/长图战报。
                </p>

                {/* Blind Preset */}
                <div className="mb-3.5">
                  <span className="block text-xs text-[#c7bca9] mb-1.5">起始盲注与默认带入</span>
                  <div className="grid grid-cols-3 gap-2">
                    {BLIND_PRESETS.map((p, idx) => {
                      const active = presetIdx === idx;
                      return (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => {
                            playFoley('chip_clink');
                            setPresetIdx(idx);
                          }}
                          className={`rounded-lg border py-2 px-2 text-xs font-mono transition ${
                            active
                              ? 'border-noir-gold bg-noir-gold/20 text-noir-goldLight font-semibold'
                              : 'border-white/10 bg-black/30 text-[#bfb5a4] hover:border-noir-gold/40'
                          }`}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Turn Timer & Rules Toggles */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mb-4 text-xs">
                  <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-2">
                    <span className="text-[#c7bca9]">思考秒数</span>
                    <select
                      value={turnSeconds}
                      onChange={(e) => setTurnSeconds(Number(e.target.value))}
                      className="bg-transparent font-mono text-noir-goldLight focus:outline-none"
                    >
                      <option value={15} className="bg-noir-panel">15s</option>
                      <option value={25} className="bg-noir-panel">25s</option>
                      <option value={40} className="bg-noir-panel">40s</option>
                      <option value={60} className="bg-noir-panel">60s</option>
                    </select>
                  </label>

                  <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-2 cursor-pointer">
                    <span className="text-[#c7bca9]">带入需审批</span>
                    <input
                      type="checkbox"
                      checked={requireApproval}
                      onChange={(e) => setRequireApproval(e.target.checked)}
                      className="accent-[#d4af37] h-4 w-4"
                    />
                  </label>

                  <label className="flex items-center justify-between rounded-lg border border-white/10 bg-black/30 px-3 py-2 cursor-pointer">
                    <span className="text-[#c7bca9]">允许猎兔看牌</span>
                    <input
                      type="checkbox"
                      checked={allowRabbitHunt}
                      onChange={(e) => setAllowRabbitHunt(e.target.checked)}
                      className="accent-[#d4af37] h-4 w-4"
                    />
                  </label>
                </div>
              </div>

              <button
                type="submit"
                disabled={isBusy}
                className="w-full rounded-xl bg-gradient-to-r from-[#b88f21] via-noir-gold to-[#e6c45c] py-3 font-serif text-base font-bold tracking-wider text-[#0d0b0f] shadow-[0_6px_25px_rgba(212,175,55,0.32)] hover:brightness-110 disabled:opacity-50 transition"
              >
                {isCreatingRoom ? '正在点亮地下牌桌顶灯…' : '✦ 开设私密包间并入座 ✦'}
              </button>
            </form>
          </section>
        </div>

        {/* Footer Feature Assurance Strip */}
        <footer className="mt-6 pt-4 border-t border-noir-gold/20 flex flex-wrap items-center justify-center gap-x-6 gap-y-1.5 text-[11px] text-[#9b907f]">
          <span>🔒 服务端零信任底牌裁剪（防 F12 抓包透视）</span>
          <span>🎧 WebRTC P2P Mesh + HRTF 3D 双耳空间语音</span>
          <span>🃏 收池单亮空气牌 · All-in 河牌慢翻 · 猎兔虚影</span>
          <span>⚖ SQLite WAL 严格零和记分账单</span>
        </footer>
      </div>
    </div>
  );
};
