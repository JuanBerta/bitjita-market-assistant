// Electron main process: window, secure app:// protocol and IPC handlers.

import { app, BrowserWindow, ipcMain, net, protocol, shell } from "electron";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { reloadBaseUrl, SITE_URL } from "./src/core/api.js";
import { discoverArmorSets, discoverArmorSetPieces, marketCategories, autocompleteNames } from "./src/core/market.js";
import {
  claimAutocompleteNames,
  getClaimCatalog,
  marketRegions,
  resolveClaimByName,
} from "./src/core/claims.js";
import { dealsLastLoad, getMarketDeals } from "./src/core/deals.js";
import { calculateCraft, findItem } from "./src/core/craft.js";
import { loadPlayerItems, resolvePlayer } from "./src/core/inventory.js";
import {
  initConfig,
  loadConfig,
  migrateLegacyConfig,
  updateConfig,
  getStartLocations,
  getCachedPlayer,
} from "./src/core/config.js";
import {
  optimizeShoppingList,
  planBuyOrders,
  resolveStartLocation,
  searchSellOrders,
} from "./src/core/service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_DIR = path.join(__dirname, "src", "renderer");
const SHARED_DIR = path.join(__dirname, "src", "shared");

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let mainWindow = null;

// ---------------------------------------------------------------------------
// app:// protocol (serves the UI; no file:// access from the renderer)
// ---------------------------------------------------------------------------

function registerAppProtocol() {
  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/" || pathname === "") pathname = "/index.html";

    let root = RENDERER_DIR;
    if (pathname.startsWith("/shared/")) {
      root = SHARED_DIR;
      pathname = pathname.slice("/shared".length);
    }

    const target = path.normalize(path.join(root, pathname));
    if (target !== root && !target.startsWith(root + path.sep)) {
      return new Response("Forbidden", { status: 403 });
    }
    return net.fetch(pathToFileURL(target).toString());
  });
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

/** Handlers answer { ok, data } / { ok: false, error } so messages stay clean. */
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return { ok: true, data: await fn(event, ...args) };
    } catch (error) {
      return { ok: false, error: error?.message || String(error) };
    }
  });
}

const cancelledJobs = new Set();
const isCurrent = (jobId) => !cancelledJobs.has(jobId);

function progressSender(event, jobId) {
  return (text) => {
    if (!event.sender.isDestroyed()) event.sender.send("progress", { jobId, text });
  };
}

function isAllowedExternalUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && (parsed.hostname === "bitjita.com" || parsed.hostname.endsWith(".bitjita.com"));
  } catch {
    return false;
  }
}

function registerIpc() {
  handle("config:get", () => ({
    start: getStartLocations(),
    player: getCachedPlayer(),
    config: loadConfig(),
  }));
  handle("config:set", (_e, patch) => updateConfig(patch));
  handle("config:saveStart", (_e, locations, active) => {
    updateConfig({ start_locations: locations, active_start_location: Number(active) || 0 });
    return true;
  });
  handle("config:savePlayer", (_e, id, name) => {
    updateConfig({ player_entity_id: String(id).trim(), player_name: String(name).trim() });
    return true;
  });

  handle("market:categories", () => marketCategories());
  handle("market:regions", () => marketRegions());
  handle("market:autocomplete", (_e, query, filters) => autocompleteNames(query, filters || {}));
  handle("claims:autocomplete", (_e, query, region) => claimAutocompleteNames(query, region));
  handle("claims:resolve", (_e, name, region) => resolveClaimByName(name, region));
  handle("start:resolve", (_e, start) => resolveStartLocation(start));

  handle("search:run", async (_e, params, jobId) => {
    const result = await searchSellOrders(params, () => isCurrent(jobId));
    cancelledJobs.delete(jobId);
    return result;
  });
  handle("job:cancel", (_e, jobId) => {
    cancelledJobs.add(jobId);
    return true;
  });

  handle("deals:get", async (_e, force) => ({
    deals: await getMarketDeals(Boolean(force)),
    entries: dealsLastLoad.entries,
    api: dealsLastLoad.api,
  }));

  handle("craft:find", (_e, name) => findItem(name));
  handle("craft:calculate", (_e, params) => calculateCraft(params || {}));

  handle("armor:sets", (_e, type) => discoverArmorSets(type));
  handle("armor:pieces", (_e, prefix, tier, category) =>
    discoverArmorSetPieces(prefix, tier, category),
  );

  handle("shopping:optimize", (event, params, jobId) =>
    optimizeShoppingList(params, progressSender(event, jobId)),
  );
  handle("shopping:buyPlan", (event, rows, strategy, jobId) =>
    planBuyOrders(rows, strategy, progressSender(event, jobId)),
  );

  handle("player:resolve", (_e, username) => resolvePlayer(username));
  handle("player:items", (_e, playerId) => loadPlayerItems(playerId));

  handle("shell:open", async (_e, url) => {
    if (!isAllowedExternalUrl(url)) throw new Error("Blocked URL.");
    await shell.openExternal(url);
    return true;
  });
  handle("site:url", () => SITE_URL);
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    backgroundColor: "#16181d",
    title: "BitJita Market Assistant",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.removeMenu();

  // Diagnostics: F12 toggles the developer console; renderer errors and load
  // failures are printed to the terminal that started the app.
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "F12") {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
  mainWindow.webContents.on("console-message", (_event, level, message, line, source) => {
    if (level >= 2) console.error(`[renderer] ${message} (${source}:${line})`);
  });
  mainWindow.webContents.on("did-fail-load", (_event, code, description, url) => {
    console.error(`[renderer] failed to load ${url}: ${description} (${code})`);
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    console.error("[renderer] process gone:", details.reason);
  });

  mainWindow.loadURL("app://ui/index.html");

  // Never navigate away from the app; open BitJita links in the browser.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith("app://ui/")) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    initConfig(path.join(app.getPath("userData"), "config.json"));
    migrateLegacyConfig();
    reloadBaseUrl();

    registerAppProtocol();
    registerIpc();
    createWindow();

    // Warm the Claim catalogue so regions and autocomplete are ready.
    getClaimCatalog().catch(() => {});

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
