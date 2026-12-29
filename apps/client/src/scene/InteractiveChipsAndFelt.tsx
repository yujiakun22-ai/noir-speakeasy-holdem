import { useEffect, useMemo, useRef, useState } from 'react';
import { Html } from '@react-three/drei';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { computeDraftBetBounds, useGameStore } from '../store/useGameStore';
import { getChipTopTexture } from './cardAtlas';
import {
  BETTING_LINE_A,
  BETTING_LINE_B,
  DEALER_SHOE_POS,
  SEAT_ANCHORS,
  TABLE_SEMI_MAJOR_A,
  TABLE_SEMI_MINOR_B,
  TABLE_Y,
  chipTrayHoverState,
  getSeatAnchor,
  isInsideBettingLine,
  localGestureAnimState,
} from './tableGeometry';

const CHIP_RADIUS = 0.0195; // 39mm standard casino clay chip
const CHIP_THICKNESS = 0.0033;
const MAX_CHIP_INSTANCES = 640;

interface ChipDenomSpec {
  value: number;
  hex: string;
  label: string;
}

const CHIP_DENOMS: readonly ChipDenomSpec[] = [
  { value: 1000, hex: '#d4af37', label: '1K' },
  { value: 500, hex: '#7e22ce', label: '500' },
  { value: 100, hex: '#27272a', label: '100' },
  { value: 25, hex: '#15803d', label: '25' },
  { value: 5, hex: '#b91c1c', label: '5' },
  { value: 1, hex: '#e7e0d0', label: '1' },
];

// Pre-allocated module-level scratch objects for zero-allocation `useFrame` updates
const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const _euler = new THREE.Euler();
const _color = new THREE.Color();
const _rayPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -TABLE_Y);
const _rayHit = new THREE.Vector3();

interface DecomposedColumn {
  denom: ChipDenomSpec;
  count: number;
}

/**
 * Decomposes a chip amount into realistic multi-color casino chip columns (capped cleanly for visual clarity).
 */
function decomposeChipsToColumns(
  amount: number,
  maxCols = 4,
  maxPerCol = 12,
): DecomposedColumn[] {
  if (amount <= 0) return [];
  let remaining = Math.floor(amount);
  const cols: DecomposedColumn[] = [];

  for (const denom of CHIP_DENOMS) {
    if (remaining < denom.value) continue;
    const rawCount = Math.floor(remaining / denom.value);
    if (rawCount <= 0) continue;
    const visualCount = Math.min(maxPerCol, rawCount);
    cols.push({ denom, count: visualCount });
    remaining -= rawCount * denom.value;
    if (cols.length >= maxCols) break;
  }

  // Ensure even tiny fractional/odd amounts show at least 1 ivory chip
  if (cols.length === 0 && amount > 0) {
    cols.push({ denom: CHIP_DENOMS[CHIP_DENOMS.length - 1]!, count: 1 });
  }
  return cols;
}

/**
 * Builds an embossed gold elliptical ring geometry lying flat on the tabletop.
 */
