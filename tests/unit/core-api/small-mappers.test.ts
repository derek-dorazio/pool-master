/**
 * The short mappers (#1481): each one's nullable and optional fields, its rollups and its dates,
 * one named case per branch.
 */
import { AWAY_SIDE, HOME_SIDE, legacyMatch, MatchSide, type HomeAwayFields } from '../../support/match-sides';
import { expect } from '@jest/globals';
import type { LeaguePaymentRecord, PayerPaymentRecord } from '@poolmaster/shared/db';
import {
  compareByEnumOrder,
  ContestStatus,
  explicitOrderValues,
  LeaguePaymentKind,
  LeaguePlan,
  PlanCap,
  PlanFeature,
  PlanFeatureGroupOrder,
  PlanFeatureOrder,
  ProviderCode,
  ProviderSyncKind,
  Sport,
  SurvivorWeekOutcome,
  getSportDefinition,
  type SportConfig,
  type SportEventRoundMatch,
  HomeAway,
  MatchEnding,
  MatchSideOutcome,
  PeriodKind,
  PeriodUnit,
  ContestType,
  EmailSkipReason,
  GameSideStatus,
  RaceResultRowError,
  SportEventParticipantStatus,
} from '@poolmaster/shared/domain';
import { SportLeaguePositionDtoSchema } from '@poolmaster/shared/dto';
import { buildBracketLeaderboard, buildContest, buildEmailMessage, buildLeague, buildPickEmLeaderboard, buildProviderMapping, buildSportLeague, buildSurvivorLeaderboard, buildUser } from '../../factories';
import { ALL_CONTESTS_PROFILE, STANDARD_PROFILE } from '../../support/points-profiles';
import { toAuthResponse, toTokenRefreshResponse } from '../../../packages/core-api/src/mappers/auth.mapper';
import { toLeaguePaymentListResponse, toUserPaymentListResponse } from '../../../packages/core-api/src/mappers/billing.mapper';
import {
  toBracketLeaderboardSnapshotResponse,
} from '../../../packages/core-api/src/mappers/bracket-leaderboard.mapper';
import { toEmailTestResponseDto } from '../../../packages/core-api/src/mappers/email-test.mapper';
import { toGamePickPreviewResponse, toGamePicksResponse } from '../../../packages/core-api/src/mappers/game-picks.mapper';
import { mapGolfRoundScorePreviewToDto } from '../../../packages/core-api/src/mappers/golf-scores.mapper';
import { toLeagueDto } from '../../../packages/core-api/src/mappers/leagues.mapper';
import { toLeaguePlanUsageResponse, toPlanFeatureGroupDtos } from '../../../packages/core-api/src/mappers/plans.mapper';
import { toPickEmLeaderboardResponse, toPickEmLeaderboardSnapshotResponse, type PickEmLeaderboardEntryRow } from '../../../packages/core-api/src/mappers/pick-em-leaderboard.mapper';
import { mapRaceResultPreviewToDto } from '../../../packages/core-api/src/mappers/race-results.mapper';
import { toSelectionGroupDto } from '../../../packages/core-api/src/mappers/selections.mapper';
import {
  mapSportLeaguePositionToDto,
  mapSportLeagueToDto,
  mapSportToDto,
  toSeasonSlotStartResponse,
} from '../../../packages/core-api/src/mappers/sport-catalog.mapper';
import { mapSportEventRoundMatchToDto } from '../../../packages/core-api/src/mappers/sport-event-matches.mapper';
import { toSquaresBoardResponse } from '../../../packages/core-api/src/mappers/squares.mapper';
import { toSurvivorLeaderboardResponse, toSurvivorLeaderboardSnapshotResponse } from '../../../packages/core-api/src/mappers/survivor-leaderboard.mapper';
import type { GolfScorePreviewRow } from '../../../packages/core-api/src/modules/scoring-families/stroke-play/stroke-play-result-service';
import type { PlanEntitlements } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import type { ParticipantRowResolution } from '../../../packages/core-api/src/modules/sport-catalog/participant-row-resolver';
import type { RaceResultPreviewRow } from '../../../packages/core-api/src/modules/scoring-families/finish-position/race-result-service';
import type { GamePickGame, GamePicksView, GamesPreview } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { expectDefined } from '../../support/expect-defined';
import type { SquaresBoard } from '../../../packages/core-api/src/modules/selections/squares-service';
import type { SelectionGroup } from '../../../packages/core-api/src/modules/selections/types';
import type { SportLeagueSummary } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { weekRoundSlot } from '../../support/round-slots';

const AT = new Date('2026-03-01T12:00:00.000Z');
const ISO = AT.toISOString();

