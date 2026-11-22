import test from "node:test";
import assert from "node:assert/strict";

import {
  chooseShoppingSolution,
  groupPurchaseOptions,
  shortestOpenRoute,
} from "../src/core/optimizer.js";

const order = (claim, price, quantity, x, z, extra = {}) => ({
  claim_id: claim,
  claim,
  region: "Zephyra",
  seller: `seller-${claim}`,
  price,
  quantity,
  x,
  z,
  item_id: 1,
  ...extra,
});

test("a Claim is an option only when it can supply the whole quantity", () => {
  const orders = [
    order("A", 10, 6, 0, 0),
    order("A", 12, 6, 0, 0),
    order("B", 5, 4, 30, 0), // cheaper but too small
  ];
  const options = groupPurchaseOptions(orders, 10);
  assert.equal(options.length, 1);
  assert.equal(options[0].claim, "A");
  assert.equal(options[0].total_cost, 6 * 10 + 4 * 12);
  assert.equal(options[0].avg_unit_price, 10.8);
  assert.deepEqual(
    options[0].sellers_breakdown.map((s) => s.qty),
    [6, 4],
  );
});

test("the open route visits every stop and returns its length", () => {
  const start = { x: 0, z: 0 };
  const stops = [
    { claim: "far", claim_id: "far", x: 3000, z: 0 },
    { claim: "near", claim_id: "near", x: 300, z: 0 },
  ];
  const [distance, route] = shortestOpenRoute(start, stops);
  assert.deepEqual(route.map((s) => s.claim), ["near", "far"]);
  assert.ok(distance > 0);
});

test("cheapest and nearest pick different markets when prices and distances disagree", () => {
  const start = { x: 0, z: 0, region: "Zephyra" };
  const options = groupPurchaseOptions(
    [order("Close", 20, 10, 150, 0), order("Far", 10, 10, 6000, 0)],
    10,
  ).map((o) => ({ ...o, distance_from_start: o.claim === "Close" ? 150 : 6000, shopping_row: { item: "X" } }));

  const cheapest = chooseShoppingSolution([options], start, "cheapest");
  const nearest = chooseShoppingSolution([options], start, "nearest");
  assert.equal(cheapest.choices[0].claim, "Far");
  assert.equal(cheapest.item_total, 100);
  assert.equal(nearest.choices[0].claim, "Close");
  assert.equal(nearest.item_total, 200);
});