function createEllipticalRingGeometry(
  innerA: number,
  innerB: number,
  thickness: number,
  segments = 96,
): THREE.BufferGeometry {
  const outerA = innerA + thickness;
  const outerB = innerB + thickness;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2;
    const c = Math.cos(theta);
    const s = Math.sin(theta);

    positions.push(innerA * c, 0, innerB * s);
    normals.push(0, 1, 0);

    positions.push(outerA * c, 0, outerB * s);
    normals.push(0, 1, 0);
  }

  for (let i = 0; i < segments; i += 1) {
    const i0 = i * 2;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    const i3 = i0 + 3;
    indices.push(i0, i2, i1);
    indices.push(i1, i2, i3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

export function InteractiveChipsAndFelt(): JSX.Element | null {
  const { camera, gl, raycaster, pointer } = useThree();
  const maxAniso = useMemo(() => Math.min(4, gl.capabilities.getMaxAnisotropy() || 2), [gl]);

  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const roomState = useGameStore((s) => s.roomState);
  const draftBetAmount = useGameStore((s) => s.draftBetAmount);
  const setDraftBetAmount = useGameStore((s) => s.setDraftBetAmount);
  const sendGameAction = useGameStore((s) => s.sendGameAction);
  const sendFidget = useGameStore((s) => s.sendFidget);
  const takeSeat = useGameStore((s) => s.takeSeat);
  const requestRabbitHunt = useGameStore((s) => s.requestRabbitHunt);
  const playFoley = useGameStore((s) => s.playFoley);

  const [hoveredOpenSeat, setHoveredOpenSeat] = useState<number | null>(null);
  const [hoveredRabbitShoe, setHoveredRabbitShoe] = useState(false);
  const [hoveredWhiskey, setHoveredWhiskey] = useState(false);
  const [dragHudState, setDragHudState] = useState<{
    active: boolean;
    crossedLine: boolean;
    pos: [number, number, number];
  }>({ active: false, crossedLine: false, pos: [0, TABLE_Y + 0.04, 0] });

  const selfSeat = useMemo(() => {
    if (!roomState || !selfPlayerId) return null;
    for (const s of roomState.seats) {
      if (s && s.playerId === selfPlayerId) return s;
    }
    return null;
  }, [roomState, selfPlayerId]);

  const canActNow = Boolean(
    roomState &&
      selfSeat &&
      roomState.actingSeat === selfSeat.seatIndex &&
      (roomState.phase === 'PREFLOP' ||
        roomState.phase === 'FLOP' ||
        roomState.phase === 'TURN' ||
        roomState.phase === 'RIVER'),
  );

  // Geometries & Materials (memoized once, zero per-frame allocations)
  const chipGeo = useMemo(
    () => new THREE.CylinderGeometry(CHIP_RADIUS, CHIP_RADIUS, CHIP_THICKNESS, 20),
    [],
  );
  const chipMat = useMemo(() => {
    const tex = getChipTopTexture(maxAniso);
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.42,
      metalness: 0.12,
    });
  }, [maxAniso]);

  const bettingLineGeo = useMemo(
    () => createEllipticalRingGeometry(BETTING_LINE_A, BETTING_LINE_B, 0.0085, 96),
    [],
  );
  const bettingLineMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: '#d4af37',
        emissive: '#6e5211',
        emissiveIntensity: 0.35,
        roughness: 0.34,
        metalness: 0.78,
      }),
    [],
  );

  const feltHitGeo = useMemo(() => {
    const geo = new THREE.CircleGeometry(1, 48);
    geo.rotateX(-Math.PI / 2);
    geo.scale(TABLE_SEMI_MAJOR_A * 0.98, 1, TABLE_SEMI_MINOR_B * 0.98);
    return geo;
  }, []);

  const plaqueMats = useMemo(() => {
    return {
      brass: new THREE.MeshStandardMaterial({
        color: '#c9a23f',
        roughness: 0.32,
        metalness: 0.82,
      }),
      brassHover: new THREE.MeshStandardMaterial({
        color: '#f3d478',
        emissive: '#785812',
        emissiveIntensity: 0.55,
        roughness: 0.25,
        metalness: 0.85,
      }),
      obsidian: new THREE.MeshLambertMaterial({ color: '#141218' }),
      dealerWhite: new THREE.MeshStandardMaterial({
        color: '#f5efe2',
        roughness: 0.28,
        metalness: 0.1,
      }),
      allInGold: new THREE.MeshStandardMaterial({
        color: '#eab308',
        emissive: '#6b4c08',
        emissiveIntensity: 0.45,
        roughness: 0.24,
        metalness: 0.88,
      }),
      crystalGlass: new THREE.MeshStandardMaterial({
        color: '#e6eff7',
        transparent: true,
        opacity: 0.38,
        roughness: 0.12,
        metalness: 0.18,
      }),
      whiskeyAmber: new THREE.MeshStandardMaterial({
        color: '#b45309',
        emissive: '#451a03',
        emissiveIntensity: 0.3,
        transparent: true,
        opacity: 0.82,
        roughness: 0.2,
      }),
      handSuit: new THREE.MeshLambertMaterial({ color: '#171920' }),
      handCuff: new THREE.MeshLambertMaterial({ color: '#ebe2d0' }),
      handGlove: new THREE.MeshStandardMaterial({ color: '#242022', roughness: 0.58 }),
      rabbitHalo: new THREE.MeshBasicMaterial({
        color: '#f6d365',
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
      }),
    };
  }, []);

  useEffect(() => {
    return () => {
      chipTrayHoverState.isHovered = false;
      chipGeo.dispose();
      chipMat.dispose();
      bettingLineGeo.dispose();
      bettingLineMat.dispose();
      feltHitGeo.dispose();
      Object.values(plaqueMats).forEach((m) => m.dispose());
    };
  }, [chipGeo, chipMat, bettingLineGeo, bettingLineMat, feltHitGeo, plaqueMats]);

  const chipInstancedRef = useRef<THREE.InstancedMesh>(null);
  const localWhiskeyGroupRef = useRef<THREE.Group>(null);
  const knockHandGroupRef = useRef<THREE.Group>(null);
  const rabbitHaloRef = useRef<THREE.Mesh>(null);

  const gestureRef = useRef({
    lastFeltClickMs: 0,
    isDraggingChips: false,
    dragStartX: 0,
    dragStartY: 0,
    dragClickedDenom: 0,
    dragWorldX: 0,
    dragWorldZ: 0,
    dragCrossedLine: false,
  });

  const latestActionCtxRef = useRef({
    roomState,
    selfPlayerId,
    selfSeat,
    canActNow,
    draftBetAmount,
    setDraftBetAmount,
    sendGameAction,
    playFoley,
  });

  latestActionCtxRef.current = {
    roomState,
    selfPlayerId,
    selfSeat,
    canActNow,
    draftBetAmount,
    setDraftBetAmount,
    sendGameAction,
    playFoley,
  };

  // Mouse wheel listener dedicated to chip sizing while hovering personal chip tray
  useEffect(() => {
    const dom = gl.domElement;
    const onWheel = (e: WheelEvent) => {
      if (!chipTrayHoverState.isHovered) return;
      const ctx = latestActionCtxRef.current;
      if (!ctx.roomState || !ctx.selfSeat) return;

      e.preventDefault();
      e.stopPropagation();

      const bounds = computeDraftBetBounds(ctx.roomState, ctx.selfPlayerId);
      const step = Math.max(1, ctx.roomState.config.bigBlind);
      const dir = e.deltaY < 0 ? 1 : -1;
      const base = Math.max(bounds.minTotal, ctx.draftBetAmount);
      const next = Math.max(bounds.minTotal, Math.min(bounds.maxTotal, base + dir * step));
      if (next !== ctx.draftBetAmount) {
        ctx.setDraftBetAmount(next);
        ctx.playFoley('chip_clink');
      }
    };

    dom.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      dom.removeEventListener('wheel', onWheel);
    };
  }, [gl]);

  // Global window pointermove & pointerup for dragging chip stacks across the gold Betting Line
  useEffect(() => {
    const onWindowMove = () => {
      const g = gestureRef.current;
      if (!g.isDraggingChips) return;

      raycaster.setFromCamera(pointer, camera);
      if (raycaster.ray.intersectPlane(_rayPlane, _rayHit)) {
        g.dragWorldX = _rayHit.x;
        g.dragWorldZ = _rayHit.z;
        const inside = isInsideBettingLine(_rayHit.x, _rayHit.z);
        g.dragCrossedLine = inside;
        setDragHudState({
          active: true,
          crossedLine: inside,
          pos: [_rayHit.x, TABLE_Y + 0.065, _rayHit.z],
        });
      }
    };

    const onWindowUp = (e: PointerEvent) => {
      const g = gestureRef.current;
      if (!g.isDraggingChips) return;

      const movedPx = Math.hypot(e.clientX - g.dragStartX, e.clientY - g.dragStartY);
      const crossed = g.dragCrossedLine;
      const clickedDenom = g.dragClickedDenom;

      g.isDraggingChips = false;
      g.dragCrossedLine = false;
      setDragHudState((prev) => (prev.active ? { ...prev, active: false, crossedLine: false } : prev));

      const ctx = latestActionCtxRef.current;
      if (!ctx.roomState || !ctx.selfSeat) return;

      const bounds = computeDraftBetBounds(ctx.roomState, ctx.selfPlayerId);

      // Quick click on personal chip stack -> increment draftBetAmount by clicked denomination
      if (movedPx < 8) {
        const addVal = Math.max(ctx.roomState.config.bigBlind, clickedDenom);
        let next = ctx.draftBetAmount + addVal;
        if (next > bounds.maxTotal) {
          next = bounds.minTotal;
        }
        next = Math.max(bounds.minTotal, Math.min(bounds.maxTotal, next));
        ctx.setDraftBetAmount(next);
        ctx.playFoley('chip_clink');
        return;
      }

      // Dragged forward across the embossed gold Betting Line -> dispatch authoritative bet/call!
      if (crossed && ctx.canActNow) {
        const toCall = ctx.roomState.toCallForActing;
        const toCallTotal = ctx.selfSeat.currentBet + toCall;
        const targetAmt = Math.max(0, Math.min(bounds.maxTotal, ctx.draftBetAmount));

        localGestureAnimState.chipPushAtMs = performance.now();

        if (toCall > 0 && (targetAmt <= toCallTotal || !ctx.roomState.canActingRaise)) {
          ctx.sendGameAction('CALL');
          ctx.playFoley('chip_push');
        } else if (targetAmt >= bounds.maxTotal && bounds.maxTotal > 0) {
          ctx.sendGameAction('ALL_IN', bounds.maxTotal);
          ctx.playFoley('chip_push');
        } else if (ctx.roomState.currentBet === 0) {
          if (targetAmt <= 0) return;
          ctx.sendGameAction('BET', Math.max(bounds.minTotal, targetAmt));
          ctx.playFoley('chip_push');
        } else {
          ctx.sendGameAction('RAISE', Math.max(bounds.minTotal, targetAmt));
          ctx.playFoley('chip_push');
        }
      }
    };

    window.addEventListener('pointermove', onWindowMove);
    window.addEventListener('pointerup', onWindowUp);
    window.addEventListener('pointercancel', onWindowUp);
    return () => {
      window.removeEventListener('pointermove', onWindowMove);
      window.removeEventListener('pointerup', onWindowUp);
      window.removeEventListener('pointercancel', onWindowUp);
    };
  }, [camera, pointer, raycaster]);

  // Populate single batched InstancedMesh for ALL chips on the table + animate local props
  useFrame((state) => {
    const t = state.clock.elapsedTime;
    const nowMs = performance.now();

    // Pulse betting line gold glow when dragging chips across it
    bettingLineMat.emissiveIntensity = gestureRef.current.isDraggingChips
      ? gestureRef.current.dragCrossedLine
        ? 1.15
        : 0.65
      : 0.32;

    // Pulse Rabbit Hunt card-shoe golden halo when available
    if (rabbitHaloRef.current) {
      const pulse = 0.72 + Math.sin(t * 4.5) * 0.22;
      rabbitHaloRef.current.scale.setScalar(pulse);
      plaqueMats.rabbitHalo.opacity = hoveredRabbitShoe ? 0.85 : 0.42 + Math.sin(t * 4.5) * 0.16;
    }

    // Animate local crystal whiskey rocks glass sip (`1.35s` smooth lift & tilt toward camera)
    if (localWhiskeyGroupRef.current && selfSeat) {
      const anchor = getSeatAnchor(selfSeat.seatIndex);
      const sipElapsed = (nowMs - localGestureAnimState.whiskeySipAtMs) / 1000;
      let liftY = 0;
      let pullBack = 0;
      let tiltPitch = 0;

      if (sipElapsed >= 0 && sipElapsed < 1.35) {
        const s = Math.sin((sipElapsed / 1.35) * Math.PI);
        const sSmooth = s * s;
        liftY = sSmooth * 0.30;
        pullBack = sSmooth * 0.28;
        tiltPitch = sipElapsed > 0.35 && sipElapsed < 1.0 ? Math.sin(((sipElapsed - 0.35) / 0.65) * Math.PI) * 0.62 : 0;
      }

      localWhiskeyGroupRef.current.position.set(
        anchor.whiskeyGlassPos[0] - anchor.forward[0] * pullBack,
        anchor.whiskeyGlassPos[1] + liftY,
        anchor.whiskeyGlassPos[2] - anchor.forward[2] * pullBack,
      );
      localWhiskeyGroupRef.current.rotation.set(tiltPitch, anchor.cameraBaseYawRad, 0);
    }

    // Animate first-person two-finger double-tap CHECK knock on velvet felt (`0.52s`)
    if (knockHandGroupRef.current && selfSeat) {
      const knockElapsed = (nowMs - localGestureAnimState.checkKnockAtMs) / 1000;
      if (knockElapsed >= 0 && knockElapsed < 0.54) {
        const anchor = getSeatAnchor(selfSeat.seatIndex);
        knockHandGroupRef.current.visible = true;
        // Two crisp downward taps at t=0.14s and t=0.34s
        const tapWave = Math.abs(Math.sin(knockElapsed * Math.PI * 3.7));
        const tapY = 0.016 + (1 - tapWave) * 0.036;

        knockHandGroupRef.current.position.set(
          anchor.personalFeltPos[0] + anchor.right[0] * 0.085 + anchor.forward[0] * 0.05,
          TABLE_Y + tapY,
          anchor.personalFeltPos[2] + anchor.right[2] * 0.085 + anchor.forward[2] * 0.05,
        );
        knockHandGroupRef.current.rotation.set(
          -0.25 + tapWave * 0.28,
          anchor.cameraBaseYawRad - 0.15,
          0,
        );
      } else {
        knockHandGroupRef.current.visible = false;
      }
    }

    // Update unified Chip `InstancedMesh` (zero `new THREE.*` allocations!)
    const mesh = chipInstancedRef.current;
    if (!mesh || !roomState) {
      if (mesh) mesh.count = 0;
      return;
    }

    let idx = 0;
    const pushChipColumn = (
      baseX: number,
      baseY: number,
      baseZ: number,
      denom: ChipDenomSpec,
      count: number,
      seed: number,
    ) => {
      _color.set(denom.hex);
      for (let k = 0; k < count; k += 1) {
        if (idx >= MAX_CHIP_INSTANCES) return;
        // Subtle organic casino stack micro-offset so stacks look tactile & hand-stacked
        const jitterX = Math.sin(seed * 7.13 + k * 1.9) * 0.0008;
        const jitterZ = Math.cos(seed * 5.37 + k * 2.3) * 0.0008;
        _pos.set(baseX + jitterX, baseY + CHIP_THICKNESS * (k + 0.5), baseZ + jitterZ);
        _euler.set(0, ((seed + k * 0.42) % (Math.PI * 2)), 0);
        _quat.setFromEuler(_euler);
        _mat4.compose(_pos, _quat, _scale);
        mesh.setMatrixAt(idx, _mat4);
        mesh.setColorAt(idx, _color);
        idx += 1;
      }
    };

    // 1. All 8 seats' personal stack columns & active street bet stacks
    for (let sIdx = 0; sIdx < roomState.seats.length; sIdx += 1) {
      const seat = roomState.seats[sIdx];
      if (!seat) continue;
      const anchor = getSeatAnchor(seat.seatIndex);

      // Personal stack columns (up to 5 columns for local player, 4 for remote seats)
      if (seat.stack > 0) {
        const isSelf = selfSeat?.seatIndex === seat.seatIndex;
        const stackCols = decomposeChipsToColumns(seat.stack, isSelf ? 5 : 4, isSelf ? 12 : 9);
        for (let c = 0; c < stackCols.length; c += 1) {
          const col = stackCols[c]!;
          const rowIdx = Math.floor(c / 3);
          const colIdx = c % 3;
          const rightOff = (colIdx - 1) * 0.045;
          const fwdOff = (rowIdx - 0.3) * 0.045;
          const cx =
            anchor.chipTrayPos[0] + anchor.right[0] * rightOff + anchor.forward[0] * fwdOff;
          const cz =
            anchor.chipTrayPos[2] + anchor.right[2] * rightOff + anchor.forward[2] * fwdOff;
          pushChipColumn(cx, TABLE_Y, cz, col.denom, col.count, sIdx * 13 + c);
        }
      }

      // Current street bet chip stack inside the gold Betting Line
      if (seat.currentBet > 0) {
        const betCols = decomposeChipsToColumns(seat.currentBet, 3, 10);
        for (let c = 0; c < betCols.length; c += 1) {
          const col = betCols[c]!;
          const rightOff = (c - (betCols.length - 1) * 0.5) * 0.042;
          const cx = anchor.streetBetPos[0] + anchor.right[0] * rightOff;
          const cz = anchor.streetBetPos[2] + anchor.right[2] * rightOff;
          pushChipColumn(cx, TABLE_Y, cz, col.denom, col.count, sIdx * 29 + c + 100);
        }
      }
    }

    // 2. Central Main Pot & Side Pots chip stacks (positioned cleanly between community cards & player side)
    for (let pIdx = 0; pIdx < roomState.pots.length; pIdx += 1) {
      const pot = roomState.pots[pIdx]!;
      if (pot.amount <= 0) continue;
      const potOffsetX = (pIdx - (roomState.pots.length - 1) * 0.5) * 0.16;
      const potBaseZ = 0.155;
      const potCols = decomposeChipsToColumns(pot.amount, 4, 11);
      for (let c = 0; c < potCols.length; c += 1) {
        const col = potCols[c]!;
        const cx = potOffsetX + (c - (potCols.length - 1) * 0.5) * 0.043;
        const cz = potBaseZ + (c % 2 === 0 ? -0.012 : 0.012);
        pushChipColumn(cx, TABLE_Y, cz, col.denom, col.count, 300 + pIdx * 17 + c);
      }
    }

    // 3. Live dragged draft bet stack following pointer across the velvet felt
    if (gestureRef.current.isDraggingChips && draftBetAmount > 0) {
      const dragCols = decomposeChipsToColumns(draftBetAmount, 3, 10);
      for (let c = 0; c < dragCols.length; c += 1) {
        const col = dragCols[c]!;
        const cx = gestureRef.current.dragWorldX + (c - (dragCols.length - 1) * 0.5) * 0.042;
        const cz = gestureRef.current.dragWorldZ;
        pushChipColumn(cx, TABLE_Y + 0.008, cz, col.denom, col.count, 500 + c);
      }
    }

    mesh.count = idx;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
  });

  if (!roomState) return null;

  const selfAnchor = selfSeat ? getSeatAnchor(selfSeat.seatIndex) : null;
  const selfStackCols = selfSeat ? decomposeChipsToColumns(selfSeat.stack, 5, 12) : [];

  const handleFeltClick = (e: ThreeEvent<MouseEvent>) => {
    if (e.button !== 0) return;
    if (!selfSeat || !canActNow || roomState.toCallForActing !== 0) return;

    const now = performance.now();
    if (now - gestureRef.current.lastFeltClickMs <= 320) {
      gestureRef.current.lastFeltClickMs = 0;
      localGestureAnimState.checkKnockAtMs = now;
      sendGameAction('CHECK');
      playFoley('table_knock');
    } else {
      gestureRef.current.lastFeltClickMs = now;
    }
  };

  const handleChipTrayPointerDown = (denomValue: number) => (e: ThreeEvent<PointerEvent>) => {
    if (e.button !== 0 || !selfSeat) return;
    e.stopPropagation();
    const g = gestureRef.current;
    g.isDraggingChips = true;
    g.dragStartX = e.clientX;
    g.dragStartY = e.clientY;
    g.dragClickedDenom = denomValue;
    g.dragWorldX = e.point.x;
    g.dragWorldZ = e.point.z;
    g.dragCrossedLine = isInsideBettingLine(e.point.x, e.point.z);
  };

  const totalPotSum = roomState.pots.reduce((acc, p) => acc + p.amount, 0);

  return (
    <group name="interactive-chips-and-felt">
      {/* Invisible tabletop velvet double-click check catcher (colorWrite=false so Raycaster hits cleanly) */}
      <mesh
        position={[0, TABLE_Y + 0.0005, 0]}
        geometry={feltHitGeo}
        onClick={handleFeltClick}
      >
        <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
      </mesh>

      {/* Embossed Art-Deco Gold Elliptical Betting Line */}
      <mesh
        position={[0, TABLE_Y + 0.0012, 0]}
        geometry={bettingLineGeo}
        material={bettingLineMat}
        castShadow={false}
        receiveShadow={false}
      />

      {/* Unified Batched Chip InstancedMesh (1 single draw call for all stacks, bets & pots!) */}
      <instancedMesh
        ref={chipInstancedRef}
        args={[chipGeo, chipMat, MAX_CHIP_INSTANCES]}
        castShadow={false}
        receiveShadow={false}
        frustumCulled={false}
      />

      {/* Central Pot Amount Pill */}
      {totalPotSum > 0 && (
        <Html
          position={[0, TABLE_Y + 0.055, 0.16]}
          center
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          <div className="rounded-full border border-amber-400/50 bg-black/80 px-2.5 py-0.5 text-[11px] font-semibold tracking-wider text-amber-200 shadow-lg whitespace-nowrap">
            POT {totalPotSum}
            {roomState.pots.length > 1 ? ` (${roomState.pots.length} POTS)` : ''}
          </div>
        </Html>
      )}

      {/* Dragged Chip Ghost Badge when pushing chips across Betting Line */}
      {dragHudState.active && (
        <Html
          position={dragHudState.pos}
          center
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          <div
            className={`rounded-md border px-2.5 py-1 text-xs font-bold tracking-wide shadow-xl whitespace-nowrap ${
              dragHudState.crossedLine
                ? 'border-amber-300 bg-amber-950/90 text-amber-200'
                : 'border-zinc-500/60 bg-zinc-900/90 text-zinc-200'
            }`}
          >
            {dragHudState.crossedLine
              ? roomState.toCallForActing > 0 &&
                draftBetAmount <= (selfSeat?.currentBet ?? 0) + roomState.toCallForActing
                ? `RELEASE TO CALL ${roomState.toCallForActing}`
                : `RELEASE TO BET ${draftBetAmount}`
              : `DRAG ACROSS GOLD LINE · ${draftBetAmount}`}
          </div>
        </Html>
      )}

      {/* Local Seated Player Personal Chip Tray Hitbox & Crystal Whiskey Rocks Glass */}
      {selfSeat && selfAnchor && (
        <group name="local-personal-props">
          {/* Interactive Personal Chip Tray Collider (hover for wheel sizing, click/drag to bet) */}
          <mesh
            position={[
              selfAnchor.chipTrayPos[0],
              TABLE_Y + 0.025,
              selfAnchor.chipTrayPos[2],
            ]}
            rotation={[0, selfAnchor.cameraBaseYawRad, 0]}
            onPointerOver={(e) => {
              e.stopPropagation();
              chipTrayHoverState.isHovered = true;
              document.body.style.cursor = 'grab';
            }}
            onPointerOut={() => {
              chipTrayHoverState.isHovered = false;
              document.body.style.cursor = 'auto';
            }}
            onPointerDown={handleChipTrayPointerDown(
              selfStackCols[0]?.denom.value ?? roomState.config.bigBlind,
            )}
            onClick={(e) => e.stopPropagation()}
          >
            <boxGeometry args={[0.165, 0.052, 0.125]} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
          </mesh>

          {/* Local Interactive Crystal Whiskey Rocks Glass */}
          <group
            ref={localWhiskeyGroupRef}
            position={selfAnchor.whiskeyGlassPos}
            rotation={[0, selfAnchor.cameraBaseYawRad, 0]}
            onPointerOver={(e) => {
              e.stopPropagation();
              setHoveredWhiskey(true);
              document.body.style.cursor = 'pointer';
            }}
            onPointerOut={() => {
              setHoveredWhiskey(false);
              document.body.style.cursor = 'auto';
            }}
            onClick={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              localGestureAnimState.whiskeySipAtMs = performance.now();
              sendFidget('SIP_DRINK');
              playFoley('whiskey_clink');
            }}
          >
            {/* Heavy crystal base */}
            <mesh position={[0, 0.008, 0]} material={plaqueMats.crystalGlass} castShadow={false}>
              <cylinderGeometry args={[0.033, 0.032, 0.016, 12]} />
            </mesh>
            {/* Amber bourbon pour */}
            <mesh position={[0, 0.027, 0]} material={plaqueMats.whiskeyAmber} castShadow={false}>
              <cylinderGeometry args={[0.031, 0.029, 0.024, 12]} />
            </mesh>
            {/* Ice rock cube */}
            <mesh
              position={[0.003, 0.030, -0.002]}
              rotation={[0.2, 0.5, 0.15]}
              material={plaqueMats.crystalGlass}
              castShadow={false}
            >
              <boxGeometry args={[0.022, 0.022, 0.022]} />
            </mesh>
            {/* Faceted rocks tumbler outer wall */}
            <mesh position={[0, 0.042, 0]} material={plaqueMats.crystalGlass} castShadow={false}>
              <cylinderGeometry args={[0.037, 0.033, 0.076, 10, 1, true]} />
            </mesh>
            {hoveredWhiskey && (
              <Html
                position={[0, 0.095, 0]}
                center
                style={{ pointerEvents: 'none', userSelect: 'none' }}
              >
                <div className="rounded border border-amber-400/50 bg-black/85 px-2 py-0.5 text-[10px] text-amber-200 whitespace-nowrap">
                  Sip Bourbon
                </div>
              </Html>
            )}
          </group>

          {/* First-person Right-Hand Two-Finger Velvet Check Tap */}
          <group ref={knockHandGroupRef} visible={false}>
            <mesh material={plaqueMats.handGlove} castShadow={false}>
              <boxGeometry args={[0.028, 0.024, 0.078]} />
            </mesh>
            {/* Two extended tapping fingers */}
            <mesh position={[-0.006, -0.004, -0.048]} material={plaqueMats.handGlove} castShadow={false}>
              <boxGeometry args={[0.009, 0.012, 0.036]} />
            </mesh>
            <mesh position={[0.006, -0.004, -0.048]} material={plaqueMats.handGlove} castShadow={false}>
              <boxGeometry args={[0.009, 0.012, 0.036]} />
            </mesh>
            <mesh position={[0, 0.004, 0.052]} material={plaqueMats.handCuff} castShadow={false}>
              <boxGeometry args={[0.031, 0.028, 0.024]} />
            </mesh>
            <mesh position={[0, 0.012, 0.115]} material={plaqueMats.handSuit} castShadow={false}>
              <boxGeometry args={[0.038, 0.034, 0.11]} />
            </mesh>
          </group>
        </group>
      )}

      {/* Dealer Button (D), ALL-IN Gold Triangle Plaques & Open Seat Brass Plaques */}
      {SEAT_ANCHORS.map((anchor) => {
        const seat = roomState.seats[anchor.seatIndex];
        const isDealerBtn = roomState.dealerSeat === anchor.seatIndex;
        const isAllIn = seat?.status === 'ALL_IN';
        const canSitHere = !seat && !selfSeat;
        const isPlaqueHovered = hoveredOpenSeat === anchor.seatIndex;

        return (
          <group key={anchor.seatIndex}>
            {/* Ivory & Brass Dealer Button Puck */}
            {isDealerBtn && (
              <group position={anchor.buttonPuckPos}>
                <mesh position={[0, 0.004, 0]} material={plaqueMats.dealerWhite} castShadow={false}>
                  <cylinderGeometry args={[0.024, 0.024, 0.008, 24]} />
                </mesh>
                <mesh position={[0, 0.0085, 0]} material={plaqueMats.brass} castShadow={false}>
                  <cylinderGeometry args={[0.019, 0.019, 0.0015, 24]} />
                </mesh>
              </group>
            )}

            {/* Gleaming Gold ALL-IN Triangular Prism Plaque */}
            {isAllIn && (
              <group
                position={[
                  anchor.buttonPuckPos[0] + anchor.right[0] * 0.06,
                  TABLE_Y + 0.014,
                  anchor.buttonPuckPos[2] + anchor.right[2] * 0.06,
                ]}
                rotation={[0, anchor.avatarFacingYawRad, 0]}
              >
                <mesh
                  rotation={[0, 0, Math.PI / 2]}
                  material={plaqueMats.allInGold}
                  castShadow={false}
                >
                  <cylinderGeometry args={[0.018, 0.018, 0.072, 3]} />
                </mesh>
              </group>
            )}

            {/* Open Seat Art-Deco Brass Rail Plaque (clickable when spectating) */}
            {!seat && (
              <group
                position={anchor.railPlaquePos}
                rotation={[0, anchor.avatarFacingYawRad, 0]}
                onPointerOver={(e) => {
                  if (!canSitHere) return;
                  e.stopPropagation();
                  setHoveredOpenSeat(anchor.seatIndex);
                  document.body.style.cursor = 'pointer';
                }}
                onPointerOut={() => {
                  if (hoveredOpenSeat === anchor.seatIndex) {
                    setHoveredOpenSeat(null);
                  }
                  document.body.style.cursor = 'auto';
                }}
                onClick={(e) => {
                  if (e.button !== 0 || !canSitHere) return;
                  e.stopPropagation();
                  takeSeat(anchor.seatIndex, roomState.config.defaultBuyIn);
                  playFoley('chip_clink');
                }}
              >
                <mesh
                  material={isPlaqueHovered ? plaqueMats.brassHover : plaqueMats.brass}
                  castShadow={false}
                >
                  <boxGeometry args={[0.135, 0.008, 0.048]} />
                </mesh>
                <mesh
                  position={[0, 0.0045, 0]}
                  material={plaqueMats.obsidian}
                  castShadow={false}
                >
                  <boxGeometry args={[0.123, 0.002, 0.038]} />
                </mesh>
                {canSitHere && (
                  <Html
                    position={[0, 0.032, 0]}
                    center
                    style={{ pointerEvents: 'none', userSelect: 'none' }}
                  >
                    <div
                      className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest transition-colors whitespace-nowrap ${
                        isPlaqueHovered
                          ? 'border-amber-300 bg-amber-950/95 text-amber-200 shadow-lg'
                          : 'border-amber-500/40 bg-black/75 text-amber-300/85'
                      }`}
                    >
                      Seat {anchor.seatIndex + 1} · Sit
                    </div>
                  </Html>
                )}
              </group>
            )}
          </group>
        );
      })}

      {/* Glowing Rabbit Hunt Prompt on Northern Dealer Brass Card Shoe */}
      {roomState.canRabbitHunt && (
        <group
          position={[DEALER_SHOE_POS[0], DEALER_SHOE_POS[1] + 0.02, DEALER_SHOE_POS[2]]}
          onPointerOver={(e) => {
            e.stopPropagation();
            setHoveredRabbitShoe(true);
            document.body.style.cursor = 'pointer';
          }}
          onPointerOut={() => {
            setHoveredRabbitShoe(false);
            document.body.style.cursor = 'auto';
          }}
          onClick={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            requestRabbitHunt();
          }}
        >
          {/* Invisible generous click hitbox around card shoe */}
          <mesh>
            <boxGeometry args={[0.18, 0.12, 0.20]} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
          </mesh>
          {/* Pulsing golden Art-Deco ring halo on tabletop */}
          <mesh
            ref={rabbitHaloRef}
            position={[0, -0.042, 0]}
            rotation={[-Math.PI / 2, 0, 0]}
            material={plaqueMats.rabbitHalo}
            castShadow={false}
          >
            <ringGeometry args={[0.075, 0.105, 32]} />
          </mesh>
          <Html
            position={[0, 0.085, 0]}
            center
            style={{ pointerEvents: 'none', userSelect: 'none' }}
          >
            <div className="rounded-full border border-amber-300/80 bg-amber-950/90 px-2.5 py-0.5 text-[11px] font-bold tracking-wider text-amber-200 shadow-lg whitespace-nowrap">
              Rabbit Hunt · Peel Deck
            </div>
          </Html>
        </group>
      )}
    </group>
  );
}
