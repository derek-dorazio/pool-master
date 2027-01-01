/**
 * SeasonCompetitionStatusService (#2158) over an in-memory stand-in for its port: which
 * competitions a job reaches, the guarded moves, the events they raise and the champion findings.
 * What the port reads is tested against Postgres.
 */
import type { FinalSlotPlay, SeasonCompetitionMove, SeasonCompetitionStatusRepository, SeasonCompetitionStatusState, SeasonPhaseStatusState } from '@poolmaster/shared/db';
import {
  MatchFormat,
  MatchSideOutcome,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SeasonCompetitionStatus,
  SeasonSlotStatus,
  SlotKind,
  type ProviderSyncFindingRaise,
  type SportEvent,
} from '@poolmaster/shared/domain';
import { SeasonCompetitionStatusService } from '../../../packages/core-api/src/modules/events/season-competition-status-service';
import { insideUnitOfWork } from '../../support/unit-of-work';
import { ofKind } from '../../support/slot-kind-definitions';

const decidedFinal = (winner: string, seasonSlotId = 'final') => ({
  seasonSlotId,
  sportEventId: 'final-event',
  matches: [{ sides: [{ outcome: MatchSideOutcome.WON, participantId: winner }, { outcome: MatchSideOutcome.LOST, participantId: 'runner-up' }] }],
});

/** A competition as the store holds it; its phase is read under its lock from the store's phases and the phase's competitions. */
type StoredCompetition = Omit<SeasonCompetitionStatusState, 'finalSlotIds'> & { finalSlots: Array<{ seasonSlotId: string; sportEventId: string | null; matches: FinalSlotPlay['matches'] }> };

function competition(overrides: Partial<StoredCompetition> = {}): StoredCompetition {
  return {
    seasonCompetitionId: 'playoffs', sportLeagueId: 'league-1', seasonPhaseId: 'postseason', status: SeasonCompetitionStatus.SCHEDULED, championParticipantId: null,
    realSlotStatuses: [SeasonSlotStatus.SCHEDULED], finalSlots: [], ...overrides,
  };
}

/** Competitions and phases in memory, with guarded writes that can be told another writer moved a row first. */
function store(competitions: StoredCompetition[], phases: SeasonPhaseStatusState[] = []) {
  const competitionMoves: Array<{ id: string; move: SeasonCompetitionMove; to: { status: SeasonCompetitionStatus; championParticipantId: string | null } }> = [];
  const phaseMoves: Array<{ id: string; to: SeasonCompetitionStatus }> = [];
  const movedElsewhere = new Set<string>();
  const repo: SeasonCompetitionStatusRepository = {
    // A copy, as a read is: the store's later writes do not change what the refresh read.
    findCompetition: async (id) => {
      const row = competitions.find((each) => each.seasonCompetitionId === id);
      if (row === undefined) return null;
      const { finalSlots, ...state } = structuredClone(row);
      return { ...state, finalSlotIds: finalSlots.map((slot) => slot.seasonSlotId) };
    },
    // The phase as it stands, with its played competitions' statuses (this one's move included), as the adapter reads it under the lock.
    lockCompetitions: async () => undefined,
    lockPhases: async (ids) => ids.map((id) => {
      const phase = phases.find((each) => each.seasonPhaseId === id)
        ?? { seasonPhaseId: id, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.SCHEDULED };
      const played = competitions.filter((each) => each.seasonPhaseId === id && each.realSlotStatuses.length > 0);
      return { seasonPhaseId: phase.seasonPhaseId, sportLeagueId: phase.sportLeagueId, sportLeagueSeasonId: phase.sportLeagueSeasonId, status: phase.status, playedCompetitionStatuses: played.map((each) => each.status) };
    }),
    findCompetitionIdsOfEventFinals: async (sportEventIds) => competitions.filter((each) => each.finalSlots.some((slot) => slot.sportEventId !== null && sportEventIds.includes(slot.sportEventId))).map((each) => each.seasonCompetitionId),
    // Guarded by the move's statuses and the champion it was read with, as the adapter is.
    moveCompetitionStatus: async (id, move) => {
      const row = competitions.find((each) => each.seasonCompetitionId === id);
      const from: readonly SeasonCompetitionStatus[] = 'keeps' in move.status ? [move.status.keeps] : move.status.from;
      if (row === undefined || movedElsewhere.has(id) || !from.includes(row.status) || row.championParticipantId !== move.champion.from) return false;
      Object.assign(row, { ...('to' in move.status && { status: move.status.to }), championParticipantId: move.champion.to });
      competitionMoves.push({ id, move, to: { status: row.status, championParticipantId: row.championParticipantId } });
      return true;
    },
    movePhaseStatus: async (id, { from, to }) => {
      const row = phases.find((each) => each.seasonPhaseId === id);
      if (row === undefined || movedElsewhere.has(id) || !(from as readonly SeasonCompetitionStatus[]).includes(row.status)) return false;
      row.status = to;
      phaseMoves.push({ id, to });
      return true;
    },
  };
  return { repo, competitionMoves, phaseMoves, movedElsewhere };
}

