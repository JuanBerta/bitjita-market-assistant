// Items tab data: a player's inventory, storage (housing) and bank (vault).

import { apiGet } from "./api.js";
import { getClaimCatalog, resolveClaimByName } from "./claims.js";
import { MAX_API_WORKERS, cf, cmp, firstValue, isBlank, mapLimit, toNumber } from "./util.js";
import { normalizeRegionId } from "../shared/region.js";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// ---------------------------------------------------------------------------
// Player lookup
// ---------------------------------------------------------------------------

const playerName = (player) =>
  String(firstValue(player, "username", "name", "playerName", "displayName") ?? "").trim();

const playerId = (player) => {
  const value = firstValue(player, "entityId", "id", "playerEntityId", "playerId");
  return isBlank(value) ? null : String(value).trim();
};

/** Resolve a BitJita username to { id, name }; throws a readable Error. */
export async function resolvePlayer(username) {
  const name = String(username ?? "").trim();
  if (name.length < 2) {
    throw new Error("Enter at least two characters of the BitJita player name.");
  }

  const data = await apiGet("/players", { q: name });
  let players = [];

  if (isObject(data)) players = data.players || data.data || [];
  else if (Array.isArray(data)) players = data;

  if (isObject(players)) players = Object.values(players);
  players = players.filter(isObject);

  const exact = players.filter(
    (player) => cf(playerName(player)) === cf(name) && playerId(player),
  );

  let selected;
  if (exact.length === 1) {
    selected = exact[0];
  } else {
    const usable = players.filter((player) => playerName(player) && playerId(player));

    if (usable.length === 1) {
      selected = usable[0];
    } else if (usable.length === 0) {
      throw new Error(`No BitJita player found for "${name}".`);
    } else {
      const suggestions = usable.slice(0, 8).map(playerName).join(", ");
      throw new Error(
        "Multiple players matched. Enter the exact username." +
          (suggestions ? ` Matches: ${suggestions}` : ""),
      );
    }
  }

  return { id: playerId(selected), name: playerName(selected) };
}

// ---------------------------------------------------------------------------
// Item metadata
// ---------------------------------------------------------------------------

function inventorySourceText(data) {
  if (!isObject(data)) return "";

  const keys = [
    "inventoryType", "inventory_type", "type", "name",
    "inventoryName", "inventory_name", "pocketName", "pocket_name",
    "buildingName", "buildingNickname", "containerName",
    "locationName", "label",
  ];

  const parts = [];
  for (const key of keys) {
    const value = data[key];
    if (!isBlank(value)) parts.push(String(value));
  }
  return parts.join(" ").trim();
}

function classifyInventoryLocation(data, inheritedText = "") {
  const text = cf(
    [inheritedText, inventorySourceText(data)].filter(Boolean).join(" "),
  );

  if (["bank", "vault"].some((word) => text.includes(word))) return "Bank";
  if (
    ["storage", "chest", "warehouse", "house", "housing", "building", "container"].some(
      (word) => text.includes(word),
    )
  ) {
    return "Storage";
  }
  return "Inventory";
}

function inventoryContainerName(data, fallback) {
  if (!isObject(data)) return fallback;

  const keys = [
    "buildingNickname", "buildingName", "inventoryName",
    "inventory_name", "pocketName", "pocket_name",
    "containerName", "name", "label", "inventoryType", "type",
  ];
  for (const key of keys) {
    const value = data[key];
    if (!isBlank(value)) return String(value);
  }
  return fallback;
}

const ID_KEYS = [
  "id", "itemId", "item_id", "cargoId", "cargo_id",
  "itemDescriptionId", "cargoDescriptionId",
];

/** id -> { id, name, tier, rarity, type } from a list or an id-keyed object. */
function metadataLookup(rawList, kind) {
  const result = {};

  const add = (raw) => {
    if (!isObject(raw)) return;

    const itemId = firstValue(raw, ...ID_KEYS);
    if (isBlank(itemId)) return;

    const name = firstValue(raw, "name", "itemName", "cargoName", "displayName");
    if (!name) return;

    result[String(itemId)] = {
      id: itemId,
      name: String(name),
      tier: toNumber(firstValue(raw, "tier", "itemTier")),
      rarity:
        firstValue(raw, "rarityStr", "itemRarityStr", "rarityName", "rarity") || "",
      type: kind,
    };
  };

  if (isObject(rawList)) {
    // Some payloads expose catalogue entries as id -> object.
    for (const [key, value] of Object.entries(rawList)) {
      if (!isObject(value)) continue;
      let entry = value;
      if (!["id", "itemId", "item_id", "cargoId", "cargo_id"].some((k) => k in entry)) {
        entry = { ...entry, id: key };
      }
      add(entry);
    }
  } else {
    for (const raw of rawList || []) add(raw);
  }

  return result;
}

