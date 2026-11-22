// Shared Claim catalogue: regions, Claim lookup and autocomplete.

import { apiGet } from "./api.js";
import { cf, cmp, firstValue, toNumber } from "./util.js";
import {
  normalizeRegionId,
  parseRegionSelection,
} from "../shared/region.js";

export const CLAIM_CATALOG_TTL_MS = 300_000; // 5 minutes

const catalog = { time: 0, claims: [], byId: new Map() };
let catalogLoad = null;
const claimMemo = new Map();
const autocompleteCache = new Map();

function indexClaims(claims) {
  const byId = new Map();
  for (const claim of claims) {
    const id = firstValue(claim, "entityId", "id");
    if (id !== null) byId.set(String(id), claim);
  }
  return byId;
}

async function downloadCatalog() {
  const claims = [];
  const seen = new Set();
  const limit = 100;

  for (let page = 1; page <= 500; page += 1) {
    const data = await apiGet("/claims", {
      page,
      limit,
      sort: "name",
      order: "asc",
    });

    const rows = data?.claims || [];
    if (rows.length === 0) break;

    let added = 0;
    for (const claim of rows) {
      const id = firstValue(claim, "entityId", "id");
      const key =
        id !== null
          ? String(id)
          : `${cf(claim.name)}\u0001${cf(claim.regionName)}`;

      if (seen.has(key)) continue;
      seen.add(key);
      claims.push(claim);
      added += 1;
    }

    if (rows.length < limit) break;
    // Defensive protection in case an API deployment ignores page=.
    if (added === 0) break;
  }

  claims.sort((a, b) => cmp(cf(a.name), cf(b.name)));

  catalog.time = Date.now();
  catalog.claims = claims;
  catalog.byId = indexClaims(claims);
  autocompleteCache.clear();
  return claims;
}

/** Download the full Claim catalogue once and reuse it. */
export async function getClaimCatalog(forceRefresh = false) {
  const age = Date.now() - catalog.time;
  if (catalog.claims.length > 0 && !forceRefresh && age < CLAIM_CATALOG_TTL_MS) {
    return catalog.claims;
  }

  // Concurrent callers share a single download.
  if (!catalogLoad) {
    catalogLoad = downloadCatalog().finally(() => {
      catalogLoad = null;
    });
  }
  return catalogLoad;
}

function getCachedClaimById(claimId) {
  if (!claimId) return null;
  const claim = catalog.byId.get(String(claimId));
  if (claim !== undefined && Date.now() - catalog.time < CLAIM_CATALOG_TTL_MS) {
    return claim;
  }
  return null;
}

async function loadClaim(claimId) {
  const cached = getCachedClaimById(claimId);
  if (cached !== null) return cached;

  // Prefer one shared catalogue request over per-order Claim requests.
  if (catalog.claims.length === 0) {
    try {
      await getClaimCatalog();
      const fromCatalog = getCachedClaimById(claimId);
      if (fromCatalog !== null) return fromCatalog;
    } catch {
      // fall back to the single-Claim endpoint
    }
  }

  // Fallback for claims created after the catalogue was cached.
  try {
    const data = await apiGet(`/claims/${claimId}`);
    return data?.claim || {};
  } catch {
    return {};
  }
}

/** Claim by entity id ({} when unknown). Results are memoised. */
export async function getClaim(claimId) {
  if (!claimId) return {};
  const key = String(claimId);
  if (claimMemo.has(key)) return claimMemo.get(key);

  const claim = await loadClaim(key);
  if (claimMemo.size >= 4096) claimMemo.clear();
  claimMemo.set(key, claim);
  return claim;
}

export function claimCoordinates(claim) {
  const x = toNumber(
    firstValue(claim, "locationX", "x", "centerX", "coordinateX", "posX"),
  );
  const z = toNumber(
    firstValue(claim, "locationZ", "z", "centerZ", "coordinateZ", "posZ", "y"),
  );
  return [x, z];
}