function match(overrides: HomeAwayFields & Partial<SportEventRoundMatch> = {}): SportEventRoundMatch {
  return legacyMatch({
    id: 'm1',
    sportEventId: 'e1',
    roundNumber: 1,
    slot: weekRoundSlot(),
    matchNumber: 3,
    homeSportEventParticipantId: 'h',
    awaySportEventParticipantId: 'a',
    isNeutralSite: false,
    scheduledDate: AT,
    status: 'SCHEDULED',
    winnerSide: null,
    homeScore: null,
    awayScore: null,
    homeShootoutScore: null,
    awayShootoutScore: null,
    ending: MatchEnding.PLAYED,
    advancesToMatchId: null,
    advancesToSide: null,
    homeSpread: null,
    periodScores: [],
    ...overrides,
  });
}

describe('mapSportLeaguePositionToDto', () => {
  it('gives a position its code, display order, field eligibility and each provider\'s code for it, in the order read', () => {
    const position = {
      id: '11111111-1111-4111-8111-111111111111', code: 'QB', displayOrder: 1, isFieldEligible: true,
      providerCodes: [
        { providerCode: 'QB', provider: ProviderCode.BALLDONTLIE, providerLeagueCode: 'nfl', providerLeagueName: 'NFL' },
        { providerCode: 'Q', provider: ProviderCode.BALLDONTLIE, providerLeagueCode: 'nfl', providerLeagueName: 'NFL' },
      ],
    };

    expect(SportLeaguePositionDtoSchema.parse(mapSportLeaguePositionToDto(position))).toEqual(position);
  });
});

describe('mapSportEventRoundMatchToDto', () => {
  it('sends the scheduled date as ISO, each side with its team, outcome, summed score and spread, and Game 1\'s side results with where each played and their running period scores', () => {
    const dto = mapSportEventRoundMatchToDto(match({
      status: 'COMPLETED',
      winnerSide: MatchSide.HOME,
      homeScore: 10,
      awayScore: 3,
      homeSpread: -3.5,
      periodScores: [{ periodNumber: 1, homeScore: 7, awayScore: 3 }],
    }));

    expect(dto.scheduledDate).toBe(ISO);
    expect(dto.sides).toEqual([
      { sideNumber: AWAY_SIDE, sportEventParticipantId: 'a', outcome: MatchSideOutcome.LOST, score: 3, spread: 3.5 },
      { sideNumber: HOME_SIDE, sportEventParticipantId: 'h', outcome: MatchSideOutcome.WON, score: 10, spread: null },
    ]);
    expect(dto.games.map((game) => [game.gameNumber, game.isFinal, game.sideResults])).toEqual([[1, true, [
      { sideNumber: AWAY_SIDE, score: 3, homeAway: HomeAway.AWAY, shootoutScore: null, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 3 }] },
      { sideNumber: HOME_SIDE, score: 10, homeAway: HomeAway.HOME, shootoutScore: null, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] },
    ]]]);
  });

  it('sends a level knockout game\'s shoot-out apart from its score and its periods', () => {
    const dto = mapSportEventRoundMatchToDto(match({ status: 'COMPLETED', winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 3, awayShootoutScore: 4 }));

    expect(expectDefined(dto.games[0]).sideResults.map((result) => [result.sideNumber, result.score, result.shootoutScore, result.periodScores])).toEqual([
      [AWAY_SIDE, 1, 4, []],
      [HOME_SIDE, 1, 3, []],
    ]);
  });

  it('sends where the winner moves on to as the next match and its side number, and none for the final', () => {
    expect(mapSportEventRoundMatchToDto(match({ advancesToMatchId: 'm9', advancesToSide: MatchSide.AWAY })).advancesTo).toEqual({ matchId: 'm9', sideNumber: AWAY_SIDE });
    expect(mapSportEventRoundMatchToDto(match()).advancesTo).toBeNull();
  });

  it('sends an unscheduled game\'s date as null', () => {
    expect(mapSportEventRoundMatchToDto(match({ scheduledDate: null })).scheduledDate).toBeNull();
  });

  it('sends a completed game\'s result time as ISO, and a game without a result\'s as null (#1889)', () => {
    expect(mapSportEventRoundMatchToDto(match({ status: 'COMPLETED', completedAt: AT })).completedAt).toBe(ISO);
    expect(mapSportEventRoundMatchToDto(match({ completedAt: null })).completedAt).toBeNull();
  });

  it('sends no games and no side scores for a match that has no Game 1 yet', () => {
    const dto = mapSportEventRoundMatchToDto({ ...match(), games: [] });

    expect([dto.games, dto.sides.map((side) => side.score)]).toEqual([[], [null, null]]);
  });

  it('sends a side with no result in Game 1 as 0 in the other side\'s running period scores, and no side result of its own', () => {
    const played = match({ periodScores: [{ periodNumber: 1, homeScore: 7, awayScore: 3 }] });
    const homeOnly = { ...played, games: played.games.map((game) => ({ ...game, sideResults: game.sideResults.filter((result) => result.sideNumber === HOME_SIDE) })) };

    expect(expectDefined(mapSportEventRoundMatchToDto(homeOnly).games[0]).sideResults.map((result) => [result.sideNumber, result.periodScores])).toEqual([
      [HOME_SIDE, [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }]],
    ]);
  });
});

