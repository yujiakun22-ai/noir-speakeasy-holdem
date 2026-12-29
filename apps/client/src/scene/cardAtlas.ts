import * as THREE from 'three';
import type { CardCode, MaskedCard } from '@noir-holdem/shared';

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'] as const;
const SUITS = ['c', 'd', 'h', 's'] as const;

type RankChar = (typeof RANKS)[number];
type SuitChar = (typeof SUITS)[number];

const ATLAS_COLS = 8;
const ATLAS_ROWS = 7; // 56 cells: 0..51 = 52 cards, 52 = HIDDEN dark occluded stock, 53 = GHOST frame
const CELL_W = 320;
const CELL_H = 448;
const ATLAS_W = ATLAS_COLS * CELL_W; // 2560
const ATLAS_H = ATLAS_ROWS * CELL_H; // 3136

const CRIMSON = '#b91c1c';
const OBSIDIAN = '#111827';
const GOLD_INK = '#b68f3a';

export interface CardAtlasBundle {
  texture: THREE.CanvasTexture;
  getUvRect: (card: MaskedCard | null | undefined) => [number, number, number, number];
}

let cachedFrontAtlas: CardAtlasBundle | null = null;
let cachedBackTexture: THREE.CanvasTexture | null = null;
let cachedChipTexture: THREE.CanvasTexture | null = null;
let cachedFeltTexture: THREE.CanvasTexture | null = null;

function rankDisplay(rank: RankChar): string {
  return rank === 'T' ? '10' : rank;
}

function suitColor(suit: SuitChar): string {
  return suit === 'h' || suit === 'd' ? CRIMSON : OBSIDIAN;
}

/**
 * Draws crisp vector suit pips directly with Canvas2D Bezier paths
 * so suit symbols look identical and razor-sharp across all OS font stacks.
 */
