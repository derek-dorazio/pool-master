/**
 * What a caller may not see yet, over HTTP against Postgres: another team's roster tiebreaker
 * guess before its event's picks are revealed (#4226), another team's draft entry in the selection
 * room (#4227), and a draft event through any read that names one (#4228).
 */
import { ContestEntryStatus, ContestStatus, ContestType, PickEmMode, SportEventStatus } from '@poolmaster/shared/domain';
import { ContestEntryDetailResponseSchema, ContestEntryListResponseSchema, SelectionStateResponseSchema } from '@poolmaster/shared/dto';
import { contestOnEvents, contestTemplateId, entrySlotsCreate } from '../../support/contest-rows';
import { expectDefined } from '../../support/expect-defined';
import { newRulesConfigurationId } from '../../support/rules-configuration';
import { templateScoringConfigurationId } from '../../support/scoring-configuration';
import { authHeaders, cleanupTestData, createTestUser, getApp, getPrisma, setupIntegrationTests, teardownIntegrationTests, withoutJsonBodyHeaders } from '../helpers';
import { DAY, okBody, seedEventWithField, seedFootballWeek, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';

// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

type Headers = Record<string, string>;
const get = (url: string, headers: Headers) => getApp().inject({ method: 'GET', url: `/api/v1${url}`, headers: withoutJsonBodyHeaders(headers) });

const RULES = {
  [ContestType.TIERED]: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 },
  [ContestType.RANDOM_DRAW]: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1 },
} as const;

/** A roster contest of two teams, each with one entry: `mine` of the team that reads, `theirs` of the other. */
async function twoTeamContest({ contestType = ContestType.TIERED, started = false, theirStatus = ContestEntryStatus.DRAFT }: {
  contestType?: keyof typeof RULES;
  /** Whether the contest is live and its event under way, which reveals every pick. */
  started?: boolean;
  theirStatus?: ContestEntryStatus;
} = {}) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(2);
  const { event, field } = await seedEventWithField(4, { startsInDays: started ? -1 : 30, status: started ? SportEventStatus.IN_PROGRESS : SportEventStatus.SCHEDULED });
  await seedTiers(event.id, field, 2);
  const contest = await prisma.contest.create({
    data: { leagueId: seeded.league.id, ...(await contestOnEvents(prisma, [event.id])), name: `Hidden ${seeded.suffix}`, status: started ? ContestStatus.ACTIVE : ContestStatus.OPEN, contestType },
  });
  const templateId = await contestTemplateId(prisma, contest.id);
  await prisma.contestConfiguration.create({
    data: { contestId: contest.id, templateId, scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId), rulesConfigurationId: await newRulesConfigurationId(prisma, RULES[contestType]) },
  });
  const entryOf = async (squadId: string, entryNumber: number, name: string, tiebreakerValue: number, status: ContestEntryStatus) => {
    const entry = await prisma.contestEntry.create({ data: { contestId: contest.id, squadId, entryNumber, name, slots: await entrySlotsCreate(prisma, contest.id) } });
    await prisma.contestEntrySlot.updateMany({
      where: { contestEntryId: entry.id },
      data: { tiebreakerValue, ...(status === ContestEntryStatus.SUBMITTED ? { status, submittedAt: new Date() } : {}) },
    });
    return entry;
  };
  const [mySquad, theirSquad] = seeded.squads;
  const mine = await entryOf(expectDefined(mySquad).id, 1, 'Mine', -7, ContestEntryStatus.DRAFT);
  const theirs = await entryOf(expectDefined(theirSquad).id, 2, 'Theirs', -11, theirStatus);
  const headersOf = async (userId: string) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return authHeaders(user.id, user.email);
  };
  return {
    contestId: contest.id, mine, theirs,
    myHeaders: await headersOf(expectDefined(mySquad).createdBy),
    commissionerHeaders: seeded.commissioner.headers,
  };
}

describe('GET /contests/:contestId/entries/:entryId hides another team\'s tiebreaker guess with its picks', () => {
  const guessOf = async (contestId: string, entryId: string, headers: Headers) => (
    okBody(await get(`/contests/${contestId}/entries/${entryId}`, headers), ContestEntryDetailResponseSchema).entry.tiebreakerValue);

  it('answers null for another team\'s guess before the event locks, while the reader\'s own guess shows', async () => {
    const { contestId, mine, theirs, myHeaders } = await twoTeamContest();

    expect(await guessOf(contestId, theirs.id, myHeaders)).toBeNull();
    expect(await guessOf(contestId, mine.id, myHeaders)).toBe(-7);
  });

  it('answers another team\'s guess once the event has started', async () => {
    const { contestId, theirs, myHeaders } = await twoTeamContest({ started: true });

    expect(await guessOf(contestId, theirs.id, myHeaders)).toBe(-11);
  });
});

