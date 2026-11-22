// Persistent settings (config.json).
//
// The file keeps the same keys as the Python version, so settings are carried
// over when the old config is found (see `migrateLegacyConfig`).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_BASE_URL = "https://bitjita.com/api";

let configPath = null;

export function initConfig(filePath) {
  configPath = filePath;
}

/** Only HTTPS endpoints on bitjita.com (or a subdomain) are accepted. */
export function isAllowedApiUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      parsed.protocol === "https:" &&
      (host === "bitjita.com" || host.endsWith(".bitjita.com"))
    );
  } catch {
    return false;
  }
}

export function normalizeBaseUrl(url) {
  if (!url) return null;
  const clean = String(url).trim().replace(/\\\//g, "/").replace(/\/+$/, "");
  return isAllowedApiUrl(clean) ? clean : null;
}

export function loadConfig() {
  if (!configPath) return {};
  try {
    const data = JSON.parse(fs.readFileSync(configPath, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

export function saveConfig(data) {
  if (!configPath) return;
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(data, null, 2), "utf8");
  } catch {
    // Config failures must never stop the application.
  }
}

/** Merge `patch` into the stored config and return the result. */
export function updateConfig(patch) {
  const data = { ...loadConfig(), ...patch };
  saveConfig(data);
  return data;
}

function emptyLocation() {
  return { claim: "", region: "", x: "", z: "" };
}

/** Three starting locations plus the active index, as the UI expects them. */
export function getStartLocations() {
  const data = loadConfig();
  const raw = data.start_locations;

  if (!Array.isArray(raw)) {
    return {
      // No default: Claims and regions differ between game servers/versions.
      locations: [emptyLocation(), emptyLocation(), emptyLocation()],
      active: 0,
    };
  }

  const locations = raw.slice(0, 3).map((entry) => {
    const item = entry && typeof entry === "object" ? entry : {};
    return {
      claim: String(item.claim ?? "").trim(),
      region: String(item.region ?? "").trim(),
      x: String(item.x ?? "").trim(),
      z: String(item.z ?? "").trim(),
    };
  });
  while (locations.length < 3) locations.push(emptyLocation());

  let active = parseInt(data.active_start_location ?? 0, 10);
  if (Number.isNaN(active)) active = 0;
  active = Math.min(2, Math.max(0, active));

  return { locations, active };
}

export function getCachedPlayer() {
  const data = loadConfig();
  const id = data.player_entity_id;
  const name = data.player_name;
  return {
    id: id === null || id === undefined || id === "" ? null : String(id).trim(),
    name:
      name === null || name === undefined || name === ""
        ? null
        : String(name).trim(),
  };
}

/**
 * Copy the settings of the Python/Tkinter version
 * (%LOCALAPPDATA%\BitJita Market Assistant\config.json) the first time the
 * Electron app runs, so the player and starting locations are not lost.
 */
export function migrateLegacyConfig() {
  if (!configPath || fs.existsSync(configPath)) return false;

  const legacyDir = path.join(
    process.env.LOCALAPPDATA || os.homedir(),
    "BitJita Market Assistant",
  );
  const legacyFile = path.join(legacyDir, "config.json");

  try {
    const data = JSON.parse(fs.readFileSync(legacyFile, "utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) {
      saveConfig(data);
      return true;
    }
  } catch {
    // No legacy config; start fresh.
  }
  return false;
}
