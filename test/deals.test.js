import test from "node:test";
import assert from "node:assert/strict";

import { normalizeDeal } from "../src/core/deals.js";
import { filterDeals, sortDeals, viewDeals } from "../src/shared/dealsview.js";

const raw = (overrides = {}) => ({
  id: "1",
  itemName: "Sagi Bird",
  itemId: "10",
  itemType: 0,
  itemTier: 1,
  itemRarityStr: "Common",
  buyPrice: 25,
  sellPrice: 35,
  maxQuantity: 100,
  profit: 10,
  profitPercent: 40,
  totalProfit: 1000,
  buyLocation: "A",
  buyRegionId: 1,
  buyRegionName: "Zephyra",
  buyLocationX: 0,
  buyLocationZ: 0,
  sellLocation: "B",
  sellRegionId: 2,
  sellRegionName: "Talora",
  sellLocationX: 9000,
  sellLocationZ: 0,
  ...overrides,
});

test("deals are normalised and TP is recalculated from the coordinates", () => {
  const deal = normalizeDeal(raw());
  assert.equal(deal.cross_region, true);
  assert.equal(deal.market_type, "item");
  assert.equal(deal.total_cost, 2500);
  assert.ok(deal.tp > 0);
  assert.equal(normalizeDeal(raw({ itemType: 1 })).market_type, "cargo");
});

test("filters and sorting", () => {
  const deals = [
    normalizeDeal(raw({ id: "1", itemName: "Sagi Bird", totalProfit: 1000 })),
    normalizeDeal(raw({ id: "2", itemName: "Rough Rope", totalProfit: 3000, profitPercent: 5 })),
    normalizeDeal(raw({ id: "3", itemName: "Ingot", totalProfit: null })),
  ];
  assert.equal(filterDeals(deals, { text: "rope" }).length, 1);
  assert.equal(filterDeals(deals, { minProfitPercent: 10 }).length, 2);
  assert.equal(filterDeals(deals, { region: "Talora" }).length, 3);
  assert.equal(filterDeals(deals, { region: "Nowhere" }).length, 0);

  const sorted = sortDeals(deals, "total_profit", true).map((d) => d.id);
  assert.deepEqual(sorted, ["2", "1", "3"]); // deals without a value stay last
});

test("filled inventory slots only raise the cost of cross-region deals", () => {
  const cross = normalizeDeal(raw());
  const same = normalizeDeal(raw({ sellRegionId: 1, sellRegionName: "Zephyra" }));
  const view = viewDeals([cross, same], { filledPockets: 26, totalPockets: 26, sortColumn: "id", sortReverse: false });
  const byId = Object.fromEntries(view.map((d) => [d.cross_region, d.tp]));
  assert.ok(byId.true > cross.tp);
  assert.equal(byId.false, same.tp);
});
