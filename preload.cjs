// Preload: the only bridge between the UI and the main process.
const { contextBridge, ipcRenderer } = require("electron");

async function call(channel, ...args) {
  const reply = await ipcRenderer.invoke(channel, ...args);
  if (reply && reply.ok) return reply.data;
  throw new Error(reply?.error || "Unknown error");
}

const listeners = new Set();
ipcRenderer.on("progress", (_event, payload) => {
  for (const listener of listeners) listener(payload);
});

contextBridge.exposeInMainWorld("api", {
  getConfig: () => call("config:get"),
  setConfig: (patch) => call("config:set", patch),
  saveStartLocations: (locations, active) => call("config:saveStart", locations, active),
  savePlayer: (id, name) => call("config:savePlayer", id, name),

  categories: () => call("market:categories"),
  regions: () => call("market:regions"),
  itemAutocomplete: (query, filters) => call("market:autocomplete", query, filters),
  claimAutocomplete: (query, region) => call("claims:autocomplete", query, region),
  resolveClaim: (name, region) => call("claims:resolve", name, region),

  runSearch: (params, jobId) => call("search:run", params, jobId),
  cancelJob: (jobId) => call("job:cancel", jobId),

  getDeals: (force) => call("deals:get", force),

  findCraftItem: (name) => call("craft:find", name),
  calculateCraft: (params) => call("craft:calculate", params),

  armorSets: (type) => call("armor:sets", type),
  armorPieces: (prefix, tier, category) => call("armor:pieces", prefix, tier, category),

  optimize: (params, jobId) => call("shopping:optimize", params, jobId),
  planBuyOrders: (rows, strategy, jobId) => call("shopping:buyPlan", rows, strategy, jobId),

  resolvePlayer: (username) => call("player:resolve", username),
  loadPlayerItems: (playerId) => call("player:items", playerId),

  openExternal: (url) => call("shell:open", url),
  siteUrl: () => call("site:url"),

  onProgress: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
});
