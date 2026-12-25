import { testDomainEvents } from '../../support/domain-events';
import { appClientOver } from '../../support/adapters-over';
import { FEED_SOURCE, ADMIN_FIELD_FACTS } from '../../support/fed-facts';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, GameSideStatus, SportEventParticipantStatus, MatchStatus, PeriodKind, Sport, SportEventStatus, gameNumbered, matchParticipantIds, matchSpread } from '@poolmaster/shared/domain';
import type { SportEventParticipantListResponse, SportEventParticipantResponse } from '@poolmaster/shared/dto';
import {
  PrismaFieldGameRepository,
  PrismaSportEventParticipantRepository,
  PrismaSportEventRoundMatchRepository,
  PrismaSportEventRoundRepository,
} from '../../../packages/core-api/src/adapters';
import { countingQueries, RequestQueryUsage, runWithQueryUsage } from '../../../packages/core-api/src/core/request-query-usage';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { createRoundRows } from '../../support/sport-event-rows';
import { enterGolfRound } from '../golf-rounds';
import { createSportEventParticipantService } from '../../../packages/core-api/src/modules/events/wiring';
import { asWriteRoute,
  cleanupTestData,
  createTestUser,
  getApp,
  getAppPrisma,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationEventLifecycle, integrationAdapters, integrationPlayerFieldRows,
  integrationEventFieldCache,
  asRootAdminRequest,
  integrationSyncFindings,
  integrationEventDerivations,
  viaRootAdminWriteRoute,
  viaScoreSyncUnit,
  integrationTiers,
} from '../helpers';
import { recordStatements, statementCounts, statementParams, statementsOn, StatementVerb, type RecordedStatement, expectCountsWithin } from '../statement-log';
import { freshEventEdition } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { forgetKeptFields } from '../../support/kept-reads';
import { createEventFieldCache } from '../../../packages/core-api/src/modules/events/event-field-cache';
import { createStrokePlayResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { ADMIN_SOURCE } from '../../support/fed-facts';
import { calledVia } from '../../support/in-memory-background-jobs';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { linkTestSlot } from '../../support/test-slots';
import { oneEventSlotId } from '../../support/test-slots';
import { createMatchRow } from '../../support/match-rows';
import { tierSetSlot, valueByHand } from '../../support/event-tier-sets';
import { createSlottedEvent, createEventRounds } from '../../support/slotted-events';

// An event's field against real Postgres (#1163): read in one repository call on one connection,
// shared by every contest and pick screen on the event for 30 seconds, and read afresh once an
// admin write to the event answers. A write to one field row answers with that row alone.
// No mocks.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * A golf event two rounds in, with a field of three: Ana (seed 1), Bea (seed 2) and Cal
 * (unseeded). Ana and Bea are affiliated with the event's tour, Cal is invited from elsewhere.
 * Ana is priced and has played both rounds, entered here second round first, and stands first.
 */
async function golfEvent() {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const edition = await freshEventEdition(prisma);
  const { sportLeagueId } = edition;
  const event = await createSlottedEvent(prisma, { ...edition, name: `Field Reads Open ${randomUUID().slice(0, 6)}`, status: SportEventStatus.DRAFT, slots: [{ startsAt: new Date('2026-05-07T12:00:00.000Z') }] });
  const [round1, round2] = await createEventRounds(prisma, event.id, 2);
  const golfer = async (name: string, seedNumber: number | null, affiliated: boolean) => {
    const participant = await prisma.sportLeagueParticipant.create({
      data: {
        // On the event's sport league's roster, or a participant of another league of the sport.
        sportLeagueId: affiliated ? sportLeagueId : await participantLeagueId(prisma, sport.id),
        name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE',
      },
    });
    return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id, seedNumber, ranking: 10 } });
  };
  const cal = await golfer('Cal', null, false);
  const bea = await golfer('Bea', 2, true);
  const ana = await golfer('Ana', 1, true);
  await valueByHand(prisma, await tierSetSlot(prisma, event.id), [{ sportEventParticipantId: ana.id, price: 12 }]);
  // Entered as a root admin's upload enters them, second round first; Ana's standing follows (-6, 138, first).
  for (const [round, strokes] of [[round2, 70], [round1, 68]] as const) {
    await enterGolfRound(event.id, round.roundNumber, [{ participantId: ana.participantId, strokes, scoreToPar: strokes - 72 }]);
  }
  return { event, ana, bea, cal };
}

