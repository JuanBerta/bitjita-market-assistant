import test from "node:test";
import assert from "node:assert/strict";

import { describeParsedQuery, nameMatches, parseItemQuery } from "../src/shared/itemquery.js";

test("tier, rarity and quantity are taken out of the name", () => {
  assert.deepEqual(parseItemQuery("T3 leather shirt"), { name: "leather shirt", tier: "T3", rarity: null, qty: null });
  assert.deepEqual(parseItemQuery("leather shirt t3"), { name: "leather shirt", tier: "T3", rarity: null, qty: null });
  assert.deepEqual(parseItemQuery("tier 4 uncommon rough cloth x5"), { name: "rough cloth", tier: "T4", rarity: "Uncommon", qty: 5 });
  assert.deepEqual(parseItemQuery("20 rough cloth"), { name: "rough cloth", tier: null, rarity: null, qty: 20 });
  assert.deepEqual(parseItemQuery("MYTHIC shirt 3x"), { name: "shirt", tier: null, rarity: "Mythic", qty: 3 });
});

test("words that are the whole name stay names", () => {
  assert.equal(parseItemQuery("rare").name, "rare");
  assert.equal(parseItemQuery("t3").name, "t3");
  assert.equal(parseItemQuery("t3").tier, null);
  assert.equal(parseItemQuery("t11 cloth").tier, null); // no such tier
  assert.equal(parseItemQuery("t11 cloth").name, "t11 cloth");
});

test("quantity parsing can be switched off (search)", () => {
  assert.deepEqual(parseItemQuery("20 rough cloth", { quantity: false }), { name: "20 rough cloth", tier: null, rarity: null, qty: null });
});

test("name matching ignores word order", () => {
  assert.equal(nameMatches("Sturdy Leather Shirt", "shirt leather"), true);
  assert.equal(nameMatches("Sturdy Leather Shirt", "leather boots"), false);
});

test("description", () => {
  assert.equal(describeParsedQuery(parseItemQuery("T3 leather shirt")), "leather shirt · T3");
  assert.equal(describeParsedQuery(parseItemQuery("leather shirt")), "");
});

import { parseSetQuery as _parseSetQuery } from "../src/shared/itemquery.js";
test("parseSetQuery recognises gear set requests", () => {
  assert.equal(_parseSetQuery("leather shirt"), null);
  assert.deepEqual(_parseSetQuery("leather set"), { type: "Leather", terms: [] });
  assert.deepEqual(_parseSetQuery("woven set"), { type: "Cloth", terms: [] });
  assert.deepEqual(_parseSetQuery("full plated armor set"), { type: "Metal", terms: [] });
  assert.deepEqual(_parseSetQuery("sturdy leather set"), { type: "Leather", terms: ["sturdy"] });
  assert.deepEqual(_parseSetQuery("set"), { type: null, terms: [] });
});
