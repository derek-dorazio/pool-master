import { randomUUID } from 'node:crypto';
import {
  addEventParticipants,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  createParticipant,
  enterContest,
  listContestOfferings,
  listEventParticipants,
  openContest,
  releaseEvent,
  selectContestPick,
  updateEvent,
} from '@poolmaster/contract/sdk';
import { ContestStatus, ContestType, ScoringDefinition, Sport, TemplateCoverageMode, type ContestScoring } from '@poolmaster/shared/domain';
import { ContestEntryResponseSchema, ContestOfferingListResponseSchema } from '@poolmaster/shared/dto';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { sportRowKeys } from '../support/sport-rows';
import { unmappedRoundSlotsFor, unmappedSlotFor } from '../support/sync-slots';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekOfGames, type TestDataLeague } from '../support/test-data-league';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';

// A whole-Season tiered contest picks from the Season's teams (#3075): a league makes one only
// while the set of the event it is made on values exactly the Season's teams (every Season team
// holds a tier, and every tiered row is a Season team's, which a team whose conference is unmapped
// is not), and an entry's pick of a team's row is kept as its Season team. A row added once the
// event is released holds no tier, so it is refused before any Season team is looked for.

const RUN = `season-pool-${Date.now()}`;
// A regular-season win scores 1, and knockout wins double each round, as a full-tournament setup scores.
const FULL_TOURNAMENT_SCORING: ContestScoring = {
  scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS,
  settings: { pointsPerWin: 2, roundMultiplier: 2, upsetBonusPerSeed: 0, nonKnockoutPointsPerWin: 1 },
};
// The bracket's four, each on a semifinal seat.
const BRACKET: readonly { name: string; seed: number }[] = [
  { name: 'Duke', seed: 1 },
  { name: 'Houston', seed: 2 },
  { name: 'Vermont', seed: 15 },
  { name: 'Texas', seed: 16 },
];

