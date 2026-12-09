import test from "node:test";
import assert from "node:assert/strict";

import {
  instantBuy,
  instantSell,
  lowestAsk,
  outputPerCraft,
  planCraft,
} from "../src/core/craftcalc.js";
import { travelerEntryFor } from "../src/core/travelertrades.js";

const order = (price, quantity, claim = "Camp") => ({
  priceThreshold: String(price),
  quantity: String(quantity),
  claimName: claim,
  regionName: "Talora",
});

test("instantBuy walks the sell book cheapest first", () => {
  const sell = [order(10, 5, "B"), order(4, 3, "A"), order(20, 100, "C")];
  const result = instantBuy(sell, 6);
  assert.equal(result.cost, 3 * 4 + 3 * 10);
  assert.equal(result.where.claim, "A");
});

test("instantBuy returns null when supply is short or absent", () => {
  assert.equal(instantBuy([order(4, 2)], 3), null);
  assert.equal(instantBuy([], 1), null);
});

test("instantSell fills highest bid first and reports partial fills", () => {
  const buy = [order(100, 2), order(90, 10)];
  const result = instantSell(buy, 5);
  assert.equal(result.value, 2 * 100 + 3 * 90);
  assert.equal(result.complete, true);
  const partial = instantSell(buy, 20);
  assert.equal(partial.complete, false);
  assert.equal(partial.filled, 12);
});

test("lowestAsk is the cheapest sell order", () => {
  assert.equal(lowestAsk([order(9, 1), order(3, 1)]).price, 3);
  assert.equal(lowestAsk([]), null);
});

test("outputPerCraft reads the crafted stack for the target item", () => {
  const recipe = { craftedItemStacks: [{ item_id: 7, quantity: 4 }], outputQuantity: 1 };
  assert.equal(outputPerCraft(recipe, 7), 4);
  assert.equal(outputPerCraft(recipe, 8), 1);
});

test("traveler table lists Clothmaker's Mordant at 10 Hex Coin", () => {
  assert.deepEqual(travelerEntryFor("Clothmaker's Mordant"), { town: "Rumbagh", price: 10 });
  assert.equal(travelerEntryFor("Exquisite Cloth"), null);
});

// A small fake world: 1 = Cloth (crafted from 2 and 3), 2 = Strip (crafted from 4),
// 3 = Mordant (traveler only), 4 = Root (market only).
const world = {
  items: {
    1: { name: "Cloth", recipes: [{ id: 100, name: "Weave Cloth", craftedItemStacks: [{ item_id: 1, quantity: 1 }],
      consumedItemStacks: [{ item_id: 2, quantity: 2 }, { item_id: 3, quantity: 1 }] }] },
    2: { name: "Strip", recipes: [{ id: 200, name: "Make Strip", craftedItemStacks: [{ item_id: 2, quantity: 1 }],
      consumedItemStacks: [{ item_id: 4, quantity: 3 }] }] },
    3: { name: "Mordant", recipes: [] },
    4: { name: "Root", recipes: [] },
  },
  markets: {
    1: { sellOrders: [], buyOrders: [order(50, 10)], stats: { lowestSell: null } },
    2: { sellOrders: [order(40, 100)], buyOrders: [], stats: {} },
    3: { sellOrders: [], buyOrders: [] },
    4: { sellOrders: [order(5, 1000)], buyOrders: [] },
  },
};

const getItem = async (type, id) => world.items[id] ?? null;
const getMarket = async (type, id) => world.markets[id] ?? null;

test("planCraft crafts an intermediate when that is cheaper than buying it", async () => {
  const plan = await planCraft({
    itemId: "1",
    crafts: 2,
    mode: "orders",
    sellMode: "instant",
    travelerPrice: (id) => (id === 3 ? { price: 10, town: "Rumbagh" } : null),
    getItem: async (t, id) => getItem(t, Number(id)),
    getMarket: async (t, id) => getMarket(t, Number(id)),
  });
  // Strip: craft cost 3 roots x 5 = 15 per strip, versus buying at 40 (craft wins).
  const strip = plan.materials[0];
  assert.equal(strip.source, "craft");
  assert.equal(strip.cost, 2 * 2 * 15);
  // Mordant has no market, so the traveler price is used.
  const mordant = plan.materials[1];
  assert.equal(mordant.source, "traveler");
  assert.equal(mordant.cost, 2 * 10);
  assert.equal(plan.materialsCost, 60 + 20);
  // Selling into the buy order: 2 cloth at 50.
  assert.equal(plan.sell.instant.value, 100);
  assert.equal(plan.net, 100 - 80);
  assert.deepEqual(plan.missing, []);
});

test("planCraft reports missing materials instead of inventing prices", async () => {
  const plan = await planCraft({
    itemId: "1",
    crafts: 1,
    mode: "orders",
    getItem: async (t, id) => getItem(t, Number(id)),
    getMarket: async (t, id) => getMarket(t, Number(id)),
  });
  assert.equal(plan.materialsCost, null);
  assert.deepEqual(plan.missing, ["Mordant"]);
  assert.equal(plan.net, null);
});

test("planCraft errors on an item without a recipe", async () => {
  await assert.rejects(
    planCraft({
      itemId: "4",
      crafts: 1,
      getItem: async (t, id) => getItem(t, Number(id)),
      getMarket: async (t, id) => getMarket(t, Number(id)),
    }),
    /no crafting recipe/,
  );
});

test("planCraft stops on recipe cycles", async () => {
  const cyclic = {
    5: { name: "Loop", recipes: [{ id: 1, name: "Loop craft", craftedItemStacks: [{ item_id: 5, quantity: 1 }],
      consumedItemStacks: [{ item_id: 5, quantity: 1 }] }] },
  };
  const plan = await planCraft({
    itemId: "5",
    crafts: 1,
    travelerPrice: () => ({ price: 3, town: "X" }),
    getItem: async (t, id) => cyclic[id] ?? null,
    getMarket: async () => ({ sellOrders: [], buyOrders: [] }),
  });
  assert.equal(plan.materials[0].source, "traveler");
});
