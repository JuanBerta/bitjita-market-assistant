// Shopping List optimiser: purchase options, routes and plan selection.

import { cf, cmp, cmpTuple, minBy } from "./util.js";
import { straightDistance } from "../shared/hex.js";

// Per item only the cheapest and nearest options are kept for the search.
export const MAX_CANDIDATES_PER_ITEM = 16;

// If the state space grows too large, keep the most promising states.
export const MAX_OPTIMIZER_STATES = 50_000;

const INF = Number.POSITIVE_INFINITY;

export function locationKey(row) {
  return (
    row.claim_id ||
    JSON.stringify([row.claim ?? null, row.region ?? null, row.x ?? null, row.z ?? null])
  );
}

/**
 * Sell orders of the same Claim, cheapest first. A Claim becomes a purchase
 * option only when it can supply the whole wanted quantity, so each item is a
 * single stop and the number of trips is not inflated.
 */
export function groupPurchaseOptions(orders, wantedQuantity) {
  const byLocation = new Map();
  for (const order of orders) {
    const key = locationKey(order);
    if (!byLocation.has(key)) byLocation.set(key, []);
    byLocation.get(key).push(order);
  }

  const options = [];

  for (const group of byLocation.values()) {
    const sorted = [...group].sort((a, b) => a.price - b.price);
    let remaining = wantedQuantity;
    let totalCost = 0.0;
    const sellers = [];

    for (const order of sorted) {
      const take = Math.min(remaining, order.quantity);
      if (take <= 0) continue;

      totalCost += take * order.price;
      sellers.push({ seller: order.seller, qty: take, unit_price: order.price, rarity: order.rarity });
      remaining -= take;

      if (remaining <= 0) break;
    }

    if (remaining > 0) continue;

    options.push({
      ...sorted[0],
      wanted_quantity: wantedQuantity,
      total_cost: totalCost,
      avg_unit_price: totalCost / wantedQuantity,
      sellers_breakdown: sellers,
    });
  }

  return options;
}

export function applyLocationFilter(options, start, filterMode, regionName, maxDistance) {
  const result = [];

  for (const original of options) {
    const distance = straightDistance(start, original);
    const option = { ...original, distance_from_start: distance };

    if (filterMode === "region") {
      if (cf(option.region ?? "") !== cf(regionName)) continue;
    } else if (filterMode === "distance") {
      if (distance === null || distance > maxDistance) continue;
    }

    result.push(option);
  }

  return result;
}

export function pruneCandidates(options, maxCount = MAX_CANDIDATES_PER_ITEM) {
  if (options.length <= maxCount) return options;

  const half = Math.floor(maxCount / 2);
  const cheapest = [...options].sort((a, b) => a.total_cost - b.total_cost).slice(0, half);

  const nearest = [...options]
    .sort(
      (a, b) =>
        (a.distance_from_start === null ? INF : a.distance_from_start) -
        (b.distance_from_start === null ? INF : b.distance_from_start),
    )
    .slice(0, half);

  const merged = new Map();
  for (const option of [...cheapest, ...nearest]) merged.set(locationKey(option), option);

  const result = [...merged.values()];
  result.sort((a, b) => a.total_cost - b.total_cost);
  return result.slice(0, maxCount);
}

// ---------------------------------------------------------------------------
// Shortest open route (start -> every market; no return to the start)
// ---------------------------------------------------------------------------