describe('toPickEmLeaderboardResponse', () => {
  function entry(entryId: string, position: number, weekPosition: number): PickEmLeaderboardEntryRow {
    return {
      entryId, entryName: entryId, entryNumber: 1, squadId: `squad-${entryId}`, squadName: entryId, position, displayPosition: String(position), totalPoints: 10,
      weeks: [{ contestSeasonSlotId: 'week-1', sportEventId: 'event-1', submitted: true, points: 5, position: weekPosition, displayPosition: String(weekPosition), weeklyWinner: weekPosition === 1, correctPickCount: 5, missedPicks: [] }],
      currentWeekPicks: [],
    };
  }

  it('marks an entry tied when another entry shares its season place, and a week tied when another entry shares its place that week', () => {
    const response = toPickEmLeaderboardResponse({
      contestId: 'contest-1', currentWeekId: 'week-1', currentWeekLive: true, mode: 'STRAIGHT_UP', againstTheSpread: false, rankedTopN: null, weeks: [],
      entries: [entry('a', 1, 2), entry('b', 1, 2), entry('c', 3, 1)], currentWeekGames: [],
    });

    expect(response.entries.map((row) => [row.entryId, row.tied, row.weeks[0]?.tied])).toEqual([['a', true, true], ['b', true, true], ['c', false, false]]);
  });
});

describe('toSquaresBoardResponse', () => {
  const board = (digits: SquaresBoard['digits']): SquaresBoard => ({
    contest: buildContest({ id: 'c1', status: ContestStatus.OPEN }),
    maxSquaresPerEntry: 10,
    periods: { unit: PeriodUnit.QUARTER, count: 4 },
    match: match(),
    game: match().games[0],
    scoreLines: { row: { periods: [null, null, null, null], total: null }, column: { periods: [null, null, null, null], total: null }, livePeriodNumber: null },
    liveBox: null,
    rowTeamName: null,
    columnTeamName: 'Home',
    claimsOpen: true,
    drawOpen: false,
    boxes: [],
    digits,
    winners: [],
    entries: [],
  });

  it('sends an undrawn board\'s digits as null', () => {
    const dto = toSquaresBoardResponse(board(null));

    expect(dto.digits).toBeNull();
    expect(dto).toEqual(expect.objectContaining({ contestId: 'c1', contestStatus: ContestStatus.OPEN, rowTeamName: null, columnTeamName: 'Home' }));
  });

  it('sends a drawn board\'s digits as copies with the draw time as ISO', () => {
    const rowDigits = [1, 2, 3];
    const dto = toSquaresBoardResponse(board({ contestId: 'c1', seed: 'seed-1', rowDigits, columnDigits: [4, 5], drawnByUserId: null, drawnAt: AT }));

    expect(dto.digits).toEqual({ rowDigits: [1, 2, 3], columnDigits: [4, 5], drawnAt: ISO });
    expect(dto.digits?.rowDigits).not.toBe(rowDigits);
  });

  it('sends each winner with its moment, side 1\'s score as the row\'s and side 2\'s as the column\'s, and the board\'s Game by id', () => {
    const winner = { periodNumber: 2, isFinal: false, rowScore: 7, columnScore: 14, rowIndex: 7, columnIndex: 4, contestEntryId: 'e1', entryName: 'Pat' };
    const dto = toSquaresBoardResponse({ ...board(null), winners: [winner] });

    expect(dto.winners).toEqual([winner]);
    expect(dto.sportEventRoundMatchGameId).toBe(match().games[0]?.id);
  });
});

