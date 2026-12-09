# BitJita Market Assistant (Electron)

Unofficial market helper for **BitCraft** that uses data from [BitJita](https://bitjita.com).
It is the Electron version of the Python/Tkinter app *BitJita Market Assistant v4.0.0* (original author: Aron):
same logic and same results, with a new interface and a project built to be maintained.

## Features

| Tab | What it does |
| --- | --- |
| **Shopping List** | Shopping list (including whole gear sets). Computes a *Cheapest*, *Nearest* or *Balanced* plan with the optimal route between markets, or a **Plan Buy Orders** with suggested prices (highest current buy order or 24h/7d/30d averages). |
| **Item Search** | Sell orders by item, type, region, rarity and tier, sorted by price, distance or both. Right-click → *Add to Shopping List*. |
| **Deals** | BitJita arbitrage opportunities with filters, Est. TP and filled inventory slots (cross-region TP uses 26 pockets: 25 backpack + 1 cargo). Loaded when the tab is opened. |
| **Craft** | Type an item and the number of crafts. Shows the cheapest way to get every material, from raw resources up (for example Roots and Filaments into a full Cloth). Materials are bought via buy orders (lowest ask) or instantly (cheapest first across shops); the output is sold at the list price (lowest ask) or instantly into buy orders. Items with no market (sold by travelers) use the Hex Coin price from the game data, which you can change in the table. |
| **Items** | A player's inventory, vaults and bank, with filters. |
| **Settings** | Three starting locations (Claim + region) and the Shopping List area filter. |

Shopping List extras: the list is saved between sessions, the plan shows rarity and tier, unavailable items are listed in their own panel, and the *Copy plan* button copies the plan as text.

Smart typing (Shopping List and Item Search): `t3 leather shirt`, `5x uncommon rough cloth`, `mythic hairstyle x2` — tier, rarity and quantity are recognized automatically (Item Search ignores quantity). Whole gear sets: `t3 leather set`, `t4 woven set`, `plated set`, or use the *Add a whole gear set* card: type (Leather / Woven / Metal armor), tier, and a checkbox per piece.

Shortcuts: `Shift+Tab` switches between *Shopping List* and *Item Search*. Double-clicking a row opens the item's page on BitJita.

## Run

Requirements: [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm start          # launch the app
npm test           # unit tests
npm run dist       # Windows installer + portable build in dist/ (run on Windows)
npm run pack       # unpacked folder only, to test packaging
```

Settings are stored in the app's data folder (`%APPDATA%\BitJita Market Assistant\config.json`).
On first run, the Python version's config (`%LOCALAPPDATA%\BitJita Market Assistant\config.json`:
player and starting locations) is **imported automatically**.

## Layout

```
main.js              main process: window, app:// protocol, IPC
preload.cjs          the only bridge between the UI and the main process (window.api)
src/core/            logic (runs in Node): BitJita API, Claims, market, optimizer, deals, inventory
src/shared/          pure code used by both sides: Small Hex distances, number formatting, regions, Deals filters, item-text parsing
src/renderer/        UI (HTML + ES modules, no bundler): ui.js, context.js, app.js and tabs/
test/                tests (node:test) with reference values from the Python program
build/icon.png       app icon
```

Design notes:

- All logic and network requests live in the main process; the UI only receives results over IPC
  (`contextIsolation`, `sandbox`, strict CSP, no `file://` access).
- The port is faithful: distance/TP calculation, number formatting (Python's half-even rounding), the optimizer
  (Held-Karp up to 14 stops, Cheapest/Nearest/Balanced modes), caches and API endpoint discovery. It was checked against
  the original Python code using recorded API data and ~7,400 random cases: identical results.
- The UI has no dependencies and no build step: edit a file in `src/renderer/` and restart.

## Differences from the Python version

1. **Vault / Bank**: collectibles (hairstyles, etc.) now show their own name. The Python version looked their id up
   in the item catalog and could show an unrelated item. They are shown with type `Collectible`.
2. The *Price / Travel Balance* setting was removed: the original program did not use it when optimizing.
3. *Deals* and *Items* load data automatically the first time the tab is opened.
4. The Shopping List uses two columns, and the plan can be switched (*Cheapest/Nearest/Balanced*) without recalculating.

## BitCraft 1.0 / new server update

- Craft planning uses recipes and prices from BitJita (`/items/{id}`, `/market/items/{id}`). Traveler prices come from the official [BitCraftPublic](https://github.com/clockworklabs/BitCraftPublic) static data (`src/core/travelertrades.js`, Hex Coin offers only); regenerate it after game updates.

- New region names (e.g. *Zephyra R19* is now *Veska R19*): saved starting locations are re-resolved at startup
  by region id (Rxx), their coordinates are refreshed, and if the Claim no longer exists the old coordinates are
  discarded and you are notified.
- New **Mythic** rarity in the filters. There is no default starting location anymore: choose one in *Settings*.

## License

MIT. The original code is by Aron; see `LICENSE`. This project is not affiliated with BitCraft or BitJita.
