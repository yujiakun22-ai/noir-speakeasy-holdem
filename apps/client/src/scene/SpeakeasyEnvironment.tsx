import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useGameStore } from '../store/useGameStore';
import { getTableFeltTexture } from './cardAtlas';
import {
  DEALER_ANCHOR,
  DEALER_MUCK_POS,
  DEALER_SHOE_POS,
  RAIL_OUTER_A,
  RAIL_OUTER_B,
  TABLE_SEMI_MAJOR_A,
  TABLE_SEMI_MINOR_B,
  TABLE_Y,
} from './tableGeometry';

/**
 * Self-contained static BufferGeometry batcher (`mergeStaticSubtree` discipline per `agent.md`):
 * Combines an array of positioned/transformed geometries sharing one material into a single draw call
 * and disposes all temporary source geometries immediately.
 */
function mergeStaticGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const nonIndexedGeos = geos.map((g) => {
    const ni = g.index ? g.toNonIndexed() : g;
    if (ni !== g) g.dispose();
    totalVerts += ni.getAttribute('position').count;
    return ni;
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (const g of nonIndexedGeos) {
    if (!g.getAttribute('normal')) {
      g.computeVertexNormals();
    }
    const posAttr = g.getAttribute('position');
    const normAttr = g.getAttribute('normal');
    for (let i = 0; i < posAttr.count; i += 1) {
      const base = (offset + i) * 3;
      positions[base] = posAttr.getX(i);
      positions[base + 1] = posAttr.getY(i);
      positions[base + 2] = posAttr.getZ(i);
      normals[base] = normAttr ? normAttr.getX(i) : 0;
      normals[base + 1] = normAttr ? normAttr.getY(i) : 1;
      normals[base + 2] = normAttr ? normAttr.getZ(i) : 0;
    }
    offset += posAttr.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.computeBoundingSphere();
  return merged;
}

function makeBox(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  rotY = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rotY !== 0) g.rotateY(rotY);
  g.translate(x, y, z);
  return g;
}

function makeCyl(
  rt: number,
  rb: number,
  h: number,
  seg: number,
  x: number,
  y: number,
  z: number,
  rotX = 0,
  rotZ = 0,
): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  if (rotX !== 0) g.rotateX(rotX);
  if (rotZ !== 0) g.rotateZ(rotZ);
  g.translate(x, y, z);
  return g;
}

/**
 * Builds a smooth 3D sculpted elliptical bolster rail (`Torus`-like oval ring) for the mahogany table armrest.
 */
function createEllipticalBolsterGeometry(
  midA: number,
  midB: number,
  tubeRadiusX: number,
  tubeRadiusY: number,
  ringSegments = 72,
  tubeSegments = 14,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= ringSegments; i += 1) {
    const u = (i / ringSegments) * Math.PI * 2;
    const cu = Math.cos(u);
    const su = Math.sin(u);

    const cx = midA * cu;
    const cz = midB * su;

    // Outward normal in XZ plane
    const nxRaw = cu / midA;
    const nzRaw = su / midB;
    const nLen = Math.hypot(nxRaw, nzRaw) || 1;
    const outX = nxRaw / nLen;
    const outZ = nzRaw / nLen;

    for (let j = 0; j <= tubeSegments; j += 1) {
      const v = (j / tubeSegments) * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);

      const px = cx + outX * (cv * tubeRadiusX);
      const py = sv * tubeRadiusY;
      const pz = cz + outZ * (cv * tubeRadiusX);

      positions.push(px, py, pz);
      normals.push(outX * cv, sv, outZ * cv);
    }
  }

  const stride = tubeSegments + 1;
  for (let i = 0; i < ringSegments; i += 1) {
    for (let j = 0; j < tubeSegments; j += 1) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  return geo;
}

// Pre-allocated scratch vector for directional back-room culling
const _camForward = new THREE.Vector3();

/**
 * 1920s Underground Jazz Speakeasy Room, Oval Velvet Poker Table, Hanging Art-Deco Lamp,
 * Southern High-Stool Spectator Bar Rail, and Northern Tuxedo Dealer Bust & Brass Card Shoe.
 *
 * STRICT 60FPS+ LIGHT REDLINE:
 * - Light #1: Single warm overhead `SpotLight` inside the hanging brass chandelier
 * - Light #2: Soft moody `HemisphereLight` fill (dims smoothly during `riverSweatActive`)
 * - ZERO `PointLight`s anywhere in the scene!
 */
