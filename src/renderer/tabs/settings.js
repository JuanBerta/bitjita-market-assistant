// Settings: three starting locations and the Shopping List area filter.

import { Autocomplete, field, h, select, setOptions, toast } from "../ui.js";
import { bus, saveStart, setActiveStart, state } from "../context.js";
import { regionLabel } from "/shared/region.js";

const claimName = (label) => String(label ?? "").split(" — ")[0].trim();

export function createSettingsTab() {
  const rowsUi = [0, 1, 2].map(buildRow);

  const mode = (value, label) =>
    h(
      "label",
      h("input", {
        type: "radio",
        name: "area-filter",
        value,
        checked: state.areaFilter.mode === value,
        onchange: () => {
          state.areaFilter.mode = value;
        },
      }),
      label,
    );

  const maxDistance = h("input", {
    type: "text",
    value: state.areaFilter.maxDistance,
    style: "width: 110px",
    oninput: () => {
      state.areaFilter.maxDistance = maxDistance.value;
    },
  });

  const grid = h(
    "div.start-grid",
    h("div.head", ""),
    h("div.head", "Claim"),
    h("div.head", "Region"),
    ...rowsUi.flatMap((ui, i) => [ui.radio, ui.claim.el, ui.region]),
  );

  const el = h(
    "div",
    h(
      "div.page-head",
      h("h2", "Settings"),
      h(
        "p",
        "Starting locations are used to measure distance and Est. TP. Pick the active one on the Shopping " +
          "List or Item Search tab. Search and select a Claim from the dropdown: Region and claim position " +
          "are loaded automatically from BitJita. BitJita coordinates are normalized to the in-game Small Hex " +
          "scale before distance calculations.",
      ),
    ),
    h("div.card", h("h3", "Starting locations"), grid),
    h(
      "div.card",
      h("h3", "Shopping List area filter"),
      h(
        "div.row.center",
        h("div.radio-row", mode("anywhere", "Search everywhere"), mode("region", "Current region only"), mode("distance", "Within maximum distance")),
        maxDistance,
      ),
      h("p.muted", "Maximum distance is the straight-line distance from the selected starting location."),
    ),
  );

  function buildRow(index) {
    const loc = () => state.start.locations[index];

    const radio = h("input", {
      type: "radio",
      name: "settings-active-start",
      checked: state.start.active === index,
      title: "Use as active starting location",
      onchange: () => setActiveStart(index),
    });

    const regionSelect = select([], "", { "aria-label": `Region ${index + 1}` });

    const claim = Autocomplete({
      placeholder: `Starting location ${index + 1}`,
      minChars: 0,
      fetch: (q) => window.api.claimAutocomplete(q, loc().region || ""),
      onPick: (label) => pickClaim(label),
    });
    claim.value = loc().claim || "";

    async function pickClaim(label) {
      const name = claimName(label);
      claim.value = name;
      try {
        const resolved = await window.api.resolveClaim(name, loc().region || label.split(" — ")[1] || null);
        if (resolved) {
          const regionText = regionLabel({ region: resolved.region, region_id: resolved.region_id });
          state.start.locations[index] = {
            claim: resolved.claim || name,
            region: regionText,
            x: resolved.x === null || resolved.x === undefined ? "" : String(resolved.x),
            z: resolved.z === null || resolved.z === undefined ? "" : String(resolved.z),
          };
          claim.value = state.start.locations[index].claim;
          fillRegions();
        } else {
          state.start.locations[index] = { ...loc(), claim: name, x: "", z: "" };
        }
      } catch {
        state.start.locations[index] = { ...loc(), claim: name };
      }
      await commit();
    }

    // Free typing without picking: keep the text, look it up when leaving the field.
    claim.input.addEventListener("change", async () => {
      const name = claimName(claim.value);
      if (name === (loc().claim || "")) return;
      if (!name) {
        state.start.locations[index] = { ...loc(), claim: "", x: "", z: "" };
        return commit();
      }
      pickClaim(name);
    });

    regionSelect.addEventListener("change", async () => {
      // A Claim from the previous region may not exist in the new one.
      state.start.locations[index] = { claim: "", region: regionSelect.value, x: "", z: "" };
      claim.value = "";
      await commit();
    });

    function fillRegions() {
      const current = loc().region || "";
      const options = [...state.regions];
      if (current && !options.includes(current)) options.unshift(current);
      setOptions(regionSelect, ["", ...options].map((value) => ({ value, label: value || "—" })), current);
    }

    fillRegions();
    bus.on("regions", fillRegions);
    bus.on("start", () => {
      radio.checked = state.start.active === index;
    });
    bus.on("start:edited", () => {
      claim.value = loc().claim || "";
      fillRegions();
    });

    return { radio, claim, region: regionSelect };
  }

  async function commit() {
    try {
      await saveStart();
      bus.emit("start:edited");
      toast("Starting locations saved");
    } catch {
      toast("Could not save the starting locations");
    }
  }

  return { id: "settings", title: "Settings", el };
}