async function loadGlobalItemCatalog() {
  const fetchCatalog = async (path, key, kind) => {
    try {
      const data = await apiGet(path);
      const payload = isObject(data) ? data[key] : data;
      return metadataLookup(payload, kind);
    } catch {
      return {};
    }
  };

  const [items, cargos] = await Promise.all([
    fetchCatalog("/items", "items", "Item"),
    fetchCatalog("/cargo", "cargos", "Cargo"),
  ]);
  return [items, cargos];
}

function mergeMetadata(target, source) {
  for (const [key, value] of Object.entries(source || {})) {
    if (!(key in target)) target[key] = value;
  }
}

// ---------------------------------------------------------------------------
// Row extraction
// ---------------------------------------------------------------------------

/** Walk an inventory/housing payload and collect one row per item stack. */
export function extractInventoryRows(
  payload,
  {
    defaultLocation = "Inventory",
    defaultContainer = "Inventory",
    defaultClaim = "",
    defaultRegion = "",
    sharedItemMeta = null,
    sharedCargoMeta = null,
  } = {},
) {
  if (!isObject(payload)) return [];

  const itemMeta = {};
  const cargoMeta = {};

  mergeMetadata(itemMeta, metadataLookup(payload.items, "Item"));
  mergeMetadata(cargoMeta, metadataLookup(payload.cargos, "Cargo"));
  if (sharedItemMeta) mergeMetadata(itemMeta, sharedItemMeta);
  if (sharedCargoMeta) mergeMetadata(cargoMeta, sharedCargoMeta);

  const rows = [];

  const resolveMeta = (itemId, rawType) => {
    const key = String(itemId);
    const type = cf(rawType ?? "");

    if (type.includes("cargo")) return cargoMeta[key] || itemMeta[key];
    if (type.includes("item")) return itemMeta[key] || cargoMeta[key];
    return itemMeta[key] || cargoMeta[key];
  };

  const addContent = (content, location, container, claim, region) => {
    if (!isObject(content)) return;

    const itemId = firstValue(
      content,
      "item_id", "itemId", "cargo_id", "cargoId",
      "itemDescriptionId", "cargoDescriptionId",
    );
    const quantity = toNumber(firstValue(content, "quantity", "count", "amount", "qty"));

    if (isBlank(itemId) || quantity === null || quantity === 0) return;

    const rawType = firstValue(content, "item_type", "itemType", "type");

    let meta = resolveMeta(itemId, rawType);
    if (!meta) {
      meta = {
        id: itemId,
        name: `Unknown item ${itemId}`,
        tier: null,
        rarity: "",
        type: cf(rawType ?? "").includes("cargo") ? "Cargo" : "Item",
      };
    }

    rows.push({
      item: meta.name,
      quantity: Math.trunc(quantity),
      location,
      container,
      claim: claim || "",
      region: region || "",
      tier: meta.tier,
      rarity: meta.rarity,
      type: meta.type,
      id: meta.id,
    });
  };

  const walk = (
    node,
    inheritedLocation = defaultLocation,
    inheritedText = "",
    inheritedContainer = defaultContainer,
    inheritedClaim = defaultClaim,
    inheritedRegion = defaultRegion,
  ) => {
    if (Array.isArray(node)) {
      for (const child of node) {
        walk(child, inheritedLocation, inheritedText, inheritedContainer, inheritedClaim, inheritedRegion);
      }
      return;
    }
    if (!isObject(node)) return;

    const ownText = inventorySourceText(node);
    const combinedText = [inheritedText, ownText].filter(Boolean).join(" ");

    const detected = classifyInventoryLocation(node, inheritedText);

    // House-detail payloads: Storage is authoritative. For the normal player
    // inventory, keep the detected subtype.
    let location;
    if (defaultLocation === "Storage") location = "Storage";
    else if (defaultLocation === "Bank") location = "Bank";
    else {
      location = detected;
      if (location === "Inventory" && ["Bank", "Storage"].includes(inheritedLocation)) {
        location = inheritedLocation;
      }
    }

    const container = inventoryContainerName(node, inheritedContainer);

    const nodeClaim = firstValue(node, "claimName", "claim_name", "claim", "locationClaimName");
    const nodeRegion = firstValue(node, "regionName", "region_name", "region", "locationRegionName");

    const claim = !isBlank(nodeClaim) ? String(nodeClaim).trim() : inheritedClaim;
    const region = !isBlank(nodeRegion) ? String(nodeRegion).trim() : inheritedRegion;

    if (hasOwn(node, "contents")) {
      const contents = node.contents;
      if (isObject(contents)) {
        addContent(contents, location, container, claim, region);
      } else if (Array.isArray(contents)) {
        for (const content of contents) addContent(content, location, container, claim, region);
      }
    }

    const hasId = [
      "item_id", "itemId", "cargo_id", "cargoId",
      "itemDescriptionId", "cargoDescriptionId",
    ].some((key) => hasOwn(node, key));
    const hasQuantity = ["quantity", "count", "amount", "qty"].some((key) => hasOwn(node, key));
    if (hasId && hasQuantity) addContent(node, location, container, claim, region);

    for (const [key, value] of Object.entries(node)) {
      if (["contents", "items", "cargos"].includes(key)) continue;
      if (value !== null && typeof value === "object") {
        walk(value, location, combinedText, container, claim, region);
      }
    }
  };

  walk(hasOwn(payload, "inventories") ? payload.inventories : payload);
  return rows;
}