describe('the upload previews count each resolution in their rollup', () => {
  it('counts a race result preview\'s matched, unresolved, ambiguous and invalid rows', () => {
    const row = (resolution: ParticipantRowResolution, rowError: RaceResultRowError | null): RaceResultPreviewRow => ({
      row: { participantId: 'x', resultStatus: GameSideStatus.FINISHED, finishPosition: 1, startPosition: null },
      resolution,
      sportEventParticipantId: null,
      participantName: null,
      rowError,
      change: null,
      before: null,
      after: { resultStatus: GameSideStatus.FINISHED, finishPosition: 1, startPosition: null, isOfficial: false },
    });

    const dto = mapRaceResultPreviewToDto({
      rows: [row('MATCHED', null), row('MATCHED', null), row('UNRESOLVED', RaceResultRowError.DUPLICATE_PARTICIPANT), row('AMBIGUOUS', null)],
      orderErrors: [],
    });

    expect(dto.rollup).toEqual({ total: 4, matched: 2, unresolved: 1, ambiguous: 1, invalid: 1 });
    expect(dto.rows[2]).toEqual(expect.objectContaining({ resolution: 'UNRESOLVED', rowError: RaceResultRowError.DUPLICATE_PARTICIPANT }));
  });

  it('counts a golf score preview\'s matched, unresolved and ambiguous rows', () => {
    const row = (resolution: ParticipantRowResolution): GolfScorePreviewRow => ({
      row: { participantId: 'x', strokes: 70, scoreToPar: -2, status: GameSideStatus.FINISHED },
      resolution,
      sportEventParticipantId: null,
      participantName: null,
      change: 'UNCHANGED',
      before: null,
      after: { strokes: 70, scoreToPar: -2, thru: null, status: GameSideStatus.FINISHED },
    });

    const dto = mapGolfRoundScorePreviewToDto([row('MATCHED'), row('UNRESOLVED'), row('AMBIGUOUS'), row('AMBIGUOUS')]);

    expect(dto.rollup).toEqual({ total: 4, matched: 1, unresolved: 1, ambiguous: 2 });
    expect(dto.rows).toHaveLength(4);
  });
});

describe('billing mappers', () => {
  it('names a league payment\'s payer and sends a payment with no payer left as null', () => {
    const payment = (payer: LeaguePaymentRecord['payer']): LeaguePaymentRecord => ({
      id: 'p1',
      kind: LeaguePaymentKind.CONTEST_EXPANSION_GRANT,
      contest: null,
      payer,
      amountCents: 500,
      description: 'More entries',
      grantReason: 'Charity',
      paidAt: AT,
    });

    const dto = toLeaguePaymentListResponse([
      payment({ id: 'u1', firstName: 'Ada', lastName: 'Lovelace', username: 'ada', email: 'ada@example.test' }),
      payment(null),
    ]);

    expect(dto.payments.map((line) => line.payer)).toEqual([{ id: 'u1', name: 'Ada Lovelace' }, null]);
    expect(dto.payments.map((line) => line.grantReason)).toEqual(['Charity', 'Charity']);
    expect(dto.payments[0].paidAt).toBe(ISO);
  });

  it('sends a payer\'s payments with a copy of each one\'s league', () => {
    const league = { id: 'l1', name: 'Office', leagueCode: 'ABC' };
    const record: PayerPaymentRecord = { id: 'p1', league, amountCents: 900, description: 'Pro', paidAt: AT };

    const [line] = toUserPaymentListResponse([record]).payments;

    expect(line).toEqual({ id: 'p1', paidAt: ISO, amountCents: 900, description: 'Pro', league });
    expect(line.league).not.toBe(league);
  });
});

describe('toEmailTestResponseDto', () => {
  it('sends a sent message\'s missing skip reason and error as null', () => {
    expect(toEmailTestResponseDto(buildEmailMessage({ status: 'SENT' })))
      .toEqual({ status: 'SENT', skipReason: null, error: null });
  });

  it('sends a skipped or failed message\'s reason and last error', () => {
    expect(toEmailTestResponseDto(buildEmailMessage({ status: 'FAILED', skipReason: EmailSkipReason.EMAIL_DISABLED, lastError: 'boom' })))
      .toEqual({ status: 'FAILED', skipReason: EmailSkipReason.EMAIL_DISABLED, error: 'boom' });
  });
});

describe('auth mappers', () => {
  const tokens = { accessToken: 'a', refreshToken: 'r', csrfToken: 'c', sessionId: 's' };

  it('answers a sign-in with the user and the tokens, never the session id', () => {
    const user = buildUser({ id: 'u1' });

    const dto = toAuthResponse(user, tokens);

    expect(dto.tokens).toEqual({ accessToken: 'a', refreshToken: 'r', csrfToken: 'c' });
    expect(dto.user.id).toBe('u1');
  });

  it('answers a refresh with the new tokens, never the session id', () => {
    expect(toTokenRefreshResponse(tokens)).toEqual({ accessToken: 'a', refreshToken: 'r', csrfToken: 'c' });
  });
});

