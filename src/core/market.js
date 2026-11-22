// Market data: items, categories, sell orders and armor sets.

import { nameMatches } from "../shared/itemquery.js";
import { apiGet } from "./api.js";
import {
  claimCoordinates,
  getClaim,
  resolveClaimByName,
} from "./claims.js";
import {
  MAX_API_WORKERS,
  TtlCache,
  cf,
  cmp,
  copyList,
  firstValue,
  isBlank,
  mapLimit,
  toNumber,
} from "./util.js";
import { normalizeRegionId } from "../shared/region.js";

export { RARITIES, TIERS } from "../shared/constants.js";

export const ARMOR_PIECE_SUFFIXES = [
  // Leather / cloth-like pieces
  "Belt", "Cap", "Leggings", "Gloves", "Shirt", "Boots", "Shorts",
  // Metal armor pieces seen on BitJita
  "Bracers", "Legguards",
  // Extra common armor suffixes for forward compatibility
  "Helmet", "Helm", "Chestplate", "Greaves", "Gauntlets", "Cuirass",
  "Hood", "Robe", "Trousers", "Pants", "Shoes",
];

export const ARMOR_CATEGORY_BY_TYPE = {
  Leather: "Leather Clothing",
  Metal: "Metal Armor",
  Cloth: "Cloth Clothing",
};

const ARMOR_CATEGORY_KEYWORDS = {
  Leather: ["leather", "clothing"],
  Metal: ["metal", "armor"],
  Cloth: ["cloth", "clothing"],
};

const LEATHER_SETS = [
  ["Rough Leather Set", "Rough Leather", "T1"],
  ["Simple Leather Set", "Simple Leather", "T2"],
  ["Sturdy Leather Set", "Sturdy Leather", "T3"],
  ["Fine Leather Set", "Fine Leather", "T4"],
  ["Exquisite Leather Set", "Exquisite Leather", "T5"],
  ["Peerless Leather Set", "Peerless Leather", "T6"],
  ["Ornate Leather Set", "Ornate Leather", "T7"],
  ["Pristine Leather Set", "Pristine Leather", "T8"],
  ["Magnificent Leather Set", "Magnificent Leather", "T9"],
  ["Flawless Leather Set", "Flawless Leather", "T10"],
];

const MARKET_SEARCH_TTL_MS = 20_000; // listings change often
const ORDER_CACHE_TTL_MS = 15_000;

const marketSearchCache = new TtlCache();
const orderCache = new TtlCache();

// ---------------------------------------------------------------------------
// Items and orders
// ---------------------------------------------------------------------------

export function normalizeItem(raw) {
  const rawMarketType = firstValue(raw, "itemOrCargo", "marketType", "itemType", "item_type");
  let marketType = "item";

  if (typeof rawMarketType === "string") {
    const lowered = rawMarketType.trim().toLowerCase();
    if (lowered.includes("cargo") || lowered === "1") marketType = "cargo";
  } else if (rawMarketType === 1) {
    marketType = "cargo";
  }

  return {
    id: firstValue(raw, "id", "itemId"),
    name: firstValue(raw, "name", "itemName") || "",
    tier: toNumber(firstValue(raw, "tier", "itemTier")),
    rarity: firstValue(raw, "rarityStr", "itemRarityStr") || "",
    category: firstValue(raw, "tag", "itemTag", "category", "categoryName") || "",
    market_type: marketType,
    raw,
  };
}

