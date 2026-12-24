/**
 * SeasonCompetitionStatusService (#2158) over an in-memory stand-in for its port: which
 * competitions a job reaches, the guarded moves, the events they raise and the champion findings.
 * What the port reads is tested against Postgres.
 */
import type { SeasonCompetitionMove, SeasonCompetitionStatusRepository, SeasonCompetitionStatusState, SeasonPhaseStatusState } from '@poolmaster/shared/db';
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

const decidedFinal = (winner: string, seasonSlotId = 'final') => ({
  seasonSlotId,
  sportEventId: 'final-event',
  matches: [{ sides: [{ outcome: MatchSideOutcome.WON, participantId: winner }, { outcome: MatchSideOutcome.LOST, participantId: 'runner-up' }] }],
});

/** A competition as the store holds it; its phase is read with it from the store's phases and the phase's other competitions. */
type StoredCompetition = Omit<SeasonCompetitionStatusState, 'phase'>;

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
    findCompetition: async (id) => {
      const row = competitions.find((each) => each.seasonCompetitionId === id);
      if (row === undefined) return null;
      // Its phase in the same read, with its other played competitions, as the adapter gives it.
      const phase = phases.find((each) => each.seasonPhaseId === row.seasonPhaseId)
        ?? { seasonPhaseId: row.seasonPhaseId, sportLeagueId: row.sportLeagueId, sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.SCHEDULED };
      const others = competitions.filter((each) => each.seasonPhaseId === row.seasonPhaseId && each.seasonCompetitionId !== id && each.realSlotStatuses.length > 0);
      return { ...row, phase: { seasonPhaseId: phase.seasonPhaseId, sportLeagueId: phase.sportLeagueId, sportLeagueSeasonId: phase.sportLeagueSeasonId, status: phase.status, otherPlayedCompetitionStatuses: others.map((each) => each.status) } };
    },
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
    findPhase: async (id) => {
      const row = phases.find((each) => each.seasonPhaseId === id);
      return row === undefined ? null : { ...row };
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
  const statuses = new SeasonCompetitionStatusService({
    statuses: rows.repo,
    findings: {
      raise: async (raises) => { raised.push(...raises); },
      resolveOfSeasonSlot: async (filter) => { resolved.push(filter); return 0; },
    },
  });
  return { statuses, raised, resolved, ...rows };
}

describe('SeasonCompetitionStatusService.refreshCompetition', () => {
  it('moves a competition its slots have moved, and its phase with it in the same call, queuing no refresh job, and writes nothing when nothing moved or the competition is gone', async () => {
    // The phase as it reads once the competition has moved: its one played competition in progress.
    const postseason: SeasonPhaseStatusState = { seasonPhaseId: 'postseason', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.SCHEDULED, playedCompetitionStatuses: [SeasonCompetitionStatus.IN_PROGRESS] };
    const { statuses, competitionMoves, phaseMoves } = service([competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] })], [postseason]);

    await expect(statuses.refreshCompetition('playoffs')).resolves.toEqual({ changedCount: 1 });
    await expect(statuses.refreshCompetition('playoffs')).resolves.toEqual({ changedCount: 0 });
    await expect(statuses.refreshCompetition('gone')).resolves.toEqual({ changedCount: 0 });

    expect(competitionMoves).toEqual([{
      id: 'playoffs',
      move: { status: { from: [SeasonCompetitionStatus.SCHEDULED], to: SeasonCompetitionStatus.IN_PROGRESS }, champion: { from: null, to: null } },
      to: { status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null },
    }]);
    expect(phaseMoves).toEqual([{ id: 'postseason', to: SeasonCompetitionStatus.IN_PROGRESS }]);
  });

  it('moves the phase from the phase read with the competition, counting its other played competitions and never a second phase read: COMPLETED only once every played one is (#3830)', async () => {
    const postseason: SeasonPhaseStatusState = { seasonPhaseId: 'postseason', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.IN_PROGRESS, playedCompetitionStatuses: [] };
    const completing = { status: SeasonCompetitionStatus.IN_PROGRESS, realSlotStatuses: [SeasonSlotStatus.COMPLETED] };
    const otherOpen = service([competition(completing), competition({ seasonCompetitionId: 'consolation', status: SeasonCompetitionStatus.IN_PROGRESS })], [{ ...postseason }]);
    const otherDone = service([competition(completing), competition({ seasonCompetitionId: 'consolation', status: SeasonCompetitionStatus.COMPLETED })], [{ ...postseason }]);
    const phaseReads = [otherOpen, otherDone].map((each) => jest.spyOn(each.repo, 'findPhase'));

    await otherOpen.statuses.refreshCompetition('playoffs');
    await otherDone.statuses.refreshCompetition('playoffs');

    expect(otherOpen.phaseMoves).toEqual([]);
    expect(otherDone.phaseMoves).toEqual([{ id: 'postseason', to: SeasonCompetitionStatus.COMPLETED }]);
    expect(phaseReads.map((read) => read.mock.calls.length)).toEqual([0, 0]);
  });

  it('writes nothing when another writer moved the competition first', async () => {
    const { statuses, movedElsewhere, competitionMoves } = service([competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] })]);
    movedElsewhere.add('playoffs');

    await expect(statuses.refreshCompetition('playoffs')).resolves.toEqual({ changedCount: 0 });
    expect(competitionMoves).toEqual([]);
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

    await expect(statuses.refreshCompetition('playoffs')).resolves.toEqual({ changedCount: 1 });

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
  return { id, slotDefinitions: [{ id: `${id}-slot`, slotKind, canEndTied: false, periods: null, matchFormat: MatchFormat.HEAD_TO_HEAD }] };
}

