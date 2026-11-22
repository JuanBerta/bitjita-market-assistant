// High-level operations used by the UI (through IPC). Each one mirrors a
// background worker of the original application.

import { claimAutocompleteNames, resolveClaimByName } from "./claims.js";
import {
  applyLocationFilter,
  chooseShoppingSolution,
  groupPurchaseOptions,
  pruneCandidates,
} from "./optimizer.js";
import {
  fetchOrdersForItemsParallel,
  marketSearch,
} from "./market.js";
import { buildBuyOrderPlanItem } from "./buyplan.js";
import { MAX_API_WORKERS, mapLimit } from "./util.js";
import { estimateTp, straightDistance } from "../shared/hex.js";
import { orderMatchesRegion, parseRegionSelection } from "../shared/region.js";

const INF = Number.POSITIVE_INFINITY;

/** Use the catalogue position of the starting Claim when it can be found. */
export async function resolveStartLocation(start) {
  const resolved = await resolveClaimByName(start.claim, start.region);
  if (
    resolved &&
    resolved.x !== null && resolved.x !== undefined &&
    resolved.z !== null && resolved.z !== undefined
  ) {
    return resolved;
  }

  if (
    start.x === null || start.x === undefined ||
    start.z === null || start.z === undefined
  ) {
    throw new Error(
      `Could not resolve starting location '${start.claim}'. ` +
        "Check the Claim and Region selection.",
    );
  }
  return start;
}

export { claimAutocompleteNames, resolveClaimByName };

// ---------------------------------------------------------------------------
// Item Search
// ---------------------------------------------------------------------------

/**
 * Active sell orders for an item name and/or Item Type, ranked by `sortMode`
 * ("Price", "Distance" or "Price + Distance").
 */
export async function searchSellOrders(params, isCurrent = () => true) {
  const { query, rarity, tier, category, region, sortMode, minQuantity } = params;
  const start = await resolveStartLocation(params.start);

  const items = await marketSearch({
    query,
    rarity,
    tier,
    category,
    exactPreferred: Boolean(query),
  });
  if (!isCurrent()) return null;

  let orders = await fetchOrdersForItemsParallel(items, () => !isCurrent());
  if (!isCurrent()) return null;

  if (region !== "Any") {
    const beforeRegionFilter = orders;
    orders = beforeRegionFilter.filter((order) => orderMatchesRegion(order, region));

    // "Zephra R19" is a UI label: never let the suffix drop valid orders.
    if (orders.length === 0) {
      const [wantedName] = parseRegionSelection(region);
      if (wantedName) {
        orders = beforeRegionFilter.filter(
          (order) => String(order.region ?? "").trim().toLowerCase() === wantedName.toLowerCase(),
        );
      }
    }
  }

  if (minQuantity !== null && minQuantity !== undefined) {
    orders = orders.filter((order) => (order.quantity || 0) >= minQuantity);
  }

  for (const order of orders) order.distance_from_start = straightDistance(start, order);

  if (sortMode === "Price") {
    orders.sort((a, b) => a.price - b.price);
  } else if (sortMode === "Distance") {
    orders.sort((a, b) => {
      const da = a.distance_from_start === null ? INF : a.distance_from_start;
      const db = b.distance_from_start === null ? INF : b.distance_from_start;
      return da === db ? a.price - b.price : da < db ? -1 : 1;
    });
  } else {
    // Quantity-aware Price + Distance ranking. Min Quantity doubles as the
    // effective purchase quantity, so small purchases favour short trips and
    // large ones give more weight to the unit price.
    // Internal travel valuation: 1 estimated TP = 25 Hex.
    const effectiveQuantity = Math.max(1, Math.trunc(minQuantity || 1));
    const TP_VALUE_HEX = 25.0;

    const score = (order) => {
      const estTp = estimateTp(order.distance_from_start);
      if (estTp === null) return [INF, INF, INF];
      const price = Number(order.price);
      return [price * effectiveQuantity + estTp * TP_VALUE_HEX, price, estTp];
    };

    const keyed = orders.map((order) => ({ order, key: score(order) }));
    keyed.sort((a, b) => {
      for (let i = 0; i < 3; i += 1) {
        if (a.key[i] < b.key[i]) return -1;
        if (a.key[i] > b.key[i]) return 1;
      }
      return 0;
    });
    orders = keyed.map((entry) => entry.order);
  }

  return { orders, start };
}

