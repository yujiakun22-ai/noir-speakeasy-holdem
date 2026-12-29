import type { ProjectedRoomState, RtcSignalPayload } from '@noir-holdem/shared';
import { getSharedAudioContext } from './foleySynth';

export type { RtcSignalPayload };

interface PeerVoicePipeline {
  peerId: string;
  pc: RTCPeerConnection;
  isPolite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  audioTransceiver: RTCRtpTransceiver | null;
  keepaliveAudioEl: HTMLAudioElement | null;
  sourceNode: MediaStreamAudioSourceNode | null;
  filterNode: BiquadFilterNode | null;
  pannerNode: PannerNode | null;
  analyserNode: AnalyserNode | null;
  gainNode: GainNode | null;
  position: [number, number, number];
}

const SEAT_COUNT = 8;
// Oval poker table geometry matching apps/client/src/scene/tableGeometry.ts millimeter-for-millimeter
const TABLE_SEMI_MAJOR_A = 1.35;
const TABLE_SEMI_MINOR_B = 0.82;
const EYE_RADIAL_OFFSET = 0.38;
const SEATED_HEAD_Y = 1.24;
const SPECTATOR_RAIL_Y = 1.55;
const SPECTATOR_RAIL_Z = 2.38;

/**
 * Computes deterministic 3D world position for Seat 0..7 arranged clockwise
 * around the oval table avoiding the northern dealer sector (0, 0.76, -0.88),
 * matching @scene3d tableGeometry.ts `eyePos`.
 */
export function computeSeatWorldPosition(seatIndex: number): [number, number, number] {
  const clamped = ((seatIndex % SEAT_COUNT) + SEAT_COUNT) % SEAT_COUNT;
  const angleDeg = 40 + (clamped * 280) / (SEAT_COUNT - 1);
  const phi = (angleDeg * Math.PI) / 180;
  const edgeX = TABLE_SEMI_MAJOR_A * Math.sin(phi);
  const edgeZ = -TABLE_SEMI_MINOR_B * Math.cos(phi);
  const radialLen = Math.hypot(edgeX, edgeZ) || 1;
  const outX = edgeX / radialLen;
  const outZ = edgeZ / radialLen;
  return [edgeX + outX * EYE_RADIAL_OFFSET, SEATED_HEAD_Y, edgeZ + outZ * EYE_RADIAL_OFFSET];
}

function computeSpectatorWorldPosition(index: number, total: number): [number, number, number] {
  const spread = Math.min(2.2, Math.max(0, total - 1) * 0.45);
  const offset = total <= 1 ? 0 : -spread * 0.5 + (index / (total - 1)) * spread;
  return [offset, SPECTATOR_RAIL_Y, SPECTATOR_RAIL_Z];
}

function getIceServers(): RTCIceServer[] {
  const raw = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_ICE_SERVERS_JSON;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return parsed as RTCIceServer[];
      }
    } catch {
      // Fall back to default STUN server
    }
  }
  return [{ urls: 'stun:stun.l.google.com:19302' }];
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

export class SpatialVoiceMesh {
  private selfPlayerId: string | null = null;
  private peers = new Map<string, PeerVoicePipeline>();
  private peerVolumes = new Map<string, number>();
  private soundMuted = false;
  private micEnabled = false;
  private localStream: MediaStream | null = null;
  private localSourceNode: MediaStreamAudioSourceNode | null = null;
  private localAnalyserNode: AnalyserNode | null = null;

  private sendSignalFn: ((toPlayerId: string, payload: RtcSignalPayload) => void) | null = null;
  private onRmsChangeFn: ((rmsMap: Record<string, number>) => void) | null = null;
  private rmsTimerId: number | null = null;
  private readonly rmsScratch = new Float32Array(256);
  private lastReportedRms: Record<string, number> = {};

  public configureCallbacks(opts: {
    sendSignal: (toPlayerId: string, payload: RtcSignalPayload) => void;
    onRmsChange: (rmsMap: Record<string, number>) => void;
  }): void {
    this.sendSignalFn = opts.sendSignal;
    this.onRmsChangeFn = opts.onRmsChange;
    this.ensureRmsLoop();
  }

  public isMicEnabled(): boolean {
    return this.micEnabled;
  }

  public setSoundMuted(muted: boolean): void {
    this.soundMuted = muted;
    this.applyAllPeerGains();
  }