export function SpeakeasyEnvironment(): JSX.Element {
  const { camera, gl } = useThree();
  const maxAniso = useMemo(() => Math.min(8, gl.capabilities.getMaxAnisotropy() || 4), [gl]);

  const riverSweatActive = useGameStore((s) => Boolean(s.roomState?.riverSweatActive));

  const spotLightRef = useRef<THREE.SpotLight>(null);
  const spotTargetRef = useRef<THREE.Object3D>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight>(null);

  // 4 Directional peripheral room decor groups for view-sector back-room culling (`visible = false`)
  const northDecorRef = useRef<THREE.Group>(null);
  const southBarRef = useRef<THREE.Group>(null);
  const eastBoothRef = useRef<THREE.Group>(null);
  const westBoothRef = useRef<THREE.Group>(null);

  useEffect(() => {
    if (spotLightRef.current && spotTargetRef.current) {
      spotLightRef.current.target = spotTargetRef.current;
    }
  }, []);

  const materials = useMemo(() => {
    const feltTex = getTableFeltTexture(maxAniso);
    return {
      felt: new THREE.MeshStandardMaterial({
        map: feltTex,
        roughness: 0.88,
        metalness: 0.02,
      }),
      mahoganyRail: new THREE.MeshStandardMaterial({
        color: '#2d1610',
        roughness: 0.36,
        metalness: 0.10,
      }),
      darkWood: new THREE.MeshLambertMaterial({
        color: '#22130f',
      }),
      floorWood: new THREE.MeshLambertMaterial({
        color: '#17100e',
      }),
      wallPlaster: new THREE.MeshLambertMaterial({
        color: '#141115',
      }),
      boothVelvet: new THREE.MeshLambertMaterial({
        color: '#2e1018',
      }),
      brass: new THREE.MeshStandardMaterial({
        color: '#c9a23f',
        roughness: 0.30,
        metalness: 0.84,
      }),
      lampShadeGlass: new THREE.MeshStandardMaterial({
        color: '#ffcf7d',
        emissive: '#ffaa3b',
        emissiveIntensity: 1.35,
        roughness: 0.25,
        metalness: 0.1,
        side: THREE.DoubleSide,
      }),
      dealerSuit: new THREE.MeshLambertMaterial({ color: '#14151a' }),
      dealerShirt: new THREE.MeshLambertMaterial({ color: '#ebe4d5' }),
      dealerSkin: new THREE.MeshLambertMaterial({ color: '#101014' }),
      dealerVisor: new THREE.MeshStandardMaterial({
        color: '#0e4f36',
        transparent: true,
        opacity: 0.78,
        roughness: 0.22,
      }),
    };
  }, [maxAniso]);

  // Build merged static geometries once at mount (`mergeStaticSubtree` optimization)
  const geometries = useMemo(() => {
    // 1. Oval velvet tabletop surface
    const feltGeo = new THREE.CircleGeometry(1, 72);
    feltGeo.rotateX(-Math.PI / 2);
    feltGeo.scale(TABLE_SEMI_MAJOR_A, 1, TABLE_SEMI_MINOR_B);

    // 2. Sculpted elliptical mahogany padded bolster rail
    const midA = (TABLE_SEMI_MAJOR_A + RAIL_OUTER_A) * 0.5;
    const midB = (TABLE_SEMI_MINOR_B + RAIL_OUTER_B) * 0.5;
    const bolsterGeo = createEllipticalBolsterGeometry(midA, midB, 0.088, 0.036, 72, 14);

    // 3. Inner brass trim ring
    const brassTrimGeo = createEllipticalBolsterGeometry(
      TABLE_SEMI_MAJOR_A - 0.005,
      TABLE_SEMI_MINOR_B - 0.005,
      0.009,
      0.008,
      72,
      8,
    );

    // 4. Merged double-pedestal carved mahogany table base
    const tableBaseGeo = mergeStaticGeometries([
      makeCyl(1.18, 1.12, 0.05, 32, 0, TABLE_Y - 0.035, 0),
      makeCyl(0.16, 0.22, 0.64, 16, -0.58, 0.38, 0),
      makeCyl(0.16, 0.22, 0.64, 16, 0.58, 0.38, 0),
      makeCyl(0.36, 0.40, 0.06, 18, -0.58, 0.04, 0),
      makeCyl(0.36, 0.40, 0.06, 18, 0.58, 0.04, 0),
      makeBox(1.24, 0.07, 0.14, 0, 0.16, 0),
    ]);

    // 5. North Sector Static Woodwork (back bar shelves & wainscoting behind Dealer)
    const northWoodGeo = mergeStaticGeometries([
      makeBox(7.6, 1.25, 0.12, 0, 0.625, -3.55),
      makeBox(2.8, 2.35, 0.26, 0, 1.175, -3.38),
      makeBox(2.5, 0.05, 0.24, 0, 1.45, -3.28),
      makeBox(2.5, 0.05, 0.24, 0, 1.88, -3.28),
      makeBox(0.18, 3.2, 0.18, -2.2, 1.6, -3.45),
      makeBox(0.18, 3.2, 0.18, 2.2, 1.6, -3.45),
    ]);
    const northBrassGeo = mergeStaticGeometries([
      makeBox(2.84, 0.04, 0.28, 0, 2.36, -3.38),
      makeCyl(0.03, 0.035, 0.16, 8, -0.7, 1.55, -3.26),
      makeCyl(0.032, 0.032, 0.18, 8, -0.45, 1.56, -3.26),
      makeCyl(0.028, 0.034, 0.17, 8, 0.42, 1.55, -3.26),
      makeCyl(0.03, 0.035, 0.18, 8, 0.68, 1.56, -3.26),
    ]);

    // 6. South Sector Spectator High-Stool Bar Rail & Brass Footrest (at z = +2.15..2.85)
    const southWoodGeo = mergeStaticGeometries([
      // Curved/long mahogany spectator bar counter in front of spectator eye (z = 2.08, y = 1.06)
      makeBox(3.4, 0.07, 0.34, 0, 1.06, 2.12),
      makeBox(3.2, 1.02, 0.16, 0, 0.51, 2.14),
      // 4 High bar stools along z = 2.52
      makeCyl(0.16, 0.16, 0.06, 14, -1.05, 0.82, 2.52),
      makeCyl(0.04, 0.06, 0.80, 10, -1.05, 0.40, 2.52),
      makeCyl(0.16, 0.16, 0.06, 14, -0.35, 0.82, 2.52),
      makeCyl(0.04, 0.06, 0.80, 10, -0.35, 0.40, 2.52),
      makeCyl(0.16, 0.16, 0.06, 14, 0.35, 0.82, 2.52),
      makeCyl(0.04, 0.06, 0.80, 10, 0.35, 0.40, 2.52),
      makeCyl(0.16, 0.16, 0.06, 14, 1.05, 0.82, 2.52),
      makeCyl(0.04, 0.06, 0.80, 10, 1.05, 0.40, 2.52),
      // Southern wainscoting wall
      makeBox(7.6, 1.25, 0.12, 0, 0.625, 3.65),
    ]);
    const southBrassGeo = mergeStaticGeometries([
      // Classic speakeasy brass bar foot-rail
      makeCyl(0.022, 0.022, 3.2, 10, 0, 0.22, 1.98, 0, Math.PI / 2),
      makeCyl(0.022, 0.022, 3.2, 10, 0, 1.10, 1.96, 0, Math.PI / 2),
    ]);

    // 7. East & West VIP Velvet Booth Banquettes & Wainscoting
    const eastWoodGeo = mergeStaticGeometries([
      makeBox(0.12, 1.25, 7.2, 3.85, 0.625, 0),
      makeBox(0.18, 3.2, 0.18, 3.75, 1.6, -1.6),
      makeBox(0.18, 3.2, 0.18, 3.75, 1.6, 1.6),
      makeBox(0.55, 0.62, 0.85, 3.35, 0.31, 0),
    ]);
    const eastVelvetGeo = mergeStaticGeometries([
      makeBox(0.52, 0.46, 1.45, 3.42, 0.23, -0.95),
      makeBox(0.16, 0.92, 1.45, 3.64, 0.56, -0.95),
      makeBox(0.52, 0.46, 1.45, 3.42, 0.23, 0.95),
      makeBox(0.16, 0.92, 1.45, 3.64, 0.56, 0.95),
    ]);

    const westWoodGeo = mergeStaticGeometries([
      makeBox(0.12, 1.25, 7.2, -3.85, 0.625, 0),
      makeBox(0.18, 3.2, 0.18, -3.75, 1.6, -1.6),
      makeBox(0.18, 3.2, 0.18, -3.75, 1.6, 1.6),
      // Upright Speakeasy Jazz Piano silhouette against West wall
      makeBox(0.58, 1.28, 1.48, -3.45, 0.64, 0.1),
      makeBox(0.24, 0.10, 1.36, -3.12, 0.74, 0.1),
    ]);
    const westVelvetGeo = mergeStaticGeometries([
      makeBox(0.42, 0.48, 0.66, -2.72, 0.24, 0.1),
    ]);

    return {
      feltGeo,
      bolsterGeo,
      brassTrimGeo,
      tableBaseGeo,
      northWoodGeo,
      northBrassGeo,
      southWoodGeo,
      southBrassGeo,
      eastWoodGeo,
      eastVelvetGeo,
      westWoodGeo,
      westVelvetGeo,
    };
  }, []);

  useEffect(() => {
    return () => {
      Object.values(geometries).forEach((g) => g.dispose());
      Object.values(materials).forEach((m) => m.dispose());
    };
  }, [geometries, materials]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);

    // 1. River Sweat Dynamic Atmosphere Dimming (smoothly dims fill light & focuses spotlight!)
    if (hemiLightRef.current) {
      const targetHemi = riverSweatActive ? 0.22 : 0.68;
      hemiLightRef.current.intensity +=
        (targetHemi - hemiLightRef.current.intensity) * (1 - Math.exp(-5 * dt));
    }
    if (spotLightRef.current) {
      const targetSpot = riverSweatActive ? 12.5 : 10.2;
      const targetAngle = riverSweatActive ? Math.PI * 0.30 : Math.PI * 0.44;
      spotLightRef.current.intensity +=
        (targetSpot - spotLightRef.current.intensity) * (1 - Math.exp(-5 * dt));
      spotLightRef.current.angle +=
        (targetAngle - spotLightRef.current.angle) * (1 - Math.exp(-5 * dt));
    }

    // 2. View-Sector Back-Room Culling (`visible = false` on peripheral wall props behind camera!)
    _camForward.set(0, 0, -1).applyQuaternion(camera.quaternion);
    _camForward.y = 0;
    if (_camForward.lengthSq() > 0.001) {
      _camForward.normalize();
      // Sector outward directions from room center: North=(0,-1), South=(0,+1), East=(+1,0), West=(-1,0)
      // Keep sector visible whenever camera is either looking somewhat toward it OR standing opposite it
      if (northDecorRef.current) {
        const toNorthZ = -3.4 - camera.position.z;
        northDecorRef.current.visible = _camForward.z * Math.sign(toNorthZ) > -0.35;
      }
      if (southBarRef.current) {
        const toSouthZ = 2.4 - camera.position.z;
        southBarRef.current.visible =
          Math.abs(toSouthZ) < 0.7 || _camForward.z * Math.sign(toSouthZ) > -0.35;
      }
      if (eastBoothRef.current) {
        const toEastX = 3.5 - camera.position.x;
        eastBoothRef.current.visible = _camForward.x * Math.sign(toEastX) > -0.35;
      }
      if (westBoothRef.current) {
        const toWestX = -3.5 - camera.position.x;
        westBoothRef.current.visible = _camForward.x * Math.sign(toWestX) > -0.35;
      }
    }
  });

  return (
    <group name="speakeasy-environment">
      {/* === STRICT 2-LIGHT BUDGET (1 Warm Overhead SpotLight + 1 HemisphereLight Fill) === */}
      <object3D ref={spotTargetRef} position={[0, TABLE_Y, 0]} />
      <spotLight
        ref={spotLightRef}
        position={[0, 2.28, 0]}
        color="#ffd494"
        intensity={10.2}
        distance={9.5}
        angle={Math.PI * 0.44}
        penumbra={0.74}
        decay={1.85}
        castShadow
        shadow-mapSize-width={512}
        shadow-mapSize-height={512}
        shadow-bias={-0.0005}
      />
      <hemisphereLight ref={hemiLightRef} args={['#4c3d32', '#171217', 0.68]} />

      {/* === HANGING ART-DECO BRASS & AMBER SHADE CHANDELIER === */}
      <group position={[0, 2.34, 0]}>
        {/* Brass ceiling rod */}
        <mesh position={[0, 0.45, 0]} material={materials.brass} castShadow={false}>
          <cylinderGeometry args={[0.014, 0.014, 0.9, 10]} />
        </mesh>
        {/* Outer Art-Deco stepped brass dome */}
        <mesh position={[0, 0.06, 0]} material={materials.brass} castShadow={false}>
          <coneGeometry args={[0.38, 0.22, 8, 1, true]} />
        </mesh>
        <mesh position={[0, -0.05, 0]} material={materials.brass} castShadow={false}>
          <cylinderGeometry args={[0.38, 0.40, 0.035, 8]} />
        </mesh>
        {/* Emissive warm amber glass diffuser (zero extra lights!) */}
        <mesh position={[0, -0.02, 0]} material={materials.lampShadeGlass} castShadow={false}>
          <cylinderGeometry args={[0.32, 0.35, 0.04, 8]} />
        </mesh>
      </group>

      {/* === OVAL SPEAKEASY POKER TABLE (`a = 1.35 m`, `b = 0.82 m`, `y = 0.76 m`) === */}
      <group name="oval-poker-table">
        {/* Woven Emerald-Charcoal Velvet Tabletop */}
        <mesh
          position={[0, TABLE_Y, 0]}
          geometry={geometries.feltGeo}
          material={materials.felt}
          receiveShadow
          castShadow={false}
        />
        {/* Sculpted Mahogany Padded Leather Bolster Rail */}
        <mesh
          position={[0, TABLE_Y + 0.014, 0]}
          geometry={geometries.bolsterGeo}
          material={materials.mahoganyRail}
          receiveShadow
          castShadow={false}
        />
        {/* Brushed Art-Deco Brass Inner Trim */}
        <mesh
          position={[0, TABLE_Y + 0.004, 0]}
          geometry={geometries.brassTrimGeo}
          material={materials.brass}
          castShadow={false}
        />
        {/* Merged Double-Pedestal Mahogany Table Base */}
        <mesh
          geometry={geometries.tableBaseGeo}
          material={materials.darkWood}
          castShadow={false}
          receiveShadow
        />
      </group>

      {/* === NORTHERN TUXEDO DEALER BUST, CHIP RACK & BRASS CARD SHOE `(0, 0.76, -0.88)` === */}
      <group position={[DEALER_ANCHOR[0], DEALER_ANCHOR[1], DEALER_ANCHOR[2] - 0.16]}>
        {/* Tuxedo Vest & Shoulders */}
        <mesh position={[0, 0.18, 0]} material={materials.dealerSuit} castShadow={false}>
          <cylinderGeometry args={[0.17, 0.15, 0.36, 14]} />
        </mesh>
        <mesh position={[0, 0.32, 0]} material={materials.dealerSuit} castShadow={false}>
          <boxGeometry args={[0.40, 0.075, 0.18]} />
        </mesh>
        {/* Crisp White Tuxedo Shirt Bib & Bow-Tie */}
        <mesh
          position={[0, 0.25, 0.135]}
          rotation={[0.2, 0, Math.PI]}
          material={materials.dealerShirt}
          castShadow={false}
        >
          <coneGeometry args={[0.075, 0.16, 3]} />
        </mesh>
        <mesh position={[0, 0.315, 0.148]} material={materials.dealerSuit} castShadow={false}>
          <boxGeometry args={[0.068, 0.024, 0.016]} />
        </mesh>
        {/* Shadowed Croupier Head + Classic Emerald Speakeasy Dealer Visor */}
        <mesh position={[0, 0.46, 0.01]} material={materials.dealerSkin} castShadow={false}>
          <sphereGeometry args={[0.094, 16, 12]} />
        </mesh>
        <mesh position={[0, 0.505, 0.01]} material={materials.dealerShirt} castShadow={false}>
          <cylinderGeometry args={[0.097, 0.097, 0.022, 18]} />
        </mesh>
        <mesh
          position={[0, 0.492, 0.075]}
          rotation={[0.22, 0, 0]}
          scale={[1, 1, 0.72]}
          material={materials.dealerVisor}
          castShadow={false}
        >
          <cylinderGeometry args={[0.105, 0.112, 0.006, 16]} />
        </mesh>
        {/* Resting Gloved Croupier Hands */}
        <mesh position={[-0.12, 0.032, 0.20]} material={materials.dealerShirt} castShadow={false}>
          <boxGeometry args={[0.034, 0.022, 0.065]} />
        </mesh>
        <mesh position={[0.12, 0.032, 0.20]} material={materials.dealerShirt} castShadow={false}>
          <boxGeometry args={[0.034, 0.022, 0.065]} />
        </mesh>
        {/* Brass Dealer Chip Tray */}
        <mesh position={[0, 0.012, 0.26]} material={materials.brass} castShadow={false}>
          <boxGeometry args={[0.22, 0.018, 0.085]} />
        </mesh>
      </group>

      {/* Mahogany & Brass Card Shoe at `DEALER_SHOE_POS` */}
      <group position={[DEALER_SHOE_POS[0], DEALER_SHOE_POS[1], DEALER_SHOE_POS[2]]} rotation={[0, -0.28, 0]}>
        <mesh rotation={[0.18, 0, 0]} material={materials.mahoganyRail} castShadow={false}>
          <boxGeometry args={[0.082, 0.052, 0.135]} />
        </mesh>
        <mesh position={[0, 0.026, 0.01]} rotation={[0.18, 0, 0]} material={materials.brass} castShadow={false}>
          <boxGeometry args={[0.086, 0.006, 0.12]} />
        </mesh>
      </group>

      {/* Subtle Brass Muck Tray Ring at `DEALER_MUCK_POS` */}
      <mesh
        position={[DEALER_MUCK_POS[0], TABLE_Y + 0.0015, DEALER_MUCK_POS[2]]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={materials.brass}
        castShadow={false}
      >
        <ringGeometry args={[0.048, 0.055, 24]} />
      </mesh>

      {/* === SPEAKEASY FLOOR, WALL ENCLOSURE & COFFERED CEILING === */}
      <mesh
        position={[0, 0, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        material={materials.floorWood}
        receiveShadow
        castShadow={false}
      >
        <planeGeometry args={[8.2, 7.6]} />
      </mesh>
      <mesh
        position={[0, 3.22, 0]}
        rotation={[Math.PI / 2, 0, 0]}
        material={materials.wallPlaster}
        castShadow={false}
      >
        <planeGeometry args={[8.2, 7.6]} />
      </mesh>
      {/* 4 Outer Room Shell Walls (inward facing) */}
      <mesh position={[0, 1.6, -3.62]} material={materials.wallPlaster} castShadow={false}>
        <planeGeometry args={[8.0, 3.25]} />
      </mesh>
      <mesh
        position={[0, 1.6, 3.72]}
        rotation={[0, Math.PI, 0]}
        material={materials.wallPlaster}
        castShadow={false}
      >
        <planeGeometry args={[8.0, 3.25]} />
      </mesh>
      <mesh
        position={[3.92, 1.6, 0]}
        rotation={[0, -Math.PI / 2, 0]}
        material={materials.wallPlaster}
        castShadow={false}
      >
        <planeGeometry args={[7.5, 3.25]} />
      </mesh>
      <mesh
        position={[-3.92, 1.6, 0]}
        rotation={[0, Math.PI / 2, 0]}
        material={materials.wallPlaster}
        castShadow={false}
      >
        <planeGeometry args={[7.5, 3.25]} />
      </mesh>

      {/* === DIRECTIONALLY CULLED MERGED PERIPHERAL ARCHITECTURE === */}
      <group ref={northDecorRef} name="culled-north-backbar">
        <mesh geometry={geometries.northWoodGeo} material={materials.darkWood} castShadow={false} />
        <mesh geometry={geometries.northBrassGeo} material={materials.brass} castShadow={false} />
      </group>

      <group ref={southBarRef} name="culled-south-spectator-bar">
        <mesh geometry={geometries.southWoodGeo} material={materials.darkWood} castShadow={false} />
        <mesh geometry={geometries.southBrassGeo} material={materials.brass} castShadow={false} />
      </group>

      <group ref={eastBoothRef} name="culled-east-booths">
        <mesh geometry={geometries.eastWoodGeo} material={materials.darkWood} castShadow={false} />
        <mesh
          geometry={geometries.eastVelvetGeo}
          material={materials.boothVelvet}
          castShadow={false}
        />
      </group>

      <group ref={westBoothRef} name="culled-west-piano">
        <mesh geometry={geometries.westWoodGeo} material={materials.darkWood} castShadow={false} />
        <mesh
          geometry={geometries.westVelvetGeo}
          material={materials.boothVelvet}
          castShadow={false}
        />
      </group>
    </group>
  );
}
