// Items: everything a player owns (inventory, storage, bank), searchable.

import {
  DataTable,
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
import { openItemPage, state } from "../context.js";

const text = (value) => String(value ?? "");

export function createItemsTab() {
  let rows = [];
  let loaded = false;
  let loading = false;
  let loadTicket = 0;

  const playerInput = h("input", { type: "text", style: "width: 240px", value: state.player.name || "" });
  const setPlayerButton = h("button", { onclick: setPlayer }, "Set Player");
  const current = h(
    "span.muted",
    state.player.id && state.player.name ? `Using: ${state.player.name}` : "Choose your BitJita player name.",
  );
  const refreshButton = h("button", { onclick: refresh }, "Refresh");
  playerInput.addEventListener("keydown", (event) => event.key === "Enter" && setPlayer());

  const search = h("input", { type: "text", placeholder: "Item, container, claim…", style: "width: 260px" });
  const storage = select(["All", "Inventory", "Storage", "Bank"], "All");
  const geo = select(["All"], "All", { style: "min-width: 200px" });
  search.addEventListener("input", render);
  storage.addEventListener("change", render);
  geo.addEventListener("change", render);

  const status = h("div.status", state.player.id ? "Ready." : "Set a player to load items.");
  const progress = progressBar();

  const table = DataTable(
    [
      { key: "item", label: "Item" },
      { key: "quantity", label: "Quantity", align: "num", render: (r) => fmtInt(r.quantity) },
      { key: "location", label: "Location", align: "ctr" },
      { key: "container", label: "Container" },
      { key: "claim", label: "Claim", render: (r) => r.claim || "-" },
      { key: "region", label: "Region", render: (r) => r.region || "-" },
      {
        key: "tier",
        label: "Tier",
        align: "ctr",
        render: (r) =>
          r.tier === null || r.tier === undefined || r.tier === "" || (r.type === "Collectible" && !r.tier)
            ? "-"
            : `T${Math.trunc(r.tier)}`,
      },
      { key: "rarity", label: "Rarity", align: "ctr", render: (r) => rarityBadge(r.rarity) },
      { key: "type", label: "Type", align: "ctr" },
      { key: "id", label: "Item ID", align: "ctr" },
    ],
    {
      empty: "No items to show.",
      onRowDblClick: (row) => {
        const type = String(row.type).toLowerCase();
        if (type === "item" || type === "cargo") openItemPage(row.id, type);
      },
    },
  );

  const el = h(
    "div",
    h(
      "div.row.center",
      h("h2", "My Items"),
      h("div.spacer"),
      refreshButton,
    ),
    h("div.card", h("div.row.center", field("Player", playerInput), setPlayerButton, current)),
    h(
      "div.card",
      h(
        "div.row",
        field("Search", search, "grow"),
        field("Storage Type", storage),
        field("Settlement / Region", geo),
      ),
    ),
    progress,
    status,
    table.el,
  );

  async function setPlayer() {
    const username = playerInput.value.trim();
    if (username.length < 2) {
      warningDialog("Player name required", "Enter at least two characters of the BitJita player name.");
      return;
    }
    setPlayerButton.disabled = true;
    status.textContent = `Searching for player ${username}...`;
    try {
      const player = await window.api.resolvePlayer(username);
      await window.api.savePlayer(player.id, player.name);
      state.player = { id: String(player.id), name: player.name };
      playerInput.value = player.name;
      current.textContent = `Using: ${player.name}`;
      await refresh();
    } catch (error) {
      status.textContent = "Could not set the player.";
      errorDialog("Player lookup", error.message);
    } finally {
      setPlayerButton.disabled = false;
    }
  }

  async function refresh() {
    if (!state.player.id) {
      status.textContent = "Set a player to load items.";
      return;
    }
    const ticket = ++loadTicket;
    loading = true;
    progress.hidden = false;
    refreshButton.disabled = true;
    status.textContent = `Loading ${state.player.name || "player"} inventory, storage and bank from BitJita...`;
    try {
      const result = await window.api.loadPlayerItems(state.player.id);
      if (ticket !== loadTicket) return;
      rows = result;
      loaded = true;
      refreshGeo();
      render();
    } catch (error) {
      if (ticket !== loadTicket) return;
      status.textContent = "Could not load items.";
      errorDialog("My Items", error.message);
    } finally {
      if (ticket === loadTicket) {
        loading = false;
        progress.hidden = true;
        refreshButton.disabled = false;
      }
    }
  }

  function refreshGeo() {
    const unique = (key) =>
      [...new Set(rows.map((r) => text(r[key]).trim()).filter(Boolean))].sort((a, b) =>
        a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0,
      );
    const values = [
      "All",
      ...unique("claim").map((name) => `Settlement: ${name}`),
      ...unique("region").map((name) => `Region: ${name}`),
    ];
    setOptions(geo, values, geo.value);
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const storageFilter = storage.value || "All";
    const geoFilter = geo.value || "All";

    const visible = rows.filter((row) => {
      if (storageFilter !== "All" && row.location !== storageFilter) return false;
      if (geoFilter.startsWith("Settlement: ")) {
        if (text(row.claim) !== geoFilter.slice("Settlement: ".length)) return false;
      } else if (geoFilter.startsWith("Region: ")) {
        if (text(row.region) !== geoFilter.slice("Region: ".length)) return false;
      }
      if (query) {
        const haystack = ["item", "location", "container", "claim", "region", "rarity", "type", "id"]
          .map((key) => text(row[key]))
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    table.setRows(visible);
    if (loaded) {
      const total = visible.reduce((sum, row) => sum + row.quantity, 0);
      status.textContent = `${visible.length} entries shown | ${fmtInt(total)} total quantity`;
    }
  }

  return {
    id: "items",
    title: "Items",
    el,
    // Load the cached player's items the first time the tab is opened.
    onShow: () => {
      if (state.player.id && !loaded && !loading) refresh();
    },
  };
}
