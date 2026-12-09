// Craft: cheapest way to get every material of a craft, and what the output sells for.

import { Autocomplete, errorDialog, fmtInt, h, rarityBadge, select, toast } from "../ui.js";
import { openItemPage } from "../context.js";

const SOURCE_LABEL = {
  instant: "Buy instantly",
  orders: "Buy via orders",
  traveler: "Traveler",
  craft: "Craft",
  missing: "Not available",
};

function money(value) {
  return value === null || value === undefined ? "-" : fmtInt(value);
}

/** Flatten the plan tree into table rows, each with its indentation depth. */
function flatten(nodes, depth = 0, out = []) {
  for (const node of nodes) {
    out.push({ node, depth });
    flatten(node.children || [], depth + 1, out);
  }
  return out;
}

export function createCraftTab() {
  const api = window.api;
  let travelerPrices = {};
  let settings = {};
  let lastPlan = null;
  let lastRequest = null;

  const itemInput = Autocomplete({
    placeholder: "e.g. Exquisite Cloth",
    fetch: (text) => api.itemAutocomplete(text, {}),
    onPick: (value) => {
      itemInput.value = value;
      calculate();
    },
  });
  itemInput.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") calculate();
  });

  const crafts = h("input", { type: "text", value: "1", style: "width: 90px" });
  const materialMode = select(
    [
      { value: "orders", label: "Via buy orders (lowest ask)" },
      { value: "instant", label: "Instantly (cheapest first, across shops)" },
    ],
    "orders",
    { style: "min-width: 260px", onchange: () => recalcIfShown() },
  );
  const sellMode = select(
    [
      { value: "ask", label: "List at ask" },
      { value: "instant", label: "Instantly (into buy orders)" },
    ],
    "ask",
    { style: "min-width: 220px", onchange: () => recalcIfShown() },
  );
  crafts.addEventListener("keydown", (event) => {
    if (event.key === "Enter") calculate();
  });
  const calcButton = h("button.primary", { onclick: calculate }, "Calculate");
  const copyButton = h("button", { onclick: copySummary, disabled: true }, "Copy summary");

  const status = h("p.status");
  const summary = h("div.craft-summary");
  const missingNote = h("p.status");
  const tableBody = h("tbody");
  const table = h(
    "table.data",
    h(
      "thead",
      h(
        "tr",
        h("th", "Material"),
        h("th.num", "Needed"),
        h("th", "Source"),
        h("th.num", "Unit cost"),
        h("th.num", "Cost"),
        h("th", "Where to buy"),
      ),
    ),
    tableBody,
  );

  const el = h(
    "section.craft-tab",
    h("h2", "Craft"),
    h(
      "p.status",
      "Shows the cheapest way to get every material, from raw resources up. " +
        "Travelers sell some items for Hex Coin; their prices come from the game data. " +
        "Double-click a material to open it on BitJita.",
    ),
    h(
      "div.toolbar",
      h("label", "Item"),
      itemInput.el,
      h("label", "Crafts"),
      crafts,
      h("label", "Materials"),
      materialMode,
      h("label", "Output"),
      sellMode,
      calcButton,
      copyButton,
    ),
    status,
    summary,
    missingNote,
    h("div.table-wrap", table),
  );

  function recalcIfShown() {
    if (lastRequest) calculate();
  }

  function renderSummary(plan) {
    summary.replaceChildren();
    const card = (label, value, extra) =>
      h("div.stat", h("div.stat-label", label), h("div.stat-value", value), extra ? h("div.stat-sub", extra) : null);
    const outputLabel = plan.sellMode === "instant" ? "Output value (instant)" : "Output value (list at ask)";
    const outputExtra =
      plan.sellMode === "instant" && !plan.sell.instant.complete
        ? `Only ${fmtInt(plan.sell.instant.filled)} of ${fmtInt(plan.outputItems)} fit the buy orders`
        : `${fmtInt(plan.outputItems)} item(s)`;
    summary.append(
      card("Materials cost", money(plan.materialsCost), plan.recipe),
      card(outputLabel, money(plan.sell.value), outputExtra),
      card("Net profit", money(plan.net), plan.net === null ? "Some materials have no price" : ""),
    );
  }

  function renderTable(plan) {
    tableBody.replaceChildren();
    for (const { node, depth } of flatten(plan.materials)) {
      const isLeaf = (node.children || []).length === 0;
      // Materials with no market (or no price) take a traveler price typed by the user.
      const needsPrice = isLeaf && (node.source === "missing" || node.noMarket);
      const priceInput = needsPrice
        ? h("input", {
            type: "text",
            placeholder: "Hex Coin each",
            style: "width: 120px",
            value: travelerPrices[node.id] ?? "",
            onchange: (event) => saveTravelerPrice(node.id, event.target.value),
          })
        : null;
      const sourceText = SOURCE_LABEL[node.source] || node.source;
      const where = node.where
        ? [node.where.claim, node.where.region && node.where.region !== "traveler" ? node.where.region : ""]
            .filter(Boolean)
            .join(", ")
        : "";
      const needed = node.items;
      const unit = node.cost === null || !needed ? null : node.cost / needed;
      const nameCell = h(
        "td",
        { style: `padding-left: ${12 + depth * 22}px` },
        h("span", node.name),
        " ",
        node.tier ? h("span.muted", `T${node.tier}`) : null,
        " ",
        rarityBadge(node.rarity),
      );
      const row = h(
        "tr",
        {
          title: "Double-click to open on BitJita",
          ondblclick: () => openItemPage(node.id, node.type),
        },
        nameCell,
        h("td.num", fmtInt(needed)),
        h("td", sourceText + (node.recipe ? ` (${node.recipe})` : "")),
        h("td.num", money(unit)),
        h("td.num", money(node.cost)),
        h("td", priceInput ? h("div", priceInput) : where || "-"),
      );
      tableBody.append(row);
    }
  }

  function summaryText(plan) {
    const lines = [
      `${plan.item.name}${plan.item.tier ? ` (T${plan.item.tier})` : ""}: ${fmtInt(plan.crafts)} craft(s) = ${fmtInt(plan.outputItems)} item(s)`,
      `Recipe: ${plan.recipe}`,
      `Materials cost: ${money(plan.materialsCost)}`,
      `Output value (${plan.sellMode === "instant" ? "instant" : "list at ask"}): ${money(plan.sell.value)}`,
      `Net profit: ${money(plan.net)}`,
      "",
      "Materials:",
    ];
    for (const { node, depth } of flatten(plan.materials)) {
      const where = node.where ? ` @ ${node.where.claim}` : "";
      lines.push(`${"  ".repeat(depth)}- ${node.name} x${fmtInt(node.items)}: ${SOURCE_LABEL[node.source] || node.source}, ${money(node.cost)}${where}`);
    }
    if (plan.missing.length) lines.push("", `No price for: ${plan.missing.join(", ")}`);
    return lines.join("\n");
  }

  async function copySummary() {
    if (!lastPlan) return;
    try {
      await navigator.clipboard.writeText(summaryText(lastPlan));
      toast("Summary copied to the clipboard");
    } catch {
      errorDialog("Copy summary", "The summary could not be copied.");
    }
  }

  async function saveTravelerPrice(id, text) {
    const trimmed = String(text).trim();
    if (trimmed === "") delete travelerPrices[id];
    else {
      const value = Number(trimmed);
      if (!Number.isFinite(value) || value < 0) {
        errorDialog("Traveler price", "Enter a number of Hex Coin, for example 10.");
        return;
      }
      travelerPrices[id] = value;
    }
    try {
      await api.setConfig({ craft_traveler_prices: travelerPrices });
    } catch {
      // A failed save must not block the calculation.
    }
    recalcIfShown();
  }

  async function saveSettings(name) {
    settings = { item: name, crafts: crafts.value, mode: materialMode.value, sellMode: sellMode.value };
    try {
      await api.setConfig({ craft_settings: settings });
    } catch {
      // Remembering settings is a convenience only.
    }
  }

  async function calculate() {
    const name = itemInput.value.trim();
    const count = Math.trunc(Number(crafts.value));
    if (!name) return errorDialog("Craft", "Type an item name and pick it from the list.");
    if (!Number.isFinite(count) || count < 1) return errorDialog("Craft", "Crafts must be a whole number of at least 1.");

    status.textContent = "Looking up recipes and prices…";
    calcButton.disabled = true;
    try {
      const found = await api.findCraftItem(name);
      if (!found) throw new Error(`No item called "${name}" was found in BitJita.`);
      lastRequest = { itemId: found.id, crafts: count, mode: materialMode.value, sellMode: sellMode.value };
      const plan = await api.calculateCraft(lastRequest);
      lastPlan = plan;
      renderSummary(plan);
      renderTable(plan);
      copyButton.disabled = false;
      missingNote.textContent = plan.missing.length
        ? `No price found for: ${plan.missing.join(", ")}. Enter a traveler price in the table, or the item is not sold in the market at this quantity.`
        : "";
      status.replaceChildren(
        `${plan.item.name} `,
        plan.item.tier ? h("span.muted", `T${plan.item.tier} `) : "",
        rarityBadge(plan.item.rarity),
        ` · ${fmtInt(count)} craft(s) = ${fmtInt(plan.outputItems)} item(s), via ${plan.recipe}.`,
      );
      saveSettings(name);
    } catch (error) {
      status.textContent = "";
      summary.replaceChildren();
      tableBody.replaceChildren();
      missingNote.textContent = "";
      lastPlan = null;
      copyButton.disabled = true;
      errorDialog("Craft", error.message);
    } finally {
      calcButton.disabled = false;
    }
  }

  /** Restore the saved prices and last-used settings (no calculation on startup). */
  async function loadSettings() {
    try {
      const data = await api.getConfig();
      travelerPrices = { ...(data?.config?.craft_traveler_prices || {}) };
      settings = data?.config?.craft_settings || {};
      if (settings.item) itemInput.value = settings.item;
      if (settings.crafts) crafts.value = settings.crafts;
      if (settings.mode) materialMode.value = settings.mode;
      if (settings.sellMode) sellMode.value = settings.sellMode;
    } catch {
      travelerPrices = {};
    }
  }

  let loaded = false;
  return {
    id: "craft",
    title: "Craft",
    el,
    onShow: () => {
      if (!loaded) {
        loaded = true;
        loadSettings();
      }
    },
    focus: () => itemInput.focus(),
  };
}