describe('toPlanFeatureGroupDtos', () => {
  it('lists the groups in their declared order and each group\'s features in PlanFeatureOrder, every feature in exactly one group', () => {
    const groups = toPlanFeatureGroupDtos();

    expect(groups.map((entry) => entry.group)).toEqual(explicitOrderValues(PlanFeatureGroupOrder));
    expect(groups.map((entry) => entry.group)).toEqual(['EMAILS', 'CHAMPIONSHIPS', 'HISTORY']);
    for (const { features } of groups) expect(features).toEqual([...features].sort(compareByEnumOrder(PlanFeatureOrder)));
    expect(groups.flatMap((entry) => entry.features).sort()).toEqual(Object.values(PlanFeature).sort());
  });
});

describe('toLeagueDto', () => {
  const entitlements: PlanEntitlements = {
    plan: LeaguePlan.PRO,
    caps: { [PlanCap.ENTRIES_PER_CONTEST]: 5, [PlanCap.SPORTS_LEAGUES_PER_YEAR]: null },
    features: new Set([PlanFeature.EMAIL_CONTEST_RESULTS, PlanFeature.EMAIL_CONTEST_OPENED]),
    switchedOff: new Set([PlanFeature.CUP_STANDINGS]),
    commissionerSelectable: true,
  };
  const league = (description: string | undefined) => buildLeague({
    leagueCode: 'ABC',
    name: 'Office',
    description,
    createdAt: AT,
    planRenewsAt: AT,
  });

  it('sends the plan\'s features and switched-off features in the published order, the league\'s switches, and its counts as given', () => {
    const dto = toLeagueDto(league('Our pool'), entitlements, { memberCount: 4, activeContestCount: 2 }, AT);

    expect(dto.planEntitlements).toEqual({
      plan: LeaguePlan.PRO,
      caps: { [PlanCap.ENTRIES_PER_CONTEST]: 5, [PlanCap.SPORTS_LEAGUES_PER_YEAR]: null },
      features: [PlanFeature.EMAIL_CONTEST_OPENED, PlanFeature.EMAIL_CONTEST_RESULTS],
      switchedOff: [PlanFeature.CUP_STANDINGS],
      commissionerSelectable: true,
    });
    expect(dto).toEqual(expect.objectContaining({ championshipSwitch: 'ON', cupsSwitch: 'ON' }));
    expect(dto).toEqual(expect.objectContaining({ description: 'Our pool', memberCount: 4, activeContestCount: 2, planRenewsAt: ISO, giftEndsAt: ISO }));
  });

  it('sends giftEndsAt as null when no gift runs, even with a renewal date ahead', () => {
    expect(toLeagueDto(league(undefined), entitlements, { memberCount: 0, activeContestCount: 0 }, null)).toEqual(expect.objectContaining({ planRenewsAt: ISO, giftEndsAt: null }));
  });

  it('sends a league with no description as null', () => {
    expect(toLeagueDto(league(undefined), entitlements, { memberCount: 0, activeContestCount: 0 }, null).description).toBeNull();
  });

  it('sends the points and championship profiles the league is on, by id', () => {
    const dto = toLeagueDto(league(undefined), entitlements, { memberCount: 0, activeContestCount: 0 }, null);
    expect([dto.platformPointsProfileId, dto.platformChampionshipProfileId]).toEqual([STANDARD_PROFILE.id, ALL_CONTESTS_PROFILE.id]);
  });
});

describe('toSelectionGroupDto', () => {
  it('sends a participant\'s status always, its omitted price, ranking and order as null, and lists the selected ids', () => {
    const group: SelectionGroup = {
      groupId: 'g1',
      groupName: 'Tier 1',
      groupNumber: 1,
      picksFromGroup: 1,
      participants: [
        { sportEventParticipantId: 'sep1', participantId: 'p1', participantName: 'One', status: SportEventParticipantStatus.ACTIVE, seedNumber: null, isAvailable: true, isSelected: true },
        {
          sportEventParticipantId: 'sep2',
          participantId: 'p2',
          participantName: 'Two',
          status: SportEventParticipantStatus.WITHDRAWN,
          price: 12,
          ranking: 3,
          seedNumber: 2,
          orderIndex: 1,
          isAvailable: false,
          isSelected: false,
        },
      ],
    };

    const dto = toSelectionGroupDto(group);

    expect(dto.selectedParticipantIds).toEqual(['sep1']);
    expect(dto.participants[0]).toEqual(expect.objectContaining({ status: SportEventParticipantStatus.ACTIVE, price: null, ranking: null, orderIndex: null }));
    expect(dto.participants[1]).toEqual(expect.objectContaining({ status: SportEventParticipantStatus.WITHDRAWN, price: 12, ranking: 3, orderIndex: 1 }));
  });
});