  public setPeerVolume(playerId: string, gain: number): void {
    const clamped = Math.max(0, Math.min(2, gain));
    this.peerVolumes.set(playerId, clamped);
    const peer = this.peers.get(playerId);
    if (peer?.gainNode) {
      const ctx = peer.gainNode.context;
      const effective = this.soundMuted ? 0 : clamped;
      peer.gainNode.gain.setTargetAtTime(effective, ctx.currentTime, 0.02);
    }
  }

  public async toggleMic(): Promise<{ enabled: boolean; error?: string }> {
    if (this.micEnabled) {
      this.disableLocalMic();
      return { enabled: false };
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      this.micEnabled = false;
      return {
        enabled: false,
        error: '当前浏览器环境不支持麦克风采集（请使用 HTTPS 或 localhost 访问），仍可正常收听牌桌 3D 语音。',
      };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });

      this.localStream = stream;
      this.micEnabled = true;
      this.setupLocalMicAnalyser(stream);

      const audioTrack = stream.getAudioTracks()[0] ?? null;
      for (const peer of this.peers.values()) {
        await this.attachLocalTrackToPeer(peer, audioTrack);
      }

      return { enabled: true };
    } catch (err) {
      this.micEnabled = false;
      const msg =
        err instanceof DOMException &&
        (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')
          ? '麦克风权限未开启，已切换为纯收听模式。'
          : '无法打开麦克风设备，已切换为纯收听模式。';
      return { enabled: false, error: msg };
    }
  }

  private disableLocalMic(): void {
    this.micEnabled = false;
    if (this.localSourceNode) {
      try {
        this.localSourceNode.disconnect();
      } catch {
        // ignore
      }
      this.localSourceNode = null;
    }
    this.localAnalyserNode = null;

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }

    for (const peer of this.peers.values()) {
      void this.attachLocalTrackToPeer(peer, null);
    }
  }

  private setupLocalMicAnalyser(stream: MediaStream): void {
    const ctx = getSharedAudioContext();
    if (!ctx) return;

    if (this.localSourceNode) {
      try {
        this.localSourceNode.disconnect();
      } catch {
        // ignore
      }
    }

    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.55;
    // Intentionally NOT connected to ctx.destination to avoid local mic loopback
    source.connect(analyser);
    this.localSourceNode = source;
    this.localAnalyserNode = analyser;
  }

  private async attachLocalTrackToPeer(
    peer: PeerVoicePipeline,
    track: MediaStreamTrack | null
  ): Promise<void> {
    if (peer.pc.signalingState === 'closed') return;
    try {
      if (peer.audioTransceiver) {
        await peer.audioTransceiver.sender.replaceTrack(track);
        peer.audioTransceiver.direction = track ? 'sendrecv' : 'recvonly';
      } else if (track && this.localStream) {
        peer.pc.addTrack(track, this.localStream);
      }
    } catch {
      // Peer connection may still be closing or renegotiating
    }
  }

  /**
   * Synchronizes P2P mesh connections and 3D seat coordinates against latest room state.
   */
  public syncWithRoomState(selfPlayerId: string | null, room: ProjectedRoomState | null): void {
    if (!selfPlayerId || !room || typeof RTCPeerConnection === 'undefined') {
      this.closeAllPeers();
      this.selfPlayerId = selfPlayerId;
      return;
    }

    if (this.selfPlayerId && this.selfPlayerId !== selfPlayerId) {
      this.closeAllPeers();
    }
    this.selfPlayerId = selfPlayerId;

    const activePeerPositions = new Map<string, [number, number, number]>();

    for (const seat of room.seats) {
      if (!seat || !seat.online || seat.playerId === selfPlayerId) continue;
      activePeerPositions.set(seat.playerId, computeSeatWorldPosition(seat.seatIndex));
    }

    const onlineSpectators = room.spectators.filter(
      (s) => s.online && s.playerId !== selfPlayerId
    );
    onlineSpectators.forEach((spec, idx) => {
      if (!activePeerPositions.has(spec.playerId)) {
        activePeerPositions.set(
          spec.playerId,
          computeSpectatorWorldPosition(idx, onlineSpectators.length)
        );
      }
    });

    // Tear down disconnected peers
    for (const existingId of Array.from(this.peers.keys())) {
      if (!activePeerPositions.has(existingId)) {
        this.destroyPeer(existingId);
      }
    }

    // Ensure peer connections & update 3D Panner positions
    for (const [peerId, pos] of activePeerPositions.entries()) {
      const peer = this.ensurePeer(peerId, pos);
      this.updatePeerPannerPosition(peer, pos);
    }
  }

  private ensurePeer(peerId: string, initialPos: [number, number, number]): PeerVoicePipeline {
    const existing = this.peers.get(peerId);
    if (existing) return existing;

    const selfId = this.selfPlayerId ?? '';
    // Deterministic polite-peer tie-breaker avoids SDP offer glare
    const isPolite = selfId < peerId;

    const pc = new RTCPeerConnection({
      iceServers: getIceServers(),
    });

    let audioTransceiver: RTCRtpTransceiver | null = null;
    const localTrack = this.micEnabled ? (this.localStream?.getAudioTracks()[0] ?? null) : null;
    try {
      audioTransceiver = pc.addTransceiver(localTrack ?? 'audio', {
        direction: localTrack ? 'sendrecv' : 'recvonly',
        streams: this.localStream ? [this.localStream] : [],
      });
    } catch {
      if (localTrack && this.localStream) {
        pc.addTrack(localTrack, this.localStream);
      }
    }

    const pipeline: PeerVoicePipeline = {
      peerId,
      pc,
      isPolite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      audioTransceiver,
      keepaliveAudioEl: null,
      sourceNode: null,
      filterNode: null,
      pannerNode: null,
      analyserNode: null,
      gainNode: null,
      position: initialPos,
    };

    this.peers.set(peerId, pipeline);

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.sendSignalFn) {
        this.sendSignalFn(peerId, {
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    pc.onnegotiationneeded = async () => {
      if (!this.sendSignalFn || pc.signalingState === 'closed') return;
      try {
        pipeline.makingOffer = true;
        const offer = await pc.createOffer();
        if (pc.signalingState !== 'stable') return;
        await pc.setLocalDescription(offer);
        if (pc.localDescription) {
          this.sendSignalFn(peerId, {
            sdp: {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp,
            },
          });
        }
      } catch {
        // Glare or transient state handled by polite peer negotiation
      } finally {
        pipeline.makingOffer = false;
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      this.mountRemoteAudioGraph(pipeline, stream);
    };

    return pipeline;
  }

  public async handleIncomingSignal(fromPlayerId: string, rawPayload: unknown): Promise<void> {
    if (!this.selfPlayerId || typeof RTCPeerConnection === 'undefined') return;
    if (!isRecord(rawPayload)) return;

    const peer = this.ensurePeer(fromPlayerId, [0, SEATED_HEAD_Y, 0]);
    const { pc } = peer;
    if (pc.signalingState === 'closed') return;

    const rawSdp = isRecord(rawPayload.sdp) ? rawPayload.sdp : undefined;
    const rawCandidate = isRecord(rawPayload.candidate) ? rawPayload.candidate : undefined;

    try {
      if (rawSdp && typeof rawSdp.type === 'string') {
        const description: RTCSessionDescriptionInit = {
          type: rawSdp.type as RTCSdpType,
          sdp: typeof rawSdp.sdp === 'string' ? rawSdp.sdp : undefined,
        };

        const readyForOffer =
          !peer.makingOffer &&
          (pc.signalingState === 'stable' || peer.isSettingRemoteAnswerPending);
        const offerCollision = description.type === 'offer' && !readyForOffer;

        peer.ignoreOffer = !peer.isPolite && offerCollision;
        if (peer.ignoreOffer) return;

        peer.isSettingRemoteAnswerPending = description.type === 'answer';
        if (offerCollision && pc.signalingState === 'have-local-offer') {
          await pc.setLocalDescription({ type: 'rollback' });
        }
        await pc.setRemoteDescription(description);
        peer.isSettingRemoteAnswerPending = false;

        // Flush any ICE candidates queued before remoteDescription arrived
        if (peer.pendingCandidates.length > 0) {
          const queued = peer.pendingCandidates.splice(0, peer.pendingCandidates.length);
          for (const cand of queued) {
            await pc.addIceCandidate(cand).catch(() => {});
          }
        }

        if (description.type === 'offer' && this.sendSignalFn) {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (pc.localDescription) {
            this.sendSignalFn(fromPlayerId, {
              sdp: {
                type: pc.localDescription.type,
                sdp: pc.localDescription.sdp,
              },
            });
          }
        }
      } else if (rawCandidate) {
        const candidateInit: RTCIceCandidateInit = {
          candidate: typeof rawCandidate.candidate === 'string' ? rawCandidate.candidate : '',
          sdpMid:
            typeof rawCandidate.sdpMid === 'string' || rawCandidate.sdpMid === null
              ? rawCandidate.sdpMid
              : undefined,
          sdpMLineIndex:
            typeof rawCandidate.sdpMLineIndex === 'number' || rawCandidate.sdpMLineIndex === null
              ? rawCandidate.sdpMLineIndex
              : undefined,
          usernameFragment:
            typeof rawCandidate.usernameFragment === 'string' ||
            rawCandidate.usernameFragment === null
              ? rawCandidate.usernameFragment
              : undefined,
        };

        if (!pc.remoteDescription) {
          peer.pendingCandidates.push(candidateInit);
        } else if (!peer.ignoreOffer) {
          await pc.addIceCandidate(candidateInit).catch(() => {});
        }
      }
    } catch {
      peer.isSettingRemoteAnswerPending = false;
    }
  }

  private mountRemoteAudioGraph(peer: PeerVoicePipeline, stream: MediaStream): void {
    const ctx = getSharedAudioContext();
    if (!ctx) return;

    this.teardownPeerAudioNodes(peer);

    // Hidden muted <audio> element ensures Chromium continues pulling WebRTC audio frames
    if (typeof document !== 'undefined') {
      const audioEl = document.createElement('audio');
      audioEl.muted = true;
      audioEl.autoplay = true;
      audioEl.setAttribute('playsinline', 'true');
      audioEl.srcObject = stream;
      void audioEl.play().catch(() => {});
      peer.keepaliveAudioEl = audioEl;
    }

    const source = ctx.createMediaStreamSource(stream);

    // Warm speakeasy high-shelf acoustic softening
    const highShelf = ctx.createBiquadFilter();
    highShelf.type = 'highshelf';
    highShelf.frequency.setValueAtTime(3400, ctx.currentTime);
    highShelf.gain.setValueAtTime(-3.2, ctx.currentTime);

    // HRTF 3D spatial panner per docs/01 Section 3.2
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1.2;
    panner.rolloffFactor = 0.85;
    panner.maxDistance = 24;
    panner.coneInnerAngle = 360;
    panner.coneOuterAngle = 360;
    panner.coneOuterGain = 1;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.55;

    const gain = ctx.createGain();
    const userVol = this.peerVolumes.get(peer.peerId) ?? 1.0;
    gain.gain.setValueAtTime(this.soundMuted ? 0 : userVol, ctx.currentTime);

    source.connect(highShelf);
    highShelf.connect(panner);
    panner.connect(analyser);
    analyser.connect(gain);
    gain.connect(ctx.destination);

    peer.sourceNode = source;
    peer.filterNode = highShelf;
    peer.pannerNode = panner;
    peer.analyserNode = analyser;
    peer.gainNode = gain;

    this.updatePeerPannerPosition(peer, peer.position);
  }

  private updatePeerPannerPosition(
    peer: PeerVoicePipeline,
    pos: [number, number, number]
  ): void {
    peer.position = pos;
    const panner = peer.pannerNode;
    if (!panner) return;

    const now = panner.context.currentTime;
    if (panner.positionX && panner.positionY && panner.positionZ) {
      panner.positionX.setTargetAtTime(pos[0], now, 0.035);
      panner.positionY.setTargetAtTime(pos[1], now, 0.035);
      panner.positionZ.setTargetAtTime(pos[2], now, 0.035);
    } else {
      panner.setPosition(pos[0], pos[1], pos[2]);
    }
  }

  /**
   * Called at frame rate by @scene3d FirstPersonRig without mutating React state.
   */
  public updateListenerOrientation(
    pos: [number, number, number],
    forward: [number, number, number],
    up: [number, number, number]
  ): void {
    // Avoid creating AudioContext inside 60fps loop if no peers/mic exist yet
    if (this.peers.size === 0 && !this.micEnabled) return;
    const ctx = getSharedAudioContext();
    if (!ctx) return;

    const listener = ctx.listener;
    const now = ctx.currentTime;

    if (
      listener.positionX &&
      listener.positionY &&
      listener.positionZ &&
      listener.forwardX &&
      listener.forwardY &&
      listener.forwardZ &&
      listener.upX &&
      listener.upY &&
      listener.upZ
    ) {
      listener.positionX.setTargetAtTime(pos[0], now, 0.02);
      listener.positionY.setTargetAtTime(pos[1], now, 0.02);
      listener.positionZ.setTargetAtTime(pos[2], now, 0.02);
      listener.forwardX.setTargetAtTime(forward[0], now, 0.02);
      listener.forwardY.setTargetAtTime(forward[1], now, 0.02);
      listener.forwardZ.setTargetAtTime(forward[2], now, 0.02);
      listener.upX.setTargetAtTime(up[0], now, 0.02);
      listener.upY.setTargetAtTime(up[1], now, 0.02);
      listener.upZ.setTargetAtTime(up[2], now, 0.02);
    } else {
      listener.setPosition(pos[0], pos[1], pos[2]);
      listener.setOrientation(forward[0], forward[1], forward[2], up[0], up[1], up[2]);
    }
  }

  private applyAllPeerGains(): void {
    for (const peer of this.peers.values()) {
      if (!peer.gainNode) continue;
      const vol = this.peerVolumes.get(peer.peerId) ?? 1.0;
      const effective = this.soundMuted ? 0 : vol;
      peer.gainNode.gain.setTargetAtTime(effective, peer.gainNode.context.currentTime, 0.02);
    }
  }

  private ensureRmsLoop(): void {
    if (this.rmsTimerId !== null || typeof window === 'undefined') return;
    this.rmsTimerId = window.setInterval(() => {
      this.sampleAllRms();
    }, 85);
  }

  private computeNodeRms(analyser: AnalyserNode): number {
    const binCount = Math.min(analyser.fftSize, this.rmsScratch.length);
    analyser.getFloatTimeDomainData(this.rmsScratch);
    let sumSq = 0;
    for (let i = 0; i < binCount; i += 1) {
      const sample = this.rmsScratch[i] ?? 0;
      sumSq += sample * sample;
    }
    const rawRms = Math.sqrt(sumSq / Math.max(1, binCount));
    // Boost gentle conversational voice levels into clean 0..1 visual meter range
    const normalized = rawRms < 0.008 ? 0 : Math.min(1, rawRms * 4.2);
    return Math.round(normalized * 100) / 100;
  }

  private sampleAllRms(): void {
    if (!this.onRmsChangeFn) return;
    if (this.peers.size === 0 && !this.localAnalyserNode) {
      if (Object.keys(this.lastReportedRms).length > 0) {
        this.lastReportedRms = {};
        this.onRmsChangeFn({});
      }
      return;
    }

    const nextMap: Record<string, number> = {};
    if (this.selfPlayerId && this.localAnalyserNode && this.micEnabled) {
      nextMap[this.selfPlayerId] = this.computeNodeRms(this.localAnalyserNode);
    }
    for (const [peerId, peer] of this.peers.entries()) {
      if (peer.analyserNode) {
        nextMap[peerId] = this.computeNodeRms(peer.analyserNode);
      }
    }

    // Only dispatch to store if a level meaningfully changed so idle rooms cause 0 re-renders
    let changed =
      Object.keys(nextMap).length !== Object.keys(this.lastReportedRms).length;
    if (!changed) {
      for (const [id, level] of Object.entries(nextMap)) {
        const prev = this.lastReportedRms[id] ?? 0;
        if (Math.abs(level - prev) >= 0.02 || (level === 0 && prev !== 0)) {
          changed = true;
          break;
        }
      }
    }

    if (changed) {
      this.lastReportedRms = nextMap;
      this.onRmsChangeFn(nextMap);
    }
  }

  private teardownPeerAudioNodes(peer: PeerVoicePipeline): void {
    if (peer.keepaliveAudioEl) {
      peer.keepaliveAudioEl.pause();
      peer.keepaliveAudioEl.srcObject = null;
      peer.keepaliveAudioEl = null;
    }
    for (const node of [
      peer.sourceNode,
      peer.filterNode,
      peer.pannerNode,
      peer.analyserNode,
      peer.gainNode,
    ]) {
      if (node) {
        try {
          node.disconnect();
        } catch {
          // ignore
        }
      }
    }
    peer.sourceNode = null;
    peer.filterNode = null;
    peer.pannerNode = null;
    peer.analyserNode = null;
    peer.gainNode = null;
  }

  private destroyPeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.teardownPeerAudioNodes(peer);
    try {
      peer.pc.onicecandidate = null;
      peer.pc.onnegotiationneeded = null;
      peer.pc.ontrack = null;
      peer.pc.close();
    } catch {
      // ignore
    }
    this.peers.delete(peerId);
  }

  public closeAllPeers(): void {
    for (const peerId of Array.from(this.peers.keys())) {
      this.destroyPeer(peerId);
    }
  }

  public disposeAll(): void {
    this.closeAllPeers();
    this.disableLocalMic();
    if (this.rmsTimerId !== null && typeof window !== 'undefined') {
      window.clearInterval(this.rmsTimerId);
      this.rmsTimerId = null;
    }
  }
}

export const spatialVoice = new SpatialVoiceMesh();
