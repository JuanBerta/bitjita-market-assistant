// Distance / teleport-energy maths on the BitCraft "Small Hex" grid.

import { pyFixed, roundHalfEven, roundTo } from "./pyformat.js";

// BitJita Claim locationX/locationZ use a 3x coordinate scale compared with
// the in-game Small Hex positions, so they are normalised by 3 first.
export const BITJITA_COORD_SCALE = 3.0;

// In-game teleport cost (1.0). Within one region the cost is distance / 400.
// Across regions it also grows with inventory fill:
//   cost = (distance / 400) * (1 + 0.14 * fill%)
export const CROSS_REGION_FILL_FACTOR = 0.14;

function normalizeCoord(value) {
  if (value === null || value === undefined) return null;
  return Number(value) / BITJITA_COORD_SCALE;
}

function smallHexToCube(x, z) {
  const col = roundHalfEven(normalizeCoord(x));
  const row = roundHalfEven(normalizeCoord(z));

  const cubeX = col - (row - (row & 1)) / 2;
  const cubeZ = row;
  const cubeY = -cubeX - cubeZ;
  return [cubeX, cubeY, cubeZ];
}

/** Hex-grid distance between two points that carry `x` and `z`. */
export function straightDistance(a, b) {
  const ax = a?.x;
  const az = a?.z;
  const bx = b?.x;
  const bz = b?.z;

  const missing = (v) => v === null || v === undefined;
  if (missing(ax) || missing(az) || missing(bx) || missing(bz)) return null;

  const ac = smallHexToCube(ax, az);
  const bc = smallHexToCube(bx, bz);

  return Math.max(
    Math.abs(ac[0] - bc[0]),
    Math.abs(ac[1] - bc[1]),
    Math.abs(ac[2] - bc[2]),
  );
}

/** "872" / "1.1k" / "3.9k" */
export function formatDistance(value) {
  if (value === null || value === undefined) return "-";
  const v = Number(value);
  if (Number.isNaN(v)) return String(value);
  if (Math.abs(v) >= 1000) return `${pyFixed(v / 1000, 1)}k`;
  return pyFixed(v, 0);
}

/** Estimated teleport energy with an empty inventory: ceil(distance / 400). */
export function estimateTp(distance) {
  if (distance === null || distance === undefined) return null;
  const d = Number(distance);
  if (Number.isNaN(d)) return null;
  if (d <= 0) return 0;
  return Math.ceil(d / 400.0);
}

export function formatEstimatedTp(distance) {
  const tp = estimateTp(distance);
  return tp === null ? "-" : String(tp);
}

/** Teleport energy for a deal; across regions it grows with inventory fill. */
export function dealTp(distance, crossRegion, inventoryPercent = 0) {
  if (distance === null || distance === undefined) return null;
  let base = distance / 400.0;
  if (crossRegion) {
    const fill = Math.min(100.0, Math.max(0.0, Number(inventoryPercent || 0)));
    base *= 1 + CROSS_REGION_FILL_FACTOR * fill;
  }
  return Math.ceil(roundTo(base, 6));
}
