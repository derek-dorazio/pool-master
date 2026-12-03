/**
 * SeasonCompetitionStatusService (#2158) over an in-memory stand-in for its port: which
 * competitions a job reaches, the guarded moves, the events they raise and the champion findings.
 * What the port reads is tested against Postgres.
 */
import type { SeasonCompetitionMove, SeasonCompetitionStatusRepository, SeasonCompetitionStatusState, SeasonPhaseStatusState } from '@poolmaster/shared/db';
import {
  BackgroundJobType,
  MatchSideOutcome,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  SeasonCompetitionStatus,
  SeasonSlotStatus,
  type BackgroundJobRequest,
  type ProviderSyncFindingRaise,
} from '@poolmaster/shared/domain';
import { SeasonCompetitionRefreshOf } from '../../../packages/core-api/src/modules/events/season-competition-status-job-requests';
import { SeasonCompetitionStatusService } from '../../../packages/core-api/src/modules/events/season-competition-status-service';
import { testDomainEvents } from '../../support/domain-events';

const decidedFinal = (winner: string, seasonSlotId = 'final') => ({
  seasonSlotId,
  sportEventId: 'final-event',
  matches: [{ sides: [{ outcome: MatchSideOutcome.WON, participantId: winner }, { outcome: MatchSideOutcome.LOST, participantId: 'runner-up' }] }],
});

function competition(overrides: Partial<SeasonCompetitionStatusState> = {}): SeasonCompetitionStatusState {
  return {
    seasonCompetitionId: 'playoffs', sportLeagueId: 'league-1', seasonPhaseId: 'postseason', status: SeasonCompetitionStatus.SCHEDULED, championParticipantId: null,
    realSlotStatuses: [SeasonSlotStatus.SCHEDULED], finalSlots: [], ...overrides,
  };
}

/** Competitions and phases in memory, with guarded writes that can be told another writer moved a row first. */
function store(competitions: SeasonCompetitionStatusState[], phases: SeasonPhaseStatusState[] = []) {
  const competitionMoves: Array<{ id: string; move: SeasonCompetitionMove; jobs: BackgroundJobRequest[] }> = [];
  const phaseMoves: Array<{ id: string; to: SeasonCompetitionStatus; jobs: BackgroundJobRequest[] }> = [];
  const movedElsewhere = new Set<string>();
  const repo: SeasonCompetitionStatusRepository = {
    findCompetition: async (id) => {
      const row = competitions.find((each) => each.seasonCompetitionId === id);
      return row === undefined ? null : { ...row };
    },
    findCompetitionIdsOfEventFinals: async (sportEventId) => competitions.filter((each) => each.finalSlots.some((slot) => slot.sportEventId === sportEventId)).map((each) => each.seasonCompetitionId),
    findCompetitionIdsOfSeason: async () => competitions.map((each) => each.seasonCompetitionId),
    moveCompetition: async (id, move, jobs) => {
      const row = competitions.find((each) => each.seasonCompetitionId === id);
      if (row === undefined || movedElsewhere.has(id) || row.status !== move.from.status || row.championParticipantId !== move.from.championParticipantId) return false;
      Object.assign(row, { status: move.to.status, championParticipantId: move.to.championParticipantId });
      competitionMoves.push({ id, move, jobs: [...jobs] });
      return true;
    },
    findPhase: async (id) => {
      const row = phases.find((each) => each.seasonPhaseId === id);
      return row === undefined ? null : { ...row };
    },
    movePhase: async (id, { from, to }, jobs) => {
      const row = phases.find((each) => each.seasonPhaseId === id);
      if (row === undefined || movedElsewhere.has(id) || row.status !== from) return false;
      row.status = to;
      phaseMoves.push({ id, to, jobs: [...jobs] });
      return true;
    },
  };
  return { repo, competitionMoves, phaseMoves, movedElsewhere };
}

function service(competitions: SeasonCompetitionStatusState[], phases: SeasonPhaseStatusState[] = []) {
  const rows = store(competitions, phases);
  const raised: ProviderSyncFindingRaise[] = [];
  const resolved: Array<{ kind: ProviderSyncFindingKind; seasonSlotId: string }> = [];
  const statuses = new SeasonCompetitionStatusService({
    statuses: rows.repo,
    domainEvents: testDomainEvents(),
    findings: {
      raise: async (raises) => { raised.push(...raises); },
      resolveOfSeasonSlot: async (filter) => { resolved.push(filter); return 0; },
    },
  });
  return { statuses, raised, resolved, ...rows };
}

