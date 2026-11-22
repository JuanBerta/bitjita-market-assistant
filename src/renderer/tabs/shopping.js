// Shopping List: build a list, then plan purchases (sell orders) or buy orders.

import {
  Autocomplete,
  DataTable,
  clear,
  confirmDialog,
  contextMenu,
  errorDialog,
  field,
  fmtComma,
  fmtInt,
  pyFixed,
  formDialog,
  h,
  progressBar,
  rarityBadge,
  select,
  setOptions,
  toast,
  warningDialog,
} from "../ui.js";
import {
  StartPicker,
  bus,
  getLocationFilter,
  getStartLocation,
  newJobId,
  openItemPage,
  state,
} from "../context.js";
import { formatDistance, formatEstimatedTp, estimateTp, straightDistance } from "/shared/hex.js";
import { RARITIES, TIERS } from "/shared/constants.js";
import { parseItemQuery, parseSetQuery } from "/shared/itemquery.js";
import { interpretationHint, resolveItemName, smartFetch } from "../itementry.js";
import { regionLabel } from "/shared/region.js";

const ARMOR_TYPES = [
  { value: "Leather", label: "Leather" },
  { value: "Cloth", label: "Woven (cloth)" },
  { value: "Metal", label: "Metal armor" },
];
const armorTypeLabel = (type) => ARMOR_TYPES.find((t) => t.value === type)?.label ?? type;
const BUY_STRATEGIES = ["Highest Current Buy Price", "24h Average", "7d Average", "30d Average"];
const PLAN_OPTIONS = ["Cheapest", "Nearest", "Balanced"];
const MODES = ["Buy from Sell Orders", "Plan Buy Orders"];

/** Same key the optimizer uses to group a Claim's market. */
function locationKey(row) {
  if (row.claim_id) return `id:${row.claim_id}`;
  return `name:${String(row.claim ?? "").trim().toLowerCase()}|${String(row.region ?? "").trim().toLowerCase()}`;
}

const tierLabel = (tier) => (tier === null || tier === undefined || tier < 0 ? "-" : `T${Math.trunc(tier)}`);

/** Rarity of what is actually bought; several badges when one Claim mixes rarities (rarity "Any"). */
function rarityCell(choice) {
  const names = [];
  for (const seller of choice.sellers_breakdown) {
    const name = seller.rarity || choice.rarity;
    if (name && !names.includes(name)) names.push(name);
  }
  if (names.length === 0 && choice.rarity) names.push(choice.rarity);
  return names.length ? names.map((name) => rarityBadge(name)) : "-";
}

function planDecimal(value) {
  if (value === null || value === undefined) return "-";
  if (Number.isInteger(value)) return fmtInt(value);
  return fmtComma(value, 2).replace(/0+$/, "").replace(/\.$/, "");
}

