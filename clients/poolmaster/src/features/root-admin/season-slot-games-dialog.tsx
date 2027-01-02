import { displayString, testSlotName } from '@poolmaster/contract/display-strings';
import { zSetSeasonSlotGamesRequest } from '@poolmaster/contract/sdk/schemas';
import { FormDialog, formatDateTimeDisplay, PlainList, QueryState, ReadOnlyDetailModal, useDisplayPreferences, type DisplayPreferences } from '@/features/shared/ui';
import { getSeasonSlotGamesQueryKey, setSeasonSlotGamesMutation, type SeasonSlotGamesDto, type SportLeagueSeasonCompetitionSlotDto } from '@/lib/api';
import { readsOf } from '@/lib/api-reads';
import { apiWrite } from '@/lib/api-writes';
import { syncFindingReads } from './sync-finding-reads';
import { useSeasonSlotGamesQuery } from './use-sport-event';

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

/**
 * A Season slot's games (#2375), for a slot its provider places by confirmed games (a bowl or a
 * conference title game): the Season's feed games with no place of their own, read from the
 * provider when opened, the slot's own ticked.
 */
export function SeasonSlotGamesDialog({ onClose, slot }: {
  onClose: () => void;
  slot: Pick<SportLeagueSeasonCompetitionSlotDto, 'id' | 'name' | 'slotKind' | 'weekNumber' | 'label'>;
}) {
  const games = useSeasonSlotGamesQuery(slot.id);
  const title = displayString('page.rootAdmin.seasonSlotGamesTitle', { slot: testSlotName(slot) });
  return (
    <QueryState
      error={displayString('page.rootAdmin.seasonSlotGamesFailed')}
      loading={displayString('page.rootAdmin.seasonSlotGamesLoading')}
      query={games}
      testId="root-admin-season-slot-games"
    >
      {(read) => (read.editable && read.games.length > 0
        ? <SlotGamesForm onClose={onClose} read={read} title={title} />
        : <SlotGamesToRead onClose={onClose} read={read} title={title} />)}
    </QueryState>
  );
}

type SlotGamesProps = { onClose: () => void; read: SeasonSlotGamesDto; title: string };

/** The games the slot holds, in the feed's order. */
function gamesHeld({ games, seasonSlotId }: SeasonSlotGamesDto): SlotGame[] {
  return games.flatMap((game) => (game.seasonSlotId === seasonSlotId ? [game] : []));
}

/** The slot's games where nothing can be ticked: they are locked, or the provider lists none. */
function SlotGamesToRead({ onClose, read, title }: SlotGamesProps) {
  const preferences = useDisplayPreferences();
  return (
    <ReadOnlyDetailModal
      description={displayString(read.editable ? 'page.rootAdmin.seasonSlotGamesNone' : 'page.rootAdmin.seasonSlotGamesLocked')}
      detailContent={<PlainList items={gamesHeld(read).map((game) => gameLabel(game, read.seasonSlotId, preferences))} marker="none" testId="root-admin-season-slot-games-held" />}
      onCancel={onClose}
      onOpenChange={onClose}
      open
      size="sm"
      testId="root-admin-season-slot-games-dialog"
      title={title}
    />
  );
}

/**
 * Ticks the games the slot holds and saves them as one list: the slot keeps exactly those, and a
 * ticked game confirmed on another slot moves here. The next events sync places them.
 */
function SlotGamesForm({ onClose, read, title }: SlotGamesProps) {
  const preferences = useDisplayPreferences();
  const { games, seasonSlotId } = read;
  return (
    <FormDialog
      fields={(field) => [
        field.checks('gameIds', {
          label: displayString('page.rootAdmin.seasonSlotGamesField'),
          help: displayString('page.rootAdmin.seasonSlotGamesHelp'),
          options: games.map((game) => ({ value: game.gameId, label: gameLabel(game, seasonSlotId, preferences) })),
        }),
      ]}
      onClose={onClose}
      open
      request={(body) => ({ path: { seasonSlotId }, body })}
      schema={zSetSeasonSlotGamesRequest}
      size="lg"
      testId="root-admin-season-slot-games"
      title={title}
      values={{ gameIds: gamesHeld(read).map(({ gameId }) => gameId) }}
      write={saveGamesWrite}
    />
  );
}
