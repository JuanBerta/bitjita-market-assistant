// Craft tab backend: BitJita recipes and market prices, planned by craftcalc.

import { apiGet, HttpError } from "./api.js";
import { loadConfig } from "./config.js";
import { TtlCache, cf } from "./util.js";
import { planCraft } from "./craftcalc.js";
import { travelerEntryFor } from "./travelertrades.js";

const CACHE_TTL_MS = 120_000;
const WARM_LIMIT = 400;
const WARM_CONCURRENCY = 6;
const cache = new TtlCache();

async function cached(key, load) {
  const hit = cache.get(key, CACHE_TTL_MS);
  if (hit !== undefined) return hit;
  const value = await load();
  cache.set(key, value);
  return value;
}

/** A 404 means the id is unknown; any other failure is a real error. */
async function optionalGet(path) {
  try {
    return await apiGet(path);
  } catch (error) {
    const status = error instanceof HttpError ? error.status : error?.cause?.status;
    if (status === 404) return null;
    throw error;
  }
}

/** Name and crafting recipes of an item (cargo has no recipes in BitJita). */
export function getItem(type, id) {
  return cached(`info:${type}:${id}`, async () => {
    if (type === "cargo") {
      const data = await optionalGet(`/cargo/${id}`);
      return data?.cargo
        ? { name: data.cargo.name, tier: data.cargo.tier ?? null, rarity: data.cargo.rarityStr || "", recipes: [] }
        : null;
    }
    const data = await optionalGet(`/items/${id}`);
    if (!data?.item) return null;
    return {
      name: data.item.name,
      tier: data.item.tier ?? null,
      rarity: data.item.rarityStr || "",
      recipes: data.craftingRecipes || [],
    };
  });
}

/** Order books (sell and buy) and summary stats of an item or cargo. */
export function getMarket(type, id) {
  return cached(`market:${type}:${id}`, async () => {
    const data = await optionalGet(`/market/${type === "cargo" ? "cargo" : "items"}/${id}`);
    if (!data) return null;
    return {
      item: data.item,
      sellOrders: data.sellOrders || [],
      buyOrders: data.buyOrders || [],
      stats: data.stats || {},
    };
  });
}

async function inBatches(list, size, fn) {
  for (let i = 0; i < list.length; i += size) {
    await Promise.all(list.slice(i, i + size).map(fn));
  }
}

/** Fetch the whole recipe tree up front, so the planner runs on cached data. */
async function warmTree(rootId) {
  const seen = new Set();
  let frontier = [["item", String(rootId)]];
  while (frontier.length > 0 && seen.size < WARM_LIMIT) {
    const batch = frontier.filter(([type, id]) => !seen.has(`${type}:${id}`));
    for (const [type, id] of batch) seen.add(`${type}:${id}`);
    const next = [];
    await inBatches(batch, WARM_CONCURRENCY, async ([type, id]) => {
      const info = await getItem(type, id);
      await getMarket(type, id);
      for (const recipe of info?.recipes || []) {
        for (const stack of recipe.consumedItemStacks || []) {
          next.push([stack.item_type === "cargo" ? "cargo" : "item", String(stack.item_id)]);
        }
      }
    });
    frontier = next;
  }
}

/** Traveler price per unit: the user's own value first, then the game data table. */
function travelerPriceResolver() {
  const overrides = loadConfig().craft_traveler_prices || {};
  return (id, name) => {
    const own = overrides[String(id)];
    if (own !== undefined && own !== null && own !== "" && Number.isFinite(Number(own))) {
      return { price: Number(own), town: null };
    }
    return travelerEntryFor(name);
  };
}

export async function calculateCraft({ itemId, crafts = 1, mode = "orders", sellMode = "ask" }) {
  const id = String(itemId ?? "").trim();
  if (!/^\d+$/.test(id)) throw new Error("Pick an item from the list first.");
  const count = Math.trunc(Number(crafts));
  if (!Number.isFinite(count) || count < 1) throw new Error("Crafts must be a whole number of at least 1.");

  await warmTree(id);
  return planCraft({
    itemId: id,
    crafts: count,
    mode,
    sellMode,
    travelerPrice: travelerPriceResolver(),
    getItem,
    getMarket,
  });
}

/** Resolve a typed name to an item id (exact match first, then the first search hit). */
export async function findItem(name) {
  const text = String(name ?? "").trim();
  if (text.length < 2) return null;
  const data = await apiGet("/items", { q: text });
  const items = (data?.items || []).filter((item) => item && item.id);
  const exact = items.find((item) => cf(item.name) === cf(text));
  const chosen = exact || items[0];
  if (!chosen) return null;
  return { id: String(chosen.id), name: String(chosen.name), tier: Number(chosen.tier) || null };
}
