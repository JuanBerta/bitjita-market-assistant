// Region label helpers shared by the main process and the UI.

/** Normalise 19 / R19 / r19 to "R19". */
export function normalizeRegionId(value) {
  if (value === null || value === undefined || value === "" || value === "?") {
    return null;
  }

  const text = String(value).trim();
  if (/^\d+$/.test(text)) return `R${text}`;

  const match = /^[Rr](\d+)$/.exec(text);
  if (match) return `R${match[1]}`;

  return text;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Display a region as "Zephyra R19" whenever a region id is available. */
export function regionLabel(row) {
  const region = String(row?.region || "?").trim();
  const regionId = normalizeRegionId(row?.region_id);

  if (!regionId) return region;

  // Do not append the same code twice.
  const already = new RegExp(`(?:^|\\s)${escapeRegExp(regionId)}(?:$|\\s)`, "i");
  if (already.test(region)) return region;

  return `${region} ${regionId}`;
}

/** Split dropdown labels such as "Zephyra R19" into [name, "R19"]. */
export function parseRegionSelection(value) {
  const text = String(value ?? "").trim();
  if (!text || text === "Any") return [null, null];

  const match = /^(.*?)(?:\s+([Rr]\d+))$/.exec(text);
  if (!match) return [text, null];

  return [match[1].trim(), normalizeRegionId(match[2])];
}

/** Match an order by region *name* (the Rxx suffix is presentation only). */
export function orderMatchesRegion(order, selectedRegion) {
  const [wantedName] = parseRegionSelection(selectedRegion);
  if (wantedName === null) return true;

  const orderName = String(order?.region || "").trim();
  return orderName.toLowerCase() === wantedName.toLowerCase();
}

/**
 * Map a saved region label to the current region list. Regions are renamed
 * between game versions/servers but keep their id ("Zephyra R19" -> "Veska R19"),
 * so the Rxx suffix wins; otherwise the name is matched. Unknown labels are returned as they are.
 */
export function reconcileRegionLabel(label, regions) {
  const text = String(label ?? "").trim();
  if (!text || regions.includes(text)) return text;

  const [name, rid] = parseRegionSelection(text);
  if (rid) {
    const byId = regions.find((r) => parseRegionSelection(r)[1] === rid);
    if (byId) return byId;
  }
  if (name) {
    const byName = regions.find((r) => (parseRegionSelection(r)[0] || "").toLowerCase() === name.toLowerCase());
    if (byName) return byName;
  }
  return text;
}