// ---------------------------------------------------------------------------
// Shopping List
// ---------------------------------------------------------------------------

async function shoppingRowCandidates(row, start, filterMode, maxDistance) {
  const items = await marketSearch({
    query: row.item,
    rarity: row.rarity,
    tier: row.tier,
    exactPreferred: true,
  });

  if (items.length === 0) {
    return [null, { row, reason: "No matching item variant was found for the selected rarity/tier." }];
  }

  const allOrders = await fetchOrdersForItemsParallel(items);
  if (allOrders.length === 0) {
    return [null, { row, reason: "No active sell orders were found." }];
  }

  const optionsBeforeFilter = groupPurchaseOptions(allOrders, row.qty);
  if (optionsBeforeFilter.length === 0) {
    return [
      null,
      {
        row,
        reason:
          "Active sell orders exist, but no single market has " +
          `enough stock for quantity ${row.qty}.`,
      },
    ];
  }

  let options = applyLocationFilter(
    optionsBeforeFilter,
    start,
    filterMode,
    start.region,
    maxDistance,
  );
  if (options.length === 0) {
    return [null, { row, reason: "No suitable stock was found within the selected area filter." }];
  }

  for (const option of options) option.shopping_row = row;

  options = pruneCandidates(options);
  if (options.length === 0) {
    return [null, { row, reason: "No usable market candidates remained after filtering." }];
  }

  return [options, null];
}

export function formatMissingItems(missingItems) {
  return missingItems
    .map(
      ({ row, reason }) =>
        `• ${row.item} (${row.rarity}, ${row.tier}, quantity ${row.qty}): ${reason}`,
    )
    .join("\n");
}

/**
 * Three plans (Cheapest / Nearest / Balanced) for the Shopping List.
 * `onProgress(text)` receives status updates.
 */
export async function optimizeShoppingList(params, onProgress = () => {}) {
  const { rows, filterMode, maxDistance, weight } = params;
  const start = await resolveStartLocation(params.start);

  const settled = await mapLimit(
    rows,
    MAX_API_WORKERS,
    (row) => shoppingRowCandidates(row, start, filterMode, maxDistance),
    (done, total, row) => onProgress(`Scanning markets (${done}/${total}): ${row.item}`),
  );

  const itemCandidates = [];
  const missingItems = [];

  settled.forEach((entry, index) => {
    if (entry.error) {
      missingItems.push({ row: rows[index], reason: "Market lookup failed for this item." });
      return;
    }
    const [options, missing] = entry.value;
    if (options) itemCandidates.push(options);
    else if (missing) missingItems.push(missing);
  });

  if (itemCandidates.length === 0) {
    throw new Error(
      "No purchasable items were found for this Shopping List.\n\n" +
        formatMissingItems(missingItems),
    );
  }

  onProgress("Calculating the best market combination and route...");
  // Yield so the status update can be delivered before the heavy calculation.
  await new Promise((resolve) => setImmediate(resolve));

  const solutions = {
    Cheapest: chooseShoppingSolution(itemCandidates, start, "cheapest", weight),
    Nearest: chooseShoppingSolution(itemCandidates, start, "nearest", weight),
    Balanced: chooseShoppingSolution(itemCandidates, start, "balanced", weight),
  };

  if (!Object.values(solutions).some(Boolean)) {
    throw new Error("No suitable Shopping List solution was found.");
  }

  return { solutions, start, missingItems };
}

/** Suggested unit prices for each Shopping List row. */
export async function planBuyOrders(rows, strategy, onProgress = () => {}) {
  const settled = await mapLimit(
    rows,
    MAX_API_WORKERS,
    (row) => buildBuyOrderPlanItem(row, strategy),
    (done, total, row) =>
      onProgress(`Checking buy-order prices (${done}/${total}): ${row.item}`),
  );

  return settled.map((entry, index) => {
    if (!entry.error) return entry.value;
    return {
      item_id: null,
      item_name: rows[index].item || "",
      required_quantity: parseInt(rows[index].qty || 1, 10),
      pricing_strategy: strategy,
      suggested_unit_price: null,
      estimated_total_cost: null,
      data_source: null,
      source_period: null,
      status: `Lookup failed: ${entry.error.message}`,
      market_type: "item",
    };
  });
}