function drawSuitGlyph(
  ctx: CanvasRenderingContext2D,
  suit: SuitChar,
  cx: number,
  cy: number,
  size: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color;
  const r = size * 0.5;

  ctx.beginPath();
  if (suit === 'd') {
    ctx.moveTo(0, -r * 1.08);
    ctx.quadraticCurveTo(r * 0.22, -r * 0.22, r * 0.86, 0);
    ctx.quadraticCurveTo(r * 0.22, r * 0.22, 0, r * 1.08);
    ctx.quadraticCurveTo(-r * 0.22, r * 0.22, -r * 0.86, 0);
    ctx.quadraticCurveTo(-r * 0.22, -r * 0.22, 0, -r * 1.08);
    ctx.closePath();
    ctx.fill();
  } else if (suit === 'h') {
    const topY = -r * 0.42;
    ctx.moveTo(0, r * 1.02);
    ctx.bezierCurveTo(-r * 1.06, r * 0.28, -r * 1.05, -r * 0.78, -r * 0.48, -r * 0.88);
    ctx.bezierCurveTo(-r * 0.16, -r * 0.94, 0, -r * 0.62, 0, topY);
    ctx.bezierCurveTo(0, -r * 0.62, r * 0.16, -r * 0.94, r * 0.48, -r * 0.88);
    ctx.bezierCurveTo(r * 1.05, -r * 0.78, r * 1.06, r * 0.28, 0, r * 1.02);
    ctx.closePath();
    ctx.fill();
  } else if (suit === 's') {
    ctx.moveTo(0, -r * 1.06);
    ctx.bezierCurveTo(r * 0.98, -r * 0.24, r * 1.04, r * 0.56, r * 0.46, r * 0.66);
    ctx.bezierCurveTo(r * 0.22, r * 0.70, r * 0.08, r * 0.52, 0, r * 0.36);
    ctx.bezierCurveTo(-r * 0.08, r * 0.52, -r * 0.22, r * 0.70, -r * 0.46, r * 0.66);
    ctx.bezierCurveTo(-r * 1.04, r * 0.56, -r * 0.98, -r * 0.24, 0, -r * 1.06);
    ctx.closePath();
    ctx.fill();

    // Stem
    ctx.beginPath();
    ctx.moveTo(0, r * 0.26);
    ctx.quadraticCurveTo(r * 0.08, r * 0.84, r * 0.36, r * 1.04);
    ctx.lineTo(-r * 0.36, r * 1.04);
    ctx.quadraticCurveTo(-r * 0.08, r * 0.84, 0, r * 0.26);
    ctx.closePath();
    ctx.fill();
  } else {
    // Club (trefoil + stem)
    const leafR = r * 0.42;
    ctx.arc(0, -r * 0.48, leafR, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-r * 0.46, r * 0.12, leafR, 0, Math.PI * 2);
    ctx.arc(r * 0.46, r * 0.12, leafR, 0, Math.PI * 2);
    ctx.arc(0, -r * 0.04, leafR * 0.58, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(0, r * 0.14);
    ctx.quadraticCurveTo(r * 0.09, r * 0.82, r * 0.38, r * 1.04);
    ctx.lineTo(-r * 0.38, r * 1.04);
    ctx.quadraticCurveTo(-r * 0.09, r * 0.82, 0, r * 0.14);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Standard casino pip coordinates normalized to center card box [-1..1] x [-1..1].
 */
const PIP_LAYOUTS: Record<string, Array<[number, number, boolean]>> = {
  '2': [
    [0, -0.72, false],
    [0, 0.72, true],
  ],
  '3': [
    [0, -0.74, false],
    [0, 0, false],
    [0, 0.74, true],
  ],
  '4': [
    [-0.52, -0.72, false],
    [0.52, -0.72, false],
    [-0.52, 0.72, true],
    [0.52, 0.72, true],
  ],
  '5': [
    [-0.52, -0.72, false],
    [0.52, -0.72, false],
    [0, 0, false],
    [-0.52, 0.72, true],
    [0.52, 0.72, true],
  ],
  '6': [
    [-0.52, -0.74, false],
    [0.52, -0.74, false],
    [-0.52, 0, false],
    [0.52, 0, false],
    [-0.52, 0.74, true],
    [0.52, 0.74, true],
  ],
  '7': [
    [-0.52, -0.74, false],
    [0.52, -0.74, false],
    [0, -0.37, false],
    [-0.52, 0, false],
    [0.52, 0, false],
    [-0.52, 0.74, true],
    [0.52, 0.74, true],
  ],
  '8': [
    [-0.52, -0.74, false],
    [0.52, -0.74, false],
    [0, -0.37, false],
    [-0.52, 0, false],
    [0.52, 0, false],
    [0, 0.37, true],
    [-0.52, 0.74, true],
    [0.52, 0.74, true],
  ],
  '9': [
    [-0.52, -0.76, false],
    [0.52, -0.76, false],
    [-0.52, -0.26, false],
    [0.52, -0.26, false],
    [0, 0, false],
    [-0.52, 0.26, true],
    [0.52, 0.26, true],
    [-0.52, 0.76, true],
    [0.52, 0.76, true],
  ],
  T: [
    [-0.52, -0.76, false],
    [0.52, -0.76, false],
    [0, -0.50, false],
    [-0.52, -0.25, false],
    [0.52, -0.25, false],
    [-0.52, 0.25, true],
    [0.52, 0.25, true],
    [0, 0.50, true],
    [-0.52, 0.76, true],
    [0.52, 0.76, true],
  ],
};

function drawCardFaceCell(
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  rank: RankChar,
  suit: SuitChar,
): void {
  ctx.save();
  ctx.translate(ox, oy);

  // Vintage noir cream parchment card stock with subtle warm border shading
  const bgGrad = ctx.createRadialGradient(
    CELL_W * 0.5,
    CELL_H * 0.5,
    24,
    CELL_W * 0.5,
    CELL_H * 0.5,
    CELL_H * 0.72,
  );
  bgGrad.addColorStop(0, '#f8f2e4');
  bgGrad.addColorStop(0.75, '#f0e7d2');
  bgGrad.addColorStop(1, '#e1d4b7');

  drawRoundedRect(ctx, 4, 4, CELL_W - 8, CELL_H - 8, 20);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  // Subtle outer charcoal & inner gold-ink Art-Deco hairline
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(28, 24, 20, 0.35)';
  ctx.stroke();

  drawRoundedRect(ctx, 13, 13, CELL_W - 26, CELL_H - 26, 14);
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = 'rgba(182, 143, 58, 0.38)';
  ctx.stroke();

  const color = suitColor(suit);
  const label = rankDisplay(rank);

  // 4-Corner Oversized Jumbo Peek Indices so ANY curled corner exposes crisp rank + suit!
  const drawCornerIndex = (cx: number, cy: number, rotated: boolean) => {
    ctx.save();
    ctx.translate(cx, cy);
    if (rotated) {
      ctx.rotate(Math.PI);
    }
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = label === '10'
      ? '900 44px Georgia, "Times New Roman", serif'
      : '900 50px Georgia, "Times New Roman", serif';
    ctx.fillText(label, 0, -18);
    drawSuitGlyph(ctx, suit, 0, 26, 34, color);
    ctx.restore();
  };

  drawCornerIndex(44, 58, false);
  drawCornerIndex(CELL_W - 44, 58, false);
  drawCornerIndex(44, CELL_H - 58, true);
  drawCornerIndex(CELL_W - 44, CELL_H - 58, true);

  // Inner tableau box
  const boxX = 78;
  const boxY = 92;
  const boxW = CELL_W - 156;
  const boxH = CELL_H - 184;
  const midX = CELL_W * 0.5;
  const midY = CELL_H * 0.5;

  if (rank === 'A') {
    if (suit === 's') {
      // Signature Art-Deco Noir Ace of Spades medallion
      ctx.save();
      ctx.strokeStyle = GOLD_INK;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(midX, midY, 66, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(midX, midY, 58, 0, Math.PI * 2);
      ctx.stroke();
      drawSuitGlyph(ctx, 's', midX, midY - 2, 102, OBSIDIAN);
      ctx.fillStyle = GOLD_INK;
      ctx.font = '700 13px Georgia, serif';
      ctx.textAlign = 'center';
      ctx.fillText('NOIR SPEAKEASY', midX, midY + 86);
      ctx.restore();
    } else {
      drawSuitGlyph(ctx, suit, midX, midY, 106, color);
    }
  } else if (rank === 'J' || rank === 'Q' || rank === 'K') {
    // Art-Deco Royal Court Plaque
    ctx.save();
    drawRoundedRect(ctx, boxX - 4, boxY + 6, boxW + 8, boxH - 12, 8);
    ctx.fillStyle = 'rgba(182, 143, 58, 0.09)';
    ctx.fill();
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = GOLD_INK;
    ctx.stroke();

    // Diagonal Art-Deco rays
    ctx.beginPath();
    ctx.moveTo(boxX, midY);
    ctx.lineTo(midX, boxY + 14);
    ctx.lineTo(boxX + boxW, midY);
    ctx.lineTo(midX, boxY + boxH - 14);
    ctx.closePath();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.25;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.globalAlpha = 1;

    // Crown / Emblem + bold royal monogram
    drawSuitGlyph(ctx, suit, midX, midY - 56, 40, color);
    drawSuitGlyph(ctx, suit, midX, midY + 56, 40, color);

    ctx.fillStyle = color;
    ctx.font = '900 76px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(rank, midX, midY + 2);

    // Gold crown bar above & below
    ctx.fillStyle = GOLD_INK;
    ctx.fillRect(midX - 34, midY - 34, 68, 3);
    ctx.fillRect(midX - 34, midY + 32, 68, 3);
    ctx.restore();
  } else {
    const layout = PIP_LAYOUTS[rank] ?? [];
    for (const [nx, ny, flip] of layout) {
      const px = midX + nx * (boxW * 0.44);
      const py = midY + ny * (boxH * 0.44);
      ctx.save();
      ctx.translate(px, py);
      if (flip) ctx.rotate(Math.PI);
      drawSuitGlyph(ctx, suit, 0, 0, 42, color);
      ctx.restore();
    }
  }

  ctx.restore();
}

function drawHiddenOccludedCell(ctx: CanvasRenderingContext2D, ox: number, oy: number): void {
  ctx.save();
  ctx.translate(ox, oy);
  drawRoundedRect(ctx, 4, 4, CELL_W - 8, CELL_H - 8, 20);
  const grad = ctx.createLinearGradient(0, 0, CELL_W, CELL_H);
  grad.addColorStop(0, '#17151a');
  grad.addColorStop(0.5, '#0d0b0f');
  grad.addColorStop(1, '#1c181f');
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle dark crosshatch so remote peek curl shows only shadowed card underside, zero rank leak
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.08)';
  ctx.lineWidth = 1.5;
  for (let i = -CELL_H; i < CELL_W + CELL_H; i += 24) {
    ctx.beginPath();
    ctx.moveTo(i, 12);
    ctx.lineTo(i - CELL_H + 24, CELL_H - 12);
    ctx.stroke();
  }
  ctx.restore();
}

const CARD_CELL_INDEX = new Map<string, number>();
{
  let idx = 0;
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      CARD_CELL_INDEX.set(`${rank}${suit}`, idx);
      idx += 1;
    }
  }
}

export function getCardFrontAtlas(maxAnisotropy = 8): CardAtlasBundle {
  if (cachedFrontAtlas) return cachedFrontAtlas;

  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_W;
  canvas.height = ATLAS_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for procedural card atlas.');
  }

  ctx.fillStyle = '#0f0d10';
  ctx.fillRect(0, 0, ATLAS_W, ATLAS_H);

  let idx = 0;
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      const col = idx % ATLAS_COLS;
      const row = Math.floor(idx / ATLAS_COLS);
      drawCardFaceCell(ctx, col * CELL_W, row * CELL_H, rank, suit);
      idx += 1;
    }
  }

  // Cell 52: Occluded dark underside for zero-trust 'HIDDEN' cards
  const hiddenCol = 52 % ATLAS_COLS;
  const hiddenRow = Math.floor(52 / ATLAS_COLS);
  drawHiddenOccludedCell(ctx, hiddenCol * CELL_W, hiddenRow * CELL_H);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;

  const uSpan = 1 / ATLAS_COLS;
  const vSpan = 1 / ATLAS_ROWS;
  // Inset slightly by 0.5 texel to prevent atlas mipmap bleeding across neighboring cards
  const padU = 1.0 / ATLAS_W;
  const padV = 1.0 / ATLAS_H;

  const getUvRect = (card: MaskedCard | null | undefined): [number, number, number, number] => {
    const cellIndex =
      card && card !== 'HIDDEN' ? (CARD_CELL_INDEX.get(card as CardCode) ?? 52) : 52;
    const col = cellIndex % ATLAS_COLS;
    const row = Math.floor(cellIndex / ATLAS_COLS);
    // Canvas y=0 is top, WebGL texture v=1 is top
    const u0 = col * uSpan + padU;
    const v0 = 1 - (row + 1) * vSpan + padV;
    return [u0, v0, uSpan - padU * 2, vSpan - padV * 2];
  };

  cachedFrontAtlas = { texture, getUvRect };
  return cachedFrontAtlas;
}

