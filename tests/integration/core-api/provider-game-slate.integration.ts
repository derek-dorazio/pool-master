import { feedLoad, loadBracketOver } from '../../support/feed-bracket-load';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, BackgroundJobStatus, BackgroundJobType, AdminOverrideRemoval, HomeAway, ProviderSyncFindingAction, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, type ProviderLeagueWithProvider, SlotWindowStatus, Sport, SportEventStatus, type ProviderPlace, ProviderCode, SyncWriteDisposition, SyncWriteSubject, UnplacedProviderGameReason, ProviderEventIdKind } from '@poolmaster/shared/domain';
import { ProviderLeagueRefusedError, type ProviderScheduledGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import type { BracketMatchInput } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { createRoundRows, createSportEventRow } from '../../support/sport-event-rows';
import { asRootAdminRequest, cleanupTestData, createTestUser, eachCallAsWriteRoute, getApp, getAppPrisma, getPrisma, getProviderRegistry, integrationAdapters, integrationEventGames, integrationLockTimes, integrationSportEventServices, providerRowIdOf, setupIntegrationTests, teardownIntegrationTests, viaRootAdminWriteRoute, viaScoreSyncUnit, integrationOwners } from '../helpers';
import { holdSportEventLock, waitsBehind } from '../contest-lock';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { selectSyncProvider, SYNCED_PROVIDER_CODE, syncLeagueTo } from '../../support/league-sync';
import { sportRowKeys } from '../../support/sport-rows';
import { eventRoundSlots, fixtureSeasonId } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { AWAY_SIDE, HOME_SIDE, MatchSide, sideNumberOfMatchSide } from '../../support/match-sides';
import { rowSideTeam, testMatchResults, recordFinal } from '../../support/match-rows';
import { ProviderSyncFindingCountsResponseSchema, SeasonSlotBracketSeatsResponseSchema, type AdminOverrideActionResponse, type AdminOverrideResponse, type FindingsListResponse } from '@poolmaster/shared/dto';
import { get, okBody } from '../list-route-seeds';
// The response as the OpenAPI document states it (contract verification, testing-rules §4).
import { zSportEventUnplacedGamesResponse } from '@poolmaster/contract/sdk/schemas';
import { describeScalingDifference, expectConstantQueries, expectSameStatementCount, expectSameStatementCountBesidePerRowWrite, LARGE_SEED, measureQueryScaling, SMALL_SEED } from '../query-scaling';
import { recordStatements, statementsOn, StatementVerb } from '../statement-log';
import { post, reg } from '../../support/provider-places';
import { expectDefined } from '../../support/expect-defined';
import { dateOnly, timed } from '../../support/timed-starts';
import { dateSyncedSlot } from '../../support/test-slots';
import { UpcomingStartsService } from '../../../packages/core-api/src/modules/ingestion/upcoming-starts-service';
import { FED_FACTS } from '../../support/fed-facts';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { writtenRowsOf } from '../../support/feed-rows';
import { syncFindingsIn } from '../../support/findings-rows';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406). */
let PROVIDER_ROW_ID: string;

// A synced league's game week takes its games from its provider (domain-model-concepts §1 *The sync owns events*, #1728), and a playoff
// its bracket from its Season seats (#2182), against real Postgres: the draft's matches written
// through the bracket's own load, each side the field row of the team the provider names, a
// released week's moved kickoff written to its match, and a released playoff's reseeded round
// placed from the provider's games.

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const PROVIDER = SYNCED_PROVIDER_CODE;
const KICKOFF = new Date('2026-11-15T18:00:00.000Z');
const HOUR = 60 * 60 * 1000;

/** A synced league's draft NFL week linked to the provider, its four teams in the field and mapped. */
async function syncedWeek() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `NFL ${randomUUID()}` } });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, sportLeague.id, 'nfl');
  const externalId = `nfl-2026-week-11-${randomUUID().slice(0, 6)}`;
  const event = await createSportEventRow(integrationOwners().events.sportEvents, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
    providerRef: { providerCode: PROVIDER, externalId },
    name: 'NFL Week 11',
    startDate: KICKOFF,
    status: SportEventStatus.DRAFT,
    autoLifecycleEnabled: true,
  });
  await createRoundRows(getPrisma(), eachCallAsWriteRoute(integrationOwners().events.sportEventRounds, ['createMany']), event, [{ roundNumber: 1, scheduledDate: KICKOFF }]);
  // The week's games name their place by the provider's code, which its Season slot maps (#2442).
  const { seasonSlot } = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { sportLeagueCompetitionSlotId: true } } } });
  await prisma.sportLeagueCompetitionSlotProviderMapping.create({
    data: { sportLeagueId: sportLeague.id, sportLeagueCompetitionSlotId: seasonSlot.sportLeagueCompetitionSlotId, sportLeagueProviderMappingId, matchType: 'SEASON_PLACE', providerSeasonType: 'REGULAR_SEASON', providerPlace: 11 },
  });
  const field = { Bears: '', Lions: '', Packers: '', Vikings: '' };
  for (const name of ['Bears', 'Lions', 'Packers', 'Vikings'] as const) {
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId: team.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: `${externalId}-${name}` } });
    const row = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: team.id } });
    field[name] = row.id;
  }
  const game = (id: string, home: string, away: string, hoursAfterKickoff: number): ProviderScheduledGame => ({
    games: [{ providerGameId: id, gameNumber: 1 }],
    slotPlace: reg(11),
    teams: { homeExternalId: `${externalId}-${home}`, awayExternalId: `${externalId}-${away}` },
    scheduledAt: timed(new Date(KICKOFF.getTime() + hoursAfterKickoff * HOUR)),
  });
  return { event, externalId, field, game };
}

async function matchesOf(sportEventId: string) {
  const rows = await getPrisma().sportEventRoundMatch.findMany({ where: { sportEventId }, include: { sides: true }, orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }] });
  return rows.map((row) => [row.matchNumber, rowSideTeam(row, HOME_SIDE), rowSideTeam(row, AWAY_SIDE), row.scheduledDate?.toISOString() ?? null]);
}

/** The event's one match's sides: each side's number, its team and where it plays Game 1. */
async function sidesOf(sportEventId: string) {
  const sides = await getPrisma().sportEventRoundMatchSide.findMany({
    where: { sportEventId },
    orderBy: { sideNumber: 'asc' },
    include: { gameResults: { where: { game: { gameNumber: 1 } }, select: { homeAway: true } } },
  });
  return sides.map((side) => [side.sideNumber, side.sportEventParticipantId, side.gameResults[0]?.homeAway ?? null]);
}

/**
 * A synced draft playoff of two semifinals and a final whose semifinal has four Season seats of one
 * league-wide group, 1 v 2 and 3 v 4, the better seed on side 1, and its field of four teams. The
 * seats `seated` names hold their seed's team, as a root admin set them, and that team's field row
 * carries its seat's seed. The Season has the provider's id `2026`. `withThirdPlace` adds a
 * third-place round after the final.
 */