function service(competitions: StoredCompetition[], phases: SeasonPhaseStatusState[] = []) {
  const rows = store(competitions, phases);
  const raised: ProviderSyncFindingRaise[] = [];
  const resolved: Array<{ kind: ProviderSyncFindingKind; seasonSlotId: string }> = [];
  /** The FINAL slots each read of what was played asked about. */
  const finalReads: string[][] = [];
  const asked = new SeasonCompetitionStatusService({
    statuses: rows.repo,
    // What the events owner answers of the FINAL slots an event plays.
    slotPlays: {
      findFinals: async (seasonSlotIds) => {
        finalReads.push([...seasonSlotIds]);
        return new Map(competitions.flatMap((each) => each.finalSlots).flatMap(({ seasonSlotId, sportEventId, matches }) => (sportEventId !== null && seasonSlotIds.includes(seasonSlotId) ? [[seasonSlotId, { sportEventId, matches }] as const] : [])));
      },
    },
    findings: {
      raise: async (raises) => { raised.push(...raises); },
      resolveOfSeasonSlot: async (filter) => { resolved.push(filter); return 0; },
    },
  });
  // Each ask in a unit of work of its own, which runs the refresh as it closes (#4068).
  const statuses = {
    refreshCompetition: (id: string) => insideUnitOfWork(() => asked.refreshCompetition(id)),
    refreshOfEvents: (...of: Parameters<SeasonCompetitionStatusService['refreshOfEvents']>) => insideUnitOfWork(() => asked.refreshOfEvents(...of)),
  };
  return { asked, statuses, raised, resolved, finalReads, ...rows };
}