/** Returns [distance | null, orderedLocations]. */
export function shortestOpenRoute(start, locations) {
  const unique = new Map();
  for (const loc of locations) unique.set(locationKey(loc), loc);
  const locs = [...unique.values()];

  if (locs.length === 0) return [0.0, []];

  if (locs.some((loc) => straightDistance(start, loc) === null)) return [null, locs];

  const n = locs.length;

  // Too many stops for exact search: nearest-neighbour route instead.
  if (n > 14) {
    const remaining = [...locs];
    let current = start;
    const route = [];
    let total = 0.0;

    while (remaining.length > 0) {
      let bestIndex = 0;
      let bestDistance = straightDistance(current, remaining[0]);
      for (let i = 1; i < remaining.length; i += 1) {
        const d = straightDistance(current, remaining[i]);
        if (d < bestDistance) {
          bestDistance = d;
          bestIndex = i;
        }
      }
      const [next] = remaining.splice(bestIndex, 1);
      total += bestDistance;
      route.push(next);
      current = next;
    }

    return [total, route];
  }

  // Held-Karp dynamic programme.
  const fromStart = locs.map((loc) => straightDistance(start, loc));
  const between = locs.map((a) => locs.map((b) => straightDistance(a, b)));

  const size = 1 << n;
  const dp = new Float64Array(size * n).fill(INF);
  const parent = new Int32Array(size * n).fill(-1);

  for (let i = 0; i < n; i += 1) dp[(1 << i) * n + i] = fromStart[i];

  for (let mask = 1; mask < size; mask += 1) {
    for (let last = 0; last < n; last += 1) {
      const currentCost = dp[mask * n + last];
      if (currentCost === INF) continue;

      for (let next = 0; next < n; next += 1) {
        const bit = 1 << next;
        if (mask & bit) continue;

        const d = between[last][next];
        if (d === null) continue;

        const newIndex = (mask | bit) * n + next;
        const newCost = currentCost + d;
        if (newCost < dp[newIndex]) {
          dp[newIndex] = newCost;
          parent[newIndex] = last;
        }
      }
    }
  }

  const fullMask = size - 1;
  let bestCost = INF;
  let bestLast = -1;
  for (let last = 0; last < n; last += 1) {
    const cost = dp[fullMask * n + last];
    if (cost < bestCost) {
      bestCost = cost;
      bestLast = last;
    }
  }

  if (bestLast === -1) return [null, locs];

  const reversed = [];
  let mask = fullMask;
  let last = bestLast;
  while (last !== -1) {
    reversed.push(locs[last]);
    const previous = parent[mask * n + last];
    mask ^= 1 << last;
    last = previous;
  }
  reversed.reverse();

  return [bestCost, reversed];
}

/** Fallback travel penalty when no coordinates are available. */
export function routePenaltyWithoutCoords(choices) {
  const claims = new Set(choices.map(locationKey));
  const regions = new Set(choices.map((c) => c.region));
  return Math.max(0, claims.size - 1) * 50 + Math.max(0, regions.size - 1) * 200;
}

// ---------------------------------------------------------------------------
// Plan selection
// ---------------------------------------------------------------------------

function withLocation(keys, key) {
  if (keys.includes(key)) return keys;
  const next = [...keys, key];
  next.sort(cmp);
  return next;
}

/** Walk the shopping-list rows, keeping the best state per set of locations. */
function expandStates(itemCandidates, roughKey) {
  let states = new Map([["", { keys: [], item_total: 0.0, choices: [] }]]);

  for (const candidates of itemCandidates) {
    const nextStates = new Map();

    for (const state of states.values()) {
      for (const candidate of candidates) {
        const keys = withLocation(state.keys, locationKey(candidate));
        const stateKey = keys.join("\u0001");
        const total = state.item_total + candidate.total_cost;

        const old = nextStates.get(stateKey);
        if (old === undefined || total < old.item_total) {
          nextStates.set(stateKey, {
            keys,
            item_total: total,
            choices: [...state.choices, candidate],
          });
        }
      }
    }

    states = nextStates;

    if (states.size > MAX_OPTIMIZER_STATES) {
      const ranked = [...states.entries()].sort((a, b) =>
        cmpTuple(roughKey(a[1]), roughKey(b[1])),
      );
      states = new Map(ranked.slice(0, MAX_OPTIMIZER_STATES));
    }
  }

  return states;
}

/**
 * Build a plan from the same candidate pool with a different goal:
 *  - cheapest: lowest item total (shorter route breaks ties)
 *  - nearest : for every item, the Claim nearest to the start (price breaks ties)
 *  - balanced: Pareto-optimal plans scored on price, route and a preference for
 *              the starting region when its price is close to the global best
 */
