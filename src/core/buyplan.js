// "Plan Buy Orders": suggested unit prices for the Shopping List.

import { apiGet } from "./api.js";
import { normalizeItem } from "./market.js";
import { TtlCache, cf, copyList, firstValue, toNumber } from "./util.js";

export const BUY_ORDER_STRATEGIES = [
  "Highest Current Buy Price",
  "24h Average",
  "7d Average",
  "30d Average",
];

const MARKET_SEARCH_TTL_MS = 20_000;
const BUY_ORDER_CACHE_TTL_MS = 15_000;
const PRICE_HISTORY_CACHE_TTL_MS = 60_000;

const lookupCache = new TtlCache();
const buyOrderCache = new TtlCache();
const priceHistoryCache = new TtlCache();

function marketTypePaths(item) {
  const marketType = cf(item.market_type || "item");
  if (marketType === "cargo") return ["cargo", "cargo"];
  return ["item", "items"];
}

function decimalPrice(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(String(value).replace(/,/g, "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

/** Resolve a Shopping List row without requiring an active sell order. */
export async function marketSearchForBuyPlan(query, rarity = "Any", tier = "Any") {
  const text = String(query ?? "").trim();
  const cacheKey = ["buy-plan", cf(text), cf(rarity || "Any"), cf(tier || "Any")].join("\u0001");
  const cached = lookupCache.get(cacheKey, MARKET_SEARCH_TTL_MS);
  if (cached !== undefined) return copyList(cached);

  if (!text) return [];

  const data = await apiGet("/market", { q: text });
  let items = (data?.data?.items || []).map(normalizeItem);

  if (rarity !== "Any") {
    items = items.filter((item) => cf(item.rarity || "") === cf(rarity));
  }

  if (tier !== "Any") {
    const wantedTier = parseInt(tier.slice(1), 10);
    items = items.filter((item) => item.tier === wantedTier);
  }

  const exact = items.filter((item) => cf(String(item.name || "").trim()) === cf(text));
  if (exact.length > 0) items = exact;

  const unique = new Map();
  for (const item of items) {
    if (item.id === null || item.id === undefined) continue;
    unique.set(`${item.market_type || "item"}\u0001${item.id}`, item);
  }

  const result = [...unique.values()];
  lookupCache.set(cacheKey, copyList(result));
  return result;
}

/** Valid active buy orders from BitJita's item/cargo market detail. */
export async function getActiveBuyOrders(item) {
  const [singularType] = marketTypePaths(item);
  const cacheKey = `${singularType}\u0001${item.id}`;
  const cached = buyOrderCache.get(cacheKey, BUY_ORDER_CACHE_TTL_MS);
  if (cached !== undefined) return copyList(cached);

  const data = await apiGet(`/market/${singularType}/${item.id}`);
  const rawOrders = data?.buyOrders || [];
  const valid = [];

  for (const raw of rawOrders) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;

    const status = String(firstValue(raw, "status", "orderStatus") ?? "")
      .trim()
      .toUpperCase();
    if (status && !["OPEN", "PARTIALLY_COMPLETED", "ACTIVE"].includes(status)) continue;

    const remaining = toNumber(
      firstValue(
        raw,
        "remainingQuantity", "remainingStock", "remaining",
        "quantity", "count", "amount",
      ),
    );
    if (remaining !== null && remaining <= 0) continue;

    const price = decimalPrice(firstValue(raw, "unitPrice", "price", "priceThreshold"));
    if (price === null || price <= 0) continue;

    valid.push({ price, remaining_quantity: remaining, raw });
  }

  buyOrderCache.set(cacheKey, copyList(valid));
  return valid;
}

export async function getHighestBuyPrice(item) {
  const orders = await getActiveBuyOrders(item);
  if (orders.length === 0) return null;
  return Math.max(...orders.map((order) => order.price));
}

/**
 * BitJita's historical market statistics. The avg24h/avg7d/avg30d values are
 * VWAP (volume-weighted) averages, so they are used as they are.
 */
export async function getMarketPriceHistory(item) {
  const [, historyType] = marketTypePaths(item);
  const cacheKey = `${historyType}\u0001${item.id}`;
  const cached = priceHistoryCache.get(cacheKey, PRICE_HISTORY_CACHE_TTL_MS);
  if (cached !== undefined) return { ...cached };

  const data = await apiGet(`/market/${historyType}/${item.id}/price-history`, {
    bucket: "1 day",
    limit: 30,
  });

  const result = {
    priceStats: { ...(data?.priceStats || {}) },
    priceData: [...(data?.priceData || [])],
    recentTrades: [...(data?.recentTrades || [])],
  };
  priceHistoryCache.set(cacheKey, result);
  return { ...result };
}

export async function getHistoricalAveragePrice(item, strategy) {
  const fields = {
    "24h Average": ["avg24h", "24h"],
    "7d Average": ["avg7d", "7d"],
    "30d Average": ["avg30d", "30d"],
  };
  const info = fields[strategy];
  if (!info) return [null, null];

  const [field, period] = info;
  const history = await getMarketPriceHistory(item);
  return [decimalPrice(history.priceStats?.[field]), period];
}

/** One buy-order planning row; never falls back to another pricing method. */
export async function buildBuyOrderPlanItem(shoppingRow, strategy) {
  const result = {
    item_id: null,
    item_name: shoppingRow.item || "",
    required_quantity: parseInt(shoppingRow.qty || 1, 10),
    pricing_strategy: strategy,
    suggested_unit_price: null,
    estimated_total_cost: null,
    data_source: null,
    source_period: null,
    status: "",
    market_type: "item",
    rarity: "",
    tier: null,
  };

  const matches = await marketSearchForBuyPlan(
    shoppingRow.item || "",
    shoppingRow.rarity || "Any",
    shoppingRow.tier || "Any",
  );
  if (matches.length === 0) {
    result.status = "No matching item variant found";
    return result;
  }

  // Prefer normal items if the API ever returns an item/cargo name collision.
  matches.sort((a, b) => Number(a.market_type === "cargo") - Number(b.market_type === "cargo"));
  const item = matches[0];
  result.item_id = item.id;
  result.item_name = item.name || result.item_name;
  result.market_type = item.market_type || "item";
  result.rarity = item.rarity || "";
  result.tier = item.tier ?? null;

  let price;
  if (strategy === "Highest Current Buy Price") {
    price = await getHighestBuyPrice(item);
    result.data_source = "Active buy orders";
    result.source_period = "Current";
    if (price === null) {
      result.status = "No active buy orders found";
      return result;
    }
  } else {
    let period;
    [price, period] = await getHistoricalAveragePrice(item, strategy);
    result.data_source = "BitJita priceStats VWAP";
    result.source_period = period;
    if (price === null) {
      result.status = `No ${period || strategy} price data available`;
      return result;
    }
  }

  result.suggested_unit_price = price;
  result.estimated_total_cost = price * result.required_quantity;
  result.status = "Ready";
  return result;
}
