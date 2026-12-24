import { AdminEntryReach } from '@poolmaster/shared/domain';
import type { SlotStatusState } from '@poolmaster/shared/db';
import { MatchStatus, ProviderSyncFindingKind, SeasonSlotStatus, SportEventStatus, type SportEvent } from '@poolmaster/shared/domain';
import { buildSportEvent } from '../../factories';
import { AdminEntryConsequences } from '../../../packages/core-api/src/modules/admin-overrides/admin-entry-consequence';

// The one step every root admin entry of a result takes for a settled slot (#3284, in #3346's
// shape): which slot the change leaves behind is the writers' own rule; a closed year refuses the
// entry as it refuses Remove and Put back; otherwise the answer names the automatic Re-settle.

const EVENT_ID = 'event-1';
const SLOT_ID = 'season-slot-1';
const DUE = new Date('2027-01-10T12:30:00.000Z');

function slot(status: SeasonSlotStatus): SlotStatusState {
  return { sportEventId: EVENT_ID, seasonSlotId: SLOT_ID, sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1', status, isTestData: false, feedFinal: true, matchStatuses: [MatchStatus.COMPLETED] };
}

const AUTOMATIC = { seasonSlotId: SLOT_ID, resettles: { contests: 2, leagues: 1 }, standsYearClosed: { contests: 0, leagues: 0 } };

/** The step over an event whose one slot has `status`, and a Re-settle whose year is closed or not. */
function consequencesOf(status: SeasonSlotStatus, { yearClosed = false, queued = true, event = null }: { yearClosed?: boolean; queued?: boolean; event?: SportEvent | null } = {}) {
  const asked: string[] = [];
  /** Each feed correction past the window the step resolved (#3798). */
  const resolved: Array<{ resolveOfEvent: unknown } | { resolveOfEventAndMatch: unknown }> = [];
  const consequences = new AdminEntryConsequences({
    slots: { findBySportEvents: async () => { asked.push('slots'); return [slot(status)]; } },
    contests: { findSquaresOnGames: async () => { asked.push('squares'); return []; } },
    resettles: {
      automaticResettleOf: async () => { asked.push('automatic'); return { automaticResettle: AUTOMATIC, yearClosed }; },
      queuedResettleOf: async (seasonSlotId) => { asked.push('queued'); return queued ? { seasonSlotId, dueAt: DUE } : null; },
    },
    events: { findById: async () => event },
    findings: {
      resolveOfEvent: async (input) => { resolved.push({ resolveOfEvent: input }); return 1; },
      resolveOfEventAndMatch: async (input) => { resolved.push({ resolveOfEventAndMatch: input }); return 1; },
    },
  });
  return { consequences, asked, resolved };
}

const ROUND_CHANGE = { sportEventId: EVENT_ID, seasonSlotIds: [SLOT_ID], changedGames: [] };

describe('AdminEntryConsequences', () => {
  it('resolves the event\'s fed result not applied once a root admin has entered a result on it, the event\'s own and the entry\'s match\'s where it names one, nothing for a round on an event still being played, and nothing for an event gone (#3798, #3833)', async () => {
    const onRound = consequencesOf(SeasonSlotStatus.COMPLETED, { event: buildSportEvent({ id: EVENT_ID, sportLeagueId: 'league-1', status: SportEventStatus.COMPLETED }) });
    const onMatch = consequencesOf(SeasonSlotStatus.IN_PROGRESS, { event: buildSportEvent({ id: EVENT_ID, sportLeagueId: 'league-1', status: SportEventStatus.IN_PROGRESS }) });
    // A round entered on an event still being played: its one row is raised only past the window, so nothing is written.
    const roundInPlay = consequencesOf(SeasonSlotStatus.IN_PROGRESS, { event: buildSportEvent({ id: EVENT_ID, sportLeagueId: 'league-1', status: SportEventStatus.IN_PROGRESS }) });
    const gone = consequencesOf(SeasonSlotStatus.IN_PROGRESS);

    await onRound.consequences.resolveFeedCorrection(EVENT_ID, null);
    await onMatch.consequences.resolveFeedCorrection(EVENT_ID, 'match-1');
    await roundInPlay.consequences.resolveFeedCorrection(EVENT_ID, null);
    await gone.consequences.resolveFeedCorrection(EVENT_ID, 'match-1');

    const at = { kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED, sportLeagueId: 'league-1', sportEventId: EVENT_ID };
    expect([onRound.resolved, onMatch.resolved, roundInPlay.resolved, gone.resolved]).toEqual([[{ resolveOfEvent: at }], [{ resolveOfEventAndMatch: { ...at, sportEventRoundMatchId: 'match-1' } }], [], []]);
  });

  it('names the automatic Re-settle of a COMPLETED slot the change is in, with the settled slots it read for the writer, then the Re-settle the write left queued', async () => {
    const { consequences } = consequencesOf(SeasonSlotStatus.COMPLETED);

    const prepared = await consequences.beforeWrite([ROUND_CHANGE]);

    expect(prepared).toEqual({ automaticResettle: AUTOMATIC, settled: { sportEventId: EVENT_ID, seasonSlotIds: [SLOT_ID], gameIds: [], settled: [slot(SeasonSlotStatus.COMPLETED)] } });
    await expect(consequences.afterWrite(prepared)).resolves.toEqual({ reach: AdminEntryReach.SETTLED_RESULT, automaticResettle: AUTOMATIC, resettleQueued: { seasonSlotId: SLOT_ID, dueAt: DUE } });
  });

  it('refuses the entry with 409 ADMIN_OVERRIDE_YEAR_CLOSED when every contest the settled slot reaches is in a closed championship year', async () => {
    const { consequences } = consequencesOf(SeasonSlotStatus.COMPLETED, { yearClosed: true });

    await expect(consequences.beforeWrite([ROUND_CHANGE])).rejects.toMatchObject({ code: 'ADMIN_OVERRIDE_YEAR_CLOSED', statusCode: 409 });
  });

  it('answers no Re-settle, asking nothing of the Re-settles, for a change in a slot still being played', async () => {
    const { consequences, asked } = consequencesOf(SeasonSlotStatus.IN_PROGRESS);

    const prepared = await consequences.beforeWrite([ROUND_CHANGE]);

    await expect(consequences.afterWrite(prepared)).resolves.toEqual({ reach: AdminEntryReach.SETTLED_RESULT, automaticResettle: null, resettleQueued: null });
    expect(asked).toEqual(['slots']);
    // None of the change's slots is settled: the writer is handed that answer, and reads no slot again.
    expect(prepared.settled).toEqual({ sportEventId: EVENT_ID, seasonSlotIds: [SLOT_ID], gameIds: [], settled: [] });
  });

  it('reads nothing for an entry whose change names no slot and no Game, as a write to an undecided Game makes', async () => {
    const { consequences, asked } = consequencesOf(SeasonSlotStatus.COMPLETED);

    await expect(consequences.beforeWrite([])).resolves.toEqual({ automaticResettle: null, settled: null });
    expect(asked).toEqual([]);
  });

  it('answers each slot once when the line\'s two values name the same slot, and no queued Re-settle where none waits', async () => {
    const { consequences, asked } = consequencesOf(SeasonSlotStatus.COMPLETED, { queued: false });

    const prepared = await consequences.beforeWrite([ROUND_CHANGE, ROUND_CHANGE]);

    await expect(consequences.afterWrite(prepared)).resolves.toEqual({ reach: AdminEntryReach.SETTLED_RESULT, automaticResettle: AUTOMATIC, resettleQueued: null });
    expect(asked.filter((step) => step === 'automatic')).toHaveLength(1);
  });
});