describe('SeasonCompetitionStatusService.refreshCompetition', () => {
  it('moves a competition its slots have moved, and its phase with it in the same call, queuing no refresh job, and writes nothing when nothing moved or the competition is gone', async () => {
    // The phase as it reads once the competition has moved: its one played competition in progress.
    const postseason: SeasonPhaseStatusState = { seasonPhaseId: 'postseason', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.SCHEDULED, playedCompetitionStatuses: [SeasonCompetitionStatus.IN_PROGRESS] };
    const { statuses, competitionMoves, phaseMoves } = service([competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] })], [postseason]);

    await statuses.refreshCompetition('playoffs');
    await statuses.refreshCompetition('playoffs');
    await statuses.refreshCompetition('gone');

    expect(competitionMoves).toEqual([{
      id: 'playoffs',
      move: { status: { from: [SeasonCompetitionStatus.SCHEDULED], to: SeasonCompetitionStatus.IN_PROGRESS }, champion: { from: null, to: null } },
      to: { status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null },
    }]);
    expect(phaseMoves).toEqual([{ id: 'postseason', to: SeasonCompetitionStatus.IN_PROGRESS }]);
  });

  it('moves the phase from the phase read under its lock, counting its played competitions: COMPLETED only once every played one is, with nothing to follow (#2666, #3830)', async () => {
    const postseason: SeasonPhaseStatusState = { seasonPhaseId: 'postseason', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.IN_PROGRESS, playedCompetitionStatuses: [] };
    const completing = { status: SeasonCompetitionStatus.IN_PROGRESS, realSlotStatuses: [SeasonSlotStatus.COMPLETED] };
    const otherOpen = service([competition(completing), competition({ seasonCompetitionId: 'consolation', status: SeasonCompetitionStatus.IN_PROGRESS })], [{ ...postseason }]);
    const otherDone = service([competition(completing), competition({ seasonCompetitionId: 'consolation', status: SeasonCompetitionStatus.COMPLETED })], [{ ...postseason }]);
    await otherOpen.statuses.refreshCompetition('playoffs');
    await otherDone.statuses.refreshCompetition('playoffs');

    expect(otherOpen.phaseMoves).toEqual([]);
    expect(otherDone.phaseMoves).toEqual([{ id: 'postseason', to: SeasonCompetitionStatus.COMPLETED }]);
  });

  it('moves no phase that another writer moved first, the competition\'s own move standing', async () => {
    const postseason: SeasonPhaseStatusState = { seasonPhaseId: 'postseason', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.SCHEDULED, playedCompetitionStatuses: [] };
    const { statuses, movedElsewhere, competitionMoves, phaseMoves } = service([competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] })], [postseason]);
    movedElsewhere.add('postseason');

    await statuses.refreshCompetition('playoffs');
    expect([competitionMoves.length, phaseMoves]).toEqual([1, []]);
  });

  it('writes nothing when another writer moved the competition first', async () => {
    const { statuses, movedElsewhere, competitionMoves } = service([competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] })]);
    movedElsewhere.add('playoffs');

    await statuses.refreshCompetition('playoffs');
    expect(competitionMoves).toEqual([]);
  });

  it('asks what was played in the FINAL slots only once the competition is completed, not on each move before it', async () => {
    const running = service([competition({ status: SeasonCompetitionStatus.IN_PROGRESS, realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS], finalSlots: [decidedFinal('champion')] })]);
    const finished = service([competition({ status: SeasonCompetitionStatus.IN_PROGRESS, realSlotStatuses: [SeasonSlotStatus.COMPLETED], finalSlots: [decidedFinal('champion')] })]);

    await running.statuses.refreshCompetition('playoffs');
    await finished.statuses.refreshCompetition('playoffs');

    expect([running.finalReads, finished.finalReads]).toEqual([[], [['final']]]);
  });

  it('writes the FINAL winner as champion on completion, resolving any undetermined finding on the FINAL, and raises no CHAMPION_CHANGED the first time', async () => {
    const { statuses, competitionMoves, raised, resolved } = service([competition({ status: SeasonCompetitionStatus.IN_PROGRESS, realSlotStatuses: [SeasonSlotStatus.COMPLETED], finalSlots: [decidedFinal('champion')] })]);

    await statuses.refreshCompetition('playoffs');

    expect(competitionMoves.map(({ to }) => to)).toEqual([{ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: 'champion' }]);
    expect(resolved).toEqual([{ kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED, seasonSlotId: 'final' }]);
    expect(raised).toEqual([]);
  });

  it('rewrites a corrected champion with no status event, and tells a root admin with CHAMPION_CHANGED on the FINAL', async () => {
    const { statuses, competitionMoves, raised } = service([competition({
      status: SeasonCompetitionStatus.COMPLETED, championParticipantId: 'champion', realSlotStatuses: [SeasonSlotStatus.COMPLETED], finalSlots: [decidedFinal('corrected')],
    })]);

    await statuses.refreshCompetition('playoffs');

    expect(competitionMoves.map(({ to }) => to)).toEqual([{ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: 'corrected' }]);
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.CHAMPION_CHANGED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: 'league-1', sportEventId: 'final-event',
      providerId: null, providerValue: null, providerValueName: null, seasonSlotId: 'final',
    }]);
  });

  it('raises CHAMPION_UNDETERMINED as a warning on each FINAL that names no single winner, writing no champion', async () => {
    const pending = { seasonSlotId: 'final', sportEventId: null, matches: [{ sides: [{ outcome: MatchSideOutcome.PENDING, participantId: 'a' }, { outcome: MatchSideOutcome.PENDING, participantId: 'b' }] }] };
    const { statuses, competitionMoves, raised } = service([competition({ realSlotStatuses: [SeasonSlotStatus.CANCELLED], finalSlots: [pending] })]);

    await statuses.refreshCompetition('playoffs');

    expect(competitionMoves.map(({ to }) => to)).toEqual([{ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: null }]);
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED, severity: ProviderSyncFindingSeverity.WARNING, seasonSlotId: 'final', sportEventId: null })]);
  });

  it('clears the champion when the competition reopens', async () => {
    const { statuses, competitionMoves } = service([competition({
      status: SeasonCompetitionStatus.COMPLETED, championParticipantId: 'champion', realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS], finalSlots: [decidedFinal('champion')],
    })]);

    await statuses.refreshCompetition('playoffs');

    expect(competitionMoves.map(({ to }) => to)).toEqual([{ status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null }]);
  });
});

