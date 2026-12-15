import { displayString } from '@poolmaster/contract/display-strings';
import { Chip } from '@/features/shared/ui';

/** The one mark for "this is yours", on every board, cup table and league home list. */
export function MineMarker() {
  return <Chip tone="active">{displayString('page.contests.mineYours')}</Chip>;
}