describe('sport catalog mappers', () => {
  it('sends a sport with its dates as ISO', () => {
    const sport: SportConfig = { id: 's1', sport: 'GOLF', urlSegment: 'golf', displayOrder: 1, createdAt: AT, updatedAt: AT };

    expect(mapSportToDto(sport)).toEqual({ id: 's1', sport: 'GOLF', urlSegment: 'golf', displayOrder: 1, createdAt: ISO, updatedAt: ISO });
  });

  it('sends a sport league with its counts, its sport\'s name, and the ways of picking its own templates offer', () => {
    const offered = [ContestType.PICK_EM, ContestType.SURVIVOR];
    const summary: SportLeagueSummary = {
      ...buildSportLeague({ id: 'sl1', sportId: 's1', name: 'NFL', createdAt: AT, updatedAt: AT }),
      sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportDisplayOrder: 1, participantCount: 32, sportEventCount: 18, contestTypes: offered,
    };

    const dto = mapSportLeagueToDto(summary);

    expect(dto).toEqual(expect.objectContaining({ participantCount: 32, sportEventCount: 18, createdAt: ISO }));
    expect(dto.sportName).toBe(getSportDefinition(Sport.FOOTBALL).name);
    expect(dto.contestTypes).toEqual(offered);
    expect(dto.contestTypes).not.toBe(offered);
  });

  it('sends a sport league\'s sync rows, each kind with a copy of its mapping with the provider\'s name and without its Provider row id, and none for a league not synced', () => {
    const base: SportLeagueSummary = {
      ...buildSportLeague({ id: 'sl1', sportId: 's1', name: 'NFL', createdAt: AT, updatedAt: AT }),
      sport: Sport.FOOTBALL, sportUrlSegment: 'football', sportDisplayOrder: 1, participantCount: 0, sportEventCount: 0, contestTypes: [],
    };
    const mapping = buildProviderMapping({ providerLeagueCode: 'nfl', providerLeagueName: 'NFL' });

    const synced = mapSportLeagueToDto({ ...base, syncProviders: [{ syncKind: ProviderSyncKind.EVENTS, mapping }, { syncKind: ProviderSyncKind.SCORES, mapping }] });

    expect(synced.syncProviders).toStrictEqual([ProviderSyncKind.EVENTS, ProviderSyncKind.SCORES].map((syncKind) => ({
      syncKind,
      mapping: {
        id: mapping.id, providerLeagueId: mapping.providerLeagueId, providerLeagueCode: 'nfl', providerLeagueName: 'NFL',
        providerCode: mapping.providerCode, providerName: 'BALLDONTLIE',
      },
    })));
    expect(mapSportLeagueToDto({ ...base, syncProviders: [] }).syncProviders).toEqual([]);
  });
});

describe('the stored leaderboards answer with the board they hold', () => {
  it('a bracket, pick\'em and survivor snapshot each answers with its board unchanged', () => {
    const bracket = buildBracketLeaderboard();
    const pickEm = buildPickEmLeaderboard();
    const survivor = buildSurvivorLeaderboard();

    expect(toBracketLeaderboardSnapshotResponse({ board: bracket })).toBe(bracket);
    expect(toPickEmLeaderboardSnapshotResponse({ board: pickEm })).toBe(pickEm);
    expect(toSurvivorLeaderboardSnapshotResponse({ board: survivor })).toBe(survivor);
  });
});

describe('toSurvivorLeaderboardResponse', () => {
  it('sends each shown pick\'s game with its kickoff as an ISO time, a game with no kickoff as null, and a week with no shown pick as no game', () => {
    const game = {
      opponent: 'Raiders', opponentShortName: 'LV', sideNumber: HOME_SIDE, homeAway: HomeAway.HOME,
      status: 'SCHEDULED' as const, teamScore: null, opponentScore: null,
    };
    const week = { contestSeasonSlotId: 'slot-e1', sportEventId: 'e1', roundNumber: 1, outcome: null, team: 'Chiefs', teamShortName: 'KC' };
    const response = toSurvivorLeaderboardResponse({
      contestId: 'c1',
      rules: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true },
      currentWeekId: null,
      currentWeekLive: false,
      weeks: [],
      entries: [{
        entryId: 'n1', entryName: 'Sharks 1', entryNumber: 1, squadId: 's1', squadName: 'Sharks', alive: true,
        eliminatedInSlotId: null, weeksSurvived: 0, livesLeft: 1, livesLost: 0, position: 1, displayPosition: '1',
        weeks: [
          { ...week, game: { ...game, scheduledDate: AT } },
          { ...week, game: { ...game, scheduledDate: null } },
          { ...week, team: null, teamShortName: null, game: null },
        ],
      }],
    });

    expect(response.entries[0]?.weeks.map((shown) => (shown.game === null ? 'no game' : shown.game.scheduledDate))).toEqual([ISO, null, 'no game']);
  });
});

