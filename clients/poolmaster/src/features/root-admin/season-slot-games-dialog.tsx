import { displayString, testSlotName } from '@poolmaster/contract/display-strings';
import { zSetSeasonSlotGamesRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog, formatDateTimeDisplay, useDisplayPreferences, type DisplayPreferences } from '@/features/shared/ui';
import { getSeasonSlotGamesQueryKey, setSeasonSlotGamesMutation, type SeasonSlotGamesDto, type SportLeagueSeasonCompetitionSlotDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { syncFindingReads } from './sync-finding-reads';
import { seasonSlotGamesQueryOptions } from './use-sport-event';

const saveGamesWrite = apiWrite(setSeasonSlotGamesMutation, {
  // Every slot's games, since a ticked game may have moved here from another slot. The slot's event
  // changes only when the next sync places them.
  invalidates: () => [readsOf(getSeasonSlotGamesQueryKey), ...syncFindingReads()],
  refused: { fallback: displayString('page.rootAdmin.seasonSlotGamesNotSaved') },
  log: { feature: 'root-admin-season-slots', action: 'season.slot.games.set' },
});

type SlotGame = SeasonSlotGamesDto['games'][number];

/** A game in the list: when it starts and its teams, each by its Season team's name where it is one, with where it stands. */
function gameLabel(game: SlotGame, seasonSlotId: string, preferences: DisplayPreferences): string {
  const facts = {
    start: formatDateTimeDisplay(game.startsAt, preferences),
    teams: game.teams.map(({ feedId, name }) => name ?? feedId).join(` ${displayString('word.matchupVs')} `),
  };
  if (game.seasonSlotId !== null && game.seasonSlotId !== seasonSlotId) return displayString('page.rootAdmin.seasonSlotGameElsewhere', facts);
  return displayString(game.proposed ? 'page.rootAdmin.seasonSlotGameProposed' : 'page.rootAdmin.seasonSlotGame', facts);
}

/** The games the slot holds, in the feed's order. */
function gamesHeld({ games, seasonSlotId }: SeasonSlotGamesDto): SlotGame[] {
  return games.flatMap((game) => (game.seasonSlotId === seasonSlotId ? [game] : []));
}

/** What the games' one field offers: every game to tick, or only the slot's own where they are locked, and why there is nothing to tick. */
function gamesOffered(read: SeasonSlotGamesDto): { games: readonly SlotGame[]; locked?: string; helperText?: string } {
  const games = read.editable ? read.games : gamesHeld(read);
  const why = displayString(read.editable ? 'page.rootAdmin.seasonSlotGamesNone' : 'page.rootAdmin.seasonSlotGamesLocked');
  if (games.length === 0) return { games, helperText: why };
  return read.editable ? { games } : { games, locked: why };
}

/**
 * A Season slot's games (#2375), for a slot its provider places by confirmed games (a bowl or a
 * conference title game): the Season's feed games with no place of their own, read from the
 * provider when opened, the slot's own ticked. Saving keeps exactly the ticked games on the slot,
 * and one confirmed on another slot moves here; the next events sync places them.
 */
export function SeasonSlotGamesDialog({ onClose, slot }: {
  onClose: () => void;
  slot: Pick<SportLeagueSeasonCompetitionSlotDto, 'id' | 'name' | 'slotKind' | 'weekNumber' | 'label'>;
}) {
  const preferences = useDisplayPreferences();
  return (
    <FormDialog
      failed={displayString('page.rootAdmin.seasonSlotGamesFailed')}
      fields={(field, read) => {
        const { games, ...words } = gamesOffered(read);
        return [
          field.checks('gameIds', {
            label: displayString('page.rootAdmin.seasonSlotGamesField'),
            help: displayString('page.rootAdmin.seasonSlotGamesHelp'),
            options: games.map((game) => ({ value: game.gameId, label: gameLabel(game, slot.id, preferences) })),
            ...words,
          }),
        ];
      }}
      loading={displayString('page.rootAdmin.seasonSlotGamesLoading')}
      onClose={onClose}
      open
      reads={seasonSlotGamesQueryOptions(slot.id)}
      request={(body) => ({ path: { seasonSlotId: slot.id }, body })}
      schema={zSetSeasonSlotGamesRequest}
      size="lg"
      testId="root-admin-season-slot-games"
      title={displayString('page.rootAdmin.seasonSlotGamesTitle', { slot: testSlotName(slot) })}
      values={(read) => ({ gameIds: gamesHeld(read).map(({ gameId }) => gameId) })}
      write={saveGamesWrite}
    />
  );
}
