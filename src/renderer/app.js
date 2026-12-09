// Entry point: tabs, keyboard shortcut and start-up data.

import { errorDialog } from "./ui.js";
import { loadInitialData } from "./context.js";
import { createShoppingTab } from "./tabs/shopping.js";
import { createSearchTab } from "./tabs/search.js";
import { createDealsTab } from "./tabs/deals.js";
import { createCraftTab } from "./tabs/craft.js";
import { createItemsTab } from "./tabs/items.js";
import { createSettingsTab } from "./tabs/settings.js";
import { createAboutTab } from "./tabs/about.js";

async function main() {
  try {
    await loadInitialData();
  } catch (error) {
    errorDialog("Start-up", `Could not read the saved settings.\n\n${error.message}`);
  }

  const tabs = [
    createShoppingTab(),
    createSearchTab(),
    createDealsTab(),
    createCraftTab(),
    createItemsTab(),
    createSettingsTab(),
    createAboutTab(),
  ];

  const nav = document.getElementById("tabs");
  const panels = document.getElementById("panels");
  const buttons = new Map();

  for (const tab of tabs) {
    tab.el.classList.add("panel");
    tab.el.id = `panel-${tab.id}`;
    tab.el.setAttribute("role", "tabpanel");
    panels.append(tab.el);

    const button = document.createElement("button");
    button.className = "tab";
    button.type = "button";
    button.role = "tab";
    button.textContent = tab.title;
    button.addEventListener("click", () => show(tab.id));
    nav.append(button);
    buttons.set(tab.id, button);
  }

  let current = null;
  function show(id) {
    current = id;
    for (const tab of tabs) {
      const active = tab.id === id;
      tab.el.classList.toggle("active", active);
      buttons.get(tab.id).setAttribute("aria-selected", String(active));
    }
    tabs.find((tab) => tab.id === id)?.onShow?.();
  }

  // Shift+Tab toggles Shopping List <-> Item Search, as in the original.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Tab" || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    if (document.getElementById("dialog").open) return;
    if (current !== "shopping" && current !== "search") return;
    event.preventDefault();
    const next = current === "shopping" ? "search" : "shopping";
    show(next);
    tabs.find((tab) => tab.id === next)?.focus?.();
  });

  show("shopping");
}

main();