/** An event as its writer read it, playing one slot of the given kind. */
function eventPlaying(id: string, slotKind: SlotKind): Pick<SportEvent, 'id' | 'slotDefinitions'> {
  return { id, slotDefinitions: [{ id: `${id}-slot`, ...ofKind(slotKind), canEndTied: false, periods: null, matchFormat: MatchFormat.HEAD_TO_HEAD }] };
}

describe('SeasonCompetitionStatusService.refreshCompetition and refreshOfEvents', () => {
  const started = () => [
    competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS], finalSlots: [decidedFinal('a')] }),
    competition({ seasonCompetitionId: 'regular', realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] }),
  ];

  it('refreshes only the one competition named, or only those whose FINAL the event plays', async () => {
    const named = service(started());
    const byFinal = service(started());

    await named.statuses.refreshCompetition('regular');
    await byFinal.statuses.refreshOfEvents([eventPlaying('final-event', SlotKind.FINAL)], []);

    expect(named.competitionMoves.map(({ id }) => id)).toEqual(['regular']);
    expect(byFinal.competitionMoves.map(({ id }) => id)).toEqual(['playoffs']);
  });

  it('refreshes nothing for an event that plays no FINAL slot and moved no slot', async () => {
    const { statuses, competitionMoves } = service(started());

    await statuses.refreshOfEvents([eventPlaying('final-event', SlotKind.SEMIFINAL)], []);

    expect(competitionMoves).toEqual([]);
  });

  it('refreshes every competition a unit of work asked for once, in id order, only after the unit\'s own work is done, however many times each was asked for (#4068)', async () => {
    const { asked, repo, competitionMoves } = service(started());
    const locked = jest.spyOn(repo, 'lockCompetitions');
    const read = jest.spyOn(repo, 'findCompetition');

    await insideUnitOfWork(async () => {
      await asked.refreshCompetition('regular');
      await asked.refreshOfEvents([eventPlaying('final-event', SlotKind.FINAL)], ['playoffs']);
      await asked.refreshCompetition('regular');
      expect(competitionMoves).toEqual([]);
    });

    expect(locked.mock.calls).toEqual([[['playoffs', 'regular']]]);
    expect(read.mock.calls).toEqual([['playoffs'], ['regular']]);
    expect(competitionMoves.map(({ id }) => id)).toEqual(['playoffs', 'regular']);
  });
});
