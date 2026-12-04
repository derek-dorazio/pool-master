import type { QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import { enumLabel, slotLabel } from '@poolmaster/shared/display-strings';
import { setSeasonSlotGames, type SeasonSlotGamesDto, type SportLeagueSeasonCompetitionSlotDto } from '@/lib/api';
import { Checkbox, Chip, FormModal, HelpTip, LinkButton, QueryState, StatusBadge, Text, formatDateTimeDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { throwApiError } from '@/lib/errors';
import { getLogger } from '@/lib/logger';
import { useInvalidatingMutation } from '@/lib/mutation-hooks';
import { QueryKeys } from '@/lib/query-keys';
import { confirmedGameIds, gameTeamsLabel, gamesChanged } from './season-slot-games-form';
import { SYNC_FINDING_SEVERITY_TONES, syncFindingTitle } from './sync-finding-labels';
import { buildLeagueOpenFindingsPath } from './sync-findings-links';
import { useSeasonSlotGamesQuery } from './use-sport-event';

const logger = getLogger().child({ feature: 'root-admin-season-slot-games' });

/**
 * A Season slot's games from the Structure tab (#2375), for a slot its provider places by confirmed
 * games (a bowl or a conference title game): the Season's feed games with no place of their own,
 * read from the provider when opened, the slot's own ticked.
 */
export function SeasonSlotGamesDialog({ onClose, slot, sportLeagueId }: { onClose: () => void; slot: SportLeagueSeasonCompetitionSlotDto; sportLeagueId: string }) {
  const games = useSeasonSlotGamesQuery(slot.id);
  return (
    <QueryState error="We could not load the slot's games from the provider." query={games} testId="root-admin-season-slot-games">
      {(data) => (
        <SeasonSlotGamesForm
          invalidates={slot.sportEventId === null ? [] : [QueryKeys.rootAdmin.manageSport.event(slot.sportEventId)]}
          onClose={onClose}
          slot={data}
          slotName={slotLabel(slot)}
          sportLeagueId={sportLeagueId}
        />
      )}
    </QueryState>
  );
}

/**
 * Ticks the games the slot holds and saves them as one list: the slot keeps exactly those, and a
 * ticked game confirmed on another slot moves here. The next events sync places them; Sync now runs
 * it at once. Once the slot's event is released its games are locked and shown read-only. The open
 * findings these games settle sit above the list, each linking to the Findings page.
 */
function SeasonSlotGamesForm({
  invalidates,
  onClose,
  slot,
  slotName,
  sportLeagueId,
}: {
  /** What else the games change: the event playing the slot, where one does. */
  invalidates: readonly QueryKey[];
  onClose: () => void;
  slot: SeasonSlotGamesDto;
  slotName: string;
  sportLeagueId: string;
}) {
  const testId = 'root-admin-season-slot-games-dialog';
  const displayPreferences = useDisplayPreferences();
  const confirmed = confirmedGameIds(slot);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(confirmed));

  const saveMutation = useInvalidatingMutation({
    mutationFn: async (gameIds: string[]) => {
      const response = await setSeasonSlotGames({ path: { seasonSlotId: slot.seasonSlotId }, body: { gameIds } });
      if (!response.data?.slot) throwApiError(response.error, 'The slot games response is missing data.');
    },
    invalidates: [QueryKeys.rootAdmin.manageSport.seasonSlotGames(slot.seasonSlotId), ...invalidates],
    onSuccess: onClose,
    onError: (error) =>
      logger.warn({ action: 'season.slot.games.set.failed', data: { seasonSlotId: slot.seasonSlotId }, err: error }, 'Confirming the slot\'s games was rejected'),
  });

  const toggle = (gameId: string) => setTicked((current) => {
    const next = new Set(current);
    if (next.has(gameId)) next.delete(gameId);
    else next.add(gameId);
    return next;
  });

  return (
    <FormModal
      canSave={slot.editable && gamesChanged(ticked, confirmed)}
      error={saveMutation.error}
      errorFallback="We could not save the slot's games."
      isPending={saveMutation.isPending}
      onCancel={onClose}
      onOpenChange={(open) => !open && onClose()}
      onSave={() => saveMutation.mutate(slot.games.filter((game) => ticked.has(game.gameId)).map((game) => game.gameId))}
      open
      pendingLabel="Saving..."
      saveLabel="Save games"
      testId={testId}
      title={(
        <span className="flex items-center gap-2">
          {`${slotName} · Games`}
          <HelpTip label="About confirming a slot's games" testId={`${testId}-help`}>
            Tick the games this slot holds, from the league&apos;s published schedule. The next events sync places exactly these and
            {' '}builds the slot&apos;s event from them; Sync now runs it at once. Proposed marks a game starting inside the slot&apos;s dates.
          </HelpTip>
        </span>
      )}
    >
      <div className="grid gap-4">
        {slot.editable ? null : (
          <Text data-testid={`${testId}-locked`} tone="muted">This slot&apos;s event has been released, so its games are locked.</Text>
        )}
        {slot.findings.length === 0 ? null : (
          <ul className="grid gap-2" data-testid={`${testId}-findings`}>
            {slot.findings.map((finding) => (
              <li className="flex flex-wrap items-center gap-2" data-testid={`${testId}-finding-${finding.id}`} key={finding.id}>
                <StatusBadge tone={SYNC_FINDING_SEVERITY_TONES[finding.severity]}>{enumLabel('ProviderSyncFindingSeverity', finding.severity)}</StatusBadge>
                <Text>{syncFindingTitle(finding)}</Text>
                <LinkButton size="sm" to={buildLeagueOpenFindingsPath(sportLeagueId, finding.severity)} variant="ghost">See in Findings</LinkButton>
              </li>
            ))}
          </ul>
        )}
        {slot.games.length === 0 ? (
          <Text data-testid={`${testId}-empty`} tone="muted">The provider lists no games without a place for this Season.</Text>
        ) : (
          <ul className="grid gap-2">
            {slot.games.map((game) => (
              <li className="flex flex-wrap items-center gap-2" key={game.gameId}>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={ticked.has(game.gameId)}
                    data-testid={`${testId}-game-${game.gameId}`}
                    disabled={!slot.editable}
                    onChange={() => toggle(game.gameId)}
                  />
                  <Text>{`${formatDateTimeDisplay(game.startsAt, displayPreferences)} · ${gameTeamsLabel(game)}`}</Text>
                </label>
                {game.proposed ? <Chip data-testid={`${testId}-game-${game.gameId}-proposed`}>Proposed</Chip> : null}
                {game.seasonSlotId !== null && game.seasonSlotId !== slot.seasonSlotId
                  ? <Chip data-testid={`${testId}-game-${game.gameId}-elsewhere`}>On another slot</Chip>
                  : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </FormModal>
  );
}
