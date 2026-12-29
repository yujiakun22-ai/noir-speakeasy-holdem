import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type { CardCode } from '@noir-holdem/shared';
import { useGameStore } from '../store/useGameStore';
import {
  createCardCurlShaderMaterial,
  getSharedCardPlaneGeometry,
  updateCardMaterialAtlasCard,
} from './PeekableHoleCards';
import { DEALER_SHOE_POS, TABLE_Y, getSeatAnchor } from './tableGeometry';

const SLOT_COUNT = 5;
const SLOT_SPACING_X = 0.084;
const BOARD_CENTER_Z = -0.05;
const BOARD_Y = TABLE_Y + 0.0022;

interface SlotRuntime {
  present: boolean;
  cardCode: CardCode | null;
  isRabbitGhost: boolean;
  dealProgress: number;
  flipProgress: number;
  curlAmount: number;
  sweatElapsed: number;
  sweatActiveForCard: boolean;
  currentX: number;
  currentY: number;
  currentZ: number;
  currentScale: number;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/**
 * 5 Central Community Card Slots + Translucent Gold-Ghost `rabbitCards` +
 * Dramatic `River Sweat` (`roomState.riverSweatActive`) 1.2s center-stage corner peel!
 */
export function CommunityBoard(): JSX.Element | null {
  const { gl } = useThree();
  const maxAniso = useMemo(() => Math.min(8, gl.capabilities.getMaxAnisotropy() || 4), [gl]);

  const roomState = useGameStore((s) => s.roomState);
  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const geometry = useMemo(() => getSharedCardPlaneGeometry(), []);

  const materials = useMemo(
    () =>
      Array.from({ length: SLOT_COUNT }, () =>
        createCardCurlShaderMaterial(maxAniso, true),
      ),
    [maxAniso],
  );

  useEffect(() => {
    return () => {
      for (const m of materials) {
        m.dispose();
      }
    };
  }, [materials]);

  const meshRefs = useRef<Array<THREE.Mesh | null>>([null, null, null, null, null]);
  const lastHandIdRef = useRef<string | null>(null);

  const slotsRef = useRef<SlotRuntime[]>(
    Array.from({ length: SLOT_COUNT }, (_, i) => ({
      present: false,
      cardCode: null,
      isRabbitGhost: false,
      dealProgress: 1,
      flipProgress: 0,
      curlAmount: 0,
      sweatElapsed: 0,
      sweatActiveForCard: false,
      currentX: (i - 2) * SLOT_SPACING_X,
      currentY: BOARD_Y,
      currentZ: BOARD_CENTER_Z,
      currentScale: 1,
    })),
  );

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    if (!roomState) return;

    // Reset board animations cleanly on hand transition
    if (roomState.handId !== lastHandIdRef.current) {
      lastHandIdRef.current = roomState.handId;
      for (let i = 0; i < SLOT_COUNT; i += 1) {
        const s = slotsRef.current[i]!;
        s.present = false;
        s.cardCode = null;
        s.isRabbitGhost = false;
        s.dealProgress = 0;
        s.flipProgress = 0;
        s.curlAmount = 0;
        s.sweatElapsed = 0;
        s.sweatActiveForCard = false;
      }
    }

    const comm = roomState.communityCards;
    const rabbits = roomState.rabbitCards;
    const riverSweat = Boolean(roomState.riverSweatActive);

    for (let i = 0; i < SLOT_COUNT; i += 1) {
      const slot = slotsRef.current[i]!;
      const mat = materials[i]!;
      const mesh = meshRefs.current[i];

      let desiredCard: CardCode | null = null;
      let isGhost = false;

      if (i < comm.length) {
        desiredCard = comm[i] ?? null;
        isGhost = false;
      } else {
        const rIdx = i - comm.length;
        if (rIdx >= 0 && rIdx < rabbits.length) {
          desiredCard = rabbits[rIdx] ?? null;
          isGhost = true;
        }
      }

      if (!desiredCard) {
        slot.present = false;
        slot.cardCode = null;
        if (mesh) mesh.visible = false;
        continue;
      }

      // Newly arrived board or rabbit card -> launch arc flight from northern dealer shoe
      if (!slot.present || slot.cardCode !== desiredCard || slot.isRabbitGhost !== isGhost) {
        slot.present = true;
        slot.cardCode = desiredCard;
        slot.isRabbitGhost = isGhost;
        slot.dealProgress = Math.min(0, -i * 0.08);
        slot.flipProgress = 0;
        slot.curlAmount = 0;
        slot.sweatElapsed = 0;
        slot.sweatActiveForCard = i === 4 && !isGhost && riverSweat;
        updateCardMaterialAtlasCard(mat, desiredCard, maxAniso);
      }

      if (i === 4 && !isGhost && riverSweat) {
        slot.sweatActiveForCard = true;
      } else if (!riverSweat && slot.sweatActiveForCard) {
        // River sweat finished -> snap corner flat and flip face-up!
        slot.sweatActiveForCard = false;
      }

      slot.dealProgress = Math.min(1, slot.dealProgress + dt * 2.6);
      const flightT = Math.max(0, slot.dealProgress);
      const flightEase = 1 - Math.pow(1 - flightT, 3);

      const homeX = (i - 2) * SLOT_SPACING_X;
      const homeY = BOARD_Y + i * 0.0002;
      const homeZ = BOARD_CENTER_Z;

      let targetX = homeX;
      let targetY = homeY;
      let targetZ = homeZ;
      let targetScale = 1.0;
      let targetFlip = flightT > 0.35 ? 1.0 : 0.0;
      let targetCurl = 0.0;

      // River Sweat (5th card slides center-stage & slowly peels corner over 1.2s before snapping flat!)
      if (i === 4 && !isGhost && slot.sweatActiveForCard) {
        slot.sweatElapsed += dt;
        targetX = 0.0;
        targetZ = 0.055;
        targetY = BOARD_Y + 0.008;
        targetScale = 1.22;
        targetFlip = 0.0; // Stay face-down while corner curls!

        if (flightT >= 0.85) {
          const peelProgress = Math.min(1, slot.sweatElapsed / 1.2);
          // Smooth dramatic ease-in-out corner peel
          targetCurl = peelProgress * peelProgress * (3 - 2 * peelProgress) * 0.90;
        }
      }

      slot.currentX = damp(slot.currentX, targetX, 11, dt);
      slot.currentY = damp(slot.currentY, targetY, 11, dt);
      slot.currentZ = damp(slot.currentZ, targetZ, 11, dt);
      slot.currentScale = damp(slot.currentScale, targetScale, 10, dt);
      slot.flipProgress = damp(slot.flipProgress, targetFlip, 10, dt);
      slot.curlAmount = damp(slot.curlAmount, targetCurl, slot.sweatActiveForCard ? 8 : 22, dt);

      // Interpolate from dealer shoe during initial deal flight
      const wx = THREE.MathUtils.lerp(DEALER_SHOE_POS[0], slot.currentX, flightEase);
      const wz = THREE.MathUtils.lerp(DEALER_SHOE_POS[2], slot.currentZ, flightEase);
      const wy =
        THREE.MathUtils.lerp(DEALER_SHOE_POS[1], slot.currentY, flightEase) +
        Math.sin(flightEase * Math.PI) * 0.075;

      mat.uniforms.uFlipProgress!.value = slot.flipProgress;
      mat.uniforms.uCurlAmount!.value = slot.curlAmount;
      mat.uniforms.uCurlAngle!.value = -Math.PI * 0.25;
      mat.uniforms.uGhostMode!.value = isGhost ? 1.0 : 0.0;
      mat.uniforms.uOpacity!.value = isGhost ? 0.72 : 1.0;
      mat.uniforms.uHighlight!.value = slot.sweatActiveForCard ? 0.7 : 0.0;

      if (mesh) {
        mesh.visible = flightT > 0.001;
        mesh.position.set(wx, wy, wz);
        // Face River Sweat peel directly toward local player's seat camera so corner curl is readable from any seat!
        let viewerSweatYaw = 0;
        if (slot.sweatActiveForCard && selfPlayerId) {
          for (const s of roomState.seats) {
            if (s && s.playerId === selfPlayerId) {
              viewerSweatYaw = getSeatAnchor(s.seatIndex).cameraBaseYawRad;
              break;
            }
          }
        }
        mesh.rotation.set(0, viewerSweatYaw + (1 - flightEase) * Math.PI * 0.8, 0);
        mesh.scale.setScalar(slot.currentScale);
      }
    }
  });

  if (!roomState) return null;

  return (
    <group name="central-community-board">
      {Array.from({ length: SLOT_COUNT }, (_, idx) => (
        <mesh
          key={idx}
          ref={(el) => {
            meshRefs.current[idx] = el;
          }}
          geometry={geometry}
          material={materials[idx]!}
          castShadow={false}
          receiveShadow={false}
          visible={false}
        />
      ))}
    </group>
  );
}
