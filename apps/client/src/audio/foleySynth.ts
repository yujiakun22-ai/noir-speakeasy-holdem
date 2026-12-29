export type FoleyEffect =
  | 'card_peek'
  | 'card_deal'
  | 'card_fold'
  | 'card_flip'
  | 'chip_clink'
  | 'chip_push'
  | 'table_knock'
  | 'whiskey_clink'
  | 'turn_alert'
  | 'river_heartbeat';

let sharedCtx: AudioContext | null = null;
let cachedNoiseBuffer: AudioBuffer | null = null;
let unlockBound = false;

function bindAutoUnlock(): void {
  if (unlockBound || typeof window === 'undefined') return;
  unlockBound = true;

  const unlock = () => {
    if (sharedCtx && sharedCtx.state === 'suspended') {
      void sharedCtx.resume().catch(() => {});
    }
  };

  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

export function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedCtx) {
    sharedCtx = new AudioCtx();
    bindAutoUnlock();
  }
  if (sharedCtx.state === 'suspended') {
    void sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (cachedNoiseBuffer && cachedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return cachedNoiseBuffer;
  }
  const length = Math.floor(ctx.sampleRate * 1.0);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Warm pink-tinted noise so paper and felt friction sound organic rather than harsh digital static
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i += 1) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.22;
  }
  cachedNoiseBuffer = buffer;
  return buffer;
}

class ProceduralFoleySynth {
  private lastTriggerAt: Partial<Record<FoleyEffect, number>> = {};

  public play(effect: FoleyEffect): void {
    const ctx = getSharedAudioContext();
    if (!ctx) return;

    const nowMs = performance.now();
    const minCooldownMs = effect === 'card_peek' ? 130 : effect === 'chip_clink' ? 35 : 45;
    const prevMs = this.lastTriggerAt[effect] ?? -Infinity;
    if (nowMs - prevMs < minCooldownMs) return;
    this.lastTriggerAt[effect] = nowMs;

    const t0 = ctx.currentTime + 0.004;

    switch (effect) {
      case 'card_peek':
        this.synthCardPeek(ctx, t0);
        break;
      case 'card_deal':
        this.synthCardDeal(ctx, t0);
        break;
      case 'card_fold':
        this.synthCardFold(ctx, t0);
        break;
      case 'card_flip':
        this.synthCardFlip(ctx, t0);
        break;
      case 'chip_clink':
        this.synthChipClink(ctx, t0, 1.0);
        break;
      case 'chip_push':
        this.synthChipPush(ctx, t0);
        break;
      case 'table_knock':
        this.synthTableKnock(ctx, t0);
        break;
      case 'whiskey_clink':
        this.synthWhiskeyClink(ctx, t0);
        break;
      case 'turn_alert':
        this.synthTurnAlert(ctx, t0);
        break;
      case 'river_heartbeat':
        this.synthRiverHeartbeat(ctx, t0);
        break;
    }
  }

