// Deals: BitJita arbitrage opportunities (/market/deals).

import { DEFAULT_BASE_URL, apiGet, getBaseUrl, requestDefault } from "./api.js";
import { toNumber } from "./util.js";
import { dealTp, straightDistance } from "../shared/hex.js";

export { applyInventoryToDeal, filterDeals, sortDeals } from "../shared/dealsview.js";

export const DEALS_CACHE_TTL_MS = 60_000;

const dealsCache = { time: 0, deals: [] };
let dealsInflight = null;
export const dealsLastLoad = { entries: 0, api: "" };

/**
 * One entry of the `arbitrage` list. Est. TP is recalculated from the Claim
 * coordinates with the app's Small Hex distance; the API's own `distance` is
 * kept for reference only.
 */
export function normalizeDeal(raw) {
  const buyPoint = { x: raw.buyLocationX, z: raw.buyLocationZ };
  const sellPoint = { x: raw.sellLocationX, z: raw.sellLocationZ };
  const hexDistance = straightDistance(buyPoint, sellPoint);

  const buyRegionId = raw.buyRegionId;
  const sellRegionId = raw.sellRegionId;
  let crossRegion;
  if (
    buyRegionId !== null && buyRegionId !== undefined &&
    sellRegionId !== null && sellRegionId !== undefined
  ) {
    crossRegion = buyRegionId !== sellRegionId;
  } else {
    const buyName = String(raw.buyRegionName || "");
    const sellName = String(raw.sellRegionName || "");
    crossRegion = Boolean(buyName && sellName && buyName !== sellName);
  }
  const tp = dealTp(hexDistance, crossRegion, 0);

  const totalProfit = toNumber(raw.totalProfit);
  const buyPrice = toNumber(raw.buyPrice);
  const quantity = toNumber(raw.maxQuantity);
  const totalCost =
    buyPrice !== null && quantity !== null ? buyPrice * quantity : null;

  return {
    id: String(raw.id || ""),
    item: String(raw.itemName || ""),
    item_id: String(raw.itemId || ""),
    market_type: raw.itemType === 1 ? "cargo" : "item",
    tier: toNumber(raw.itemTier),
    rarity: String(raw.itemRarityStr || ""),
    buy_price: toNumber(raw.buyPrice),
    sell_price: toNumber(raw.sellPrice),
    quantity: toNumber(raw.maxQuantity),
    profit: toNumber(raw.profit),
    profit_percent: toNumber(raw.profitPercent),
    total_profit: totalProfit,
    hex_distance: hexDistance,
    api_distance: toNumber(raw.distance),
    cross_region: crossRegion,
    total_cost: totalCost,
    tp,
    profit_per_tp: totalProfit !== null && tp ? totalProfit / tp : null,
    from_location: String(raw.buyLocation || ""),
    from_region: String(raw.buyRegionName || ""),
    to_location: String(raw.sellLocation || ""),
    to_region: String(raw.sellRegionName || ""),
  };
}

async function loadDeals() {
  const data = await apiGet("/market/deals");
  let rawEntries = data?.arbitrage || [];
  let apiUsed = getBaseUrl();

  if (rawEntries.length === 0 && getBaseUrl().replace(/\/+$/, "") !== DEFAULT_BASE_URL) {
    // A saved API address can be stale; try the documented one once.
    try {
      const fallback = await requestDefault("/market/deals");
      rawEntries = fallback?.arbitrage || [];
      apiUsed = DEFAULT_BASE_URL;
    } catch {
      // keep the empty list
    }
  }

  const deals = [];
  for (const raw of rawEntries) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const deal = normalizeDeal(raw);
    if (deal.profit === null || deal.profit <= 0) continue;
    deals.push(deal);
  }

  dealsCache.time = Date.now();
  dealsCache.deals = deals.map((deal) => ({ ...deal }));
  dealsLastLoad.entries = rawEntries.length;
  dealsLastLoad.api = apiUsed;
  return deals;
}

export async function getMarketDeals(forceRefresh = false) {
  const age = Date.now() - dealsCache.time;
  if (!forceRefresh && age < DEALS_CACHE_TTL_MS && dealsCache.deals.length > 0) {
    return dealsCache.deals.map((deal) => ({ ...deal }));
  }

  if (!dealsInflight) {
    dealsInflight = loadDeals().finally(() => {
      dealsInflight = null;
    });
  }
  const deals = await dealsInflight;
  return deals.map((deal) => ({ ...deal }));
}
