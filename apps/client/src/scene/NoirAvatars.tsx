import { useEffect, useMemo, useRef, useState } from 'react';
import { Html } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { AvatarConfig, FidgetKind, ProjectedRoomState, ProjectedSeatState } from '@noir-holdem/shared';
import { useGameStore } from '../store/useGameStore';
import {
  createCardCurlShaderMaterial,
  getSharedCardPlaneGeometry,
  updateCardMaterialAtlasCard,
} from './PeekableHoleCards';
import { SEAT_ANCHORS, getSeatAnchor, type SeatAnchor } from './tableGeometry';

const DEG2RAD = Math.PI / 180;
const SPRING_STIFFNESS = 140;
const SPRING_DAMPING = 22;

const UPPER_ARM_LEN = 0.255;
const FOREARM_LEN = 0.245;

const QUICK_TEXT_LABELS: Record<string, string> = {
  nice_hand: 'Nice hand.',
  bluffing: 'Smells like a bluff...',
  hurry: 'Clock is ticking, pal.',
  cheers: 'Cheers to the pot.',
  unlucky: 'Cold deck tonight.',
};

// Pre-allocated module-level scratch vectors for zero-allocation 2-bone IK & spring math
const _shoulderPos = new THREE.Vector3();
const _wristPos = new THREE.Vector3();
const _polePos = new THREE.Vector3();
const _elbowOut = new THREE.Vector3();
const _dirSW = new THREE.Vector3();
const _ortho = new THREE.Vector3();
const _segDir = new THREE.Vector3();
const _segMid = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);
const _segQuat = new THREE.Quaternion();

