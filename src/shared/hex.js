// Distance / teleport-energy maths on the BitCraft "Small Hex" grid.

import { pyFixed, roundHalfEven, roundTo } from "./pyformat.js";

// BitJita Claim locationX/locationZ use a 3x coordinate scale compared with
// the in-game Small Hex positions, so they are normalised by 3 first.
export const BITJITA_COORD_SCALE = 3.0;

// In-game teleport cost (1.0), from the server code (teleportation_energy_state.rs):
//   same region:  ceil(distance_cost)
//   cross-region: ceil(distance_cost * inventory_multiplier)
//   inventory_multiplier = 1 + (filled pockets / total pockets) * (FULL - 1)
// 1 TP per 400 hexes (base ~0), FULL = 15 and 26 pockets (25 backpack + 1 cargo)
// are fitted to in-game readings: 5/26 -> x3.69, 25/26 -> x14.46.
// The real values are static game data and are not in the public repo.
export const TELEPORT_COST_PER_HEX = 1 / 400;
export const FULL_INVENTORY_MULTIPLIER = 15;
export const DEFAULT_TOTAL_POCKETS = 26;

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

/** Cross-region multiplier for the number of filled inventory pockets. */
export function inventoryMultiplier(filledPockets, totalPockets = DEFAULT_TOTAL_POCKETS) {
  const total = Math.max(1, Math.trunc(Number(totalPockets)));
  const filled = Math.min(total, Math.max(0, Math.trunc(Number(filledPockets || 0))));
  return 1 + (filled / total) * (FULL_INVENTORY_MULTIPLIER - 1);
}

/** Teleport energy for a deal; across regions it grows with the filled pockets. */
export function dealTp(distance, crossRegion, filledPockets = 0, totalPockets = DEFAULT_TOTAL_POCKETS) {
  if (distance === null || distance === undefined) return null;
  let base = distance / 400.0;
  if (crossRegion) base *= inventoryMultiplier(filledPockets, totalPockets);
  return Math.ceil(roundTo(base, 6));
}