/** All known regions ("Zephyra R19") from the shared catalogue. */
export async function marketRegions() {
  const found = new Map();

  for (const claim of await getClaimCatalog()) {
    const region = String(firstValue(claim, "regionName", "region") ?? "").trim();
    const regionId = firstValue(claim, "regionId", "regionID");
    if (!region) continue;

    const rid = normalizeRegionId(regionId);
    const label = rid ? `${region} ${rid}` : region;
    found.set(cf(label), label);
  }

  return [...found.values()].sort((a, b) => cmp(cf(a), cf(b)));
}

/** Resolve a Claim (position, region, id) from the shared catalogue. */
export async function resolveClaimByName(name, preferredRegion = null) {
  if (!name || name.trim().length < 2) return null;

  const wantedName = cf(name.trim());
  let claims = (await getClaimCatalog()).filter(
    (claim) => cf(String(claim.name ?? "").trim()) === wantedName,
  );

  if (preferredRegion) {
    const [wantedRegion, wantedRid] = parseRegionSelection(preferredRegion);

    const sameRegion = claims.filter((claim) => {
      const claimRegion = String(claim.regionName ?? "").trim();
      const claimRid = normalizeRegionId(claim.regionId);

      if (wantedRegion && cf(claimRegion) !== cf(wantedRegion)) return false;
      if (wantedRid && claimRid && claimRid !== wantedRid) return false;
      return true;
    });

    if (sameRegion.length > 0) claims = sameRegion;
  }

  if (claims.length === 0) return null;

  const claim = claims[0];
  return {
    claim: claim.name || name,
    region: claim.regionName || preferredRegion || "?",
    region_id: claim.regionId ?? null,
    x: toNumber(claim.locationX),
    z: toNumber(claim.locationZ),
    claim_id: claim.entityId ? String(claim.entityId) : null,
  };
}

function claimDisplayLabel(claim) {
  const name = String(claim.name ?? "").trim();
  const region = String(claim.regionName ?? "").trim();
  const rid = normalizeRegionId(claim.regionId);

  let regionPart = region;
  if (rid) regionPart = region ? `${region} ${rid}` : rid;

  return regionPart ? `${name} — ${regionPart}` : name;
}

export function claimNameFromDisplay(value) {
  return String(value ?? "").split(" — ")[0].trim();
}

/** Claim labels ("Name — Region R19") filtered locally from the catalogue. */
export async function claimAutocompleteNames(query, regionFilter = "") {
  const q = cf(String(query ?? "").trim());
  const regionText = String(regionFilter ?? "").trim();

  const cacheKey = `${q}\u0000${regionText}`;
  const catalogClaims = await getClaimCatalog();
  if (autocompleteCache.has(cacheKey)) return autocompleteCache.get(cacheKey);

  const [wantedRegion, wantedRid] = parseRegionSelection(regionText);
  const labels = [];
  const seen = new Set();

  for (const claim of catalogClaims) {
    const claimName = String(claim.name ?? "").trim();
    if (!claimName) continue;

    if (q && !cf(claimName).includes(q)) continue;

    if (regionText) {
      const claimRegion = String(claim.regionName ?? "").trim();
      const claimRid = normalizeRegionId(claim.regionId);

      if (wantedRegion && cf(claimRegion) !== cf(wantedRegion)) continue;
      if (wantedRid && claimRid && claimRid !== wantedRid) continue;
    }

    const label = claimDisplayLabel(claim);
    if (!label) continue;

    const key = cf(label);
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
  }

  labels.sort((a, b) => {
    const rankA = q ? !cf(claimNameFromDisplay(a)).startsWith(q) : false;
    const rankB = q ? !cf(claimNameFromDisplay(b)).startsWith(q) : false;
    if (rankA !== rankB) return rankA ? 1 : -1;
    return cmp(cf(a), cf(b));
  });

  if (autocompleteCache.size > 2048) autocompleteCache.clear();
  autocompleteCache.set(cacheKey, labels);
  return labels;
}