let cachedPinstripeTex: THREE.CanvasTexture | null = null;
function getPinstripeSuitTexture(): THREE.CanvasTexture {
  if (cachedPinstripeTex) return cachedPinstripeTex;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#1b1e26';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = 'rgba(182, 175, 160, 0.22)';
    for (let x = 4; x < 128; x += 12) {
      ctx.fillRect(x, 0, 1.5, 128);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.needsUpdate = true;
  cachedPinstripeTex = tex;
  return tex;
}

/**
 * Analytical 2-Bone IK solver computing elbow joint position `outElbow` from
 * shoulder `S`, target wrist `W`, and elbow pole hint `P` with zero heap allocations.
 */
function solveTwoBoneIk(
  S: THREE.Vector3,
  W: THREE.Vector3,
  P: THREE.Vector3,
  L1: number,
  L2: number,
  outElbow: THREE.Vector3,
): void {
  _dirSW.subVectors(W, S);
  const rawDist = _dirSW.length();
  const minDist = Math.abs(L1 - L2) + 0.01;
  const maxDist = L1 + L2 - 0.005;
  const d = Math.max(minDist, Math.min(maxDist, rawDist));

  if (rawDist > 0.0001) {
    _dirSW.divideScalar(rawDist);
  } else {
    _dirSW.set(0, -1, 0);
  }

  // Project pole vector perpendicular to S->W axis
  _ortho.subVectors(P, S);
  const proj = _ortho.dot(_dirSW);
  _ortho.addScaledVector(_dirSW, -proj);
  if (_ortho.lengthSq() < 0.00001) {
    _ortho.set(0, -1, -0.4).normalize();
  } else {
    _ortho.normalize();
  }

  const cosA = Math.max(-1, Math.min(1, (d * d + L1 * L1 - L2 * L2) / (2 * d * L1)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  outElbow
    .copy(S)
    .addScaledVector(_dirSW, L1 * cosA)
    .addScaledVector(_ortho, L1 * sinA);
}

function orientCylinderSegment(
  mesh: THREE.Object3D | null,
  start: THREE.Vector3,
  end: THREE.Vector3,
): void {
  if (!mesh) return;
  _segMid.addVectors(start, end).multiplyScalar(0.5);
  _segDir.subVectors(end, start);
  const len = _segDir.length();
  if (len > 0.0001) {
    _segDir.divideScalar(len);
    _segQuat.setFromUnitVectors(_upAxis, _segDir);
    mesh.position.copy(_segMid);
    mesh.quaternion.copy(_segQuat);
    mesh.scale.set(1, len, 1);
  }
}

interface SharedAvatarMaterials {
  shadowSkin: THREE.MeshStandardMaterial;
  shirtIvory: THREE.MeshLambertMaterial;
  silkTie: THREE.MeshLambertMaterial;
  hatDark: THREE.MeshStandardMaterial;
  hatBandGold: THREE.MeshStandardMaterial;
  tweedCap: THREE.MeshLambertMaterial;
  darkLens: THREE.MeshStandardMaterial;
  brassFrame: THREE.MeshStandardMaterial;
  maskSilk: THREE.MeshStandardMaterial;
  gloveLeather: THREE.MeshStandardMaterial;
  crystalGlass: THREE.MeshStandardMaterial;
  whiskeyAmber: THREE.MeshStandardMaterial;
  suits: Record<AvatarConfig['suitColor'], THREE.MeshStandardMaterial>;
}

function useSharedAvatarMaterials(): SharedAvatarMaterials {
  const mats = useMemo<SharedAvatarMaterials>(() => {
    const pinstripeTex = getPinstripeSuitTexture();
    return {
      shadowSkin: new THREE.MeshStandardMaterial({
        color: '#111116',
        roughness: 0.78,
        metalness: 0.05,
      }),
      shirtIvory: new THREE.MeshLambertMaterial({ color: '#e7dfd0' }),
      silkTie: new THREE.MeshLambertMaterial({ color: '#141218' }),
      hatDark: new THREE.MeshStandardMaterial({
        color: '#16161d',
        roughness: 0.62,
        metalness: 0.08,
      }),
      hatBandGold: new THREE.MeshStandardMaterial({
        color: '#b8923a',
        roughness: 0.36,
        metalness: 0.72,
      }),
      tweedCap: new THREE.MeshLambertMaterial({ color: '#28262b' }),
      darkLens: new THREE.MeshStandardMaterial({
        color: '#07080c',
        roughness: 0.12,
        metalness: 0.76,
      }),
      brassFrame: new THREE.MeshStandardMaterial({
        color: '#d4af37',
        roughness: 0.28,
        metalness: 0.85,
      }),
      maskSilk: new THREE.MeshStandardMaterial({
        color: '#1b1721',
        roughness: 0.55,
        metalness: 0.12,
      }),
      gloveLeather: new THREE.MeshStandardMaterial({
        color: '#1d1a1d',
        roughness: 0.56,
        metalness: 0.08,
      }),
      crystalGlass: new THREE.MeshStandardMaterial({
        color: '#e5eef7',
        transparent: true,
        opacity: 0.36,
        roughness: 0.14,
      }),
      whiskeyAmber: new THREE.MeshStandardMaterial({
        color: '#b45309',
        transparent: true,
        opacity: 0.82,
        roughness: 0.2,
      }),
      suits: {
        charcoal: new THREE.MeshStandardMaterial({ color: '#21242c', roughness: 0.74 }),
        burgundy: new THREE.MeshStandardMaterial({ color: '#4c1622', roughness: 0.70 }),
        navy: new THREE.MeshStandardMaterial({ color: '#17253b', roughness: 0.72 }),
        pinstripe: new THREE.MeshStandardMaterial({
          color: '#ffffff',
          map: pinstripeTex,
          roughness: 0.72,
        }),
      },
    };
  }, []);

  useEffect(() => {
    return () => {
      mats.shadowSkin.dispose();
      mats.shirtIvory.dispose();
      mats.silkTie.dispose();
      mats.hatDark.dispose();
      mats.hatBandGold.dispose();
      mats.tweedCap.dispose();
      mats.darkLens.dispose();
      mats.brassFrame.dispose();
      mats.maskSilk.dispose();
      mats.gloveLeather.dispose();
      mats.crystalGlass.dispose();
      mats.whiskeyAmber.dispose();
      Object.values(mats.suits).forEach((m) => m.dispose());
    };
  }, [mats]);

  return mats;
}

interface RemoteSeatAvatarProps {
  seat: ProjectedSeatState;
  anchor: SeatAnchor;
  roomState: ProjectedRoomState;
  mats: SharedAvatarMaterials;
  maxAniso: number;
}

function RemoteSeatAvatar({
  seat,
  anchor,
  roomState,
  mats,
  maxAniso,
}: RemoteSeatAvatarProps): JSX.Element {
  const peerLook = useGameStore((s) => s.peerLooks[seat.seatIndex]);
  const peerFidget = useGameStore((s) => s.peerFidgets[seat.seatIndex]);
  const voiceRms = useGameStore((s) => s.peerVoiceRms[seat.playerId] ?? 0);

  const cardGeo = useMemo(() => getSharedCardPlaneGeometry(), []);
  const cardMat0 = useMemo(() => createCardCurlShaderMaterial(maxAniso, false), [maxAniso]);
  const cardMat1 = useMemo(() => createCardCurlShaderMaterial(maxAniso, false), [maxAniso]);
  const voiceRingMat = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        color: '#f5cb5c',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
      }),
    [],
  );

  useEffect(() => {
    return () => {
      cardMat0.dispose();
      cardMat1.dispose();
      voiceRingMat.dispose();
    };
  }, [cardMat0, cardMat1, voiceRingMat]);

  const card0 = seat.holeCards?.[0] ?? null;
  const card1 = seat.holeCards?.[1] ?? null;
  useEffect(() => {
    updateCardMaterialAtlasCard(cardMat0, card0, maxAniso);
    updateCardMaterialAtlasCard(cardMat1, card1, maxAniso);
  }, [cardMat0, cardMat1, card0, card1, maxAniso]);

  const [turnPct, setTurnPct] = useState(100);
  const isActing = roomState.actingSeat === seat.seatIndex;

  // Lightweight 5Hz countdown bar update ONLY for the single currently acting remote seat
  useEffect(() => {
    if (!isActing || !roomState.turnDeadlineMs) {
      setTurnPct(100);
      return;
    }
    const totalMs = Math.max(5000, roomState.config.turnSeconds * 1000);
    const tick = () => {
      const rem = Math.max(0, (roomState.turnDeadlineMs ?? Date.now()) - Date.now());
      setTurnPct(Math.min(100, Math.round((rem / totalMs) * 100)));
    };
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [isActing, roomState.turnDeadlineMs, roomState.config.turnSeconds]);

  const torsoGroupRef = useRef<THREE.Group>(null);
  const headGroupRef = useRef<THREE.Group>(null);
  const leftUpperArmRef = useRef<THREE.Mesh>(null);
  const leftForearmRef = useRef<THREE.Mesh>(null);
  const leftHandRef = useRef<THREE.Group>(null);
  const rightUpperArmRef = useRef<THREE.Mesh>(null);
  const rightForearmRef = useRef<THREE.Mesh>(null);
  const rightHandRef = useRef<THREE.Group>(null);
  const whiskeyGlassRef = useRef<THREE.Group>(null);
  const voiceRingRef = useRef<THREE.Mesh>(null);
  const cardMesh0Ref = useRef<THREE.Mesh>(null);
  const cardMesh1Ref = useRef<THREE.Mesh>(null);

  const springRef = useRef({
    yawDeg: 0,
    yawVel: 0,
    pitchDeg: -6,
    pitchVel: 0,
    lwX: 0.145,
    lwY: 0.032,
    lwZ: 0.24,
    rwX: -0.145,
    rwY: 0.032,
    rwZ: 0.24,
    fidgetKind: null as FidgetKind | null,
    fidgetStartAt: -10,
    lastFidgetSeq: 0,
    cardCurl0: 0,
    cardFlip0: 0,
    cardFlip1: 0,
  });

  useFrame((state, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const t = state.clock.elapsedTime;
    const sp = springRef.current;

    // Trigger new fidget reaction when seq advances
    if (peerFidget && peerFidget.seq !== sp.lastFidgetSeq) {
      sp.lastFidgetSeq = peerFidget.seq;
      sp.fidgetKind = peerFidget.kind;
      sp.fidgetStartAt = t;
    }

    const fidgetAge = t - sp.fidgetStartAt;
    const activeFidget = fidgetAge >= 0 && fidgetAge < 1.45 ? sp.fidgetKind : null;

    // 1. Dequantize peer head look (-127..127 -> yaw [-110..110], pitch [-45..45])
    let targetYawDeg = peerLook ? (peerLook.y / 127) * 110 : 0;
    let targetPitchDeg = peerLook ? (peerLook.p / 127) * 45 : -6;

    // Remote Peek Tell: head pitches down -18 deg toward personal felt!
    if (seat.isPeeking) {
      targetYawDeg *= 0.22;
      targetPitchDeg = -18;
    } else if (activeFidget === 'SHRUG') {
      targetYawDeg += Math.sin(fidgetAge * 6) * 8;
      targetPitchDeg = 4;
    }

    // Voice RMS speech cadence head nod (> 0.04 RMS threshold)
    const isSpeaking = voiceRms > 0.04;
    if (isSpeaking) {
      const nod = Math.sin(t * 13.5 + seat.seatIndex * 1.7) * Math.min(1, voiceRms * 3.8) * 4.5;
      targetPitchDeg += nod;
    }

    // Critical-damped 2nd-order spring integration (stiffness = 140, damping = 22), 2x sub-stepped
    const subDt = dt * 0.5;
    for (let step = 0; step < 2; step += 1) {
      const ay =
        -SPRING_STIFFNESS * (sp.yawDeg - targetYawDeg) - SPRING_DAMPING * sp.yawVel;
      sp.yawVel += ay * subDt;
      sp.yawDeg += sp.yawVel * subDt;

      const ap =
        -SPRING_STIFFNESS * (sp.pitchDeg - targetPitchDeg) - SPRING_DAMPING * sp.pitchVel;
      sp.pitchVel += ap * subDt;
      sp.pitchDeg += sp.pitchVel * subDt;
    }

    // 0.25 Hz natural breathing
    const breath = Math.sin(t * Math.PI * 2 * 0.25 + seat.seatIndex * 1.13);
    const shrugLift =
      activeFidget === 'SHRUG' ? Math.sin((fidgetAge / 1.45) * Math.PI) * 0.032 : 0;

    if (torsoGroupRef.current) {
      const foldLeanBack = seat.status === 'FOLDED' ? -0.06 : 0;
      torsoGroupRef.current.position.set(0, breath * 0.004 + shrugLift, foldLeanBack);
      torsoGroupRef.current.rotation.x = seat.isPeeking ? 0.08 : seat.status === 'FOLDED' ? -0.06 : 0;
    }

    if (headGroupRef.current) {
      headGroupRef.current.position.set(0, 0.43 + breath * 0.003 + shrugLift * 0.5, 0.02);
      // Avatar local +Z faces table center: +yawDeg turns toward avatar's right (-Y rotation), -pitchDeg pitches nose down (+X rotation)
      headGroupRef.current.rotation.set(
        (-sp.pitchDeg + breath * 0.35) * DEG2RAD,
        -sp.yawDeg * DEG2RAD,
        activeFidget === 'SHRUG' ? Math.sin((fidgetAge / 1.45) * Math.PI) * 0.12 : 0,
      );
    }

    // 2. Target Left & Right Hand positions in avatar-local coordinates (+Z = inward to table, +X = avatar left, -X = avatar right)
    // Note: avatarRootPos is 0.30m outside felt edge; personalFeltPos is 0.195m inside felt edge => z_cards ≈ 0.495m!
    let targetLwX = 0.15;
    let targetLwY = 0.038;
    let targetLwZ = 0.25;

    let targetRwX = -0.15;
    let targetRwY = 0.038;
    let targetRwZ = 0.25;

    if (seat.isPeeking && seat.holeCards && seat.status !== 'FOLDED') {
      // Both hands move forward to cup/shield their hole cards!
      targetLwX = 0.076;
      targetLwY = 0.024;
      targetLwZ = 0.465;

      targetRwX = -0.076;
      targetRwY = 0.024;
      targetRwZ = 0.465;
    } else if (activeFidget === 'CHIP_SHUFFLE') {
      // Right hand riffles chips at their personal chip tray (-0.175, z = 0.48)
      targetRwX = -0.175 + Math.sin(fidgetAge * 24) * 0.012;
      targetRwY = 0.042 + Math.abs(Math.cos(fidgetAge * 24)) * 0.014;
      targetRwZ = 0.475;
    } else if (activeFidget === 'SIP_DRINK') {
      // Left hand lifts crystal whiskey glass from (+0.175, 0.03, 0.525) up to mouth (+0.04, 0.38, 0.14)
      const s = Math.sin((fidgetAge / 1.45) * Math.PI);
      const sSmooth = s * s;
      targetLwX = THREE.MathUtils.lerp(0.175, 0.045, sSmooth);
      targetLwY = THREE.MathUtils.lerp(0.035, 0.37, sSmooth);
      targetLwZ = THREE.MathUtils.lerp(0.515, 0.145, sSmooth);
    } else if (activeFidget === 'KNOCK_TABLE') {
      // Right hand taps velvet twice
      const tap = Math.abs(Math.sin(fidgetAge * Math.PI * 3.5));
      targetRwX = -0.065;
      targetRwY = 0.018 + (1 - tap) * 0.04;
      targetRwZ = 0.44;
    } else if (activeFidget === 'SHRUG') {
      const s = Math.sin((fidgetAge / 1.45) * Math.PI);
      targetLwX = 0.25;
      targetLwY = 0.04 + s * 0.16;
      targetLwZ = 0.20;
      targetRwX = -0.25;
      targetRwY = 0.04 + s * 0.16;
      targetRwZ = 0.20;
    }

    const handAlpha = 1 - Math.exp(-14 * dt);
    sp.lwX += (targetLwX - sp.lwX) * handAlpha;
    sp.lwY += (targetLwY - sp.lwY) * handAlpha;
    sp.lwZ += (targetLwZ - sp.lwZ) * handAlpha;
    sp.rwX += (targetRwX - sp.rwX) * handAlpha;
    sp.rwY += (targetRwY - sp.rwY) * handAlpha;
    sp.rwZ += (targetRwZ - sp.rwZ) * handAlpha;

    // Solve analytical 2-bone IK for Left Arm
    _shoulderPos.set(0.185, 0.33 + shrugLift, 0.01);
    _wristPos.set(sp.lwX, sp.lwY, sp.lwZ);
    _polePos.set(0.32, 0.12, -0.14);
    solveTwoBoneIk(_shoulderPos, _wristPos, _polePos, UPPER_ARM_LEN, FOREARM_LEN, _elbowOut);
    orientCylinderSegment(leftUpperArmRef.current, _shoulderPos, _elbowOut);
    orientCylinderSegment(leftForearmRef.current, _elbowOut, _wristPos);
    if (leftHandRef.current) {
      leftHandRef.current.position.copy(_wristPos);
      leftHandRef.current.rotation.set(
        0,
        seat.isPeeking ? -0.45 : 0,
        activeFidget === 'SHRUG' ? -0.5 : 0,
      );
    }

    // Solve analytical 2-bone IK for Right Arm
    _shoulderPos.set(-0.185, 0.33 + shrugLift, 0.01);
    _wristPos.set(sp.rwX, sp.rwY, sp.rwZ);
    _polePos.set(-0.32, 0.12, -0.14);
    solveTwoBoneIk(_shoulderPos, _wristPos, _polePos, UPPER_ARM_LEN, FOREARM_LEN, _elbowOut);
    orientCylinderSegment(rightUpperArmRef.current, _shoulderPos, _elbowOut);
    orientCylinderSegment(rightForearmRef.current, _elbowOut, _wristPos);
    if (rightHandRef.current) {
      rightHandRef.current.position.copy(_wristPos);
      rightHandRef.current.rotation.set(
        0,
        seat.isPeeking ? 0.45 : 0,
        activeFidget === 'SHRUG' ? 0.5 : 0,
      );
    }

    // Sync remote player's crystal whiskey glass on table / during SIP_DRINK
    if (whiskeyGlassRef.current) {
      if (activeFidget === 'SIP_DRINK') {
        whiskeyGlassRef.current.position.set(sp.lwX - 0.015, sp.lwY - 0.01, sp.lwZ + 0.015);
        whiskeyGlassRef.current.rotation.x = -0.45 * Math.sin((fidgetAge / 1.45) * Math.PI);
      } else {
        whiskeyGlassRef.current.position.set(0.175, 0.001, 0.525);
        whiskeyGlassRef.current.rotation.x = 0;
      }
    }

    // 3. Pulsing Warm-Gold Voice RMS Ring on 3D nameplate
    if (voiceRingRef.current) {
      if (isSpeaking) {
        voiceRingRef.current.visible = true;
        const pulse = 1 + Math.sin(t * 10) * 0.08 + Math.min(0.25, voiceRms * 0.8);
        voiceRingRef.current.scale.set(pulse, pulse, 1);
        voiceRingMat.opacity = Math.min(0.92, 0.38 + voiceRms * 1.8);
      } else {
        voiceRingMat.opacity *= Math.exp(-10 * dt);
        if (voiceRingMat.opacity < 0.02) {
          voiceRingRef.current.visible = false;
        }
      }
    }

    // 4. Remote Hole Cards: 15-deg dark occluded corner lift during `isPeeking`, or full flip when revealed!
    const hasCards = Boolean(seat.holeCards) && seat.status !== 'FOLDED';
    if (cardMesh0Ref.current && cardMesh1Ref.current) {
      cardMesh0Ref.current.visible = hasCards;
      cardMesh1Ref.current.visible = hasCards;

      if (hasCards) {
        const flip0Target = card0 && card0 !== 'HIDDEN' ? 1 : 0;
        const flip1Target = card1 && card1 !== 'HIDDEN' ? 1 : 0;
        // Remote peek tell lifts one card corner ~15 deg (`uCurlAmount = 0.36`) with dark occluded 'HIDDEN' stock!
        const curl0Target = seat.isPeeking && flip0Target === 0 ? 0.36 : 0;

        sp.cardFlip0 += (flip0Target - sp.cardFlip0) * (1 - Math.exp(-11 * dt));
        sp.cardFlip1 += (flip1Target - sp.cardFlip1) * (1 - Math.exp(-11 * dt));
        sp.cardCurl0 += (curl0Target - sp.cardCurl0) * (1 - Math.exp(-16 * dt));

        cardMat0.uniforms.uFlipProgress!.value = sp.cardFlip0;
        cardMat0.uniforms.uCurlAmount!.value = sp.cardCurl0;
        // Curl angle +3*PI/4 curls the corner closest to the remote avatar (facing away from table center!)
        cardMat0.uniforms.uCurlAngle!.value = Math.PI * 0.75;

        cardMat1.uniforms.uFlipProgress!.value = sp.cardFlip1;
        cardMat1.uniforms.uCurlAmount!.value = 0;
      }
    }
  });

  const suitMat = mats.suits[seat.avatar.suitColor] ?? mats.suits.charcoal;
  const isHost = roomState.hostPlayerId === seat.playerId;
  const isBtn = roomState.dealerSeat === seat.seatIndex;
  const isSb = roomState.smallBlindSeat === seat.seatIndex;
  const isBb = roomState.bigBlindSeat === seat.seatIndex;

  const activeBanterText =
    peerFidget?.quickTextId && QUICK_TEXT_LABELS[peerFidget.quickTextId]
      ? QUICK_TEXT_LABELS[peerFidget.quickTextId]
      : peerFidget?.quickTextId ?? null;

  return (
    <group
      name={`noir-avatar-seat-${seat.seatIndex}`}
      position={anchor.avatarRootPos}
      rotation={[0, anchor.avatarFacingYawRad, 0]}
    >
      {/* Vintage Leather Chair Back Silhouette */}
      <mesh position={[0, 0.22, -0.13]} material={mats.hatDark} castShadow={false}>
        <boxGeometry args={[0.42, 0.52, 0.05]} />
      </mesh>

      {/* Breathing Suit Torso, Collar & Silk Tie */}
      <group ref={torsoGroupRef}>
        {/* Tailored Suit Chest */}
        <mesh position={[0, 0.17, 0]} material={suitMat} castShadow={false}>
          <cylinderGeometry args={[0.175, 0.155, 0.36, 14]} />
        </mesh>
        {/* Broad 1920s Suit Shoulders */}
        <mesh position={[0, 0.32, 0]} material={suitMat} castShadow={false}>
          <boxGeometry args={[0.40, 0.075, 0.18]} />
        </mesh>
        {/* Crisp Ivory Dress Shirt V-Collar */}
        <mesh
          position={[0, 0.27, 0.135]}
          rotation={[0.22, 0, Math.PI]}
          material={mats.shirtIvory}
          castShadow={false}
        >
          <coneGeometry args={[0.068, 0.14, 3]} />
        </mesh>
        {/* Noir Silk Tie */}
        <mesh
          position={[0, 0.23, 0.152]}
          rotation={[-0.12, 0, 0]}
          material={mats.silkTie}
          castShadow={false}
        >
          <boxGeometry args={[0.028, 0.15, 0.012]} />
        </mesh>
        {/* Neck Silhouette */}
        <mesh position={[0, 0.37, 0.01]} material={mats.shadowSkin} castShadow={false}>
          <cylinderGeometry args={[0.052, 0.062, 0.09, 12]} />
        </mesh>
      </group>

      {/* Spring-Driven Noir Head + Modular Hat, Dark Glasses & Mask */}
      <group ref={headGroupRef} position={[0, 0.43, 0.02]}>
        {/* Faceted Noir Head Silhouette */}
        <mesh position={[0, 0.045, 0]} material={mats.shadowSkin} castShadow={false}>
          <sphereGeometry args={[0.098, 16, 14]} />
        </mesh>
        <mesh position={[0, -0.01, 0.015]} material={mats.shadowSkin} castShadow={false}>
          <cylinderGeometry args={[0.078, 0.056, 0.095, 12]} />
        </mesh>

        {/* === HAT ACCESSORY (`fedora` | `bowler` | `flatcap` | `none`) === */}
        {seat.avatar.hat === 'fedora' && (
          <group position={[0, 0.105, 0.005]} rotation={[0.07, 0, 0]}>
            {/* Wide tilted fedora brim */}
            <mesh material={mats.hatDark} scale={[1.0, 1.0, 1.12]} castShadow={false}>
              <cylinderGeometry args={[0.175, 0.182, 0.009, 24]} />
            </mesh>
            {/* Satin gold ribbon band */}
            <mesh position={[0, 0.016, 0]} material={mats.hatBandGold} castShadow={false}>
              <cylinderGeometry args={[0.103, 0.106, 0.022, 20]} />
            </mesh>
            {/* Tapered pinched crown */}
            <mesh position={[0, 0.052, 0]} material={mats.hatDark} castShadow={false}>
              <cylinderGeometry args={[0.082, 0.103, 0.082, 20]} />
            </mesh>
          </group>
        )}

        {seat.avatar.hat === 'bowler' && (
          <group position={[0, 0.108, 0]}>
            <mesh material={mats.hatDark} castShadow={false}>
              <cylinderGeometry args={[0.142, 0.148, 0.012, 24]} />
            </mesh>
            <mesh position={[0, 0.014, 0]} material={mats.hatBandGold} castShadow={false}>
              <cylinderGeometry args={[0.102, 0.104, 0.018, 20]} />
            </mesh>
            <mesh position={[0, 0.022, 0]} material={mats.hatDark} castShadow={false}>
              <sphereGeometry args={[0.101, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55]} />
            </mesh>
          </group>
        )}

        {seat.avatar.hat === 'flatcap' && (
          <group position={[0, 0.104, 0.015]}>
            {/* Sloped tweed crown */}
            <mesh
              position={[0, 0.018, -0.01]}
              rotation={[0.16, 0, 0]}
              scale={[1.02, 0.46, 1.18]}
              material={mats.tweedCap}
              castShadow={false}
            >
              <sphereGeometry args={[0.108, 16, 12]} />
            </mesh>
            {/* Stitched forward visor peak */}
            <mesh
              position={[0, 0.002, 0.082]}
              rotation={[0.12, 0, 0]}
              scale={[0.92, 1, 0.68]}
              material={mats.hatDark}
              castShadow={false}
            >
              <cylinderGeometry args={[0.105, 0.108, 0.008, 16]} />
            </mesh>
          </group>
        )}

        {/* === GLOSSY DARK GLASSES (`aviator` | `round` | `clubmaster`) === */}
        {seat.avatar.glasses === 'aviator' && (
          <group position={[0, 0.048, 0.092]}>
            <mesh
              position={[-0.036, -0.002, 0]}
              rotation={[Math.PI / 2, 0, 0]}
              scale={[1.15, 1, 0.95]}
              material={mats.darkLens}
              castShadow={false}
            >
              <cylinderGeometry args={[0.024, 0.024, 0.006, 16]} />
            </mesh>
            <mesh
              position={[0.036, -0.002, 0]}
              rotation={[Math.PI / 2, 0, 0]}
              scale={[1.15, 1, 0.95]}
              material={mats.darkLens}
              castShadow={false}
            >
              <cylinderGeometry args={[0.024, 0.024, 0.006, 16]} />
            </mesh>
            {/* Double brass aviator nose bridge */}
            <mesh position={[0, 0.012, 0.002]} material={mats.brassFrame} castShadow={false}>
              <boxGeometry args={[0.086, 0.003, 0.004]} />
            </mesh>
            <mesh position={[0, 0.002, 0.002]} material={mats.brassFrame} castShadow={false}>
              <boxGeometry args={[0.024, 0.003, 0.004]} />
            </mesh>
          </group>
        )}

        {seat.avatar.glasses === 'round' && (
          <group position={[0, 0.048, 0.092]}>
            <mesh
              position={[-0.034, 0, 0]}
              rotation={[Math.PI / 2, 0, 0]}
              material={mats.darkLens}
              castShadow={false}
            >
              <cylinderGeometry args={[0.021, 0.021, 0.006, 18]} />
            </mesh>
            <mesh
              position={[0.034, 0, 0]}
              rotation={[Math.PI / 2, 0, 0]}
              material={mats.darkLens}
              castShadow={false}
            >
              <cylinderGeometry args={[0.021, 0.021, 0.006, 18]} />
            </mesh>
            <mesh position={[0, 0.003, 0.002]} material={mats.brassFrame} castShadow={false}>
              <boxGeometry args={[0.026, 0.0035, 0.004]} />
            </mesh>
          </group>
        )}

        {seat.avatar.glasses === 'clubmaster' && (
          <group position={[0, 0.048, 0.092]}>
            <mesh position={[-0.035, -0.002, 0]} material={mats.darkLens} castShadow={false}>
              <boxGeometry args={[0.044, 0.030, 0.006]} />
            </mesh>
            <mesh position={[0.035, -0.002, 0]} material={mats.darkLens} castShadow={false}>
              <boxGeometry args={[0.044, 0.030, 0.006]} />
            </mesh>
            {/* Bold Art-Deco browline + gold bridge */}
            <mesh position={[-0.035, 0.013, 0.002]} material={mats.hatDark} castShadow={false}>
              <boxGeometry args={[0.048, 0.007, 0.008]} />
            </mesh>
            <mesh position={[0.035, 0.013, 0.002]} material={mats.hatDark} castShadow={false}>
              <boxGeometry args={[0.048, 0.007, 0.008]} />
            </mesh>
            <mesh position={[0, 0.008, 0.002]} material={mats.brassFrame} castShadow={false}>
              <boxGeometry args={[0.024, 0.004, 0.005]} />
            </mesh>
          </group>
        )}

        {/* === MYSTERIOUS MASK (`half` | `domino` | `none`) === */}
        {seat.avatar.mask === 'half' && (
          <mesh
            position={[0, -0.008, 0.042]}
            rotation={[0.08, 0, 0]}
            material={mats.maskSilk}
            castShadow={false}
          >
            <cylinderGeometry
              args={[0.082, 0.062, 0.082, 14, 1, false, -Math.PI * 0.48, Math.PI * 0.96]}
            />
          </mesh>
        )}

        {seat.avatar.mask === 'domino' && (
          <mesh position={[0, 0.048, 0.085]} material={mats.maskSilk} castShadow={false}>
            <boxGeometry args={[0.145, 0.048, 0.018]} />
          </mesh>
        )}
      </group>

      {/* Analytical 2-Bone IK Articulated Arms & Expressive Hands */}
      <mesh ref={leftUpperArmRef} material={suitMat} castShadow={false}>
        <cylinderGeometry args={[0.036, 0.032, 1, 10]} />
      </mesh>
      <mesh ref={leftForearmRef} material={suitMat} castShadow={false}>
        <cylinderGeometry args={[0.031, 0.027, 1, 10]} />
      </mesh>
      <group ref={leftHandRef}>
        <mesh position={[0, 0, -0.022]} material={mats.shirtIvory} castShadow={false}>
          <boxGeometry args={[0.032, 0.030, 0.018]} />
        </mesh>
        <mesh position={[0, 0, 0.016]} material={mats.gloveLeather} castShadow={false}>
          <boxGeometry args={[0.030, 0.022, 0.056]} />
        </mesh>
      </group>

      <mesh ref={rightUpperArmRef} material={suitMat} castShadow={false}>
        <cylinderGeometry args={[0.036, 0.032, 1, 10]} />
      </mesh>
      <mesh ref={rightForearmRef} material={suitMat} castShadow={false}>
        <cylinderGeometry args={[0.031, 0.027, 1, 10]} />
      </mesh>
      <group ref={rightHandRef}>
        <mesh position={[0, 0, -0.022]} material={mats.shirtIvory} castShadow={false}>
          <boxGeometry args={[0.032, 0.030, 0.018]} />
        </mesh>
        <mesh position={[0, 0, 0.016]} material={mats.gloveLeather} castShadow={false}>
          <boxGeometry args={[0.030, 0.022, 0.056]} />
        </mesh>
      </group>

      {/* Remote Player's Crystal Whiskey Rocks Glass */}
      <group ref={whiskeyGlassRef} position={[0.175, 0.001, 0.525]}>
        <mesh position={[0, 0.022, 0]} material={mats.whiskeyAmber} castShadow={false}>
          <cylinderGeometry args={[0.025, 0.023, 0.022, 10]} />
        </mesh>
        <mesh position={[0, 0.035, 0]} material={mats.crystalGlass} castShadow={false}>
          <cylinderGeometry args={[0.029, 0.026, 0.062, 10]} />
        </mesh>
      </group>

      {/* Remote Player's 2 Hole Cards on Velvet (with 15-deg occluded peek tell or showdown flip) */}
      <mesh
        ref={cardMesh0Ref}
        position={[0.035, 0.002, 0.495]}
        rotation={[0, 0.05, 0]}
        geometry={cardGeo}
        material={cardMat0}
        castShadow={false}
        receiveShadow={false}
        visible={false}
      />
      <mesh
        ref={cardMesh1Ref}
        position={[-0.035, 0.0026, 0.495]}
        rotation={[0, -0.05, 0]}
        geometry={cardGeo}
        material={cardMat1}
        castShadow={false}
        receiveShadow={false}
        visible={false}
      />

      {/* Pulsing Warm-Gold Voice RMS Ring on 3D Tabletop Nameplate */}
      <mesh
        ref={voiceRingRef}
        position={[0, 0.003, 0.37]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={voiceRingMat}
        castShadow={false}
        visible={false}
      >
        <ringGeometry args={[0.065, 0.088, 28]} />
      </mesh>

      {/* Crisp Noir Seat Badge (Nickname, Stack, Current Bet, Turn Timer, Status & All-in Equity%) */}
      <Html
        position={[0, 0.14, 0.34]}
        center
        distanceFactor={2.35}
        style={{ pointerEvents: 'none', userSelect: 'none' }}
      >
        <div
          className={`min-w-[126px] rounded-lg border px-2.5 py-1.5 text-center backdrop-blur-md transition-all ${
            isActing
              ? 'border-amber-300 bg-zinc-950/92 shadow-[0_0_16px_rgba(245,158,11,0.45)]'
              : voiceRms > 0.04
                ? 'border-amber-400/80 bg-zinc-950/88 shadow-[0_0_12px_rgba(251,191,36,0.35)]'
                : seat.status === 'FOLDED'
                  ? 'border-zinc-700/50 bg-zinc-950/65 opacity-65'
                  : 'border-amber-500/35 bg-zinc-950/82'
          }`}
        >
          {/* Quick Banter Speech Pill */}
          {activeBanterText && (
            <div className="mb-1 rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] italic text-amber-200">
              “{activeBanterText}”
            </div>
          )}

          {/* Header row: Role Tags + Nickname */}
          <div className="flex items-center justify-center gap-1 text-xs font-bold text-amber-100 whitespace-nowrap">
            {isHost && <span className="text-[10px] text-amber-400">★</span>}
            <span>{seat.nickname}</span>
            {isBtn && (
              <span className="rounded bg-amber-300 px-1 text-[9px] font-black text-black">D</span>
            )}
            {isSb && (
              <span className="rounded bg-zinc-700 px-1 text-[9px] text-amber-200">SB</span>
            )}
            {isBb && (
              <span className="rounded bg-zinc-700 px-1 text-[9px] text-amber-200">BB</span>
            )}
          </div>

          {/* Stack & Street Bet Row */}
          <div className="mt-0.5 flex items-center justify-center gap-1.5 text-[11px] font-semibold">
            <span className="text-amber-300">{seat.stack}</span>
            {seat.currentBet > 0 && (
              <span className="rounded bg-emerald-950/90 border border-emerald-500/40 px-1.5 text-[10px] text-emerald-300">
                Bet {seat.currentBet}
              </span>
            )}
          </div>

          {/* Status / Peek Tell / Last Action / Live All-In Equity% */}
          <div className="mt-0.5 flex flex-wrap items-center justify-center gap-1">
            {!seat.online && (
              <span className="rounded bg-red-950/90 px-1.5 text-[9px] font-bold text-red-300">
                OFFLINE
              </span>
            )}
            {seat.sitOut && (
              <span className="rounded bg-zinc-800 px-1.5 text-[9px] text-zinc-300">SIT OUT</span>
            )}
            {seat.status === 'FOLDED' && (
              <span className="rounded bg-zinc-800/90 px-1.5 text-[9px] font-semibold text-zinc-400">
                FOLDED
              </span>
            )}
            {seat.status === 'ALL_IN' && (
              <span className="rounded bg-amber-500/90 px-1.5 text-[9px] font-black text-black">
                ALL-IN
              </span>
            )}
            {seat.isPeeking && seat.status !== 'FOLDED' && (
              <span className="rounded bg-amber-900/80 border border-amber-400/40 px-1.5 text-[9px] text-amber-200">
                PEEKING
              </span>
            )}
            {seat.lastAction && seat.status !== 'FOLDED' && seat.status !== 'ALL_IN' && (
              <span className="rounded bg-zinc-800/90 px-1.5 text-[9px] uppercase text-amber-200/90">
                {seat.lastAction.action}
                {seat.lastAction.amount ? ` ${seat.lastAction.amount}` : ''}
              </span>
            )}
            {typeof seat.equityPct === 'number' && roomState.phase === 'ALLIN_RUNOUT' && (
              <span className="rounded bg-crimson-950 bg-red-950/95 border border-amber-300/70 px-1.5 text-[10px] font-black text-amber-200">
                {seat.equityPct.toFixed(1)}%
              </span>
            )}
          </div>

          {/* Active Turn Countdown Bar */}
          {isActing && (
            <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-zinc-800">
              <div
                className="h-full bg-amber-400 transition-all duration-200"
                style={{ width: `${turnPct}%` }}
              />
            </div>
          )}
        </div>
      </Html>
    </group>
  );
}

export function NoirAvatars(): JSX.Element | null {
  const { gl } = useThree();
  const maxAniso = useMemo(() => Math.min(8, gl.capabilities.getMaxAnisotropy() || 4), [gl]);

  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const roomState = useGameStore((s) => s.roomState);
  const mats = useSharedAvatarMaterials();

  if (!roomState) return null;

  return (
    <group name="noir-avatars-ring">
      {SEAT_ANCHORS.map((anchor) => {
        const seat = roomState.seats[anchor.seatIndex];
        if (!seat) return null;
        // Hide local player's own upper-body silhouette so first-person camera at eyePos is unobstructed
        if (selfPlayerId && seat.playerId === selfPlayerId) {
          return null;
        }
        return (
          <RemoteSeatAvatar
            key={seat.seatIndex}
            seat={seat}
            anchor={anchor}
            roomState={roomState}
            mats={mats}
            maxAniso={maxAniso}
          />
        );
      })}
    </group>
  );
}
