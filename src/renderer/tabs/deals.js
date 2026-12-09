// Deals: BitJita arbitrage opportunities, filtered and sorted locally.

import {
  DataTable,
  field,
  fmtInt,
  h,
  optionalNumber,
  progressBar,
  rarityBadge,
  select,
  setOptions,
  warningDialog,
} from "../ui.js";
import { openItemPage } from "../context.js";
import { viewDeals } from "/shared/dealsview.js";

const TEXT_COLUMNS = new Set([
  "item",
  "rarity",
  "cross_region",
  "from_location",
  "from_region",
  "to_location",
  "to_region",
]);

const COLUMNS = [
  ["item", "Item", ""],
  ["tier", "Tier", "num"],
  ["rarity", "Rarity", ""],
  ["quantity", "Qty", "num"],
  ["buy_price", "Buy at", "num"],
  ["total_cost", "Total cost", "num"],
  ["sell_price", "Sell at", "num"],
  ["profit", "Profit / unit", "num"],
  ["profit_percent", "Profit %", "num"],
  ["total_profit", "Total profit", "num"],
  ["tp", "Est. TP", "num"],
  ["profit_per_tp", "Profit / TP", "num"],
  ["cross_region", "Cross-region", ""],
  ["hex_distance", "Hex distance", "num"],
  ["from_location", "Buy location", ""],
  ["from_region", "Buy region", ""],
  ["to_location", "Sell location", ""],
  ["to_region", "Sell region", ""],
];

function formatDealValue(column, value) {
  if (column === "cross_region") return value ? "Yes" : "No";
  if (TEXT_COLUMNS.has(column)) return value || "-";
  if (value === null || value === undefined) return "-";
  if (column === "tier") return `T${Math.trunc(value)}`;
  if (column === "profit_percent") return `${fmtInt(value)}%`;
  return fmtInt(value);
}

