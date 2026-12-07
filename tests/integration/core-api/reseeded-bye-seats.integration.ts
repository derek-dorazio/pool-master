import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { Sport, SportEventStatus } from '@poolmaster/shared/domain';
import {
  PrismaPlayerTierSetRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
  PrismaSportEventSlotParticipantValuationRepository,
  PrismaSportEventSlotTierRepository,
} from '../../../packages/core-api/src/adapters';
import { PrismaBracketSeatRepository } from '../../../packages/core-api/src/adapters/prisma-bracket-seat-repository';
import { createContestSportEventReader } from '../../../packages/core-api/src/modules/contest-management/contest-sport-event-reader';
import type { ProviderScheduledGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { createSportEventRow } from '../../support/sport-event-rows';
import { cleanupTestData, getAppPrisma, getPrisma, integrationSportEventServices, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { SYNCED_PROVIDER_ID, syncLeagueTo } from '../../support/league-sync';
import { sportRowKeys } from '../../support/sport-rows';
import { eventRoundSlots, fixtureSeasonId } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { recordStatements } from '../statement-log';

// #2749: an NFL-shaped playoff seated from its Season seats, the 1 seeds waiting out Wild Card
// weekend on match-less seats, against real Postgres. The match seed group rows give each
// Divisional and Conference Championship match its conference, and the byes count as entering
// the Divisional round, so the event releases and its Divisional round is proposed and set within
// each conference.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * The release check's statements: the event's games and field, and one Prisma read of its rounds'
 * seats (no seed groups, and no rounds read while no gap needs naming), with or without the rows.
 */
const PINNED_RELEASE_CHECK_STATEMENTS = 24;
const KICKOFF = new Date('2027-01-09T18:00:00.000Z');
const CONFERENCES = ['AFC', 'NFC'] as const;
type Conference = (typeof CONFERENCES)[number];

/**
 * A synced draft NFL-shaped playoff: four reseeded slots, two conferences of seven seeded teams,
 * Wild Card matches 1-3 the AFC's and 4-6 the NFC's, each 1 seed on a match-less Divisional seat,
 * and the match seed group rows a migration writes for the NFL (Divisional 1-2 AFC, 3-4 NFC;
 * Conference 1 AFC, 2 NFC). `matchGroups: false` leaves the rows out, as main had them.
 */
async function nflPlayoff({ matchGroups = true }: { matchGroups?: boolean } = {}) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Byes ${randomUUID()}` },
  });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, sportLeague.id, 'nfl');
  const externalId = `nfl-2026-postseason-${randomUUID().slice(0, 6)}`;
  const sportLeagueSeasonId = await fixtureSeasonId(prisma, sportLeague.id, 2026);
  await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId, sportLeagueProviderMappingId, providerSeasonId: '2026' } });
  const event = await createSportEventRow(new PrismaSportEventRepository(getAppPrisma()), {
    sportLeagueId: sportLeague.id,
    sportLeagueSeasonId,
    providerRef: { providerId: SYNCED_PROVIDER_ID, externalId },
    name: 'NFL Playoffs',
    startDate: KICKOFF,
    status: SportEventStatus.DRAFT,
    autoLifecycleEnabled: true,
  });
  const eventSlotIds = await eventRoundSlots(prisma, event.id, [
    { slotKind: 'ROUND_OF_16', pairing: 'RESEEDED' },
    { slotKind: 'QUARTERFINAL', pairing: 'RESEEDED' },
    { slotKind: 'SEMIFINAL', pairing: 'RESEEDED' },
    { slotKind: 'FINAL', pairing: 'RESEEDED', isNeutralSite: true },
  ], { isTestData: false });
  const eventSlots = await prisma.sportEventSlot.findMany({
    where: { id: { in: eventSlotIds } },
    select: { id: true, seasonSlot: { select: { id: true, sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, definition: { select: { slotKind: true, sportLeagueCompetitionId: true } } } } },
  });
  const seasonSlotOf = new Map(eventSlots.map((eventSlot) => [eventSlot.id, eventSlot.seasonSlot]));
  const slots = eventSlotIds.map((eventSlotId) => {
    const slot = seasonSlotOf.get(eventSlotId);
    if (slot === undefined) throw new Error('fixture: a round without its Season slot');
    return slot;
  });
  await new PrismaSportEventRoundRepository(getAppPrisma()).createMany(slots.map((slot, index) => ({ sportEventId: event.id, seasonSlotId: slot.id, roundNumber: index + 1, scheduledDate: KICKOFF })));
  const [wildCard, divisional, conferenceRound] = slots;
  const competitionId = wildCard.definition.sportLeagueCompetitionId;

  // The groups seed the whole league's teams, as the seats' groups need no conference to read the bracket.
  const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId: sportLeague.id, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
  const groupOf = new Map<Conference, string>();
  for (const [index, code] of CONFERENCES.entries()) {
    // poolmaster-allow-query-in-loop: two test fixture seed groups
    const seedGroup = await prisma.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, code, name: code, description: `The ${code}'s seeds.`, orderIndex: index + 1, namedPerSeason: false },
    });
    groupOf.set(code, seedGroup.id);
  }
  const group = (code: Conference) => groupOf.get(code) ?? '';
  if (matchGroups) {
    await prisma.sportLeagueCompetitionSlotMatchSeedGroup.createMany({
      data: [
        { slot: divisional, matchNumber: 1, code: 'AFC' as const }, { slot: divisional, matchNumber: 2, code: 'AFC' as const },
        { slot: divisional, matchNumber: 3, code: 'NFC' as const }, { slot: divisional, matchNumber: 4, code: 'NFC' as const },
        { slot: conferenceRound, matchNumber: 1, code: 'AFC' as const }, { slot: conferenceRound, matchNumber: 2, code: 'NFC' as const },
      ].map((row) => ({ sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: row.slot.sportLeagueCompetitionSlotId, matchNumber: row.matchNumber, seedGroupId: group(row.code) })),
    });
  }

  // Seeds 2 v 7, 3 v 6, 4 v 5 in each conference, the better seed on side 1; the 1 seed on no match.
  const startOf = (code: Conference, seed: number) => {
    if (seed === 1) return { slot: divisional, matchNumber: null, startingSideNumber: null };
    const pairIndex = [[2, 7], [3, 6], [4, 5]].findIndex((pair) => pair.includes(seed));
    return { slot: wildCard, matchNumber: (code === 'AFC' ? 1 : 4) + pairIndex, startingSideNumber: seed <= 4 ? 1 : 2 };
  };
  const team = (code: Conference, seed: number) => `${externalId}-${code}-${String(seed)}`;
  const row = new Map<string, string>();
  for (const code of CONFERENCES) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7]) {
      const start = startOf(code, seed);
      // poolmaster-allow-query-in-loop: fourteen test fixture seats
      const definitionSeat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
        data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: start.slot.sportLeagueCompetitionSlotId, seedGroupId: group(code), seed, matchNumber: start.matchNumber, startingSideNumber: start.startingSideNumber },
      });
      // poolmaster-allow-query-in-loop: fourteen test fixture teams
      const participant = await prisma.participant.create({ data: { sportLeagueId: sportLeague.id, name: `${code} ${String(seed)} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM' } });
      // poolmaster-allow-query-in-loop: fourteen test fixture teams
      await prisma.participantProviderMapping.create({ data: { participantId: participant.id, sportLeagueId: participant.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: team(code, seed) } });
      // poolmaster-allow-query-in-loop: fourteen test fixture teams
      const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: sportLeague.id, sportLeagueSeasonId, participantId: participant.id, conferenceId: conference.id } });
      // poolmaster-allow-query-in-loop: fourteen test fixture seats
      await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
        data: {
          sportLeagueId: sportLeague.id, sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: start.slot.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: start.slot.id, sportLeagueSeasonId,
          sportLeagueSeasonCompetitionId: start.slot.sportLeagueSeasonCompetitionId, isTestData: start.slot.isTestData,
          definitionSeatId: definitionSeat.id, seedGroupId: group(code), seed, matchNumber: start.matchNumber, startingSideNumber: start.startingSideNumber, seasonTeamId: seasonTeam.id,
        },
      });
      // poolmaster-allow-query-in-loop: fourteen test fixture field rows
      row.set(`${code}-${String(seed)}`, (await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } })).id);
    }
  }
  const rowOf = (code: Conference, seed: number) => row.get(`${code}-${String(seed)}`) ?? '';
  const wildCardGames: ProviderScheduledGame[] = CONFERENCES.flatMap((code) => [[2, 7], [3, 6], [4, 5]].map(([home, away]) => ({
    games: [{ providerGameId: `${code}-${String(home)}`, gameNumber: 1 }], homeTeamExternalId: team(code, home), awayTeamExternalId: team(code, away), scheduledAt: KICKOFF,
  })));
  // Read again, with the slots it plays and their match format.
  const loaded = await new PrismaSportEventRepository(getAppPrisma()).findById(event.id);
  if (loaded === null) throw new Error('fixture: the event is gone');
  return { event: loaded, externalId, rowOf, wildCardGames };
}

/** Plays a match of a round: its winner's side WON and the other LOST, the match and its Game final. */
async function play(sportEventId: string, roundNumber: number, matchNumber: number, winnerRowId: string) {
  const prisma = getPrisma();
  const match = await prisma.sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId, sportEventRound: { roundNumber }, matchNumber }, select: { id: true, sides: { select: { sideNumber: true, sportEventParticipantId: true } } } });
  const winner = match.sides.find((side) => side.sportEventParticipantId === winnerRowId)?.sideNumber;
  if (winner === undefined) throw new Error(`fixture: ${winnerRowId} plays no side of round ${String(roundNumber)} match ${String(matchNumber)}`);
  await prisma.sportEventRoundMatch.update({ where: { id: match.id }, data: { status: 'COMPLETED' } });
  await prisma.sportEventRoundMatchGame.updateMany({ where: { sportEventRoundMatchId: match.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
  await prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: match.id, sideNumber: winner }, data: { outcome: 'WON' } });
  await prisma.sportEventRoundMatchSide.updateMany({ where: { sportEventRoundMatchId: match.id, sideNumber: { not: winner } }, data: { outcome: 'LOST' } });
}

/** AFC: the 7 upsets the 2, the 3 and the 5 win; NFC: the better seed wins every game. */
const WILD_CARD_WINNERS: readonly (readonly [number, Conference, number])[] = [[1, 'AFC', 7], [2, 'AFC', 3], [3, 'AFC', 5], [4, 'NFC', 2], [5, 'NFC', 3], [6, 'NFC', 4]];

/** A matchup with its host on side 2 and the visitor on side 1. */
const pair = (matchNumber: number, host: string, visitor: string) => ({ matchNumber, sides: [{ sideNumber: 1, sportEventParticipantId: visitor }, { sideNumber: 2, sportEventParticipantId: host }] });

describe('a seated NFL playoff whose 1 seeds wait out Wild Card weekend (#2749)', () => {
  it('loads its bracket with each Divisional and Conference Championship match in its conference and the Super Bowl league-wide, and has nothing holding its release', async () => {
    const { event, externalId, wildCardGames } = await nflPlayoff();
    const { providerGames, bracket } = integrationSportEventServices();

    await expect(providerGames.afterFieldLoad({ sportEventId: event.id, providerId: SYNCED_PROVIDER_ID, externalId, games: wildCardGames }))
      .resolves.toEqual({ outcome: 'LOADED', sportEventId: event.id, matchCount: 13 });

    const groups = await getPrisma().sportEventRoundMatch.findMany({
      where: { sportEventId: event.id },
      orderBy: [{ sportEventRound: { roundNumber: 'asc' } }, { matchNumber: 'asc' }],
      select: { sportEventRound: { select: { roundNumber: true } }, seedGroup: { select: { code: true } } },
    });
    expect(groups.map((match) => [match.sportEventRound.roundNumber, match.seedGroup?.code ?? null])).toEqual([
      [1, 'AFC'], [1, 'AFC'], [1, 'AFC'], [1, 'NFC'], [1, 'NFC'], [1, 'NFC'],
      [2, 'AFC'], [2, 'AFC'], [2, 'NFC'], [2, 'NFC'],
      [3, 'AFC'], [3, 'NFC'],
      [4, null],
    ]);
    await expect(bracket.releaseBlockers(event)).resolves.toEqual([]);
  });

  it('pairs the Divisional round across conferences without the match seed group rows, as nothing then says which conference plays a match', async () => {
    const { event, externalId, rowOf, wildCardGames } = await nflPlayoff({ matchGroups: false });
    const { providerGames, bracket } = integrationSportEventServices();
    await providerGames.afterFieldLoad({ sportEventId: event.id, providerId: SYNCED_PROVIDER_ID, externalId, games: wildCardGames });
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    for (const [matchNumber, code, seed] of WILD_CARD_WINNERS) {
      // poolmaster-allow-query-in-loop: six test fixture results
      await play(event.id, 1, matchNumber, rowOf(code, seed));
    }

    // Every match league-wide, best seed with worst across the league: the two 1 seeds host the
    // AFC's 7 and 5, whichever 1 seed takes which, so the NFC's 1 seed hosts an AFC team.
    const proposal = await bracket.proposeRoundMatchups(event.id, 2);
    const nfcOneHosts = proposal.find((matchup) => matchup.sides.some((side) => side.sideNumber === 2 && side.sportEventParticipantId === rowOf('NFC', 1)));
    expect([pair(1, rowOf('NFC', 1), rowOf('AFC', 7)), pair(2, rowOf('NFC', 1), rowOf('AFC', 5))]).toContainEqual(nfcOneHosts);
  });

  it('proposes the Divisional round within each conference once Wild Card weekend is played, and saves that proposal', async () => {
    const { event, externalId, rowOf, wildCardGames } = await nflPlayoff();
    const { providerGames, bracket } = integrationSportEventServices();
    await providerGames.afterFieldLoad({ sportEventId: event.id, providerId: SYNCED_PROVIDER_ID, externalId, games: wildCardGames });
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.SCHEDULED } });
    for (const [matchNumber, code, seed] of WILD_CARD_WINNERS) {
      // poolmaster-allow-query-in-loop: six test fixture results
      await play(event.id, 1, matchNumber, rowOf(code, seed));
    }

    const proposal = await bracket.proposeRoundMatchups(event.id, 2);
    expect(proposal).toEqual([
      pair(1, rowOf('AFC', 1), rowOf('AFC', 7)),
      pair(2, rowOf('AFC', 3), rowOf('AFC', 5)),
      pair(3, rowOf('NFC', 1), rowOf('NFC', 4)),
      pair(4, rowOf('NFC', 2), rowOf('NFC', 3)),
    ]);

    const saved = await bracket.setRoundMatchups(event.id, 2, proposal);
    const divisional = saved.filter((match) => match.roundNumber === 2).map((match) => [match.matchNumber, match.sides.map((side) => side.sportEventParticipantId)]);
    expect(divisional).toEqual(proposal.map((matchup) => [matchup.matchNumber, matchup.sides.map((side) => side.sportEventParticipantId)]));
    // Set, the 1 seeds hold their sides and are counted once: the same proposal again.
    await expect(bracket.proposeRoundMatchups(event.id, 2)).resolves.toEqual(proposal);
  });

  it('reads the release check and the proposal\'s seats and match groups in the same statements whether the rows are there or not', async () => {
    const withRows = await nflPlayoff();
    const withoutRows = await nflPlayoff({ matchGroups: false });
    const { providerGames, bracket } = integrationSportEventServices();
    for (const fixture of [withRows, withoutRows]) {
      // poolmaster-allow-query-in-loop: two test fixture bracket loads
      await providerGames.afterFieldLoad({ sportEventId: fixture.event.id, providerId: SYNCED_PROVIDER_ID, externalId: fixture.externalId, games: fixture.wildCardGames });
    }

    const counted = async (fixture: typeof withRows) => (await recordStatements(() => bracket.releaseBlockers(fixture.event))).statements.length;
    const [withCount, withoutCount] = [await counted(withRows), await counted(withoutRows)];
    expect(withCount).toBe(withoutCount);
    expect(withCount).toBe(PINNED_RELEASE_CHECK_STATEMENTS);
  });
});

describe('a bracket pick\'em on a seated NFL playoff whose 1 seeds wait out Wild Card weekend (#2749)', () => {
  function contestReader() {
    const prisma = getAppPrisma();
    return createContestSportEventReader({
      sportEvents: new PrismaSportEventRepository(prisma),
      field: new PrismaSportEventParticipantRepository(prisma),
      tiers: new PrismaSportEventSlotTierRepository(prisma),
      valuations: new PrismaSportEventSlotParticipantValuationRepository(prisma),
      playerSets: new PrismaPlayerTierSetRepository(prisma),
      matches: new PrismaSportEventRoundMatchRepository(prisma),
      rounds: new PrismaSportEventRoundRepository(prisma),
      seats: new PrismaBracketSeatRepository(prisma),
    });
  }

  it('can be filled in as a bracket and scored by knockout round points, the 1 seeds entering the Divisional round from their seats', async () => {
    const { event, externalId, wildCardGames } = await nflPlayoff();
    await integrationSportEventServices().providerGames.afterFieldLoad({ sportEventId: event.id, providerId: SYNCED_PROVIDER_ID, externalId, games: wildCardGames });
    const reader = contestReader();

    await expect(reader.findBracketProblem(event.id)).resolves.toBeNull();
    await expect(reader.findKnockoutProblem(event.id)).resolves.toBeNull();
  });
});
