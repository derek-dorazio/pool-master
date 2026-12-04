import { slotLabel } from '@poolmaster/shared/display-strings';
import { ProviderSyncKind, TierSetKind } from '@poolmaster/shared/domain';
import { useMemo, useState } from 'react';
import { Button, FormField, PageTabs, QueryState, refetchFailed, Select, Tabs, TabsContent } from '@/features/shared/ui';
import type { SportEventDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { EventFieldAddParticipantsModal } from './event-field-add-participants-modal';
import { EventFieldGridCard } from './event-field-grid-card';
import { EventPlayerFieldCard } from './event-player-field-card';
import { useEventPage } from './event-page-context';
import { EventSyncsCard } from './event-syncs-card';
import { PriceAssignAction } from './price-assign-action';
import { TierAutoAssignActions } from './tier-auto-assign-actions';
import { useSportEventFieldQuery, useSportEventPlayerFieldQuery, useSportEventSlotFieldQuery, useSportEventSlotTiersQuery } from './use-sport-event';

type TierSet = SportEventDto['tierSets'][number];

/**
 * The Event page's Field tab (#1890): the event's field sync, then its field grid. Each slot a
 * tiered or budget contest can start at holds a tier set of its own (#2044); with more than one,
 * a slot selector picks the set the grid shows, from the tier-set slot first. Until a set is
 * locked the Field section offers automatic tiers and prices for it; the tools that build a field
 * by hand show only where no sync runs (rules/ux-rules.md §12 item 16). An event whose field has
 * player rows (#2025) splits the section into Teams and Players. Each slot a Clutch Card can start
 * at holds a player set too (#2054): the Players view shows each player's tier in one of them,
 * with a selector of its own when there is more than one. A player set is built from ratings and
 * is never edited by hand, so it offers no tools.
 */
export function EventFieldTab() {
  const { event, isSynced, overview } = useEventPage();
  const [addOpen, setAddOpen] = useState(false);
  const [chosenSlotId, setChosenSlotId] = useState<string | null>(null);
  const [chosenPlayerSlotId, setChosenPlayerSlotId] = useState<string | null>(null);
  // Held here, so a read again for another slot's player tiers keeps the Players view open.
  const [fieldView, setFieldView] = useState('teams');
  const teamSets = event.tierSets.filter((set) => set.setKind === TierSetKind.FIELD);
  const playerSets = event.tierSets.filter((set) => set.setKind === TierSetKind.PLAYER);
  // The API lists the sets in play order, so with no slot chosen each view opens on its first slot's set.
  const tierSet: TierSet | undefined = teamSets.find((set) => set.seasonSlotId === chosenSlotId) ?? teamSets.at(0);
  const playerSet: TierSet | undefined = playerSets.find((set) => set.seasonSlotId === chosenPlayerSlotId) ?? playerSets.at(0);
  const seasonSlotId = tierSet?.seasonSlotId ?? '';
  // An event the sync has not placed in a slot yet has a field but no set: its field is read alone.
  const slotFieldQuery = useSportEventSlotFieldQuery(event.id, seasonSlotId);
  const eventFieldQuery = useSportEventFieldQuery(tierSet === undefined ? event.id : '');
  const fieldQuery = tierSet === undefined ? eventFieldQuery : slotFieldQuery;
  const tiersQuery = useSportEventSlotTiersQuery(event.id, seasonSlotId);
  const playersQuery = useSportEventPlayerFieldQuery(event.id, playerSet?.seasonSlotId ?? '');
  const entries = useMemo(() => fieldQuery.data ?? [], [fieldQuery.data]);
  const existingParticipantIds = useMemo(() => new Set(entries.map((entry) => entry.participantId)), [entries]);
  const open = tierSet !== undefined && !tierSet.tiersLocked;
  const tiers = tierSet === undefined ? [] : tiersQuery.data;
  const failedQuery = [fieldQuery, playersQuery, ...(tierSet === undefined ? [] : [tiersQuery])].find((query) => query.isError);
  const loaded = {
    data: fieldQuery.data && tiers && playersQuery.data ? { field: fieldQuery.data, tiers, players: playersQuery.data } : undefined,
    isError: failedQuery !== undefined,
    refetch: refetchFailed(fieldQuery, tiersQuery, playersQuery),
  };

  const actions = (
    <span className="flex flex-wrap justify-end gap-2">
      {open ? (
        <>
          <TierAutoAssignActions disabled={entries.length === 0} eventId={event.id} field={entries} overview={overview} seasonSlotId={seasonSlotId} />
          <PriceAssignAction
            current={tierSet.pricing}
            disabled={entries.length === 0}
            eventId={event.id}
            field={entries}
            overview={overview}
            seasonSlotId={seasonSlotId}
            sportLeagueId={event.sportLeagueId}
          />
        </>
      ) : null}
      {isSynced ? null : (
        <Button data-testid="root-admin-event-field-add" onClick={() => setAddOpen(true)} size="sm">
          Add more participants
        </Button>
      )}
    </span>
  );

  return (
    <div className="space-y-6" data-testid="root-admin-event-field-tab">
      <EventSyncsCard event={event} kind={ProviderSyncKind.FIELD} overview={overview} />

      {teamSets.length > 1 ? (
        <FormField help="Each slot a tiered or budget contest can start at has its own tiers and prices." label="Tiers and prices for">
          <Select data-testid="root-admin-event-field-slot" onChange={(change) => setChosenSlotId(change.target.value)} value={seasonSlotId}>
            {teamSets.map((set) => (
              <option key={set.seasonSlotId} value={set.seasonSlotId}>{slotLabelOf(event, set)}</option>
            ))}
          </Select>
        </FormField>
      ) : null}

      <QueryState
        error={extractErrorMessage(failedQuery?.error, { fallback: 'We could not load the field right now.' })}
        loading="Loading field..."
        query={loaded}
        testId="root-admin-event-field-state"
      >
        {(read) => {
          const teams = (
            <EventFieldGridCard
              actions={actions}
              event={event}
              field={read.field}
              isSynced={isSynced}
              overview={overview}
              tierAndPriceEditable={open && tierSet.isTierSetSlot}
              tiers={read.tiers}
            />
          );
          return read.players.length === 0 ? teams : (
            <Tabs className="flex flex-col gap-4" onValueChange={setFieldView} value={fieldView}>
              <PageTabs
                aria-label="Field"
                items={[
                  { label: 'Teams', value: 'teams', testId: 'root-admin-event-field-teams-tab' },
                  { label: 'Players', value: 'players', testId: 'root-admin-event-field-players-tab' },
                ]}
                variant="state"
              />
              <TabsContent value="teams">{teams}</TabsContent>
              <TabsContent value="players">
                <div className="space-y-4">
                  {playerSets.length > 1 ? (
                    <FormField help="Each slot a Clutch Card can start at has its own player tiers, built from the players' ratings." label="Player tiers for">
                      <Select
                        data-testid="root-admin-event-field-player-slot"
                        onChange={(change) => setChosenPlayerSlotId(change.target.value)}
                        value={playerSet?.seasonSlotId ?? ''}
                      >
                        {playerSets.map((set) => (
                          <option key={set.seasonSlotId} value={set.seasonSlotId}>{slotLabelOf(event, set)}</option>
                        ))}
                      </Select>
                    </FormField>
                  ) : null}
                  <EventPlayerFieldCard players={read.players} showTiers={playerSet !== undefined} />
                </div>
              </TabsContent>
            </Tabs>
          );
        }}
      </QueryState>

      {addOpen ? (
        <EventFieldAddParticipantsModal
          eventId={event.id}
          existingParticipantIds={existingParticipantIds}
          onClose={() => setAddOpen(false)}
          sport={event.sport}
          sportLeagueId={event.sportLeagueId}
          testEvent={event.isTestData}
        />
      ) : null}
    </div>
  );
}

/** A set's slot as the selector names it: the event's slot it is. */
function slotLabelOf(event: SportEventDto, set: TierSet): string {
  const slot = event.slots.find((each) => each.id === set.seasonSlotId);
  return slot === undefined ? '' : slotLabel(slot);
}