afterAll(async () => {
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

interface SeasonPool {
  admin: Awaited<ReturnType<typeof buildRegisteredUser>>['client'];
  conference: TestDataLeague;
  /** The released opener, the Season's first event, which a whole-Season contest is made on. */
  eventId: string;
  /** The league's whole-Season tiered setup. */
  templateId: string;
}

/**
 * A Season of a regular-season opener of `openerTeams`, two a game, then a two-round bracket of
 * `BRACKET`, loaded as test data documents: its teams are the teams its games name. The opener's
 * events are tiered, priced and released; a tiered setup covers the whole Season. With
 * `unplacedTeam`, the league has one conference, East, that every team's feed names but that one's,
 * whose conference code (West) the league has no row for: it plays and is tiered, but has no Season team.
 */
async function seasonPool(label: string, openerTeams: readonly string[], unplacedTeam?: string): Promise<SeasonPool> {
  const db = getFunctionalPrisma();
  // The migration's reference row, restored in case an earlier suite cleared the sports table.
  await db.sport.upsert({ where: { sport: Sport.BASKETBALL }, create: { sport: Sport.BASKETBALL, ...sportRowKeys(Sport.BASKETBALL) }, update: {} });
  const root = await buildRegisteredUser({ displayName: `${label} Director` });
  await promoteToRootAdmin(root);
  const a = root.client;
  const conference = await testDataLeague(db, { sport: Sport.BASKETBALL, name: `${label} Conference ${RUN}` });
  if (unplacedTeam !== undefined) {
    await db.sportLeagueConference.create({ data: { sportLeagueId: conference.sportLeagueId, code: 'EAST', name: 'East', description: 'Every team the feed places.', displayOrder: 1 } });
  }
  const [semifinalKey, finalKey] = await unmappedRoundSlotsFor(db, {
    sportLeagueId: conference.sportLeagueId,
    seasonIds: [conference.seasonId],
    competitionCode: `POOL_${randomUUID().slice(0, 8).toUpperCase()}`,
    scoring: FULL_TOURNAMENT_SCORING,
    coverageMode: TemplateCoverageMode.SEASON,
    rounds: [{ slotKind: 'SEMIFINAL', seats: [[16, 1, 1], [1, 1, 2], [15, 2, 1], [2, 2, 2]] }, { slotKind: 'FINAL' }],
  });
  // The opener's week, listed on the same setup once the rounds have made it.
  const { key: openerKey } = await unmappedSlotFor(db, { sportLeagueId: conference.sportLeagueId, seasonIds: [conference.seasonId], weekNumber: 1 });
  const calendar = testDataCalendar();
  const opener = weekOfGames({ externalId: 'opener', name: `${label} Opener ${RUN}`, slotKey: openerKey, teams: openerTeams, kickoffs: openerTeams.filter((_, index) => index % 2 === 0).map((_, index) => calendar.at(0, 14 + index * 2)) });
  const game = (externalId: string, day: number, homeTeam: string, awayTeam: string) => ({ externalId, gameNumber: 1, start: { at: calendar.at(day, 16) }, homeTeam, awayTeam });
  const classic = {
    externalId: 'classic',
    name: `${label} Classic ${RUN}`,
    slotKeys: [expectDefined(semifinalKey), expectDefined(finalKey)],
    startDay: calendar.day(2),
    endDay: calendar.day(3),
    field: BRACKET.map((team) => ({ externalId: team.name })),
    matches: [
      { slotKey: expectDefined(semifinalKey), games: [game('duke-texas', 2, 'Duke', 'Texas')] },
      { slotKey: expectDefined(semifinalKey), games: [game('houston-vermont', 2, 'Houston', 'Vermont')] },
      { slotKey: expectDefined(finalKey), games: [game('final', 3, 'Duke', 'Vermont')] },
    ],
  };
  const teamNames = [...new Set([...openerTeams, ...BRACKET.map((team) => team.name)])];
  const season = headToHeadSeason(conference, calendar, {
    teams: teamNames.map((name) => ({
      externalId: name,
      name: `${name} ${RUN}`,
      ...(unplacedTeam !== undefined && { conferenceCode: name === unplacedTeam ? 'WEST' : 'EAST' }),
    })),
    events: [opener, classic],
    seats: [{ eventExternalId: classic.externalId, seats: BRACKET.map((team) => ({ teamExternalId: team.name, seedGroupCode: 'LEAGUE', conferenceCode: null, seed: team.seed, playIn: null, unseeded: null, groupSetSeat: null })), seedGroupNames: [], playInLinks: [] }],
  });
  await season.load(a);
  const [eventId, classicId] = await Promise.all([opener, classic].map((event) => loadedEventId(a, conference, event.externalId)));
  // Each event tiered, priced and released, the opener first, as a contest over both opens only once both are.
  for (const each of [eventId, classicId]) {
    expect((await updateEvent({ throwOnError: false, client: a, path: { eventId: each }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
    const slotPath = await tierSetSlotPath(a, each);
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: slotPath, body: {} })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: slotPath, body: await standardPricingFor(a) })).response?.status).toBe(200);
    const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId: each } });
    expect([released.error, released.response?.status]).toEqual([undefined, 200]);
  }
  return { admin: a, conference, eventId, templateId: await contestTemplateFor([eventId], ContestType.TIERED) };
}

