/**
 * The short mappers (#1481): each one's nullable and optional fields, its rollups and its dates,
 * one named case per branch.
 */
import { AWAY_SIDE, HOME_SIDE, legacyMatch, MatchSide, type HomeAwayFields } from '../../support/match-sides';
import { expect } from '@jest/globals';
import type { LeaguePaymentRecord, PayerPaymentRecord } from '../../../packages/core-api/src/modules/billing/payment-history-service';
import {
  compareByEnumOrder,
  ContestStatus,
  explicitOrderValues,
  LeaguePaymentKind,
  LeaguePlan,
  LeaguePlanPricing,
  ParticipantPickRefusal,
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
  type SportEventRoundMatchResults,
  HomeAway,
  MatchEnding,
  MatchSideOutcome,
  PeriodKind,
  PeriodUnit,
  ContestType,
  EmailSkipReason,
  SportEventParticipantStatus,
  SportEventStatus,
  LeaderboardKind,
} from '@poolmaster/shared/domain';
import { SportLeaguePositionDtoSchema } from '@poolmaster/shared/dto';
import { buildBracketLeaderboard, buildContest, buildEmailMessage, buildLeague, buildProviderMapping, buildSportLeague, buildUser } from '../../factories';
import { ALL_CONTESTS_PROFILE } from '../../support/points-profiles';
import { toAuthResponse, toTokenRefreshResponse } from '../../../packages/core-api/src/mappers/auth.mapper';
import { toLeaguePaymentListResponse, toUserPaymentListResponse } from '../../../packages/core-api/src/mappers/billing.mapper';
import { toBoardReadResponse, toContestTopStandingsResponse } from '../../../packages/core-api/src/mappers/contest-board.mapper';
import { toEmailTestResponseDto } from '../../../packages/core-api/src/mappers/email-test.mapper';
import { toGamePickPreviewResponse, toGamePicksResponse } from '../../../packages/core-api/src/mappers/game-picks.mapper';
import { toLeagueDto } from '../../../packages/core-api/src/mappers/leagues.mapper';
import { toComparedPlanDto, toLeaguePlanUsageResponse, toPlanFeatureGroupDtos } from '../../../packages/core-api/src/mappers/plans.mapper';
import { toPickEmBoard, type PickEmLeaderboardEntryRow } from '../../../packages/core-api/src/mappers/pick-em-leaderboard.mapper';
import { toSelectionGroupDto } from '../../../packages/core-api/src/mappers/selections.mapper';
import {
  mapSportLeaguePositionToDto,
  mapSportLeagueToDto,
  mapSportToDto,
  toSeasonSlotStartResponse,
} from '../../../packages/core-api/src/mappers/sport-catalog.mapper';
import { mapMatchGameToDto, mapSportEventRoundMatchToDto, toGameResultDto, toSquaresGameChoicesResponse } from '../../../packages/core-api/src/mappers/sport-event-matches.mapper';
import { toSquaresBoardResponse } from '../../../packages/core-api/src/mappers/squares.mapper';
import { toLiveSurvivorPick } from '../../../packages/core-api/src/mappers/contest-entry-standing.mapper';
import type { PlanEntitlements } from '../../../packages/core-api/src/modules/plans/plan-entitlements-service';
import type { GamePickGame, GamePicksView, GamesPreview } from '../../../packages/core-api/src/modules/selections/prediction-service';
import { expectDefined } from '../../support/expect-defined';
import type { SquaresBoard } from '../../../packages/core-api/src/modules/selections/squares-service';
import type { SelectionGroup } from '../../../packages/core-api/src/modules/selections/types';
import type { SportLeagueSummary } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { weekGameSidesOf } from '../../../packages/core-api/src/modules/selections/week-games';
import { weekRoundSlot } from '../../support/round-slots';
import { platinumEntitlements } from '../../support/plan-entitlements';

const AT = new Date('2026-03-01T12:00:00.000Z');
const ISO = AT.toISOString();

