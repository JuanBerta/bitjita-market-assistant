// Craft planner: the cheapest way to obtain every material of a craft.
//
// Each material can be bought (instantly from sell orders, or via buy orders
// at the best bid), taken from a traveler (price set by the user, because the
// BitJita API does not publish traveler prices), or crafted from its own
// recipe. The planner compares these options recursively, so a craft can start
// from raw materials (e.g. Roots and Filaments) or from intermediate goods.
//
// Pure logic: the caller supplies the data (see `planCraft`), which keeps this
// module testable without network access.

export const MAX_DEPTH = 12;
export const MAX_NODES = 2000;

export const BUY_MODES = ["instant", "orders"];
export const SELL_MODES = ["ask", "instant"];

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/** Order lists from BitJita hold price and quantity as strings. */
function parseOrders(orders) {
  return (orders || [])
    .map((order) => ({
      price: num(order.priceThreshold),
      qty: num(order.quantity) ?? 0,
      where: placeOf(order),
    }))
    .filter((order) => order.price !== null && order.qty > 0);
}

function placeOf(order) {
  return {
    claim: String(order.claimName || ""),
    region: String(order.regionName || ""),
  };
}

/** Lowest sell price: the best ask, used by "via buy orders" (fills at that price). */
export function lowestAsk(sellOrders) {
  const orders = parseOrders(sellOrders).sort((a, b) => a.price - b.price);
  return orders.length ? { price: orders[0].price, where: orders[0].where } : null;
}

/** Buy `qty` from sell orders, cheapest first. Null when supply is short. */
export function instantBuy(sellOrders, qty) {
  const orders = parseOrders(sellOrders).sort((a, b) => a.price - b.price);
  let left = qty;
  let cost = 0;
  for (const order of orders) {
    if (left <= 0) break;
    const take = Math.min(left, order.qty);
    cost += take * order.price;
    left -= take;
  }
  if (left > 0 || orders.length === 0) return null;
  return { cost, where: orders[0].where };
}

/** Sell `qty` into buy orders, highest bid first. Reports any unfilled part. */
export function instantSell(buyOrders, qty) {
  const orders = parseOrders(buyOrders).sort((a, b) => b.price - a.price);
  let left = qty;
  let value = 0;
  for (const order of orders) {
    if (left <= 0) break;
    const take = Math.min(left, order.qty);
    value += take * order.price;
    left -= take;
  }
  return { value, filled: qty - left, complete: left <= 0 };
}

/**
 * Cheapest buy option for `items` units, or null when none exists.
 * `travelerPrice` is a Hex Coin price per unit, or { price, town }.
 */
export function buyOption(market, items, mode, travelerPrice) {
  const options = [];
  if (mode === "orders") {
    const ask = lowestAsk(market?.sellOrders);
    if (ask) options.push({ kind: "buy", cost: ask.price * items, where: ask.where, how: "orders" });
  } else {
    const walk = instantBuy(market?.sellOrders, items);
    if (walk) options.push({ kind: "buy", cost: walk.cost, where: walk.where, how: "instant" });
  }
  const info = travelerPrice !== null && typeof travelerPrice === "object" ? travelerPrice : { price: travelerPrice };
  if (info.price !== null && info.price !== undefined && Number.isFinite(Number(info.price))) {
    const where = info.town ? { claim: String(info.town), region: "traveler" } : null;
    options.push({ kind: "traveler", cost: Number(info.price) * items, where, how: "traveler" });
  }
  return options.reduce((best, option) => (best === null || option.cost < best.cost ? option : best), null);
}

/** Units of `itemId` produced by one craft of `recipe`. */
export function outputPerCraft(recipe, itemId) {
  const stacks = recipe.craftedItemStacks || [];
  const own = stacks.find((stack) => String(stack.item_id) === String(itemId));
  const qty = num(own?.quantity) ?? num(recipe.outputQuantity);
  return qty && qty > 0 ? qty : null;
}

/**
 * Plan a craft.
 *
 * @param {object} options
 * @param {string} options.itemId      item to craft
 * @param {number} options.crafts      number of crafts
 * @param {string} options.mode        "instant" | "orders" (how materials are bought)
 * @param {string} options.sellMode    "ask" | "instant" (how the output is sold)
 * @param {function} options.travelerPrice  (itemId, name) -> Hex Coin per unit, or null
 * @param {function} options.getItem   async (type, id) -> { name, recipes } | null
 * @param {function} options.getMarket async (type, id) -> { sellOrders, buyOrders, stats } | null
 */