/** Bank / vault rows from the vault payload. */
export function extractVaultRows(payload, sharedItemMeta = null, sharedCargoMeta = null) {
  if (!isObject(payload)) return [];

  const collectibles = payload.collectibles || [];
  const rows = [];

  const vaultClaim =
    firstValue(payload, "claimName", "claim_name", "claim", "locationClaimName") || "";
  const vaultRegion =
    firstValue(payload, "regionName", "region_name", "region", "locationRegionName") || "";

  for (const raw of collectibles) {
    if (!isObject(raw)) continue;

    const itemId = firstValue(raw, "itemId", "item_id", "cargoId", "cargo_id", "id", "descriptionId");
    const quantity = toNumber(firstValue(raw, "quantity", "count", "amount", "qty")) || 1;
    if (isBlank(itemId)) continue;

    const key = String(itemId);
    const rawType = cf(firstValue(raw, "itemType", "item_type", "type") ?? "");

    // Vault entries are collectibles (hairstyles, emotes...). They carry their own
    // name, and their ids live in a separate id space from items and cargo, so
    // a catalogue lookup by id would show an unrelated item. (The original
    // Python version had this bug.)
    const directName = firstValue(raw, "name", "itemName", "cargoName", "displayName");
    if (directName) {
      rows.push({
        item: String(directName),
        quantity: Math.trunc(quantity),
        location: "Bank",
        container: "Vault",
        claim: String(vaultClaim),
        region: String(vaultRegion),
        tier: toNumber(firstValue(raw, "tier", "itemTier")),
        rarity: firstValue(raw, "rarityStr", "rarity") || "",
        type: "Collectible",
        id: itemId,
      });
      continue;
    }

    let meta = null;
    if (rawType.includes("cargo")) meta = (sharedCargoMeta || {})[key];
    else if (rawType.includes("item")) meta = (sharedItemMeta || {})[key];

    if (!meta) meta = (sharedItemMeta || {})[key] || (sharedCargoMeta || {})[key];

    if (!meta) {
      meta = {
        id: itemId,
        name: directName || `Unknown item ${itemId}`,
        tier: toNumber(firstValue(raw, "tier", "itemTier")),
        rarity: firstValue(raw, "rarityStr", "rarity") || "",
        type: rawType.includes("cargo") ? "Cargo" : "Item",
      };
    }

    rows.push({
      item: meta.name,
      quantity: Math.trunc(quantity),
      location: "Bank",
      container: "Vault",
      claim: String(vaultClaim),
      region: String(vaultRegion),
      tier: meta.tier,
      rarity: meta.rarity,
      type: meta.type,
      id: meta.id,
    });
  }

  return rows;
}

/** Fill missing region names from each row's claim/settlement name. */
export async function fillMissingItemRegions(rows, claimCatalog = null) {
  const regionByClaim = new Map();

  for (const claim of claimCatalog || []) {
    if (!isObject(claim)) continue;

    const name = String(claim.name ?? "").trim();
    const region = String(claim.regionName ?? "").trim();
    const rid = normalizeRegionId(claim.regionId);
    if (!name || !region) continue;

    const key = cf(name);
    if (!regionByClaim.has(key)) regionByClaim.set(key, rid ? `${region} ${rid}` : region);
  }

  const unresolved = new Map();

  for (const row of rows) {
    const claim = String(row.claim ?? "").trim();
    const region = String(row.region ?? "").trim();
    if (!claim || region) continue;

    const key = cf(claim);
    let resolvedRegion = regionByClaim.get(key) || "";

    if (!resolvedRegion) {
      if (!unresolved.has(key)) {
        let resolved = null;
        try {
          resolved = await resolveClaimByName(claim, null);
        } catch {
          resolved = null;
        }

        let text = "";
        if (resolved) {
          text = String(resolved.region ?? "").trim();
          const rid = normalizeRegionId(resolved.region_id);
          if (text && rid) text = `${text} ${rid}`;
        }
        unresolved.set(key, text);
      }
      resolvedRegion = unresolved.get(key);
    }

    if (resolvedRegion) row.region = resolvedRegion;
  }

  return rows;
}