export function createShoppingTab() {
  /** @type {{item:string, rarity:string, tier:string, qty:number}[]} */
  let rows = state.savedList
    .filter((r) => r && typeof r.item === "string" && r.item.trim())
    .map((r) => ({
      item: r.item.trim(),
      rarity: RARITIES.includes(r.rarity) ? r.rarity : "Any",
      tier: TIERS.includes(r.tier) ? r.tier : "Any",
      qty: Math.max(1, parseInt(r.qty, 10) || 1),
    }));
  let planText = "";
  let solutions = null; // { Cheapest, Nearest, Balanced }
  let solutionContext = null; // { start, filterMode, maxDistance, missingItems }
  let buyResults = null;
  let missingWarningShown = false;
  let currentJob = null;
  let busy = false;

  // ------------------------------------------------------------- left column
  const rarity = select(RARITIES, "Any");
  const tier = select(TIERS, "Any");
  const itemAc = Autocomplete({
    placeholder: "Item name, e.g. T3 leather shirt",
    fetch: smartFetch(() => ({ tier: tier.value, rarity: rarity.value })),
    // Picking a suggestion replaces the text, so keep the tier/rarity/quantity that was typed.
    onPick: (_value, typed) => applyParsed(parseItemQuery(typed)),
  });
  const itemHint = interpretationHint(itemAc.input);

  function applyParsed(parsed) {
    if (parsed.tier) tier.value = parsed.tier;
    if (parsed.rarity) rarity.value = parsed.rarity;
    if (parsed.qty) qty.value = parsed.qty;
  }
  const qty = h("input", { type: "number", min: 1, value: 1, style: "width: 80px" });

  const addButton = h("button.primary", { onclick: addItem }, "Add");
  itemAc.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.defaultPrevented) addItem();
  });

  const addCard = h(
    "div.card",
    h("h3", "Add item"),
    h(
      "div.row",
      field("Item", h("div", itemAc.el, itemHint), "grow"),
      field("Rarity", rarity),
      field("Tier", tier),
      field("Qty", qty),
      addButton,
    ),
  );

  // Equipment set
  const armorType = select(ARMOR_TYPES, "Leather");
  const setTier = select(TIERS, "Any");
  const setSelect = select([], "", { style: "min-width: 200px" });
  const setRarity = select(RARITIES, "Any");
  const setQty = h("input", { type: "number", min: 1, value: 1, style: "width: 80px" });
  const addSetButton = h("button.primary", { onclick: addSet }, "Add set");
  const piecesBox = h("div.pieces");
  const setsByType = new Map(); // type -> set definitions
  const piecesCache = new Map(); // "prefix|tier" -> piece names
  let setDefinitions = new Map(); // visible name -> definition (current type + tier filter)
  let armorTicket = 0;
  let piecesTicket = 0;
  let pieceChecks = []; // [{ name, box }]

  const setCard = h(
    "details.collapsible.card",
    { open: true },
    h("summary", "Add a whole gear set"),
    h(
      "div.body",
      h(
        "div.row",
        field("Type", armorType),
        field("Tier", setTier),
        field("Set", setSelect, "grow"),
      ),
      piecesBox,
      h("div.row", field("Rarity", setRarity), field("Sets", setQty), addSetButton),
    ),
  );
  let setsInitialised = false;
  setCard.addEventListener("toggle", () => {
    if (setCard.open && !setsInitialised) {
      setsInitialised = true;
      loadArmorSets();
    }
  });
  armorType.addEventListener("change", () => loadArmorSets());
  setTier.addEventListener("change", () => rebuildSetOptions());
  setSelect.addEventListener("change", () => loadPieces());

  // Shopping list table
  const listTable = DataTable(
    [
      { key: "item", label: "Item" },
      { key: "rarity", label: "Rarity", align: "ctr", render: (r) => (r.rarity === "Any" ? "Any" : rarityBadge(r.rarity)) },
      { key: "tier", label: "Tier", align: "ctr" },
      { key: "qty", label: "Qty", align: "num", render: (r) => fmtInt(r.qty) },
    ],
    {
      empty: "The list is empty. Add items above.",
      onContextMenu: (row, index, event) =>
        contextMenu(event, [
          { label: "Edit…", action: () => editRow(index) },
          { label: "Remove", action: () => removeRow(index) },
        ]),
      onRowDblClick: (_row, index) => editRow(index),
    },
  );

  const optimizeButton = h("button.primary", { onclick: () => runPlanner() }, "Optimize");
  const clearButton = h("button", { onclick: clearList }, "Clear");

  const left = h(
    "div.shop-left",
    h("div.card", h("h3", "Starting location"), StartPicker()),
    addCard,
    setCard,
    listTable.el,
    h("div.row.center", optimizeButton, clearButton),
  );

  // ------------------------------------------------------------ right column
  const modeSelect = select(MODES, MODES[0]);
  const strategySelect = select(BUY_STRATEGIES, BUY_STRATEGIES[0]);
  const strategyField = field("Price strategy", strategySelect);
  strategyField.hidden = true;
  const planOption = select(PLAN_OPTIONS, "Balanced");
  const planField = field("Plan option", planOption);

  const summary = h("div.summary", "");
  const missingList = h("ul");
  const missingTitle = h("summary", "");
  const missingPanel = h("details.missing", { hidden: true }, missingTitle, missingList);
  const copyButton = h("button.small", { onclick: copyPlan, disabled: true }, "Copy plan");
  const status = h("div.status", "Add items to your Shopping List, then press Optimize.");
  const progress = progressBar();

  const planTable = DataTable(
    [
      { key: "item", label: "Item", render: (c) => c.shopping_row.item },
      { key: "rarity", label: "Rarity", align: "ctr", render: (c) => rarityCell(c) },
      { key: "tier", label: "Tier", align: "ctr", render: (c) => tierLabel(c.tier) },
      { key: "qty", label: "Quantity", align: "ctr", render: (c) => c.wanted_quantity },
      { key: "total", label: "Total", align: "num", render: (c) => fmtInt(c.total_cost) },
      { key: "unit", label: "Avg. Unit", align: "num", render: (c) => fmtComma(c.avg_unit_price, 1) },
      { key: "claim", label: "Location", render: (c) => c.claim },
      { key: "region", label: "Region", render: (c) => regionLabel(c) },
      {
        key: "distance",
        label: "Distance from Start",
        align: "num",
        render: (c) =>
          c.distance_from_start === null || c.distance_from_start === undefined
            ? "-"
            : formatDistance(c.distance_from_start),
      },
      { key: "tp", label: "Est. TP", align: "num", render: (c) => formatEstimatedTp(c.distance_from_start) },
      {
        key: "sellers",
        label: "Seller(s)",
        render: (c) =>
          c.sellers_breakdown
            .map((s) => `${s.seller} x${s.qty} @${fmtInt(s.unit_price)}`)
            .join(", "),
      },
      { key: "id", label: "Item ID", render: (c) => c.item_id },
    ],
    {
      empty: "No plan yet.",
      onRowDblClick: (choice) => openItemPage(choice.item_id, "item"),
    },
  );

  const routeTable = DataTable(
    [
      { key: "stop", label: "#", align: "ctr" },
      { key: "claim", label: "Location" },
      { key: "region", label: "Region" },
      { key: "from_prev", label: "From Previous Stop", align: "num" },
      { key: "tp", label: "Est. TP", align: "num" },
      { key: "items", label: "Items to Buy Here" },
    ],
    { empty: "No route yet." },
  );

  const buyTable = DataTable(
    [
      { key: "item", label: "Item", render: (r) => r.item_name || "" },
      { key: "rarity", label: "Rarity", align: "ctr", render: (r) => rarityBadge(r.rarity) },
      { key: "tier", label: "Tier", align: "ctr", render: (r) => tierLabel(r.tier) },
      { key: "qty", label: "Quantity", align: "ctr", render: (r) => r.required_quantity || 0 },
      { key: "method", label: "Price Method", align: "ctr", render: (r) => r.pricing_strategy || "" },
      { key: "price", label: "Suggested Price", align: "num", render: (r) => planDecimal(r.suggested_unit_price) },
      { key: "total", label: "Estimated Total", align: "num", render: (r) => planDecimal(r.estimated_total_cost) },
      {
        key: "status",
        label: "Status",
        render: (r) => {
          const text = r.status || "";
          if (text === "Ready" && r.data_source) {
            return r.source_period
              ? `Ready — ${r.data_source} (${r.source_period})`
              : `Ready — ${r.data_source}`;
          }
          return text;
        },
      },
    ],
    {
      empty: "No buy order plan yet.",
      onRowDblClick: (r) => r.item_id && openItemPage(r.item_id, r.market_type),
    },
  );

  const subtabs = h("div.subtabs");
  const resultBody = h("div", { style: "display:flex; flex-direction:column; flex:1; min-height:0" });
  let activeResult = "plan";

  function renderSubtabs() {
    const buyMode = modeSelect.value === MODES[1];
    clear(subtabs);
    clear(resultBody);
    if (buyMode) {
      subtabs.append(h("button", { "aria-selected": "true", type: "button" }, "Buy Order Plan"));
      resultBody.append(buyTable.el);
      planField.hidden = true;
      return;
    }
    planField.hidden = false;
    const tabs = [
      ["plan", "Purchase Plan", planTable.el],
      ["route", "Route", routeTable.el],
    ];
    for (const [key, label] of tabs) {
      subtabs.append(
        h(
          "button",
          {
            type: "button",
            "aria-selected": String(activeResult === key),
            onclick: () => {
              activeResult = key;
              renderSubtabs();
            },
          },
          label,
        ),
      );
    }
    resultBody.append(tabs.find(([key]) => key === activeResult)[2]);
  }

  const right = h(
    "div.shop-right",
    h(
      "div.card",
      h("div.row", field("Purchase mode", modeSelect), strategyField, planField),
    ),
    summary,
    progress,
    status,
    missingPanel,
    h("div.row.center", subtabs, h("div.spacer"), copyButton),
    resultBody,
  );

  const el = h(
    "div.page",
    h(
      "div.page-head",
      h("h2", "Shopping List"),
      h(
        "p",
        "Build a list of items and let the assistant find the cheapest, nearest or most balanced " +
          "set of markets, with a route between them — or plan buy orders from market price statistics.",
      ),
    ),
    h("div.shop-layout", left, right),
  );

  renderSubtabs();
  refreshList();

  // ---------------------------------------------------------------- behaviour

  function setStatus(text) {
    status.textContent = text;
  }

  function setBusy(value) {
    busy = value;
    optimizeButton.disabled = value;
    modeSelect.disabled = value;
    strategySelect.disabled = value;
    progress.hidden = !value;
  }

  function refreshList() {
    listTable.setRows(rows.map((r) => ({ ...r })));
    // The list survives restarts.
    window.api.setConfig({ shopping_list: rows }).catch(() => {});
  }

  function showMissing(entries) {
    missingPanel.hidden = entries.length === 0;
    if (entries.length === 0) return;
    missingTitle.textContent = `${entries.length} item(s) unavailable`;
    missingList.replaceChildren(...entries.map((text) => h("li", text)));
  }

  function setPlanText(text) {
    planText = text;
    copyButton.disabled = !text;
  }

  async function copyPlan() {
    try {
      await navigator.clipboard.writeText(planText);
      toast("Plan copied to the clipboard");
    } catch {
      toast("Could not copy the plan");
    }
  }

  function appendOrIncrement(item, rarityValue, tierValue, quantity) {
    const existing = rows.find(
      (r) =>
        r.item.toLowerCase() === item.toLowerCase() &&
        r.rarity === rarityValue &&
        r.tier === tierValue,
    );
    if (existing) existing.qty = Number(existing.qty || 0) + quantity;
    else rows.push({ item, rarity: rarityValue, tier: tierValue, qty: quantity });
  }

  async function addItem() {
    if (addButton.disabled) return;
    const parsed = parseItemQuery(itemAc.value);
    if (parsed.name.length < 2) {
      warningDialog("Missing information", "Enter an item name to add to the Shopping List.");
      return;
    }

    // Typed words win over the dropdowns.
    const tierValue = parsed.tier ?? tier.value;
    const rarityValue = parsed.rarity ?? rarity.value;
    let quantity = parsed.qty ?? parseInt(qty.value, 10);
    if (!Number.isFinite(quantity) || quantity < 1) quantity = 1;

    addButton.disabled = true;
    try {
      const setRequest = parseSetQuery(parsed.name);
      if (setRequest) {
        await handleSetRequest(setRequest, parsed, tierValue, rarityValue, quantity);
        return;
      }
      const item = await resolveItemName(parsed.name, tierValue, rarityValue);
      if (item === null) return;

      appendOrIncrement(item, rarityValue, tierValue, quantity);
      refreshList();
      itemAc.value = "";
      itemHint.refresh();
      qty.value = 1;
      itemAc.focus();
    } finally {
      addButton.disabled = false;
    }
  }

  /** Load (once per type) the set families, then show those matching the tier filter. */
  async function loadArmorSets(preselect = null) {
    const type = armorType.value;
    const ticket = ++armorTicket;
    if (!setsByType.has(type)) {
      setOptions(setSelect, [], "");
      piecesBox.replaceChildren();
      setStatus(`Loading ${armorTypeLabel(type)} sets from BitJita...`);
      try {
        const sets = await window.api.armorSets(type);
        if (ticket !== armorTicket) return;
        setsByType.set(type, sets);
      } catch (error) {
        if (ticket !== armorTicket) return;
        setStatus(`Could not load ${armorTypeLabel(type)} sets.`);
        errorDialog("Set lookup failed", `Could not load ${armorTypeLabel(type)} sets from BitJita.\n\n${error.message}`);
        return;
      }
    }
    rebuildSetOptions(preselect);
  }

  function rebuildSetOptions(preselect = null) {
    const type = armorType.value;
    const wantedTier = setTier.value;
    const all = setsByType.get(type) ?? [];
    const sets = all.filter((set) => wantedTier === "Any" || set.tier === wantedTier);

    setDefinitions = new Map();
    const names = [];
    for (const set of sets) {
      let visible = set.display_name;
      if (wantedTier === "Any" || sets.some((o) => o !== set && o.display_name === set.display_name)) {
        visible = `${set.tier} · ${set.display_name}`;
      }
      setDefinitions.set(visible, set);
      names.push(visible);
    }
    const pick = preselect ? names.find((n) => setDefinitions.get(n) === preselect) : null;
    setOptions(setSelect, names, pick ?? names[0] ?? "");
    setStatus(
      names.length
        ? `${names.length} ${armorTypeLabel(type)} set${names.length === 1 ? "" : "s"} available.`
        : `No ${armorTypeLabel(type)} sets found${wantedTier === "Any" ? "" : ` for ${wantedTier}`}.`,
    );
    loadPieces();
  }

  /** Show the pieces of the selected set as checkboxes (all ticked) so some can be left out. */
  async function loadPieces() {
    const definition = setDefinitions.get(setSelect.value);
    const ticket = ++piecesTicket;
    pieceChecks = [];
    piecesBox.replaceChildren();
    addSetButton.disabled = !definition;
    if (!definition) return;

    piecesBox.replaceChildren(h("span.hint", "Checking pieces..."));
    try {
      const pieces = await fetchPieces(definition);
      if (ticket !== piecesTicket) return;
      if (!pieces.length) {
        piecesBox.replaceChildren(h("span.hint", "No pieces of this set were found on BitJita."));
        addSetButton.disabled = true;
        return;
      }
      pieceChecks = pieces.map((name) => ({
        name,
        box: h("input", { type: "checkbox", checked: true }),
      }));
      piecesBox.replaceChildren(
        ...pieceChecks.map(({ name, box }) =>
          h("label.check", box, name.slice(definition.prefix.length).trim() || name),
        ),
      );
    } catch (error) {
      if (ticket !== piecesTicket) return;
      piecesBox.replaceChildren(h("span.hint", `Could not check pieces: ${error.message}`));
    }
  }

  async function fetchPieces(definition) {
    const key = `${definition.prefix}|${definition.tier}`;
    if (!piecesCache.has(key)) {
      piecesCache.set(key, await window.api.armorPieces(definition.prefix, definition.tier, definition.category));
    }
    return piecesCache.get(key);
  }

  function addSet() {
    const definition = setDefinitions.get(setSelect.value);
    if (!definition) {
      warningDialog("Missing information", "Select an equipment set.");
      return;
    }
    const chosen = pieceChecks.filter((p) => p.box.checked).map((p) => p.name);
    if (!chosen.length) {
      warningDialog("No pieces selected", "Tick at least one piece of the set.");
      return;
    }
    const rarityValue = setRarity.value;
    const setCount = Math.max(1, parseInt(setQty.value, 10) || 1);
    addPieces(definition, chosen, rarityValue, setCount);
  }

  function addPieces(definition, pieces, rarityValue, setCount) {
    for (const piece of pieces) appendOrIncrement(piece, rarityValue, definition.tier, setCount);
    refreshList();
    toast(`Added ${setCount} × ${definition.display_name} (${pieces.length} pieces)`);
    setStatus(
      `Added ${setCount} × ${definition.display_name} (${rarityValue}): ${pieces
        .map((p) => p.slice(definition.prefix.length).trim() || p)
        .join(", ")}.`,
    );
  }

  /** "t3 leather set" typed in the item box: add directly when it is unambiguous, else open the set card. */
  async function handleSetRequest(request, parsed, tierValue, rarityValue, quantity) {
    const type = request.type ?? armorType.value;
    armorType.value = type;
    if (tierValue !== "Any") setTier.value = tierValue;
    setRarity.value = rarityValue;
    setQty.value = quantity;

    setCard.open = true;
    setsInitialised = true;
    await loadArmorSets();

    const matches = (setsByType.get(type) ?? []).filter(
      (set) =>
        (tierValue === "Any" || set.tier === tierValue) &&
        request.terms.every((term) => set.display_name.toLowerCase().includes(term)),
    );

    if (matches.length === 1) {
      const definition = matches[0];
      try {
        const pieces = await fetchPieces(definition);
        if (pieces.length) {
          addPieces(definition, pieces, rarityValue, quantity);
          itemAc.value = "";
          itemHint.refresh();
          qty.value = 1;
          return;
        }
      } catch (error) {
        errorDialog("Set lookup failed", `Could not check ${definition.display_name} on BitJita.\n\n${error.message}`);
        return;
      }
    }
    if (matches.length > 1) {
      // Show only the candidates' tier when they all share one; the user picks in the card.
      const tiers = new Set(matches.map((m) => m.tier));
      if (tierValue === "Any" && tiers.size === 1) setTier.value = [...tiers][0];
      rebuildSetOptions(matches[0]);
    }
    setStatus(
      matches.length
        ? "Several sets match: choose one in the gear set card below the item box."
        : "No gear set matched that text; pick one in the gear set card.",
    );
    setCard.scrollIntoView({ block: "nearest" });
  }

  function removeRow(index) {
    rows.splice(index, 1);
    refreshList();
  }

  async function editRow(index) {
    const row = rows[index];
    if (!row) return;

    const rSel = select(RARITIES, row.rarity);
    const tSel = select(TIERS, row.tier);
    const nameAc = Autocomplete({
      fetch: smartFetch(() => ({ tier: tSel.value, rarity: rSel.value })),
      onPick: (_value, typed) => {
        const parsed = parseItemQuery(typed);
        if (parsed.tier) tSel.value = parsed.tier;
        if (parsed.rarity) rSel.value = parsed.rarity;
        if (parsed.qty) qInput.value = parsed.qty;
      },
    });
    nameAc.value = row.item;
    const qInput = h("input", { type: "number", min: 1, value: row.qty });

    const body = h(
      "div",
      { style: "display:grid; gap:10px; min-width: 380px" },
      field("Item", nameAc.el),
      h("div.row", field("Rarity", rSel), field("Tier", tSel), field("Qty", qInput)),
    );

    const result = await formDialog("Edit item", body, () => {
      const parsed = parseItemQuery(nameAc.value);
      if (parsed.name.length < 2) throw new Error("Enter an item name.");
      const quantity = parsed.qty ?? parseInt(qInput.value, 10);
      if (!Number.isFinite(quantity) || quantity < 1) throw new Error("Quantity must be 1 or greater.");
      return { item: parsed.name, rarity: parsed.rarity ?? rSel.value, tier: parsed.tier ?? tSel.value, qty: quantity };
    });
    if (!result) return;

    rows[index] = result;
    // Merge into an identical row if editing created a duplicate.
    const duplicate = rows.findIndex(
      (r, i) =>
        i !== index &&
        r.item.toLowerCase() === result.item.toLowerCase() &&
        r.rarity === result.rarity &&
        r.tier === result.tier,
    );
    if (duplicate >= 0) {
      rows[duplicate].qty += result.qty;
      rows.splice(index, 1);
    }
    refreshList();
  }

  async function clearList() {
    if (rows.length === 0) return;
    if (!(await confirmDialog("Clear Shopping List", "Remove every item from the Shopping List?", "Clear"))) return;
    rows = [];
    refreshList();
    resetResults();
    setStatus("Shopping List cleared.");
  }

  function resetResults() {
    solutions = null;
    solutionContext = null;
    buyResults = null;
    summary.textContent = "";
    planTable.setRows([]);
    routeTable.setRows([]);
    buyTable.setRows([]);
    showMissing([]);
    setPlanText("");
  }

  async function runPlanner() {
    if (busy) return;
    if (rows.length === 0) {
      warningDialog("Shopping List", "Add at least one item before optimizing.");
      return;
    }

    const jobId = newJobId();
    currentJob = jobId;
    const buyMode = modeSelect.value === MODES[1];

    let params = null;
    if (!buyMode) {
      try {
        const start = getStartLocation();
        const { mode, maxDistance } = getLocationFilter();
        params = { rows: rows.map((r) => ({ ...r })), start, filterMode: mode, maxDistance, weight: 2.0 };
      } catch (error) {
        errorDialog("Settings error", error.message);
        return;
      }
    }

    setBusy(true);
    summary.textContent = "";
    setStatus(buyMode ? "Looking up buy-order prices..." : "Scanning markets...");

    try {
      if (buyMode) {
        const results = await window.api.planBuyOrders(
          rows.map((r) => ({ ...r })),
          strategySelect.value,
          jobId,
        );
        if (currentJob !== jobId) return;
        showBuyPlan(results);
      } else {
        const result = await window.api.optimize(params, jobId);
        if (currentJob !== jobId) return;
        solutions = result.solutions;
        solutionContext = {
          start: result.start,
          filterMode: params.filterMode,
          maxDistance: params.maxDistance,
          missingItems: result.missingItems,
        };
        showSolution();
      }
    } catch (error) {
      if (currentJob !== jobId) return;
      summary.textContent = buyMode ? "Could not create a buy order plan." : "Could not create a plan.";
      setStatus("Error / no results.");
      errorDialog(buyMode ? "Buy Order Plan" : "Shopping List", error.message);
    } finally {
      if (currentJob === jobId) setBusy(false);
    }
  }

  function showSolution() {
    if (!solutions) return;
    let label = planOption.value;
    let solution = solutions[label];
    if (!solution) {
      label = PLAN_OPTIONS.find((name) => solutions[name]);
      solution = solutions[label];
      if (label) planOption.value = label;
    }
    if (!solution) return;

    const { start, filterMode, maxDistance, missingItems } = solutionContext;

    planTable.setRows(solution.choices);

    const routeRows = [];
    let current = start;
    let totalTp = 0;
    solution.route.forEach((loc, i) => {
      const fromPrev = straightDistance(current, loc);
      const legTp = estimateTp(fromPrev);
      if (legTp !== null) totalTp += legTp;

      const key = locationKey(loc);
      const bought = solution.choices
        .filter((c) => locationKey(c) === key)
        .map((c) => `${c.shopping_row.item} x${c.wanted_quantity}`);

      routeRows.push({
        stop: i + 1,
        claim: loc.claim,
        region: regionLabel(loc),
        from_prev: formatDistance(fromPrev),
        tp: formatEstimatedTp(fromPrev),
        items: bought.join(", "),
      });
      current = loc;
    });
    routeTable.setRows(routeRows);

    const routeText =
      solution.route_distance === null || solution.route_distance === undefined
        ? "?"
        : formatDistance(solution.route_distance);

    let filterText = "Everywhere";
    if (filterMode === "region") filterText = `Only ${start.region}`;
    else if (filterMode === "distance") {
      filterText = maxDistance !== null ? `From start ≤ ${pyFixed(maxDistance, 0)}` : "Maximum distance";
    }

    const missingCount = missingItems.length;
    let text =
      `${label} plan | Item total: ${fmtInt(solution.item_total)} Hex | ` +
      `Route: ${routeText} | Est. TP: ${totalTp} | Filter: ${filterText}`;
    if (missingCount) text += ` | Missing: ${missingCount}`;
    summary.textContent = text;

    showMissing(
      missingItems.map(
        ({ row, reason }) => `${row.item} (${row.rarity}, ${row.tier}, ×${row.qty}): ${reason}`,
      ),
    );

    const lines = [text, `Start: ${start.claim}${start.region ? ` (${start.region})` : ""}`];
    routeRows.forEach((stop) => {
      lines.push(`${stop.stop}. ${stop.claim} (${stop.region}) — ${stop.from_prev} from previous, Est. TP ${stop.tp}`);
    });
    solution.route.forEach((loc, i) => {
      lines.push("", `Stop ${i + 1}: ${loc.claim}`);
      for (const c of solution.choices.filter((c) => locationKey(c) === locationKey(loc))) {
        const rarities = [...new Set(c.sellers_breakdown.map((s) => s.rarity || c.rarity).filter(Boolean))];
        lines.push(
          `  - ${c.shopping_row.item} x${c.wanted_quantity} [${rarities.join("/") || c.rarity || "?"} ${tierLabel(c.tier)}]` +
            ` — ${fmtInt(c.total_cost)} Hex`,
        );
      }
    });
    if (missingCount) lines.push("", "Unavailable:", ...missingItems.map(({ row, reason }) => `  - ${row.item}: ${reason}`));
    setPlanText(lines.join("\n"));

    if (missingCount) {
      setStatus(
        `Partial plan ready: ${solution.choices.length} item(s) found, ${missingCount} item(s) unavailable, ` +
          `${solution.route.length} market stop(s).`,
      );
      if (!missingWarningShown) {
        missingWarningShown = true;
        const details = missingItems
          .map(({ row, reason }) => `• ${row.item} (${row.rarity}, ${row.tier}, quantity ${row.qty}): ${reason}`)
          .join("\n");
        warningDialog(
          "Shopping List - Partial Plan",
          "A plan was created for the available items.\n\nThe following items could not be included:\n\n" + details,
        );
      }
    } else {
      setStatus(
        `Done. Plan ready: ${solution.choices.length} item(s), ${solution.route.length} market stop(s). ` +
          "You can view alternatives from the Plan option menu.",
      );
    }
  }

  function showBuyPlan(results) {
    solutions = null;
    solutionContext = null;
    buyResults = results;
    buyTable.setRows(results);
    planTable.setRows([]);
    routeTable.setRows([]);

    let total = 0;
    let ready = 0;
    for (const r of results) {
      if (r.estimated_total_cost !== null && r.estimated_total_cost !== undefined) {
        total += r.estimated_total_cost;
        ready += 1;
      }
    }
    const missing = results.length - ready;
    let text = `Buy Order Plan | ${strategySelect.value} | Estimated total: ${planDecimal(total)} Hex | Ready: ${ready}`;
    if (missing) text += ` | No data: ${missing}`;
    summary.textContent = text;
    showMissing(
      results
        .filter((r) => r.estimated_total_cost === null || r.estimated_total_cost === undefined)
        .map((r) => `${r.item_name} (×${r.required_quantity}): ${r.status}`),
    );
    setPlanText(
      [
        text,
        "",
        ...results.map(
          (r) =>
            `- ${r.item_name} x${r.required_quantity}` +
            (r.estimated_total_cost === null || r.estimated_total_cost === undefined
              ? ` — ${r.status}`
              : ` [${r.rarity || "?"} ${tierLabel(r.tier)}] @ ${planDecimal(r.suggested_unit_price)} = ${planDecimal(r.estimated_total_cost)} Hex`),
        ),
      ].join("\n"),
    );
    setStatus(`Buy order plan ready: ${ready}/${results.length} item(s) have pricing data.`);
  }

  // Re-run automatically like the original when the mode / strategy changes.
  modeSelect.addEventListener("change", () => {
    const buyMode = modeSelect.value === MODES[1];
    strategyField.hidden = !buyMode;
    renderSubtabs();
    if (rows.length) setTimeout(runPlanner, 20);
  });
  strategySelect.addEventListener("change", () => {
    if (modeSelect.value === MODES[1] && rows.length) setTimeout(runPlanner, 20);
  });
  planOption.addEventListener("change", showSolution);

  bus.on("start", () => {
    if (rows.length && solutions && !busy && modeSelect.value === MODES[0]) setTimeout(runPlanner, 20);
  });
  bus.on("shopping:add", ({ item, rarity: r, tier: t, qty: q }) => {
    appendOrIncrement(item, r || "Any", t || "Any", q || 1);
    refreshList();
    setStatus(`Added ${item || "item"} to the Shopping List.`);
    toast(`Added ${item} to the Shopping List`);
  });

  window.api.onProgress(({ jobId, text }) => {
    if (jobId === currentJob && busy) setStatus(text);
  });

  return { id: "shopping", title: "Shopping List", el };
}
