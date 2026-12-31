/** The space inside a tile, for `Tile`, `PanelCard` and `LinkTile` alike. */
export const TILE_PADDING = {
  none: "p-0",
  sm: "p-4",
  // Phones get less padding: cards nest, and every level would otherwise take 48px of a
  // 390px screen.
  md: "p-4 sm:p-6",
  lg: "p-5 sm:p-8",
} as const;

export type TilePadding = keyof typeof TILE_PADDING;
