import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useGameStore } from '../store/useGameStore';
import {
  SEATED_BASE_PITCH_DEG,
  SPECTATOR_CAMERA_POSE,
  chipTrayHoverState,
  getSeatAnchor,
} from './tableGeometry';

const DEG2RAD = Math.PI / 180;
const MIN_YAW_DEG = -110;
const MAX_YAW_DEG = 110;
const MIN_PITCH_DEG = -28;
const MAX_PITCH_DEG = 22;

const DEFAULT_FOV = 58;
const MIN_SQUINT_FOV = 42;
const MAX_FOV = 58;

// Pre-allocated module-level scratch objects (zero per-frame allocations)
const _targetEyePos = new THREE.Vector3();
const _forwardVec = new THREE.Vector3();
const _upVec = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const _camEuler = new THREE.Euler(0, 0, 0, 'YXZ');

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function dampAngleRad(current: number, target: number, lambda: number, dt: number): number {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return current + diff * (1 - Math.exp(-lambda * dt));
}

export function FirstPersonRig(): null {
  const { camera, gl } = useThree();

  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const roomState = useGameStore((s) => s.roomState);
  const cameraResetSeq = useGameStore((s) => s.cameraResetSeq);
  const sendLook = useGameStore((s) => s.sendLook);
  const updateListenerOrientation = useGameStore((s) => s.updateListenerOrientation);

  // Locate local player's seatIndex (-1 when spectating from southern high-stool bar rail)
  let selfSeatIndex = -1;
  if (roomState && selfPlayerId) {
    for (let i = 0; i < roomState.seats.length; i += 1) {
      const s = roomState.seats[i];
      if (s && s.playerId === selfPlayerId) {
        selfSeatIndex = s.seatIndex;
        break;
      }
    }
  }

  const rigRef = useRef({
    initialized: false,
    lastSeatIndex: -2,
    isRightDragging: false,
    rightDownX: 0,
    rightDownY: 0,
    lastPointerX: 0,
    lastPointerY: 0,
    lastRightClickUpMs: 0,
    targetYawDeg: 0,
    targetPitchDeg: 0,
    currentYawDeg: 0,
    currentPitchDeg: 0,
    currentBaseYawRad: 0,
    currentBasePitchDeg: SPECTATOR_CAMERA_POSE.basePitchDeg,
    targetFov: DEFAULT_FOV,
    currentFov: DEFAULT_FOV,
    lastSentListenerYaw: 999,
    lastSentListenerPitch: 999,
    lastSentPosX: 999,
    lastSentPosZ: 999,
  });

  // Reset gaze offsets & squint zoom when store `cameraResetSeq` increments (e.g. Tab key)
  const prevResetSeqRef = useRef(cameraResetSeq);
  useEffect(() => {
    if (cameraResetSeq !== prevResetSeqRef.current) {
      prevResetSeqRef.current = cameraResetSeq;
      rigRef.current.targetYawDeg = 0;
      rigRef.current.targetPitchDeg = 0;
      rigRef.current.targetFov = DEFAULT_FOV;
    }
  }, [cameraResetSeq]);

  // Attach right-mouse-drag free look, double-right-click re-center, and wheel squint zoom
  useEffect(() => {
    const dom = gl.domElement;

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button === 2) {
        e.preventDefault();
        rigRef.current.isRightDragging = true;
        rigRef.current.rightDownX = e.clientX;
        rigRef.current.rightDownY = e.clientY;
        rigRef.current.lastPointerX = e.clientX;
        rigRef.current.lastPointerY = e.clientY;
        try {
          dom.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer events without active pointerId
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!rigRef.current.isRightDragging) return;
      const dx = e.clientX - rigRef.current.lastPointerX;
      const dy = e.clientY - rigRef.current.lastPointerY;
      rigRef.current.lastPointerX = e.clientX;
      rigRef.current.lastPointerY = e.clientY;

      // Sensitivity scales slightly down when squint-zoomed for steady distant reading
      const zoomScale = rigRef.current.currentFov / DEFAULT_FOV;
      const sensitivity = 0.24 * zoomScale;

      rigRef.current.targetYawDeg = clamp(
        rigRef.current.targetYawDeg + dx * sensitivity,
        MIN_YAW_DEG,
        MAX_YAW_DEG,
      );
      rigRef.current.targetPitchDeg = clamp(
        rigRef.current.targetPitchDeg - dy * sensitivity,
        MIN_PITCH_DEG,
        MAX_PITCH_DEG,
      );
    };

    const finishRightDrag = (e: PointerEvent) => {
      if (e.button !== 2 && rigRef.current.isRightDragging === false) return;
      if (!rigRef.current.isRightDragging) return;

      rigRef.current.isRightDragging = false;
      try {
        if (dom.hasPointerCapture(e.pointerId)) {
          dom.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Safe release
      }

      const movedDist = Math.hypot(
        e.clientX - rigRef.current.rightDownX,
        e.clientY - rigRef.current.rightDownY,
      );
      const now = performance.now();
      if (movedDist < 6) {
        if (now - rigRef.current.lastRightClickUpMs <= 340) {
          // Double-right-click smoothly re-centers head gaze and FOV
          rigRef.current.targetYawDeg = 0;
          rigRef.current.targetPitchDeg = 0;
          rigRef.current.targetFov = DEFAULT_FOV;
          rigRef.current.lastRightClickUpMs = 0;
        } else {
          rigRef.current.lastRightClickUpMs = now;
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      // Yield wheel to chip bet sizing when hovering personal chip tray
      if (chipTrayHoverState.isHovered) return;
      e.preventDefault();
      const step = Math.sign(e.deltaY) * 2.6;
      rigRef.current.targetFov = clamp(
        rigRef.current.targetFov + step,
        MIN_SQUINT_FOV,
        MAX_FOV,
      );
    };

    dom.addEventListener('contextmenu', onContextMenu);
    dom.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finishRightDrag);
    window.addEventListener('pointercancel', finishRightDrag);
    dom.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      dom.removeEventListener('contextmenu', onContextMenu);
      dom.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finishRightDrag);
      window.removeEventListener('pointercancel', finishRightDrag);
      dom.removeEventListener('wheel', onWheel);
    };
  }, [gl]);

  useFrame((state, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const rig = rigRef.current;

    let desiredBaseYawRad: number;
    let desiredBasePitchDeg: number;

    if (selfSeatIndex >= 0) {
      const anchor = getSeatAnchor(selfSeatIndex);
      _targetEyePos.set(anchor.eyePos[0], anchor.eyePos[1], anchor.eyePos[2]);
      desiredBaseYawRad = anchor.cameraBaseYawRad;
      desiredBasePitchDeg = SEATED_BASE_PITCH_DEG;
    } else {
      _targetEyePos.set(
        SPECTATOR_CAMERA_POSE.eyePos[0],
        SPECTATOR_CAMERA_POSE.eyePos[1],
        SPECTATOR_CAMERA_POSE.eyePos[2],
      );
      desiredBaseYawRad = SPECTATOR_CAMERA_POSE.cameraBaseYawRad;
      desiredBasePitchDeg = SPECTATOR_CAMERA_POSE.basePitchDeg;
    }

    // Re-center head offset when changing seats so player starts facing table center naturally
    if (rig.lastSeatIndex !== selfSeatIndex) {
      if (rig.lastSeatIndex !== -2) {
        rig.targetYawDeg = 0;
        rig.targetPitchDeg = 0;
        rig.targetFov = DEFAULT_FOV;
      }
      rig.lastSeatIndex = selfSeatIndex;
    }

    if (!rig.initialized) {
      rig.initialized = true;
      camera.position.copy(_targetEyePos);
      rig.currentBaseYawRad = desiredBaseYawRad;
      rig.currentBasePitchDeg = desiredBasePitchDeg;
    } else {
      const posFactor = 1 - Math.exp(-8.5 * dt);
      camera.position.lerp(_targetEyePos, posFactor);
      rig.currentBaseYawRad = dampAngleRad(rig.currentBaseYawRad, desiredBaseYawRad, 8.5, dt);
      rig.currentBasePitchDeg +=
        (desiredBasePitchDeg - rig.currentBasePitchDeg) * (1 - Math.exp(-8.5 * dt));
    }

    // Subtle 0.25 Hz natural breathing micro-motion
    const t = state.clock.elapsedTime;
    const breathWave = Math.sin(t * Math.PI * 2 * 0.25);
    camera.position.y += breathWave * 0.0018 * (1 - Math.exp(-10 * dt));

    // Smoothly damp look offsets
    const lookFactor = 1 - Math.exp(-18 * dt);
    rig.currentYawDeg += (rig.targetYawDeg - rig.currentYawDeg) * lookFactor;
    rig.currentPitchDeg += (rig.targetPitchDeg - rig.currentPitchDeg) * lookFactor;

    // Apply YXZ Euler: +currentYawDeg turns head RIGHT (-rotation.y in Three.js)
    const totalYawRad = rig.currentBaseYawRad - rig.currentYawDeg * DEG2RAD;
    const totalPitchRad =
      (rig.currentBasePitchDeg + rig.currentPitchDeg + breathWave * 0.1) * DEG2RAD;

    _camEuler.set(totalPitchRad, totalYawRad, 0, 'YXZ');
    camera.quaternion.setFromEuler(_camEuler);

    // Smooth squint FOV damping
    if (camera instanceof THREE.PerspectiveCamera) {
      rig.currentFov += (rig.targetFov - rig.currentFov) * (1 - Math.exp(-12 * dt));
      if (Math.abs(camera.fov - rig.currentFov) > 0.01) {
        camera.fov = rig.currentFov;
        camera.updateProjectionMatrix();
      }
    }

    // Report quantized head gaze to peers when seated (store throttles to 15 Hz & >1.2 deg)
    if (selfSeatIndex >= 0) {
      sendLook(rig.currentYawDeg, rig.currentPitchDeg);
    }

    // Sync Web Audio HRTF 3D spatial listener orientation whenever head or seat moves
    if (
      Math.abs(rig.currentYawDeg - rig.lastSentListenerYaw) > 0.15 ||
      Math.abs(rig.currentPitchDeg - rig.lastSentListenerPitch) > 0.15 ||
      Math.abs(camera.position.x - rig.lastSentPosX) > 0.004 ||
      Math.abs(camera.position.z - rig.lastSentPosZ) > 0.004
    ) {
      rig.lastSentListenerYaw = rig.currentYawDeg;
      rig.lastSentListenerPitch = rig.currentPitchDeg;
      rig.lastSentPosX = camera.position.x;
      rig.lastSentPosZ = camera.position.z;

      _camQuat.copy(camera.quaternion);
      _forwardVec.set(0, 0, -1).applyQuaternion(_camQuat).normalize();
      _upVec.set(0, 1, 0).applyQuaternion(_camQuat).normalize();

      updateListenerOrientation(
        [camera.position.x, camera.position.y, camera.position.z],
        [_forwardVec.x, _forwardVec.y, _forwardVec.z],
        [_upVec.x, _upVec.y, _upVec.z],
      );
    }
  });

  return null;
}