describe('SeasonCompetitionStatusService.refreshCompetition and refreshOfEvents', () => {
  it('refreshes the one competition named, or those whose FINAL the event plays, adding up what moved', async () => {
    const competitions = () => [
      competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS], finalSlots: [decidedFinal('a')] }),
      competition({ seasonCompetitionId: 'regular', realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] }),
    ];

    await expect(service(competitions()).statuses.refreshCompetition('regular')).resolves.toEqual({ changedCount: 1 });
    await expect(service(competitions()).statuses.refreshOfEvents([eventPlaying('final-event', SlotKind.FINAL)], [])).resolves.toEqual({ changedCount: 1 });
  });

  it('reads no FINAL competition for an event that plays no FINAL slot, refreshing only the competitions named', async () => {
    const { statuses } = service([competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS], finalSlots: [decidedFinal('a')] })]);

    await expect(statuses.refreshOfEvents([eventPlaying('final-event', SlotKind.SEMIFINAL)], [])).resolves.toEqual({ changedCount: 0 });
  });
});

describe('SeasonCompetitionStatusService.refreshPhase', () => {
  const phase = (overrides: Partial<SeasonPhaseStatusState> = {}): SeasonPhaseStatusState => ({
    seasonPhaseId: 'postseason', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.IN_PROGRESS,
    playedCompetitionStatuses: [SeasonCompetitionStatus.COMPLETED], ...overrides,
  });

  it('completes a phase whose played competitions have, with nothing to follow (#2666: the year closes after its settle date), and writes nothing when nothing moved or the phase is gone', async () => {
    const { statuses, phaseMoves } = service([], [phase()]);

    await expect(statuses.refreshPhase('postseason')).resolves.toEqual({ changedCount: 1 });
    await expect(statuses.refreshPhase('postseason')).resolves.toEqual({ changedCount: 0 });
    await expect(statuses.refreshPhase('gone')).resolves.toEqual({ changedCount: 0 });

    expect(phaseMoves).toEqual([{ id: 'postseason', to: SeasonCompetitionStatus.COMPLETED }]);
  });

  it('writes nothing when another writer moved the phase first', async () => {
    const { statuses, movedElsewhere, phaseMoves } = service([], [phase()]);
    movedElsewhere.add('postseason');

    await expect(statuses.refreshPhase('postseason')).resolves.toEqual({ changedCount: 0 });
    expect(phaseMoves).toEqual([]);
  });
});
