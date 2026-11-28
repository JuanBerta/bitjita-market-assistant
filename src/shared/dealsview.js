// Pure Deals helpers shared by the main process and the UI (no Node APIs).

import { DEFAULT_TOTAL_POCKETS, dealTp } from "./hex.js";

const cf = (value) => String(value ?? "").toLowerCase();

/** A copy of the deal with TP and Profit / TP for this inventory load. */
export function applyInventoryToDeal(deal, filledPockets, totalPockets = DEFAULT_TOTAL_POCKETS) {
  const updated = { ...deal };
  const tp = dealTp(deal.hex_distance, deal.cross_region, filledPockets, totalPockets);
  updated.tp = tp;
  updated.profit_per_tp =
    deal.total_profit !== null && deal.total_profit !== undefined && tp
      ? deal.total_profit / tp
      : null;
  return updated;
}

export function filterDeals(
  deals,
  {
    text = null,
    region = null,
    marketType = null,
    minProfitPercent = null,
    maxTp = null,
    minQuantity = null,
    minTotalProfit = null,
  } = {},
) {
  const needle = cf((text || "").trim());
  const result = [];

  for (const deal of deals) {
    if (needle && !cf(deal.item).includes(needle)) continue;
    if (region && region !== deal.from_region && region !== deal.to_region) continue;
    if (marketType && marketType !== "Any" && deal.market_type !== cf(marketType)) continue;
    if (
      minProfitPercent !== null &&
      (deal.profit_percent === null || deal.profit_percent < minProfitPercent)
    ) continue;
    if (maxTp !== null && (deal.tp === null || deal.tp > maxTp)) continue;
    if (minQuantity !== null && (deal.quantity || 0) < minQuantity) continue;
    if (
      minTotalProfit !== null &&
      (deal.total_profit === null || deal.total_profit < minTotalProfit)
    ) continue;
    result.push(deal);
  }
  return result;
}

function compareValues(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Deals without a value for `field` stay in the list, after the others. */
export function sortDeals(deals, field, reverse = false) {
  const present = deals.filter((deal) => deal[field] !== null && deal[field] !== undefined);
  const missing = deals.filter((deal) => deal[field] === null || deal[field] === undefined);

  const direction = reverse ? -1 : 1;
  // Array.prototype.sort is stable, so equal keys keep their original order
  // in both directions (matching Python's sort(reverse=True)).
  present.sort((a, b) => direction * compareValues(a[field], b[field]));
  return [...present, ...missing];
}

/** Filter + inventory-adjust + sort in one step (what the Deals tab shows). */
export function viewDeals(deals, options) {
  const {
    filledPockets = 0,
    totalPockets = DEFAULT_TOTAL_POCKETS,
    sortColumn,
    sortReverse,
    ...filters
  } = options;
  const priced = deals.map((deal) => applyInventoryToDeal(deal, filledPockets, totalPockets));
  return sortDeals(filterDeals(priced, filters), sortColumn, sortReverse);
}