  private playFilteredNoise(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    filterType: BiquadFilterType,
    freqStart: number,
    freqEnd: number,
    q: number,
    peakGain: number
  ): void {
    const src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer(ctx);
    const maxOffset = Math.max(0, src.buffer.duration - duration - 0.02);
    const randomOffset = Math.random() * maxOffset;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, startTime);
    filter.frequency.setValueAtTime(Math.max(40, freqStart), startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), startTime + duration);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.018, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    src.start(startTime, randomOffset, duration + 0.01);
    src.stop(startTime + duration + 0.015);
  }

  private playModalTone(
    ctx: AudioContext,
    startTime: number,
    duration: number,
    oscType: OscillatorType,
    freqStart: number,
    freqEnd: number,
    peakGain: number
  ): void {
    const osc = ctx.createOscillator();
    osc.type = oscType;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), startTime);
    if (Math.abs(freqEnd - freqStart) > 0.5) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peakGain, startTime + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.01);
  }

  /** Crisp linen playing-card corner bend friction */
  private synthCardPeek(ctx: AudioContext, t0: number): void {
    this.playFilteredNoise(ctx, t0, 0.095, 'bandpass', 1750, 2650, 2.6, 0.14);
    this.playFilteredNoise(ctx, t0 + 0.018, 0.065, 'highpass', 3600, 4400, 1.2, 0.045);
  }

  /** Dealer shoe flick + velvet landing */
  private synthCardDeal(ctx: AudioContext, t0: number): void {
    this.playFilteredNoise(ctx, t0, 0.075, 'bandpass', 2400, 920, 1.8, 0.18);
    this.playModalTone(ctx, t0 + 0.042, 0.055, 'triangle', 185, 86, 0.11);
    this.playFilteredNoise(ctx, t0 + 0.038, 0.035, 'highpass', 2900, 2100, 1.1, 0.07);
  }

  /** Smooth card slide across wool felt into muck */
  private synthCardFold(ctx: AudioContext, t0: number): void {
    this.playFilteredNoise(ctx, t0, 0.17, 'bandpass', 1150, 460, 1.5, 0.16);
    this.playModalTone(ctx, t0 + 0.01, 0.07, 'sine', 140, 68, 0.06);
  }

  /** Authoritative card flip & snap onto felt */
  private synthCardFlip(ctx: AudioContext, t0: number): void {
    this.playFilteredNoise(ctx, t0, 0.035, 'highpass', 2800, 3800, 1.4, 0.14);
    this.playModalTone(ctx, t0 + 0.024, 0.075, 'triangle', 210, 74, 0.2);
    this.playFilteredNoise(ctx, t0 + 0.024, 0.05, 'bandpass', 1900, 1300, 1.6, 0.15);
  }

  /** Heavy clay/ceramic casino chip clink using inharmonic modal partials */
  private synthChipClink(ctx: AudioContext, t0: number, scale: number): void {
    const jitter = 0.97 + Math.random() * 0.06;
    const partials: Array<[number, number, number]> = [
      [2860 * jitter, 0.055, 0.11 * scale],
      [4380 * jitter, 0.045, 0.09 * scale],
      [6240 * jitter, 0.034, 0.065 * scale],
      [8120 * jitter, 0.024, 0.035 * scale],
    ];
    for (const [freq, dur, amp] of partials) {
      this.playModalTone(ctx, t0, dur, 'sine', freq, freq * 0.992, amp);
    }
    this.playFilteredNoise(ctx, t0, 0.016, 'bandpass', 3800, 3200, 2.2, 0.08 * scale);
  }

  /** Stack of chips pushed over the gold betting line */
  private synthChipPush(ctx: AudioContext, t0: number): void {
    this.playFilteredNoise(ctx, t0, 0.19, 'bandpass', 780, 540, 1.4, 0.12);
    this.synthChipClink(ctx, t0 + 0.005, 0.95);
    this.synthChipClink(ctx, t0 + 0.038, 0.72);
    this.synthChipClink(ctx, t0 + 0.079, 0.85);
    this.synthChipClink(ctx, t0 + 0.125, 0.55);
  }

  /** Double two-finger knuckle tap on mahogany & velvet rail (Check) */
  private synthTableKnock(ctx: AudioContext, t0: number): void {
    const tapOffsets = [0, 0.118];
    for (let i = 0; i < tapOffsets.length; i += 1) {
      const t = t0 + tapOffsets[i]!;
      const amp = i === 0 ? 0.26 : 0.22;
      this.playModalTone(ctx, t, 0.085, 'sine', 168, 76, amp);
      this.playModalTone(ctx, t, 0.048, 'triangle', 335, 190, amp * 0.45);
      this.playFilteredNoise(ctx, t, 0.022, 'lowpass', 900, 380, 1.0, amp * 0.35);
    }
  }

  /** Crystal rocks glass & ice cube clink */
  private synthWhiskeyClink(ctx: AudioContext, t0: number): void {
    const glassPartials: Array<[number, number, number]> = [
      [1940, 0.26, 0.085],
      [3410, 0.22, 0.07],
      [5190, 0.16, 0.045],
    ];
    for (const [freq, dur, amp] of glassPartials) {
      this.playModalTone(ctx, t0, dur, 'sine', freq, freq * 0.998, amp);
    }
    // Second subtle ice settle tap
    this.playModalTone(ctx, t0 + 0.068, 0.13, 'sine', 2480, 2465, 0.05);
    this.playFilteredNoise(ctx, t0, 0.014, 'highpass', 4500, 4500, 1.5, 0.04);
  }

  /** Warm 1920s speakeasy vibraphone two-note chime when action reaches local player */
  private synthTurnAlert(ctx: AudioContext, t0: number): void {
    const notes: Array<[number, number, number]> = [
      [587.33, t0, 0.32], // D5
      [880.0, t0 + 0.075, 0.42], // A5
    ];
    for (const [freq, start, dur] of notes) {
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      osc1.type = 'sine';
      osc2.type = 'triangle';
      osc1.frequency.setValueAtTime(freq, start);
      osc2.frequency.setValueAtTime(freq * 2, start);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2100, start);

      const g1 = ctx.createGain();
      const g2 = ctx.createGain();
      g1.gain.setValueAtTime(0.0001, start);
      g1.gain.linearRampToValueAtTime(0.14, start + 0.01);
      g1.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      g2.gain.setValueAtTime(0.0001, start);
      g2.gain.linearRampToValueAtTime(0.032, start + 0.008);
      g2.gain.exponentialRampToValueAtTime(0.0001, start + dur * 0.65);

      osc1.connect(g1);
      osc2.connect(g2);
      g1.connect(lp);
      g2.connect(lp);
      lp.connect(ctx.destination);

      osc1.start(start);
      osc2.start(start);
      osc1.stop(start + dur + 0.02);
      osc2.stop(start + dur + 0.02);
    }
  }

  /** Deep lub-dub sub-bass pulse during All-in River Sweat slow peel */
  private synthRiverHeartbeat(ctx: AudioContext, t0: number): void {
    this.playModalTone(ctx, t0, 0.16, 'sine', 68, 36, 0.34);
    this.playModalTone(ctx, t0, 0.11, 'triangle', 112, 48, 0.11);

    this.playModalTone(ctx, t0 + 0.175, 0.19, 'sine', 76, 39, 0.28);
    this.playModalTone(ctx, t0 + 0.175, 0.12, 'triangle', 124, 52, 0.09);
  }
}

export const foleySynth = new ProceduralFoleySynth();