describe('SDK Functional: Full-tournament tiered pool', () => {
  const contestBody = (pool: SeasonPool) => ({ name: `Pool ${RUN}`, sportEventIds: [pool.eventId], templateId: pool.templateId, contestType: ContestType.TIERED });

  it('neither offers nor makes a whole-Season tiered contest while a Season team holds no tier in its event, refusing with 409 CONTEST_SEASON_TEAMS_NOT_VALUED', async () => {
    // Texas plays only in the bracket, so the opener's field and its tiers leave it out.
    const pool = await seasonPool('Short', ['Gonzaga', 'Duke', 'Houston', 'Vermont']);
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Short Commissioner', leagueName: `Short League ${RUN}` });
    const c = commissioner.client;
    const offerings = expectMatchesSchema(ContestOfferingListResponseSchema, (await listContestOfferings({ throwOnError: false, client: c, path: { id: league.id } })).data).offerings;
    expect(offerings.filter((offering) => offering.templateId === pool.templateId)).toEqual([]);
    expectFunctionalError(
      await createContest({ throwOnError: false, client: c, path: { id: league.id }, body: contestBody(pool) }),
      { status: 409, code: 'CONTEST_SEASON_TEAMS_NOT_VALUED' },
    );
    expect(await getFunctionalPrisma().contest.count({ where: { leagueId: league.id } })).toBe(0);
  });

  it('neither offers nor makes a whole-Season tiered contest whose event tiers a team that is not one of the Season\'s, its conference unmapped, refusing with 409 CONTEST_SEASON_TEAMS_NOT_VALUED', async () => {
    // Every Season team plays the opener and is tiered there. Gonzaga's feed names a conference the
    // league has no row for, so the Season holds no row for it, yet the opener tiers it too.
    const pool = await seasonPool('Unplaced', ['Gonzaga', 'Baylor', ...BRACKET.map((team) => team.name)], 'Gonzaga');
    const db = getFunctionalPrisma();
    const seasonTeams = await db.sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId: pool.conference.seasonId }, select: { team: { select: { name: true } } } });
    expect(seasonTeams.map((team) => team.team.name).sort()).toEqual(['Baylor', ...BRACKET.map((team) => team.name)].map((name) => `${name} ${RUN}`).sort());
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Unplaced Commissioner', leagueName: `Unplaced League ${RUN}` });
    const c = commissioner.client;
    const offerings = expectMatchesSchema(ContestOfferingListResponseSchema, (await listContestOfferings({ throwOnError: false, client: c, path: { id: league.id } })).data).offerings;
    expect(offerings.filter((offering) => offering.templateId === pool.templateId)).toEqual([]);
    expectFunctionalError(
      await createContest({ throwOnError: false, client: c, path: { id: league.id }, body: contestBody(pool) }),
      { status: 409, code: 'CONTEST_SEASON_TEAMS_NOT_VALUED' },
    );
    expect(await db.contest.count({ where: { leagueId: league.id } })).toBe(0);
  });

  it('offers and makes a whole-Season tiered contest once every Season team holds a tier, stores a pick as its Season team, and refuses a row added after release, a team the Season does not hold, for holding no tier', async () => {
    const db = getFunctionalPrisma();
    const pool = await seasonPool('Full', BRACKET.map((team) => team.name));
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Full Commissioner', leagueName: `Full League ${RUN}` });
    const c = commissioner.client;
    const offerings = expectMatchesSchema(ContestOfferingListResponseSchema, (await listContestOfferings({ throwOnError: false, client: c, path: { id: league.id } })).data).offerings;
    expect(offerings.some((offering) => offering.templateId === pool.templateId && offering.sportEventId === pool.eventId)).toBe(true);
    const made = await createContest({ throwOnError: false, client: c, path: { id: league.id }, body: contestBody(pool) });
    expect(made.response?.status).toBe(201);
    const contestId = expectDefined(made.data).contest.id;
    expect((await openContest({ client: c, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    // A root admin adds a test team the Season does not hold to the released opener's field.
    const stranger = await createParticipant({ client: pool.admin, body: { sportLeagueId: pool.conference.sportLeagueId, participantType: 'TEAM', name: `Stranger ${RUN}`, isTestData: true } });
    expect((await addEventParticipants({ client: pool.admin, path: { eventId: pool.eventId }, body: { participantIds: [expectDefined(stranger.data).participant.id] } })).data.added).toBe(1);
    const field = expectDefined((await listEventParticipants({ client: pool.admin, path: { eventId: pool.eventId } })).data).participants;
    const rowOf = (name: string) => expectDefined(field.find((row) => row.participant.name === `${name} ${RUN}`)).id;

    const entryId = expectMatchesSchema(ContestEntryResponseSchema, (await enterContest({ client: c, path: { contestId } })).data).entry.id;
    expectFunctionalError(
      await selectContestPick({ throwOnError: false, client: c, path: { contestId, entryId, sportEventParticipantId: rowOf('Stranger') } }),
      { status: 400, code: 'TIER_MISSING' },
    );
    expect((await selectContestPick({ throwOnError: false, client: c, path: { contestId, entryId, sportEventParticipantId: rowOf('Duke') } })).response?.status).toBe(200);
    const stored = await db.contestEntrySeasonTeamPick.findMany({ where: { entryId }, select: { seasonTeam: { select: { team: { select: { name: true } } } } } });
    expect(stored.map((pick) => pick.seasonTeam.team.name)).toEqual([`Duke ${RUN}`]);
    expect(await db.contestEntryPick.count({ where: { entryId } })).toBe(0);
  });
});
