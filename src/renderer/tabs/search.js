// Item Search: active sell orders ranked by price, distance or both.

import {
  Autocomplete,
  DataTable,
  contextMenu,
  errorDialog,
  field,
  fmtInt,
  h,
  progressBar,
  rarityBadge,
  select,
  setOptions,
  warningDialog,
} from "../ui.js";
import { StartPicker, bus, getStartLocation, newJobId, openItemPage, state } from "../context.js";
import { formatDistance, formatEstimatedTp, estimateTp } from "/shared/hex.js";
import { RARITIES, TIERS } from "/shared/constants.js";
import { regionLabel } from "/shared/region.js";
import { parseItemQuery } from "/shared/itemquery.js";
import { interpretationHint, smartFetch } from "../itementry.js";

const SORT_MODES = ["Price", "Distance", "Price + Distance"];

const tierText = (row) => (row.tier ? `T${Math.trunc(row.tier)}` : "?");

/** Sort keys mirror the original per-column rules. */
const SORT_KEYS = {
  price: (r) => Number(r.price || 0),
  distance: (r) => r.distance_from_start ?? null,
  est_tp: (r) => (r.distance_from_start === null || r.distance_from_start === undefined ? null : estimateTp(r.distance_from_start)),
  item: (r) => String(r.item || "").toLowerCase(),
  tier: (r) => (r.tier === null || r.tier === undefined ? null : Number(r.tier)),
  rarity: (r) => String(r.rarity || "").toLowerCase(),
  quantity: (r) => Number(r.quantity || 0),
  claim: (r) => String(r.claim || "").toLowerCase(),
  region: (r) => regionLabel(r).toLowerCase(),
  seller: (r) => String(r.seller || "").toLowerCase(),
  id: (r) => String(r.item_id ?? "").toLowerCase(),
};