async function seatedPlayoff(seated: ReadonlySet<number> = new Set([1, 2, 3, 4]), seatCount = 4, withThirdPlace = false) {
    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
    const sportLeague = await prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Seated ${randomUUID()}` },
    });
    const sportLeagueProviderMappingId = await syncLeagueTo(prisma, sportLeague.id, 'nfl');
    const externalId = `nfl-2026-postseason-${randomUUID().slice(0, 6)}`;
    const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, 2026);
    await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId, sportLeagueProviderMappingId, providerSeasonId: '2026' } });
    // The Season's teams, each in its conference, are the teams a root admin can seat (#2053).
    const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: sportLeague.id, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
    const event = await createSportEventRow(integrationOwners().events.sportEvents, {
      sportLeagueId: sportLeague.id,
      sportLeagueSeasonId,
      providerRef: { providerCode: PROVIDER, externalId },
      name: 'Seated Playoffs',
      startDate: KICKOFF,
      status: SportEventStatus.DRAFT,
      autoLifecycleEnabled: true,
    });
    const eventSlotIds = await eventRoundSlots(prisma, event.id, [{ slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL', isNeutralSite: true }, ...(withThirdPlace ? [{ slotKind: 'THIRD_PLACE' as const, isNeutralSite: true }] : [])], { isTestData: false });
    const eventSlots = await prisma.sportEventSlot.findMany({
      where: { id: { in: eventSlotIds } },
      select: { id: true, seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, definition: { select: { slotKind: true, sportLeagueCompetitionId: true } } } } },
    });
    const seasonSlotOf = new Map(eventSlots.map((eventSlot) => [eventSlot.id, eventSlot.seasonSlot]));
    await eachCallAsWriteRoute(integrationOwners().events.sportEventRounds, ['createMany']).createMany(eventSlotIds.map((eventSlotId, index) => ({
      sportEventId: event.id, seasonSlotId: seasonSlotOf.get(eventSlotId)?.id ?? '', roundNumber: index + 1, scheduledDate: KICKOFF,
    })));
    const semifinal = eventSlots.map((eventSlot) => eventSlot.seasonSlot).find((slot) => slot.definition.slotKind === 'SEMIFINAL');
    if (semifinal === undefined) throw new Error('fixture: no semifinal');
    const competitionId = semifinal.definition.sportLeagueCompetitionId;
    const group = await prisma.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, code: 'LEAGUE', name: 'Seated League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
    });
    // Four seats unless asked for more, 1 v 2 and 3 v 4, the better seed on side 1.
    const team = (seed: number) => `${externalId}-seed-${String(seed)}`;
    const row = new Map<number, string>();
    const participantOf = new Map<number, string>();
    for (const seed of Array.from({ length: seatCount }, (_, index) => index + 1)) {
      const definitionSeat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
        data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: semifinal.sportLeagueCompetitionSlotId, seedGroupId: group.id, seed, matchNumber: Math.ceil(seed / 2), startingSideNumber: 2 - (seed % 2) },
      });
      const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Seed ${String(seed)} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
      await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: participant.id, sportLeagueId: participant.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: team(seed) } });
      const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId, participantId: participant.id, conferenceId: conference.id } });
      await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
        data: {
          sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: semifinal.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: semifinal.id, sportLeagueSeasonId,
          sportLeagueSeasonCompetitionId: semifinal.sportLeagueSeasonCompetitionId, isTestData: semifinal.isTestData,
          definitionSeatId: definitionSeat.id, seedGroupId: group.id, seed, matchNumber: definitionSeat.matchNumber, startingSideNumber: definitionSeat.startingSideNumber,
          ...(seated.has(seed) && { seasonTeamId: seasonTeam.id }),
        },
      });
      participantOf.set(seed, participant.id);
      row.set(seed, (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, ...(seated.has(seed) && { seedNumber: seed }) } })).id);
    }
  return { event, externalId, semifinal, team, row, participantOf, sportLeagueId: sportLeague.id, sportLeagueProviderMappingId, eventSlots };
}

/**
 * A synced draft playoff round of `games` games whose slot the league's provider mapping names by
 * place POSTSEASON 1 (#2341, #2442), with the teams of those games and of one more pair on its field.
 * A `seasonSlate` event holds no provider id of its own, as a Season slate's events never do (#2338):
 * the sync finds it by Season and slot.
 */
async function codedRound(games: number, { seasonSlate = false }: { seasonSlate?: boolean } = {}) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Coded ${randomUUID()}` } });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, sportLeague.id, 'nfl');
  const externalId = `coded-${randomUUID().slice(0, 6)}`;
  const event = await createSportEventRow(integrationOwners().events.sportEvents, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
    ...(!seasonSlate && { providerRef: { providerCode: PROVIDER, externalId } }),
    name: 'Coded Playoffs',
    startDate: KICKOFF,
    status: SportEventStatus.DRAFT,
    autoLifecycleEnabled: true,
  });
  const [eventSlotId] = await eventRoundSlots(prisma, event.id, [{ slotKind: 'QUARTERFINAL' }], { isTestData: false });
  const { seasonSlot } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: eventSlotId }, select: { seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true } } } });
  await eachCallAsWriteRoute(integrationOwners().events.sportEventRounds, ['createMany']).createMany([{ sportEventId: event.id, seasonSlotId: seasonSlot.id, roundNumber: 1, scheduledDate: KICKOFF }]);
  await prisma.sportLeagueCompetitionSlotProviderMapping.create({
    data: { sportLeagueId: sportLeague.id, sportLeagueCompetitionSlotId: seasonSlot.sportLeagueCompetitionSlotId, sportLeagueProviderMappingId, matchType: 'SEASON_PLACE', providerSeasonType: 'POSTSEASON', providerPlace: 1 },
  });
  const teams = Array.from({ length: (games + 1) * 2 }, (_, index) => `${externalId}-team-${String(index)}`);
  const participants = await prisma.sportLeagueParticipant.createManyAndReturn({ data: teams.map((name) => ({ sportLeagueId: sportLeague.id, name, participantType: 'TEAM' as const })) });
  await prisma.sportLeagueParticipantProviderMapping.createMany({ data: participants.map((participant) => ({ participantId: participant.id, sportLeagueId: sportLeague.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM' as const, externalId: participant.name })) });
  await prisma.sportEventParticipant.createMany({ data: participants.map((participant) => ({ sportEventId: event.id, participantId: participant.id })) });
  // The games kick off in two windows, as a slate's games share a few kickoff times: the load's
  // derivation writes one lock update per distinct kickoff (`writeGameLocks`, batching per-row values
  // is #2834), so a scaling case holds the windows fixed and measures what grows with the games.
  const coded = (index: number, slotPlace: ProviderPlace): ProviderScheduledGame => ({
    games: [{ providerGameId: `${externalId}-game-${String(index)}`, gameNumber: 1 }], slotPlace,
    teams: { homeExternalId: teams[2 * index], awayExternalId: teams[2 * index + 1] }, scheduledAt: timed(new Date(KICKOFF.getTime() + (index % 2) * HOUR)),
  });
  // Every game is the slot's by its code, and the last is under a code no slot of the event maps.
  const slate = [...Array.from({ length: games }, (_, index) => coded(index, post(1))), coded(games, post(9))];
  // The same games as a feed sends them that names no place (a bowl): only those a root admin
  // confirmed on the slot are its, and the last is confirmed nowhere (#2349, #2442).
  const uncoded = slate.map(({ slotPlace: _place, ...game }) => game);
  const confirmAll = () => prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.createMany({
    data: uncoded.slice(0, games).flatMap((game) => game.games.map(({ providerGameId }) => ({ sportLeagueId: sportLeague.id, sportLeagueProviderMappingId, sportLeagueSeasonCompetitionSlotId: seasonSlot.id, externalId: providerGameId }))),
  });
  return { event, externalId, slate, uncoded, confirmAll };
}

/**
 * A synced draft tournament (#2241) as the World Cup's: three group matchday slots the league's
 * provider mapping places by date window, each Season slot with its window, then a Round of 32 slot
 * named by place POSTSEASON 2, with four teams on its field. Its group matches name no place.
 */
async function windowedTournament() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.SOCCER }, create: { sport: Sport.SOCCER, ...sportRowKeys(Sport.SOCCER) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Tournament ${randomUUID()}` } });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, sportLeague.id, 'worldcup');
  const externalId = `worldcup-${randomUUID().slice(0, 6)}`;
  const event = await createSportEventRow(integrationOwners().events.sportEvents, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
    providerRef: { providerCode: PROVIDER, externalId },
    name: 'Windowed Tournament',
    startDate: WINDOWS[0].startsAt,
    status: SportEventStatus.DRAFT,
    autoLifecycleEnabled: true,
  });
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [
    ...[1, 2, 3].map((weekNumber) => ({ slotKind: 'WEEK' as const, weekNumber, key: `WEEK_${String(weekNumber)}` })),
    { slotKind: 'ROUND_OF_32' as const },
  ], { isTestData: false });
  const eventSlots = await prisma.sportEventSlot.findMany({ where: { id: { in: eventSlotIds } }, select: { id: true, seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true } } } });
  const seasonSlots = eventSlotIds.map((id) => {
    const found = eventSlots.find((eventSlot) => eventSlot.id === id);
    if (found === undefined) throw new Error('fixture: an event slot is missing');
    return found.seasonSlot;
  });
  await eachCallAsWriteRoute(integrationOwners().events.sportEventRounds, ['createMany']).createMany(seasonSlots.map((seasonSlot, index) => ({ sportEventId: event.id, seasonSlotId: seasonSlot.id, roundNumber: index + 1, scheduledDate: WINDOWS[0].startsAt })));
  await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
    data: [
      ...seasonSlots.slice(0, 3).map((seasonSlot) => ({ sportLeagueId: sportLeague.id, sportLeagueCompetitionSlotId: seasonSlot.sportLeagueCompetitionSlotId, sportLeagueProviderMappingId, matchType: 'DATE_WINDOW' as const })),
      { sportLeagueId: sportLeague.id, sportLeagueCompetitionSlotId: seasonSlots[3].sportLeagueCompetitionSlotId, sportLeagueProviderMappingId, matchType: 'SEASON_PLACE' as const, providerSeasonType: 'POSTSEASON' as const, providerPlace: 2 },
    ],
  });
  // A root admin enters each matchday's window, tentative until the sync places a game in it.
  const seasons = eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagueSeasons, ['setSlotWindow']);
  await Promise.all(WINDOWS.map((window, index) => seasons.setSlotWindow(seasonSlots[index].id, { startsAt: window.startsAt, endsAt: window.endsAt, status: SlotWindowStatus.TENTATIVE }, [])));
  // The windows confirmed, as the events sync confirms a window its provider's games fall in.
  await eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagueSeasons, ['recordSyncedSlots']).recordSyncedSlots({ slotDates: [], confirmedWindows: WINDOWS.map((_, index) => seasonSlots[index].id), startFills: { at: new Date(), effects: [] }, jobs: [] });
  const teams = ['Argentina', 'Brazil', 'France', 'Japan'].map((name) => `${externalId}-${name}`);
  const participants = await prisma.sportLeagueParticipant.createManyAndReturn({ data: teams.map((name) => ({ sportLeagueId: sportLeague.id, name, participantType: 'TEAM' as const })) });
  await prisma.sportLeagueParticipantProviderMapping.createMany({ data: participants.map((participant) => ({ participantId: participant.id, sportLeagueId: sportLeague.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM' as const, externalId: participant.name })) });
  const rows = await prisma.sportEventParticipant.createManyAndReturn({ data: participants.map((participant) => ({ sportEventId: event.id, participantId: participant.id })) });
  const rowOf = (name: string) => rows.find((row) => row.participantId === participants.find((participant) => participant.name === `${externalId}-${name}`)?.id)?.id ?? null;
  const match = (id: string, home: string, away: string, kickoff: string, slotPlace?: ProviderPlace): ProviderScheduledGame => ({
    games: [{ providerGameId: `${externalId}-${id}`, gameNumber: 1 }], ...(slotPlace !== undefined && { slotPlace }),
    teams: { homeExternalId: `${externalId}-${home}`, awayExternalId: `${externalId}-${away}` }, scheduledAt: timed(new Date(kickoff)),
  });
  return { event, externalId, rowOf, match };
}

/** The 2026 World Cup's three group matchday windows, as the reference data sets them. */
const WINDOWS = [
  { startsAt: new Date('2026-06-11T10:00:00Z'), endsAt: new Date('2026-06-18T10:00:00Z') },
  { startsAt: new Date('2026-06-18T10:00:00Z'), endsAt: new Date('2026-06-24T10:00:00Z') },
  { startsAt: new Date('2026-06-24T10:00:00Z'), endsAt: new Date('2026-06-28T10:00:00Z') },
];

/**
 * A released one-conference playoff whose Divisional round reseeds, its Wild Card played: the 2 and 4
 * seeds won at home, the 6 seed away, so the reseed pairs 1 v 6 and 2 v 4.
 */
async function reseededPlayoff() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `NFL ${randomUUID()}` },
  });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, sportLeague.id, 'nfl');
  const externalId = `nfl-2026-postseason-${randomUUID().slice(0, 6)}`;
  const event = await createSportEventRow(integrationOwners().events.sportEvents, {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
    providerRef: { providerCode: PROVIDER, externalId },
    name: 'NFL Playoffs',
    startDate: KICKOFF,
    status: SportEventStatus.DRAFT,
      autoLifecycleEnabled: true,
  });
  const WEEK = 7 * 24 * HOUR;
  // The Wild Card slot pairs its winners by reseeding, so the Divisional round reseeds (#1926); the
  // Divisional round links into the final. Each round is its own synced slot, so the event stays synced.
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [{ slotKind: 'QUARTERFINAL', pairing: 'RESEEDED' }, { slotKind: 'SEMIFINAL' }, { slotKind: 'FINAL', isNeutralSite: true }], { isTestData: false });
  const eventSlots = await prisma.sportEventSlot.findMany({ where: { id: { in: eventSlotIds } }, select: { id: true, seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true } } } });
  const seasonSlotOf = new Map(eventSlots.map((eventSlot) => [eventSlot.id, eventSlot.seasonSlot]));
  await eachCallAsWriteRoute(integrationOwners().events.sportEventRounds, ['createMany']).createMany(eventSlotIds.map((eventSlotId, index) => ({
    sportEventId: event.id, seasonSlotId: seasonSlotOf.get(eventSlotId)?.id ?? '', roundNumber: index + 1, scheduledDate: new Date(KICKOFF.getTime() + index * WEEK),
  })));
  // Each round's games name it by the provider's code, which its Season slot maps (#2442).
  await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
    data: eventSlotIds.map((eventSlotId, index) => ({
      sportLeagueId: sportLeague.id, sportLeagueCompetitionSlotId: seasonSlotOf.get(eventSlotId)?.sportLeagueCompetitionSlotId ?? '', sportLeagueProviderMappingId, matchType: 'SEASON_PLACE' as const, providerSeasonType: 'POSTSEASON' as const, providerPlace: index + 1,
    })),
  });
  // One conference: seeds 2 to 7 play the Wild Card while the 1 seed waits in the reseeded round.
  const team = (seed: number) => `${externalId}-seed-${seed}`;
  const row = new Map<number, string>();
  for (const seed of [1, 2, 3, 4, 5, 6, 7]) {
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Seed ${seed} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: participant.id, sportLeagueId: participant.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: team(seed) } });
    row.set(seed, (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, seedNumber: seed } })).id);
  }
  const seedRow = (seed: number) => row.get(seed) ?? null;
  // The draft's bracket, as its seats or a root admin load it: the final alone at a neutral site.
  const side = (seed: number | null, matchSide: MatchSide, neutral: boolean) => ({
    sideNumber: sideNumberOfMatchSide(matchSide), sportEventParticipantId: seed === null ? null : seedRow(seed), homeAway: neutral ? HomeAway.NONE : matchSide === MatchSide.HOME ? HomeAway.HOME : HomeAway.AWAY,
  });
  const slot = (matchNumber: number, roundNumber: number, home: number | null, away: number | null, advancesTo: BracketMatchInput['advancesTo'] = null): BracketMatchInput => ({
    matchNumber,
    roundNumber,
    sides: [side(home, MatchSide.HOME, roundNumber === 3), side(away, MatchSide.AWAY, roundNumber === 3)],
    isNeutralSite: roundNumber === 3,
    scheduledDate: roundNumber === 1 ? KICKOFF : null,
    advancesTo,
  });
  const final = (matchSide: MatchSide) => ({ roundNumber: 3, matchNumber: 1, sideNumber: sideNumberOfMatchSide(matchSide) });
  const { providerGames, bracket } = integrationSportEventServices();
  await viaRootAdminWriteRoute(() => loadBracketOver(bracket, integrationEventGames(), event.id, feedLoad([
    slot(1, 1, 2, 7), slot(2, 1, 3, 6), slot(3, 1, 4, 5),
    // Each round numbers its games from 1 (#2161).
    slot(1, 2, 1, null, final(MatchSide.HOME)), slot(2, 2, null, null, final(MatchSide.AWAY)),
    slot(1, 3, null, null),
  ])));
  const game = (id: string, roundNumber: number, home: number, away: number, at: Date): ProviderScheduledGame => ({
    games: [{ providerGameId: id, gameNumber: 1 }], slotPlace: post(roundNumber), teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(at),
  });
  const wildCard = [game('w1', 1, 2, 7, KICKOFF), game('w2', 1, 3, 6, KICKOFF), game('w3', 1, 4, 5, KICKOFF)];

  // Released, and the Wild Card played: the 2 and 4 seeds win at home, the 6 seed away.
  await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
  for (const [matchNumber, winnerSide] of [[1, 'HOME'], [2, 'AWAY'], [3, 'HOME']] as const) {
    const winner = sideNumberOfMatchSide(winnerSide);
    await recordFinal(testMatchResults(prisma), event.id, { roundNumber: 1, matchNumber }, { winnerSideNumber: winner, sides: [1, 2].map((sideNumber) => ({ sideNumber, score: sideNumber === winner ? 1 : 0 })) }, FED_FACTS);
  }
  const divisionalKickoff = new Date(KICKOFF.getTime() + 7 * 24 * HOUR);
  return { event, externalId, game, wildCard, seedRow, providerGames, divisionalKickoff };
}

/** The event's GAMES_UNPLACED findings, as status and severity. */
async function unplacedFindings(sportEventId: string) {
  return (await getPrisma().providerSyncFinding.findMany({ where: { sportEventId, kind: ProviderSyncFindingKind.GAMES_UNPLACED }, select: { status: true, severity: true } }))
    .map((finding) => [finding.status, finding.severity]);
}

describe('Provider game slate (#1728)', () => {
  it('writes a synced draft week\'s games as its matches, then moves a released week\'s kickoff the provider moved', async () => {
    const { event, externalId, field, game } = await syncedWeek();
    const { providerGames } = integrationSportEventServices();

    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: externalId, unreadGames: [], games: [game('g2', 'Packers', 'Vikings', 3), game('g1', 'Bears', 'Lions', 0)] }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 2 });
    expect(await matchesOf(event.id)).toEqual([
      [1, field.Bears, field.Lions, KICKOFF.toISOString()],
      [2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() + 3 * HOUR).toISOString()],
    ]);

    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: externalId, unreadGames: [], games: [game('g1', 'Bears', 'Lions', 0), game('g2', 'Packers', 'Vikings', 7)] }))
      .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 1, matchNumber: 2 }] });
    expect(await matchesOf(event.id)).toEqual([
      [1, field.Bears, field.Lions, KICKOFF.toISOString()],
      [2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() + 7 * HOUR).toISOString()],
    ]);
  });

  it('records a change row for each Game it creates, moves or sees unchanged, with the kickoff it was given and the one it held before a move', async () => {
    const { event, externalId, game } = await syncedWeek();
    const { providerGames } = integrationSportEventServices();
    const sync = (games: ProviderScheduledGame[]) => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
    const rowsOf = (written: Awaited<ReturnType<typeof sync>>) => writtenRowsOf(written.writeDiagnostics).map(({ entityType, disposition, externalId: gameExternalId, before, after }) => ({
      entityType, disposition, externalId: gameExternalId, before: before?.['scheduledDate'], after: after?.['scheduledDate'],
    }));

    const loaded = await sync([game('g1', 'Bears', 'Lions', 0), game('g2', 'Packers', 'Vikings', 3)]);
    expect(rowsOf(loaded)).toEqual(expect.arrayContaining([
      { entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, disposition: SyncWriteDisposition.CREATED, externalId: 'g1', before: undefined, after: KICKOFF.toISOString() },
      { entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, disposition: SyncWriteDisposition.CREATED, externalId: 'g2', before: undefined, after: new Date(KICKOFF.getTime() + 3 * HOUR).toISOString() },
    ]));
    expect(loaded.writeDiagnostics.summary).toMatchObject({ created: 2, updated: 0, deleted: 0 });

    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    const moved = await sync([game('g1', 'Bears', 'Lions', 0), game('g2', 'Packers', 'Vikings', 7)]);
    expect(rowsOf(moved)).toEqual(expect.arrayContaining([
      { entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, disposition: SyncWriteDisposition.UNCHANGED, externalId: 'g1', before: undefined, after: undefined },
      {
        entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME, disposition: SyncWriteDisposition.UPDATED, externalId: 'g2',
        before: new Date(KICKOFF.getTime() + 3 * HOUR).toISOString(), after: new Date(KICKOFF.getTime() + 7 * HOUR).toISOString(),
      },
    ]));
    expect(moved.writeDiagnostics.summary).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
  });

  it('records the Games a draft\'s reloaded slate replaces as removed, holding what each was, and its new pairings as created, leaving out the game the provider no longer lists', async () => {
    const { event, externalId, game } = await syncedWeek();
    const { providerGames } = integrationSportEventServices();
    const sync = (games: ProviderScheduledGame[]) => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
    await sync([game('g1', 'Bears', 'Lions', 0), game('g2', 'Packers', 'Vikings', 3)]);

    const dropped = await sync([game('g1', 'Bears', 'Lions', 0)]);

    const rows = writtenRowsOf(dropped.writeDiagnostics).map(({ disposition, externalId: gameExternalId, before }) => [disposition, gameExternalId, before?.['scheduledDate']]);
    expect(rows).toEqual(expect.arrayContaining([
      [SyncWriteDisposition.CREATED, 'g1', undefined],
      [SyncWriteDisposition.DELETED, 'g1', KICKOFF.toISOString()],
      [SyncWriteDisposition.DELETED, 'g2', new Date(KICKOFF.getTime() + 3 * HOUR).toISOString()],
    ]));
    expect(dropped.writeDiagnostics.summary).toMatchObject({ created: 1, deleted: 2 });
  });

  describe('a Game the feed still lists keeps its row across slate loads (#3278)', () => {
    /** Each Game of the event by its provider game id: its row id and when the row was made. */
    const gameRows = async (sportEventId: string) => Object.fromEntries((await getPrisma().sportEventRoundMatchGame.findMany({
      where: { sportEventId },
      select: { id: true, createdAt: true, providerMappings: { select: { externalId: true } } },
    })).map((row) => [row.providerMappings.map((mapping) => mapping.externalId).join(','), { id: row.id, createdAt: row.createdAt.toISOString() }]));

    it.each([
      ['a draft week, the same slate again', SportEventStatus.DRAFT, 'same'],
      ['a draft week, a kickoff moved', SportEventStatus.DRAFT, 'moved'],
      ['a released week, the same slate again', SportEventStatus.SCHEDULED, 'same'],
      ['a released week, a game added', SportEventStatus.SCHEDULED, 'added'],
      ['a released week, a kickoff moved', SportEventStatus.SCHEDULED, 'moved'],
    // A draft week the feed adds a game to while none is played is placed again whole: its Games are
    // new rows, which rating-window-events states as the rule (#3278).
    ] as const)('%s', async (_case, status, change) => {
      const { event, externalId, game } = await syncedWeek();
      const { providerGames } = integrationSportEventServices();
      const sync = (games: ProviderScheduledGame[]) => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
      await sync([game('g1', 'Bears', 'Lions', 0)]);
      await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status } });
      const before = await gameRows(event.id);

      const again = change === 'same' ? [game('g1', 'Bears', 'Lions', 0)]
        : change === 'added' ? [game('g1', 'Bears', 'Lions', 0), game('g2', 'Packers', 'Vikings', 3)]
          : [game('g1', 'Bears', 'Lions', 2)];
      await sync(again);

      expect((await gameRows(event.id))['g1']).toEqual(before['g1']);
    });
  });

  describe('a root admin\'s kickoff on a synced Game (#3281)', () => {
    const day = new Date('2026-11-15T00:00:00.000Z');
    const entered = new Date(KICKOFF.getTime() + HOUR);

    /** A released week whose one game the feed sends with its day only, and what a test reads of it. */
    async function untimedWeek() {
      const { event, externalId, field, game } = await syncedWeek();
      const { providerGames } = integrationSportEventServices();
      const admin = await createTestUser({ isRootAdmin: true });
      const untimed = { ...game('g1', 'Bears', 'Lions', 0), scheduledAt: dateOnly(day) };
      const sync = (games: ProviderScheduledGame[]) => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
      await sync([untimed]);
      await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
      const gameOne = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id, gameNumber: 1 }, select: { id: true } });
      const enter = (kickoff: Date, payload: object = { note: 'The league published it.' }, gameId = gameOne.id) => getApp()
        .inject({ method: 'PUT', url: `/api/v1/events/${event.id}/games/${gameId}/kickoff`, headers: admin.headers, payload: { kickoff: kickoff.toISOString(), ...payload } });
      const overrides = async () => (await getPrisma().adminOverride.findMany({
        where: { sportEventRoundMatchGameId: gameOne.id },
        select: { kind: true, status: true, note: true, enteredByUserId: true, closeReason: true, closedValue: true },
        orderBy: { enteredAt: 'asc' },
      })).map((row) => [row.kind, row.status, row.closeReason, row.closedValue]);
      const overrideFindings = () => getPrisma().providerSyncFinding.findMany({
        where: { sportEventId: event.id, adminOverrideId: { not: null } },
        select: { kind: true, status: true, seenCount: true },
      });
      return { event, field, game, admin, untimed, sync, gameOne, enter, overrides, overrideFindings, kickoff: async () => (await matchesOf(event.id))[0]?.[3] };
    }
    const codeOf = (response: Awaited<ReturnType<ReturnType<typeof getApp>['inject']>>) => [response.statusCode, response.json<{ error: { code: string } }>().error.code];

    it('fills a kickoff the feed sent as a day only: the Game takes it, a FILL override records who and why, and the Upcoming starts row shows it entered', async () => {
      const { event, admin, gameOne, enter, overrides, kickoff } = await untimedWeek();
      // Upcoming starts, read at an hour before the kickoff, as the root admin's screen reads it: an
      // active league, its slot dated around the kickoff as its dating job leaves it.
      await getPrisma().sportLeague.update({ where: { id: event.sportLeagueId }, data: { isActive: true } });
      const { sportLeagueSeasonCompetitionSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      await dateSyncedSlot(getPrisma(), sportLeagueSeasonCompetitionSlotId, { startsAt: KICKOFF, endsAt: new Date(KICKOFF.getTime() + 4 * HOUR) });
      const watch = new UpcomingStartsService({ reader: integrationAdapters().upcomingStarts, overrides: integrationAdapters().adminOverrides, now: () => new Date(KICKOFF.getTime() - HOUR) });

      expect((await enter(entered)).statusCode).toBe(200);

      expect(await kickoff()).toBe(entered.toISOString());
      expect(await overrides()).toEqual([['FILL', 'OPEN', null, null]]);
      await expect(getPrisma().adminOverride.findFirstOrThrow({ where: { sportEventRoundMatchGameId: gameOne.id }, select: { note: true, enteredByUserId: true, fact: true } }))
        .resolves.toEqual({ note: 'The league published it.', enteredByUserId: admin.user.id, fact: 'GAME_KICKOFF' });
      expect((await watch.list()).slots.flatMap((slot) => slot.games).find((row) => row.id === gameOne.id)).toMatchObject({ kickoffOverrideId: expect.any(String), kickoff: entered });
    });

    // An admin's entry and the feed's write of the same event never interleave (#3501): each takes
    // the event's lock first, so while another connection holds it, each waits, then finishes; the
    // slate then reads the fill it waited for and keeps its kickoff.
    it('waits for the event\'s lock with both a kickoff entry and the slate\'s write, each finishing once the lock is released, the slate keeping the fill', async () => {
      const { event, untimed, sync, enter, overrides, kickoff } = await untimedWeek();

      const response = await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), event.id), () => enter(entered));
      expect(response.statusCode).toBe(200);

      await waitsBehind(getPrisma(), holdSportEventLock(getPrisma(), event.id), () => sync([untimed]));
      expect(await kickoff()).toBe(entered.toISOString());
      expect(await overrides()).toEqual([['FILL', 'OPEN', null, null]]);
    });

    it('refuses an entry with no note, one for a Game not in the event with 404, and the kickoff the Game already has with 409, writing no override', async () => {
      const { enter, overrides, kickoff } = await untimedWeek();

      expect((await enter(entered, {})).statusCode).toBe(400);
      expect(codeOf(await enter(entered, undefined, randomUUID()))).toEqual([404, 'GAME_KICKOFF_GAME_NOT_FOUND']);
      expect(await overrides()).toEqual([]);

      expect((await enter(entered)).statusCode).toBe(200);
      expect(codeOf(await enter(entered))).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
      expect(await overrides()).toEqual([['FILL', 'OPEN', null, null]]);
      expect(await kickoff()).toBe(entered.toISOString());
    });

    it('replaces the admin\'s own kickoff with a newer entry: the first override closes as superseded carrying the kickoff it held, and a new FILL stands', async () => {
      const { enter, overrides, kickoff } = await untimedWeek();
      const later = new Date(entered.getTime() + HOUR);
      await enter(entered);

      expect((await enter(later, { note: 'The league moved it.' })).statusCode).toBe(200);

      expect(await kickoff()).toBe(later.toISOString());
      expect(await overrides()).toEqual([
        ['FILL', 'CLOSED', 'SUPERSEDED_BY_ADMIN', { at: entered.toISOString(), precision: 'DATE_TIME' }],
        ['FILL', 'OPEN', null, null],
      ]);
    });

    it('[run-twice] keeps the fill while the feed still sends the day only, run after run, raising nothing', async () => {
      const { untimed, sync, enter, overrides, overrideFindings, kickoff } = await untimedWeek();
      await enter(entered);

      await sync([untimed]);
      await sync([untimed]);

      expect(await kickoff()).toBe(entered.toISOString());
      expect(await overrides()).toEqual([['FILL', 'OPEN', null, null]]);
      expect(await overrideFindings()).toEqual([]);
    });

    it('[run-twice] takes the feed\'s different timed kickoff over the fill: the override closes carrying the admin\'s kickoff, ADMIN_FILL_REPLACED is raised once however often the sync runs, and a new entry is refused with 409 GAME_KICKOFF_FED', async () => {
      const { game, sync, enter, overrides, overrideFindings, kickoff } = await untimedWeek();
      await enter(entered);

      await sync([game('g1', 'Bears', 'Lions', 0)]);
      await sync([game('g1', 'Bears', 'Lions', 0)]);

      expect(await kickoff()).toBe(KICKOFF.toISOString());
      expect(await overrides()).toEqual([['FILL', 'CLOSED', 'FEED_STATED', { at: entered.toISOString(), precision: 'DATE_TIME' }]]);
      expect(await overrideFindings()).toEqual([{ kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, status: ProviderSyncFindingStatus.OPEN, seenCount: 1 }]);
      expect(codeOf(await enter(entered))).toEqual([409, 'GAME_KICKOFF_FED']);
    });

    it('closes the fill with no finding when the feed\'s timed kickoff is the one the admin entered', async () => {
      const { game, sync, enter, overrides, overrideFindings, kickoff } = await untimedWeek();
      await enter(entered);

      await sync([game('g1', 'Bears', 'Lions', 1)]);

      expect(await kickoff()).toBe(entered.toISOString());
      expect(await overrides()).toEqual([['FILL', 'CLOSED', 'FEED_STATED', null]]);
      expect(await overrideFindings()).toEqual([]);
    });

    describe('what the admin then does with the override', () => {
      const overrideIdOf = async (gameId: string) => (await getPrisma().adminOverride.findFirstOrThrow({ where: { sportEventRoundMatchGameId: gameId }, select: { id: true } })).id;
      const read = async (admin: { headers: Record<string, string> }, overrideId: string) => (await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${overrideId}`, headers: admin.headers })).json<AdminOverrideResponse>().adminOverride;
      const act = (admin: { headers: Record<string, string>; accessToken: string }, overrideId: string, action: 'removal' | 'put-back' | 'acknowledgement', note?: string) => getApp().inject({
        method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/${action}`, ...(note === undefined ? { headers: { authorization: `Bearer ${admin.accessToken}` } } : { headers: admin.headers, payload: { note } }),
      });

      it('removes a kickoff fill by clearing the kickoff, closing the override with the kickoff it held, until the feed\'s next run states its day again', async () => {
        const { admin, untimed, sync, gameOne, enter, overrides, kickoff } = await untimedWeek();
        await enter(entered);
        const overrideId = await overrideIdOf(gameOne.id);
        const before = await read(admin, overrideId);

        const response = await act(admin, overrideId, 'removal');
        const cleared = await kickoff();
        await sync([untimed]);

        expect(before).toMatchObject({ fact: AdminOverrideFact.GAME_KICKOFF, kind: 'FILL', value: { fact: AdminOverrideFact.GAME_KICKOFF, kickoff: entered.toISOString(), precision: 'DATE_TIME' } });
        expect(before.actions).toEqual([{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null }]);
        expect(response.statusCode).toBe(200);
        expect(response.json<AdminOverrideActionResponse>().consequence).toEqual(before.actions[0]);
        expect(cleared).toBeNull();
        expect(await kickoff()).toBe(day.toISOString());
        expect(await overrides()).toEqual([['FILL', 'CLOSED', 'RELEASED_BY_ADMIN', { at: entered.toISOString(), precision: 'DATE_TIME' }]]);
      });

      it('offers a replaced kickoff fill only its acknowledgement, on the override and on its finding, since the feed now states the kickoff: putting it back is refused and acknowledging resolves the finding', async () => {
        const { admin, game, sync, gameOne, enter, overrideFindings, kickoff } = await untimedWeek();
        await enter(entered);
        await sync([game('g1', 'Bears', 'Lions', 0)]);
        const overrideId = await overrideIdOf(gameOne.id);
        const offered = (await read(admin, overrideId)).actions;
        const findings = syncFindingsIn((await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings', headers: admin.headers })).json<FindingsListResponse>());

        const putBack = await act(admin, overrideId, 'put-back', 'Mine was right.');
        const acknowledged = await act(admin, overrideId, 'acknowledgement');

        expect(offered).toEqual([{ action: ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL }]);
        expect(findings.filter((finding) => finding.adminOverride?.id === overrideId).map((finding) => [finding.kind, finding.adminOverride?.fact, finding.actions]))
          .toEqual([[ProviderSyncFindingKind.ADMIN_FILL_REPLACED, AdminOverrideFact.GAME_KICKOFF, [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]]]);
        expect(codeOf(putBack)).toEqual([409, 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED']);
        expect(acknowledged.statusCode).toBe(200);
        expect(await kickoff()).toBe(KICKOFF.toISOString());
        expect(await overrideFindings()).toEqual([{ kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, status: ProviderSyncFindingStatus.RESOLVED, seenCount: 1 }]);
        expect((await read(admin, overrideId)).actions).toEqual([]);
      });
    });
  });

  describe('a draft week\'s reload over a Game an override holds (#3500)', () => {
    const day = new Date('2026-11-15T00:00:00.000Z');
    const entered = new Date(KICKOFF.getTime() + HOUR);

    /** A draft week of two games, the first sent with its day only and given a kickoff by a root admin. */
    async function heldDraftWeek() {
      const { event, externalId, game } = await syncedWeek();
      const { providerGames } = integrationSportEventServices();
      const admin = await createTestUser({ isRootAdmin: true });
      const untimed = { ...game('g1', 'Bears', 'Lions', 0), scheduledAt: dateOnly(day) };
      const other = game('g2', 'Packers', 'Vikings', 3);
      const sync = (games: ProviderScheduledGame[]) => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
      await sync([untimed, other]);
      /** The Game the feed's id names, with its match's kickoff, as the week's screens read it. */
      const gameOf = async (externalGameId: string) => {
        const row = await getPrisma().sportEventRoundMatchGame.findFirst({
          where: { sportEventId: event.id, providerMappings: { some: { externalId: externalGameId } } },
          select: { id: true, match: { select: { scheduledDate: true } } },
        });
        return row === null ? null : { id: row.id, scheduledDate: row.match.scheduledDate };
      };
      const held = expectDefined(await gameOf('g1'));
      const entry = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/games/${held.id}/kickoff`, headers: admin.headers, payload: { kickoff: entered.toISOString(), note: 'The league published it.' } });
      expect(entry.statusCode).toBe(200);
      expect(await gameOf('g1')).toEqual({ id: held.id, scheduledDate: entered });
      const overrides = async () => (await getPrisma().adminOverride.findMany({
        where: { fact: AdminOverrideFact.GAME_KICKOFF, enteredByUserId: admin.user.id },
        select: { sportEventRoundMatchGameId: true, kind: true, status: true, closeReason: true },
      })).map((row) => [row.sportEventRoundMatchGameId, row.kind, row.status, row.closeReason]);
      const overrideFindings = () => getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, adminOverrideId: { not: null } }, select: { kind: true, seenCount: true } });
      return { event, game, untimed, other, sync, gameOf, held, overrides, overrideFindings };
    }

    it('keeps the held Game, its id and the admin\'s kickoff through a reload that replaces the week while the feed still sends the day only, and the override stands', async () => {
      const { event, untimed, sync, gameOf, held, overrides, overrideFindings } = await heldDraftWeek();

      // The feed no longer lists the other game, so the reload replaces the week's bracket.
      await sync([untimed]);

      expect(await gameOf('g1')).toEqual({ id: held.id, scheduledDate: entered });
      expect(await overrides()).toEqual([[held.id, 'FILL', 'OPEN', null]]);
      expect(await overrideFindings()).toEqual([]);
      expect(await matchesOf(event.id)).toHaveLength(1);
    });

    it('takes the reloaded feed\'s different timed kickoff on the held Game in place: the fill closes as fed and ADMIN_FILL_REPLACED is raised once', async () => {
      const { game, sync, gameOf, held, overrides, overrideFindings } = await heldDraftWeek();

      await sync([game('g1', 'Bears', 'Lions', 0)]);

      expect(await gameOf('g1')).toEqual({ id: held.id, scheduledDate: KICKOFF });
      expect(await overrides()).toEqual([[held.id, 'FILL', 'CLOSED', 'FEED_STATED']]);
      expect(await overrideFindings()).toEqual([{ kind: ProviderSyncFindingKind.ADMIN_FILL_REPLACED, seenCount: 1 }]);
    });

    it('removes the override of a held Game the reloaded feed no longer lists, with the Game, and the run records the Game as removed', async () => {
      const { other, sync, gameOf, held } = await heldDraftWeek();

      const dropped = await sync([other]);

      expect(await gameOf('g1')).toBeNull();
      await expect(getPrisma().adminOverride.count({ where: { sportEventRoundMatchGameId: held.id } })).resolves.toBe(0);
      expect(dropped.writeDiagnostics.rows.map(({ disposition, externalId }) => [disposition, externalId])).toEqual(expect.arrayContaining([[SyncWriteDisposition.DELETED, 'g1']]));
    });
  });

  it('loads a week whose feed also lists a game before its teams are known, writing nothing for that game in a round of several matches (#3252)', async () => {
    const { event, externalId, field, game } = await syncedWeek();
    const { providerGames } = integrationSportEventServices();
    const teamless: ProviderScheduledGame = { ...game('g9', 'Bears', 'Lions', 9), teams: null };
    const sync = () => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [game('g2', 'Packers', 'Vikings', 3), game('g1', 'Bears', 'Lions', 0), teamless] });

    await expect(sync()).resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 2 });
    await expect(sync()).resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });
    expect(await matchesOf(event.id)).toEqual([
      [1, field.Bears, field.Lions, KICKOFF.toISOString()],
      [2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() + 3 * HOUR).toISOString()],
    ]);
  });

  it('writes each synced game with its away team on side 1 and its home team on side 2, and a released game the provider lists the other way round keeps its sides and changes only where each plays Game 1 (#2046)', async () => {
    const { event, externalId, field, game } = await syncedWeek();
    const { providerGames } = integrationSportEventServices();
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [game('g1', 'Bears', 'Lions', 0)] });
    const loaded = await sidesOf(event.id);

    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [game('g1', 'Lions', 'Bears', 0)] });

    expect(loaded).toEqual([[1, field.Lions, 'AWAY'], [2, field.Bears, 'HOME']]);
    expect(await sidesOf(event.id)).toEqual([[1, field.Lions, 'HOME'], [2, field.Bears, 'AWAY']]);
  });

  it('loads a coded round\'s games into the round of the slot their code names, leaves out a game whose code maps no slot of the event, and reads the same statements for 2 games as for 6', async () => {
    const { providerGames } = integrationSportEventServices();
    const { event, externalId, slate } = await codedRound(2);

    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: slate }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 2 });
    const rounds = await getPrisma().sportEventRoundMatch.findMany({ where: { sportEventId: event.id }, select: { sportEventRound: { select: { roundNumber: true } } } });
    expect(rounds.map((row) => row.sportEventRound.roundNumber)).toEqual([1, 1]);

    await expectSameStatementCount({
      seed: (games) => codedRound(games === SMALL_SEED ? 2 : 6),
      call: (fixture) => providerGames.syncGames({ sportEventId: fixture.event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: fixture.externalId, unreadGames: [], games: fixture.slate }),
      rowsShown: (outcome) => (outcome.outcome === 'LOADED' ? outcome.matchCount : 0),
    });
  });

  it('reads an event\'s games once in a sync that changes nothing and twice in one that moves kickoffs, however many it moves, and reads no score and no period score in either (#4035)', async () => {
    const { providerGames } = integrationSportEventServices();
    const { event, externalId, slate } = await codedRound(6);
    const sync = (games: ProviderScheduledGame[]) => recordStatements(() => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games }));
    await sync(slate);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    const moved = (games: number, hours: number) => slate.map((each, index) => (index < games ? { ...each, scheduledAt: timed(new Date(KICKOFF.getTime() + hours * HOUR)) } : each));

    const unchanged = await sync(slate);
    const oneMoved = await sync(moved(1, 24));
    const allMoved = await sync(moved(6, 48));

    expect([unchanged, oneMoved, allMoved].map(({ result }) => result.outcome)).toEqual(['UNCHANGED', 'MATCHES_UPDATED', 'MATCHES_UPDATED']);
    expect([unchanged, oneMoved, allMoved].map(({ statements }) => statementsOn(statements, StatementVerb.SELECT, 'sport_event_round_matches').length)).toEqual([1, 2, 2]);
    // A score is read from its column or its period score rows: no statement of a sync names either.
    const scoreReads = [unchanged, oneMoved, allMoved].flatMap(({ statements }) => statements.filter(({ sql }) => sql.includes('"score"') || sql.includes('sport_event_round_match_game_side_result_period_scores')));
    expect(scoreReads).toEqual([]);
  });

  it('loads games that name no place into the round of the slot a root admin confirmed them on, leaves out one confirmed nowhere, and reads the same statements for 2 games as for 6', async () => {
    const { providerGames } = integrationSportEventServices();
    const { event, externalId, uncoded, confirmAll } = await codedRound(2);
    await confirmAll();

    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: uncoded }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 2 });
    const rounds = await getPrisma().sportEventRoundMatch.findMany({ where: { sportEventId: event.id }, select: { sportEventRound: { select: { roundNumber: true } } } });
    expect(rounds.map((row) => row.sportEventRound.roundNumber)).toEqual([1, 1]);

    await expectSameStatementCount({
      seed: async (games) => {
        const fixture = await codedRound(games === SMALL_SEED ? 2 : 6);
        await fixture.confirmAll();
        return fixture;
      },
      call: (fixture) => providerGames.syncGames({ sportEventId: fixture.event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: fixture.externalId, unreadGames: [], games: fixture.uncoded }),
      rowsShown: (outcome) => (outcome.outcome === 'LOADED' ? outcome.matchCount : 0),
    });
  });

  it('loads the games a root admin confirmed on a Season slate event\'s slot, an event holding no provider id as bowls and title games hold none, into that slot\'s round', async () => {
    const { providerGames } = integrationSportEventServices();
    const { event, externalId, uncoded, confirmAll } = await codedRound(2, { seasonSlate: true });
    await confirmAll();

    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: uncoded }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 2 });
  });

  it('loads no game that names no place and no root admin has confirmed, rather than working out its round', async () => {
    const { providerGames } = integrationSportEventServices();
    const { event, externalId, uncoded } = await codedRound(2);

    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: uncoded });

    expect(await getPrisma().sportEventRoundMatch.count({ where: { sportEventId: event.id } })).toBe(0);
  });

  it('leaves an event of a league that is not synced without games', async () => {
    const { event, externalId, game } = await syncedWeek();
    await selectSyncProvider(getPrisma(), event.sportLeagueId, null);
    const { providerGames } = integrationSportEventServices();

    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: externalId, unreadGames: [], games: [game('g1', 'Bears', 'Lions', 0)] }))
      .resolves.toMatchObject({ outcome: 'SKIPPED', reason: 'NOT_SYNCED' });
    expect(await matchesOf(event.id)).toEqual([]);
  });

  it('places a released playoff\'s reseeded round from the provider\'s games once the round before is played, with their kickoffs', async () => {
    const { event, externalId, game, wildCard, seedRow, providerGames, divisionalKickoff } = await reseededPlayoff();
    await expect(providerGames.syncGames({
      sportEventId: event.id,
      providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID,
      externalId: externalId,
      unreadGames: [],
      games: [...wildCard, game('d1', 2, 1, 6, divisionalKickoff), game('d2', 2, 2, 4, divisionalKickoff)],
    })).resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 2, matchNumber: 1 }, { roundNumber: 2, matchNumber: 2 }] });
    expect((await matchesOf(event.id)).slice(3, 5)).toEqual([
      [1, seedRow(1), seedRow(6), divisionalKickoff.toISOString()],
      [2, seedRow(2), seedRow(4), divisionalKickoff.toISOString()],
    ]);
    expect(await unplacedFindings(event.id)).toEqual([]);
  });

  describe('a provider game the bracket cannot place raises the event\'s GAMES_UNPLACED (#3737)', () => {
    it('opens the finding, counted on the Findings menu, and places nothing when the provider pairs a reseeded round differently from the reseed, and resolves it on the sync after the provider\'s games pair as the reseed does', async () => {
      const { event, externalId, game, wildCard, seedRow, providerGames, divisionalKickoff } = await reseededPlayoff();
      const sync = (games: ProviderScheduledGame[]) => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...wildCard, ...games] });

      const rootAdmin = await createTestUser({ isRootAdmin: true });
      // The league's share of the Findings menu's needs-action count (#3308).
      const leagueCount = async () => okBody(await get('/api/v1/ingestion/sync-findings/counts', rootAdmin), ProviderSyncFindingCountsResponseSchema).sportLeagues.find((league) => league.sportLeagueId === event.sportLeagueId)?.count ?? 0;
      const before = await leagueCount();

      await sync([game('d1', 2, 1, 4, divisionalKickoff), game('d2', 2, 2, 6, divisionalKickoff)]);
      expect((await matchesOf(event.id)).slice(3, 5)).toEqual([[1, seedRow(1), null, null], [2, null, null, null]]);
      expect(await unplacedFindings(event.id)).toEqual([[ProviderSyncFindingStatus.OPEN, ProviderSyncFindingSeverity.WARNING]]);
      expect(await leagueCount()).toBe(before + 1);

      await sync([game('d1', 2, 1, 6, divisionalKickoff), game('d2', 2, 2, 4, divisionalKickoff)]);
      expect((await matchesOf(event.id)).slice(3, 5)).toEqual([
        [1, seedRow(1), seedRow(6), divisionalKickoff.toISOString()],
        [2, seedRow(2), seedRow(4), divisionalKickoff.toISOString()],
      ]);
      expect(await unplacedFindings(event.id)).toEqual([[ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingSeverity.WARNING]]);
      expect(await leagueCount()).toBe(before);
    });

    it('raises nothing while the provider lists a ready reseeded round in part, each game it lists paired as the reseed pairs it, and places nothing until it lists the rest', async () => {
      const { event, externalId, game, wildCard, seedRow, providerGames, divisionalKickoff } = await reseededPlayoff();
      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...wildCard, game('d1', 2, 1, 6, divisionalKickoff)] });
      expect((await matchesOf(event.id)).slice(3, 5)).toEqual([[1, seedRow(1), null, null], [2, null, null, null]]);
      expect(await unplacedFindings(event.id)).toEqual([]);
    });

    it('opens the finding for the one game of a ready reseeded round the provider lists in part when that game is paired differently from the reseed', async () => {
      const { event, externalId, game, wildCard, providerGames, divisionalKickoff } = await reseededPlayoff();
      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...wildCard, game('d1', 2, 1, 4, divisionalKickoff)] });
      expect(await unplacedFindings(event.id)).toEqual([[ProviderSyncFindingStatus.OPEN, ProviderSyncFindingSeverity.WARNING]]);
    });

    it('opens the finding for a game whose teams no match of its round pairs once every match has its teams, and resolves it once the provider corrects the game', async () => {
      const { event, externalId, game, wildCard, providerGames } = await reseededPlayoff();
      const sync = (games: ProviderScheduledGame[]) => providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });

      // The Wild Card's matches are all set; the provider lists the 7 seed's game against the 3 seed, a pair no match holds.
      await sync([game('w1', 1, 2, 3, KICKOFF), ...wildCard.slice(1)]);
      expect(await unplacedFindings(event.id)).toEqual([[ProviderSyncFindingStatus.OPEN, ProviderSyncFindingSeverity.WARNING]]);

      await sync(wildCard);
      expect(await unplacedFindings(event.id)).toEqual([[ProviderSyncFindingStatus.RESOLVED, ProviderSyncFindingSeverity.WARNING]]);
    });

    describe('a root admin\'s read of the event\'s unplaced games', () => {
      /** The provider's games of each event, by its provider id, as the stand-in answers its detail. */
      const listed = new Map<string, ProviderScheduledGame[]>();
      beforeAll(() => getProviderRegistry().register(fakeSportDataProvider({
        providerCode: PROVIDER,
        getEventDetails: (eventId) => Promise.resolve({ failedRows: [], unreadGames: [], providerCode: PROVIDER, externalId: eventId, sport: Sport.FOOTBALL, idKind: ProviderEventIdKind.EVENT, name: 'Playoffs', startDate: KICKOFF, providerSlots: [], participants: [], games: listed.get(eventId) ?? [] }),
      })));
      const read = (sportEventId: string, viewer: Parameters<typeof get>[1]) => get(`/api/v1/events/${sportEventId}/unplaced-games`, viewer);

      it('lists each game the provider pairs differently from the reseed with its round, both teams by feed id and field name, and the reason, reading the provider now and writing nothing; a member is refused with 403', async () => {
        const { event, externalId, game, wildCard, providerGames, divisionalKickoff } = await reseededPlayoff();
        const divisional = [game('d1', 2, 1, 4, divisionalKickoff), game('d2', 2, 2, 6, divisionalKickoff)];
        await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...wildCard, ...divisional] });
        listed.set(externalId, [...wildCard, ...divisional]);
        const names = new Map((await getPrisma().sportLeagueParticipantProviderMapping.findMany({ where: { externalId: { startsWith: externalId } }, select: { externalId: true, participant: { select: { name: true } } } })).map((row) => [row.externalId, row.participant.name]));
        const team = (seed: number) => ({ feedId: `${externalId}-seed-${seed}`, name: names.get(`${externalId}-seed-${seed}`) ?? null });
        const findingsBefore = await unplacedFindings(event.id);

        const body = okBody(await read(event.id, await createTestUser({ isRootAdmin: true })), zSportEventUnplacedGamesResponse);
        expect(body.games).toEqual([
          { providerGameId: 'd1', roundNumber: 2, home: team(1), away: team(4), reason: UnplacedProviderGameReason.RESEED_PAIRED_DIFFERENTLY },
          { providerGameId: 'd2', roundNumber: 2, home: team(2), away: team(6), reason: UnplacedProviderGameReason.RESEED_PAIRED_DIFFERENTLY },
        ]);
        expect(await unplacedFindings(event.id)).toEqual(findingsBefore);
        expect((await read(event.id, await createTestUser())).statusCode).toBe(403);
      });

      it('lists none once the provider pairs the round as the reseed does, the same answer the sync resolves the finding by', async () => {
        const { event, externalId, game, wildCard, divisionalKickoff } = await reseededPlayoff();
        listed.set(externalId, [...wildCard, game('d1', 2, 1, 6, divisionalKickoff), game('d2', 2, 2, 4, divisionalKickoff)]);
        expect(okBody(await read(event.id, await createTestUser({ isRootAdmin: true })), zSportEventUnplacedGamesResponse).games).toEqual([]);
      });

      it('answers 404 SPORT_EVENT_NOT_FOUND for an event that does not exist', async () => {
        const response = await read(randomUUID(), await createTestUser({ isRootAdmin: true }));
        expect([response.statusCode, response.json<{ error: { code: string } }>().error.code]).toEqual([404, 'SPORT_EVENT_NOT_FOUND']);
      });

      it('GET an event\'s unplaced games: the same statements for 2 games no match pairs as for 6', async () => {
        const rootAdmin = await createTestUser({ isRootAdmin: true });
        const { providerGames } = integrationSportEventServices();
        await expectConstantQueries({
          route: 'GET /api/v1/events/{eventId}/unplaced-games',
          seed: async (rows) => {
            const { event, externalId, slate } = await codedRound(rows);
            await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: slate });
            await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
            // The provider relists every game with its away team one game along: no match of the round pairs or holds any of them.
            const placed = slate.slice(0, rows);
            listed.set(externalId, placed.map((each, index) => {
              const next = expectDefined(placed[(index + 1) % rows].teams);
              return { ...each, games: [{ providerGameId: `${externalId}-relisted-${String(index)}`, gameNumber: 1 }], teams: { homeExternalId: expectDefined(each.teams).homeExternalId, awayExternalId: next.awayExternalId } };
            }));
            return { sportEventId: event.id };
          },
          call: async ({ sportEventId }) => okBody(await read(sportEventId, rootAdmin), zSportEventUnplacedGamesResponse),
          rowsShown: (body) => body.games.filter((each) => each.reason === UnplacedProviderGameReason.FITS_NO_MATCH).length,
        });
      });
    });

    it('raises nothing for a reseeded round\'s games while the round before is still being played, as the reseed has no teams to pair yet', async () => {
      const { event, externalId, game, wildCard, providerGames, divisionalKickoff } = await reseededPlayoff();
      await getPrisma().sportEventRoundMatch.updateMany({ where: { sportEventId: event.id, matchNumber: 3, sportEventRound: { roundNumber: 1 } }, data: { status: 'SCHEDULED' } });
      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...wildCard, game('d1', 2, 1, 4, divisionalKickoff)] });
      expect(await unplacedFindings(event.id)).toEqual([]);
    });
  });

  /**
   * A released playoff whose conference championships' slot reseeds, so its final is left unlinked
   * and placed by seed (#1926, #2557): each conference's 1 and 3 seeds play its championship.
   */
  async function conferenceFinals() {
    const prisma = getPrisma();
    const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
    const sportLeague = await prisma.sportLeague.create({
      data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `NFL ${randomUUID()}` },
    });
    const sportLeagueProviderMappingId = await syncLeagueTo(prisma, sportLeague.id, 'nfl');
    const externalId = `nfl-2026-postseason-${randomUUID().slice(0, 6)}`;
    const event = await createSportEventRow(integrationOwners().events.sportEvents, {
      sportLeagueId: sportLeague.id,
      sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, 2026),
      providerRef: { providerCode: PROVIDER, externalId },
      name: 'NFL Playoffs',
      startDate: KICKOFF,
      status: SportEventStatus.DRAFT,
      autoLifecycleEnabled: true,
    });
    // The conference championships' slot pairs its winners by reseeding, as the NFL's reference data
    // marks it, so the final is left unlinked and placed by seed (#1926, #2557).
    const eventSlotIds = await eventRoundSlots(prisma, event.id, [{ slotKind: 'SEMIFINAL', pairing: 'RESEEDED' }, { slotKind: 'FINAL', isNeutralSite: true }], { isTestData: false });
    const eventSlots = await prisma.sportEventSlot.findMany({ where: { id: { in: eventSlotIds } }, select: { id: true, seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true, definition: { select: { sportLeagueCompetitionId: true } } } } } });
    const seasonSlotOf = new Map(eventSlots.map((eventSlot) => [eventSlot.id, eventSlot.seasonSlot]));
    await eachCallAsWriteRoute(integrationOwners().events.sportEventRounds, ['createMany']).createMany(eventSlotIds.map((eventSlotId, index) => ({
      sportEventId: event.id, seasonSlotId: seasonSlotOf.get(eventSlotId)?.id ?? '', roundNumber: index + 1, scheduledDate: new Date(KICKOFF.getTime() + index * 14 * 24 * HOUR),
    })));
    await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
      data: eventSlotIds.map((eventSlotId, index) => ({
        sportLeagueId: sportLeague.id, sportLeagueCompetitionSlotId: seasonSlotOf.get(eventSlotId)?.sportLeagueCompetitionSlotId ?? '', sportLeagueProviderMappingId, matchType: 'SEASON_PLACE' as const, providerSeasonType: 'POSTSEASON' as const, providerPlace: index + 3,
      })),
    });
    const competitionId = seasonSlotOf.get(eventSlotIds[0])?.definition.sportLeagueCompetitionId ?? '';
    const groupOf = new Map<string, string>();
    for (const [index, code] of ['AFC', 'NFC'].entries()) {
      const group = await prisma.sportLeagueCompetitionSeedGroup.create({ data: { sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, code, name: code, description: `The ${code}.`, orderIndex: index + 1, namedPerSeason: false } });
      groupOf.set(code, group.id);
    }
    // Each conference's 1 and 3 seeds play its championship; the AFC's 3 seed and the NFC's 1 seed win.
    const team = (code: string, seed: number) => `${externalId}-${code}-${String(seed)}`;
    const row = new Map<string, string>();
    for (const [code, seed] of [['AFC', 1], ['AFC', 3], ['NFC', 1], ['NFC', 3]] as const) {
      const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `${code} ${String(seed)} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
      await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: participant.id, sportLeagueId: participant.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: team(code, seed) } });
      row.set(team(code, seed), (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, seedNumber: seed } })).id);
    }
    const rowOf = (code: string, seed: number) => row.get(team(code, seed)) ?? null;
    const side = (rowId: string | null, matchSide: MatchSide, neutral: boolean) => ({
      sideNumber: sideNumberOfMatchSide(matchSide), sportEventParticipantId: rowId, homeAway: neutral ? HomeAway.NONE : matchSide === MatchSide.HOME ? HomeAway.HOME : HomeAway.AWAY,
    });
    const { providerGames, bracket, matchResults } = integrationSportEventServices();
    await viaRootAdminWriteRoute(() => loadBracketOver(bracket, integrationEventGames(), event.id, feedLoad([
      { matchNumber: 1, roundNumber: 1, sides: [side(rowOf('AFC', 1), MatchSide.HOME, false), side(rowOf('AFC', 3), MatchSide.AWAY, false)], isNeutralSite: false, scheduledDate: KICKOFF, advancesTo: null, seedGroupId: groupOf.get('AFC') ?? null },
      { matchNumber: 2, roundNumber: 1, sides: [side(rowOf('NFC', 1), MatchSide.HOME, false), side(rowOf('NFC', 3), MatchSide.AWAY, false)], isNeutralSite: false, scheduledDate: KICKOFF, advancesTo: null, seedGroupId: groupOf.get('NFC') ?? null },
      { matchNumber: 1, roundNumber: 2, sides: [side(null, MatchSide.HOME, true), side(null, MatchSide.AWAY, true)], isNeutralSite: true, scheduledDate: null, advancesTo: null, seedGroupId: null },
    ])));
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    const game = (id: string, place: number, home: string, away: string, at: Date): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }], slotPlace: post(place), teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: timed(at),
    });
    const play = (matchNumber: number, winnerSide: MatchSide) => {
      const winner = sideNumberOfMatchSide(winnerSide);
      // As the score sync writes it, its follow-up jobs queued with it.
      return recordFinal(matchResults, event.id, { roundNumber: 1, matchNumber }, { winnerSideNumber: winner, sides: [1, 2].map((sideNumber) => ({ sideNumber, score: sideNumber === winner ? 1 : 0 })) }, FED_FACTS);
    };
    return { prisma, event, externalId, team, rowOf, providerGames, game, play };
  }

  it('places a released playoff\'s final between two seed groups\' champions from the provider\'s game once both groups\' finals are played, as the NFL places its Super Bowl', async () => {
    const { event, externalId, team, rowOf, providerGames, game, play } = await conferenceFinals();
    // The AFC's 3 seed and the NFC's 1 seed win.
    await play(1, MatchSide.AWAY);
    await play(2, MatchSide.HOME);
    const finalKickoff = new Date(KICKOFF.getTime() + 14 * 24 * HOUR);

    await expect(providerGames.syncGames({
      sportEventId: event.id,
      providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID,
      externalId,
      unreadGames: [], games: [game('c1', 3, team('AFC', 1), team('AFC', 3), KICKOFF), game('c2', 3, team('NFC', 1), team('NFC', 3), KICKOFF), game('sb', 4, team('AFC', 3), team('NFC', 1), finalKickoff)],
    })).resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 2, matchNumber: 1 }] });
    // The NFC's 1 seed, the better seed, takes the host's side of the neutral-site final.
    expect((await matchesOf(event.id))[2]).toEqual([1, rowOf('NFC', 1), rowOf('AFC', 3), finalKickoff.toISOString()]);
  });

  it('queues the event\'s field sync when a result finishes the round before an open reseeded round, so a final its provider listed before that result is placed on the sync (#3724)', async () => {
    const { prisma, event, externalId, team, rowOf, providerGames, game, play } = await conferenceFinals();
    const finalKickoff = new Date(KICKOFF.getTime() + 14 * 24 * HOUR);
    const slate = [game('c1', 3, team('AFC', 1), team('AFC', 3), KICKOFF), game('c2', 3, team('NFC', 1), team('NFC', 3), KICKOFF), game('sb', 4, team('AFC', 3), team('NFC', 1), finalKickoff)];
    const fieldSyncs = () => prisma.backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_FIELD, status: BackgroundJobStatus.QUEUED, payload: { path: ['sportEventId'], equals: event.id } } });
    // The provider lists the final before the championships are played: nothing places it yet.
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: slate });
    expect((await matchesOf(event.id))[2]?.slice(0, 3)).toEqual([1, null, null]);

    // The first championship's result leaves the round open: no sync is queued for it.
    await play(1, MatchSide.AWAY);
    expect(await fieldSyncs()).toBe(0);
    // The second finishes the round before the open final: the event's field sync is queued.
    await play(2, MatchSide.HOME);
    expect(await fieldSyncs()).toBe(1);

    // That sync, reading the provider's games again, places the final.
    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: slate }))
      .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', matches: [{ roundNumber: 2, matchNumber: 1 }] });
    expect((await matchesOf(event.id))[2]).toEqual([1, rowOf('NFC', 1), rowOf('AFC', 3), finalKickoff.toISOString()]);
  });

  it('queues one field sync when one scores batch finishes both matches of the round before an open reseeded round (#3724)', async () => {
    const { prisma, event, play } = await conferenceFinals();
    const fieldSyncs = () => prisma.backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_FIELD, status: BackgroundJobStatus.QUEUED, payload: { path: ['sportEventId'], equals: event.id } } });

    // Both championships' finals in one scores job: each result is written against the bracket the one before it left.
    await viaScoreSyncUnit(async () => {
      await play(1, MatchSide.AWAY);
      await play(2, MatchSide.HOME);
    });

    expect(await fieldSyncs()).toBe(1);
  });

  it('queues the event\'s field sync again when a corrected final changes the winner of the round before a reseeded round its provider\'s games did not place (#3724)', async () => {
    const { prisma, event, externalId, team, providerGames, game, play } = await conferenceFinals();
    const finalKickoff = new Date(KICKOFF.getTime() + 14 * 24 * HOUR);
    const fieldSyncs = () => prisma.backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_FIELD, status: BackgroundJobStatus.QUEUED, payload: { path: ['sportEventId'], equals: event.id } } });
    // The AFC's 3 seed and the NFC's 1 seed win, but the provider pairs the final with the AFC's 1 seed.
    const slate = [game('c1', 3, team('AFC', 1), team('AFC', 3), KICKOFF), game('c2', 3, team('NFC', 1), team('NFC', 3), KICKOFF), game('sb', 4, team('AFC', 1), team('NFC', 1), finalKickoff)];
    await play(1, MatchSide.AWAY);
    await play(2, MatchSide.HOME);
    expect(await fieldSyncs()).toBe(1);
    // That sync runs: its job is gone from the queue.
    await prisma.backgroundJob.deleteMany({ where: { type: BackgroundJobType.SYNC_EVENT_FIELD, payload: { path: ['sportEventId'], equals: event.id } } });
    // It leaves the final for the admin: its provider pairs it with a team that lost.
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: slate });
    expect((await matchesOf(event.id))[2]?.slice(0, 3)).toEqual([1, null, null]);

    // The provider corrects the AFC final: the AFC's 1 seed won it. The round is read again.
    await play(1, MatchSide.HOME);

    expect(await fieldSyncs()).toBe(1);
  });

  it('loads a synced draft playoff with Season seats from the teams its seats hold, not the provider\'s games: the better seed on side 1, the semifinals linked into the final', async () => {
    const prisma = getPrisma();
    const { event, externalId, semifinal, team, row } = await seatedPlayoff();
    // The provider's games list the lower seed at home; the seats, not the games, set the sides.
    const games: ProviderScheduledGame[] = [[2, 1], [4, 3]].map(([home, away], index) => ({
      games: [{ providerGameId: `s${String(index)}`, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    }));
    const { providerGames } = integrationSportEventServices();

    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 3 });

    const matches = await prisma.sportEventRoundMatch.findMany({
      where: { sportEventId: event.id },
      orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
      select: { id: true, matchNumber: true, advancesToMatchId: true, advancesToSideNumber: true, sides: { orderBy: { sideNumber: 'asc' }, select: { sportEventParticipantId: true } } },
    });
    const seedRow = (seed: number) => row.get(seed) ?? null;
    const final = matches[2];
    expect(matches.map((match) => [match.matchNumber, match.sides.map((side) => side.sportEventParticipantId), match.advancesToMatchId, match.advancesToSideNumber])).toEqual([
      [1, [seedRow(1), seedRow(2)], final.id, 1],
      [2, [seedRow(3), seedRow(4)], final.id, 2],
      [1, [null, null], null, null],
    ]);
    const seats = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonCompetitionSlotId: semifinal.id }, orderBy: { seed: 'asc' }, select: { seasonTeam: { select: { participantId: true } } } });
    const participantOfRow = new Map((await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, select: { id: true, participantId: true } })).map((each) => [each.id, each.participantId]));
    expect(seats.map((seat) => seat.seasonTeam?.participantId)).toEqual([1, 2, 3, 4].map((seed) => participantOfRow.get(seedRow(seed) ?? '')));
  });

  it('finds a series game that names no round by the stored match its two teams hold, moving that match\'s kickoff and mapping its game, and leaves a pair no match holds out rather than guessing its round', async () => {
    const prisma = getPrisma();
    const { event, externalId, team, row } = await seatedPlayoff();
    // As the series leagues send them (#2182): no round, Game 1's home team at home.
    const series = (id: string, home: number, away: number, at: Date): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(at),
    });
    const { providerGames } = integrationSportEventServices();
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [series('g1', 2, 1, KICKOFF), series('g2', 4, 3, KICKOFF)] });
    const later = new Date(KICKOFF.getTime() + 60 * 60 * 1000);

    await expect(providerGames.syncGames({
      sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [series('g1', 2, 1, later), series('g2', 4, 3, KICKOFF), series('g3', 1, 3, later)],
    // The seats' bracket took its games' kickoffs as it loaded (#2773), so only the semifinal whose game moved takes a new one.
    })).resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 1, matchNumber: 1 }] });

    const first = await prisma.sportEventRoundMatch.findFirstOrThrow({
      where: { sportEventId: event.id, sides: { some: { sportEventParticipantId: row.get(1) } }, sportEventRound: { roundNumber: 1 } },
      select: { scheduledDate: true, games: { select: { providerMappings: { select: { externalId: true } } } } },
    });
    expect(first.scheduledDate).toEqual(later);
    expect(first.games.flatMap((game) => game.providerMappings.map((mapping) => mapping.externalId))).toEqual(['g1']);
    expect(await prisma.sportEventRoundMatchGameProviderMapping.count({ where: { game: { sportEventId: event.id }, externalId: 'g3' } })).toBe(0);
  });

  it('gives a released seated playoff\'s next-round match, its teams set by the round before, its feed game\'s id once the provider lists that game, so a score fed by game id finds it (#3290)', async () => {
    const prisma = getPrisma();
    const { event, externalId, team } = await seatedPlayoff();
    const series = (id: string, home: number, away: number): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    });
    const { providerGames } = integrationSportEventServices();
    const semifinals = [series('s1', 2, 1), series('s2', 4, 3)];
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: semifinals });
    // Released, and both semifinals played: seeds 1 and 3 win and meet in the final.
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    for (const [matchNumber, winner] of [[1, 1], [2, 1]] as const) {
      await recordFinal(testMatchResults(prisma), event.id, { roundNumber: 1, matchNumber }, { winnerSideNumber: winner, sides: [1, 2].map((sideNumber) => ({ sideNumber, score: sideNumber === winner ? 1 : 0 })) }, FED_FACTS);
    }

    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...semifinals, series('f1', 1, 3)] });

    const ids = await prisma.sportEventRoundMatchGame.findMany({
      where: { sportEventId: event.id },
      orderBy: [{ match: { sportEventRound: { roundNumber: 'asc' } } }, { match: { matchNumber: 'asc' } }],
      select: { gameNumber: true, providerMappings: { select: { externalId: true } } },
    });
    expect(ids.map((game) => game.providerMappings.map((mapping) => mapping.externalId))).toEqual([['s1'], ['s2'], ['f1']]);
  });

  it('queues one field sync when the results that set both sides of a fixed bracket\'s next match, its Game holding no feed id, are written in one scores batch, so a final its provider listed before then takes its feed id, kickoff and lock (#3734)', async () => {
    const prisma = getPrisma();
    const { event, externalId, team } = await seatedPlayoff();
    const series = (id: string, home: number, away: number): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    });
    const { providerGames, matchResults } = integrationSportEventServices();
    const finalKickoff = new Date(KICKOFF.getTime() + 7 * 24 * HOUR);
    const slate = [series('s1', 2, 1), series('s2', 4, 3), { ...series('f1', 1, 3), scheduledAt: timed(finalKickoff) }];
    const fieldSyncs = () => prisma.backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_FIELD, status: BackgroundJobStatus.QUEUED, payload: { path: ['sportEventId'], equals: event.id } } });
    const finalGame = () => prisma.sportEventRoundMatchGame.findFirstOrThrow({
      where: { sportEventId: event.id, match: { sportEventRound: { roundNumber: 2 } } },
      select: { locksAt: true, match: { select: { scheduledDate: true } }, providerMappings: { select: { externalId: true } } },
    });
    const finalIds = async () => (await finalGame()).providerMappings.map((mapping) => mapping.externalId);
    // The provider lists the final before the semifinals are played: its teams are not the final's sides yet, so it takes no id.
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: slate });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    expect(await finalIds()).toEqual([]);

    // Both semifinals' finals in one scores job: seeds 1 and 3 win and meet in the final.
    await viaScoreSyncUnit(async () => {
      for (const matchNumber of [1, 2]) {
        await recordFinal(matchResults, event.id, { roundNumber: 1, matchNumber }, { winnerSideNumber: 1, sides: [1, 2].map((sideNumber) => ({ sideNumber, score: sideNumber === 1 ? 1 : 0 })) }, FED_FACTS);
      }
    });
    expect(await fieldSyncs()).toBe(1);

    // Until then the final has neither the kickoff the provider listed nor a lock, so it takes no picks.
    expect(await finalGame()).toEqual({ locksAt: null, match: { scheduledDate: null }, providerMappings: [] });

    // That sync, reading the same games again (no further document), links the final's Game and gives it its kickoff and lock.
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: slate });
    // Game 1's kickoff is its match's (`gameKickoffOf`); the lock follows it in the event's lock refresh, as for any kickoff.
    await integrationLockTimes().refreshHeldEventLocks([event.id], []);
    expect(await finalGame()).toEqual({ locksAt: expect.any(Date), match: { scheduledDate: finalKickoff }, providerMappings: [{ externalId: 'f1' }] });
  });

  it('queues one field sync when a corrected semifinal replaces a team in a final whose Game holds its feed id, so the final takes the id, kickoff and lock of the game the provider re-issues for the corrected teams (#3770)', async () => {
    const prisma = getPrisma();
    const { event, externalId, team } = await seatedPlayoff();
    const series = (id: string, home: number, away: number): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    });
    const { providerGames, matchResults } = integrationSportEventServices();
    const firstKickoff = new Date(KICKOFF.getTime() + 7 * 24 * HOUR);
    const reissuedKickoff = new Date(KICKOFF.getTime() + 8 * 24 * HOUR);
    const semifinals = [series('s1', 2, 1), series('s2', 4, 3)];
    const fieldSyncs = () => prisma.backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_FIELD, status: BackgroundJobStatus.QUEUED, payload: { path: ['sportEventId'], equals: event.id } } });
    const finalGame = () => prisma.sportEventRoundMatchGame.findFirstOrThrow({
      where: { sportEventId: event.id, match: { sportEventRound: { roundNumber: 2 } } },
      select: { locksAt: true, match: { select: { scheduledDate: true } }, providerMappings: { select: { externalId: true } } },
    });
    const play = (matchNumber: number, winner: number) => viaScoreSyncUnit(() => recordFinal(matchResults, event.id, { roundNumber: 1, matchNumber }, { winnerSideNumber: winner, sides: [1, 2].map((sideNumber) => ({ sideNumber, score: sideNumber === winner ? 1 : 0 })) }, FED_FACTS));
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: semifinals });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    // Seeds 1 and 3 win, and the provider's final between them links to the final's Game.
    await play(1, 1);
    await play(2, 1);
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...semifinals, { ...series('f1', 1, 3), scheduledAt: timed(firstKickoff) }] });
    expect((await finalGame()).providerMappings).toEqual([{ externalId: 'f1' }]);
    await prisma.backgroundJob.deleteMany({ where: { type: BackgroundJobType.SYNC_EVENT_FIELD, payload: { path: ['sportEventId'], equals: event.id } } });

    // The second semifinal is corrected: seed 4 won it, before the final was played.
    await play(2, 2);
    expect(await fieldSyncs()).toBe(1);

    // That sync reads the provider's field, which lists the final again under a new id, between the corrected teams.
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...semifinals, { ...series('f2', 1, 4), scheduledAt: timed(reissuedKickoff) }] });
    await integrationLockTimes().refreshHeldEventLocks([event.id], []);
    expect(await finalGame()).toEqual({ locksAt: expect.any(Date), match: { scheduledDate: reissuedKickoff }, providerMappings: [{ externalId: 'f2' }] });
  });

  it('queues no field sync for a result that fills one side of a fixed bracket\'s next match, nor for one whose next match\'s Game already holds its feed id (#3734)', async () => {
    const prisma = getPrisma();
    const { event, externalId, team } = await seatedPlayoff();
    const series = (id: string, home: number, away: number): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    });
    const { providerGames, matchResults } = integrationSportEventServices();
    const fieldSyncs = () => prisma.backgroundJob.count({ where: { type: BackgroundJobType.SYNC_EVENT_FIELD, status: BackgroundJobStatus.QUEUED, payload: { path: ['sportEventId'], equals: event.id } } });
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [series('s1', 2, 1), series('s2', 4, 3)] });
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    const play = (matchNumber: number, winner: number) => recordFinal(matchResults, event.id, { roundNumber: 1, matchNumber }, { winnerSideNumber: winner, sides: [1, 2].map((sideNumber) => ({ sideNumber, score: sideNumber === winner ? 1 : 0 })) }, FED_FACTS);

    // The first semifinal fills one side of the final: the provider cannot be matched to it yet.
    await play(1, 1);
    expect(await fieldSyncs()).toBe(0);
    // The final's Game takes its id by hand first (as a vendor's own scheduled field sync would have mapped it).
    const final = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: event.id, match: { sportEventRound: { roundNumber: 2 } } }, select: { id: true } });
    const mapping = await prisma.sportEventRoundMatchGameProviderMapping.findFirstOrThrow({ where: { game: { sportEventId: event.id } }, select: { sportLeagueId: true, sportLeagueProviderMappingId: true } });
    await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { ...mapping, sportEventRoundMatchGameId: final.id, externalId: 'f1' } });

    await play(2, 1);

    expect(await fieldSyncs()).toBe(0);
  });

  it('seats no team on a field sync, whatever seed a field row holds, so an empty seat stays empty and its side of the bracket waits for a root admin', async () => {
    const prisma = getPrisma();
    const { event, externalId, semifinal, team, row } = await seatedPlayoff(new Set());
    // Field seeds a feed once sent: they seat no one.
    for (const seed of [1, 2]) await prisma.sportEventParticipant.update({ where: { id: row.get(seed) ?? '' }, data: { seedNumber: seed } });
    const games: ProviderScheduledGame[] = [{ games: [{ providerGameId: 's0', gameNumber: 1 }], teams: { homeExternalId: team(2), awayExternalId: team(1) }, scheduledAt: timed(KICKOFF) }];
    const { providerGames } = integrationSportEventServices();

    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });

    expect(await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.count({ where: { sportLeagueSeasonCompetitionSlotId: semifinal.id, seasonTeamId: { not: null } } })).toBe(0);
    expect(await prisma.sportEventRoundMatchSide.count({ where: { sportEventId: event.id, sportEventParticipantId: { not: null } } })).toBe(0);
  });

  it('keeps a BRACKET_SEATS_EMPTY warning open while seats are empty, and loads the teams a root admin sets there, with their seats\' seeds on the field, on the next sync', async () => {
    const prisma = getPrisma();
    const { event, externalId, semifinal, team, row, participantOf } = await seatedPlayoff(new Set([1, 2]));
    const games: ProviderScheduledGame[] = [[2, 1], [4, 3]].map(([home, away], index) => ({
      games: [{ providerGameId: `s${String(index)}`, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    }));
    const { providerGames, seats } = integrationSportEventServices();
    const openWarnings = () => prisma.providerSyncFinding.count({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, status: ProviderSyncFindingStatus.OPEN } });

    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
    expect(await openWarnings()).toBe(1);

    const slot = await seats.seasonSlotSeats(semifinal.id);
    const seatOf = (seed: number) => slot.seats.find((each) => each.seed === seed)?.id ?? '';
    await asRootAdminRequest(() => seats.setSeasonSlotSeats(semifinal.id, [
      { seatId: seatOf(3), participantId: participantOf.get(3) ?? '', seedGroupId: null }, { seatId: seatOf(4), participantId: participantOf.get(4) ?? '', seedGroupId: null },
    ], 'root-admin'));
    expect(await openWarnings()).toBe(0);

    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 3 });
    const second = await prisma.sportEventRoundMatch.findFirstOrThrow({
      where: { sportEventId: event.id, matchNumber: 2, sportEventRound: { roundNumber: 1 } },
      select: { sides: { orderBy: { sideNumber: 'asc' }, select: { sportEventParticipantId: true } } },
    });
    expect(second.sides.map((side) => side.sportEventParticipantId)).toEqual([row.get(3), row.get(4)]);
    // A seat the admin set stands: the sync seats no team.
    expect(await openWarnings()).toBe(0);
    // Each seated team's field row is read with its seat's seed (10h.2c.5), so seed tiers and the
    // upset bonus see the admin's seeds, whatever seed a row itself holds.
    const fieldSeeds = await integrationOwners().events.sportEventParticipants.findBySportEvent(event.id);
    expect(new Map(fieldSeeds.map((each) => [each.id, each.seedNumber ?? null]))).toEqual(new Map([1, 2, 3, 4].map((seed) => [row.get(seed), seed])));
  });

  it('raises one BRACKET_SEATS_UNREADABLE error and loads no bracket while a semifinal side has no seat, and resolves it on the sync after the seat is back (#2686)', async () => {
    const prisma = getPrisma();
    const { event, externalId, semifinal, team } = await seatedPlayoff();
    const games: ProviderScheduledGame[] = [[2, 1], [4, 3]].map(([home, away], index) => ({
      games: [{ providerGameId: `s${String(index)}`, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    }));
    const { providerGames } = integrationSportEventServices();
    const findings = () => prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: { in: [ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE, ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH] } }, select: { kind: true, status: true, severity: true, providerId: true } });
    // Seed 4's seat goes, so match 2's side 2 is neither seeded nor fed by an earlier round.
    const fourth = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: semifinal.id, seed: 4 } });
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: semifinal.id, seed: 4 } });

    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
    expect(await findings()).toEqual([{ kind: ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE, status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.ERROR, providerId: null }]);
    expect(await prisma.sportEventRoundMatch.count({ where: { sportEventId: event.id } })).toBe(0);

    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({ data: fourth });
    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 3 });
    expect((await findings()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('raises a THIRD_PLACE_SOURCE_MISMATCH error, not an unreadable-seats one, when a third-place round follows four semifinal matches, and resolves it once the semifinals are two (#2686)', async () => {
    const prisma = getPrisma();
    const { event, externalId, semifinal, team, participantOf } = await seatedPlayoff(new Set([1, 2, 3, 4, 5, 6, 7, 8]), 8, true);
    const games: ProviderScheduledGame[] = [[2, 1], [4, 3]].map(([home, away], index) => ({
      games: [{ providerGameId: `s${String(index)}`, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    }));
    const { providerGames } = integrationSportEventServices();
    const findings = () => prisma.providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: { in: [ProviderSyncFindingKind.BRACKET_SEATS_UNREADABLE, ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH] } }, select: { kind: true, status: true, severity: true } });

    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
    expect(await findings()).toEqual([{ kind: ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH, status: ProviderSyncFindingStatus.OPEN, severity: ProviderSyncFindingSeverity.ERROR }]);

    // Semifinals 3 and 4 lose their seats: the semifinals are 1 and 2, whose losers the third-place match takes.
    const dropped = [5, 6, 7, 8];
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.deleteMany({ where: { sportLeagueSeasonCompetitionSlotId: semifinal.id, seed: { in: dropped } } });
    await prisma.sportEventParticipant.deleteMany({ where: { sportEventId: event.id, participantId: { in: dropped.map((seed) => expectDefined(participantOf.get(seed), `seed ${String(seed)}'s team`)) } } });
    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 4 });
    expect(await findings()).toEqual([{ kind: ProviderSyncFindingKind.THIRD_PLACE_SOURCE_MISMATCH, status: ProviderSyncFindingStatus.RESOLVED, severity: ProviderSyncFindingSeverity.ERROR }]);
  });

  it('keeps a released event\'s stored bracket when its Season seats are emptied, as seats a migration adds after release are: a released sync reads no seats and replaces no match side', async () => {
    const prisma = getPrisma();
    const { event, externalId, semifinal, team } = await seatedPlayoff();
    const games: ProviderScheduledGame[] = [[2, 1], [4, 3]].map(([home, away], index) => ({
      games: [{ providerGameId: `s${String(index)}`, gameNumber: 1 }], teams: { homeExternalId: team(home), awayExternalId: team(away) }, scheduledAt: timed(KICKOFF),
    }));
    const { providerGames } = integrationSportEventServices();
    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
    const sidesOf = () => prisma.sportEventRoundMatchSide.findMany({ where: { sportEventId: event.id }, orderBy: [{ sportEventRoundMatchId: 'asc' }, { sideNumber: 'asc' }], select: { sportEventRoundMatchId: true, sideNumber: true, sportEventParticipantId: true } });
    const loaded = await sidesOf();
    expect(loaded.filter((side) => side.sportEventParticipantId !== null)).toHaveLength(4);

    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.updateMany({ where: { sportLeagueSeasonCompetitionSlotId: semifinal.id }, data: { seasonTeamId: null, teamSetAt: null } });

    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games }))
      .resolves.not.toEqual(expect.objectContaining({ outcome: 'LOADED' }));
    expect(await sidesOf()).toEqual(loaded);
  });

  it('reads a Season slot\'s seats in the same number of statements for 2 seats and teams as for 20: the slot, its seats, its seed groups and the Season\'s teams each one read', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/season-slots/{seasonSlotId}/bracket-seats',
      seed: async (rows) => ({ ...(await seatedPlayoff(new Set(), rows)), rootAdmin: await createTestUser({ isRootAdmin: true }) }),
      call: ({ semifinal, rootAdmin }) => get(`/api/v1/events/season-slots/${semifinal.id}/bracket-seats`, rootAdmin),
      rowsShown: (response) => okBody(response, SeasonSlotBracketSeatsResponseSchema).slot.seats.length,
    });
  });

  // The route declares a query ceiling over the per-request budget (#3830): each seat's team is an
  // update of its own (#1308), and nothing else grows with the seats.
  it('sets every seat of a Season slot with one update per seat and the same statements besides for 2 seats as for 20', async () => {
    await expectSameStatementCountBesidePerRowWrite({
      route: 'PUT /api/v1/events/season-slots/{seasonSlotId}/bracket-seats',
      seed: async (rows) => {
        const playoff = await seatedPlayoff(new Set(), rows);
        const seats = await getPrisma().sportLeagueSeasonCompetitionSlotBracketSeat.findMany({ where: { sportLeagueSeasonCompetitionSlotId: playoff.semifinal.id }, select: { id: true, seed: true } });
        return { ...playoff, seats, rootAdmin: await createTestUser({ isRootAdmin: true }) };
      },
      call: ({ semifinal, seats, participantOf, rootAdmin }) => getApp().inject({
        method: 'PUT',
        url: `/api/v1/events/season-slots/${semifinal.id}/bracket-seats`,
        headers: rootAdmin.headers,
        payload: { seats: seats.map((seat) => ({ seatId: seat.id, participantId: expectDefined(participantOf.get(expectDefined(seat.seed))) })) },
      }),
      rowsShown: (response) => okBody(response, SeasonSlotBracketSeatsResponseSchema).slot.seats.filter((seat) => seat.participantId !== null).length,
      perRowWrite: { table: 'sport_league_season_competition_slot_bracket_seats', perRow: 1, waitsOn: '#1308' },
    });
  });

  describe('a root admin\'s load of the provider\'s seeds (10h.2c.4)', () => {
    /** The provider's seeds the stand-in answers: each fixture's teams by feed id, seed for seed. */
    let providerSeeds: { externalId: string; seed: number; groupValue: string | null }[] = [];
    const getPlayoffSeeds = jest.fn((_sport: Sport, _options: { providerLeague: ProviderLeagueWithProvider; providerSeasonId: string }) => Promise.resolve(providerSeeds));
    beforeAll(() => getProviderRegistry().register(fakeSportDataProvider({ providerCode: PROVIDER, getPlayoffSeeds })));
    const load = (seasonSlotId: string, viewer: { headers: Record<string, string> }) => getApp().inject({
      method: 'POST', url: `/api/v1/events/season-slots/${seasonSlotId}/bracket-seats/provider-seeds`, headers: viewer.headers, payload: {},
    });

    it('fills the Season slot\'s seats from the provider\'s seeds with one read of the provider, answers them for review, gives the field their seeds, and the next field sync lays them onto the bracket', async () => {
      const prisma = getPrisma();
      const { event, externalId, semifinal, team, row } = await seatedPlayoff(new Set());
      const rootAdmin = await createTestUser({ isRootAdmin: true });
      // The provider seeds three of the four: the fourth seat waits for the admin.
      providerSeeds = [1, 2, 3].map((seed) => ({ externalId: team(seed), seed, groupValue: null }));
      getPlayoffSeeds.mockClear();

      const response = await load(semifinal.id, rootAdmin);

      const slot = okBody(response, SeasonSlotBracketSeatsResponseSchema).slot;
      expect(getPlayoffSeeds).toHaveBeenCalledTimes(1);
      expect(getPlayoffSeeds).toHaveBeenCalledWith(Sport.FOOTBALL, { providerLeague: expect.objectContaining({ league: expect.objectContaining({ code: 'nfl', isEnabled: true }), provider: expect.objectContaining({ code: 'BALLDONTLIE', isEnabled: true }) }), providerSeasonId: '2026' });
      expect(slot.providerSeeds).toBe('SENT');
      const participantOfRow = new Map((await prisma.sportEventParticipant.findMany({ where: { sportEventId: event.id }, select: { id: true, participantId: true } })).map((each) => [each.id, each.participantId]));
      expect(slot.seats.map((seat) => [seat.seed, seat.participantId])).toEqual([[1, participantOfRow.get(row.get(1) ?? '')], [2, participantOfRow.get(row.get(2) ?? '')], [3, participantOfRow.get(row.get(3) ?? '')], [4, null]]);
      const fieldSeeds = await integrationOwners().events.sportEventParticipants.findBySportEvent(event.id);
      expect(new Map(fieldSeeds.map((each) => [each.id, each.seedNumber ?? null]))).toEqual(new Map([1, 2, 3, 4].map((seed) => [row.get(seed), seed === 4 ? null : seed])));
      expect(await prisma.providerSyncFinding.count({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.BRACKET_SEATS_EMPTY, status: ProviderSyncFindingStatus.OPEN } })).toBe(1);

      const games: ProviderScheduledGame[] = [{ games: [{ providerGameId: 's0', gameNumber: 1 }], teams: { homeExternalId: team(2), awayExternalId: team(1) }, scheduledAt: timed(KICKOFF) }];
      await integrationSportEventServices().providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games });
      const first = await prisma.sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: event.id, matchNumber: 1, sportEventRound: { roundNumber: 1 } }, select: { sides: { orderBy: { sideNumber: 'asc' }, select: { sportEventParticipantId: true } } } });
      expect(first.sides.map((side) => side.sportEventParticipantId)).toEqual([row.get(1), row.get(2)]);
    });

    it('refuses a load once the slot\'s event is released, reading no provider', async () => {
      const prisma = getPrisma();
      const { event, semifinal } = await seatedPlayoff(new Set());
      await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
      getPlayoffSeeds.mockClear();

      const response = await load(semifinal.id, await createTestUser({ isRootAdmin: true }));

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'SPORT_EVENT_BRACKET_LOCKED' } });
      expect(getPlayoffSeeds).not.toHaveBeenCalled();
    });

    it('refuses a load with 409 SPORT_LEAGUE_SEASON_NOT_MAPPED when the provider has no id for the slot\'s Season, reading no provider (#2686)', async () => {
      const { event, semifinal } = await seatedPlayoff(new Set());
      await getPrisma().sportLeagueSeasonProviderMapping.deleteMany({ where: { sportLeagueId: event.sportLeagueId } });
      getPlayoffSeeds.mockClear();

      const response = await load(semifinal.id, await createTestUser({ isRootAdmin: true }));

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'SPORT_LEAGUE_SEASON_NOT_MAPPED' } });
      expect(getPlayoffSeeds).not.toHaveBeenCalled();
    });

    it('answers 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the league\'s seeds, and seats no team (#2686)', async () => {
      const { semifinal } = await seatedPlayoff(new Set());
      getPlayoffSeeds.mockClear();
      getPlayoffSeeds.mockImplementationOnce(() => Promise.reject(new ProviderLeagueRefusedError('BALLDONTLIE', 'nfl', 401)));

      const response = await load(semifinal.id, await createTestUser({ isRootAdmin: true }));

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: { code: 'PROVIDER_LEAGUE_REFUSED' } });
      expect(getPlayoffSeeds).toHaveBeenCalledTimes(1);
      expect(await getPrisma().sportLeagueSeasonCompetitionSlotBracketSeat.count({ where: { sportLeagueSeasonCompetitionSlotId: semifinal.id, seasonTeamId: { not: null } } })).toBe(0);
    });

    it('loads the seeds with every read a fixed number of statements, one seat write for each team it seats, and no field write', async () => {
      const scaling = await measureQueryScaling({
        seed: async (rows) => {
          const playoff = await seatedPlayoff(new Set(), rows);
          return { ...playoff, rootAdmin: await createTestUser({ isRootAdmin: true }), seeds: Array.from({ length: rows }, (_, index) => ({ externalId: playoff.team(index + 1), seed: index + 1, groupValue: null })) };
        },
        call: ({ semifinal, rootAdmin, seeds }) => {
          providerSeeds = seeds;
          return load(semifinal.id, rootAdmin);
        },
        rowsShown: (response) => okBody(response, SeasonSlotBracketSeatsResponseSchema).slot.seats.filter((seat) => seat.participantId !== null).length,
      });

      // The seats' teams are row values, written one statement each (no bulk update of differing
      // values); the field reads its seeds from the seats, so none is written (10h.2c.5). Every read
      // is the same for 2 seats as for 20.
      const writes = (statements: typeof scaling.small) => statements.filter((statement) => /^UPDATE/i.test(statement.sql.trim())).length;
      const reads = (statements: typeof scaling.small) => statements.length - writes(statements);
      if (reads(scaling.large) !== reads(scaling.small)) throw new Error(describeScalingDifference(scaling));
      expect(writes(scaling.large) - writes(scaling.small)).toBe(LARGE_SEED - SMALL_SEED);
    });
  });
  describe('a final listed before its teams are known (#3252)', () => {
    const FINAL_KICKOFF = new Date('2027-02-14T23:30:00.000Z');
    /** The fixture's playoff with its rounds placed by the feed's postseason weeks: the semifinals POSTSEASON 1, the final POSTSEASON 2. */
    async function placedPlayoff() {
      const prisma = getPrisma();
      const fixture = await seatedPlayoff();
      for (const [slotKind, providerPlace] of [['SEMIFINAL', 1], ['FINAL', 2]] as const) {
        const slot = fixture.eventSlots.find((each) => each.seasonSlot.definition.slotKind === slotKind);
        await prisma.sportLeagueCompetitionSlotProviderMapping.create({
          data: { sportLeagueId: fixture.sportLeagueId, sportLeagueCompetitionSlotId: slot?.seasonSlot.sportLeagueCompetitionSlotId ?? '', sportLeagueProviderMappingId: fixture.sportLeagueProviderMappingId, matchType: 'SEASON_PLACE', providerSeasonType: 'POSTSEASON', providerPlace },
        });
        // A single-game final takes squares, as a Super Bowl does.
        await prisma.sportLeagueCompetitionSlot.update({ where: { id: slot?.seasonSlot.sportLeagueCompetitionSlotId ?? '' }, data: { squaresEligible: slotKind === 'FINAL' } });
      }
      return fixture;
    }
    const listed = (id: string, place: number, at: Date, teams: ProviderScheduledGame['teams'] = null, precise = true): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }], slotPlace: post(place), teams, scheduledAt: precise ? timed(at) : dateOnly(at),
    });
    const finalOf = async (sportEventId: string) => getPrisma().sportEventRoundMatch.findFirstOrThrow({
      where: { sportEventId, sportEventRound: { roundNumber: 2 } },
      select: { id: true, scheduledDate: true, scheduledDatePrecision: true, sides: { orderBy: { sideNumber: 'asc' }, select: { sportEventParticipantId: true } }, games: { select: { id: true, locksAt: true, providerMappings: { select: { externalId: true } } } } },
    });

    it('gives the final the kickoff its feed posts before its teams are known, with a lock and a squares offer, and links the game by its teams once they arrive, the kickoff following a move', async () => {
      const { event, externalId, team, row } = await placedPlayoff();
      const { providerGames } = integrationSportEventServices();
      const semifinals = [listed('semi-1', 1, KICKOFF, { homeExternalId: team(1), awayExternalId: team(2) }), listed('semi-2', 1, KICKOFF, { homeExternalId: team(3), awayExternalId: team(4) })];

      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...semifinals, listed('final', 2, FINAL_KICKOFF)] });

      const final = await finalOf(event.id);
      expect([final.scheduledDate, final.scheduledDatePrecision, final.sides.map((side) => side.sportEventParticipantId)]).toEqual([FINAL_KICKOFF, 'DATE_TIME', [null, null]]);
      // The teamless game's id is not mapped: the vendor may list the final under a new id once its teams are known.
      expect(final.games.flatMap((game) => game.providerMappings)).toEqual([]);
      await integrationLockTimes().refreshHeldEventLocks([event.id], []);
      const [finalGame] = (await finalOf(event.id)).games;
      expect(finalGame.locksAt).not.toBeNull();
      const choices = await integrationEventGames(getAppPrisma()).squaresGameChoices(event.id, new Date());
      expect(choices[0]?.game.id).toBe(finalGame.id);

      // The event is released and its semifinals played: seeds 1 and 3 take the final's sides, and the feed names them, an hour later.
      await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.IN_PROGRESS } });
      for (const matchNumber of [1, 2]) {
        await recordFinal(testMatchResults(getPrisma()), event.id, { roundNumber: 1, matchNumber }, { winnerSideNumber: 1, sides: [{ sideNumber: 1, score: 1 }, { sideNumber: 2, score: 0 }] }, FED_FACTS);
      }
      expect((await finalOf(event.id)).sides.map((side) => side.sportEventParticipantId)).toEqual([row.get(1), row.get(3)]);
      const moved = new Date(FINAL_KICKOFF.getTime() + HOUR);
      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...semifinals, listed('final', 2, moved, { homeExternalId: team(3), awayExternalId: team(1) })] });

      const paired = await finalOf(event.id);
      expect(paired.scheduledDate).toEqual(moved);
      expect(paired.games.flatMap((game) => game.providerMappings.map((mapping) => mapping.externalId))).toEqual(['final']);
    });

    it('gives no kickoff to two semifinals listed before their teams are known, as the feed does not say which match each time belongs to, and the sync still completes', async () => {
      const { event, externalId } = await seatedPlayoff(new Set());
      const prisma = getPrisma();
      const { providerGames } = integrationSportEventServices();
      await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [listed('semi-1', 1, KICKOFF), listed('semi-2', 1, KICKOFF)] }))
        .resolves.toMatchObject({ sportEventId: event.id });
      const semifinals = await prisma.sportEventRoundMatch.findMany({ where: { sportEventId: event.id, sportEventRound: { roundNumber: 1 } }, select: { scheduledDate: true } });
      expect(semifinals.map((match) => match.scheduledDate)).toEqual([null, null]);
    });

    it('keeps a root admin\'s timed kickoff on the not-yet-linked final while the feed lists it before its teams with a day only, and takes the feed\'s timed listing (#3063)', async () => {
      const { event, externalId } = await placedPlayoff();
      const { providerGames } = integrationSportEventServices();
      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [] });
      await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
      const [finalGame] = (await finalOf(event.id)).games;
      const admin = await createTestUser({ isRootAdmin: true });
      const entered = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/games/${finalGame.id}/kickoff`, headers: admin.headers, payload: { kickoff: '2027-02-14T22:00:00.000Z', note: 'The league published it.' } });
      expect(entered.statusCode).toBe(200);

      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [listed('final', 2, FINAL_KICKOFF, null, false)] });
      expect(await finalOf(event.id)).toMatchObject({ scheduledDate: new Date('2027-02-14T22:00:00.000Z'), scheduledDatePrecision: 'DATE_TIME' });

      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [listed('final', 2, FINAL_KICKOFF)] });
      expect(await finalOf(event.id)).toMatchObject({ scheduledDate: FINAL_KICKOFF, scheduledDatePrecision: 'DATE_TIME' });
      // The fill is on the Game itself, so it stood before any provider id was linked, and the feed's timed kickoff closed it.
      await expect(getPrisma().adminOverride.findMany({ where: { sportEventRoundMatchGameId: finalGame.id }, select: { kind: true, status: true, closeReason: true } }))
        .resolves.toEqual([{ kind: 'FILL', status: 'CLOSED', closeReason: 'FEED_STATED' }]);
    });
  });

  describe('a competition whose field comes from its seats (10h.2d)', () => {
    /** The fixture's playoff with its competition's field from its seats, its field rows only those `fielded` names. */
    async function seatsFedPlayoff(seated: ReadonlySet<number>, fielded: ReadonlySet<number>) {
      const prisma = getPrisma();
      const fixture = await seatedPlayoff(seated);
      const competition = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: fixture.semifinal.id }, select: { definition: { select: { sportLeagueCompetitionId: true } } } });
      await prisma.sportLeagueCompetition.update({ where: { id: competition.definition.sportLeagueCompetitionId }, data: { fieldSource: 'SEATS' } });
      await prisma.sportEventParticipant.deleteMany({ where: { sportEventId: fixture.event.id, participantId: { notIn: [...fielded].map((seed) => fixture.participantOf.get(seed) ?? '') } } });
      return fixture;
    }
    const byText = (one: string, other: string) => one.localeCompare(other);
    const fieldOf = async (sportEventId: string) => (await getPrisma().sportEventParticipant.findMany({ where: { sportEventId }, select: { participantId: true } })).map((each) => each.participantId).sort(byText);

    it('puts a seated team on the draft\'s field as the root admin seats it, and takes an emptied seat\'s team off, with no field sync', async () => {
      const { event, semifinal, participantOf } = await seatsFedPlayoff(new Set([1, 2, 3]), new Set([1, 2, 3]));
      const { seats } = integrationSportEventServices();
      const slot = await seats.seasonSlotSeats(semifinal.id);
      const seatOf = (seed: number) => slot.seats.find((each) => each.seed === seed)?.id ?? '';

      await asRootAdminRequest(() => seats.setSeasonSlotSeats(semifinal.id, [{ seatId: seatOf(4), participantId: participantOf.get(4) ?? '', seedGroupId: null }, { seatId: seatOf(3), participantId: null, seedGroupId: null }], 'root-admin'));

      expect(await fieldOf(event.id)).toEqual([1, 2, 4].map((seed) => participantOf.get(seed) ?? '').sort(byText));
    });

    it('keeps an unseated team\'s field row a root admin\'s override holds when the seats drop it, with the override and a feed-disagrees warning naming it, while a free unseated row goes (#3499)', async () => {
      const prisma = getPrisma();
      const { event, semifinal, participantOf } = await seatsFedPlayoff(new Set([1, 2, 3]), new Set([1, 2, 3]));
      const { seats } = integrationSportEventServices();
      const rowOf = async (seed: number) => (await prisma.sportEventParticipant.findFirstOrThrow({ where: { sportEventId: event.id, participantId: participantOf.get(seed) ?? '' }, select: { id: true } })).id;
      const [heldRow, freeRow] = [await rowOf(3), await rowOf(2)];
      const admin = await createTestUser({ isRootAdmin: true });
      const override = await seedUnit(getPrisma(), () => adaptersOver(getPrisma()).adminOverrides.open({
        subject: { fact: AdminOverrideFact.FIELD_ROW_SEED, subjectId: heldRow }, kind: 'FILL', enteredByUserId: admin.user.id, enteredAt: new Date(), note: 'The league published the seed.',
      }));
      const slot = await seats.seasonSlotSeats(semifinal.id);
      const seatOf = (seed: number) => slot.seats.find((each) => each.seed === seed)?.id ?? '';

      await asRootAdminRequest(() => seats.setSeasonSlotSeats(semifinal.id, [{ seatId: seatOf(2), participantId: null, seedGroupId: null }, { seatId: seatOf(3), participantId: null, seedGroupId: null }], 'root-admin'));

      expect(await fieldOf(event.id)).toEqual([1, 3].map((seed) => participantOf.get(seed) ?? '').sort(byText));
      await expect(prisma.sportEventParticipant.count({ where: { id: freeRow } })).resolves.toBe(0);
      await expect(prisma.adminOverride.findUniqueOrThrow({ where: { id: override.id }, select: { status: true, sportEventParticipantId: true } })).resolves.toEqual({ status: 'OPEN', sportEventParticipantId: heldRow });
      await expect(prisma.providerSyncFinding.findMany({ where: { adminOverrideId: override.id }, select: { kind: true, severity: true, status: true, sportEventId: true, providerId: true } }))
        .resolves.toEqual([{ kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN, sportEventId: event.id, providerId: null }]);
    });

    it('gives a draft its seated teams on its field sync when its seats were set before it had a field, then loads their bracket', async () => {
      const { event, externalId, participantOf } = await seatsFedPlayoff(new Set([1, 2, 3, 4]), new Set());
      const { providerGames } = integrationSportEventServices();

      // A seats-fed event takes no game from the feed (the field load passes none), so its bracket is its seats'.
      await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [] }))
        .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 3 });

      expect(await fieldOf(event.id)).toEqual([1, 2, 3, 4].map((seed) => participantOf.get(seed) ?? '').sort(byText));
    });

    it('builds a seated side at the time the root admin\'s seat write says the bracket was announced, never the load\'s, and a side whose seat time is not known with none', async () => {
      const { event, semifinal, externalId, participantOf } = await seatsFedPlayoff(new Set([1, 2, 3]), new Set([1, 2, 3]));
      const { seats, providerGames } = integrationSportEventServices();
      const slot = await seats.seasonSlotSeats(semifinal.id);
      const announced = new Date('2026-01-11T18:00:00.000Z');

      await asRootAdminRequest(() => seats.setSeasonSlotSeats(semifinal.id, [{ seatId: slot.seats.find((each) => each.seed === 4)?.id ?? '', participantId: participantOf.get(4) ?? '', seedGroupId: null }], 'root-admin', announced));
      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [] });

      const sides = await getPrisma().sportEventRoundMatchSide.findMany({
        where: { sportEventId: event.id, sportEventParticipantId: { not: null } },
        select: { teamSetAt: true, sportEventParticipant: { select: { participantId: true } } },
      });
      const timeOf = (seed: number) => sides.find((side) => side.sportEventParticipant?.participantId === participantOf.get(seed))?.teamSetAt;
      expect(timeOf(4)).toEqual(announced);
      expect([1, 2, 3].map(timeOf)).toEqual([null, null, null]);
    });

    it('settles the field in one sync after a seat is emptied: the row the old bracket held goes once the new bracket loads', async () => {
      const { event, semifinal, externalId, participantOf } = await seatsFedPlayoff(new Set([1, 2, 3, 4]), new Set([1, 2, 3, 4]));
      const { seats, providerGames } = integrationSportEventServices();
      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [] });
      const slot = await seats.seasonSlotSeats(semifinal.id);

      await asRootAdminRequest(() => seats.setSeasonSlotSeats(semifinal.id, [{ seatId: slot.seats.find((each) => each.seed === 4)?.id ?? '', participantId: null, seedGroupId: null }], 'root-admin'));
      // The old bracket's side still holds seed 4's row, so the seat write keeps it.
      expect(await fieldOf(event.id)).toEqual([1, 2, 3, 4].map((seed) => participantOf.get(seed) ?? '').sort(byText));

      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [] });

      expect(await fieldOf(event.id)).toEqual([1, 2, 3].map((seed) => participantOf.get(seed) ?? '').sort(byText));
    });

    it('dates each seated match from the feed game its two teams play after their seats were set, follows a later move of it, and takes no kickoff from their earlier meeting or a game of a team off the field (#3175)', async () => {
      // The seats start empty, so the root admin's write below sets every side at the announced time.
      const { event, semifinal, externalId, team, participantOf } = await seatsFedPlayoff(new Set(), new Set([1, 2, 3, 4]));
      const { seats, providerGames } = integrationSportEventServices();
      const announced = new Date('2026-01-04T18:00:00.000Z');
      const slot = await seats.seasonSlotSeats(semifinal.id);
      await asRootAdminRequest(() => seats.setSeasonSlotSeats(semifinal.id, slot.seats.map((seat) => ({ seatId: seat.id, participantId: participantOf.get(seat.seed ?? 0) ?? null, seedGroupId: null })), 'root-admin', announced));
      const semifinalKickoff = new Date('2026-01-10T20:00:00.000Z');
      const game = (id: string, home: string, away: string, at: Date): ProviderScheduledGame => ({ games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: timed(at) });
      // The feed lists the league's whole season: seeds 1 and 2 met in the regular season too, and
      // seed 3 played a team that is not on the playoff's field.
      const feed = (kickoff: Date) => [
        game('regular-season-meeting', team(1), team(2), new Date('2025-11-01T18:00:00.000Z')),
        game('off-field', team(3), 'a-team-off-the-field', semifinalKickoff),
        game('semifinal-1', team(1), team(2), kickoff),
      ];
      const kickoffs = async () => (await getPrisma().sportEventRoundMatch.findMany({
        where: { sportEventId: event.id, sportEventRound: { roundNumber: 1 } },
        select: { matchNumber: true, scheduledDate: true },
        orderBy: { matchNumber: 'asc' },
      })).map((match) => [match.matchNumber, match.scheduledDate]);

      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: feed(semifinalKickoff) });
      expect(await kickoffs()).toEqual([[1, semifinalKickoff], [2, null]]);

      // The feed moves the semifinal an hour later: the match follows it.
      const moved = new Date(semifinalKickoff.getTime() + 60 * 60 * 1000);
      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: feed(moved) });
      expect(await kickoffs()).toEqual([[1, moved], [2, null]]);
    });

    it('takes no kickoff for a seated match whose sides\' set times are unknown while the feed lists two meetings of its teams, as the live-score link links neither, and dates it once one meeting is listed (#3175)', async () => {
      // The playoff's sides were stored with no set time, so any game of the two teams fits the match.
      const { event, externalId, team } = await seatsFedPlayoff(new Set([1, 2, 3, 4]), new Set([1, 2, 3, 4]));
      const { providerGames } = integrationSportEventServices();
      const semifinalKickoff = new Date('2026-01-10T20:00:00.000Z');
      const game = (id: string, at: Date): ProviderScheduledGame => ({ games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: team(1), awayExternalId: team(2) }, scheduledAt: timed(at) });
      const kickoffOfMatchOne = async () => (await getPrisma().sportEventRoundMatch.findFirst({
        where: { sportEventId: event.id, sportEventRound: { roundNumber: 1 }, matchNumber: 1 },
        select: { scheduledDate: true },
      }))?.scheduledDate;

      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [game('regular-season-meeting', new Date('2025-11-01T18:00:00.000Z')), game('semifinal-1', semifinalKickoff)] });
      expect(await kickoffOfMatchOne()).toBeNull();

      await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [game('semifinal-1', semifinalKickoff)] });
      expect(await kickoffOfMatchOne()).toEqual(semifinalKickoff);
    });

    it('adds a feed-fed competition\'s seated team to its field, so a team on a bye is on it before its first game, and takes none of the feed\'s teams off', async () => {
      const { event, semifinal, participantOf } = await seatedPlayoff(new Set([1, 2, 3]));
      await getPrisma().sportEventParticipant.deleteMany({ where: { sportEventId: event.id, participantId: participantOf.get(4) } });
      const { seats } = integrationSportEventServices();
      const slot = await seats.seasonSlotSeats(semifinal.id);

      await asRootAdminRequest(() => seats.setSeasonSlotSeats(semifinal.id, [{ seatId: slot.seats.find((each) => each.seed === 4)?.id ?? '', participantId: participantOf.get(4) ?? '', seedGroupId: null }], 'root-admin'));

      expect(await fieldOf(event.id)).toEqual([1, 2, 3, 4].map((seed) => participantOf.get(seed) ?? '').sort(byText));
    });
  });
});

describe('Provider game slate over a tournament whose group matchdays are placed by window (#2241)', () => {
  it('writes each group match in the matchday whose window holds its kickoff, a late Pacific kickoff in its own matchday, and a knockout match by its place, then appends the knockout round after release with the group stage untouched', async () => {
    const { providerGames } = integrationSportEventServices();
    const { event, externalId, rowOf, match } = await windowedTournament();
    const groupStage = [
      match('m1', 'Argentina', 'Brazil', '2026-06-11T19:00:00Z'),
      // 9 pm Pacific on the last day of matchday 1 is 04:00Z the next day: still matchday 1.
      match('m2', 'France', 'Japan', '2026-06-18T04:00:00Z'),
      match('m3', 'Argentina', 'France', '2026-06-19T16:00:00Z'),
      match('m4', 'Brazil', 'Japan', '2026-06-27T22:00:00Z'),
    ];

    await providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: groupStage });
    const roundsOf = async () => (await getPrisma().sportEventRoundMatch.findMany({
      where: { sportEventId: event.id }, include: { sides: true, sportEventRound: { select: { roundNumber: true } } }, orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
    })).map((row) => [row.sportEventRound.roundNumber, row.id, rowSideTeam(row, HOME_SIDE), rowSideTeam(row, AWAY_SIDE)]);
    const group = await roundsOf();
    expect(group.map(([roundNumber, , home, away]) => [roundNumber, home, away])).toEqual([
      [1, rowOf('Argentina'), rowOf('Brazil')], [1, rowOf('France'), rowOf('Japan')],
      [2, rowOf('Argentina'), rowOf('France')],
      [3, rowOf('Brazil'), rowOf('Japan')],
    ]);

    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    await expect(providerGames.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId, unreadGames: [], games: [...groupStage, match('k1', 'Japan', 'Argentina', '2026-06-28T16:00:00Z', post(2))] }))
      .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 4, matchNumber: 1 }] });

    const after = await roundsOf();
    expect(after.slice(0, 4)).toEqual(group);
    expect(after.slice(4).map(([roundNumber, , home, away]) => [roundNumber, home, away])).toEqual([[4, rowOf('Japan'), rowOf('Argentina')]]);
  });
});
