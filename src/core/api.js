// BitJita HTTP client: JSON requests, endpoint discovery and fallback.

import {
  DEFAULT_BASE_URL,
  loadConfig,
  normalizeBaseUrl,
  updateConfig,
} from "./config.js";

export { DEFAULT_BASE_URL };
export const SITE_URL = "https://bitjita.com";

const USER_AGENT = "BitJita-Market-Assistant/4.0.0";
const REQUEST_TIMEOUT_MS = 25_000;

let baseUrl = normalizeBaseUrl(loadConfig().api_base_url) || DEFAULT_BASE_URL;
let discoveryAttempted = false;
let lockTail = Promise.resolve();

/** Re-read the saved endpoint (called once the config path is known). */
export function reloadBaseUrl() {
  baseUrl = normalizeBaseUrl(loadConfig().api_base_url) || DEFAULT_BASE_URL;
  discoveryAttempted = false;
}

export function getBaseUrl() {
  return baseUrl;
}

function withLock(fn) {
  const run = lockTail.then(fn, fn);
  lockTail = run.catch(() => {});
  return run;
}

export class HttpError extends Error {
  constructor(status, url) {
    super(`HTTP ${status} for ${url}`);
    this.name = "HttpError";
    this.status = status;
  }
}

function buildUrl(base, path, params) {
  const url = new URL(`${base.replace(/\/+$/, "")}${path}`);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url;
}

async function fetchWithTimeout(url, timeoutMs, accept) {
  return fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: accept },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function requestJson(base, path, params) {
  const url = buildUrl(base, path, params);
  const response = await fetchWithTimeout(
    url,
    REQUEST_TIMEOUT_MS,
    "application/json",
  );

  if (!response.ok) throw new HttpError(response.status, url.toString());

  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(
      "BitJita returned a non-JSON response.\n" +
        `URL: ${url}\nHTTP: ${response.status}\n` +
        `Response start: ${text.slice(0, 500)}`,
    );
  }
}

async function apiCandidateWorks(base) {
  try {
    const data = await requestJson(base, "/claims", {
      q: "Ba Sing Se",
      page: 1,
      limit: 1,
    });
    return data !== null && typeof data === "object" && "claims" in data;
  } catch {
    return false;
  }
}

/** Plausible BitJita API base URLs mentioned in HTML/JavaScript text. */
export function extractApiCandidates(text, sourceUrl) {
  if (!text) return [];

  const cleaned = text
    .replaceAll("\\/", "/")
    .replaceAll("\\u002F", "/")
    .replaceAll("\\u003A", ":");

  const found = [];
  const absolute = /https:\/\/(?:[A-Za-z0-9-]+\.)*bitjita\.com[^"'\s<>)]*/gi;

  for (const match of cleaned.match(absolute) ?? []) {
    let candidate = match.replace(/[/;,\\]+$/, "");
    for (const marker of ["/claims", "/market"]) {
      if (candidate.includes(marker)) {
        candidate = candidate.split(marker)[0];
        break;
      }
    }

    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      continue;
    }

    if (parsed.hostname.toLowerCase().startsWith("api.")) {
      found.push(`${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, ""));
    } else if (parsed.pathname.includes("/api")) {
      const apiPath = parsed.pathname.split("/api")[0] + "/api";
      found.push(`${parsed.protocol}//${parsed.host}${apiPath}`);
    }
  }

  if (/["']?\/api\/(?:claims|market)/i.test(cleaned)) {
    found.push(new URL("/api", sourceUrl).toString());
  }

  const unique = [];
  const seen = new Set();
  for (const value of found) {
    const normalized = normalizeBaseUrl(value);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      unique.push(normalized);
    }
  }
  return unique;
}

/** Known official endpoints first, then BitJita's own frontend bundles. */
export async function discoverApiBaseUrl() {
  const candidates = [];
  const add = (value) => {
    const normalized = normalizeBaseUrl(value);
    if (normalized && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  add(baseUrl);
  add(DEFAULT_BASE_URL);
  add("https://api.bitjita.com");

  for (const candidate of [...candidates]) {
    if (await apiCandidateWorks(candidate)) return candidate;
  }

  try {
    const homepage = await fetchWithTimeout(SITE_URL, 15_000, "text/html");
    if (!homepage.ok) throw new HttpError(homepage.status, SITE_URL);
    const html = await homepage.text();
    for (const candidate of extractApiCandidates(html, homepage.url)) {
      add(candidate);
    }

    const scriptUrls = [];
    for (const match of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
      const scriptUrl = new URL(match[1], homepage.url).toString();
      const host = new URL(scriptUrl).hostname.toLowerCase();
      if (
        (host === "bitjita.com" || host.endsWith(".bitjita.com")) &&
        !scriptUrls.includes(scriptUrl)
      ) {
        scriptUrls.push(scriptUrl);
      }
      if (scriptUrls.length >= 12) break;
    }

    for (const scriptUrl of scriptUrls) {
      try {
        const js = await fetchWithTimeout(scriptUrl, 12_000, "*/*");
        if (!js.ok) continue;
        for (const candidate of extractApiCandidates(await js.text(), scriptUrl)) {
          add(candidate);
        }
      } catch {
        // try the next bundle
      }
    }
  } catch {
    // fall through to testing whatever candidates we have
  }

  for (const candidate of candidates) {
    if (await apiCandidateWorks(candidate)) return candidate;
  }
  return null;
}

/** GET a BitJita API path (relative to the API base URL). */
export async function apiGet(path, params) {
  try {
    return await requestJson(baseUrl, path, params);
  } catch (firstError) {
    let result;
    let resolved = false;

    // Only one caller performs discovery; the others reuse the outcome.
    await withLock(async () => {
      try {
        result = await requestJson(baseUrl, path, params);
        resolved = true;
        return;
      } catch {
        // continue with discovery
      }

      if (!discoveryAttempted) {
        discoveryAttempted = true;
        const discovered = await discoverApiBaseUrl();
        if (discovered) {
          baseUrl = discovered;
          updateConfig({ api_base_url: baseUrl });
          result = await requestJson(baseUrl, path, params);
          resolved = true;
        }
      }
    });

    if (resolved) return result;

    throw new Error(
      "BitJita API could not be reached, and a working official API endpoint " +
        "could not be detected automatically.",
      { cause: firstError },
    );
  }
}

/** Fetch a URL on the DEFAULT endpoint, ignoring the saved one. */
export function requestDefault(path, params) {
  return requestJson(DEFAULT_BASE_URL, path, params);
}