/**
 * Generates an ornate 1920s Art-Deco gold-filigree & obsidian card back texture.
 */
export function getCardBackTexture(maxAnisotropy = 8): THREE.CanvasTexture {
  if (cachedBackTexture) return cachedBackTexture;

  const w = 512;
  const h = 716;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for card back texture.');
  }

  // Vintage cream outer margin
  drawRoundedRect(ctx, 2, 2, w - 4, h - 4, 28);
  ctx.fillStyle = '#efe5cf';
  ctx.fill();

  // Deep obsidian-crimson inner field
  const pad = 20;
  drawRoundedRect(ctx, pad, pad, w - pad * 2, h - pad * 2, 18);
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 30, w * 0.5, h * 0.5, h * 0.55);
  bg.addColorStop(0, '#271722');
  bg.addColorStop(0.55, '#16111a');
  bg.addColorStop(1, '#0c0a0f');
  ctx.fillStyle = bg;
  ctx.fill();

  // Gold double Art-Deco border
  ctx.strokeStyle = '#d4af37';
  ctx.lineWidth = 4;
  ctx.stroke();

  drawRoundedRect(ctx, pad + 10, pad + 10, w - (pad + 10) * 2, h - (pad + 10) * 2, 12);
  ctx.strokeStyle = '#f2d379';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // Clip inner filigree lattice
  ctx.save();
  ctx.clip();

  ctx.strokeStyle = 'rgba(212, 175, 55, 0.34)';
  ctx.lineWidth = 1.5;
  const step = 36;
  for (let x = -h; x < w + h; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + h, h);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x + h, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  // Art-Deco corner sunburst fans
  const corners: Array<[number, number, number]> = [
    [pad + 12, pad + 12, 0],
    [w - pad - 12, pad + 12, Math.PI * 0.5],
    [w - pad - 12, h - pad - 12, Math.PI],
    [pad + 12, h - pad - 12, Math.PI * 1.5],
  ];
  ctx.strokeStyle = '#e5c158';
  ctx.lineWidth = 2;
  for (const [cx, cy, rot] of corners) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    for (let r = 24; r <= 72; r += 16) {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Central Art-Deco diamond & medallion crest
  const mx = w * 0.5;
  const my = h * 0.5;
  ctx.fillStyle = '#141018';
  ctx.strokeStyle = '#e5c158';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(mx, my - 128);
  ctx.lineTo(mx + 92, my);
  ctx.lineTo(mx, my + 128);
  ctx.lineTo(mx - 92, my);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(mx, my, 56, 0, Math.PI * 2);
  ctx.fillStyle = '#1d1420';
  ctx.fill();
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // Sunburst rays inside crest
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 16; i += 1) {
    const a = (i * Math.PI * 2) / 16;
    ctx.beginPath();
    ctx.moveTo(mx + Math.cos(a) * 26, my + Math.sin(a) * 26);
    ctx.lineTo(mx + Math.cos(a) * 52, my + Math.sin(a) * 52);
    ctx.stroke();
  }

  ctx.fillStyle = '#f2d379';
  ctx.font = '900 28px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', mx, my + 1);

  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;

  cachedBackTexture = texture;
  return texture;
}