/** A draft event of `sport` on a fixture tour of its own, with a field of `names`, each a new participant of the sport. */
async function eventWithField(sport: Sport, names: readonly string[]) {
  const prisma = getPrisma();
  const sportRow = await prisma.sport.findUniqueOrThrow({ where: { sport } });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport })), name: `Field Reads ${sport} ${randomUUID().slice(0, 6)}`, status: SportEventStatus.DRAFT, slots: [{ startsAt: new Date('2026-05-07T12:00:00.000Z') }] });
  const field = [];
  for (const name of names) {
    const participant = await prisma.sportLeagueParticipant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sportRow.id), name: `${name} ${randomUUID().slice(0, 6)}`, participantType: 'TEAM', status: 'ACTIVE' },
    });
    field.push(await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: participant.id } }));
  }
  return { event, field };
}

describe('An event\'s field', () => {
  it('is read in one call on the field table, each row with its participant, whether it is in the event league, price, standing and rounds in round order, seeded first', async () => {
    const { event, ana, bea, cal } = await golfEvent();

    const { result: field, statements } = await recordStatements(() => createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents()).listEventParticipants(event.id));

    // The event's own row, then the field and each of its relations in one statement: no read per
    // row, and nothing else. A field row's games are read through the match sides naming it (#2046);
    // a field with no matches reads no further. The event's FIELD matches (a race, a golf round,
    // #2008) are read first by the event, then their side results in one statement.
    expectCountsWithin(statementCounts(statements), [
      // The standing tier and price overrides of the rows' valuations, which say which values a root
      // admin holds by hand (#3287): one statement, under the valuations' read.
      ['SELECT admin_overrides', 1],
      // In the field's query, whether a tiered or budget template lists each of its event's slots,
      // which decides the slot whose set prices the field (#2044).
      ['SELECT contest_config_template_slots', 1],
      ['SELECT sport_league_participants', 1],
      ['SELECT sport_event_participant_standings', 1],
      ['SELECT sport_event_participants', 1],
      // The golfers' rounds: their side results in the rounds' FIELD Games (#2008), with each Game.
      ['SELECT sport_event_round_match_game_side_result_period_scores', 1],
      ['SELECT sport_event_round_match_game_side_results', 1],
      ['SELECT sport_event_round_match_games', 1],
      // Once for the head-to-head matches naming a row, once for the event's FIELD matches.
      ['SELECT sport_event_round_match_sides', 2],
      ['SELECT sport_event_round_matches', 2],
      // The event's rounds, and the event read counting its Round rows by event id (#2008).
      ['SELECT sport_event_rounds', 1],
      // A field row's price is its event's tier-set slot's (#2044).
      ['SELECT sport_event_slot_participant_valuations', 1],
      // The event's slot definitions (#2010), where templates are offered; and in the field's own
      // query, its event's slots in their places in play, one of which prices the field (#2044).
      ['SELECT sport_event_slots', 1],
      ['SELECT sport_events', 2],
      // The event's rounds are played in its slot (#2006): the slot's definition, read in the field's
      // query. The event's read joins its provider ids, slots and their places in play, Season,
      // league, its sync providers and sport into its own statement (#3290, #2042).
      ['SELECT sport_league_competition_slots', 1],
      // The tier-set rule puts the event's slots in the one play order (#2971): each definition's
      // competition and its phase, one read each for the whole field.
      ['SELECT sport_league_competitions', 1],
      ['SELECT sport_league_phases', 1],
      // The field read looks for the event's Season seats, whose seeds a seated field reads (10h.2c.5); it has none.
      ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
      ['SELECT sport_league_season_competition_slots', 1],
    ]);
    expect(field.map((row) => [row.entry.id, row.affiliatedWithSportLeague])).toEqual([[ana.id, true], [bea.id, true], [cal.id, false]]);
    const [anaRow, beaRow] = field;
    expect(anaRow.valuation).toMatchObject({ price: 12 });
    expect(anaRow.standing).toMatchObject({ position: 1, scoreToPar: -6, total: 138 });
    // Each golf round is the golfer's side result in that round's FIELD Game (#2008), in round order.
    expect(anaRow.fieldResults.map(({ roundNumber, result }) => [roundNumber, result.score, result.scoreToPar])).toEqual([[1, 68, -4], [2, 70, -2]]);
    expect(anaRow.matches).toEqual([]);
    expect(beaRow).toMatchObject({ valuation: null, standing: null, fieldResults: [] });
  });

  it('is read once for every contest and pick screen on the event while its versions stand, and again once this task forgets it', async () => {
    const { event } = await golfEvent();
    const contestReads = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents());
    const pickScreenReads = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents());
    const fieldReads = (statements: readonly RecordedStatement[]) => statementsOn(statements, StatementVerb.SELECT, 'sport_event_participants');

    const shared = await recordStatements(async () => {
      await contestReads.listCachedEventParticipants(event.id);
      await pickScreenReads.listCachedEventParticipants(event.id);
    });
    forgetKeptFields();
    const afterForget = await recordStatements(() => pickScreenReads.listCachedEventParticipants(event.id));

    expect(fieldReads(shared.statements)).toHaveLength(1);
    expect(fieldReads(afterForget.statements)).toHaveLength(1);
  });

  it('is read afresh on another task once a score written there moves the event\'s results version, so the field shows what the board shows', async () => {
    const { event, ana } = await golfEvent();
    // Another API task: a cache of its own, which the write below never forgets.
    const otherTask = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), createEventFieldCache(), integrationSyncFindings(), testDomainEvents());
    const anaOf = async () => (await otherTask.listCachedEventParticipants(event.id)).find((row) => row.entry.id === ana.id)?.standing;

    expect(await anaOf()).toMatchObject({ scoreToPar: -6, total: 138 });
    // A root admin's correction of her first round, saved as the score save writes it: the standing
    // is worked out and the event gets a new results version (#3113).
    await calledVia(createStrokePlayResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistRoundUpdatesForSportEvent: viaScoreSyncUnit })
      .updateRoundScore(event.id, 1, ana.id, { strokes: 66, scoreToPar: -6 }, ADMIN_SOURCE);

    expect(await anaOf()).toMatchObject({ scoreToPar: -8, total: 136 });
  });

  it('is read afresh on another task once a root admin there writes a row\'s price by hand, which moves the event\'s field version and no results version (#3688)', async () => {
    const { event, ana } = await golfEvent();
    const prisma = getPrisma();
    const slot = await tierSetSlot(prisma, event.id);
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: slot.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const otherTask = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), createEventFieldCache(), integrationSyncFindings(), testDomainEvents());
    const anaPrice = async () => (await otherTask.listCachedEventParticipants(event.id)).find((row) => row.entry.id === ana.id)?.valuation?.price;
    const versions = () => prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { resultsVersion: true, fieldVersion: true } });

    expect(await anaPrice()).toBe(12);
    const before = await versions();
    await viaRootAdminWriteRoute(() => integrationTiers().writeValuationByHand({ sportEventId: event.id, sportEventParticipantId: ana.id, seasonSlotId: expectDefined(seasonSlotId) }, AdminOverrideFact.SLOT_VALUATION_PRICE, 20));

    expect(await anaPrice()).toBe(20);
    expect(await versions()).toEqual({ resultsVersion: before.resultsVersion, fieldVersion: before.fieldVersion + 1 });
  });

  it('is read afresh on another task once a root admin there saves a row\'s price in the field grid, which moves the event\'s field version (#3688)', async () => {
    const { event, ana } = await golfEvent();
    const admin = await createTestUser({ isRootAdmin: true });
    const otherTask = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), createEventFieldCache(), integrationSyncFindings(), testDomainEvents());
    const anaPrice = async () => (await otherTask.listCachedEventParticipants(event.id)).find((row) => row.entry.id === ana.id)?.valuation?.price;
    const fieldVersion = async () => (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { fieldVersion: true } })).fieldVersion;

    expect(await anaPrice()).toBe(12);
    const before = await fieldVersion();
    const saved = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note: 'The book moved her.', participants: [{ sportEventParticipantId: ana.id, price: 15 }] } });

    expect(saved.statusCode).toBe(200);
    expect(await anaPrice()).toBe(15);
    expect(await fieldVersion()).toBe(before + 1);
  });

  it('is read afresh on another task once a root admin removes a hand price on a row the pricing does not place, which closes the hand value with no price write (#3688)', async () => {
    const { event, ana } = await golfEvent();
    const admin = await createTestUser({ isRootAdmin: true });
    const otherTask = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), createEventFieldCache(), integrationSyncFindings(), testDomainEvents());
    const anaHandPrice = async () => (await otherTask.listCachedEventParticipants(event.id)).find((row) => row.entry.id === ana.id)?.handValues.priceOverrideId;
    const saved = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note: 'The book moved her.', participants: [{ sportEventParticipantId: ana.id, price: 15 }] } });
    expect(saved.statusCode).toBe(200);
    // Out of the field, Ana is placed by no pricing: removing her hand price writes no price.
    const withdrawn = await getApp().inject({ method: 'POST', url: `/api/v1/events/${event.id}/participants/${ana.id}/status`, headers: admin.headers, payload: { toStatus: SportEventParticipantStatus.WITHDRAWN, note: 'She withdrew before the first round.' } });
    expect(withdrawn.statusCode).toBe(200);
    const held = await getPrisma().adminOverride.findFirstOrThrow({ where: { fact: AdminOverrideFact.SLOT_VALUATION_PRICE, status: 'OPEN', valuation: { sportEventParticipantId: ana.id } }, select: { id: true } });

    expect(await anaHandPrice()).toBe(held.id);
    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${held.id}/removal`, headers: admin.headers, payload: {} });

    expect(removed.statusCode).toBe(200);
    expect(await anaHandPrice()).toBeNull();
  });

  it('is read afresh on another task once a participant on it is renamed there, which moves the participant\'s version and no event\'s (#3688)', async () => {
    const { event, ana } = await golfEvent();
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const otherTask = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), createEventFieldCache(), integrationSyncFindings(), testDomainEvents());
    const anaName = async () => (await otherTask.listCachedEventParticipants(event.id)).find((row) => row.entry.id === ana.id)?.participant.name;
    const eventVersions = () => prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { resultsVersion: true, fieldVersion: true } });

    const named = await anaName();
    const before = await eventVersions();
    const renamed = await getApp().inject({ method: 'PATCH', url: `/api/v1/participants/${ana.participantId}`, headers: admin.headers, payload: { name: 'Ana Renamed' } });

    expect(renamed.statusCode).toBe(200);
    expect(named).not.toBe('Ana Renamed');
    expect(await anaName()).toBe('Ana Renamed');
    expect(await eventVersions()).toEqual(before);
  });

  it('keeps a new key when one row leaves the field and another participant\'s version rises by the same amount, since the leaving row moves the results version (#3688)', async () => {
    const { event, bea, cal } = await golfEvent();
    const prisma = getPrisma();
    const key = () => integrationAdapters().sportEvents.findFieldKey(event.id);
    const before = expectDefined(await key());
    const beaVersion = (await prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: bea.participantId }, select: { version: true } })).version;
    const calVersion = (await prisma.sportLeagueParticipant.findUniqueOrThrow({ where: { id: cal.participantId }, select: { version: true } })).version;

    // Bea leaves through the field's writer; Cal's own version rises by Bea's, so their sum is what it was.
    await viaRootAdminWriteRoute(() => createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents()).removeParticipant(event.id, bea.id));
    await prisma.sportLeagueParticipant.update({ where: { id: cal.participantId }, data: { version: calVersion + beaVersion } });
    const after = expectDefined(await key());

    expect(after.participantVersions).toBe(before.participantVersions);
    expect(after.resultsVersion).toBeGreaterThan(before.resultsVersion);
  });

  it('keys a poll on one statement whatever the field\'s size: the same one for a field of 2 and of 20, adding the participants\' versions (#3688)', async () => {
    const keyStatements = async (size: number) => {
      const { event, field } = await eventWithField(Sport.GOLF, Array.from({ length: size }, (_, index) => `Golfer ${index + 1}`));
      await getPrisma().sportLeagueParticipant.update({ where: { id: field[0].participantId }, data: { version: 3 } });
      const { result, statements } = await recordStatements(() => integrationAdapters().sportEvents.findFieldKey(event.id));
      return { key: result, statements: statementCounts(statements) };
    };

    const small = await keyStatements(2);
    const large = await keyStatements(20);

    expect(small.statements).toEqual([['SELECT sport_events', 1]]);
    expect(large.statements).toEqual(small.statements);
    expect(small.key).toMatchObject({ participantVersions: 3 });
    expect(large.key).toMatchObject({ participantVersions: 3 });
  });

  it('is read afresh as soon as an admin write to the event answers, so the next poll shows the change', async () => {
    const { event, bea } = await golfEvent();
    const admin = await createTestUser({ isRootAdmin: true });
    const readField = async () => (await getApp().inject({
      method: 'GET',
      url: `/api/v1/events/${event.id}/participants`,
      headers: admin.headers,
    })).json<SportEventParticipantListResponse>().participants;

    await readField();
    const saved = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/participants`,
      headers: admin.headers,
      payload: { note: 'The book posted her odds.', participants: [{ sportEventParticipantId: bea.id, oddsToWin: 30 }] },
    });
    const polled = await readField();

    expect(saved.statusCode).toBe(200);
    expect(polled.find((row) => row.id === bea.id)?.oddsToWin).toBe(30);
  });

  it('is read afresh once a participant on it is renamed, or the event\'s sport league re-ranks one, so the next poll shows it', async () => {
    const { event, ana, bea } = await golfEvent();
    const { sportLeagueId } = event;
    const admin = await createTestUser({ isRootAdmin: true });
    const readField = async () => (await getApp().inject({
      method: 'GET',
      url: `/api/v1/events/${event.id}/participants`,
      headers: admin.headers,
    })).json<SportEventParticipantListResponse>().participants;

    await readField();
    const renamed = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/participants/${ana.participantId}`,
      headers: admin.headers,
      payload: { name: 'Ana Renamed' },
    });
    const afterRename = await readField();
    const ranked = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/sport-leagues/${sportLeagueId}/participants/rankings`,
      headers: admin.headers,
      payload: { rankings: [{ participantId: bea.participantId, ranking: 4 }] },
    });
    const afterRanking = await readField();

    expect([renamed.statusCode, ranked.statusCode]).toEqual([200, 200]);
    expect(afterRename.find((row) => row.id === ana.id)?.participant.name).toBe('Ana Renamed');
    expect(afterRanking.find((row) => row.id === bea.id)?.participant.ranking).toBe(4);
  });
});