describe('toGamePicksResponse', () => {
  const game = (overrides: Partial<GamePickGame>): GamePickGame => ({
    match: match(),
    kickoff: AT,
    kickoffScheduled: true,
    locksAt: null,
    sides: [
      { sideNumber: AWAY_SIDE, homeAway: HomeAway.AWAY, team: null, score: null, outcome: MatchSideOutcome.PENDING, predictedTeam: { sportEventParticipantId: 'a', participantId: 'pa', name: 'Away', shortName: null, seedNumber: null }, predictedFedSeat: null, spread: null, pollRank: null },
      { sideNumber: HOME_SIDE, homeAway: HomeAway.HOME, team: null, score: null, outcome: MatchSideOutcome.PENDING, predictedTeam: { sportEventParticipantId: 'h', participantId: 'ph', name: 'Home', shortName: null, seedNumber: null }, predictedFedSeat: null, spread: null, pollRank: null },
    ],
    locked: false,
    inSlate: true,
    revealed: false,
    pick: null,
    pickScore: null,
    survivorOutcome: null,
    ...overrides,
  });
  const view = (games: GamePickGame[], submittedAt: Date | null, slate: GamePicksView['slate'] = null): GamePicksView => ({
    contestId: 'c1',
    entryId: 'en1',
    entryName: 'Mine',
    sportEventId: 'e1',
    contestType: 'PICK_EM',
    mode: null,
    againstTheSpread: false,
    survivor: null,
    status: 'DRAFT',
    submittedAt,
    picksCloseAt: AT,
    ownEntry: true,
    canSubmit: true,
    pickedCount: 1,
    gameCount: 3,
    tiebreakerMatchId: null,
    tiebreakerValue: null,
    tiebreaker: { kind: 'GAME_TOTAL_POINTS', min: 0, max: 999 },
    points: null,
    maxPossiblePoints: null,
    games,
    slate,
    contestSeasonSlotId: 'week-1',
    missedWeek: false,
    canEdit: true,
    confidenceCount: null,
    confidenceValues: [],
    voidedPicks: [],
  });
  const pick: GamePickGame['pick'] = { id: 'pick-h', contestEntryId: 'en1', sportEventRoundMatchId: 'm1', sportEventParticipantId: 'h', fedSeasonSeatId: null, confidence: 2, pickedAt: AT, void: null, createdAt: AT, updatedAt: AT };

  it('sends a ranked pick\'em\'s slate with its top N and the time its poll set it, and no slate for an unranked contest', () => {
    expect(toGamePicksResponse(view([], null, { rankedTopN: 25, setAt: AT })).slate).toEqual({ rankedTopN: 25, setAt: ISO });
    expect(toGamePicksResponse(view([], null, { rankedTopN: 25, setAt: null })).slate).toEqual({ rankedTopN: 25, setAt: null });
    expect(toGamePicksResponse(view([], null)).slate).toBeNull();
  });

  it('sends a game with no pick as a null pick, and the contest\'s tiebreaker with its range', () => {
    const dto = toGamePicksResponse(view([game({})], null));

    expect(dto.tiebreaker).toEqual({ kind: 'GAME_TOTAL_POINTS', min: 0, max: 999 });
    expect(dto.games[0]).toEqual(expect.objectContaining({ sportEventRoundMatchId: 'm1', matchNumber: 3, kickoff: ISO, pick: null }));
  });

  it('sends an unscored pick\'s outcome and points as null', () => {
    const dto = toGamePicksResponse(view([game({ pick })], AT));

    expect(dto.games[0].pick).toEqual({
      sportEventParticipantId: 'h', fedSeasonSeatId: null, sideNumber: HOME_SIDE, confidence: 2, pickedAt: ISO, outcome: null, points: null, survivorOutcome: null,
    });
  });

  it('sends each side with where it plays, and a pick\'s side as the side its team is predicted on, none for a team on no side', () => {
    const elsewhere: GamePickGame['pick'] = { id: 'pick-x', contestEntryId: 'en1', sportEventRoundMatchId: 'm2', sportEventParticipantId: 'x', fedSeasonSeatId: null, confidence: null, pickedAt: AT, void: null, createdAt: AT, updatedAt: AT };

    const dto = toGamePicksResponse(view([game({ pick }), game({ pick: elsewhere })], AT));

    expect(dto.games[0].sides.map((side) => [side.sideNumber, side.homeAway])).toEqual([[AWAY_SIDE, HomeAway.AWAY], [HOME_SIDE, HomeAway.HOME]]);
    expect(dto.games.map((each) => each.pick?.sideNumber)).toEqual([HOME_SIDE, null]);
  });

  it('sends a survivor pick\'s week outcome as the season decided it', () => {
    const dto = toGamePicksResponse(view([game({ pick, survivorOutcome: SurvivorWeekOutcome.LIFE_LOST })], AT));

    expect(dto.games[0].pick?.survivorOutcome).toBe(SurvivorWeekOutcome.LIFE_LOST);
  });

  it('sends a scored pick\'s outcome and points', () => {
    const pickScore: GamePickGame['pickScore'] = { outcome: 'CORRECT', points: 2 };

    const dto = toGamePicksResponse(view([game({ pick, pickScore })], AT));

    expect(dto.games[0].pick).toEqual(expect.objectContaining({ outcome: 'CORRECT', points: 2 }));
  });
});