function match(overrides: HomeAwayFields & Partial<SportEventRoundMatchResults> = {}): SportEventRoundMatchResults {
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
  it('sends the scheduled date as ISO, each side with its team, outcome and spread, and Game 1 with where each side plays it, and no score at any depth', () => {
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
      { sideNumber: AWAY_SIDE, sportEventParticipantId: 'a', outcome: MatchSideOutcome.LOST, spread: 3.5 },
      { sideNumber: HOME_SIDE, sportEventParticipantId: 'h', outcome: MatchSideOutcome.WON, spread: null },
    ]);
    expect(dto.games.map((game) => [game.gameNumber, game.isFinal, game.sides])).toEqual([[1, true, [
      { sideNumber: AWAY_SIDE, homeAway: HomeAway.AWAY },
      { sideNumber: HOME_SIDE, homeAway: HomeAway.HOME },
    ]]]);
    expect(JSON.stringify(dto)).not.toMatch(/score/i);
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

  it('sends no games for a match that has no Game 1 yet', () => {
    const dto = mapSportEventRoundMatchToDto({ ...match(), games: [] });

    expect(dto.games).toEqual([]);
  });
});

describe('toGameResultDto', () => {
  /** Game 1's result of a match, as its read by id answers it. */
  function resultOf({ games }: ReturnType<typeof match>) {
    return toGameResultDto(expectDefined(games[0]));
  }

  it('sends each side\'s score, where it played and its running period scores', () => {
    const result = resultOf(match({ status: 'COMPLETED', winnerSide: MatchSide.HOME, homeScore: 10, awayScore: 3, periodScores: [{ periodNumber: 1, homeScore: 7, awayScore: 3 }] }));

    expect(result.sideResults).toEqual([
      { sideNumber: AWAY_SIDE, score: 3, homeAway: HomeAway.AWAY, shootoutScore: null, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 3 }] },
      { sideNumber: HOME_SIDE, score: 10, homeAway: HomeAway.HOME, shootoutScore: null, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }] },
    ]);
  });

  it('sends a level knockout game\'s shoot-out apart from its score and its periods', () => {
    const dto = resultOf(match({ status: 'COMPLETED', winnerSide: MatchSide.AWAY, homeScore: 1, awayScore: 1, homeShootoutScore: 3, awayShootoutScore: 4 }));

    expect(dto.sideResults.map((result) => [result.sideNumber, result.score, result.shootoutScore, result.periodScores])).toEqual([
      [AWAY_SIDE, 1, 4, []],
      [HOME_SIDE, 1, 3, []],
    ]);
  });

  it('sends a side with no result in Game 1 as 0 in the other side\'s running period scores, and no side result of its own', () => {
    const played = match({ periodScores: [{ periodNumber: 1, homeScore: 7, awayScore: 3 }] });
    const homeOnly = { ...played, games: played.games.map((game) => ({ ...game, sideResults: game.sideResults.filter((result) => result.sideNumber === HOME_SIDE) })) };

    expect(resultOf(homeOnly).sideResults.map((result) => [result.sideNumber, result.periodScores])).toEqual([
      [HOME_SIDE, [{ kind: PeriodKind.REGULAR, periodNumber: 1, score: 7 }]],
    ]);
  });
});

describe('toPickEmBoard', () => {
  function entry(entryId: string, position: number): PickEmLeaderboardEntryRow {
    return {
      entryId, entryName: entryId, entryNumber: 1, squadId: `squad-${entryId}`, squadName: `Team ${entryId}`, position, displayPosition: String(position), podiumPlace: null, totalPoints: 10, correctPickCount: 7, winningInPlayPickCount: 2,
      weeks: [{ contestSeasonSlotId: 'week-1', points: 5, position: 1, displayPosition: '1', correctPickCount: 5 }],
    };
  }

  it('sends each entry\'s place, total and pick counts, tied where another entry shares its place, and no week or pick of it', () => {
    const board = toPickEmBoard({
      contestId: 'contest-1', contestStatus: ContestStatus.ACTIVE, standsLevel: false, currentWeekId: 'week-1', mode: 'STRAIGHT_UP', againstTheSpread: false, rankedTopN: null,
      weeks: [{ contestSeasonSlotId: 'week-1', name: 'Week 1', status: SportEventStatus.IN_PROGRESS, started: true, winnerEntryIds: ['a'] }],
      entries: [entry('a', 1), entry('b', 1), entry('c', 3)],
    });

    expect(board.entries.map((row) => [row.id, row.tied])).toEqual([['a', true], ['b', true], ['c', false]]);
    expect(board.entries[2]).toEqual({
      id: 'c', name: 'c', squad: { id: 'squad-c', name: 'Team c' }, position: 3, tied: false, displayPosition: '3', podiumPlace: null, totalText: '10',
      standing: { kind: LeaderboardKind.PICK_EM, correctPickCount: 7, winningInPlayPickCount: 2 },
    });
    expect(board.weeks).toEqual([{ contestSeasonSlotId: 'week-1', name: 'Week 1', status: SportEventStatus.IN_PROGRESS, started: true }]);
  });
});

