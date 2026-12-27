/**
 * #1248 — the sport catalog's list reads cost the same SQL statements for 2 rows as for 20: the
 * sport leagues, one sport league with its affiliations, the events and one event's field, rounds,
 * tiers and bracket, and the matchups proposed for a reseeded bracket round. The sports, a list
 * the platform fixes, cost the same pinned count.
 *
 * Each case seeds sport leagues of its own beside the reference data the migrations seed, which
 * the list also shows. `rules/testing-rules.md` §9B *Query Scaling Tests* says when a route
 * needs one.
 */
import { randomUUID } from 'crypto';
import { AdminOverrideFact, AdminOverrideKind, ProviderCode, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import {
  SportLeagueParticipantListResponseSchema,
  SportEventBracketResponseSchema,
  SportEventListResponseSchema,
  SportEventsAtProviderIdResponseSchema,
  SportEventResponseSchema,
  SportEventRoundListResponseSchema,
  SportEventRoundMatchupsResponseSchema,
  SportEventSlotTiebreakersResponseSchema,
  SportEventParticipantListResponseSchema,
  SportEventTierListResponseSchema,
  SportLeagueListResponseSchema,
  SportListResponseSchema,
  SportLeagueResponseSchema,
  SquaresGameChoicesResponseSchema,
} from '@poolmaster/shared/dto';
import {
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
} from '../helpers';
import { DAY, get, okBody, seedEventWithField, seedFootballWeek, seedTiers } from '../list-route-seeds';
import { expectConstantQueries, expectFixedQueries, expectSameStatementCount } from '../query-scaling';
import { zSportEventTiersReplacePreviewResponse } from '@poolmaster/contract/sdk/schemas';
import { recordStatements, statementCounts } from '../statement-log';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportRowKeys } from '../../support/sport-rows';
import { createEventOnRoundSlots, fixtureSeasonId, mapEventToProvider } from '../../support/event-edition';
import { sportPlay } from '../../support/sport-play';
import { createMatchRow } from '../../support/match-rows';
import { HOME_SIDE } from '../../support/match-sides';
import { defineTiersByHand, tierSetSlot } from '../../support/event-tier-sets';
import { createEventRounds, createSlottedEvent } from '../../support/slotted-events';

// No mocks.

// The public reads keep what they computed for a TTL; at 0 each read is its own, so the second
// run counts its read instead of being served the first run's.
const publicReadCacheTtl = process.env['PUBLIC_READ_CACHE_TTL_MS'];
beforeAll(async () => {
  process.env['PUBLIC_READ_CACHE_TTL_MS'] = '0';
  await setupIntegrationTests();
});
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
  if (publicReadCacheTtl === undefined) delete process.env['PUBLIC_READ_CACHE_TTL_MS'];
  else process.env['PUBLIC_READ_CACHE_TTL_MS'] = publicReadCacheTtl;
});
beforeEach(() => cleanupTestData());

async function golf() {
  return getPrisma().sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
}

/** A golf sport league of its own, with `participants` golfers of its own, ranked, and one event. */
async function seedSportLeague(participants: number) {
  const prisma = getPrisma();
  const sport = await golf();
  const suffix = randomUUID().slice(0, 8);
  const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Scaling Catalog Tour ${suffix}` } });
  await createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, new Date().getUTCFullYear()), name: `Scaling Catalog Open ${suffix}`, isTestData: true, slots: [{ startsAt: new Date(Date.now() + 30 * DAY) }] });
  for (let index = 0; index < participants; index += 1) {
    await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: sportLeague.id, ranking: index + 1, name: `League Golfer ${suffix} ${String(index)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
    });
  }
  return sportLeague;
}

/** A root admin, and `sportLeagues` golf sport leagues of their own, each with a golfer and an event. */
async function seedSportLeagues(sportLeagues: number) {
  for (let index = 0; index < sportLeagues; index += 1) {
    await seedSportLeague(1);
  }
  return createTestUser({ isRootAdmin: true });
}

/**
 * A root admin, and a golf sport league of its own with `events` upcoming events, each in a series
 * of its own with a field of two and a tier, so the per-event field and tier counts scale too.
 */
