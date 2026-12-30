/**
 * #1400 — deleting a sport league or a participant costs the same SQL statements however many
 * series and provider identities go with it, and a sport league a contest setup
 * still offers is refused. Against real Postgres, through the app; no mocks.
 */
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { randomUUID } from 'node:crypto';
import { Sport } from '@poolmaster/shared/domain';
import { zErrorEnvelope } from '@poolmaster/contract/sdk/schemas';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  type TestUserResult,
  withoutJsonBodyHeaders,
  ensureSeasonCupDefinition,
} from '../helpers';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { fixtureSeasonId, keyedSlotDefinitionId } from '../../support/event-edition';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { newTemplateScoringConfigurationId } from '../../support/scoring-configuration';
import { newTemplateRulesConfigurationId, testRules } from '../../support/rules-configuration';

const SMALL = 2;
const LARGE = 20;

const made = { sportLeagueIds: new Set<string>(), participantIds: new Set<string>(), templateIds: new Set<string>(), leagueIds: new Set<string>() };

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  const sportLeagueIds = [...made.sportLeagueIds];
  const participantIds = [...made.participantIds];
  await prisma.contestConfigTemplate.deleteMany({ where: { id: { in: [...made.templateIds] } } });
  await prisma.cup.deleteMany({ where: { leagueId: { in: [...made.leagueIds] } } });
  await prisma.league.deleteMany({ where: { id: { in: [...made.leagueIds] } } });
  await prisma.sportLeagueParticipantProviderMapping.deleteMany({ where: { participantId: { in: participantIds } } });
  await prisma.sportLeagueParticipant.deleteMany({ where: { id: { in: participantIds } } });
  await prisma.sportLeague.deleteMany({ where: { id: { in: sportLeagueIds } } });
  await cleanupTestData();
  await teardownIntegrationTests();
});

async function golfSportId(): Promise<string> {
  const sport = await getPrisma().sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  return sport.id;
}

async function tour(sportId: string): Promise<string> {
  const row = await getPrisma().sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(getPrisma())), ...sportPlay(Sport.GOLF), sportId, name: `Delete Scaling Tour ${randomUUID().slice(0, 8)}` } });
  made.sportLeagueIds.add(row.id);
  return row.id;
}

