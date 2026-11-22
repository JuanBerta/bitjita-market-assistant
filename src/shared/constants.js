// Game constants shared by the main process and the UI.
// Rarities and tiers follow BitCraft 1.0 (Mythic was added; "Default" is only used by cosmetics).

export const RARITIES = ["Any", "Common", "Uncommon", "Rare", "Epic", "Legendary", "Mythic"];
export const TIERS = ["Any", ...Array.from({ length: 10 }, (_, i) => `T${i + 1}`)];
