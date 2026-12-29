import * as THREE from 'three';

/**
 * World scale: 1 unit = 1 meter.
 * Coordinate convention:
 *   +Y = up (floor at y = 0, tabletop velvet surface at y = 0.76)
 *   -Z = North (Dealer position at (0, 0.76, -0.88) facing South +Z)
 *   +Z = South (Spectator high-stool bar rail at z = +2.38 facing North -Z)
 *   +X = East, -X = West
 */
export const TABLE_SEMI_MAJOR_A = 1.35;
export const TABLE_SEMI_MINOR_B = 0.82;
export const TABLE_Y = 0.76;

export const RAIL_OUTER_A = 1.50;
export const RAIL_OUTER_B = 0.97;

/** Embossed gold elliptical Betting Line semi-axes (~0.34 m inside velvet edge on all sides) */
export const BETTING_LINE_A = 1.01;
export const BETTING_LINE_B = 0.48;

export const SEATED_EYE_Y = 1.24;
export const SEATED_BASE_PITCH_DEG = -20;

export const SPECTATOR_EYE_Y = 1.55;
export const SPECTATOR_BASE_PITCH_DEG = -19;

export const DEALER_ANCHOR: readonly [number, number, number] = [0, TABLE_Y, -0.88];
export const DEALER_SHOE_POS: readonly [number, number, number] = [0.22, TABLE_Y + 0.028, -0.80];
export const DEALER_MUCK_POS: readonly [number, number, number] = [-0.20, TABLE_Y + 0.004, -0.76];

export const SPECTATOR_CAMERA_POSE = {
  eyePos: [0, SPECTATOR_EYE_Y, 2.38] as readonly [number, number, number],
  cameraBaseYawRad: 0,
  basePitchDeg: SPECTATOR_BASE_PITCH_DEG,
};

/**
 * 8 seats distributed strictly clockwise from North (0 deg = Dealer at 12 o'clock),
 * avoiding the [-40 deg, +40 deg] northern dealer sector.
 * Looking down from +Y:
 *   Seat 0 = 40° (NE, immediate clockwise left of Dealer)
 *   Seat 1 = 80° (E-NE)
 *   Seat 2 = 120° (E-SE)
 *   Seat 3 = 160° (S-SE)
 *   Seat 4 = 200° (S-SW)
 *   Seat 5 = 240° (W-SW)
 *   Seat 6 = 280° (W-NW)
 *   Seat 7 = 320° (NW, immediate right of Dealer)
 *
 * From any seated player's first-person view facing table center (0, 0.76, 0),
 * sweeping gaze from left to right traverses fellow players in true clockwise seat order.
 */
export const SEAT_ANGLES_CLOCKWISE_DEG: readonly number[] = [
  40, 80, 120, 160, 200, 240, 280, 320,
];

export interface SeatAnchor {
  seatIndex: number;
  angleFromNorthDeg: number;
  angleFromNorthRad: number;
  /** Point on inner velvet boundary (a*sin φ, TABLE_Y, -b*cos φ) */
  feltEdgePos: [number, number, number];
  /** Center of mahogany padded rail (open seat plaque anchor) */
  railPlaquePos: [number, number, number];
  /** First-person seated camera eye position (y = 1.24 m) */
  eyePos: [number, number, number];
  /** Seated avatar root anchor on tabletop level behind rail */
  avatarRootPos: [number, number, number];
  /** Personal felt zone center (~0.38 m ahead of player rail / ~0.57 m horizontal from eye) */
  personalFeltPos: [number, number, number];
  /** Personal denomination chip tray anchor (to player's right of hole cards) */
  chipTrayPos: [number, number, number];
  /** Crystal whiskey rocks glass anchor (to player's left-front of hole cards) */
  whiskeyGlassPos: [number, number, number];
  /** Street bet chip stack anchor (inside the gold elliptical Betting Line) */
  streetBetPos: [number, number, number];
  /** Dealer / SB / BB / ALL-IN plaque anchor */
  buttonPuckPos: [number, number, number];
  /** Unit horizontal vector pointing inward toward table center (0, TABLE_Y, 0) */
  forward: [number, number, number];
  /** Unit horizontal vector pointing to the seated player's own right hand */
  right: [number, number, number];
  /** Three.js Camera YXZ base rotation.y so camera (-Z_local) faces `forward` */
  cameraBaseYawRad: number;
  /** Three.js Group/Mesh rotation.y so local +Z faces `forward` (toward table center) */
  avatarFacingYawRad: number;
}