export async function planCraft({
  itemId,
  crafts,
  mode = "instant",
  sellMode = "ask",
  travelerPrice = () => null,
  getItem,
  getMarket,
}) {
  const itemMode = BUY_MODES.includes(mode) ? mode : "instant";
  let nodeCount = 0;

  async function nodeFor(type, id, items, path, depth) {
    nodeCount += 1;
    if (nodeCount > MAX_NODES) throw new Error("The recipe tree is too large to plan.");

    const info = await getItem(type, id);
    const market = await getMarket(type, id);
    const name = info?.name || market?.item?.name || `#${id}`;
    const noMarket = !(market?.sellOrders?.length || market?.buyOrders?.length);

    const buy = buyOption(market, items, itemMode, travelerPrice(id, name));

    let craft = null;
    const recipes = info?.recipes || [];
    if (type === "item" && recipes.length && depth < MAX_DEPTH && !path.has(String(id))) {
      const nextPath = new Set(path).add(String(id));
      const options = [];
      for (const recipe of recipes) {
        const perCraft = outputPerCraft(recipe, id);
        if (!perCraft) continue;
        options.push(await craftWith(recipe, perCraft, Math.ceil(items / perCraft), nextPath, depth));
      }
      craft = cheapest(options);
    }

    const pick = cheapest([buy && { ...buy }, craft && { kind: "craft", cost: craft.cost, craft }]);
    const base = {
      type,
      id: String(id),
      name,
      items,
      noMarket,
      hasRecipe: recipes.length > 0,
      tier: info?.tier ?? null,
      rarity: info?.rarity || "",
    };

    if (!pick) return { ...base, cost: null, source: "missing", where: null, children: [] };
    if (pick.kind === "craft") {
      return {
        ...base,
        cost: pick.cost,
        source: "craft",
        where: null,
        recipe: pick.craft.recipe.name || `Recipe ${pick.craft.recipe.id}`,
        crafts: pick.craft.crafts,
        children: pick.craft.children,
      };
    }
    return { ...base, cost: pick.cost, source: pick.kind === "traveler" ? "traveler" : pick.how, where: pick.where, children: [] };
  }

  async function craftWith(recipe, perCraft, craftCount, path, depth) {
    const children = [];
    let total = 0;
    let complete = true;
    for (const stack of recipe.consumedItemStacks || []) {
      const type = stack.item_type === "cargo" ? "cargo" : "item";
      const child = await nodeFor(type, stack.item_id, (num(stack.quantity) ?? 0) * craftCount, path, depth + 1);
      children.push(child);
      if (child.cost === null) complete = false;
      else total += child.cost;
    }
    return { recipe, perCraft, crafts: craftCount, cost: complete ? total : null, children };
  }

  const rootInfo = await getItem("item", itemId);
  const rootMarket = await getMarket("item", itemId);
  const recipes = (rootInfo?.recipes || []).filter((recipe) => outputPerCraft(recipe, itemId));
  if (recipes.length === 0) {
    throw new Error(`${rootInfo?.name || "This item"} has no crafting recipe in BitJita.`);
  }

  const rootPath = new Set([String(itemId)]);
  const options = [];
  for (const recipe of recipes) {
    options.push(await craftWith(recipe, outputPerCraft(recipe, itemId), crafts, rootPath, 0));
  }
  const best = cheapest(options.map((option) => ({ cost: option.cost, option })));
  const plan = best?.option ?? options[0];
  const outputItems = plan.perCraft * crafts;

  const askStats = num(rootMarket?.stats?.lowestSell) ?? parseOrders(rootMarket?.sellOrders).sort((a, b) => a.price - b.price)[0]?.price ?? null;
  const askValue = askStats === null ? null : askStats * outputItems;
  const instant = instantSell(rootMarket?.buyOrders, outputItems);

  const outputValue = sellMode === "instant" ? (instant.complete ? instant.value : null) : askValue;
  const materialsCost = plan.cost;
  const net = outputValue === null || materialsCost === null ? null : outputValue - materialsCost;

  return {
    item: {
      id: String(itemId),
      name: rootInfo?.name || `#${itemId}`,
      tier: rootInfo?.tier ?? null,
      rarity: rootInfo?.rarity || "",
    },
    crafts,
    outputItems,
    recipe: plan.recipe.name || `Recipe ${plan.recipe.id}`,
    mode: itemMode,
    sellMode: SELL_MODES.includes(sellMode) ? sellMode : "ask",
    materialsCost,
    materials: plan.children,
    sell: {
      ask: { unit: askStats, value: askValue },
      instant: { value: instant.value, filled: instant.filled, complete: instant.complete },
      value: outputValue,
    },
    net,
    missing: flattenMissing(plan.children),
  };
}

function cheapest(options) {
  let best = null;
  for (const option of options) {
    if (!option || option.cost === null || option.cost === undefined) continue;
    if (best === null || option.cost < best.cost) best = option;
  }
  return best;
}

function flattenMissing(nodes, out = []) {
  for (const node of nodes) {
    if (node.source === "missing") out.push(node.name);
    flattenMissing(node.children || [], out);
  }
  return [...new Set(out)];
}
