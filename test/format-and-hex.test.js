// Golden values were produced by the original Python application (v4.0.0).
import test from "node:test";
import assert from "node:assert/strict";

import { fmtComma, fmtInt, pyFixed } from "../src/shared/pyformat.js";
import { dealTp, estimateTp, formatDistance, formatEstimatedTp, straightDistance } from "../src/shared/hex.js";
import { normalizeRegionId, orderMatchesRegion, parseRegionSelection, regionLabel } from "../src/shared/region.js";

test("number formatting rounds half to even like Python", () => {
  assert.equal(fmtInt(0.5), "0");
  assert.equal(fmtInt(1.5), "2");
  assert.equal(fmtInt(2.5), "2");
  assert.equal(fmtInt(1234.5), "1,234");
  assert.equal(fmtComma(1234.5, 2), "1,234.50");
  assert.equal(fmtComma(0.125, 2), "0.12");
  assert.equal(fmtComma(2.675, 2), "2.67"); // 2.675 is below the tie in binary
  assert.equal(pyFixed(2.675, 0), "3");
});

test("Small Hex distance and Est. TP", () => {
  const ba = { x: 9422, z: 8018 };
  assert.equal(straightDistance(ba, { x: 3000, z: 4100 }), 2794);
  assert.equal(estimateTp(2794), 7);
  assert.equal(straightDistance(ba, ba), 0);
  assert.equal(straightDistance({ x: 12345.5, z: 777 }, { x: 100, z: 20000 }), 7286);
  assert.equal(formatEstimatedTp(7286), "19");
  assert.equal(straightDistance(ba, { x: null, z: 1 }), null);
  assert.equal(estimateTp(null), null);
});

test("distance labels", () => {
  assert.equal(formatDistance(872), "872");
  assert.equal(formatDistance(1050), "1.1k");
  assert.equal(formatDistance(3949.9), "3.9k");
  assert.equal(formatDistance(null), "-");
});

test("deal TP grows with inventory only across regions", () => {
  assert.equal(dealTp(3000, true, 13, 26), 60);
  assert.equal(dealTp(3000, false, 13, 26), 8);
  assert.equal(dealTp(872, true, 0), 3);
  assert.equal(dealTp(0, true, 26, 26), 0);
  assert.equal(dealTp(7286, true, 26, 26), 274);
  // In-game readings (see hex.js): same region, then cross-region at 5/26 and 25/26
  assert.deepEqual([416, 807, 1007, 1057].map((d) => dealTp(d, false, 25, 26)), [2, 3, 3, 3]);
  assert.deepEqual([1768, 2278, 2289, 2332].map((d) => dealTp(d, true, 5, 26)), [17, 22, 22, 22]);
  assert.deepEqual([1768, 2278, 2289, 2332].map((d) => dealTp(d, true, 25, 26)), [64, 83, 83, 85]);
});

test("region labels", () => {
  assert.equal(normalizeRegionId(19), "R19");
  assert.equal(normalizeRegionId("r7"), "R7");
  assert.equal(normalizeRegionId("?"), null);
  assert.equal(regionLabel({ region: "Zephyra", region_id: 19 }), "Zephyra R19");
  assert.equal(regionLabel({ region: "Zephyra R19", region_id: 19 }), "Zephyra R19");
  assert.deepEqual(parseRegionSelection("Zephyra R19"), ["Zephyra", "R19"]);
  assert.deepEqual(parseRegionSelection("Any"), [null, null]);
  assert.equal(orderMatchesRegion({ region: "zephyra" }, "Zephyra R19"), true);
  assert.equal(orderMatchesRegion({ region: "Talora" }, "Zephyra R19"), false);
});

import { reconcileRegionLabel } from "../src/shared/region.js";

test("saved region labels follow region renames by id (BitCraft 1.0 server)", () => {
  const regions = ["Dalen R12", "Talora R7", "Veska R19"];
  assert.equal(reconcileRegionLabel("Zephyra R19", regions), "Veska R19"); // renamed, same id
  assert.equal(reconcileRegionLabel("Zephra R19", regions), "Veska R19"); // old typo too
  assert.equal(reconcileRegionLabel("Talora", regions), "Talora R7"); // name only
  assert.equal(reconcileRegionLabel("Talora R7", regions), "Talora R7");
  assert.equal(reconcileRegionLabel("Atlantis R99", regions), "Atlantis R99"); // unknown stays
  assert.equal(reconcileRegionLabel("", regions), "");
});