function buildSeatAnchor(seatIndex: number, angleDeg: number): SeatAnchor {
  const phi = (angleDeg * Math.PI) / 180;
  const edgeX = TABLE_SEMI_MAJOR_A * Math.sin(phi);
  const edgeZ = -TABLE_SEMI_MINOR_B * Math.cos(phi);

  const radialLen = Math.hypot(edgeX, edgeZ);
  const outX = edgeX / radialLen;
  const outZ = edgeZ / radialLen;

  // Player faces inward toward table center (0, TABLE_Y, 0)
  const fwdX = -outX;
  const fwdZ = -outZ;

  // Right-handed basis: right = normalize(forward × up) = (-fwdZ, 0, fwdX) = (outZ, 0, -outX)
  const rightX = -fwdZ;
  const rightZ = fwdX;

  // Eye sits naturally behind the 15 cm mahogany bolster rail (0.38 m outside inner velvet edge)
  const eyeRadialOffset = 0.38;
  const eyeX = edgeX + outX * eyeRadialOffset;
  const eyeZ = edgeZ + outZ * eyeRadialOffset;

  // Avatar chest/root sits slightly closer to chair center behind outer rail
  const avatarOffset = 0.30;
  const avatarX = edgeX + outX * avatarOffset;
  const avatarZ = edgeZ + outZ * avatarOffset;

  // Open seat brass plaque rests squarely on top of mahogany bolster rail
  const plaqueOffset = 0.075;
  const plaqueX = edgeX + outX * plaqueOffset;
  const plaqueZ = edgeZ + outZ * plaqueOffset;

  // Personal felt center: 0.195 m inside inner velvet edge (~0.38 m ahead of bolster front, ~0.575 m from eye)
  const feltInward = 0.195;
  const personalX = edgeX + fwdX * feltInward;
  const personalZ = edgeZ + fwdZ * feltInward;

  // Personal denomination chip columns: 0.175 m to player's right
  const chipTrayX = personalX + rightX * 0.175 + fwdX * 0.015;
  const chipTrayZ = personalZ + rightZ * 0.175 + fwdZ * 0.015;

  // Crystal whiskey rocks glass: 0.175 m to player's left, slightly forward
  const glassX = personalX - rightX * 0.175 + fwdX * 0.03;
  const glassZ = personalZ - rightZ * 0.175 + fwdZ * 0.03;

  // Street bet chip stack: well inside the embossed gold elliptical Betting Line
  const betInward = 0.44;
  const streetBetX = edgeX + fwdX * betInward;
  const streetBetZ = edgeZ + fwdZ * betInward;

  // Dealer / Blind / ALL-IN puck position: slightly left-forward of personal cards near betting line
  const puckInward = 0.31;
  const puckX = edgeX + fwdX * puckInward - rightX * 0.105;
  const puckZ = edgeZ + fwdZ * puckInward - rightZ * 0.105;

  const cameraBaseYawRad = Math.atan2(-fwdX, -fwdZ);
  const avatarFacingYawRad = Math.atan2(fwdX, fwdZ);

  return {
    seatIndex,
    angleFromNorthDeg: angleDeg,
    angleFromNorthRad: phi,
    feltEdgePos: [edgeX, TABLE_Y, edgeZ],
    railPlaquePos: [plaqueX, TABLE_Y + 0.034, plaqueZ],
    eyePos: [eyeX, SEATED_EYE_Y, eyeZ],
    avatarRootPos: [avatarX, TABLE_Y, avatarZ],
    personalFeltPos: [personalX, TABLE_Y + 0.0015, personalZ],
    chipTrayPos: [chipTrayX, TABLE_Y + 0.001, chipTrayZ],
    whiskeyGlassPos: [glassX, TABLE_Y + 0.001, glassZ],
    streetBetPos: [streetBetX, TABLE_Y + 0.001, streetBetZ],
    buttonPuckPos: [puckX, TABLE_Y + 0.0015, puckZ],
    forward: [fwdX, 0, fwdZ],
    right: [rightX, 0, rightZ],
    cameraBaseYawRad,
    avatarFacingYawRad,
  };
}

export const SEAT_ANCHORS: readonly SeatAnchor[] = SEAT_ANGLES_CLOCKWISE_DEG.map((deg, idx) =>
  buildSeatAnchor(idx, deg),
);

export function getSeatAnchor(seatIndex: number): SeatAnchor {
  const clamped = ((seatIndex % 8) + 8) % 8;
  return SEAT_ANCHORS[clamped]!;
}

/**
 * Returns true when world point (x, z) is on or inside the embossed gold elliptical Betting Line.
 */
export function isInsideBettingLine(x: number, z: number): boolean {
  const nx = x / BETTING_LINE_A;
  const nz = z / BETTING_LINE_B;
  return nx * nx + nz * nz <= 1.0;
}

/**
 * Shared module-level mutable ref indicating whether the pointer is currently hovering
 * the local player's personal chip tray so `FirstPersonRig` yields mouse wheel events
 * to chip bet sizing instead of squint-zooming camera FOV.
 */
export const chipTrayHoverState = {
  isHovered: false,
};

/**
 * Local table gesture signal state used to drive responsive first-person hand animations
 * (two-finger double-tap check on velvet, whiskey glass sip, chip push, card peek).
 */
export const localGestureAnimState = {
  checkKnockAtMs: 0,
  whiskeySipAtMs: 0,
  chipPushAtMs: 0,
  cardFoldAtMs: 0,
};

/**
 * Computes world coordinate from a seat-local offset (rightOffset, upOffset, forwardOffset)
 * without allocating any `THREE.Vector3` when writing into `out`.
 */
export function seatLocalToWorld(
  anchor: SeatAnchor,
  origin: readonly [number, number, number],
  rightOffset: number,
  upOffset: number,
  forwardOffset: number,
  out: THREE.Vector3,
): THREE.Vector3 {
  out.set(
    origin[0] + anchor.right[0] * rightOffset + anchor.forward[0] * forwardOffset,
    origin[1] + upOffset,
    origin[2] + anchor.right[2] * rightOffset + anchor.forward[2] * forwardOffset,
  );
  return out;
}