export function createDealsTab() {
  let allDeals = [];
  let sortColumn = "total_profit";
  let sortReverse = true;
  let loading = false;
  let loadedOnce = false;
  let lastLoad = { entries: 0, api: "" };

  const text = h("input", { type: "text", placeholder: "any item" });
  const region = select(["Any"], "Any", { style: "min-width: 150px" });
  const type = select(["Any", "Item", "Cargo"], "Any");
  const minPct = h("input", { type: "text", style: "width: 90px" });
  const maxTp = h("input", { type: "text", style: "width: 80px" });
  const minQty = h("input", { type: "text", style: "width: 80px" });
  const minTotal = h("input", { type: "text", style: "width: 120px" });
  const filledSlots = h("input", { type: "text", value: "0", style: "width: 80px" });
  const totalSlots = h("input", { type: "text", value: "26", style: "width: 80px" });

  const applyButton = h("button", { onclick: applyFilters }, "Apply filters");
  const refreshButton = h("button.primary", { onclick: () => refresh(true) }, "Refresh from BitJita");

  for (const input of [text, minPct, maxTp, minQty, minTotal, filledSlots, totalSlots]) {
    input.addEventListener("keydown", (event) => event.key === "Enter" && applyFilters());
  }

  const summary = h("div.summary", "No deals loaded yet.");
  const status = h("div.status", "Press Refresh from BitJita to load the current deals.");
  const progress = progressBar();

  const table = DataTable(
    COLUMNS.map(([key, label, align]) => ({
      key,
      label,
      align,
      sortable: true,
      render: (deal) => (key === "rarity" ? rarityBadge(deal.rarity) : formatDealValue(key, deal[key])),
    })),
    {
      sortKey: sortColumn,
      sortDir: "desc",
      empty: "No deals to show.",
      onSort: (column) => {
        if (sortColumn === column) sortReverse = !sortReverse;
        else {
          sortColumn = column;
          // Numbers start with the largest value; text starts A-Z.
          sortReverse = !TEXT_COLUMNS.has(column);
        }
        applyFilters();
      },
      onRowDblClick: (deal) => openItemPage(deal.item_id, deal.market_type),
    },
  );

  const el = h(
    "div",
    h(
      "div.page-head",
      h("h2", "Deals"),
      h(
        "p",
        "Most profitable BitJita arbitrage deals. Est. TP is the teleport energy for one trip from the buy " +
          "location to the sell location, 1 TP per 400 hexes, rounded up. Across regions the cost also rises " +
          "with filled inventory slots (Filled slots out of Total slots: 26 = 25 backpack + 1 cargo slot).",
      ),
    ),
    h(
      "div.card",
      h(
        "div.row",
        field("Item contains", text, "grow"),
        field("Region", region),
        field("Item Type", type),
        field("Min Profit %", minPct),
        field("Max TP", maxTp),
        field("Min Qty", minQty),
        field("Min Total Profit", minTotal),
        field("Filled slots", filledSlots),
        field("Total slots", totalSlots),
        applyButton,
        refreshButton,
      ),
    ),
    summary,
    progress,
    table.el,
    status,
  );

  async function refresh(force) {
    if (loading) return;
    loading = true;
    refreshButton.disabled = true;
    progress.hidden = false;
    status.textContent = "Loading deals from BitJita...";

    try {
      const result = await window.api.getDeals(force);
      allDeals = result.deals;
      lastLoad = { entries: result.entries, api: result.api };
      loadedOnce = true;

      const regions = [
        ...new Set([
          ...allDeals.map((d) => d.from_region).filter(Boolean),
          ...allDeals.map((d) => d.to_region).filter(Boolean),
        ]),
      ].sort();
      setOptions(region, ["Any", ...regions], region.value);

      applyFilters();
      if (allDeals.length === 0) {
        status.textContent =
          `BitJita returned ${lastLoad.entries} deal entries from ${lastLoad.api || "the API"}, ` +
          "and none were profitable.";
      }
    } catch (error) {
      status.textContent = `Could not load deals: ${error.message}`;
    } finally {
      loading = false;
      refreshButton.disabled = false;
      progress.hidden = true;
    }
  }

  function applyFilters() {
    let filters;
    try {
      filters = {
        minProfitPercent: optionalNumber(minPct.value, "Min Profit %"),
        maxTp: optionalNumber(maxTp.value, "Max TP"),
        minQuantity: optionalNumber(minQty.value, "Min Qty"),
        minTotalProfit: optionalNumber(minTotal.value, "Min Total Profit"),
      };
      var filled = optionalNumber(filledSlots.value, "Filled slots");
      var total = optionalNumber(totalSlots.value, "Total slots");
    } catch (error) {
      warningDialog("Invalid filter", error.message);
      return;
    }

    filled = filled === null ? 0 : filled;
    total = total === null ? 26 : total;
    if (!(total >= 1 && filled >= 0 && filled <= total)) {
      warningDialog(
        "Invalid filter",
        "Total slots must be at least 1, and Filled slots must be between 0 and Total slots.",
      );
      return;
    }

    const rows = viewDeals(allDeals, {
      ...filters,
      filledPockets: Math.trunc(filled),
      totalPockets: Math.trunc(total),
      text: text.value,
      region: region.value === "Any" ? null : region.value,
      marketType: type.value,
      sortColumn,
      sortReverse,
    });

    table.setSort(sortColumn, sortReverse ? "desc" : "asc");
    table.setRows(rows);

    if (allDeals.length === 0) summary.textContent = "No deals available right now.";
    else if (rows.length === 0) summary.textContent = "No deals match these filters.";
    else {
      let best = rows[0];
      for (const row of rows) if ((row.total_profit || 0) > (best.total_profit || 0)) best = row;
      summary.textContent =
        `${rows.length} deal(s) shown. Most profitable: ${best.item} ` +
        `(total profit ${formatDealValue("total_profit", best.total_profit)}, ` +
        `Est. TP ${formatDealValue("tp", best.tp)}).`;
    }
    status.textContent = `Loaded ${allDeals.length} deal(s). Sorted by ${sortColumn.replace(/_/g, " ")}.`;
  }

  return {
    id: "deals",
    title: "Deals",
    el,
    // Improvement over the original: load the deals the first time the tab opens.
    onShow: () => {
      if (!loadedOnce && !loading) refresh(false);
    },
  };
}