export function chooseShoppingSolution(itemCandidates, start, mode, distanceWeight = 2.0) {
  void distanceWeight; // kept for API compatibility; the modes above do not use it

  if (mode === "nearest") {
    const choices = itemCandidates.map((candidates) =>
      minBy(candidates, (c) => [
        c.distance_from_start === null || c.distance_from_start === undefined
          ? INF
          : c.distance_from_start,
        c.total_cost,
      ]),
    );

    const itemTotal = choices.reduce((sum, c) => sum + c.total_cost, 0);
    const [routeDistance, route] = shortestOpenRoute(start, choices);

    return {
      item_total: itemTotal,
      route_distance: routeDistance,
      route,
      choices,
      score: choices.reduce(
        (sum, c) =>
          sum +
          (c.distance_from_start !== null && c.distance_from_start !== undefined
            ? c.distance_from_start
            : 10 ** 12),
        0,
      ),
      mode,
    };
  }

  const roughKey = (state) => {
    const distances = state.choices
      .map((c) => c.distance_from_start)
      .filter((d) => d !== null && d !== undefined);
    const nearest = distances.length > 0 ? Math.min(...distances) : 0.0;
    return [state.item_total, nearest];
  };

  const states = expandStates(itemCandidates, roughKey);

  const evaluated = [];
  for (const state of states.values()) {
    const choices = state.choices;
    const [routeDistance, route] = shortestOpenRoute(start, choices);
    const travelComponent =
      routeDistance === null ? routePenaltyWithoutCoords(choices) : routeDistance;

    evaluated.push({
      item_total: state.item_total,
      route_distance: routeDistance,
      travel_component: travelComponent,
      route,
      choices,
    });
  }

  if (evaluated.length === 0) return null;

  let best;
  let score;

  if (mode === "cheapest") {
    best = minBy(evaluated, (s) => [s.item_total, s.travel_component]);
    score = best.item_total;
  } else {
    // Compare, per item, the best price in the starting region with the global
    // best price: within 10% is a strong regional preference, within 25% a
    // light one, beyond that no bonus.
    const startRegion = cf(String(start.region ?? "").trim());
    const regionPreferences = itemCandidates.map((candidates) => {
      const globalMin = Math.min(...candidates.map((c) => c.total_cost));
      const regional = candidates.filter(
        (c) => cf(String(c.region ?? "").trim()) === startRegion,
      );

      let strength = 0.0;
      if (regional.length > 0 && globalMin > 0) {
        const regionalMin = Math.min(...regional.map((c) => c.total_cost));
        const ratio = regionalMin / globalMin;
        if (ratio <= 1.1) strength = 1.0;
        else if (ratio <= 1.25) strength = 0.4;
      }
      return strength;
    });

    // Pareto filter: a plan that is both cheaper (or equal) and shorter (or
    // equal) than another one cannot be "balanced".
    let pareto = evaluated.filter((candidate) => {
      for (const other of evaluated) {
        if (other === candidate) continue;
        const noWorseCost = other.item_total <= candidate.item_total;
        const noWorseTravel = other.travel_component <= candidate.travel_component;
        const strictlyBetter =
          other.item_total < candidate.item_total ||
          other.travel_component < candidate.travel_component;
        if (noWorseCost && noWorseTravel && strictlyBetter) return false;
      }
      return true;
    });
    if (pareto.length === 0) pareto = evaluated;

    let minCost = INF;
    let maxCost = -INF;
    let minTravel = INF;
    let maxTravel = -INF;
    for (const s of pareto) {
      minCost = Math.min(minCost, s.item_total);
      maxCost = Math.max(maxCost, s.item_total);
      minTravel = Math.min(minTravel, s.travel_component);
      maxTravel = Math.max(maxTravel, s.travel_component);
    }

    const costSpan = maxCost - minCost;
    const travelSpan = maxTravel - minTravel;

    const COST_WEIGHT = 0.5;
    const TRAVEL_WEIGHT = 0.3;
    const REGION_WEIGHT = 0.2;

    const balancedKey = (s) => {
      const costNorm = costSpan <= 0 ? 0.0 : (s.item_total - minCost) / costSpan;
      const travelNorm = travelSpan <= 0 ? 0.0 : (s.travel_component - minTravel) / travelSpan;

      let penaltyTotal = 0.0;
      let penaltyWeight = 0.0;
      s.choices.forEach((choice, idx) => {
        const strength = idx < regionPreferences.length ? regionPreferences[idx] : 0.0;
        if (strength <= 0) return;
        penaltyWeight += strength;
        if (cf(String(choice.region ?? "").trim()) !== startRegion) penaltyTotal += strength;
      });

      const regionPenalty = penaltyWeight <= 0 ? 0.0 : penaltyTotal / penaltyWeight;

      const balancedScore =
        COST_WEIGHT * costNorm + TRAVEL_WEIGHT * travelNorm + REGION_WEIGHT * regionPenalty;
      return [balancedScore, s.item_total, s.travel_component];
    };

    best = minBy(pareto, balancedKey);
    score = balancedKey(best)[0];
  }

  const { travel_component: _unused, ...result } = best;
  return { ...result, score, mode };
}
