import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import type { MaskedCard } from '@noir-holdem/shared';
import { useGameStore } from '../store/useGameStore';
import { getCardBackTexture, getCardFrontAtlas } from './cardAtlas';
import {
  DEALER_MUCK_POS,
  DEALER_SHOE_POS,
  getSeatAnchor,
  localGestureAnimState,
} from './tableGeometry';

export const CARD_WIDTH = 0.063;
export const CARD_HEIGHT = 0.088;

let sharedCardPlaneGeo: THREE.PlaneGeometry | null = null;

/**
 * Single shared 32x48 subdivided card `PlaneGeometry(0.063, 0.088, 32, 48)` lying in local XZ plane.
 * Top face (+Y, `gl_FrontFacing == true`) renders the ornate Art-Deco card back;
 * Underside (-Y, `gl_FrontFacing == false`) renders the mirror-corrected high-DPI card face.
 */
export function getSharedCardPlaneGeometry(): THREE.PlaneGeometry {
  if (sharedCardPlaneGeo) return sharedCardPlaneGeo;
  const geo = new THREE.PlaneGeometry(CARD_WIDTH, CARD_HEIGHT, 32, 48);
  geo.rotateX(-Math.PI / 2);
  sharedCardPlaneGeo = geo;
  return geo;
}

const CARD_CURL_VERTEX_SHADER = /* glsl */ `
  uniform float uCurlAmount;
  uniform float uCurlAngle;
  uniform float uFlipProgress;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vCreaseFactor;

  const float PI = 3.14159265359;
  const float HALF_W = 0.0315;
  const float HALF_H = 0.0440;

  void main() {
    vUv = uv;
    vec3 pos = position;
    vec3 nrm = vec3(0.0, 1.0, 0.0);

    float c = clamp(uCurlAmount, 0.0, 1.0);
    float creaseShadow = 0.0;

    if (c > 0.0005) {
      // uCurlAngle = -PI/4 (-45 deg) points toward (+0.707, +0.707) near-right corner
      vec2 curlDir = normalize(vec2(cos(uCurlAngle), -sin(uCurlAngle)));
      float cornerProj = HALF_W * abs(curlDir.x) + HALF_H * abs(curlDir.y);
      float linePos = cornerProj - 0.052 * c;
      float d = dot(vec2(pos.x, pos.z), curlDir) - linePos;
      float R = mix(0.028, 0.011, c);

      if (d > 0.0) {
        float maxAlpha = PI * 0.92;
        float alpha = min(d / R, maxAlpha);
        float sinA = sin(alpha);
        float cosA = cos(alpha);
        float excess = max(0.0, d - R * maxAlpha);

        float deltaParallel = (R * sinA + excess * cosA) - d;
        float liftY = R * (1.0 - cosA) + excess * sinA;

        pos.x += curlDir.x * deltaParallel;
        pos.z += curlDir.y * deltaParallel;
        pos.y += liftY;

        nrm = normalize(vec3(-curlDir.x * sinA, cosA, -curlDir.y * sinA));
        creaseShadow = exp(-d * 75.0) * c;
      } else {
        creaseShadow = exp(d * 110.0) * c * 0.65;
      }
    }

    float f = clamp(uFlipProgress, 0.0, 1.0);
    if (f > 0.0001) {
      float flipTheta = f * PI;
      float cf = cos(flipTheta);
      float sf = sin(flipTheta);
      vec3 flipped = vec3(pos.x * cf - pos.y * sf, pos.x * sf + pos.y * cf, pos.z);
      flipped.y += sin(flipTheta) * 0.022 + f * 0.0004;
      pos = flipped;
      nrm = normalize(vec3(nrm.x * cf - nrm.y * sf, nrm.x * sf + nrm.y * cf, nrm.z));
    }

    vCreaseFactor = creaseShadow;
    vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * nrm);

    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const CARD_CURL_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uBackTex;
  uniform sampler2D uFrontTex;
  uniform vec4 uFrontUvRect;
  uniform float uHighlight;
  uniform float uGhostMode;
  uniform float uOpacity;

  varying vec2 vUv;
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vCreaseFactor;

  void main() {
    // Rounded casino playing card corner cutout SDF
    vec2 centered = abs(vUv - 0.5) * vec2(0.063, 0.088);
    vec2 q = centered - (vec2(0.0315, 0.0440) - vec2(0.0038));
    float cornerDist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.0038;
    if (cornerDist > 0.0) {
      discard;
    }

    vec4 baseSample;
    if (gl_FrontFacing) {
      baseSample = texture2D(uBackTex, vUv);
    } else {
      // Horizontal mirror correction on underside so curled corner & flipped card read cleanly
      vec2 frontLocalUv = vec2(1.0 - vUv.x, vUv.y);
      vec2 atlasUv = uFrontUvRect.xy + frontLocalUv * uFrontUvRect.zw;
      baseSample = texture2D(uFrontTex, atlasUv);
    }

    vec3 N = normalize(vWorldNormal) * (gl_FrontFacing ? 1.0 : -1.0);
    vec3 lampPos = vec3(0.0, 2.28, 0.0);
    vec3 L = normalize(lampPos - vWorldPos);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 H = normalize(L + V);

    float ndotl = max(dot(N, L), 0.0);
    float hemiFill = 0.34 + 0.16 * clamp(N.y, -1.0, 1.0);
    float creaseOcc = 1.0 - vCreaseFactor * 0.30;

    // Warm tungsten overhead lamp tint + brass specular sheen
    vec3 warmLamp = vec3(1.05, 0.96, 0.84) * (ndotl * 0.76);
    vec3 ambientFill = vec3(0.92, 0.88, 0.84) * hemiFill;
    float spec = pow(max(dot(N, H), 0.0), 34.0) * (gl_FrontFacing ? 0.22 : 0.16);

    vec3 litColor = baseSample.rgb * (warmLamp + ambientFill) * creaseOcc + vec3(1.0, 0.90, 0.70) * spec;

    // Voluntary bluff show / hover golden rim highlight
    if (uHighlight > 0.001) {
      float edgeGlow = smoothstep(-0.0032, 0.0, cornerDist);
      litColor = mix(litColor, vec3(0.95, 0.78, 0.32), edgeGlow * uHighlight * 0.75);
      litColor += vec3(0.18, 0.13, 0.04) * uHighlight;
    }

    // Rabbit Hunt golden-ghost spectral tint
    if (uGhostMode > 0.001) {
      float lum = dot(litColor, vec3(0.299, 0.587, 0.114));
      vec3 goldGhost = mix(vec3(0.16, 0.12, 0.04), vec3(0.98, 0.82, 0.38), clamp(lum * 1.15, 0.0, 1.0));
      litColor = mix(litColor, goldGhost, uGhostMode * 0.62);
    }

    gl_FragColor = vec4(litColor, uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export interface CardCurlMaterialUniforms {
  uCurlAmount: { value: number };
  uCurlAngle: { value: number };
  uFlipProgress: { value: number };
  uBackTex: { value: THREE.Texture };
  uFrontTex: { value: THREE.Texture };
  uFrontUvRect: { value: THREE.Vector4 };
  uHighlight: { value: number };
  uGhostMode: { value: number };
  uOpacity: { value: number };
  [uniform: string]: THREE.IUniform<unknown>;
}

export function createCardCurlShaderMaterial(
  maxAnisotropy = 8,
  transparent = false,
): THREE.ShaderMaterial {
  const { texture: frontTex, getUvRect } = getCardFrontAtlas(maxAnisotropy);
  const backTex = getCardBackTexture(maxAnisotropy);
  const hiddenRect = getUvRect('HIDDEN');

  const uniforms: CardCurlMaterialUniforms = {
    uCurlAmount: { value: 0 },
    uCurlAngle: { value: -Math.PI / 4 },
    uFlipProgress: { value: 0 },
    uBackTex: { value: backTex },
    uFrontTex: { value: frontTex },
    uFrontUvRect: {
      value: new THREE.Vector4(hiddenRect[0], hiddenRect[1], hiddenRect[2], hiddenRect[3]),
    },
    uHighlight: { value: 0 },
    uGhostMode: { value: 0 },
    uOpacity: { value: 1 },
  };

  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CARD_CURL_VERTEX_SHADER,
    fragmentShader: CARD_CURL_FRAGMENT_SHADER,
    side: THREE.DoubleSide,
    transparent,
  });
}

export function updateCardMaterialAtlasCard(
  material: THREE.ShaderMaterial,
  card: MaskedCard | null | undefined,
  maxAnisotropy = 8,
): void {
  const { getUvRect } = getCardFrontAtlas(maxAnisotropy);
  const rect = getUvRect(card);
  const vec = material.uniforms.uFrontUvRect?.value as THREE.Vector4 | undefined;
  if (vec) {
    vec.set(rect[0], rect[1], rect[2], rect[3]);
  }
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

// Pre-allocated scratch vectors for card flight / placement
const _cardBasePos = new THREE.Vector3();
const _shoeStartPos = new THREE.Vector3();
const _muckEndPos = new THREE.Vector3();

interface PointerSample {
  y: number;
  t: number;
}

/**
 * Local player's personal 2 hole cards on the velvet felt with:
 * - Left-click press & upward drag (`Δy > 8px`) cylindrical corner-curl peek (`uCurlAmount: 0..1`)
 * - Automatic sync with `useGameStore.isPeeking` (`Space` hold or HUD Peek button)
 * - Fast upward flick release (`vy > 0.6 px/ms`) during local player's turn -> `FOLD` + muck slide
 * - Voluntary single-card bluff click (`showCards([0])` / `showCards([1])`) during `FOLD_WIN_WINDOW`
 * - First-person protective cupping hands while peeking!
 */
export function PeekableHoleCards(): JSX.Element | null {
  const { gl } = useThree();
  const maxAniso = useMemo(() => Math.min(8, gl.capabilities.getMaxAnisotropy() || 4), [gl]);

  const selfPlayerId = useGameStore((s) => s.selfPlayerId);
  const roomState = useGameStore((s) => s.roomState);
  const storeIsPeeking = useGameStore((s) => s.isPeeking);
  const setPeeking = useGameStore((s) => s.setPeeking);
  const sendGameAction = useGameStore((s) => s.sendGameAction);
  const showCards = useGameStore((s) => s.showCards);
  const playFoley = useGameStore((s) => s.playFoley);

  const geometry = useMemo(() => getSharedCardPlaneGeometry(), []);
  const mat0 = useMemo(() => createCardCurlShaderMaterial(maxAniso, false), [maxAniso]);
  const mat1 = useMemo(() => createCardCurlShaderMaterial(maxAniso, false), [maxAniso]);

  // First-person noir gloved/cuffed hands material (shared across cupping hands)
  const skinSleeveMats = useMemo(() => {
    const cuff = new THREE.MeshLambertMaterial({ color: '#e8e0cf' });
    const suit = new THREE.MeshLambertMaterial({ color: '#181a20' });
    const hand = new THREE.MeshStandardMaterial({
      color: '#231f20',
      roughness: 0.62,
      metalness: 0.08,
    });
    return { cuff, suit, hand };
  }, []);

  useEffect(() => {
    return () => {
      mat0.dispose();
      mat1.dispose();
      skinSleeveMats.cuff.dispose();
      skinSleeveMats.suit.dispose();
      skinSleeveMats.hand.dispose();
    };
  }, [mat0, mat1, skinSleeveMats]);

  const selfSeat = useMemo(() => {
    if (!roomState || !selfPlayerId) return null;
    for (const s of roomState.seats) {
      if (s && s.playerId === selfPlayerId) return s;
    }
    return null;
  }, [roomState, selfPlayerId]);

  const card0MeshRef = useRef<THREE.Mesh>(null);
  const card1MeshRef = useRef<THREE.Mesh>(null);
  const handsGroupRef = useRef<THREE.Group>(null);
  const leftCupHandRef = useRef<THREE.Group>(null);
  const rightCupHandRef = useRef<THREE.Group>(null);

  const interactionRef = useRef({
    pointerActive: false,
    pointerCardIdx: 0 as 0 | 1,
    startX: 0,
    startY: 0,
    currentY: 0,
    dragCurlTarget: 0,
    triggeredDragPeek: false,
    samples: [] as PointerSample[],
    hoveredCard: -1 as -1 | 0 | 1,
    currentCurl0: 0,
    currentCurl1: 0,
    currentFlip0: 0,
    currentFlip1: 0,
    lastHandId: null as string | null,
    dealAnimProgress: 1,
    foldAnimProgress: 0,
    wasFolded: false,
  });

  // Keep latest callback/state snapshot in ref for window pointerup listener
  const latestContextRef = useRef({
    canActNow: false,
    isFoldWinSelf: false,
    revealed0: false,
    revealed1: false,
    setPeeking,
    sendGameAction,
    showCards,
    playFoley,
  });

  const canActNow = Boolean(
    roomState &&
      selfSeat &&
      roomState.actingSeat === selfSeat.seatIndex &&
      (roomState.phase === 'PREFLOP' ||
        roomState.phase === 'FLOP' ||
        roomState.phase === 'TURN' ||
        roomState.phase === 'RIVER'),
  );

  const isFoldWinSelf = Boolean(
    roomState &&
      selfSeat &&
      roomState.phase === 'FOLD_WIN_WINDOW' &&
      roomState.winnerSeatOnFold === selfSeat.seatIndex,
  );

  latestContextRef.current = {
    canActNow,
    isFoldWinSelf,
    revealed0: Boolean(selfSeat?.voluntarilyRevealed?.[0]),
    revealed1: Boolean(selfSeat?.voluntarilyRevealed?.[1]),
    setPeeking,
    sendGameAction,
    showCards,
    playFoley,
  };

  // Update card face atlas sub-rects whenever holeCards change
  const cardCode0 = selfSeat?.holeCards?.[0] ?? null;
  const cardCode1 = selfSeat?.holeCards?.[1] ?? null;
  useEffect(() => {
    updateCardMaterialAtlasCard(mat0, cardCode0, maxAniso);
    updateCardMaterialAtlasCard(mat1, cardCode1, maxAniso);
  }, [mat0, mat1, cardCode0, cardCode1, maxAniso]);

  // Global window pointermove / pointerup for silky drag-to-peek & flick-to-fold
  useEffect(() => {
    const onWindowPointerMove = (e: PointerEvent) => {
      const st = interactionRef.current;
      if (!st.pointerActive) return;

      st.currentY = e.clientY;
      const now = performance.now();
      st.samples.push({ y: e.clientY, t: now });
      while (st.samples.length > 8 && now - st.samples[0]!.t > 85) {
        st.samples.shift();
      }

      const dyUp = st.startY - e.clientY;
      if (dyUp > 8) {
        st.dragCurlTarget = Math.min(1, (dyUp - 8) / 96);
        if (!st.triggeredDragPeek) {
          st.triggeredDragPeek = true;
          latestContextRef.current.setPeeking(true);
          latestContextRef.current.playFoley('card_peek');
        }
      } else {
        st.dragCurlTarget = 0;
      }
    };

    const onWindowPointerUp = (e: PointerEvent) => {
      const st = interactionRef.current;
      if (!st.pointerActive) return;

      const now = performance.now();
      st.samples.push({ y: e.clientY, t: now });

      // Compute upward flick velocity (px/ms) over recent ~65 ms window
      let vyUpPxPerMs = 0;
      if (st.samples.length >= 2) {
        let anchorSample = st.samples[0]!;
        for (let i = st.samples.length - 2; i >= 0; i -= 1) {
          const cand = st.samples[i]!;
          if (now - cand.t >= 18 && now - cand.t <= 80) {
            anchorSample = cand;
            break;
          }
        }
        const dtMs = Math.max(1, now - anchorSample.t);
        const dyUp = anchorSample.y - e.clientY;
        vyUpPxPerMs = dyUp / dtMs;
      }

      const totalDragDist = Math.hypot(e.clientX - st.startX, e.clientY - st.startY);
      const clickedCardIdx = st.pointerCardIdx;
      const hadPeeked = st.triggeredDragPeek;

      st.pointerActive = false;
      st.dragCurlTarget = 0;
      st.triggeredDragPeek = false;
      st.samples.length = 0;

      const ctx = latestContextRef.current;
      if (hadPeeked) {
        ctx.setPeeking(false);
      }

      // 1. Fast upward-forward flick release -> FOLD!
      if (vyUpPxPerMs > 0.6 && (st.startY - e.clientY > 22) && ctx.canActNow) {
        localGestureAnimState.cardFoldAtMs = performance.now();
        st.foldAnimProgress = 0.001;
        ctx.sendGameAction('FOLD');
        ctx.playFoley('card_fold');
        return;
      }

      // 2. FOLD_WIN_WINDOW voluntary single-card bluff reveal on clean click
      if (ctx.isFoldWinSelf && totalDragDist < 10) {
        const alreadyShown = clickedCardIdx === 0 ? ctx.revealed0 : ctx.revealed1;
        if (!alreadyShown) {
          ctx.showCards([clickedCardIdx]);
          ctx.playFoley('card_flip');
        }
      }
    };

    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerUp);
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
    };
  }, []);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const st = interactionRef.current;

    if (!roomState || !selfSeat) return;

    // Detect newly dealt hand -> fly hole cards from northern dealer shoe
    if (roomState.handId !== st.lastHandId) {
      st.lastHandId = roomState.handId;
      if (selfSeat.holeCards) {
        st.dealAnimProgress = 0;
        st.foldAnimProgress = 0;
        st.wasFolded = false;
      }
    }

    // Detect fold transition (from HUD Fold button or 3D flick) -> slide cards to dealer muck
    const isFoldedNow = selfSeat.status === 'FOLDED';
    if (isFoldedNow && !st.wasFolded) {
      st.wasFolded = true;
      if (st.foldAnimProgress === 0) {
        st.foldAnimProgress = 0.001;
      }
    } else if (!isFoldedNow) {
      st.wasFolded = false;
      st.foldAnimProgress = 0;
    }

    if (st.dealAnimProgress < 1) {
      st.dealAnimProgress = Math.min(1, st.dealAnimProgress + dt * 2.5);
    }
    if (st.foldAnimProgress > 0 && st.foldAnimProgress < 1) {
      st.foldAnimProgress = Math.min(1, st.foldAnimProgress + dt * 2.9);
    }

    const isShowdownFaceUp =
      (roomState.phase === 'SHOWDOWN' || roomState.phase === 'ALLIN_RUNOUT') &&
      selfSeat.status !== 'FOLDED';

    const targetFlip0 = isShowdownFaceUp || selfSeat.voluntarilyRevealed[0] ? 1 : 0;
    const targetFlip1 = isShowdownFaceUp || selfSeat.voluntarilyRevealed[1] ? 1 : 0;

    st.currentFlip0 = damp(st.currentFlip0, targetFlip0, 11, dt);
    st.currentFlip1 = damp(st.currentFlip1, targetFlip1, 11, dt);

    // Curl target combines 3D mouse drag and Space/HUD store `isPeeking` (disabled once flipped face-up)
    const rawCurl = st.pointerActive
      ? Math.max(st.dragCurlTarget, storeIsPeeking ? 0.86 : 0)
      : storeIsPeeking
        ? 0.86
        : 0;

    const targetCurl0 = targetFlip0 > 0.5 ? 0 : rawCurl;
    const targetCurl1 = targetFlip1 > 0.5 ? 0 : rawCurl;

    st.currentCurl0 = damp(st.currentCurl0, targetCurl0, 20, dt);
    st.currentCurl1 = damp(st.currentCurl1, targetCurl1, 18, dt);

    // Card 0 peels near-right corner (-45 deg), Card 1 peels near-right corner (-38 deg)
    mat0.uniforms.uCurlAmount!.value = st.currentCurl0;
    mat0.uniforms.uCurlAngle!.value = -Math.PI * 0.25;
    mat0.uniforms.uFlipProgress!.value = st.currentFlip0;
    mat0.uniforms.uHighlight!.value =
      isFoldWinSelf && !selfSeat.voluntarilyRevealed[0]
        ? st.hoveredCard === 0
          ? 1.0
          : 0.45
        : 0;

    mat1.uniforms.uCurlAmount!.value = st.currentCurl1;
    mat1.uniforms.uCurlAngle!.value = -Math.PI * 0.23;
    mat1.uniforms.uFlipProgress!.value = st.currentFlip1;
    mat1.uniforms.uHighlight!.value =
      isFoldWinSelf && !selfSeat.voluntarilyRevealed[1]
        ? st.hoveredCard === 1
          ? 1.0
          : 0.45
        : 0;

    const anchor = getSeatAnchor(selfSeat.seatIndex);
    _cardBasePos.set(
      anchor.personalFeltPos[0],
      anchor.personalFeltPos[1],
      anchor.personalFeltPos[2],
    );
    _shoeStartPos.set(DEALER_SHOE_POS[0], DEALER_SHOE_POS[1], DEALER_SHOE_POS[2]);
    _muckEndPos.set(DEALER_MUCK_POS[0], DEALER_MUCK_POS[1], DEALER_MUCK_POS[2]);

    const placeCard = (mesh: THREE.Mesh | null, cardIdx: 0 | 1) => {
      if (!mesh) return;
      const sideSign = cardIdx === 0 ? -1 : 1;
      const lateral = sideSign * 0.036;
      const fwdJitter = cardIdx === 0 ? 0.002 : -0.003;

      let wx =
        _cardBasePos.x + anchor.right[0] * lateral + anchor.forward[0] * fwdJitter;
      let wy = _cardBasePos.y + (cardIdx === 1 ? 0.0006 : 0);
      let wz =
        _cardBasePos.z + anchor.right[2] * lateral + anchor.forward[2] * fwdJitter;

      let spinYaw = anchor.cameraBaseYawRad + sideSign * 0.055;

      // Deal flight arc from northern dealer shoe
      const dealT = Math.min(1, Math.max(0, (st.dealAnimProgress - cardIdx * 0.14) / 0.86));
      if (dealT < 1) {
        const ease = 1 - Math.pow(1 - dealT, 3);
        wx = THREE.MathUtils.lerp(_shoeStartPos.x, wx, ease);
        wz = THREE.MathUtils.lerp(_shoeStartPos.z, wz, ease);
        wy = THREE.MathUtils.lerp(_shoeStartPos.y, wy, ease) + Math.sin(ease * Math.PI) * 0.09;
        spinYaw += (1 - ease) * Math.PI * 1.5;
      }

      // Fold slide & spin across velvet into dealer muck
      if (st.foldAnimProgress > 0) {
        const ease = 1 - Math.pow(1 - st.foldAnimProgress, 2.4);
        wx = THREE.MathUtils.lerp(wx, _muckEndPos.x + sideSign * 0.02, ease);
        wz = THREE.MathUtils.lerp(wz, _muckEndPos.z, ease);
        wy += Math.sin(ease * Math.PI) * 0.015;
        spinYaw += ease * sideSign * 2.2;
      }

      mesh.position.set(wx, wy, wz);
      mesh.rotation.set(0, spinYaw, 0);
      mesh.visible = Boolean(selfSeat.holeCards) && st.foldAnimProgress < 0.98;
    };

    placeCard(card0MeshRef.current, 0);
    placeCard(card1MeshRef.current, 1);

    // Animate first-person protective cupping hands around hole cards during peek
    if (handsGroupRef.current && leftCupHandRef.current && rightCupHandRef.current) {
      handsGroupRef.current.position.copy(_cardBasePos);
      handsGroupRef.current.rotation.set(0, anchor.cameraBaseYawRad, 0);

      const cupAmt = Math.max(st.currentCurl0, st.currentCurl1);
      handsGroupRef.current.visible = cupAmt > 0.02 && st.foldAnimProgress === 0;

      leftCupHandRef.current.position.set(
        -0.115 + cupAmt * 0.032,
        0.016,
        0.08 - cupAmt * 0.065,
      );
      leftCupHandRef.current.rotation.set(0.12, 0.35 + cupAmt * 0.2, -0.18);

      rightCupHandRef.current.position.set(
        0.115 - cupAmt * 0.032,
        0.016,
        0.08 - cupAmt * 0.065,
      );
      rightCupHandRef.current.rotation.set(0.12, -0.35 - cupAmt * 0.2, 0.18);
    }
  });

  if (!roomState || !selfSeat || (!selfSeat.holeCards && selfSeat.status !== 'FOLDED')) {
    return null;
  }

  const handleCardPointerDown = (cardIdx: 0 | 1) => (e: ThreeEvent<PointerEvent>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const st = interactionRef.current;
    st.pointerActive = true;
    st.pointerCardIdx = cardIdx;
    st.startX = e.clientX;
    st.startY = e.clientY;
    st.currentY = e.clientY;
    st.dragCurlTarget = 0;
    st.triggeredDragPeek = false;
    st.samples = [{ y: e.clientY, t: performance.now() }];
  };

  return (
    <group name="local-peekable-hole-cards">
      <mesh
        ref={card0MeshRef}
        geometry={geometry}
        material={mat0}
        castShadow={false}
        receiveShadow={false}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={handleCardPointerDown(0)}
        onPointerOver={(e) => {
          e.stopPropagation();
          interactionRef.current.hoveredCard = 0;
          document.body.style.cursor = 'pointer';
        }}
        onPointerOut={() => {
          if (interactionRef.current.hoveredCard === 0) {
            interactionRef.current.hoveredCard = -1;
          }
          document.body.style.cursor = 'auto';
        }}
      />
      <mesh
        ref={card1MeshRef}
        geometry={geometry}
        material={mat1}
        castShadow={false}
        receiveShadow={false}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={handleCardPointerDown(1)}
        onPointerOver={(e) => {
          e.stopPropagation();
          interactionRef.current.hoveredCard = 1;
          document.body.style.cursor = 'pointer';
        }}
        onPointerOut={() => {
          if (interactionRef.current.hoveredCard === 1) {
            interactionRef.current.hoveredCard = -1;
          }
          document.body.style.cursor = 'auto';
        }}
      />

      {/* First-person protective cupping hands while peeking */}
      <group ref={handsGroupRef} visible={false}>
        <group ref={leftCupHandRef}>
          <mesh material={skinSleeveMats.hand} castShadow={false}>
            <boxGeometry args={[0.026, 0.030, 0.082]} />
          </mesh>
          <mesh position={[0, 0, 0.052]} material={skinSleeveMats.cuff} castShadow={false}>
            <boxGeometry args={[0.029, 0.032, 0.024]} />
          </mesh>
          <mesh position={[0, 0, 0.11]} material={skinSleeveMats.suit} castShadow={false}>
            <boxGeometry args={[0.036, 0.038, 0.10]} />
          </mesh>
        </group>

        <group ref={rightCupHandRef}>
          <mesh material={skinSleeveMats.hand} castShadow={false}>
            <boxGeometry args={[0.026, 0.030, 0.082]} />
          </mesh>
          <mesh position={[0, 0, 0.052]} material={skinSleeveMats.cuff} castShadow={false}>
            <boxGeometry args={[0.029, 0.032, 0.024]} />
          </mesh>
          <mesh position={[0, 0, 0.11]} material={skinSleeveMats.suit} castShadow={false}>
            <boxGeometry args={[0.036, 0.038, 0.10]} />
          </mesh>
        </group>
      </group>
    </group>
  );
}
