/**
 * What an event asks of its Season, its league and its Season slots (`EventSeasonReader`, #3993),
 * against Postgres: each named read by id, leaving out another league's, Season's or provider's rows.
 * A seated event's reads are proven with the bracket seats (bracket-seat-repository.integration.ts).
 */
import { randomUUID } from 'node:crypto';
import { CompetitionFormat, ProviderCode, ProviderSyncKind, Sport, StartPrecision } from '@poolmaster/shared/domain';
import { eventSyncsOf, syncOfKind } from '../../../packages/core-api/src/adapters/event-syncs';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { keyedSlotDefinitionId, linkedProviderEvent, seasonSlotOfDefinition } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { selectSyncProvider, syncLeagueTo, syncMappingIdOf, syncSeasonsTo } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { testSlotIdIn } from '../../support/test-slots';
import { cleanupTestData, getPrisma, integrationOwners, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements } from '../statement-log';

const YEAR = 2031;
const reader = () => integrationOwners().sportCatalog.eventSeasons;

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A golf league reading every kind from BALLDONTLIE, with the Season of each year asked, mapped there. */
async function syncedLeague(years: readonly number[] = [YEAR]) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.GOLF, name: `Season Reader ${randomUUID().slice(0, 8)}`, withSeason: false });
  await syncLeagueTo(prisma, league.id, 'pga');
  const mappingId = expectDefined(await syncMappingIdOf(prisma, league.id) ?? undefined, 'the league\'s mapping');
  const seasonIds = await syncSeasonsTo(prisma, league.id, mappingId, years);
  return { id: league.id, mappingId, seasonIds };
}

const slotAt = (league: { id: string }, seasonId: string, startsAt: Date) => testSlotIdIn(getPrisma(), league.id, seasonId, startsAt, null, false);

/** A provider's event in the league's Season of `YEAR`, and its Season slot. */
async function eventOf(league: { id: string }) {
  const event = await linkedProviderEvent(getPrisma(), {
    providerCode: ProviderCode.BALLDONTLIE, externalId: `season-reader-${randomUUID()}`, name: 'Reader Open', startDate: new Date(Date.UTC(YEAR, 4, 7, 12)), sportLeagueId: league.id, championshipYear: YEAR,
  });
  const { seasonSlot } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true } } } });
  return { id: event.id, seasonId: event.sportLeagueSeasonId, slotId: seasonSlot.id, slotDefinitionId: seasonSlot.sportLeagueCompetitionSlotId };
}

/** A provider game confirmed in the Season slot, through the league mapping named. */
const confirmGame = (league: { id: string }, seasonSlotId: string, sportLeagueProviderMappingId: string, externalId: string) => (
  getPrisma().sportLeagueSeasonCompetitionSlotGameProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: seasonSlotId, sportLeagueProviderMappingId, externalId } })
);