// The relations of the families golf leaves empty, against real Postgres: what the field read
// gives each row is what the per-table reads it replaced gave (#1163).
describe('An event\'s field, for every scoring family', () => {
  it('gives each team the bracket matches naming it on either side, in match order, as the event\'s match read gives them', async () => {
    const prisma = getPrisma();
    const { event, field: [duke, unc, kansas, baylor] } = await eventWithField(Sport.BASKETBALL, ['Duke', 'UNC', 'Kansas', 'Baylor']);
    // Released, as an event whose games take results is.
    await asRootAdminRequest(() => integrationEventLifecycle().applySportEventStatusTransition({ sportEventId: event.id, toStatus: SportEventStatus.SCHEDULED, actor: { type: 'ROOT_ADMIN' }, release: { autoReleaseCheck: null } }));
    const sportEventSlotId = await oneEventSlotId(prisma, event.id);
    const [round1, round2] = await createEventRounds(prisma, event.id, 2);
    // Duke is on side 1 of match 1 and side 2 of match 2; written match 2 first.
    // Match 1's winner goes to side 2 of match 2, linked as the bracket write links them.
    const match2 = await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round2.id, sportEventSlotId, matchNumber: 2, teams: [null, null], isNeutralSite: true });
    const match1 = await createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: round1.id, sportEventSlotId, matchNumber: 1, teams: [duke.id, unc.id], isNeutralSite: true,
      advancesTo: { matchId: match2.id, sideNumber: 2 },
      result: { winnerSideNumber: 1, scores: [75, 70] },
    });
    const matchRepo = new PrismaSportEventRoundMatchRepository(getAppPrisma());
    await asWriteRoute(() => matchRepo.edit(match1.id, { spread: 3.5 }, new Date()));
    const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match1.id, gameNumber: 1 } });
    await matchRepo.saveGamePeriodScores({ source: FEED_SOURCE,
      sportEventRoundMatchId: match1.id,
      gameId: gameOne.id,
      sides: [
        { sideNumber: 1, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 2, score: 37 }, { kind: PeriodKind.REGULAR, periodNumber: 1, score: 38 }] },
        { sideNumber: 2, periodScores: [{ kind: PeriodKind.REGULAR, periodNumber: 2, score: 40 }, { kind: PeriodKind.REGULAR, periodNumber: 1, score: 30 }] },
      ],
    });
    await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round1.id, sportEventSlotId, matchNumber: 3, teams: [baylor.id, kansas.id], isNeutralSite: true });

    const rows = await createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents()).listEventParticipants(event.id);
    const matches = await matchRepo.findBySportEvent(event.id);

    const dukeRow = rows.find((row) => row.entry.id === duke.id);
    expect(dukeRow?.matches.map((match) => [match.matchNumber, match.roundNumber])).toEqual([[1, 1], [2, 2]]);
    const first = expectDefined(dukeRow?.matches[0]);
    expect(matchSpread(first)).toBe(3.5);
    expect(expectDefined(gameNumbered(first, 1)).sideResults.map((result) => [result.sideNumber, result.periodScores.map((period) => period.score)])).toEqual([[1, [38, 37]], [2, [30, 40]]]);
    for (const row of rows) {
      expect(row.matches).toEqual(matches.filter((match) => (
        matchParticipantIds(match).includes(row.entry.id)
      )));
    }
  });

  it('gives a runner its race result on the race\'s FIELD Game once one is entered, and none to a runner without one, as the event\'s race read gives them', async () => {
    const prisma = getPrisma();
    const { event, field: [winner, scratched, unplaced] } = await eventWithField(Sport.HORSE_RACING, ['Secretariat', 'Sham', 'Twice A Prince']);
    await asWriteRoute(() => createRoundRows(prisma, new PrismaSportEventRoundRepository(getAppPrisma()), event, [{ roundNumber: 1, scheduledDate: event.startDate }]));
    const fieldGames = new PrismaFieldGameRepository(getAppPrisma());
    const raced = { score: null, scoreToPar: null, periodsCompleted: null };
    await fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
      writtenAt: new Date(),
      games: [{
        roundNumber: 1,
        status: MatchStatus.COMPLETED,
        completedAt: new Date('2026-05-07T12:05:00.000Z'),
        sides: [
          { ...raced, sportEventParticipantId: winner.id, position: 1, startPosition: 2, status: GameSideStatus.FINISHED },
          { ...raced, sportEventParticipantId: scratched.id, position: null, startPosition: null, status: GameSideStatus.DID_NOT_START },
        ],
      }],
      standings: [],
    });

    const rows = await createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents()).listEventParticipants(event.id);
    const results = await fieldGames.findResults(event.id);

    const byRow = new Map(rows.map((row) => [row.entry.id, row]));
    expect(byRow.get(winner.id)?.fieldResults.map(({ roundNumber, gameStatus, result }) => [roundNumber, gameStatus, result.position, result.startPosition, result.status]))
      .toEqual([[1, MatchStatus.COMPLETED, 1, 2, GameSideStatus.FINISHED]]);
    expect(byRow.get(scratched.id)?.fieldResults.map(({ result }) => [result.position, result.status])).toEqual([[null, GameSideStatus.DID_NOT_START]]);
    expect(byRow.get(unplaced.id)?.fieldResults).toEqual([]);
    // The race's FIELD match is not one of a runner's head-to-head matches.
    expect(rows.flatMap((row) => row.matches)).toEqual([]);
    for (const row of rows) {
      const result = results.find((entry) => entry.sportEventParticipantId === row.entry.id);
      expect(row.fieldResults.map(({ result: side }) => side.position)).toEqual(result ? [result.position] : []);
    }
  });
  it('reads a head-to-head event\'s field without looking up FIELD matches: the matches are read once, as the ones naming its rows (#2227)', async () => {
    const prisma = getPrisma();
    const { event, field: [duke, unc] } = await eventWithField(Sport.BASKETBALL, ['Duke', 'UNC']);
    const sportEventSlotId = await oneEventSlotId(prisma, event.id);
    const [round] = await createEventRounds(prisma, event.id, 1);
    await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId, matchNumber: 1, teams: [duke.id, unc.id], isNeutralSite: true });

    const { result: rows, statements } = await recordStatements(() => createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents()).listEventParticipants(event.id));

    // The event's slot definitions say none of its slots plays FIELD, so the field read reads no
    // FIELD match ids first: its one read of the matches is the include of the match sides naming its rows.
    expect(statementsOn(statements, StatementVerb.SELECT, 'sport_event_round_matches')).toHaveLength(1);
    expect(rows.map((row) => row.matches.length)).toEqual([1, 1]);
  });
});

