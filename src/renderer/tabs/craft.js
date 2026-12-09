// Craft: cheapest way to get every material of a craft, and what the output sells for.

import { Autocomplete, errorDialog, fmtInt, h, select, toast } from "../ui.js";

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
    { style: "min-width: 260px" },
  );
  const sellMode = select(
    [
      { value: "ask", label: "List at ask" },
      { value: "instant", label: "Instantly (into buy orders)" },
    ],
    "ask",
    { style: "min-width: 220px" },
  );
  const calcButton = h("button.primary", { onclick: calculate }, "Calculate");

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
        "Travelers sell some items for Hex Coin; their prices come from the game data.",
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
    ),
    status,
    summary,
    missingNote,
    h("div.table-wrap", table),
  );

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
      tableBody.append(
        h(
          "tr",
          h("td", { style: `padding-left: ${12 + depth * 22}px` }, node.name),
          h("td.num", fmtInt(needed)),
          h("td", sourceText + (node.recipe ? ` (${node.recipe})` : "")),
          h("td.num", money(unit)),
          h("td.num", money(node.cost)),
          h("td", priceInput ? h("div", priceInput) : where || "-"),
        ),
      );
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
    if (lastRequest) calculate();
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
      renderSummary(plan);
      renderTable(plan);
      const missing = plan.missing.length
        ? `No price found for: ${plan.missing.join(", ")}. Enter a traveler price in the table, or the item is not sold in the market at this quantity.`
        : "";
      missingNote.textContent = missing;
      status.textContent = `${plan.item.name}: ${fmtInt(count)} craft(s) = ${fmtInt(plan.outputItems)} item(s), via ${plan.recipe}.`;
    } catch (error) {
      status.textContent = "";
      summary.replaceChildren();
      tableBody.replaceChildren();
      missingNote.textContent = "";
      errorDialog("Craft", error.message);
    } finally {
      calcButton.disabled = false;
    }
  }

  async function loadPrices() {
    try {
      const data = await api.getConfig();
      travelerPrices = { ...(data?.config?.craft_traveler_prices || {}) };
    } catch {
      travelerPrices = {};
    }
  }

  return {
    id: "craft",
    title: "Craft",
    el,
    onShow: () => {
      loadPrices();
    },
    focus: () => itemInput.focus(),
  };
}