/**
 * Greyscale/ivory clay casino chip face texture designed to multiply cleanly with
 * `InstancedMesh` per-instance denomination colors.
 */
export function getChipTopTexture(maxAnisotropy = 4): THREE.CanvasTexture {
  if (cachedChipTexture) return cachedChipTexture;

  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for chip texture.');
  }

  const c = size * 0.5;
  ctx.fillStyle = '#d8d2c7';
  ctx.fillRect(0, 0, size, size);

  // Main colored body disc (white multiplies to instanceColor)
  ctx.beginPath();
  ctx.arc(c, c, c - 2, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // 8 bright ivory edge spots
  ctx.save();
  ctx.translate(c, c);
  for (let i = 0; i < 8; i += 1) {
    ctx.save();
    ctx.rotate((i * Math.PI * 2) / 8);
    ctx.fillStyle = '#f5efe2';
    ctx.fillRect(-12, -c + 2, 24, 24);
    ctx.restore();
  }
  ctx.restore();

  // Recessed ring & bright center inlay
  ctx.beginPath();
  ctx.arc(c, c, c * 0.62, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(20, 18, 20, 0.45)';
  ctx.lineWidth = 5;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(c, c, c * 0.48, 0, Math.PI * 2);
  ctx.fillStyle = '#f4ede0';
  ctx.fill();
  ctx.strokeStyle = '#c8a856';
  ctx.lineWidth = 3;
  ctx.stroke();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;

  cachedChipTexture = texture;
  return texture;
}

/**
 * Rich woven emerald-charcoal speakeasy poker felt texture with Art-Deco gold trim
 * and 5 subtle community card placement frames.
 */
export function getTableFeltTexture(maxAnisotropy = 8): THREE.CanvasTexture {
  if (cachedFeltTexture) return cachedFeltTexture;

  const w = 2048;
  const h = 1244; // Matches 1.35 : 0.82 oval aspect ratio
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for table felt texture.');
  }

  const cx = w * 0.5;
  const cy = h * 0.5;

  // Deep emerald velvet radial gradient
  const grad = ctx.createRadialGradient(cx, cy, 40, cx, cy, w * 0.52);
  grad.addColorStop(0, '#184b39');
  grad.addColorStop(0.52, '#11382b');
  grad.addColorStop(0.84, '#0b251c');
  grad.addColorStop(1, '#071712');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Micro velvet weave grain
  ctx.fillStyle = 'rgba(255, 248, 225, 0.018)';
  for (let y = 0; y < h; y += 6) {
    for (let x = (y % 12 === 0 ? 0 : 3); x < w; x += 8) {
      ctx.fillRect(x, y, 2, 2);
    }
  }

  // Subtle outer Art-Deco gold pinstripe inside rail
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = 'rgba(212, 175, 55, 0.32)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.445, h * 0.445, 0, 0, Math.PI * 2);
  ctx.stroke();

  // Subtle Noir Club crest text above community board
  ctx.fillStyle = 'rgba(212, 175, 55, 0.20)';
  ctx.font = '700 32px Georgia, serif';
  ctx.textAlign = 'center';
  ctx.fillText('NOIR SPEAKEASY · HOLD’EM CLUB', 0, -150);

  // 5 Community card gold hairline slot frames at center (matching x = [-0.168..+0.168], z = -0.05)
  // Scale: w represents 2 * 1.35 = 2.70 m => ~758.5 px/m
  const pxPerMeterX = w / 2.7;
  const pxPerMeterY = h / 1.64;
  const slotW = 0.066 * pxPerMeterX;
  const slotH = 0.091 * pxPerMeterY;
  const slotCenterY = -0.05 * pxPerMeterY;

  ctx.strokeStyle = 'rgba(212, 175, 55, 0.34)';
  ctx.lineWidth = 2.4;
  for (let i = 0; i < 5; i += 1) {
    const sx = (i - 2) * 0.084 * pxPerMeterX;
    drawRoundedRect(ctx, sx - slotW * 0.5, slotCenterY - slotH * 0.5, slotW, slotH, 6);
    ctx.stroke();
  }

  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;

  cachedFeltTexture = texture;
  return texture;
}