export function createSearchTab() {
  let results = [];
  let defaultResults = [];
  let sortKey = null;
  let sortDir = "asc";
  let currentJob = null;
  let running = false;

  const itemAc = Autocomplete({
    placeholder: "e.g. Rough Cloth, T3 leather shirt",
    fetch: smartFetch(() => ({ tier: tier.value, rarity: rarity.value }), { quantity: false }),
    // Picking a suggestion replaces the text, so keep the tier/rarity that was typed.
    onPick: (_value, typed) => applyTyped(parseItemQuery(typed, { quantity: false })),
  });
  function applyTyped(parsed) {
    if (parsed.tier) tier.value = parsed.tier;
    if (parsed.rarity) rarity.value = parsed.rarity;
  }
  const itemHint = interpretationHint(itemAc.input, { quantity: false });
  const category = select(["Any"], "Any");
  const region = select(["Any"], "Any");
  const rarity = select(RARITIES, "Any");
  const tier = select(TIERS, "Any");
  const sort = select(SORT_MODES, "Price + Distance");
  const minQty = h("input", { type: "number", min: 1, placeholder: "any", style: "width: 90px" });

  const searchButton = h("button.primary", { onclick: onSearchClick }, "Search");
  for (const input of [itemAc.input, minQty]) {
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.defaultPrevented) onSearchClick();
    });
  }

  const best = h("div.summary", "");
  const status = h("div.status", "Enter an item name and/or choose an Item Type or Region.");
  const progress = progressBar();

  const columns = [
    { key: "price", label: "Price", align: "num", sortable: true, render: (r) => fmtInt(r.price) },
    { key: "quantity", label: "Quantity", align: "num", sortable: true, render: (r) => r.quantity },
    { key: "distance", label: "Distance", align: "num", sortable: true, render: (r) => formatDistance(r.distance_from_start) },
    { key: "est_tp", label: "Est. TP", align: "num", sortable: true, render: (r) => formatEstimatedTp(r.distance_from_start) },
    { key: "item", label: "Item", sortable: true, render: (r) => r.item },
    { key: "tier", label: "Tier", align: "num", sortable: true, render: tierText },
    { key: "rarity", label: "Rarity", sortable: true, render: (r) => rarityBadge(r.rarity) },
    { key: "claim", label: "Location", sortable: true },
    { key: "region", label: "Region", sortable: true, render: (r) => regionLabel(r) },
    { key: "seller", label: "Seller", sortable: true },
    { key: "id", label: "Item ID", sortable: true, render: (r) => r.item_id },
  ];

  const table = DataTable(columns, {
    empty: "No results yet.",
    onSort: cycleSort,
    onRowDblClick: (row) => openItemPage(row.item_id, "item"),
    onContextMenu: (row, _i, event) =>
      contextMenu(event, [
        {
          label: "Add to Shopping List",
          action: () =>
            bus.emit("shopping:add", {
              item: row.item || "",
              rarity: row.rarity || "Any",
              tier: row.tier !== null && row.tier !== undefined ? `T${Math.trunc(row.tier)}` : "Any",
              qty: 1,
            }),
        },
        { label: "Open item page", action: () => openItemPage(row.item_id, "item") },
      ]),
  });

  const el = h(
    "div",
    h(
      "div.page-head",
      h("h2", "Item Search"),
      h(
        "p",
        "Search by item name, Item Type, Region, or a combination of them. For example, select " +
          "Food + Talora to list Food sell orders in Talora.",
      ),
    ),
    h("div.card", h("h3", "Starting location"), StartPicker()),
    h(
      "div.card",
      h(
        "div.row",
        field("Item", h("div", itemAc.el, itemHint), "grow"),
        field("Item Type", category),
        field("Region", region),
        field("Rarity", rarity),
        field("Tier", tier),
        field("Sort by", sort),
        field("Min Quantity", minQty),
        searchButton,
      ),
    ),
    best,
    progress,
    status,
    table.el,
  );

  function fillLists() {
    setOptions(category, ["Any", ...state.categories], category.value);
    setOptions(region, ["Any", ...state.regions], region.value);
  }
  bus.on("categories", fillLists);
  bus.on("regions", fillLists);
  fillLists();

  function setRunning(value) {
    running = value;
    searchButton.textContent = value ? "Cancel" : "Search";
    progress.hidden = !value;
  }

  async function onSearchClick() {
    if (running) {
      // Cancel: ignore whatever the running job returns.
      const job = currentJob;
      currentJob = null;
      window.api.cancelJob(job).catch(() => {});
      setRunning(false);
      status.textContent = "Search cancelled.";
      return;
    }

    const typed = parseItemQuery(itemAc.value, { quantity: false });
    applyTyped(typed);
    const query = typed.name.trim();
    const categoryValue = category.value || "Any";
    const regionValue = region.value || "Any";

    if (query && query.length < 2) {
      warningDialog(
        "Missing information",
        "Enter at least 2 characters for the item name, or leave it blank and select an Item Type.",
      );
      return;
    }
    if (!query && categoryValue === "Any") {
      warningDialog(
        "Missing information",
        "Enter an item name or select an Item Type. Region can be used together with either one.",
      );
      return;
    }

    let start;
    try {
      start = getStartLocation();
    } catch (error) {
      errorDialog("Settings error", error.message);
      return;
    }

    let minQuantity = null;
    const minText = minQty.value.trim();
    if (minText) {
      if (!/^-?\d+$/.test(minText)) {
        warningDialog("Invalid quantity", "Min Quantity must be a whole number.");
        return;
      }
      minQuantity = parseInt(minText, 10);
      if (minQuantity < 1) {
        warningDialog("Invalid quantity", "Min Quantity must be 1 or greater.");
        return;
      }
    }

    sortKey = null;
    sortDir = "asc";
    table.setSort(null, "asc");

    const jobId = newJobId();
    currentJob = jobId;
    setRunning(true);
    best.textContent = "";
    status.textContent = "Searching BitJita market...";

    try {
      const result = await window.api.runSearch(
        {
          query,
          rarity: rarity.value,
          tier: tier.value,
          category: categoryValue,
          region: regionValue,
          sortMode: sort.value,
          minQuantity,
          start,
        },
        jobId,
      );
      if (currentJob !== jobId || !result) return;
      showResults(result.orders, regionValue, minText);
    } catch (error) {
      if (currentJob !== jobId) return;
      best.textContent = "An error occurred during search.";
      status.textContent = "Error.";
      errorDialog("Error", error.message);
    } finally {
      if (currentJob === jobId) {
        setRunning(false);
        currentJob = null;
      }
    }
  }

  function showResults(orders, regionValue, minText) {
    results = [...orders];
    defaultResults = [...orders];
    table.setRows(results);

    if (orders.length === 0) {
      if (minText && regionValue !== "Any") best.textContent = `No sell orders found in ${regionValue} with quantity ≥ ${minText}.`;
      else if (minText) best.textContent = `No sell orders found with quantity ≥ ${minText}.`;
      else if (regionValue !== "Any") best.textContent = `No active sell orders found in ${regionValue}.`;
      else best.textContent = "No active sell orders found.";
      status.textContent = "No results.";
      return;
    }

    const top = orders[0];
    const dist =
      top.distance_from_start === null || top.distance_from_start === undefined
        ? "distance ?"
        : `${Math.round(top.distance_from_start)} distance`;
    best.textContent =
      `Top result: ${fmtInt(top.price)} Hex | ${top.claim} / ${regionLabel(top)} | ${dist} | ` +
      `Est. TP ${formatEstimatedTp(top.distance_from_start)}`;
    status.textContent = `${orders.length} active sell orders listed.`;
  }

  /** Three-click cycle: ascending, descending, original order. */
  function cycleSort(key) {
    if (results.length === 0 || !SORT_KEYS[key]) return;

    let next;
    if (sortKey !== key) next = "asc";
    else if (sortDir === "asc") next = "desc";
    else next = "default";

    if (next === "default") {
      sortKey = null;
      sortDir = "asc";
      results = [...defaultResults];
      table.setSort(null, "asc");
      table.setRows(results);
      return;
    }

    sortKey = key;
    sortDir = next;
    const reverse = next === "desc";
    const keyFn = SORT_KEYS[key];
    const direction = reverse ? -1 : 1;
    const sentinel = reverse ? -Infinity : Infinity;

    const keyed = results.map((row) => {
      let value = keyFn(row);
      if (value === null) value = sentinel;
      return { row, value };
    });
    // Stable sort: equal keys keep the original order in both directions.
    keyed.sort((a, b) => direction * (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    results = keyed.map((k) => k.row);

    table.setSort(key, next);
    table.setRows(results);
  }

  return { id: "search", title: "Item Search", el, focus: () => itemAc.focus() };
}