describe('toSquaresBoardResponse', () => {
  const board = (digits: SquaresBoard['digits']): SquaresBoard => ({
    contest: buildContest({ id: 'c1', status: ContestStatus.OPEN }),
    maxSquaresPerEntry: 10,
    periods: { unit: PeriodUnit.QUARTER, count: 4 },
    scoringMoments: [1, 2, 3, 4].map((periodNumber) => ({ periodNumber, isFinal: periodNumber === 4 })),
    match: match(),
    game: match().games[0],
    scoreLines: { row: { periods: [null, null, null, null], total: null }, column: { periods: [null, null, null, null], total: null }, livePeriodNumber: null },
    liveBox: null,
    rowTeamName: null,
    columnTeamName: 'Home',
    claimsOpen: true,
    drawOpen: false,
    claimOpensOnEntryId: null,
    boxes: [],
    digits,
    winners: [],
    entries: [],
    times: { answeredAt: AT, checkAgainAt: null },
  });

  it('sends when it answered and when to ask again, null when there is nothing left to watch for', () => {
    expect(toSquaresBoardResponse(board(null))).toMatchObject({ answeredAt: ISO, checkAgainAt: null });
    expect(toSquaresBoardResponse({ ...board(null), times: { answeredAt: AT, checkAgainAt: AT } })).toMatchObject({ answeredAt: ISO, checkAgainAt: ISO });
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

  it('sends each winner with its moment, side 1\'s score as the row\'s and side 2\'s as the column\'s, and the board\'s one Game', () => {
    const winner = { periodNumber: 2, isFinal: false, rowScore: 7, columnScore: 14, rowIndex: 7, columnIndex: 4, contestEntryId: 'e1', entryName: 'Pat' };
    const dto = toSquaresBoardResponse({ ...board(null), winners: [winner] });

    expect(dto.winners).toEqual([winner]);
    expect(dto.game.id).toBe(match().games[0]?.id);
  });
});

describe('one game on every answer that carries it', () => {
  const HOME_AWAY = { [AWAY_SIDE]: HomeAway.HOME, [HOME_SIDE]: HomeAway.AWAY };
  /** A game whose side 1 hosts, or at a neutral site. */
  const played = (isNeutralSite: boolean) => {
    const row = match({ isNeutralSite });
    return isNeutralSite ? row : { ...row, games: row.games.map((game) => ({ ...game, sides: game.sides.map((side) => ({ ...side, homeAway: HOME_AWAY[side.sideNumber] })) })) };
  };

  it.each([
    ['the side playing away first, though it is side 2', false, [2, 1]],
    ['side 1 first at a neutral site', true, [1, 2]],
  ])('names its sides in the same order and agrees on the neutral site: %s', (_, isNeutralSite, order) => {
    const row = played(isNeutralSite);
    const game = expectDefined(row.games[0]);
    const schedule = mapSportEventRoundMatchToDto(row);
    const choice = expectDefined(toSquaresGameChoicesResponse([{ game, match: row }]).games[0]);
    const board = mapMatchGameToDto(game, row);
    const week = weekGameSidesOf(row)(() => null);

    for (const sides of [schedule.sides, expectDefined(schedule.games[0]).sides, choice.sides, board.sideResults, toGameResultDto(game).sideResults, week.sides]) {
      expect(sides.map((side) => side.sideNumber)).toEqual(order);
    }
    expect([schedule.isNeutralSite, choice.isNeutralSite, board.isNeutralSite, week.isNeutralSite]).toEqual([isNeutralSite, isNeutralSite, isNeutralSite, isNeutralSite]);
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

    expect(dto.tokens).toEqual({ accessToken: 'a', csrfToken: 'c' });
    expect(dto.user.id).toBe('u1');
  });

  it('answers a refresh with the new tokens, never the session id', () => {
    expect(toTokenRefreshResponse(tokens)).toEqual({ accessToken: 'a', csrfToken: 'c' });
  });
});

describe('toComparedPlanDto', () => {
  it('answers a plan\'s price kind and what it adds to the plan below, and none of the facts only a league\'s own plan has', () => {
    const dto = toComparedPlanDto({
      plan: LeaguePlan.PRO,
      caps: { [PlanCap.ENTRIES_PER_CONTEST]: 50, [PlanCap.SPORTS_LEAGUES_PER_YEAR]: null },
      features: new Set([PlanFeature.EMAIL_CONTEST_OPENED]),
      switchedOff: new Set([PlanFeature.CUP_STANDINGS]),
      commissionerSelectable: true,
      lockedFeatures: [{ feature: PlanFeature.RECORD_BOOK, unlockedBy: LeaguePlan.PREMIUM }],
      favoriteSportEmailsUnlockedBy: LeaguePlan.PREMIUM,
      pricing: LeaguePlanPricing.FREE_FOR_NOW,
      adds: { comparedWith: LeaguePlan.FREE, caps: [{ cap: PlanCap.SPORTS_LEAGUES_PER_YEAR, limit: null }], features: [PlanFeature.EMAIL_CONTEST_OPENED] },
    });

    expect(dto).toEqual({
      plan: 'PRO',
      caps: { ENTRIES_PER_CONTEST: 50, SPORTS_LEAGUES_PER_YEAR: null },
      features: ['EMAIL_CONTEST_OPENED'],
      commissionerSelectable: true,
      pricing: 'FREE_FOR_NOW',
      adds: { comparedWith: 'FREE', caps: [{ cap: 'SPORTS_LEAGUES_PER_YEAR', limit: null }], features: ['EMAIL_CONTEST_OPENED'] },
    });
  });
});

describe('toPlanFeatureGroupDtos', () => {
  it('lists the groups in their declared order and each group\'s features in PlanFeatureOrder, every feature in exactly one group', () => {
    const groups = toPlanFeatureGroupDtos(platinumEntitlements().featureGroups([]));

    expect(groups.map((entry) => entry.group)).toEqual(explicitOrderValues(PlanFeatureGroupOrder));
    expect(groups.map((entry) => entry.group)).toEqual(['EMAILS', 'CHAMPIONSHIPS', 'HISTORY']);
    for (const { features } of groups) expect(features).toEqual([...features].sort(compareByEnumOrder(PlanFeatureOrder)));
    expect(groups.flatMap((entry) => entry.features).sort()).toEqual(Object.values(PlanFeature).sort());
  });

  it('counts how many of a group\'s features each plan has, and how many the group has', () => {
    const plan = (name: LeaguePlan, features: PlanFeature[]): PlanEntitlements => ({
      plan: name, caps: { ENTRIES_PER_CONTEST: null, SPORTS_LEAGUES_PER_YEAR: null }, features: new Set(features), switchedOff: new Set(), commissionerSelectable: true, lockedFeatures: [], favoriteSportEmailsUnlockedBy: null,
    });
    const history = toPlanFeatureGroupDtos(platinumEntitlements().featureGroups([
      plan(LeaguePlan.FREE, [PlanFeature.EMAIL_CONTEST_OPENED]),
      plan(LeaguePlan.PRO, [PlanFeature.EMAIL_CONTEST_OPENED, PlanFeature.RECORD_BOOK]),
    ])).find((entry) => entry.group === 'HISTORY');

    expect(history?.featureCount).toBe(history?.features.length);
    expect(history?.planCounts).toEqual([{ plan: LeaguePlan.FREE, includedCount: 0 }, { plan: LeaguePlan.PRO, includedCount: 1 }]);
  });
});

describe('toLeagueDto', () => {
  const entitlements: PlanEntitlements = {
    plan: LeaguePlan.PRO,
    caps: { [PlanCap.ENTRIES_PER_CONTEST]: 5, [PlanCap.SPORTS_LEAGUES_PER_YEAR]: null },
    features: new Set([PlanFeature.EMAIL_CONTEST_RESULTS, PlanFeature.EMAIL_CONTEST_OPENED]),
    switchedOff: new Set([PlanFeature.CUP_STANDINGS]),
    commissionerSelectable: true, lockedFeatures: [{ feature: PlanFeature.RECORD_BOOK, unlockedBy: LeaguePlan.PREMIUM }], favoriteSportEmailsUnlockedBy: LeaguePlan.PREMIUM,
  };
  const league = (description: string | undefined) => buildLeague({
    leagueCode: 'ABC',
    name: 'Office',
    description,
    createdAt: AT,
    planRenewsAt: AT,
  });

  it('sends the plan\'s features and switched-off features in the published order, what it leaves out with the plan that unlocks it, and the league\'s switches', () => {
    const dto = toLeagueDto(league('Our pool'), entitlements, AT);

    expect(dto.planEntitlements).toEqual({
      plan: LeaguePlan.PRO,
      caps: { [PlanCap.ENTRIES_PER_CONTEST]: 5, [PlanCap.SPORTS_LEAGUES_PER_YEAR]: null },
      features: [PlanFeature.EMAIL_CONTEST_OPENED, PlanFeature.EMAIL_CONTEST_RESULTS],
      switchedOff: [PlanFeature.CUP_STANDINGS],
      commissionerSelectable: true, lockedFeatures: [{ feature: PlanFeature.RECORD_BOOK, unlockedBy: LeaguePlan.PREMIUM }], favoriteSportEmailsUnlockedBy: LeaguePlan.PREMIUM,
    });
    expect(dto).toEqual(expect.objectContaining({ championshipSwitch: 'ON', cupsSwitch: 'ON' }));
    expect(dto).toEqual(expect.objectContaining({ description: 'Our pool', planRenewsAt: ISO, giftEndsAt: ISO }));
  });

  it('sends giftEndsAt as null when no gift runs, even with a renewal date ahead', () => {
    expect(toLeagueDto(league(undefined), entitlements, null)).toEqual(expect.objectContaining({ planRenewsAt: ISO, giftEndsAt: null }));
  });

  it('sends a league with no description as null', () => {
    expect(toLeagueDto(league(undefined), entitlements, null).description).toBeNull();
  });

  it('sends the championship profile the league is on by id, and no points profile, which the championship profiles read answers', () => {
    const dto = toLeagueDto(league(undefined), entitlements, null);
    expect(dto.platformChampionshipProfileId).toBe(ALL_CONTESTS_PROFILE.id);
    expect(dto).not.toHaveProperty('platformPointsProfileId');
  });
});

describe('toSelectionGroupDto', () => {
  it('sends a participant\'s status and why it cannot be picked always, its omitted price, ranking and order as null, and lists the selected ids', () => {
    const group: SelectionGroup = {
      groupId: 'g1',
      groupName: 'Tier 1',
      groupNumber: 1,
      picksFromGroup: 1,
      participants: [
        { sportEventParticipantId: 'sep1', participantId: 'p1', participantName: 'One', status: SportEventParticipantStatus.ACTIVE, seedNumber: null, isAvailable: true, pickRefusal: null, isSelected: true },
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
          pickRefusal: ParticipantPickRefusal.WITHDRAWN,
          isSelected: false,
        },
      ],
    };

    const dto = toSelectionGroupDto(group);

    expect(dto.selectedParticipantIds).toEqual(['sep1']);
    expect(dto.participants[0]).toEqual(expect.objectContaining({ status: SportEventParticipantStatus.ACTIVE, price: null, ranking: null, orderIndex: null, pickRefusal: null }));
    expect(dto.participants[1]).toEqual(expect.objectContaining({ status: SportEventParticipantStatus.WITHDRAWN, price: 12, ranking: 3, orderIndex: 1, pickRefusal: ParticipantPickRefusal.WITHDRAWN }));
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
  it('a bracket leaderboard read answers with its board, when it was answered and when to ask again, or never for a final one', () => {
    const board = buildBracketLeaderboard();
    const soon = new Date(AT.getTime() + 30_000);

    expect(toBoardReadResponse({ board, times: { answeredAt: AT, checkAgainAt: soon } })).toEqual({ ...board, answeredAt: ISO, checkAgainAt: soon.toISOString() });
    expect(toBoardReadResponse({ board, times: { answeredAt: AT, checkAgainAt: null } })).toEqual({ ...board, answeredAt: ISO, checkAgainAt: null });
  });
});

describe('toContestTopStandingsResponse', () => {
  it('sends a few values of each board row in the board\'s order, marked as the viewer\'s or not, with no place or total for an entry not yet ranked', () => {
    const row = { squad: { id: 'squad-1', name: 'Aces' }, podiumPlace: null, standing: { kind: LeaderboardKind.BRACKET, maxPossiblePoints: 10, champion: null } };
    const leader = { ...row, id: 'entry-1', name: 'Aces 1', position: 1, tied: true, displayPosition: 'T1', totalText: '+3' };
    const unranked = { ...row, id: 'entry-2', name: 'Aces 2', position: null, tied: false, displayPosition: null, totalText: null };

    expect(toContestTopStandingsResponse({
      contestId: 'contest-1', ranksEntries: true, standings: [{ entry: leader, isMine: false }, { entry: unranked, isMine: true }], times: { answeredAt: AT, checkAgainAt: null },
    })).toEqual({
      contestId: 'contest-1',
      ranksEntries: true,
      entries: [
        { entryId: 'entry-1', name: 'Aces 1', displayPosition: 'T1', totalText: '+3', isMine: false },
        { entryId: 'entry-2', name: 'Aces 2', displayPosition: null, totalText: null, isMine: true },
      ],
      answeredAt: ISO,
      checkAgainAt: null,
    });
  });
});

describe('toLiveSurvivorPick', () => {
  it('gives a shown pick its game with the kickoff as an ISO time, null for a game with no kickoff, and answers none for a week with no shown pick', () => {
    const game = {
      opponent: 'Raiders', opponentShortName: 'LV', sideNumber: HOME_SIDE, homeAway: HomeAway.HOME,
      status: 'SCHEDULED' as const, outcome: 'PENDING' as const, teamScore: null, opponentScore: null,
    };
    const team = { team: 'Chiefs', teamShortName: 'KC' };

    expect(toLiveSurvivorPick({ ...team, game: { ...game, scheduledDate: AT } })).toEqual({ ...team, game: { ...game, scheduledDate: ISO } });
    expect(toLiveSurvivorPick({ ...team, game: { ...game, scheduledDate: null } })?.game?.scheduledDate).toBeNull();
    expect(toLiveSurvivorPick({ ...team, game: null })).toEqual({ ...team, game: null });
    expect(toLiveSurvivorPick({ team: null, teamShortName: null, game: null })).toBeNull();
  });
});

describe('toGamePicksResponse', () => {
  const game = (overrides: Partial<GamePickGame>): GamePickGame => ({
    match: match(),
    kickoff: AT,
    kickoffScheduled: true,
    locksAt: null,
    isNeutralSite: false,
    sides: [
      { sideNumber: AWAY_SIDE, homeAway: HomeAway.AWAY, team: null, outcome: MatchSideOutcome.PENDING, predictedTeam: { sportEventParticipantId: 'a', participantId: 'pa', name: 'Away', shortName: null, seedNumber: null }, predictedFedSeat: null, spread: null, pollRank: null, pickRefusal: null, usedInSlot: null },
      { sideNumber: HOME_SIDE, homeAway: HomeAway.HOME, team: null, outcome: MatchSideOutcome.PENDING, predictedTeam: { sportEventParticipantId: 'h', participantId: 'ph', name: 'Home', shortName: null, seedNumber: null }, predictedFedSeat: null, spread: null, pollRank: null, pickRefusal: null, usedInSlot: null },
    ],
    locked: false,
    inSlate: true,
    canPick: true,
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
    bracket: null,
    status: 'DRAFT',
    submittedAt,
    picksCloseAt: AT,
    ownEntry: true,
    submitRefusal: null,
    pickedCount: 1,
    gameCount: 3,
    tiebreakerMatchId: null,
    tiebreakerSeriesFormat: null,
    tiebreakerValue: null,
    tiebreaker: { kind: 'GAME_TOTAL_POINTS', min: 0, max: 999 },
    tiebreakerRefusal: 'LOCKED',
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
    times: { answeredAt: AT, checkAgainAt: AT },
  });
  const pick: GamePickGame['pick'] = { id: 'pick-h', contestEntryId: 'en1', sportEventRoundMatchId: 'm1', sportEventParticipantId: 'h', fedSeasonSeatId: null, confidence: 2, pickedAt: AT, void: null, settled: null, createdAt: AT, updatedAt: AT };

  it('sends a ranked pick\'em\'s slate with its top N and the time its poll set it, and no slate for an unranked contest', () => {
    expect(toGamePicksResponse(view([], null, { rankedTopN: 25, setAt: AT })).slate).toEqual({ rankedTopN: 25, setAt: ISO });
    expect(toGamePicksResponse(view([], null, { rankedTopN: 25, setAt: null })).slate).toEqual({ rankedTopN: 25, setAt: null });
    expect(toGamePicksResponse(view([], null)).slate).toBeNull();
  });

  it('sends a game with no pick as a null pick, and the contest\'s tiebreaker with its range and why it takes no guess', () => {
    const dto = toGamePicksResponse(view([game({})], null));

    expect(dto.tiebreaker).toEqual({ kind: 'GAME_TOTAL_POINTS', min: 0, max: 999 });
    expect(dto.tiebreakerRefusal).toBe('LOCKED');
    expect(dto.games[0]).toEqual(expect.objectContaining({ sportEventRoundMatchId: 'm1', matchNumber: 3, kickoff: ISO, pick: null }));
  });

  it('sends an unscored pick\'s outcome and points as null', () => {
    const dto = toGamePicksResponse(view([game({ pick })], AT));

    expect(dto.games[0].pick).toEqual({
      sportEventParticipantId: 'h', fedSeasonSeatId: null, sideNumber: HOME_SIDE, confidence: 2, pickedAt: ISO, outcome: null, points: null, survivorOutcome: null,
    });
  });

  it('sends each side with where it plays, and a pick\'s side as the side its team is predicted on, none for a team on no side', () => {
    const elsewhere: GamePickGame['pick'] = { id: 'pick-x', contestEntryId: 'en1', sportEventRoundMatchId: 'm2', sportEventParticipantId: 'x', fedSeasonSeatId: null, confidence: null, pickedAt: AT, void: null, settled: null, createdAt: AT, updatedAt: AT };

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
      entryMethod: 'GAME_PICKS',
      ownEntry: true,
      onePickPerRound: false,
      mode: null,
      againstTheSpread: false,
      pickedCount: 0,
      gameCount: 0,
      tiebreakerMatchId: null,
    tiebreakerSeriesFormat: null,
      bracket: null,
      games: [],
      slate: null,
      confidenceCount: null,
      confidenceValues: [],
    };

    const dto = toGamePickPreviewResponse(preview);

    expect(dto).toEqual(expect.objectContaining({ sportEventId: 'e1', entryMethod: 'GAME_PICKS', onePickPerRound: false, pickedCount: 0, gameCount: 0, games: [] }));
  });
});

describe('toLeaguePlanUsageResponse', () => {
  it('answers no fullest contest and zero use for a league with nothing open, and carries a move\'s warnings through', () => {
    const empty = toLeaguePlanUsageResponse({ years: [], openContests: [] }, [], []);
    expect(empty).toEqual({ years: [], openContests: [], fullestOpenContest: null, capUsage: { ENTRIES_PER_CONTEST: 0, SPORTS_LEAGUES_PER_YEAR: 0 }, plansBelowUse: { ENTRIES_PER_CONTEST: [], SPORTS_LEAGUES_PER_YEAR: [] }, planChanges: [], upgradeTo: null });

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
      [{ plan: LeaguePlan.FREE, caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 5 }, features: new Set(), switchedOff: new Set(), commissionerSelectable: true, lockedFeatures: [], favoriteSportEmailsUnlockedBy: null }],
    );
    expect(dto.plansBelowUse).toEqual({ ENTRIES_PER_CONTEST: [LeaguePlan.FREE], SPORTS_LEAGUES_PER_YEAR: [] });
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