/** Merge stacks of the same item in the same container. */
export function combineItemRows(rows) {
  const combined = new Map();

  for (const row of rows) {
    const key = [
      String(row.id), row.type, row.location, row.container,
      row.claim ?? "", row.region ?? "",
    ].join("\u0001");

    if (!combined.has(key)) combined.set(key, { ...row });
    else combined.get(key).quantity += row.quantity;
  }

  return [...combined.values()].sort(
    (a, b) =>
      cmp(cf(a.item), cf(b.item)) ||
      cmp(a.location, b.location) ||
      cmp(cf(a.container), cf(b.container)),
  );
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/** Everything the Items tab shows for one player. */
export async function loadPlayerItems(player) {
  const id = String(player);
  const rows = [];

  const settle = (promise, fallback) => promise.catch(() => fallback);

  // The requests are independent, so fetch them together.
  const catalogsPromise = settle(loadGlobalItemCatalog(), [{}, {}]);
  const inventoryPromise = apiGet(`/players/${id}/inventories`);
  const housingPromise = settle(apiGet(`/players/${id}/housing`), []);
  const vaultPromise = settle(apiGet(`/players/${id}/vault`), {});
  const claimsPromise = settle(getClaimCatalog(), []);

  const [[globalItems, globalCargos], inventoryPayload] = await Promise.all([
    catalogsPromise,
    inventoryPromise,
  ]);
  let houses = await housingPromise;
  const vaultPayload = await vaultPromise;
  const claimCatalog = await claimsPromise;

  // Character inventory.
  const invItems = metadataLookup(isObject(inventoryPayload) ? inventoryPayload.items : null, "Item");
  const invCargos = metadataLookup(isObject(inventoryPayload) ? inventoryPayload.cargos : null, "Cargo");
  mergeMetadata(invItems, globalItems);
  mergeMetadata(invCargos, globalCargos);

  rows.push(
    ...extractInventoryRows(inventoryPayload, {
      defaultLocation: "Inventory",
      defaultContainer: "Inventory",
      sharedItemMeta: invItems,
      sharedCargoMeta: invCargos,
    }),
  );

  // Housing / storage.
  if (!Array.isArray(houses)) {
    houses = isObject(houses) ? houses.housing || houses.houses || [] : [];
  }

  const houseJobs = [];
  for (const house of houses) {
    if (!isObject(house)) continue;
    const houseId = firstValue(house, "buildingEntityId", "houseId", "entityId", "id");
    if (isBlank(houseId)) continue;
    houseJobs.push([houseId, house]);
  }

  // House detail calls are the slowest part: run several in parallel.
  const settled = await mapLimit(houseJobs, MAX_API_WORKERS, ([houseId]) =>
    apiGet(`/players/${id}/housing/${houseId}`),
  );

  houseJobs.forEach(([, house], index) => {
    if (settled[index].error) return;
    const detail = settled[index].value;

    const houseName =
      firstValue(house, "buildingNickname", "buildingName", "claimName", "name") || "Storage";
    let houseClaim = firstValue(house, "claimName", "claim_name", "claim") || "";
    let houseRegion = firstValue(house, "regionName", "region_name", "region") || "";

    if (isObject(detail)) {
      if (!houseClaim) houseClaim = firstValue(detail, "claimName", "claim_name", "claim") || "";
      if (!houseRegion) houseRegion = firstValue(detail, "regionName", "region_name", "region") || "";
    }

    const houseItems = metadataLookup(isObject(detail) ? detail.items : null, "Item");
    const houseCargos = metadataLookup(isObject(detail) ? detail.cargos : null, "Cargo");
    mergeMetadata(houseItems, globalItems);
    mergeMetadata(houseCargos, globalCargos);

    rows.push(
      ...extractInventoryRows(detail, {
        defaultLocation: "Storage",
        defaultContainer: String(houseName),
        defaultClaim: String(houseClaim),
        defaultRegion: String(houseRegion),
        sharedItemMeta: houseItems,
        sharedCargoMeta: houseCargos,
      }),
    );
  });

  // Bank / vault.
  rows.push(...extractVaultRows(vaultPayload, globalItems, globalCargos));

  await fillMissingItemRegions(rows, claimCatalog);
  return combineItemRows(rows);
}