describe('A write to one field row', () => {
  it('reads that row alone to answer, with the values the whole field read gives it', async () => {
    const { event, ana } = await golfEvent();
    const service = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents());

    const { result: row, statements } = await recordStatements(() => service.getEventParticipant(event.id, ana.id));

    const fieldReads = statementsOn(statements, StatementVerb.SELECT, 'sport_event_participants');
    expect(fieldReads).toHaveLength(1);
    expect(statementParams(expectDefined(fieldReads[0]))).toContain(ana.id);
    expect(expectDefined(fieldReads[0]).sql).toContain('LIMIT');
    const [fromField] = await createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationEventFieldCache, integrationSyncFindings(), testDomainEvents()).listEventParticipants(event.id);
    expect(row).toEqual(fromField);
  });

  it('answers a golf score correction with the corrected golfer alone', async () => {
    const { event, ana } = await golfEvent();
    await linkTestSlot(getPrisma(), event);
    const admin = await createTestUser({ isRootAdmin: true });

    const res = await getApp().inject({
      method: 'PATCH',
      url: `/api/v1/events/${event.id}/rounds/1/golf-scores/${ana.id}`,
      headers: admin.headers,
      payload: { strokes: 67, scoreToPar: -5, note: 'The tour corrected the card.' },
    });

    expect(res.statusCode).toBe(200);
    const { participant } = res.json<SportEventParticipantResponse>();
    expect(participant.id).toBe(ana.id);
    expect(participant.rounds.map((round) => [round.roundNumber, round.golf?.strokes])).toEqual([[1, 67], [2, 70]]);
  });
});

