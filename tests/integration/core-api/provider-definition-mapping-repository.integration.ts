import { recordStatements } from '../statement-log';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { ParticipantType, ProviderCode, ProviderSyncKind, SlotProviderMatchType, Sport, PositionProviderCodeMeaning } from '@poolmaster/shared/domain';
import { FED_FACTS } from '../../support/fed-facts';
import { asWriteRoute, cleanupTestData, eachCallAsWriteRoute, getPrisma, setupIntegrationTests, teardownIntegrationTests, integrationAdapters, integrationOwners, sportIdOf } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo } from '../../support/league-sync';
import { reg } from '../../support/provider-places';
import { nameSlotDefinitionFor } from '../../support/sync-slots';
import { sportRowKeys } from '../../support/sport-rows';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { createMatchRow } from '../../support/match-rows';
import { sportPlay } from '../../support/sport-play';
import { linkTestSlot } from '../../support/test-slots';

// The provider mapping rows of a league's definitions (#3282) against real Postgres: what the
// league's definitions read answers, and that the tables' unique keys decide what a write adds.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const repository = () => eachCallAsWriteRoute(integrationOwners().ingestion.providerDefinitionMappings, ['addMissing']);

async function golfLeague() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  return prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Mapping Tour ${randomUUID().slice(0, 8)}` },
    select: { id: true, name: true },
  });
}

/** A synced league with one definition of each kind: a slot, a position, a conference with a division, and a seed group. */
async function leagueWithDefinitions() {
  const prisma = getPrisma();
  const league = await golfLeague();
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
  const slotId = await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: `open ${randomUUID().slice(0, 8)}`, seasonIds: [], covered: false });
  const slot = await prisma.sportLeagueCompetitionSlot.findUniqueOrThrow({ where: { id: slotId }, select: { id: true, key: true, sportLeagueCompetitionId: true } });
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'QB', displayOrder: 1, isFieldEligible: true }, select: { id: true, code: true } });
  const conference = await prisma.sportLeagueConference.create({
    data: { sportLeagueId: league.id, code: 'EAST', name: 'East', description: 'The eastern teams.', displayOrder: 1 },
    select: { id: true, code: true },
  });
  const division = await prisma.sportLeagueConferenceDivision.create({
    data: { sportLeagueId: league.id, conferenceId: conference.id, code: 'ATLANTIC', name: 'Atlantic', description: 'The Atlantic teams.', displayOrder: 1 },
    select: { id: true, conferenceId: true, code: true },
  });
  const seedGroup = await prisma.sportLeagueCompetitionSeedGroup.create({
    data: { sportLeagueId: league.id, sportLeagueCompetitionId: slot.sportLeagueCompetitionId, code: 'EAST', name: 'East', description: 'The eastern bracket.', orderIndex: 1, namedPerSeason: false },
    select: { id: true, sportLeagueCompetitionId: true, code: true },
  });
  const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
  const sportLeagueSeasonId = await seasonOf(league.id);
  // One event its events provider names by an id of its own, and one of a Season slate, read by its Season's id (#2338).
  const events = integrationOwners().events.sportEvents;
  const event = await createSportEventRow(events, { sportLeagueId: league.id, sportLeagueSeasonId, name: 'The Open', startDate: new Date('2027-07-15T00:00:00.000Z'), autoLifecycleEnabled: true });
  await prisma.sportEventProviderMapping.create({ data: { sportEventId: event.id, providerId: provider.id, sportLeagueProviderMappingId, externalId: `open-${randomUUID().slice(0, 8)}` } });
  const slateEvent = await createSportEventRow(events, { sportLeagueId: league.id, sportLeagueSeasonId, name: 'Week 1', startDate: new Date('2027-07-22T00:00:00.000Z'), autoLifecycleEnabled: true });
  const poolmaster = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
  // A Game of the own event, and two players: one the events provider fed, one a document of POOLMASTER made under its own id.
  await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, event, [{ roundNumber: 1, scheduledDate: event.startDate }]));
  const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportEventSlotId: true } });
  const match = await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: true });
  const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
  const player = async (name: string, providerId: string, externalId: string) => {
    const made = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name, participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: made.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId, externalId } });
    return made;
  };
  const fedPlayer = await player('Fed Player', provider.id, `fed-${randomUUID().slice(0, 8)}`);
  const documentPlayer = await player('Document Player', poolmaster.id, `doc-${randomUUID().slice(0, 8)}`);
  return { league, sportLeagueSeasonId, sportLeagueProviderMappingId, providerRowId: poolmaster.id, balldontlieRowId: provider.id, slot, position, conference, division, seedGroup, event, slateEvent, game, fedPlayer, documentPlayer };
}

/** A Season of the league, made for it. */
async function seasonOf(sportLeagueId: string): Promise<string> {
  const season = await getPrisma().sportLeagueSeason.create({ data: { sportLeagueId, championshipYear: 2027, name: '2027', startsAt: new Date('2027-01-01T00:00:00.000Z'), endsAt: new Date('2027-12-31T23:59:59.000Z') }, select: { id: true } });
  return season.id;
}

type Definitions = Awaited<ReturnType<typeof leagueWithDefinitions>>;

/** Each definition mapped by its own key or code, as the identity action maps them. */
const ownKeyRows = ({ slot, position, conference, division, seedGroup }: Definitions) => ({
  slots: [{ slotDefinitionId: slot.id, place: { matchType: SlotProviderMatchType.PROVIDER_CODE, code: slot.key } }],
  positions: [{ positionId: position.id, providerCode: position.code }],
  conferences: [{ conferenceId: conference.id, providerCode: conference.code }],
  divisions: [{ conferenceId: division.conferenceId, divisionId: division.id, providerCode: division.code }],
  seedGroups: [{ sportLeagueCompetitionId: seedGroup.sportLeagueCompetitionId, seedGroupId: seedGroup.id, providerValue: seedGroup.code }],
});

/** The league's own ids at the provider naming our keys, each asked of its owner and written through it, as the identity action does. */
async function addOwnIds(made: Definitions) {
  const { sportEvents, sportEventRoundMatchGames, participantProviderMappings, sportLeagueSeasons } = integrationAdapters();
  const { sportLeagueProviderMappingId, providerRowId, league } = made;
  const eventIds = await sportEvents.findIdsNamedByEventsProvider(league.id);
  const gameIds = await sportEventRoundMatchGames.findIdsOfSportLeague(league.id);
  const participants = await participantProviderMappings.findWithoutIdAtProviders(league.id, [providerRowId]);
  return asWriteRoute(async () => ({
    events: await sportEvents.addMissingProviderIds(eventIds.map((sportEventId) => ({ sportEventId, providerId: providerRowId, sportLeagueProviderMappingId, externalId: sportEventId }))),
    participants: await participantProviderMappings.addMissingProviderIds(league.id, participants.map((row) => ({ ...row, externalId: row.participantId }))),
    games: await sportEventRoundMatchGames.addMissingProviderIds(league.id, gameIds.map((gameId) => ({ sportEventRoundMatchGameId: gameId, sportLeagueProviderMappingId, externalId: gameId }))),
    seasons: await sportLeagueSeasons.addMissingProviderIds(league.id, [{ sportLeagueSeasonId: made.sportLeagueSeasonId, sportLeagueProviderMappingId, providerSeasonId: made.sportLeagueSeasonId }]),
  }));
}

describe('SportLeagueSyncReader.findMappingDefinitions', () => {
  it('[league-syncing] answers the league\'s definitions of each kind and its Seasons with the provider mapping it syncs from, its provider\'s name and whether it names our keys, as its row reads now', async () => {
    const made = await leagueWithDefinitions();
    const provider = await getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true, code: true, name: true, namesOurKeys: true } });
    const providerLeague = await getPrisma().providerLeague.findFirstOrThrow({ where: { code: 'pga', providerId: provider.id }, select: { id: true } });

    expect(await integrationAdapters().sportLeagueSyncs.findMappingDefinitions(made.league.id)).toEqual({
      sportLeagueId: made.league.id,
      sportLeagueName: made.league.name,
      syncMappings: [{ id: made.sportLeagueProviderMappingId, providerLeagueId: providerLeague.id, provider }],
        seasonIds: [made.sportLeagueSeasonId],
      // The Game's round is played in a test slot of the league's, made with it.
      slots: expect.arrayContaining([{ id: made.slot.id, key: made.slot.key }]),
      positions: [made.position],
      conferences: [made.conference],
      divisions: [made.division],
      seedGroups: [made.seedGroup],
    });
  });

  it('[league-not-syncing] answers a null provider mapping and empty lists for a league that syncs from none and has no definitions', async () => {
    const league = await golfLeague();

    expect(await integrationAdapters().sportLeagueSyncs.findMappingDefinitions(league.id)).toEqual({
      sportLeagueId: league.id, sportLeagueName: league.name, syncMappings: [], seasonIds: [], slots: [], positions: [], conferences: [], divisions: [], seedGroups: [],
    });
  });

  it('[league-split] answers each provider mapping the league\'s syncs read once, in the sync kinds\' order, when its events and scores read different providers (#3288)', async () => {
    const prisma = getPrisma();
    const made = await leagueWithDefinitions();
    const poolmaster = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true, code: true, name: true, namesOurKeys: true } });
    const code = `split-${randomUUID().slice(0, 8)}`;
    const documents = await eachCallAsWriteRoute(integrationOwners().ingestion.providerSettings, ['createLeague']).createLeague(poolmaster.id, { code, name: `Split ${code}`, sportId: await sportIdOf(Sport.GOLF), quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 });
    if (documents === 'CODE_TAKEN') throw new Error('The test provider league was not made');
    const scores = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: made.league.id, providerLeagueId: documents.id }, select: { id: true } });
    await prisma.sportLeagueSyncProvider.update({ where: { sportLeagueId_syncKind: { sportLeagueId: made.league.id, syncKind: 'SCORES' } }, data: { sportLeagueProviderMappingId: scores.id } });

    const found = await integrationAdapters().sportLeagueSyncs.findMappingDefinitions(made.league.id);

    expect(found?.syncMappings.map((mapping) => [mapping.id, mapping.provider.code, mapping.provider.namesOurKeys])).toEqual([
      [made.sportLeagueProviderMappingId, ProviderCode.BALLDONTLIE, false],
      [scores.id, ProviderCode.POOLMASTER, true],
    ]);
    await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueId: made.league.id } });
    await prisma.sportLeagueProviderMapping.delete({ where: { id: scores.id } });
    await prisma.providerLeague.delete({ where: { id: documents.id } });
  });

  it('[league-unknown] answers null for a league that does not exist', async () => {
    expect(await integrationAdapters().sportLeagueSyncs.findMappingDefinitions(randomUUID())).toBeNull();
  });
});

describe('the ids of a league\'s events, participants, Games and Seasons at a provider naming our keys (#3288), each read and written by its owner', () => {
  it('PrismaSportEventRepository.findIdsNamedByEventsProvider answers the events the league\'s events provider names by an id of their own, leaving out a Season slate\'s, which findIdsOfSportLeague answers too, and another league\'s', async () => {
    const [made, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const { sportEvents } = integrationAdapters();

    expect(await sportEvents.findIdsNamedByEventsProvider(made.league.id)).toEqual([made.event.id]);
    expect(await sportEvents.findIdsOfSportLeague(made.league.id)).toEqual([made.event.id, made.slateEvent.id].sort());
    expect(await sportEvents.findIdsOfSportLeague(other.league.id)).toEqual([other.event.id, other.slateEvent.id].sort());
    expect(await sportEvents.findIdsOfSportLeague(randomUUID())).toEqual([]);
  });

  it('PrismaSportLeagueParticipantProviderMappingRepository.findWithoutIdAtProviders answers a row for each provider asked about that a participant of the league holds no id at, leaving out one holding an id at them all, and another league\'s', async () => {
    const [made] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const unmapped = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: made.league.id, name: 'Unmapped Player', participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });

    const { participantProviderMappings } = integrationAdapters();
    const missing = (participantId: string, providerId: string) => ({ participantId, participantType: ParticipantType.INDIVIDUAL, providerId });
    const inOrder = (rows: ReturnType<typeof missing>[]) => [...rows].sort((left, right) => left.participantId.localeCompare(right.participantId));

    expect(await participantProviderMappings.findWithoutIdAtProviders(made.league.id, [made.providerRowId]))
      .toEqual(inOrder([missing(made.fedPlayer.id, made.providerRowId), missing(unmapped.id, made.providerRowId)]));
    // Two providers, one of them named twice: each participant's own missing ones, once each.
    expect(await participantProviderMappings.findWithoutIdAtProviders(made.league.id, [made.providerRowId, made.balldontlieRowId, made.providerRowId])).toEqual(inOrder([
      missing(made.fedPlayer.id, made.providerRowId),
      missing(made.documentPlayer.id, made.balldontlieRowId),
      missing(unmapped.id, made.providerRowId),
      missing(unmapped.id, made.balldontlieRowId),
    ]));
    expect(await participantProviderMappings.findWithoutIdAtProviders(made.league.id, [])).toEqual([]);
  });

  it('PrismaSportLeagueParticipantProviderMappingRepository.findFeedIdsInLeague answers every id the league\'s own participants have at the provider, leaving out another league\'s and one with none there, and findFeedIdOfEach the lowest id of each whichever its league, each in one statement and none for no participants', async () => {
    const [made, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const { participantProviderMappings } = integrationAdapters();
    const mappedAt = { provider: { code: ProviderCode.BALLDONTLIE } };
    const idOf = async (participantId: string) => (await getPrisma().sportLeagueParticipantProviderMapping.findFirstOrThrow({ where: { participantId, ...mappedAt }, select: { externalId: true, providerId: true, participantType: true } }));
    const [mine, theirs] = [await idOf(made.fedPlayer.id), await idOf(other.fedPlayer.id)];
    // Sorted before the id its league made it with, and written after it.
    const lower = `!${mine.externalId}`;
    await getPrisma().sportLeagueParticipantProviderMapping.create({ data: { participantId: made.fedPlayer.id, sportLeagueId: made.league.id, providerId: mine.providerId, participantType: mine.participantType, externalId: lower } });
    const asked = [made.fedPlayer.id, made.documentPlayer.id, made.fedPlayer.id, other.fedPlayer.id];

    const inLeague = await recordStatements(() => participantProviderMappings.findFeedIdsInLeague(ProviderCode.BALLDONTLIE, made.league.id, asked));
    const ofEach = await recordStatements(() => participantProviderMappings.findFeedIdOfEach(ProviderCode.BALLDONTLIE, asked));
    const none = await recordStatements(async () => [await participantProviderMappings.findFeedIdsInLeague(ProviderCode.BALLDONTLIE, made.league.id, []), await participantProviderMappings.findFeedIdOfEach(ProviderCode.BALLDONTLIE, [])]);

    expect(inLeague.result).toEqual([lower, mine.externalId].map((externalId) => ({ participantId: made.fedPlayer.id, externalId })));
    expect(ofEach.result).toEqual(new Map([[made.fedPlayer.id, lower], [other.fedPlayer.id, theirs.externalId]]));
    expect([inLeague.statements.length, ofEach.statements.length]).toEqual([1, 1]);
    expect(none).toMatchObject({ result: [[], new Map()], statements: [] });
  });

  it('PrismaSportLeagueRepository.findMappingIdsSyncing answers the mappings to the provider league that a league\'s sync of the kind reads, and none for one only mapped to it or a provider league no league syncs from', async () => {
    const prisma = getPrisma();
    const [made, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const { providerLeagueId } = await prisma.sportLeagueProviderMapping.findUniqueOrThrow({ where: { id: made.sportLeagueProviderMappingId }, select: { providerLeagueId: true } });
    await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueId: other.league.id, syncKind: 'SCORES' } });
    const { sportLeagues } = integrationAdapters();

    const scores = await sportLeagues.findMappingIdsSyncing(providerLeagueId, ProviderSyncKind.SCORES);

    expect(scores).toContain(made.sportLeagueProviderMappingId);
    expect(scores).not.toContain(other.sportLeagueProviderMappingId);
    expect(await sportLeagues.findMappingIdsSyncing(providerLeagueId, ProviderSyncKind.EVENTS)).toEqual(expect.arrayContaining([made.sportLeagueProviderMappingId, other.sportLeagueProviderMappingId]));
    expect(await sportLeagues.findMappingIdsSyncing(randomUUID(), ProviderSyncKind.EVENTS)).toEqual([]);
  });

  it('[leaves-others] each owner\'s addMissingProviderIds adds one id per row, none when the same rows are written again or no row is given, and none at another league', async () => {
    const prisma = getPrisma();
    const [made, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const ports = integrationAdapters();

    const first = await addOwnIds(made);
    const second = await addOwnIds(made);

    // The player a POOLMASTER document made keeps the id it holds there, and gains no second.
    expect(first).toEqual({ events: 1, participants: 1, games: 1, seasons: 1 });
    expect(second).toEqual({ events: 0, participants: 0, games: 0, seasons: 0 });
    expect(await Promise.all([ports.sportEvents.addMissingProviderIds([]), ports.participantProviderMappings.addMissingProviderIds(made.league.id, []), ports.sportEventRoundMatchGames.addMissingProviderIds(made.league.id, []), ports.sportLeagueSeasons.addMissingProviderIds(made.league.id, [])])).toEqual([0, 0, 0, 0]);
    const at = { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId };
    expect(await prisma.sportEventProviderMapping.findMany({ where: { ...at, providerId: made.providerRowId }, select: { sportEventId: true, externalId: true } })).toEqual([{ sportEventId: made.event.id, externalId: made.event.id }]);
    expect(await prisma.sportLeagueParticipantProviderMapping.findMany({ where: { sportLeagueId: made.league.id, providerId: made.providerRowId }, select: { participantId: true, externalId: true }, orderBy: { participantId: 'asc' } }))
      .toEqual([{ participantId: made.fedPlayer.id, externalId: made.fedPlayer.id }, { participantId: made.documentPlayer.id, externalId: expect.stringMatching(/^doc-/) }].sort((left, right) => left.participantId.localeCompare(right.participantId)));
    expect(await prisma.sportEventRoundMatchGameProviderMapping.findMany({ where: at, select: { sportEventRoundMatchGameId: true, externalId: true } })).toEqual([{ sportEventRoundMatchGameId: made.game.id, externalId: made.game.id }]);
    expect(await prisma.sportLeagueSeasonProviderMapping.findMany({ where: at, select: { sportLeagueSeasonId: true, providerSeasonId: true } })).toEqual([{ sportLeagueSeasonId: made.sportLeagueSeasonId, providerSeasonId: made.sportLeagueSeasonId }]);
    expect(await prisma.sportEventProviderMapping.count({ where: { sportEventId: other.event.id, providerId: other.providerRowId } })).toBe(0);
    expect(await prisma.sportEventRoundMatchGameProviderMapping.count({ where: { sportEventRoundMatchGameId: other.game.id } })).toBe(0);
    expect(await prisma.sportLeagueSeasonProviderMapping.count({ where: { sportLeagueSeasonId: other.sportLeagueSeasonId } })).toBe(0);
  });

  it('leaves a Season a root admin already gave an id at the mapping with that id, and adds no second (#3288)', async () => {
    const prisma = getPrisma();
    const made = await leagueWithDefinitions();
    await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: made.league.id, sportLeagueSeasonId: made.sportLeagueSeasonId, sportLeagueProviderMappingId: made.sportLeagueProviderMappingId, providerSeasonId: '2027' } });

    const added = await addOwnIds(made);

    expect(added.seasons).toBe(0);
    expect(await prisma.sportLeagueSeasonProviderMapping.findMany({ where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId }, select: { sportLeagueSeasonId: true, providerSeasonId: true } }))
      .toEqual([{ sportLeagueSeasonId: made.sportLeagueSeasonId, providerSeasonId: '2027' }]);
  });

  it('leaves an event that already has an id at the provider as it is, and does not count it: an event holds one id per provider', async () => {
    const prisma = getPrisma();
    const made = await leagueWithDefinitions();
    await prisma.sportEventProviderMapping.create({ data: { sportEventId: made.event.id, providerId: made.providerRowId, sportLeagueProviderMappingId: made.sportLeagueProviderMappingId, externalId: 'its-own-id' } });

    const added = await addOwnIds(made);

    expect(added.events).toBe(0);
    expect(await prisma.sportEventProviderMapping.findMany({ where: { sportEventId: made.event.id, providerId: made.providerRowId }, select: { externalId: true } })).toEqual([{ externalId: 'its-own-id' }]);
  });

  it('leave out a test event and its Games, which take their ids from their load alone, and adding the ids they answer keeps every id a load wrote for them (#3290)', async () => {
    const prisma = getPrisma();
    const made = await leagueWithDefinitions();
    // A test event its events provider names, with a Game holding the id a document's load wrote at the provider naming our keys.
    const testEvent = await createSportEventRow(integrationOwners().events.sportEvents, { sportLeagueId: made.league.id, sportLeagueSeasonId: made.sportLeagueSeasonId, name: 'Test Open', startDate: new Date('2027-08-05T00:00:00.000Z'), autoLifecycleEnabled: true });
    await linkTestSlot(prisma, testEvent);
    await prisma.sportEventProviderMapping.create({ data: { sportEventId: testEvent.id, providerId: made.balldontlieRowId, sportLeagueProviderMappingId: made.sportLeagueProviderMappingId, externalId: `test-${randomUUID().slice(0, 8)}` } });
    await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, testEvent, [{ roundNumber: 1, scheduledDate: testEvent.startDate }]));
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: testEvent.id }, select: { id: true, sportEventSlotId: true } });
    const match = await createMatchRow(prisma, { sportEventId: testEvent.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: true });
    const testGame = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
    const loadedId = `loaded-${randomUUID().slice(0, 8)}`;
    await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: testGame.id, sportLeagueId: made.league.id, sportLeagueProviderMappingId: made.sportLeagueProviderMappingId, externalId: loadedId } });

    await addOwnIds(made);

    expect(await integrationAdapters().sportEvents.findIdsNamedByEventsProvider(made.league.id)).toEqual([made.event.id]);
    expect(await integrationAdapters().sportEventRoundMatchGames.findIdsOfSportLeague(made.league.id)).toEqual([made.game.id]);
    expect(await prisma.sportEventRoundMatchGameProviderMapping.findMany({ where: { sportEventRoundMatchGameId: testGame.id }, select: { externalId: true } })).toEqual([{ externalId: loadedId }]);
    expect(await prisma.sportEventProviderMapping.count({ where: { sportEventId: testEvent.id, providerId: made.providerRowId } })).toBe(0);
  });
});

describe('PrismaProviderDefinitionMappingRepository', () => {
  it('PrismaProviderDefinitionMappingRepository.findConferenceCodes and findSeedGroupValues answer the league\'s own codes and values at the provider asked, leaving out another provider\'s and another league\'s', async () => {
    const [mine, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    for (const made of [mine, other]) await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], ownKeyRows(made));

    const codes = await repository().findConferenceCodes(mine.league.id, ProviderCode.BALLDONTLIE);

    expect(codes).toEqual({
      conferences: [{ conferenceId: mine.conference.id, providerCode: 'EAST', sportLeagueProviderMappingId: mine.sportLeagueProviderMappingId }],
      divisions: [{ divisionId: mine.division.id, providerCode: 'ATLANTIC', sportLeagueProviderMappingId: mine.sportLeagueProviderMappingId }],
    });
    await expect(repository().findConferenceCodes(mine.league.id, ProviderCode.POOLMASTER)).resolves.toEqual({ conferences: [], divisions: [] });
    await expect(repository().findSeedGroupValues(mine.sportLeagueProviderMappingId)).resolves.toEqual([{ sportLeagueCompetitionId: mine.seedGroup.sportLeagueCompetitionId, seedGroupId: mine.seedGroup.id, providerValue: 'EAST' }]);
  });

  it('PrismaProviderDefinitionMappingRepository.namesPosition is yes where the league\'s mapping to the provider league holds a code naming a position, and no for a mapping whose codes only state none, another provider league and another league', async () => {
    const prisma = getPrisma();
    const [mine, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const { providerLeagueId } = await prisma.sportLeagueProviderMapping.findUniqueOrThrow({ where: { id: mine.sportLeagueProviderMappingId }, select: { providerLeagueId: true } });
    await prisma.sportLeaguePositionProviderMapping.deleteMany({ where: { sportLeagueId: { in: [mine.league.id, other.league.id] } } });
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: mine.league.id, sportLeagueProviderMappingId: mine.sportLeagueProviderMappingId, meaning: 'STATES_NO_POSITION', providerCode: 'NONE' } });
    await expect(repository().namesPosition(mine.league.id, providerLeagueId)).resolves.toBe(false);

    await repository().addMissing(mine.league.id, [mine.sportLeagueProviderMappingId], ownKeyRows(mine));

    await expect(repository().namesPosition(mine.league.id, providerLeagueId)).resolves.toBe(true);
    await expect(repository().namesPosition(mine.league.id, randomUUID())).resolves.toBe(false);
    await expect(repository().namesPosition(other.league.id, providerLeagueId)).resolves.toBe(false);
  });

  it('leaves a league whose only code states no position out of the leagues that sync a roster, beside one whose code names a position', async () => {
    const prisma = getPrisma();
    const [stating, naming] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const leagueIds = [stating.league.id, naming.league.id];
    const mappingIds = [stating.sportLeagueProviderMappingId, naming.sportLeagueProviderMappingId];
    await prisma.sportLeaguePositionProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: stating.league.id, sportLeagueProviderMappingId: stating.sportLeagueProviderMappingId, meaning: 'STATES_NO_POSITION', providerCode: 'NONE' } });
    await repository().addMissing(naming.league.id, [naming.sportLeagueProviderMappingId], ownKeyRows(naming));

    await expect(repository().findLeaguesNamingPositions(mappingIds)).resolves.toEqual(new Set([naming.league.id]));
    const syncing = await repository().findLeaguesSyncingRoster();
    expect(leagueIds.filter((id) => syncing.has(id))).toEqual([naming.league.id]);
  });

  it('PrismaProviderDefinitionMappingRepository.findPlacedByWindow and isPlacedByConfirmedGames answer for the mapping asked alone, and findPlacedByConfirmedGames for its provider, each by its own kind of placement, and read nothing for no definitions', async () => {
    const prisma = getPrisma();
    const [mine, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const asked = { mapping: mine.sportLeagueProviderMappingId, slot: mine.slot.id };
    const answers = async () => [
      [...await repository().findPlacedByWindow(asked.mapping, [asked.slot, other.slot.id])],
      await repository().isPlacedByConfirmedGames(asked.mapping, asked.slot),
      [...await repository().findPlacedByWindow(other.sportLeagueProviderMappingId, [asked.slot])],
      await repository().isPlacedByConfirmedGames(other.sportLeagueProviderMappingId, asked.slot),
    ];
    const place = (matchType: 'DATE_WINDOW' | 'REST_OF_PHASE') => prisma.sportLeagueCompetitionSlotProviderMapping.create({
      data: { sportLeagueId: mine.league.id, sportLeagueProviderMappingId: asked.mapping, sportLeagueCompetitionSlotId: asked.slot, matchType }, select: { id: true },
    });
    await expect(answers()).resolves.toEqual([[], false, [], false]);

    const byWindow = await place('DATE_WINDOW');
    await expect(answers()).resolves.toEqual([[asked.slot], false, [], false]);
    await prisma.sportLeagueCompetitionSlotProviderMapping.delete({ where: { id: byWindow.id } });
    await place('REST_OF_PHASE');
    await expect(answers()).resolves.toEqual([[], true, [], false]);
    const { sportLeagueProviderMapping } = await prisma.sportLeagueCompetitionSlotProviderMapping.findFirstOrThrow({
      where: { sportLeagueProviderMappingId: asked.mapping, sportLeagueCompetitionSlotId: asked.slot, matchType: 'REST_OF_PHASE' },
      select: { sportLeagueProviderMapping: { select: { providerLeague: { select: { provider: { select: { code: true } } } } } } },
    });
    const { code } = sportLeagueProviderMapping.providerLeague.provider;
    const elsewhere = code === ProviderCode.BALLDONTLIE ? ProviderCode.TEST_DATA : ProviderCode.BALLDONTLIE;
    await expect(repository().findPlacedByConfirmedGames([asked.slot, other.slot.id], code)).resolves.toEqual(new Set([asked.slot]));
    await expect(repository().findPlacedByConfirmedGames([asked.slot], elsewhere)).resolves.toEqual(new Set());
    expect((await recordStatements(() => repository().findPlacedByConfirmedGames([], code))).statements).toHaveLength(0);

    expect((await recordStatements(() => repository().findPlacedByWindow(asked.mapping, []))).statements).toHaveLength(0);
  });

  it('PrismaProviderDefinitionMappingRepository.findSlotPlacements says how the mapping places each slot definition, by place, window, confirmed games or calendar week, leaving out one placed by name alone and another mapping\'s', async () => {
    const prisma = getPrisma();
    const made = await leagueWithDefinitions();
    const at = { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId, sportLeagueCompetitionSlotId: made.slot.id };
    const named = repository().findSlotPlacements(made.sportLeagueProviderMappingId);
    await expect(named).resolves.toEqual(new Map());

    const placedAs = async (row: Pick<Prisma.SportLeagueCompetitionSlotProviderMappingUncheckedCreateInput, 'matchType' | 'providerSeasonType' | 'providerPlace' | 'providerValue'>) => {
      const { id } = await prisma.sportLeagueCompetitionSlotProviderMapping.create({ data: { sportLeagueId: made.league.id, ...at, ...row }, select: { id: true } });
      const answer = await repository().findSlotPlacements(made.sportLeagueProviderMappingId);
      await prisma.sportLeagueCompetitionSlotProviderMapping.delete({ where: { id } });
      return [...answer];
    };
    const nothing = { place: null, byWindow: false, byConfirmedGames: false, byCalendarWeek: false };
    expect(await placedAs({ matchType: 'SEASON_PLACE', providerSeasonType: 'REGULAR_SEASON', providerPlace: 3 })).toEqual([[made.slot.id, { ...nothing, place: reg(3) }]]);
    expect(await placedAs({ matchType: 'DATE_WINDOW' })).toEqual([[made.slot.id, { ...nothing, byWindow: true }]]);
    expect(await placedAs({ matchType: 'REST_OF_PHASE' })).toEqual([[made.slot.id, { ...nothing, byConfirmedGames: true }]]);
    expect(await placedAs({ matchType: 'CALENDAR_WEEK' })).toEqual([[made.slot.id, { ...nothing, byCalendarWeek: true }]]);
    await expect(repository().findSlotPlacements(randomUUID())).resolves.toEqual(new Map());
  });

  it('PrismaProviderDefinitionMappingRepository.findSlotValuesOfLeague, findPositionCodesOfLeague and findValuesAt answer a slot\'s season type and place where it has one and null where it has a value, and the positions codes name, leaving out a code that states none and another league\'s (#3994)', async () => {
    const prisma = getPrisma();
    const [mine, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];
    const mappingId = mine.sportLeagueProviderMappingId;
    await repository().addMissing(mine.league.id, [mappingId], ownKeyRows(mine));
    await repository().addMissing(other.league.id, [other.sportLeagueProviderMappingId], ownKeyRows(other));
    await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: mine.league.id, sportLeagueProviderMappingId: mappingId, meaning: 'STATES_NO_POSITION', providerCode: 'NONE' } });
    const slotPlacesOf = async () => {
      const [ofLeague, atMappings] = [await repository().findSlotValuesOfLeague(mine.league.id), await repository().findValuesAt(mine.league.id, [mappingId, other.sportLeagueProviderMappingId])];
      return [ofLeague.map((slot) => [slot.slotDefinitionId, slot.providerValue, slot.providerSeasonPlace]), atMappings.slots.map((slot) => [slot.definitionId, slot.providerValue, slot.providerSeasonPlace])];
    };
    const byCode = [mine.slot.id, mine.slot.key, null];
    const byPlace = [mine.slot.id, null, { seasonType: 'REGULAR_SEASON', place: 3 }];

    const placedByCode = await slotPlacesOf();
    await prisma.sportLeagueCompetitionSlotProviderMapping.updateMany({
      where: { sportLeagueId: mine.league.id, matchType: 'PROVIDER_CODE' },
      data: { matchType: 'SEASON_PLACE', providerValue: null, providerSeasonType: 'REGULAR_SEASON', providerPlace: 3 },
    });
    const placedByPlace = await slotPlacesOf();
    const values = await repository().findValuesAt(mine.league.id, [mappingId, other.sportLeagueProviderMappingId]);

    for (const slots of placedByCode) expect(slots).toContainEqual(byCode);
    for (const slots of placedByPlace) expect(slots).toContainEqual(byPlace);
    expect(values.positions).toEqual([{ sportLeagueProviderMappingId: mappingId, providerValue: mine.position.code, definitionId: mine.position.id }]);
    await expect(repository().findPositionCodesOfLeague(mine.league.id)).resolves.toEqual([{ sportLeagueProviderMappingId: mappingId, providerCode: mine.position.code, positionId: mine.position.id }]);
  });

  describe('addMissing', () => {
    it('adds one row of each kind at the league\'s provider mapping, and adds none when the same rows are written again', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();

      const first = await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], ownKeyRows(made));
      const second = await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], ownKeyRows(made));

      expect(first).toEqual({ slots: 1, positions: 1, conferences: 1, divisions: 1, seedGroups: 1 });
      expect(second).toEqual({ slots: 0, positions: 0, conferences: 0, divisions: 0, seedGroups: 0 });
      const at = { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId };
      expect(await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({ where: { ...at, matchType: 'PROVIDER_CODE' }, select: { sportLeagueCompetitionSlotId: true, providerValue: true } }))
        .toEqual([{ sportLeagueCompetitionSlotId: made.slot.id, providerValue: made.slot.key }]);
      expect(await prisma.sportLeaguePositionProviderMapping.findMany({ where: at, select: { sportLeaguePositionId: true, providerCode: true } })).toEqual([{ sportLeaguePositionId: made.position.id, providerCode: 'QB' }]);
      expect(await prisma.sportLeagueConferenceProviderMapping.findMany({ where: at, select: { conferenceId: true, providerCode: true } })).toEqual([{ conferenceId: made.conference.id, providerCode: 'EAST' }]);
      expect(await prisma.sportLeagueConferenceDivisionProviderMapping.findMany({ where: at, select: { divisionId: true, providerCode: true } })).toEqual([{ divisionId: made.division.id, providerCode: 'ATLANTIC' }]);
      expect(await prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where: at, select: { seedGroupId: true, providerValue: true } })).toEqual([{ seedGroupId: made.seedGroup.id, providerValue: 'EAST' }]);
    });

    it('adds only the row of a definition made after an earlier write, leaving the earlier rows as they are', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], ownKeyRows(made));
      const later = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: made.league.id, code: 'RB', displayOrder: 2, isFieldEligible: true }, select: { id: true, code: true } });
      const rows = ownKeyRows(made);

      const added = await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], { ...rows, positions: [...rows.positions, { positionId: later.id, providerCode: later.code }] });

      expect(added).toEqual({ slots: 0, positions: 1, conferences: 0, divisions: 0, seedGroups: 0 });
      expect((await prisma.sportLeaguePositionProviderMapping.findMany({ where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId }, select: { providerCode: true }, orderBy: { providerCode: 'asc' } })).map((row) => row.providerCode))
        .toEqual(['QB', 'RB']);
    });

    it('leaves a value the provider mapping already maps to another definition as it is, and does not count it', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      const other = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: made.league.id, code: 'RB', displayOrder: 2, isFieldEligible: true }, select: { id: true } });
      await prisma.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: made.league.id, sportLeagueProviderMappingId: made.sportLeagueProviderMappingId, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: other.id, providerCode: 'QB' } });

      const added = await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], { ...ownKeyRows(made), slots: [], conferences: [], divisions: [], seedGroups: [] });

      expect(added.positions).toBe(0);
      expect(await prisma.sportLeaguePositionProviderMapping.findMany({ where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId }, select: { sportLeaguePositionId: true, providerCode: true } }))
        .toEqual([{ sportLeaguePositionId: other.id, providerCode: 'QB' }]);
    });

    it('adds a seed group\'s row in each competition whose group has the same code, each row its own competition\'s group', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      const own = await prisma.sportLeagueCompetition.findUniqueOrThrow({ where: { id: made.seedGroup.sportLeagueCompetitionId }, select: { sportLeaguePhaseId: true, leaguePhase: true } });
      const other = await prisma.sportLeagueCompetition.create({
        data: { sportLeagueId: made.league.id, sportLeaguePhaseId: own.sportLeaguePhaseId, leaguePhase: own.leaguePhase, eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'OTHER_CUP', orderIndex: 99 },
        select: { id: true },
      });
      const otherGroup = await prisma.sportLeagueCompetitionSeedGroup.create({
        data: { sportLeagueId: made.league.id, sportLeagueCompetitionId: other.id, code: made.seedGroup.code, name: 'East', description: 'The other cup\'s eastern bracket.', orderIndex: 1, namedPerSeason: false },
        select: { id: true },
      });
      const rows = ownKeyRows(made);

      const added = await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], { ...rows, seedGroups: [...rows.seedGroups, { sportLeagueCompetitionId: other.id, seedGroupId: otherGroup.id, providerValue: made.seedGroup.code }] });

      expect(added.seedGroups).toBe(2);
      expect(await prisma.sportLeagueCompetitionSeedGroupProviderMapping.findMany({ where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId }, select: { sportLeagueCompetitionId: true, seedGroupId: true, providerValue: true }, orderBy: { seedGroupId: 'asc' } }))
        .toEqual([
          { sportLeagueCompetitionId: made.seedGroup.sportLeagueCompetitionId, seedGroupId: made.seedGroup.id, providerValue: 'EAST' },
          { sportLeagueCompetitionId: other.id, seedGroupId: otherGroup.id, providerValue: 'EAST' },
        ].sort((left, right) => left.seedGroupId.localeCompare(right.seedGroupId)));
    });

    it('adds a slot\'s row by the season type and place the provider puts its games in, and adds none for the same place again', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      const rows = { slots: [{ slotDefinitionId: made.slot.id, place: reg(3) }], positions: [], conferences: [], divisions: [], seedGroups: [] };

      const first = await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], rows);
      const second = await repository().addMissing(made.league.id, [made.sportLeagueProviderMappingId], rows);

      expect([first.slots, second.slots]).toEqual([1, 0]);
      expect(await prisma.sportLeagueCompetitionSlotProviderMapping.findMany({
        where: { sportLeagueProviderMappingId: made.sportLeagueProviderMappingId, matchType: 'SEASON_PLACE' },
        select: { sportLeagueCompetitionSlotId: true, providerValue: true, providerSeasonType: true, providerPlace: true },
      })).toEqual([{ sportLeagueCompetitionSlotId: made.slot.id, providerValue: null, providerSeasonType: 'REGULAR_SEASON', providerPlace: 3 }]);
    });

    it('adds no row at another league\'s provider mapping', async () => {
      const prisma = getPrisma();
      const [mine, other] = [await leagueWithDefinitions(), await leagueWithDefinitions()];

      await repository().addMissing(mine.league.id, [mine.sportLeagueProviderMappingId], ownKeyRows(mine));

      expect(await prisma.sportLeaguePositionProviderMapping.count({ where: { sportLeagueProviderMappingId: other.sportLeagueProviderMappingId } })).toBe(0);
      expect(await prisma.sportLeagueCompetitionSlotProviderMapping.count({ where: { sportLeagueProviderMappingId: other.sportLeagueProviderMappingId, matchType: 'PROVIDER_CODE' } })).toBe(0);
    });
  });

  describe('PrismaSportEventRoundMatchGameRepository.applySync at a provider naming our keys (#3288)', () => {
    it('gives a Game a vendor\'s sync adds its own id at the provider naming our keys that the league\'s scores read, beside the vendor\'s own', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      const poolmaster = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
      const code = `split-${randomUUID().slice(0, 8)}`;
      const documents = await eachCallAsWriteRoute(integrationOwners().ingestion.providerSettings, ['createLeague']).createLeague(poolmaster.id, { code, name: `Split ${code}`, sportId: await sportIdOf(Sport.GOLF), quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 });
      if (documents === 'CODE_TAKEN') throw new Error('The test provider league was not made');
      const scores = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: made.league.id, providerLeagueId: documents.id }, select: { id: true } });
      await prisma.sportLeagueSyncProvider.update({ where: { sportLeagueId_syncKind: { sportLeagueId: made.league.id, syncKind: 'SCORES' } }, data: { sportLeagueProviderMappingId: scores.id } });
      const gameOne = await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: made.game.id }, select: { sportEventRoundMatchId: true, sportEventSlotId: true } });
      const added = randomUUID();

      await integrationOwners().events.sportEventRoundMatchGames.applySync({
        enterableFacts: FED_FACTS, providerCode: 'BALLDONTLIE', sportEventId: made.event.id,
        created: [{ id: added, sportEventId: made.event.id, sportEventRoundMatchId: gameOne.sportEventRoundMatchId, sportEventSlotId: gameOne.sportEventSlotId, gameNumber: 2, isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null }],
        mapped: [], moved: [], rescheduled: [], scores: [], periods: [],
      });

      expect(await prisma.sportEventRoundMatchGameProviderMapping.findMany({ where: { sportEventRoundMatchGameId: added }, select: { sportLeagueProviderMappingId: true, externalId: true } })).toEqual([{ sportLeagueProviderMappingId: scores.id, externalId: added }]);
      await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueId: made.league.id } });
      await prisma.sportEventRoundMatchGameProviderMapping.deleteMany({ where: { sportLeagueProviderMappingId: scores.id } });
      await prisma.sportLeagueProviderMapping.delete({ where: { id: scores.id } });
      await prisma.providerLeague.delete({ where: { id: documents.id } });
    });

    it('gives a Game a sync adds its own id at each of two provider leagues of one provider naming our keys, when the league\'s events and scores read one each', async () => {
      const prisma = getPrisma();
      const made = await leagueWithDefinitions();
      const poolmaster = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
      const settings = eachCallAsWriteRoute(integrationOwners().ingestion.providerSettings, ['createLeague']);
      const mappingIds: string[] = [];
      const providerLeagueIds: string[] = [];
      for (const kind of ['EVENTS', 'SCORES'] as const) {
        const code = `split-${kind.toLowerCase()}-${randomUUID().slice(0, 8)}`;
        const documents = await settings.createLeague(poolmaster.id, { code, name: `Split ${code}`, sportId: await sportIdOf(Sport.GOLF), quietAfterMinutes: 240, typicalGameMinutes: 300, statCorrectionHours: 120 });
        if (documents === 'CODE_TAKEN') throw new Error('The test provider league was not made');
        providerLeagueIds.push(documents.id);
        const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: made.league.id, providerLeagueId: documents.id }, select: { id: true } });
        mappingIds.push(mapping.id);
        await prisma.sportLeagueSyncProvider.upsert({
          where: { sportLeagueId_syncKind: { sportLeagueId: made.league.id, syncKind: kind } },
          create: { sportLeagueId: made.league.id, syncKind: kind, sportLeagueProviderMappingId: mapping.id },
          update: { sportLeagueProviderMappingId: mapping.id },
        });
      }
      const gameOne = await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: made.game.id }, select: { sportEventRoundMatchId: true, sportEventSlotId: true } });
      const added = randomUUID();

      await integrationOwners().events.sportEventRoundMatchGames.applySync({
        enterableFacts: FED_FACTS, providerCode: null, sportEventId: made.event.id,
        created: [{ id: added, sportEventId: made.event.id, sportEventRoundMatchId: gameOne.sportEventRoundMatchId, sportEventSlotId: gameOne.sportEventSlotId, gameNumber: 2, isNeutralSite: true, scheduledDate: null, scheduledDatePrecision: null }],
        mapped: [], moved: [], rescheduled: [], scores: [], periods: [],
      });

      const rows = await prisma.sportEventRoundMatchGameProviderMapping.findMany({ where: { sportEventRoundMatchGameId: added }, select: { sportLeagueProviderMappingId: true, externalId: true } });
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining(mappingIds.map((sportLeagueProviderMappingId) => ({ sportLeagueProviderMappingId, externalId: added }))));
      await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueId: made.league.id } });
      await prisma.sportEventRoundMatchGameProviderMapping.deleteMany({ where: { sportLeagueProviderMappingId: { in: mappingIds } } });
      await prisma.sportLeagueProviderMapping.deleteMany({ where: { id: { in: mappingIds } } });
      await prisma.providerLeague.deleteMany({ where: { id: { in: providerLeagueIds } } });
    });
  });
});