describe('toGamePickPreviewResponse', () => {
  it('sends a setup\'s pick preview with its games and counts', () => {
    const preview: GamesPreview = {
      sportEventId: 'e1',
      contestType: 'PICK_EM',
      mode: null,
      againstTheSpread: false,
      pickedCount: 0,
      gameCount: 0,
      tiebreakerMatchId: null,
      games: [],
      slate: null,
      confidenceCount: null,
      confidenceValues: [],
    };

    const dto = toGamePickPreviewResponse(preview);

    expect(dto).toEqual(expect.objectContaining({ sportEventId: 'e1', pickedCount: 0, gameCount: 0, games: [] }));
  });
});

describe('toLeaguePlanUsageResponse', () => {
  it('answers no fullest contest and zero use for a league with nothing open, and carries a move\'s warnings through', () => {
    const empty = toLeaguePlanUsageResponse({ years: [], openContests: [] }, []);
    expect(empty).toEqual({ years: [], openContests: [], fullestOpenContest: null, capUsage: { ENTRIES_PER_CONTEST: 0, SPORTS_LEAGUES_PER_YEAR: 0 }, planChanges: [] });

    const over = { contestId: 'c-1', name: 'Big', entryCount: 40 };
    const dto = toLeaguePlanUsageResponse(
      { years: [{ championshipYear: 2026, sportLeagueIds: ['sl-1', 'sl-2'] }], openContests: [over] },
      [{
        plan: LeaguePlan.FREE,
        selectable: true,
        isUpgrade: false,
        entriesLimit: 20,
        contestsOverEntries: [over],
        sportLeaguesOver: { championshipYear: 2026, sportLeagueIds: ['sl-1', 'sl-2'], limit: 1 },
        hiddenFeatures: [PlanFeature.CHAMPIONSHIP],
      }],
    );
    expect(dto.fullestOpenContest).toEqual(over);
    expect(dto.planChanges[0]?.sportLeaguesOver).toEqual({ championshipYear: 2026, sportLeagueIds: ['sl-1', 'sl-2'], limit: 1 });
  });
});

describe('toSeasonSlotStartResponse (#3498)', () => {
  it('answers the entered start and what it does, with the lock time as an ISO string, or null where no event plays the slot', () => {
    const answer = (locksAt: Date | null) => toSeasonSlotStartResponse({
      seasonSlotId: 'slot-1', start: { at: new Date('2027-04-08T12:40:00.000Z'), precision: 'DATE_TIME' }, adminOverrideId: 'override-1',
      consequence: { contestCount: locksAt === null ? 0 : 2, locksAt, locksAtOnce: false },
    });

    expect([answer(new Date('2027-04-08T12:35:00.000Z')), answer(null)]).toEqual([
      { seasonSlotId: 'slot-1', startsAt: '2027-04-08T12:40:00.000Z', adminOverrideId: 'override-1', consequence: { contestCount: 2, locksAt: '2027-04-08T12:35:00.000Z', locksAtOnce: false } },
      { seasonSlotId: 'slot-1', startsAt: '2027-04-08T12:40:00.000Z', adminOverrideId: 'override-1', consequence: { contestCount: 0, locksAt: null, locksAtOnce: false } },
    ]);
  });
});
