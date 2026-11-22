import test from "node:test";
import assert from "node:assert/strict";

import { extractVaultRows } from "../src/core/inventory.js";

test("vault collectibles keep their own name instead of a same-id item", () => {
  const rows = extractVaultRows(
    { collectibles: [{ id: 99, count: 2, name: "Messy", rarityStr: "Default", tier: 0, type: 1 }] },
    { 99: { id: 99, name: "Wrong Item", tier: 3, rarity: "Rare", type: "Item" } },
    { 99: { id: 99, name: "Wrong Cargo", tier: 3, rarity: "Rare", type: "Cargo" } },
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].item, "Messy");
  assert.equal(rows[0].quantity, 2);
  assert.equal(rows[0].location, "Bank");
  assert.equal(rows[0].type, "Collectible");
});