async function seedSportLeagueEvents(events: number) {
  const prisma = getPrisma();
  const sportLeague = await seedSportLeague(0);
  for (let index = 0; index < events; index += 1) {
    const startDate = new Date(Date.now() + (31 + index) * DAY);
    const event = await createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, startDate.getUTCFullYear()), name: `${sportLeague.name} Event ${String(index)}`, isTestData: true, slots: [{ startsAt: startDate }] });
    const field = [];
    for (let golfer = 0; golfer < 2; golfer += 1) {
      const participant = await prisma.sportLeagueParticipant.create({
        data: { sportLeagueId: sportLeague.id, name: `Event Golfer ${randomUUID().slice(0, 8)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
      });
      field.push(await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } }));
    }
    await seedTiers(event.id, field, 1);
  }
  // Each event covers its slot, the league's own event included, so the list reads every event's slots
  // (#2004); an event given tiers covers the slot its tier set is on (#2044).
  return { sportLeague, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/** A root admin, and a golf event with `rounds` scheduled rounds a day apart. */
async function seedEventRounds(rounds: number) {
  const prisma = getPrisma();
  const { event } = await seedEventWithField(2);
  await createEventRounds(prisma, event.id, rounds);
  return { event, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

/**
 * A released bracket of a sport league that reseeds, with `matchups` matches to place in round 2:
 * round 1's 2 x `matchups` games are played, each won by its home team and linking nowhere, so
 * round 2 is placed by seed; round 3 is the final. Every team has a seed.
 */
async function seedReseededRound(matchups: number) {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const sportLeague = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Scaling Reseed League ${suffix}` },
  });
  const startDate = new Date(Date.now() + 7 * DAY);
  // Round 1's slot pairs its winners by reseeding, so round 2's games are placed by seed (#2006, #1926).
  const { event } = await createEventOnRoundSlots(prisma, {
    sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, startDate.getUTCFullYear()), name: `Scaling Reseed Playoffs ${suffix}`, status: SportEventStatus.SCHEDULED,
  }, [
    { slotKind: 'QUARTERFINAL', pairing: 'RESEEDED', startsAt: startDate },
    { slotKind: 'SEMIFINAL', startsAt: new Date(startDate.getTime() + 7 * DAY) },
    { slotKind: 'FINAL', startsAt: new Date(startDate.getTime() + 14 * DAY) },
  ]);
  const rounds = await prisma.sportEventRound.findMany({ where: { sportEventId: event.id }, orderBy: { roundNumber: 'asc' } });
  const [wildCard, divisional, final] = rounds as [typeof rounds[number], typeof rounds[number], typeof rounds[number]];
  const firstRoundGames = matchups * 2;
  let matchNumber = 0;
  for (let game = 0; game < firstRoundGames; game += 1) {
    const team = async (seedNumber: number) => {
      const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: sportLeague.id, name: `Seed ${String(seedNumber)} ${suffix}`, participantType: 'TEAM' } });
      return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, seedNumber } });
    };
    // The better seeds host and win: game N is seed N + 1 against seed 2 x games - N.
    const [home, away] = await Promise.all([team(game + 1), team(firstRoundGames * 2 - game)]);
    matchNumber += 1;
    await createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: wildCard.id, sportEventSlotId: wildCard.sportEventSlotId, matchNumber, isNeutralSite: false,
      teams: [away.id, home.id], result: { winnerSideNumber: HOME_SIDE, scores: [17, 20] },
    });
  }
  for (let game = 0; game < matchups; game += 1) {
    matchNumber += 1;
    await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: divisional.id, sportEventSlotId: divisional.sportEventSlotId, matchNumber, teams: [null, null], isNeutralSite: false });
  }
  await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: final.id, sportEventSlotId: final.sportEventSlotId, matchNumber: matchNumber + 1, teams: [null, null], isNeutralSite: true });
  return { event, rootAdmin: await createTestUser({ isRootAdmin: true }) };
}