describe('GET /selections/:contestId lists another team\'s entry only as the contest\'s entry list does until picks are revealed', () => {
  const roomOf = async (contestId: string, headers: Headers) => okBody(await get(`/selections/${contestId}`, headers), SelectionStateResponseSchema);
  const listedOf = async (contestId: string, headers: Headers) => (
    okBody(await get(`/contests/${contestId}/entries`, headers), ContestEntryListResponseSchema).entries.map(({ id }) => id));

  it.each<[string, Parameters<typeof twoTeamContest>[0], boolean]>([
    ['leaves out another team\'s draft', {}, false],
    ['lists another team\'s submitted entry', { theirStatus: ContestEntryStatus.SUBMITTED }, true],
    ['lists every entry of a random draw, which nobody submits', { contestType: ContestType.RANDOM_DRAW }, true],
  ])('%s', async (_case, options, listsTheirs) => {
    const { contestId, mine, theirs, myHeaders } = await twoTeamContest(options);

    const ids = (await roomOf(contestId, myHeaders)).entries.map(({ id }) => id);

    expect(ids).toEqual(listsTheirs ? [mine.id, theirs.id] : [mine.id]);
    expect([...await listedOf(contestId, myHeaders)].sort()).toEqual([...ids].sort());
  });

  it('leaves both teams\' drafts out for a commissioner with no entry, and does not call the empty room complete', async () => {
    const { contestId, commissionerHeaders } = await twoTeamContest();

    expect(await roomOf(contestId, commissionerHeaders)).toMatchObject({ entries: [], isComplete: false });
  });

  it('lists every entry once the event has started', async () => {
    const { contestId, mine, theirs, myHeaders } = await twoTeamContest({ started: true });

    expect((await roomOf(contestId, myHeaders)).entries.map(({ id }) => id)).toEqual([mine.id, theirs.id]);
  });
});

describe('a draft event is a 404 to anyone but a root admin on every read that names one (#431)', () => {
  const seasonSlotOf = async (sportEventId: string) => (
    await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } })).sportLeagueSeasonCompetitionSlotId;

  it.each<[string, (eventId: string, seasonSlotId: string) => string]>([
    ['listEventRounds', (eventId) => `/events/${eventId}/rounds`],
    ['listEventFieldTeams', (eventId) => `/events/${eventId}/field-teams`],
    ['listEventSlotParticipants', (eventId, seasonSlotId) => `/events/${eventId}/slots/${seasonSlotId}/participants`],
    ['listEventSlotTiers', (eventId, seasonSlotId) => `/events/${eventId}/slots/${seasonSlotId}/tiers`],
  ])('%s', async (_operation, urlOf) => {
    const { event, field } = await seedEventWithField(4, { status: SportEventStatus.DRAFT });
    await seedTiers(event.id, field, 2);
    const url = urlOf(event.id, await seasonSlotOf(event.id));
    const member = await createTestUser({ displayName: 'Draft Event Member' });
    const admin = await createTestUser({ displayName: 'Draft Event Admin', isRootAdmin: true });

    const refused = await get(url, member.headers);
    expect(refused.statusCode).toBe(404);
    expect(refused.json()).toMatchObject({ error: { code: 'EVENT_NOT_FOUND' } });
    expect((await get(url, admin.headers)).statusCode).toBe(200);

    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    expect((await get(url, member.headers)).statusCode).toBe(200);
  });

  it.each<[string, () => Promise<{ kind: string; payload: { sportEventId: string } }>]>([
    ['previewRosterPicks', async () => {
      const { event, field } = await seedEventWithField(4, { status: SportEventStatus.DRAFT });
      await seedTiers(event.id, field, 2);
      return { kind: 'roster', payload: { sportEventId: event.id, rules: RULES[ContestType.TIERED], sportEventParticipantIds: [] } };
    }],
    ['previewGamePicks', async () => {
      const { event } = await seedFootballWeek({ games: 2, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.DRAFT });
      return { kind: 'games', payload: { sportEventId: event.id, rules: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }, picks: [] } };
    }],
  ])('%s, to a commissioner, as an unknown event is', async (_operation, seed) => {
    const { commissioner, league } = await seedLeagueWithTeams(0);
    const admin = await createTestUser({ displayName: 'Draft Preview Admin', isRootAdmin: true });
    const { kind, payload } = await seed();
    const preview = (headers: Headers) => getApp().inject({ method: 'POST', url: `/api/v1/leagues/${league.id}/pick-preview/${kind}`, headers, payload });

    const refused = await preview(commissioner.headers);
    expect(refused.statusCode).toBe(404);
    expect(refused.json()).toMatchObject({ error: { code: 'SPORT_EVENT_NOT_FOUND' } });
    expect((await preview(admin.headers)).statusCode).toBe(200);
  });
});