/** Turn one raw sell order into the flat shape used everywhere else. */
export async function normalizeOrder(order, item) {
  const nested = order && typeof order.claim === "object" ? order.claim : null;
  const nestedClaim = nested && !Array.isArray(nested) ? nested : null;

  let claimId = firstValue(order, "claimEntityId", "claimId", "marketClaimEntityId");
  if (!claimId && nestedClaim) claimId = firstValue(nestedClaim, "entityId", "id");

  // Prefer the Claim identity exposed by the market order itself so a stale
  // Claim-id cache entry can never make an order inherit another Claim's
  // coordinates.
  let orderClaimName = firstValue(order, "claimName", "marketName");
  if (!orderClaimName && nestedClaim) orderClaimName = firstValue(nestedClaim, "name");

  let orderRegion = firstValue(order, "regionName", "region");
  if (!orderRegion && nestedClaim) {
    orderRegion = firstValue(nestedClaim, "regionName", "region");
  }

  let orderRegionId = firstValue(order, "regionId", "regionID");
  if (isBlank(orderRegionId) && nestedClaim) {
    orderRegionId = firstValue(nestedClaim, "regionId", "regionID");
  }

  const claimData = claimId ? await getClaim(String(claimId)) : {};

  // Validate that the id-resolved Claim is the one named by the order.
  const claimDataName = String(firstValue(claimData, "name") ?? "").trim();

  let resolvedByName = null;
  if (orderClaimName) {
    const namesMatch =
      claimDataName && cf(claimDataName) === cf(String(orderClaimName).trim());

    if (!namesMatch) {
      let preferredRegion = String(orderRegion ?? "").trim();
      const rid = normalizeRegionId(orderRegionId);
      if (preferredRegion && rid) preferredRegion = `${preferredRegion} ${rid}`;

      try {
        resolvedByName = await resolveClaimByName(
          String(orderClaimName).trim(),
          preferredRegion || null,
        );
      } catch {
        resolvedByName = null;
      }
    }
  }

  let claimName;
  let region;
  let regionId;
  let x;
  let z;

  if (resolvedByName) {
    claimName = resolvedByName.claim || orderClaimName;
    region = resolvedByName.region || orderRegion || "?";
    regionId = resolvedByName.region_id;
    x = resolvedByName.x;
    z = resolvedByName.z;

    if (resolvedByName.claim_id) claimId = resolvedByName.claim_id;
  } else {
    claimName = orderClaimName || firstValue(claimData, "name") || "?";
    region = orderRegion || firstValue(claimData, "regionName", "region") || "?";

    regionId = orderRegionId;
    if (isBlank(regionId)) regionId = firstValue(claimData, "regionId", "regionID");

    // Claim endpoint/catalogue coordinates stay authoritative.
    [x, z] = claimCoordinates(claimData);
  }

  regionId = isBlank(regionId) ? null : String(regionId).trim();

  const shardKeys = ["shardName", "shard", "realmName", "realm", "serverName", "server"];
  let shard = firstValue(order, ...shardKeys);
  if (!shard) shard = firstValue(claimData, ...shardKeys);
  shard = isBlank(shard) ? "?" : String(shard);

  const seller =
    firstValue(order, "ownerUsername", "sellerUsername", "sellerName", "seller", "username") ||
    "?";

  const price = toNumber(firstValue(order, "price", "unitPrice", "priceThreshold"));

  const quantity =
    toNumber(firstValue(order, "quantity", "count", "remainingQuantity", "amount")) || 1;

  // Order coordinates are only a last resort.
  if (x === null || x === undefined || z === null || z === undefined) {
    const ox = toNumber(firstValue(order, "locationX", "x", "centerX", "coordinateX", "posX"));
    const oz = toNumber(
      firstValue(order, "locationZ", "z", "centerZ", "coordinateZ", "posZ", "y"),
    );
    if (x === null || x === undefined) x = ox;
    if (z === null || z === undefined) z = oz;
  }

  return {
    item_id: item.id,
    item: item.name,
    tier: item.tier,
    rarity: item.rarity,
    price,
    quantity: Math.trunc(quantity),
    claim_id: claimId ? String(claimId) : null,
    claim: claimName,
    region,
    region_id: regionId,
    shard,
    seller,
    x: x ?? null,
    z: z ?? null,
  };
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

let exactCategoriesCache = null;

/** The exact category names advertised by BitJita. */
async function exactMarketCategories() {
  if (exactCategoriesCache) return exactCategoriesCache;

  const data = await apiGet("/market", { hasSellOrders: "true" });
  const rawCategories = data?.data?.categories || [];
  const categories = [];
  const seen = new Set();

  for (const raw of rawCategories) {
    let name;
    if (typeof raw === "string") {
      name = raw.trim();
    } else if (raw && typeof raw === "object") {
      name = String(
        firstValue(raw, "name", "category", "label", "tag", "itemTag") ?? "",
      ).trim();
    } else {
      name = String(raw).trim();
    }

    if (name && !seen.has(cf(name))) {
      seen.add(cf(name));
      categories.push(name);
    }
  }

  categories.sort((a, b) => cmp(cf(a), cf(b)));
  exactCategoriesCache = categories;
  return categories;
}

/**
 * Item Type choices. Besides BitJita's exact categories this adds family
 * selectors ("Food", "Tool") that match several categories at once.
 */
export async function marketCategories() {
  const exact = await exactMarketCategories();
  const synthetic = new Set();

  const words = (c) => cf(c).split(/\s+/);
  if (exact.some((c) => words(c).includes("food") || words(c).includes("meal"))) {
    synthetic.add("Food");
  }

  const toolMatches = exact.filter((c) => words(c).includes("tool"));
  if (toolMatches.length >= 2) synthetic.add("Tool");

  const broad = [...synthetic].sort((a, b) => cmp(cf(a), cf(b)));
  const broadSet = new Set(broad.map(cf));
  const remaining = exact.filter((c) => !broadSet.has(cf(c)));
  return [...broad, ...remaining];
}

function categoryMatches(selected, exactCategory) {
  const selectedCf = cf(String(selected ?? "").trim());
  const exactCf = cf(String(exactCategory ?? "").trim());

  if (!selectedCf || selectedCf === "any") return true;
  if (selectedCf === exactCf) return true;

  if (selectedCf === "food") {
    const words = new Set(exactCf.split(/\s+/));
    return words.has("food") || words.has("meal");
  }

  // Single-word family choices match a whole word of the exact category.
  if (!selectedCf.includes(" ")) return exactCf.split(/\s+/).includes(selectedCf);

  return false;
}

// ---------------------------------------------------------------------------
// Searching
// ---------------------------------------------------------------------------

export async function marketSearch({
  query = "",
  rarity = "Any",
  tier = "Any",
  category = "Any",
  exactPreferred = true,
} = {}) {
  const cacheKey = [
    cf(String(query ?? "").trim()),
    cf(rarity || "Any"),
    cf(tier || "Any"),
    cf(category || "Any"),
    Boolean(exactPreferred),
  ].join("\u0001");

  const cached = marketSearchCache.get(cacheKey, MARKET_SEARCH_TTL_MS);
  if (cached !== undefined) return copyList(cached);

  const text = String(query ?? "").trim();
  const categoryText = String(category || "Any").trim();

  const baseParams = { hasSellOrders: "true" };
  if (text) baseParams.q = text;

  const rawItems = [];

  if (categoryText === "Any") {
    const data = await apiGet("/market", baseParams);
    rawItems.push(...(data?.data?.items || []));
  } else {
    // Resolve a broad UI choice (e.g. Food) into BitJita's exact categories.
    const exactCategories = await exactMarketCategories();
    let matching = exactCategories.filter((c) => categoryMatches(categoryText, c));

    // Keep the user's selection when the category list does not know it.
    if (matching.length === 0) matching = [categoryText];

    for (const exactCategory of matching) {
      const data = await apiGet("/market", { ...baseParams, category: exactCategory });
      rawItems.push(...(data?.data?.items || []));
    }
  }

  let items = rawItems.map(normalizeItem);

  if (rarity !== "Any") {
    items = items.filter((item) => cf(item.rarity) === cf(rarity));
  }

  if (tier !== "Any") {
    const wantedTier = parseInt(tier.slice(1), 10);
    items = items.filter((item) => item.tier === wantedTier);
  }

  if (exactPreferred && text) {
    const exact = items.filter((item) => cf(item.name.trim()) === cf(text));
    if (exact.length > 0) {
      items = exact;
    } else {
      // Every typed word must appear in the name, in any order ("shirt leather").
      items = items.filter((item) => nameMatches(item.name, text));
    }
  }

  const unique = new Map();
  for (const item of items) {
    if (item.id !== null && item.id !== undefined) unique.set(String(item.id), item);
  }

  const result = [...unique.values()];
  marketSearchCache.set(cacheKey, copyList(result));
  return result;
}

/** Item names for a typed query; optional `tier` ("T3") and `rarity` narrow the suggestions. */
export async function autocompleteNames(query, { tier = "Any", rarity = "Any" } = {}) {
  const text = String(query ?? "").trim();
  if (text.length < 2) return [];

  const data = await apiGet("/market", { q: text, hasSellOrders: "true" });
  let rawItems = data?.data?.items || [];

  if (tier !== "Any" || rarity !== "Any") {
    const wantedTier = tier !== "Any" ? parseInt(String(tier).slice(1), 10) : null;
    rawItems = rawItems.filter((raw) => {
      const item = normalizeItem(raw);
      if (wantedTier !== null && item.tier !== wantedTier) return false;
      if (rarity !== "Any" && cf(item.rarity) !== cf(rarity)) return false;
      return true;
    });
  }
  rawItems = rawItems.filter((raw) => nameMatches(firstValue(raw, "name", "itemName"), text));

  const names = [];
  const seen = new Set();

  for (const raw of rawItems) {
    const name = String(firstValue(raw, "name", "itemName") ?? "").trim();
    if (name && !seen.has(cf(name))) {
      seen.add(cf(name));
      names.push(name);
    }
  }

  const q = cf(text);
  names.sort((a, b) => {
    const rankA = !cf(a).startsWith(q);
    const rankB = !cf(b).startsWith(q);
    if (rankA !== rankB) return rankA ? 1 : -1;
    return cmp(cf(a), cf(b));
  });
  return names.slice(0, 30);
}

export async function fetchOrdersForItem(item) {
  const itemId = String(item.id);
  const cached = orderCache.get(itemId, ORDER_CACHE_TTL_MS);
  if (cached !== undefined) return copyList(cached);

  const data = await apiGet(`/market/item/${itemId}`);
  const rawOrders = data?.sellOrders || [];

  const result = [];
  for (const raw of rawOrders) {
    const order = await normalizeOrder(raw, item);
    if (order.price !== null) result.push(order);
  }

  orderCache.set(itemId, copyList(result));
  return result;
}

/** Fetch several order books concurrently; one flat list of sell orders. */
export async function fetchOrdersForItemsParallel(items, cancelCheck = null) {
  const list = [...(items || [])];
  if (list.length === 0) return [];

  if (list.length === 1) {
    if (cancelCheck?.()) return [];
    return fetchOrdersForItem(list[0]);
  }

  let cancelled = false;
  const settled = await mapLimit(list, MAX_API_WORKERS, async (item) => {
    if (cancelled || cancelCheck?.()) {
      cancelled = true;
      return [];
    }
    return fetchOrdersForItem(item);
  });

  if (cancelled || cancelCheck?.()) return [];

  return settled.flatMap((entry) => (entry.error ? [] : entry.value));
}

// ---------------------------------------------------------------------------
// Armor sets
// ---------------------------------------------------------------------------

export function armorPieceSuffix(name) {
  const nameCf = cf(String(name ?? "").trim());

  // Longest suffix first so multi-word suffixes can be added safely.
  const bySize = [...ARMOR_PIECE_SUFFIXES].sort((a, b) => b.length - a.length);
  for (const suffix of bySize) {
    if (nameCf.endsWith(` ${cf(suffix)}`)) return suffix;
  }
  return null;
}

function armorSetPrefixFromItem(name) {
  const suffix = armorPieceSuffix(name);
  if (!suffix) return null;

  const prefix = String(name).trim().slice(0, -(suffix.length + 1)).trim();
  return prefix || null;
}

const armorCategoryCache = new Map();

/** Current BitJita market category for an armor family. */
export async function resolveArmorCategory(armorType) {
  if (armorCategoryCache.has(armorType)) return armorCategoryCache.get(armorType);

  const preferred = ARMOR_CATEGORY_BY_TYPE[armorType];
  if (!preferred) return null;

  let exactCategories = [];
  try {
    exactCategories = await exactMarketCategories();
  } catch {
    exactCategories = [];
  }

  let resolved = exactCategories.find((c) => cf(c) === cf(preferred));

  if (!resolved) {
    const keywords = ARMOR_CATEGORY_KEYWORDS[armorType] || [];
    resolved = exactCategories.find((c) => keywords.every((k) => cf(c).includes(k)));
  }

  resolved = resolved || preferred; // last fallback: the known current label
  armorCategoryCache.set(armorType, resolved);
  return resolved;
}

const armorSetsCache = new Map();

/**
 * Set families for an armor type as
 * [{ display_name, prefix, tier, category }].
 */
export async function discoverArmorSets(armorTypeInput) {
  const armorType = String(armorTypeInput ?? "").trim();
  if (armorSetsCache.has(armorType)) return armorSetsCache.get(armorType);

  let result;

  if (armorType === "Leather") {
    const category = await resolveArmorCategory("Leather");
    result = LEATHER_SETS.map(([displayName, prefix, tier]) => ({
      display_name: displayName,
      prefix,
      tier,
      category,
    }));
  } else {
    const category = await resolveArmorCategory(armorType);
    if (!category) return [];

    const data = await apiGet("/market", { category });
    const rawItems = data?.data?.items || [];
    const grouped = new Map();

    for (const raw of rawItems) {
      const item = normalizeItem(raw);
      const name = String(item.name ?? "").trim();
      const tierNum = item.tier;

      if (!name || tierNum === null) continue;

      const prefix = armorSetPrefixFromItem(name);
      if (!prefix) continue;

      const key = `${cf(prefix)}\u0001${Math.trunc(tierNum)}`;
      if (!grouped.has(key)) {
        grouped.set(key, { prefix, tier: `T${Math.trunc(tierNum)}`, pieces: new Set() });
      }
      const suffix = armorPieceSuffix(name);
      if (suffix) grouped.get(key).pieces.add(suffix);
    }

    result = [];
    for (const record of grouped.values()) {
      // Require two recognisable pieces so a stray item is not a full set.
      if (record.pieces.size < 2) continue;
      result.push({
        display_name: `${record.prefix} Set`,
        prefix: record.prefix,
        tier: record.tier,
        category,
      });
    }

    const tierRank = (tier) =>
      tier.startsWith("T") && /^\d+$/.test(tier.slice(1)) ? parseInt(tier.slice(1), 10) : 999;
    result.sort(
      (a, b) =>
        tierRank(a.tier) - tierRank(b.tier) || cmp(cf(a.display_name), cf(b.display_name)),
    );
  }

  armorSetsCache.set(armorType, result);
  return result;
}

const armorPiecesCache = new Map();

/**
 * The pieces that exist for one armor set (e.g. "Fine Leather Cap").
 * Category is only a first-pass hint; tier + exact name stay authoritative.
 */
export async function discoverArmorSetPieces(prefix, tier, category) {
  const cacheKey = [prefix, tier, category].join("\u0001");
  if (armorPiecesCache.has(cacheKey)) return armorPiecesCache.get(cacheKey);

  let wantedTier = null;
  if (typeof tier === "string" && tier.toUpperCase().startsWith("T")) {
    const parsed = parseInt(tier.slice(1), 10);
    wantedTier = Number.isNaN(parsed) ? null : parsed;
  }

  const prefixCf = cf(prefix);
  const found = new Map();

  const consider = (rawItems) => {
    for (const raw of rawItems) {
      const item = normalizeItem(raw);
      const name = String(item.name ?? "").trim();
      if (!name) continue;

      if (wantedTier !== null && item.tier !== wantedTier) continue;

      const nameCf = cf(name);
      if (!nameCf.startsWith(`${prefixCf} `)) continue;

      const suffix = armorPieceSuffix(name);
      if (!suffix) continue;

      if (nameCf === cf(`${prefix} ${suffix}`)) found.set(suffix, name);
    }
  };

  // 1) Fast path: prefix + category.
  if (category) {
    try {
      const data = await apiGet("/market", { q: prefix, category });
      consider(data?.data?.items || []);
    } catch {
      // fall through to the next strategy
    }
  }

  // 2) Category labels can differ between endpoints: prefix only.
  if (found.size === 0) {
    const data = await apiGet("/market", { q: prefix });
    consider(data?.data?.items || []);
  }

  // 3) Last resort: probe each possible piece by its exact name.
  const missing = ARMOR_PIECE_SUFFIXES.filter((suffix) => !found.has(suffix));
  for (const suffix of missing) {
    const expected = `${prefix} ${suffix}`;
    let data;
    try {
      data = await apiGet("/market", { q: expected });
    } catch {
      continue;
    }

    for (const raw of data?.data?.items || []) {
      const item = normalizeItem(raw);
      const name = String(item.name ?? "").trim();
      if (cf(name) !== cf(expected)) continue;
      if (wantedTier !== null && item.tier !== wantedTier) continue;
      found.set(suffix, name);
      break;
    }
  }

  const pieces = ARMOR_PIECE_SUFFIXES.filter((s) => found.has(s)).map((s) => found.get(s));
  armorPiecesCache.set(cacheKey, pieces);
  return pieces;
}