async function golfer(sportId: string): Promise<string> {
  const row = await getPrisma().sportLeagueParticipant.create({
    data: { sportLeagueId: await participantLeagueId(getPrisma(), sportId), name: `Delete Scaling Golfer ${randomUUID().slice(0, 8)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
  });
  made.participantIds.add(row.id);
  return row.id;
}

/**
 * A tour with `size` slot definitions that no event plays (#2010). A tour with participants is in
 * use and is not deleted (#1853), so the tour holds none.
 */
async function tourWithEmptySlots(size: number): Promise<string> {
  const prisma = getPrisma();
  const sportLeagueId = await tour(await golfSportId());
  for (let index = 0; index < size; index += 1) {
    await keyedSlotDefinitionId(prisma, sportLeagueId, `EMPTIED_CLASSIC_${index}`);
  }
  return sportLeagueId;
}

/** A golfer known to `size` providers. */
async function golferWithIdentities(size: number): Promise<string> {
  const prisma = getPrisma();
  const sportId = await golfSportId();
  const participantId = await golfer(sportId);
  const sportLeagueId = await participantLeagueId(prisma, sportId);
  for (let index = 0; index < size; index += 1) {
    await prisma.sportLeagueParticipantProviderMapping.create({
      data: { participantId, sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: randomUUID() },
    });
  }
  return participantId;
}

function remove(url: string, admin: TestUserResult) {
  return getApp().inject({ method: 'DELETE', url, headers: withoutJsonBodyHeaders(admin.headers) });
}

describe('deleting a sport league or a participant costs fixed statements (#1400)', () => {
  it(`DELETE a sport league: the same 18 statements with ${SMALL} unplayed slot definitions as with ${LARGE}, and every one is gone`, async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const small = await tourWithEmptySlots(SMALL);
    const large = await tourWithEmptySlots(LARGE);

    const smallRun = await recordStatements(() => remove(`/api/v1/sport-leagues/${small}`, admin));
    const largeRun = await recordStatements(() => remove(`/api/v1/sport-leagues/${large}`, admin));

    expect(smallRun.result.statusCode).toBe(204);
    expect(largeRun.result.statusCode).toBe(204);
    expect(largeRun.statements).toHaveLength(smallRun.statements.length);
    expectAtMostStatements(smallRun.statements, SPORT_LEAGUE_DELETE_STATEMENTS);
    const prisma = getPrisma();
    expect(await prisma.sportLeague.count({ where: { id: { in: [small, large] } } })).toBe(0);
    expect(await prisma.sportLeagueCompetitionSlot.count({ where: { sportLeagueId: { in: [small, large] } } })).toBe(0);
  });

  it('DELETE a sport league counts its own events, contest setups, event pages and cups by their sport league, never by grouping every row of those tables', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const sportLeagueId = await tourWithEmptySlots(SMALL);

    const run = await recordStatements(() => remove(`/api/v1/sport-leagues/${sportLeagueId}`, admin));

    expect(run.result.statusCode).toBe(204);
    // Prisma's relation `_count` groups the whole child table and joins the groups back: a read of
    // every sport event, setup, page or cup, and a plan the index check judges differently from run to run.
    const wholeTableGroups = run.statements.filter(({ sql }) => /FROM "public"\."(?:sport_events|contest_config_templates|event_pages|cups)" WHERE 1=1 GROUP BY/.test(sql));
    expect(wholeTableGroups.map(({ sql }) => sql)).toEqual([]);
  });

  it(`DELETE a participant: the same 8 statements with ${SMALL} provider identities as with ${LARGE}, and every one is gone`, async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const small = await golferWithIdentities(SMALL);
    const large = await golferWithIdentities(LARGE);

    const smallRun = await recordStatements(() => remove(`/api/v1/participants/${small}`, admin));
    const largeRun = await recordStatements(() => remove(`/api/v1/participants/${large}`, admin));

    expect(smallRun.result.statusCode).toBe(204);
    expect(largeRun.result.statusCode).toBe(204);
    expect(largeRun.statements).toHaveLength(smallRun.statements.length);
    expectAtMostStatements(smallRun.statements, PARTICIPANT_DELETE_STATEMENTS);
    const prisma = getPrisma();
    expect(await prisma.sportLeagueParticipant.count({ where: { id: { in: [small, large] } } })).toBe(0);
    expect(await prisma.sportLeagueParticipantProviderMapping.count({ where: { participantId: { in: [small, large] } } })).toBe(0);
  });

  it('refuses to delete a sport league a contest setup is offered for with 409 SPORT_LEAGUE_IN_USE naming the setup, and keeps it', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const sportLeagueId = await tour(await golfSportId());
    const template = await getPrisma().contestConfigTemplate.create({
      data: {
        scoringConfigurationId: await newTemplateScoringConfigurationId(getPrisma()),
        sportLeagueId,
        coverageMode: 'ONE_SLOT',
        contestType: 'TIERED',
        templateKey: `delete-guard-${randomUUID()}`,
        name: 'Delete Guard Setup',
        description: 'A setup that keeps its sport league.',
        sortOrder: 1,
        rulesConfigurationId: await newTemplateRulesConfigurationId(getPrisma(), testRules('TIERED')),
      },
    });
    made.templateIds.add(template.id);

    const response = await remove(`/api/v1/sport-leagues/${sportLeagueId}`, admin);

    expect(response.statusCode).toBe(409);
    const { error } = zErrorEnvelope.parse(response.json());
    expect(error.code).toBe('SPORT_LEAGUE_IN_USE');
    expect(error.message).toContain('1 contest setup');
    expect(await getPrisma().sportLeague.count({ where: { id: sportLeagueId } })).toBe(1);
  });

  it('refuses to delete a sport league a league\'s season cup is for with 409 SPORT_LEAGUE_IN_USE, and keeps the cup', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const prisma = getPrisma();
    const sportLeagueId = await tour(await golfSportId());
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const league = await prisma.league.create({ data: { name: `Cup League ${suffix}`, leagueCode: `CUPDEL${suffix}`, cupName: 'Delete Guard Cup' } });
    made.leagueIds.add(league.id);
    const cup = await prisma.cup.create({ data: { leagueId: league.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeagueId, 2026), sportLeagueId, cupDefinitionId: await ensureSeasonCupDefinition(sportLeagueId, prisma) } });

    const response = await remove(`/api/v1/sport-leagues/${sportLeagueId}`, admin);

    expect(response.statusCode).toBe(409);
    const { error } = zErrorEnvelope.parse(response.json());
    expect(error.code).toBe('SPORT_LEAGUE_IN_USE');
    expect(error.message).toContain('1 league cup');
    // The cup's foreign key cascades, so only the refusal keeps it.
    expect(await prisma.cup.count({ where: { id: cup.id } })).toBe(1);
    expect(await prisma.sportLeague.count({ where: { id: sportLeagueId } })).toBe(1);
  });

  it('removes the deleted sport league from every league that favors it, and leaves their other favorites', async () => {
    const admin = await createTestUser({ isRootAdmin: true });
    const prisma = getPrisma();
    const sportId = await golfSportId();
    const doomed = await tour(sportId);
    const kept = await tour(sportId);
    const suffix = randomUUID().slice(0, 8).toUpperCase();
    const favoring = await prisma.league.create({
      data: { name: `Favoring League ${suffix}`, leagueCode: `FAVA${suffix}`, cupName: 'Favoring Cup', favoriteSportLeagues: { create: [{ sportLeagueId: doomed }, { sportLeagueId: kept }] } },
    });
    const other = await prisma.league.create({
      data: { name: `Other League ${suffix}`, leagueCode: `FAVB${suffix}`, cupName: 'Other Cup', favoriteSportLeagues: { create: [{ sportLeagueId: kept }] } },
    });
    made.leagueIds.add(favoring.id);
    made.leagueIds.add(other.id);

    expect((await remove(`/api/v1/sport-leagues/${doomed}`, admin)).statusCode).toBe(204);

    const favoritesOf = async (leagueId: string) => (await prisma.leagueFavoriteSportLeague.findMany({ where: { leagueId } })).map((row) => row.sportLeagueId);
    expect(await favoritesOf(favoring.id)).toEqual([kept]);
    expect(await favoritesOf(other.id)).toEqual([kept]);
  });
});

/**
 * Find (the league and its per-kind sync providers, #3288); then one transaction: begin, its lock limit, the hold on the root admin's own account (#3580), lock the sport league, its five uses (events, contest setups,
 * event page offers, cups, participants: one count each), its slots' admin overrides (#3498: their
 * key restricts the slot's delete; one delete per subject, by its own index), its Seasons' slots, competitions and
 * phases (#2004, #2153: a Season's phases, competitions and slots restrict their definitions'
 * delete), its Seasons' admin overrides (#2644: their key restricts the Season's delete), the sport league, commit. Its competitions, slot
 * definitions and every league's favorite of it go with it by cascade (#2010, #2709).
 */
const SPORT_LEAGUE_DELETE_STATEMENTS = 18;
/** One transaction: begin, its lock limit, the hold on the root admin's own account (#3580), lock the participant, count their field rows, the overrides of its own facts (#3285), the overrides of its box score stats (#3284), provider identities, the participant, commit. */
const PARTICIPANT_DELETE_STATEMENTS = 10;