describe('SeasonCompetitionStatusService.refreshCompetition', () => {
  it('moves a competition its slots have moved, with its phase\'s refresh in the same write, and writes nothing when nothing moved or the competition is gone', async () => {
    const { statuses, competitionMoves } = service([competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] })]);

    await expect(statuses.refreshCompetition('playoffs')).resolves.toEqual({ changedCount: 1 });
    await expect(statuses.refreshCompetition('playoffs')).resolves.toEqual({ changedCount: 0 });
    await expect(statuses.refreshCompetition('gone')).resolves.toEqual({ changedCount: 0 });

    expect(competitionMoves).toEqual([{
      id: 'playoffs',
      move: { from: { status: SeasonCompetitionStatus.SCHEDULED, championParticipantId: null }, to: { status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null } },
      jobs: [expect.objectContaining({ type: BackgroundJobType.REFRESH_SEASON_PHASE_STATUS, payload: { sportLeagueId: 'league-1', seasonPhaseId: 'postseason' } })],
    }]);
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

    expect(competitionMoves.map(({ move }) => move.to)).toEqual([{ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: 'champion' }]);
    expect(resolved).toEqual([{ kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED, seasonSlotId: 'final' }]);
    expect(raised).toEqual([]);
  });

  it('rewrites a corrected champion with no status event, and tells a root admin with CHAMPION_CHANGED on the FINAL', async () => {
    const { statuses, competitionMoves, raised } = service([competition({
      status: SeasonCompetitionStatus.COMPLETED, championParticipantId: 'champion', realSlotStatuses: [SeasonSlotStatus.COMPLETED], finalSlots: [decidedFinal('corrected')],
    })]);

    await expect(statuses.refreshCompetition('playoffs')).resolves.toEqual({ changedCount: 1 });

    expect(competitionMoves.map(({ move, jobs }) => ({ to: move.to, jobs }))).toEqual([{ to: { status: SeasonCompetitionStatus.COMPLETED, championParticipantId: 'corrected' }, jobs: [] }]);
    expect(raised).toEqual([{
      kind: ProviderSyncFindingKind.CHAMPION_CHANGED, severity: ProviderSyncFindingSeverity.INFO, sportLeagueId: 'league-1', sportEventId: 'final-event',
      providerId: null, providerValue: null, providerValueName: null, seasonSlotId: 'final',
    }]);
  });

  it('raises CHAMPION_UNDETERMINED as a warning on each FINAL that names no single winner, writing no champion', async () => {
    const pending = { seasonSlotId: 'final', sportEventId: null, matches: [{ sides: [{ outcome: MatchSideOutcome.PENDING, participantId: 'a' }, { outcome: MatchSideOutcome.PENDING, participantId: 'b' }] }] };
    const { statuses, competitionMoves, raised } = service([competition({ realSlotStatuses: [SeasonSlotStatus.CANCELLED], finalSlots: [pending] })]);

    await statuses.refreshCompetition('playoffs');

    expect(competitionMoves.map(({ move }) => move.to)).toEqual([{ status: SeasonCompetitionStatus.COMPLETED, championParticipantId: null }]);
    expect(raised).toEqual([expect.objectContaining({ kind: ProviderSyncFindingKind.CHAMPION_UNDETERMINED, severity: ProviderSyncFindingSeverity.WARNING, seasonSlotId: 'final', sportEventId: null })]);
  });

  it('clears the champion when the competition reopens', async () => {
    const { statuses, competitionMoves } = service([competition({
      status: SeasonCompetitionStatus.COMPLETED, championParticipantId: 'champion', realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS], finalSlots: [decidedFinal('champion')],
    })]);

    await statuses.refreshCompetition('playoffs');

    expect(competitionMoves.map(({ move }) => move.to)).toEqual([{ status: SeasonCompetitionStatus.IN_PROGRESS, championParticipantId: null }]);
  });
});

describe('SeasonCompetitionStatusService.refreshCompetitions', () => {
  it('refreshes the one competition named, those whose FINAL the event plays, or every one of the Season, adding up what moved', async () => {
    const competitions = () => [
      competition({ realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS], finalSlots: [decidedFinal('a')] }),
      competition({ seasonCompetitionId: 'regular', realSlotStatuses: [SeasonSlotStatus.IN_PROGRESS] }),
    ];

    await expect(service(competitions()).statuses.refreshCompetitions({ of: SeasonCompetitionRefreshOf.COMPETITION, sportLeagueId: 'league-1', seasonCompetitionId: 'regular' })).resolves.toEqual({ changedCount: 1 });
    await expect(service(competitions()).statuses.refreshCompetitions({ of: SeasonCompetitionRefreshOf.EVENT_FINALS, sportEventId: 'final-event' })).resolves.toEqual({ changedCount: 1 });
    await expect(service(competitions()).statuses.refreshCompetitions({ of: SeasonCompetitionRefreshOf.SEASON, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' })).resolves.toEqual({ changedCount: 2 });
  });
});

describe('SeasonCompetitionStatusService.refreshPhase', () => {
  const phase = (overrides: Partial<SeasonPhaseStatusState> = {}): SeasonPhaseStatusState => ({
    seasonPhaseId: 'postseason', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', status: SeasonCompetitionStatus.IN_PROGRESS,
    playedCompetitionStatuses: [SeasonCompetitionStatus.COMPLETED], ...overrides,
  });

  it('completes a phase whose played competitions have, with the year close in the same write, and writes nothing when nothing moved or the phase is gone', async () => {
    const { statuses, phaseMoves } = service([], [phase()]);

    await expect(statuses.refreshPhase('postseason')).resolves.toEqual({ changedCount: 1 });
    await expect(statuses.refreshPhase('postseason')).resolves.toEqual({ changedCount: 0 });
    await expect(statuses.refreshPhase('gone')).resolves.toEqual({ changedCount: 0 });

    expect(phaseMoves).toEqual([{
      id: 'postseason', to: SeasonCompetitionStatus.COMPLETED,
      jobs: [expect.objectContaining({ type: BackgroundJobType.CLOSE_SEASON_CHAMPIONSHIP_YEARS, payload: { sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1' } })],
    }]);
  });

  it('writes nothing when another writer moved the phase first', async () => {
    const { statuses, movedElsewhere, phaseMoves } = service([], [phase()]);
    movedElsewhere.add('postseason');

    await expect(statuses.refreshPhase('postseason')).resolves.toEqual({ changedCount: 0 });
    expect(phaseMoves).toEqual([]);
  });
});
