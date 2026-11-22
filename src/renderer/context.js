// State shared by all tabs: starting locations, region/category lists, job ids.

import { h, warningDialog } from "./ui.js";
import { reconcileRegionLabel, regionLabel } from "/shared/region.js";

const listeners = new Map();

export const bus = {
  on(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event).delete(fn);
  },
  emit(event, payload) {
    listeners.get(event)?.forEach((fn) => fn(payload));
  },
};

export const state = {
  /** { locations: [{claim, region, x, z}] x3, active: 0..2 } */
  start: { locations: [], active: 0 },
  player: { id: null, name: null },
  regions: [],
  categories: [],
  /** Shopping List area filter (kept in memory like the original). */
  areaFilter: { mode: "anywhere", maxDistance: "2500" },
  /** Shopping List saved by the previous session. */
  savedList: [],
};

let jobCounter = 0;
export const newJobId = () => `job-${Date.now()}-${++jobCounter}`;

export async function loadInitialData() {
  const { start, player, config } = await window.api.getConfig();
  state.start = start;
  state.player = player;
  state.savedList = Array.isArray(config?.shopping_list) ? config.shopping_list : [];

  // Regions and categories need the network; do not block the UI on them.
  window.api
    .regions()
    .then(async (regions) => {
      state.regions = regions;
      bus.emit("regions");
      await reconcileStartLocations();
    })
    .catch(() => {});
  window.api
    .categories()
    .then((categories) => {
      state.categories = categories;
      bus.emit("categories");
    })
    .catch(() => {});
}

export function saveStart() {
  return window.api.saveStartLocations(state.start.locations, state.start.active);
}

export function setActiveStart(index) {
  state.start.active = index;
  saveStart().catch(() => {});
  bus.emit("start");
}

/**
 * The active starting location as the services expect it; throws the same
 * errors as the original get_start_location().
 */
export function getStartLocation() {
  const index = state.start.active;
  const data = state.start.locations[index] || {};
  const claim = String(data.claim ?? "").trim();
  const region = String(data.region ?? "").trim();
  const xText = String(data.x ?? "").trim();
  const zText = String(data.z ?? "").trim();

  if (!claim) {
    throw new Error(
      `Starting Location ${index + 1} is not configured. Select a Claim under Settings.`,
    );
  }

  let x = null;
  let z = null;
  if (xText || zText) {
    if (!xText || !zText) {
      throw new Error(`Starting Location ${index + 1}: enter both X and Z, or leave both blank.`);
    }
    x = Number(xText.replace(",", "."));
    z = Number(zText.replace(",", "."));
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      throw new Error(`Starting Location ${index + 1}: X and Z must be numeric.`);
    }
  }
  return { claim, region, x, z };
}

export function getLocationFilter() {
  const { mode, maxDistance } = state.areaFilter;
  let max = null;
  if (mode === "distance") {
    max = Number(String(maxDistance).replace(",", "."));
    if (!Number.isFinite(max)) throw new Error("Maximum distance must be numeric.");
    if (max < 0) throw new Error("Maximum distance cannot be negative.");
  }
  return { mode, maxDistance: max };
}

export function startLabel(index) {
  const loc = state.start.locations[index];
  return loc?.claim ? loc.claim : `Location ${index + 1} (empty)`;
}

/** Radio row that selects the active starting location (synced across tabs). */
export function StartPicker() {
  const root = h("div.radio-row");
  const name = `start-${Math.random().toString(36).slice(2)}`;

  const render = () => {
    root.replaceChildren(
      ...[0, 1, 2].map((i) =>
        h(
          "label",
          h("input", {
            type: "radio",
            name,
            checked: state.start.active === i,
            onchange: () => setActiveStart(i),
          }),
          startLabel(i),
        ),
      ),
      ...(state.start.locations.some((loc) => loc?.claim)
        ? []
        : [h("span.muted", "No starting location yet: choose a Claim in Settings.")]),
    );
  };

  bus.on("start", render);
  bus.on("start:edited", render);
  render();
  return root;
}

export function openItemPage(itemId, marketType = "item") {
  if (itemId === null || itemId === undefined || itemId === "") return;
  const base = "https://bitjita.com";
  const kind = String(marketType).toLowerCase() === "cargo" ? "cargo" : "item";
  const url = kind === "item" ? `${base}/market/item/${itemId}` : `${base}/market/cargo/${itemId}`;
  window.api.openExternal(url).catch(() => {});
}

/**
 * Saved starting locations may come from an older game version or server
 * (renamed regions, moved or deleted Claims). Re-resolve them against the
 * current catalogue, refresh their position, and never keep stale coordinates.
 */
export async function reconcileStartLocations() {
  const lost = [];
  let changed = false;

  for (let i = 0; i < state.start.locations.length; i += 1) {
    const loc = state.start.locations[i];
    if (!loc?.claim) continue;

    let resolved;
    try {
      resolved = await window.api.resolveClaim(loc.claim, loc.region || null);
    } catch {
      return; // offline: leave everything untouched
    }

    let next;
    if (resolved) {
      next = {
        claim: resolved.claim || loc.claim,
        region: regionLabel({ region: resolved.region, region_id: resolved.region_id }),
        x: resolved.x === null || resolved.x === undefined ? "" : String(resolved.x),
        z: resolved.z === null || resolved.z === undefined ? "" : String(resolved.z),
      };
    } else {
      next = { claim: loc.claim, region: reconcileRegionLabel(loc.region, state.regions), x: "", z: "" };
      lost.push(`Starting Location ${i + 1}: "${loc.claim}"`);
    }

    if (["claim", "region", "x", "z"].some((key) => next[key] !== String(loc[key] ?? ""))) {
      state.start.locations[i] = next;
      changed = true;
    }
  }

  if (changed) {
    await saveStart().catch(() => {});
    bus.emit("start:edited");
  }
  if (lost.length) {
    warningDialog(
      "Starting location not found",
      "These saved locations were not found on the current game server, so their old coordinates were " +
        "discarded. Pick them again in Settings:\n\n" + lost.join("\n"),
    );
  }
}
