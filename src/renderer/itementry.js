// Smart item entry: understands "T3 leather shirt", "uncommon rough cloth x5", …

import { describeParsedQuery, parseItemQuery } from "/shared/itemquery.js";
import { field, formDialog, h, select } from "./ui.js";

/**
 * Suggestion source for an Autocomplete: strips tier/rarity/quantity words from the
 * typed text and narrows the API suggestions with them (falling back to `getDefaults()`).
 */
export function smartFetch(getDefaults, { quantity = true } = {}) {
  return (text) => {
    const parsed = parseItemQuery(text, { quantity });
    const defaults = getDefaults();
    return window.api.itemAutocomplete(parsed.name, {
      tier: parsed.tier ?? defaults.tier ?? "Any",
      rarity: parsed.rarity ?? defaults.rarity ?? "Any",
    });
  };
}

/** A small line under an input that shows how the typed text is understood. */
export function interpretationHint(input, { quantity = true } = {}) {
  const hint = h("div.hint", "");
  const update = () => {
    hint.textContent = describeParsedQuery(parseItemQuery(input.value, { quantity }));
    hint.hidden = !hint.textContent;
  };
  input.addEventListener("input", update);
  update();
  hint.refresh = update;
  return hint;
}

/**
 * Turn what was typed into one exact item name. One match is used directly;
 * several matches open a small picker; no match (or no network) keeps the typed text.
 * Resolves to null when the person cancels.
 */
export async function resolveItemName(name, tier = "Any", rarity = "Any") {
  let names = [];
  try {
    names = await window.api.itemAutocomplete(name, { tier, rarity });
  } catch {
    return name;
  }

  const exact = names.find((n) => n.toLowerCase() === name.toLowerCase());
  if (exact) return exact;
  if (names.length === 0) return name;
  if (names.length === 1) return names[0];

  const choice = select(
    [
      ...names.map((n) => ({ value: n, label: n })),
      { value: "", label: `All of them (keep “${name}”)` },
    ],
    names[0],
  );
  const picked = await formDialog(
    "Which item?",
    h("div", { style: "display:grid; gap:10px; min-width: 380px" }, h("p.message", `“${name}” matches ${names.length} items.`), field("Item", choice)),
    () => choice.value,
    "Use",
  );
  if (picked === null || picked === undefined) return null;
  return picked || name;
}