describe('EventSeasonReader.findSyncs', () => {
  it('answers the kinds each league syncs, in the kinds\' own order with the provider that feeds them, and none for a league that syncs nothing', async () => {
    const [synced, partly] = [await syncedLeague(), await syncedLeague()];
    const unsynced = await insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name: `Unsynced ${randomUUID().slice(0, 8)}` });
    await selectSyncProvider(getPrisma(), partly.id, partly.mappingId, [ProviderSyncKind.SCORES, ProviderSyncKind.EVENTS]);

    const syncs = await reader().findSyncs([synced.id, partly.id, unsynced.id]);

    const kindsOf = (id: string) => syncs.get(id)?.map(({ syncKind }) => syncKind);
    expect(new Set(kindsOf(synced.id))).toEqual(new Set(Object.values(ProviderSyncKind)));
    expect(kindsOf(partly.id)).toEqual((kindsOf(synced.id) ?? []).filter((kind) => kind === ProviderSyncKind.EVENTS || kind === ProviderSyncKind.SCORES));
    expect(syncs.get(partly.id)?.map(({ providerCode, namesOurKeys }) => [providerCode, namesOurKeys])).toEqual([[ProviderCode.BALLDONTLIE, false], [ProviderCode.BALLDONTLIE, false]]);
    expect(syncs.get(unsynced.id)).toEqual([]);
    await expect(reader().findSyncs([])).resolves.toEqual(new Map());
  });

  it('eventSyncsOf gives an event its own league\'s syncs, and none to an event of a league it was not asked about', async () => {
    const [asked, other] = [await syncedLeague(), await syncedLeague()];
    const fedEventOf = (sportLeagueId: string) => ({ sportLeagueId, slots: [{ seasonSlot: { isTestData: false } }], _count: { providerMappings: 0, matches: 0 } });

    const syncsOf = await eventSyncsOf(reader(), [fedEventOf(asked.id)]);

    expect(syncsOf(fedEventOf(asked.id)).length).toBeGreaterThan(0);
    expect(syncsOf(fedEventOf(other.id))).toEqual([]);
    expect(syncOfKind(syncsOf(fedEventOf(other.id)), ProviderSyncKind.EVENTS)).toBeNull();
  });

  it('reads 20 leagues\' syncs in the same statements as 2', async () => {
    await expectSameStatementCount({
      seed: async (count) => {
        const ids: string[] = [];
        for (let index = 0; index < count; index += 1) ids.push((await syncedLeague([])).id);
        return ids;
      },
      call: (ids) => reader().findSyncs(ids),
      rowsShown: (syncs) => syncs.size,
    });
  });
});

describe('EventSeasonReader.findDaySlotsDue', () => {
  it('answers a day-only slot whose day has begun in its league\'s time zone, and not one of tomorrow, one with a posted time, or a test slot', async () => {
    const league = await syncedLeague();
    const [seasonId] = league.seasonIds;
    const now = new Date(Date.UTC(YEAR, 4, 7, 12));
    const dayOnly = async (startsAt: Date) => {
      const id = await slotAt(league, expectDefined(seasonId), startsAt);
      await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id }, data: { startsAtPrecision: StartPrecision.DATE } });
      return id;
    };
    const today = await dayOnly(new Date(Date.UTC(YEAR, 4, 7)));
    const others = [
      await dayOnly(new Date(Date.UTC(YEAR, 4, 8))),
      await slotAt(league, expectDefined(seasonId), new Date(Date.UTC(YEAR, 4, 7, 9))),
      await testSlotIdIn(getPrisma(), league.id, expectDefined(seasonId), new Date(Date.UTC(YEAR, 4, 7))),
    ];

    const due = await reader().findDaySlotsDue(now);

    expect(due).toContain(today);
    expect(due.filter((id) => others.includes(id))).toEqual([]);
  });
});

describe('EventSeasonReader.findPreviousSlotIds', () => {
  it('answers the same slot definition\'s slots in the league\'s Season before, the nearest earlier year, and none for its first Season or no definitions', async () => {
    const league = await syncedLeague([YEAR, YEAR - 1, YEAR - 3]);
    const [current = '', previous = '', first = ''] = league.seasonIds;
    const slotDefinitionId = await keyedSlotDefinitionId(getPrisma(), league.id, 'OPENING');
    const slotIn = (sportLeagueSeasonId: string) => seasonSlotOfDefinition(getPrisma(), { sportLeagueId: league.id, sportLeagueSeasonId }, slotDefinitionId, { isTestData: false, label: '' });
    await slotIn(current);
    const slots = { previous: await slotIn(previous), first: await slotIn(first) };
    const previousOf = (sportLeagueSeasonId: string, slotDefinitionIds: readonly string[]) => reader().findPreviousSlotIds({ sportLeagueId: league.id, sportLeagueSeasonId, slotDefinitionIds });

    await expect(previousOf(current, [slotDefinitionId])).resolves.toEqual([slots.previous]);
    await expect(previousOf(previous, [slotDefinitionId])).resolves.toEqual([slots.first]);
    await expect(previousOf(first, [slotDefinitionId])).resolves.toEqual([]);
    await expect(previousOf(current, [])).resolves.toEqual([]);
  });
});

