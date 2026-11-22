// Free-text item queries: "T3 leather shirt", "5x uncommon rough cloth", "mythic hairstyle x2".
// Pure code, shared by the main process and the UI.

const RARITY_WORDS = new Map(
  ["common", "uncommon", "rare", "epic", "legendary", "mythic"].map((name) => [
    name,
    name[0].toUpperCase() + name.slice(1),
  ]),
);

const MAX_TIER = 10;

/**
 * Split a typed query into { name, tier, rarity, qty }.
 * `tier` ("T3"), `rarity` ("Uncommon") and `qty` are null when not typed.
 * Recognised anywhere in the text:
 *   tier      T3, t3, tier 3, tier3
 *   rarity    common | uncommon | rare | epic | legendary | mythic
 *   quantity  x5, 5x, or a leading number followed by a name ("20 rough cloth") -- when `quantity` is true
 * A word is only taken as a filter if a name word remains, so "rare" or "t3" alone stay names.
 */
export function parseItemQuery(text, { quantity = true } = {}) {
  const words = String(text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const result = { name: "", tier: null, rarity: null, qty: null };
  const kept = [];

  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    const lower = word.toLowerCase();
    const remainingNames = words.length - i - 1 + kept.length; // other words that could stay as the name

    let match;
    if (result.tier === null && (match = /^t(\d{1,2})$/.exec(lower)) && inTierRange(match[1]) && remainingNames > 0) {
      result.tier = `T${Number(match[1])}`;
    } else if (
      result.tier === null &&
      lower === "tier" &&
      /^\d{1,2}$/.test(words[i + 1] ?? "") &&
      inTierRange(words[i + 1]) &&
      remainingNames > 1
    ) {
      result.tier = `T${Number(words[i + 1])}`;
      i += 1;
    } else if (result.tier === null && (match = /^tier(\d{1,2})$/.exec(lower)) && inTierRange(match[1]) && remainingNames > 0) {
      result.tier = `T${Number(match[1])}`;
    } else if (result.rarity === null && RARITY_WORDS.has(lower) && remainingNames > 0) {
      result.rarity = RARITY_WORDS.get(lower);
    } else if (
      quantity &&
      result.qty === null &&
      (match = /^(?:x(\d{1,6})|(\d{1,6})x)$/.exec(lower)) &&
      remainingNames > 0
    ) {
      result.qty = Number(match[1] ?? match[2]);
    } else if (quantity && result.qty === null && i === 0 && /^\d{1,6}$/.test(word) && words.length > 1) {
      result.qty = Number(word);
    } else {
      kept.push(word);
    }
  }

  if (result.qty !== null && result.qty < 1) result.qty = null;
  result.name = kept.join(" ");
  return result;
}

function inTierRange(text) {
  const tier = Number(text);
  return tier >= 1 && tier <= MAX_TIER;
}

/** Every word of `query` appears in `name` (any order, case-insensitive). */
export function nameMatches(name, query) {
  const haystack = String(name ?? "").toLowerCase();
  const words = String(query ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  return words.every((word) => haystack.includes(word));
}

/** Human readable summary of what was understood, or "" when nothing special was typed. */
export function describeParsedQuery(parsed) {
  const parts = [];
  if (parsed.tier) parts.push(parsed.tier);
  if (parsed.rarity) parts.push(parsed.rarity);
  if (parsed.qty) parts.push(`×${parsed.qty}`);
  if (parts.length === 0) return "";
  return `${parsed.name || "…"} · ${parts.join(" · ")}`;
}

const SET_TYPE_WORDS = new Map([
  ["leather", "Leather"],
  ["woven", "Cloth"],
  ["cloth", "Cloth"],
  ["metal", "Metal"],
  ["armor", "Metal"],
  ["armour", "Metal"],
  ["plate", "Metal"],
  ["plated", "Metal"],
]);
const SET_FILLER = new Set(["set", "sets", "full", "whole", "gear", "complete"]);

/**
 * Recognise "leather set", "woven set", "full armor set", "sturdy leather set" in a name that
 * already had tier/rarity/qty removed. Returns null for ordinary item names, otherwise
 * { type: "Leather"|"Cloth"|"Metal"|null, terms: string[] } where `terms` are the leftover words
 * that should match the set's name (e.g. ["sturdy"]).
 */
export function parseSetQuery(name) {
  const words = String(name ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.includes("set") && !words.includes("sets")) return null;
  let type = null;
  const terms = [];
  for (const word of words) {
    if (SET_FILLER.has(word)) continue;
    if (SET_TYPE_WORDS.has(word)) {
      type ??= SET_TYPE_WORDS.get(word);
      continue;
    }
    terms.push(word);
  }
  return { type, terms };
}
