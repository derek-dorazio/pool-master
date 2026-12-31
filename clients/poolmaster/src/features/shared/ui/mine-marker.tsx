import { displayString } from "@poolmaster/contract/display-strings";
import { Chip } from "./status-badge";

/**
 * The one mark for "this is yours", on every board, cup table and league home list.
 *
 * Use it for: a tile, card or line that is the viewer's own, beside its name.
 *
 * Do not use it for: a row of a `DataGrid`, whose `name` column draws it from `isMine`.
 */
export function MineMarker() {
  return <Chip tone="active">{displayString("page.shared.mineYours")}</Chip>;
}