describe('EventSeasonReader.findEventMappings', () => {
  it('answers each Season\'s events mapping, and null where the league\'s events are not synced, in one statement however many Seasons', async () => {
    const [synced, unsynced] = [await syncedLeague(), await syncedLeague()];
    await selectSyncProvider(getPrisma(), unsynced.id, unsynced.mappingId, [ProviderSyncKind.SCORES]);
    const seasonIds = [...synced.seasonIds, ...unsynced.seasonIds];

    const mappings = await reader().findEventMappings([...seasonIds, randomUUID()]);

    expect(mappings).toEqual(new Map([
      [seasonIds[0], { events: { sportLeagueProviderMappingId: synced.mappingId, providerRowId: BALLDONTLIE_TEST_PROVIDER_ID, providerCode: ProviderCode.BALLDONTLIE }, ourKeys: [] }],
      [seasonIds[1], { events: null, ourKeys: [] }],
    ]));
    await expect(reader().findEventMappings([])).resolves.toEqual(new Map());
    await expectSameStatementCount({
      seed: async (count) => (await syncedLeague(Array.from({ length: count }, (_unused, index) => YEAR + index))).seasonIds,
      call: (ids) => reader().findEventMappings(ids),
      rowsShown: (answered) => answered.size,
    });
  });
});

describe('EventSeasonReader.findFeedSeason', () => {
  it('answers the mapping, the Season\'s provider id and the event\'s own slots through the kind\'s sync, in one statement, and null for another provider or a kind the league does not sync', async () => {
    const league = await syncedLeague();
    const event = await eventOf(league);
    await slotAt(league, event.seasonId, new Date(Date.UTC(YEAR, 5, 7)));

    const { result, statements } = await recordStatements(() => reader().findFeedSeason(event.id, ProviderCode.BALLDONTLIE, ProviderSyncKind.FIELD));

    expect(result).toMatchObject({ sportLeagueProviderMappingId: league.mappingId, providerSeasonId: String(YEAR), timeZone: 'UTC', slots: [{ id: event.slotId, slotDefinitionId: event.slotDefinitionId }] });
    expect(result?.slots).toHaveLength(1);
    expect(statements).toHaveLength(1);
    await expect(reader().findFeedSeason(event.id, ProviderCode.TEST_DATA, ProviderSyncKind.FIELD)).resolves.toBeNull();
    await selectSyncProvider(getPrisma(), league.id, league.mappingId, [ProviderSyncKind.EVENTS]);
    await expect(reader().findFeedSeason(event.id, ProviderCode.BALLDONTLIE, ProviderSyncKind.FIELD)).resolves.toBeNull();
  });
});