describe('sport catalog reads cost the same statements for 2 rows as for 20', () => {
  it('GET the sport leagues: the same statements for 2 sport leagues of their own as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/',
      seed: seedSportLeagues,
      call: (rootAdmin) => get(`/api/v1/sport-leagues/?sport=${Sport.GOLF}`, rootAdmin),
      rowsShown: (response) => okBody(response, SportLeagueListResponseSchema).sportLeagues.length,
    });
  });

  it('GET a sport league: the same statements for 2 of its golfers as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}',
      seed: async (participants) => ({ sportLeague: await seedSportLeague(participants), rootAdmin: await createTestUser({ isRootAdmin: true }) }),
      call: ({ sportLeague, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeague.id}`, rootAdmin),
      rowsShown: (response) => okBody(response, SportLeagueResponseSchema).sportLeague.participantCount,
    });
  });

  it("GET a sport league's participants: the same statements for 2 of its golfers as for 20 (#1853)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/sport-leagues/{sportLeagueId}/participants',
      seed: async (participants) => ({ sportLeague: await seedSportLeague(participants), rootAdmin: await createTestUser({ isRootAdmin: true }) }),
      call: ({ sportLeague, rootAdmin }) => get(`/api/v1/sport-leagues/${sportLeague.id}/participants`, rootAdmin),
      rowsShown: (response) => okBody(response, SportLeagueParticipantListResponseSchema).participants.length,
    });
  });

  it("GET a reseeded round's proposed matchups: the same statements for 2 matchups as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/bracket/rounds/{roundNumber}/reseed',
      seed: seedReseededRound,
      call: ({ event, rootAdmin }) => get(`/api/v1/events/${event.id}/bracket/rounds/2/reseed`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventRoundMatchupsResponseSchema).matches.length,
    });
  });

  it('GET the sports: one row per sport the platform runs, read in one query', async () => {
    const viewer = await createTestUser();
    await expectFixedQueries({
      route: 'GET /api/v1/sports/',
      fixedBy: 'the sports the platform runs',
      call: () => get('/api/v1/sports/', viewer),
      rowsShown: (response) => okBody(response, SportListResponseSchema).sports.length,
      statements: 1,
    });
  });

  it("GET a sport's events for a root admin: the same statements for 2 of a league's events as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/',
      seed: seedSportLeagueEvents,
      // The sport's list holds other tests' events too: only the seeded league's are counted.
      call: async ({ sportLeague, rootAdmin }) => ({ response: await get(`/api/v1/events/?sport=${Sport.GOLF}`, rootAdmin), sportLeagueId: sportLeague.id }),
      rowsShown: ({ response, sportLeagueId }) => {
        const events = okBody(response, SportEventListResponseSchema).events.filter((event) => event.sportLeagueId === sportLeagueId);
        // Every event lists the slot it covers, so a read that skipped one would show here.
        for (const event of events) expect(event.slots).toHaveLength(1);
        return events.length;
      },
    });
  });

  it("GET a sport league's events a provider names by one id: the same statements for 2 events as for 20 (#3974)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/at-provider-id',
      seed: async (events) => {
        const { sportLeague, rootAdmin } = await seedSportLeagueEvents(events);
        // One id can name several events, one per competition its games reach (#2154): here every one.
        const rows = await getPrisma().sportEvent.findMany({ where: { sportLeagueSeason: { sportLeagueId: sportLeague.id } }, select: { id: true } });
        for (const { id } of rows) await mapEventToProvider(getPrisma(), id, { providerCode: ProviderCode.BALLDONTLIE, externalId: 'scaling-provider-id' });
        return { sportLeague, rootAdmin };
      },
      call: ({ sportLeague, rootAdmin }) => get(`/api/v1/events/at-provider-id?sportLeagueId=${sportLeague.id}&providerCode=${ProviderCode.BALLDONTLIE}&externalId=scaling-provider-id`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventsAtProviderIdResponseSchema).events.length,
    });
  });

  // #1198, #3974 — no list shows a root admin's readiness counts, each a grouped read of the
  // events' whole fields: a root admin's list is a member's, with drafts and switched-off leagues.
  it("a root admin's event list reads no per-event readiness counts: the same statements as a member's", async () => {
    const { sportLeague, rootAdmin } = await seedSportLeagueEvents(3);
    const member = await createTestUser();
    const asRootAdmin = await recordStatements(() => get(`/api/v1/events/?sport=${Sport.GOLF}`, rootAdmin));
    const asMember = await recordStatements(() => get(`/api/v1/events/?sport=${Sport.GOLF}`, member));
    const ours = (response: Parameters<typeof okBody>[0]) => okBody(response, SportEventListResponseSchema).events.filter((event) => event.sportLeagueId === sportLeague.id).length;
    expect([ours(asRootAdmin.result), ours(asMember.result)]).toEqual([4, 4]);
    expect(asRootAdmin.statements.length).toBe(asMember.statements.length);
  });

  it("GET a sport's events: the same statements for 2 events coming up but not yet open as for 20 (#3458)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/',
      seed: async (drafts) => {
        const prisma = getPrisma();
        // A league of drafts only, so the sport's released list stays the same between the two reads.
        const sport = await golf();
        const sportLeague = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Scaling Upcoming Tour ${randomUUID().slice(0, 8)}` } });
        for (let index = 0; index < drafts; index += 1) {
          const startDate = new Date(Date.now() + (40 + index) * DAY);
          await createSlottedEvent(prisma, { sportLeagueId: sportLeague.id, sportLeagueSeasonId: await fixtureSeasonId(prisma, sportLeague.id, startDate.getUTCFullYear()), name: `${sportLeague.name} Draft ${String(index)}`, status: SportEventStatus.DRAFT, slots: [{ startsAt: startDate }] });
        }
        return { sportLeague, member: await createTestUser() };
      },
      call: ({ member }) => get(`/api/v1/events/?sport=${Sport.GOLF}`, member),
      rowsShown: (response) => okBody(response, SportEventListResponseSchema).upcoming.filter((event) => event.name?.includes(' Draft ') === true).length,
    });
  });

  it("GET a sport's events: each event with its slot costs a fixed set of statements, its slot definitions in one read and its Season slots in two", async () => {
    const { sportLeague, rootAdmin } = await seedSportLeagueEvents(0);
    const { result, statements } = await recordStatements(() => get(`/api/v1/events/?sport=${Sport.GOLF}`, rootAdmin));
    expect(okBody(result, SportEventListResponseSchema).events.filter((each) => each.sportLeagueId === sportLeague.id).map((each) => each.slots.length)).toEqual([1]);
    // The listed slots are read once (#2004), joined to their definitions and places so they come
    // in the one play order (#2971); the event read joins the slot definitions it covers (#2010)
    // into its own statement (#3290); the second Season-slot read is the events' tier slots, in
    // play order with their status, for tiers and prices (#2044). No contest count is read: that is
    // a root admin's readiness count of one event (getEvent), which no list shows (#3974).
    expect(statementCounts(statements).filter(([statement]) => statement.includes('sport_league_season_competition_slots') || statement.includes('sport_league_competition_slots'))).toEqual([
      ['SELECT sport_league_competition_slots', 1],
      ['SELECT sport_league_season_competition_slots', 2],
    ]);
  });

  it('GET an event: the same statements for a field of 2 as for 20', async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}',
      seed: async (golfers) => ({ ...(await seedEventWithField(golfers)), rootAdmin: await createTestUser({ isRootAdmin: true }) }),
      call: ({ event, rootAdmin }) => get(`/api/v1/events/${event.id}`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventResponseSchema).event.participantCount,
    });
  });

  it("GET an event's rounds: the same statements for 2 rounds as for 20", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/rounds',
      seed: seedEventRounds,
      call: ({ event, rootAdmin }) => get(`/api/v1/events/${event.id}/rounds`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventRoundListResponseSchema).rounds.length,
    });
  });

  it("GET a slot's tiers: the same statements for 2 tiers as for 20 (#2044)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/slots/{seasonSlotId}/tiers',
      seed: async (tiers) => {
        const { event, field } = await seedEventWithField(tiers);
        await seedTiers(event.id, field, tiers);
        const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
        return { event, seasonSlotId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
      },
      call: ({ event, seasonSlotId, rootAdmin }) => get(`/api/v1/events/${event.id}/slots/${seasonSlotId}/tiers`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventTierListResponseSchema).tiers.length,
    });
  });

  it("POST a slot's tier auto-assign: the same statements for a head-to-head field of 4 teams as for 40, answering the field without reading a game's result (#3985)", async () => {
    const seed = async (games: number) => {
      const { event } = await seedFootballWeek({ games, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.DRAFT });
      const field = await getPrisma().sportEventParticipant.findMany({ where: { sportEventId: event.id }, orderBy: { id: 'asc' } });
      await getPrisma().$transaction(field.map((row, index) => getPrisma().sportEventParticipant.update({ where: { id: row.id }, data: { seedNumber: index + 1 } })));
      await defineTiersByHand(getPrisma(), await tierSetSlot(getPrisma(), event.id), [{ tierKey: 'T1', tierNumber: 1 }, { tierKey: 'T2', tierNumber: 2 }]);
      const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      return { event, seasonSlotId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
    };
    const autoAssign = async ({ event, seasonSlotId, rootAdmin }: Awaited<ReturnType<typeof seed>>) => getApp().inject({
      method: 'POST', url: `/api/v1/events/${event.id}/slots/${seasonSlotId}/tiers/auto-assign`, headers: rootAdmin.headers, payload: {},
    });

    await expectSameStatementCount({ seed, call: autoAssign, rowsShown: (response) => okBody(response, SportEventParticipantListResponseSchema).participants.filter((row) => row.valuation?.sportEventTierId).length });
    const event = await seed(2);
    const { result: response, statements } = await recordStatements(() => autoAssign(event));

    expect(response.statusCode).toBe(200);
    expect(statementCounts(statements).filter(([statement]) => statement.includes('sport_event_round_match_game'))).toEqual([]);
  });

  it("GET a slot's tier list preview: the same statements for 2 hand placements in a dropped tier as for 20 (#3287)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/slots/{seasonSlotId}/tiers/replace-preview',
      seed: async (placements) => {
        // Every golfer placed by hand, half of them in T2, the tier the preview drops.
        const { event, field } = await seedEventWithField(placements * 2);
        await seedTiers(event.id, field, 2);
        const valuations = await getPrisma().sportEventSlotParticipantValuation.findMany({ where: { sportEventId: event.id }, select: { id: true } });
        await getPrisma().adminOverride.createMany({ data: valuations.map(({ id }) => ({ fact: AdminOverrideFact.SLOT_VALUATION_TIER, kind: AdminOverrideKind.CORRECTION, enteredAt: new Date(), note: 'Placed by hand', sportEventSlotParticipantValuationId: id })) });
        const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
        return { event, seasonSlotId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
      },
      call: ({ event, seasonSlotId, rootAdmin }) => get(`/api/v1/events/${event.id}/slots/${seasonSlotId}/tiers/replace-preview?tierKeys=T1`, rootAdmin),
      rowsShown: (response) => okBody(response, zSportEventTiersReplacePreviewResponse).droppedHandPlacements.length,
    });
  });

  it("GET a slot's field: the same statements for 2 players as for 20 (#2044)", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/slots/{seasonSlotId}/participants',
      seed: async (golfers) => {
        const { event } = await seedEventWithField(golfers);
        // The event's one slot, the slot its field is read in.
        await tierSetSlot(getPrisma(), event.id);
        const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
        return { event, seasonSlotId, rootAdmin: await createTestUser({ isRootAdmin: true }) };
      },
      call: ({ event, seasonSlotId, rootAdmin }) => get(`/api/v1/events/${event.id}/slots/${seasonSlotId}/participants`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventParticipantListResponseSchema).participants.length,
    });
  });

  it("GET an event's bracket: the same statements for 2 games as for 20, each match holding its Game and the Game's provider id", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/bracket',
      seed: async (games) => ({
        ...(await seedFootballWeek({ games, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED })),
        rootAdmin: await createTestUser({ isRootAdmin: true }),
      }),
      call: ({ event, rootAdmin }) => get(`/api/v1/events/${event.id}/bracket`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventBracketResponseSchema).matches.length,
    });
  });

  it("GET an event's squares Games: the same statements for 2 games as for 20, each Game still to kick off offered with its match", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/squares-games',
      seed: async (games) => ({
        ...(await seedFootballWeek({ games, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED })),
        rootAdmin: await createTestUser({ isRootAdmin: true }),
      }),
      call: ({ event, rootAdmin }) => get(`/api/v1/events/${event.id}/squares-games`, rootAdmin),
      rowsShown: (response) => okBody(response, SquaresGameChoicesResponseSchema).games.length,
    });
  });

  it("GET an event's slot tiebreaker games: the same statements for 2 games of the slot as for 20, each Game with its match's kickoff", async () => {
    await expectConstantQueries({
      route: 'GET /api/v1/events/{eventId}/slots/tiebreakers',
      seed: async (games) => ({
        ...(await seedFootballWeek({ games, startDate: new Date(Date.now() + 7 * DAY), status: SportEventStatus.SCHEDULED })),
        rootAdmin: await createTestUser({ isRootAdmin: true }),
      }),
      call: ({ event, rootAdmin }) => get(`/api/v1/events/${event.id}/slots/tiebreakers`, rootAdmin),
      rowsShown: (response) => okBody(response, SportEventSlotTiebreakersResponseSchema).slots.flatMap((slot) => slot.games).filter((game) => game.choosable).length,
    });
  });
});