describe('Within one request (#2371)', () => {
  /** `work` as one request runs it: its own read memo, its queries counted. */
  function inRequest<T>(work: (usage: RequestQueryUsage) => Promise<T>): Promise<T> {
    const usage = new RequestQueryUsage();
    return runWithReadMemo(() => runWithQueryUsage(usage, () => work(usage)));
  }

  it('reads an event\'s field rows once, however many readers ask, and afresh after a field row write in it', async () => {
    const { event, bea } = await golfEvent();
    const field = new PrismaSportEventParticipantRepository(appClientOver(countingQueries(getPrisma())));

    const seen = await inRequest(async (usage) => {
      const first = await field.findBySportEvent(event.id);
      const afterFirst = usage.queryCount;
      const again = await field.findBySportEvents([event.id]);
      const repeatQueries = usage.queryCount - afterFirst;
      await field.updateMany({ enterableFacts: ADMIN_FIELD_FACTS, entries: [{ id: bea.id, updates: { seedNumber: 5 } }] });
      const afterWrite = await field.findBySportEvent(event.id);
      return { first, again, repeatQueries, beaSeedAfterWrite: afterWrite.find((row) => row.id === bea.id)?.seedNumber };
    });

    expect(seen.repeatQueries).toBe(0);
    expect(seen.again).toEqual(seen.first);
    expect(seen.beaSeedAfterWrite).toBe(5);
  });

  it('reads an event\'s field results once, and afresh after a result write in it', async () => {
    const { event, bea } = await golfEvent();
    const fieldGames = new PrismaFieldGameRepository(appClientOver(countingQueries(getPrisma())));

    const seen = await inRequest(async (usage) => {
      const first = await fieldGames.findResults(event.id);
      const afterFirst = usage.queryCount;
      await fieldGames.findResults(event.id);
      const repeatQueries = usage.queryCount - afterFirst;
      await fieldGames.applyResults(event.id, { standingsBefore: await fieldGames.findStandings(event.id),
        writtenAt: new Date(),
        games: [{ roundNumber: 1, status: MatchStatus.IN_PROGRESS, completedAt: null, sides: [{ sportEventParticipantId: bea.id, score: 71, scoreToPar: -1, periodsCompleted: 18, position: null, startPosition: null, status: null }] }],
        standings: [],
      });
      return { first, repeatQueries, afterWrite: await fieldGames.findResults(event.id) };
    });

    expect(seen.repeatQueries).toBe(0);
    expect(seen.first.map((result) => result.sportEventParticipantId)).not.toContain(bea.id);
    expect(seen.afterWrite.find((result) => result.sportEventParticipantId === bea.id)).toMatchObject({ roundNumber: 1, score: 71 });
  });
});