describe('EventSeasonReader.findConfirmedGameIds and findPlacedGames', () => {
  it('answer the games confirmed in the event\'s slot, the second only while its league reads its field from that mapping, and neither another slot\'s games', async () => {
    const league = await syncedLeague();
    const event = await eventOf(league);
    const elsewhere = await slotAt(league, event.seasonId, new Date(Date.UTC(YEAR, 5, 7)));
    await confirmGame(league, event.slotId, league.mappingId, 'game-2');
    await confirmGame(league, event.slotId, league.mappingId, 'game-1');
    await confirmGame(league, elsewhere, league.mappingId, 'game-elsewhere');

    await expect(reader().findConfirmedGameIds([event.slotId], ProviderCode.BALLDONTLIE)).resolves.toEqual(new Map([[event.slotId, ['game-1', 'game-2']]]));
    await expect(reader().findConfirmedGameIds([event.slotId], ProviderCode.TEST_DATA)).resolves.toEqual(new Map());
    await expect(reader().findConfirmedGameIds([], ProviderCode.BALLDONTLIE)).resolves.toEqual(new Map());
    await expect(reader().findPlacedGames(event.id, ProviderCode.BALLDONTLIE)).resolves.toEqual([{ seasonSlotId: event.slotId, providerGameId: 'game-1' }, { seasonSlotId: event.slotId, providerGameId: 'game-2' }]);
    await selectSyncProvider(getPrisma(), league.id, league.mappingId, [ProviderSyncKind.EVENTS]);
    await expect(reader().findPlacedGames(event.id, ProviderCode.BALLDONTLIE)).resolves.toEqual([]);
  });

  it('EventSeasonReader.findConfirmedGameIds reads 20 slots\' games in the same statements as 2', async () => {
    await expectSameStatementCount({
      seed: async (count) => {
        const league = await syncedLeague();
        const slotIds: string[] = [];
        for (let index = 0; index < count; index += 1) {
          const slotId = await slotAt(league, expectDefined(league.seasonIds[0]), new Date(Date.UTC(YEAR, 4, 1 + index)));
          await confirmGame(league, slotId, league.mappingId, `game-${String(index)}`);
          slotIds.push(slotId);
        }
        return slotIds;
      },
      call: (slotIds) => reader().findConfirmedGameIds(slotIds, ProviderCode.BALLDONTLIE),
      rowsShown: (games) => games.size,
    });
  });
});

describe('EventSeasonReader.findSeating and scoresFormat', () => {
  it('EventSeasonReader.findSeating answers no seats and no groups to name for an event whose slots have no bracket, in one statement', async () => {
    const event = await eventOf(await syncedLeague());

    const { result, statements } = await recordStatements(() => reader().findSeating(event.id));

    expect(result).toEqual({ emptySeatCount: null, unnamedSeedGroups: [] });
    expect(statements).toHaveLength(1);
  });

  it('EventSeasonReader.scoresFormat says yes for a format the mapping the league reads its scores from lists, and no for another format, another league, or once its scores are not synced', async () => {
    const [league, other] = [await syncedLeague(), await syncedLeague()];
    await getPrisma().sportLeagueProviderMappingScoredFormat.create({ data: { sportLeagueId: league.id, sportLeagueProviderMappingId: league.mappingId, format: CompetitionFormat.INDIVIDUAL_SCORE } });

    await expect(reader().scoresFormat(league.id, CompetitionFormat.INDIVIDUAL_SCORE)).resolves.toBe(true);
    await expect(reader().scoresFormat(league.id, CompetitionFormat.TEAM_SCORE)).resolves.toBe(false);
    await expect(reader().scoresFormat(other.id, CompetitionFormat.INDIVIDUAL_SCORE)).resolves.toBe(false);
    await selectSyncProvider(getPrisma(), league.id, league.mappingId, [ProviderSyncKind.EVENTS]);
    await expect(reader().scoresFormat(league.id, CompetitionFormat.INDIVIDUAL_SCORE)).resolves.toBe(false);
  });
});

describe('EventSeasonReader.findGameMappings', () => {
  it('answers the provider\'s one mapping the league\'s syncs read and none naming our own keys for a league fed by one provider, none for another provider or none asked, in one statement, and empty for a league that does not exist', async () => {
    const league = await syncedLeague();

    const { result, statements } = await recordStatements(() => reader().findGameMappings(league.id, ProviderCode.BALLDONTLIE));

    expect(result).toEqual({ atProvider: [league.mappingId], ourKeys: [] });
    expect(statements).toHaveLength(1);
    await expect(reader().findGameMappings(league.id, ProviderCode.TEST_DATA)).resolves.toEqual({ atProvider: [], ourKeys: [] });
    await expect(reader().findGameMappings(league.id, null)).resolves.toEqual({ atProvider: [], ourKeys: [] });
    await expect(reader().findGameMappings(randomUUID(), ProviderCode.BALLDONTLIE)).resolves.toEqual({ atProvider: [], ourKeys: [] });
  });
});
