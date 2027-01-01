import { testDomainEvents } from '../../support/domain-events';
import { appClientOver } from '../../support/adapters-over';
import { ADMIN_FIELD_FACTS } from '../../support/fed-facts';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, GameSideStatus, SportEventParticipantStatus, MatchStatus, Sport, SportEventStatus } from '@poolmaster/shared/domain';
import type { SportEventParticipantListResponse, SportEventParticipantResponse } from '@poolmaster/shared/dto';
import type { FieldReadEvent } from '@poolmaster/shared/db';
import { countingQueries, RequestQueryUsage, runWithQueryUsage } from '../../../packages/core-api/src/core/request-query-usage';
import { runWithReadMemo } from '../../../packages/core-api/src/core/request-read-memo';
import { createRoundRows } from '../../support/sport-event-rows';
import { enterGolfRound } from '../golf-rounds';
import { createSportEventParticipantService } from '../../../packages/core-api/src/modules/events/wiring';
import {
  asWriteRoute,
  cleanupTestData,
  createTestUser,
  getApp,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  integrationAdapters,
  integrationPlayerFieldRows,
  integrationSyncFindings,
  integrationEventDerivations,
  viaRootAdminWriteRoute,
  integrationTiers,
  integrationOwners,
  ownSetSlotIds,
} from '../helpers';
import { recordStatements, statementCounts, statementParams, statementsOn, StatementVerb, expectCountsWithin } from '../statement-log';
import { freshEventEdition } from '../../support/event-edition';
import { expectDefined } from '../../support/expect-defined';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { linkTestSlot } from '../../support/test-slots';
import { oneEventSlotId } from '../../support/test-slots';
import { createMatchRow } from '../../support/match-rows';
import { defineTiersByHand, tierSetSlot, valueByHand } from '../../support/event-tier-sets';
import { createSlottedEvent, createEventRounds } from '../../support/slotted-events';

// An event's field against real Postgres (#1163): read in one repository call on one connection,
// each time it is asked for (#4049), so a write shows on the next read. A write to one field row answers with that row alone.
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
 * Ana is in tier A and priced, and has played both rounds, entered here second round first, and stands first.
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
  const slot = await tierSetSlot(prisma, event.id);
  const tierIds = await defineTiersByHand(prisma, slot, [{ tierKey: 'A', tierNumber: 1 }, { tierKey: 'B', tierNumber: 2 }]);
  await valueByHand(prisma, slot, [{ sportEventParticipantId: ana.id, tierKey: 'A', price: 12 }]);
  // Entered as a root admin's upload enters them, second round first; Ana's standing follows (-6, 138, first).
  for (const [round, strokes] of [[round2, 70], [round1, 68]] as const) {
    await enterGolfRound(event.id, round.roundNumber, [{ participantId: ana.participantId, strokes, scoreToPar: strokes - 72 }]);
  }
  return { event, ana, bea, cal, tierA: expectDefined(tierIds.get('A')), tierB: expectDefined(tierIds.get('B')) };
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
  it('is read in one call on the field table, each row with its participant, whether it is in the event league, tier, standing and rounds in round order, seeded first', async () => {
    const { event, ana, bea, cal, tierA } = await golfEvent();

    const { result: field, statements } = await recordStatements(() => createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationSyncFindings(), testDomainEvents()).adminField(event.id));

    // The event's own row, then the field and each of its relations in one statement: no read per
    // row, and nothing else. No head-to-head game is read (#3985). The event's FIELD matches (a race,
    // a golf round, #2008) are read first by the event, then their side results in one statement.
    expectCountsWithin(statementCounts(statements), [
      // The standing tier overrides of the rows' valuations, which say which tiers a root
      // admin holds by hand (#3287): one statement, under the valuations' read.
      ['SELECT admin_overrides', 1],
      // In the read of the field's event, whether a tiered or budget template lists each of its event's slots,
      // which decides the slot whose set prices the field (#2044).
      ['SELECT contest_config_template_slots', 1],
      ['SELECT sport_league_participants', 1],
      ['SELECT sport_event_participant_standings', 1],
      ['SELECT sport_event_participants', 1],
      // The golfers' rounds: their side results in the rounds' FIELD Games (#2008), with each Game.
      ['SELECT sport_event_round_match_game_side_result_period_scores', 1],
      ['SELECT sport_event_round_match_game_side_results', 1],
      ['SELECT sport_event_round_match_games', 1],
      ['SELECT sport_event_round_match_sides', 1],
      // The event's FIELD matches by the event, then the ones its rows' side results are in.
      ['SELECT sport_event_round_matches', 2],
      // The event's rounds, and the event read counting its Round rows by event id (#2008).
      ['SELECT sport_event_rounds', 1],
      // A field row's tier is its event's tier-set slot's (#2044); its prices are not read here (#4428).
      ['SELECT sport_event_slot_participant_valuations', 1],
      // The event's slot definitions (#2010), where templates are offered; and in the read of the
      // field's event, its slots in their places in play, one of which prices the field (#2044).
      ['SELECT sport_event_slots', 1],
      ['SELECT sport_events', 2],
      // The event's rounds are played in its slot (#2006): the slot's definition, read with the
      // field's event. The event's read joins its provider ids, slots and their places in play, Season,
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
    expect(anaRow.valuation).toMatchObject({ sportEventSlotTierId: tierA, priceAssignedSource: 'AUTO_ODDS' });
    expect(anaRow.standing).toMatchObject({ position: 1, scoreToPar: -6, total: 138 });
    // Each golf round is the golfer's side result in that round's FIELD Game (#2008), in round order.
    expect(anaRow.fieldResults.map(({ roundNumber, result }) => [roundNumber, result.score, result.scoreToPar])).toEqual([[1, 68, -4], [2, 70, -2]]);
    expect(beaRow).toMatchObject({ valuation: null, standing: null, fieldResults: [] });
  });

  it('answers only the picked rows named, each with its own standing, place shown and rounds, and says how far the field has started', async () => {
    const { event, ana, cal } = await golfEvent();
    const { event: unplayed } = await eventWithField(Sport.GOLF, ['Nobody']);
    const fields = integrationAdapters().sportEventParticipants;

    const { result: picked, statements } = await recordStatements(() => fields.findPickedRows({ sportEventId: event.id, playsField: true }, [ana.id, cal.id]));

    const byRow = new Map(picked.map((row) => [row.entry.id, row]));
    expect([...byRow.keys()].sort()).toEqual([ana.id, cal.id].sort());
    expect(byRow.get(ana.id)?.standing).toMatchObject({ position: 1, displayPosition: '1', scoreToPar: -6 });
    expect(byRow.get(ana.id)?.fieldResults.map(({ roundNumber, result }) => [roundNumber, result.score, result.scoreToPar])).toEqual([[1, 68, -4], [2, 70, -2]]);
    expect(byRow.get(cal.id)).toMatchObject({ standing: null, fieldResults: [] });
    expect(statementsOn(statements, StatementVerb.SELECT, 'sport_event_participants')).toHaveLength(1);
    expect(await fields.findPickedRows({ sportEventId: unplayed.id, playsField: true }, [ana.id])).toEqual([]);
    expect(await fields.findPickedRows({ sportEventId: event.id, playsField: true }, [])).toEqual([]);
    expect(await fields.findHighestStartedRound(event.id)).toBe(2);
    expect(await fields.findHighestStartedRound(unplayed.id)).toBe(0);
  });

  it('is scored from each row\'s standing and rounds as the whole field holds them, and its rounds played are told from the same, with no price, tier or hand value read', async () => {
    const { event, ana, bea, cal } = await golfEvent();
    const fields = integrationAdapters().sportEventParticipants;
    const asked = { sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: true };
    const whole = await fields.findFieldForEvent(asked, (await ownSetSlotIds([event.id])).get(event.id));

    const { result: scored, statements } = await recordStatements(() => fields.findScoringFields([asked]));
    const { result: progress, statements: progressStatements } = await recordStatements(() => fields.findRoundProgress(asked));

    expect(scored.map((row) => row.entry.id)).toEqual([ana.id, bea.id, cal.id]);
    expect(scored.map(({ standing, fieldResults }) => [standing?.position, standing?.scoreToPar, standing?.status, standing?.asOf, fieldResults]))
      .toEqual(whole.map(({ standing, fieldResults }) => [standing?.position, standing?.scoreToPar, standing?.status, standing?.asOf, fieldResults]));
    expect(expectDefined(scored[0]).fieldResults).toHaveLength(2);
    expect(new Map(progress.map((row) => [row.entry.id, [row.standing?.status, row.fieldResults]])))
      .toEqual(new Map(whole.map((row) => [row.entry.id, [row.standing?.status, row.fieldResults]])));
    for (const read of [statements, progressStatements]) {
      expect(statementsOn(read, StatementVerb.SELECT, 'sport_event_participants')).toHaveLength(1);
      expect(statementCounts(read).filter(([statement]) => /valuations|admin_overrides|template_slots/.test(statement))).toEqual([]);
    }
  });

  it('is shown on a leaderboard with each row\'s tier and no read of admin overrides, where the field list reads what holds a tier by hand (#3994)', async () => {
    const { event, ana, tierB } = await golfEvent();
    const admin = await createTestUser({ isRootAdmin: true });
    const saved = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note: 'The league moved her.', participants: [{ sportEventParticipantId: ana.id, tierKey: 'B' }] } });
    expect(saved.statusCode).toBe(200);
    const fields = integrationAdapters().sportEventParticipants;
    const asked = { sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: true };
    const slotIds = await ownSetSlotIds([event.id]);
    const anaIn = <Row extends { entry: { id: string } }>(rows: readonly Row[]) => expectDefined(rows.find((row) => row.entry.id === ana.id));

    const board = await recordStatements(() => fields.findFieldsForEvents([asked], slotIds));
    const list = await recordStatements(() => fields.findFieldForEvent(asked, slotIds.get(event.id)));

    expect(anaIn(board.result).valuation?.sportEventSlotTierId).toBe(tierB);
    expect(statementsOn(board.statements, StatementVerb.SELECT, 'admin_overrides')).toEqual([]);
    expect(anaIn(list.result)).toMatchObject({ valuation: { sportEventSlotTierId: tierB }, handValues: { tierOverrideId: expect.any(String) } });
    expect(statementsOn(list.statements, StatementVerb.SELECT, 'admin_overrides')).toHaveLength(1);
  });

  it('shows a row\'s tier once a root admin writes it by hand, which moves the event\'s field version and no results version, so a kept leaderboard is worked out again (#3688)', async () => {
    const { event, ana, tierA, tierB } = await golfEvent();
    const prisma = getPrisma();
    const slot = await tierSetSlot(prisma, event.id);
    const { sportLeagueSeasonCompetitionSlotId: seasonSlotId } = await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: slot.id }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const fieldService = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationSyncFindings(), testDomainEvents());
    const anaTier = async () => (await fieldService.adminField(event.id)).find((row) => row.entry.id === ana.id)?.valuation?.sportEventSlotTierId;
    const versions = () => prisma.sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { resultsVersion: true, fieldVersion: true } });

    expect(await anaTier()).toBe(tierA);
    const before = await versions();
    await viaRootAdminWriteRoute(() => integrationTiers().writeTierByHand({ sportEventId: event.id, sportEventParticipantId: ana.id, seasonSlotId: expectDefined(seasonSlotId) }, 'B'));

    expect(await anaTier()).toBe(tierB);
    expect(await versions()).toEqual({ resultsVersion: before.resultsVersion, fieldVersion: before.fieldVersion + 1 });
  });

  it('shows a row\'s tier once a root admin saves it in the field grid, which moves the event\'s field version (#3688)', async () => {
    const { event, ana, tierA, tierB } = await golfEvent();
    const admin = await createTestUser({ isRootAdmin: true });
    const fieldService = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationSyncFindings(), testDomainEvents());
    const anaTier = async () => (await fieldService.adminField(event.id)).find((row) => row.entry.id === ana.id)?.valuation?.sportEventSlotTierId;
    const fieldVersion = async () => (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { fieldVersion: true } })).fieldVersion;

    expect(await anaTier()).toBe(tierA);
    const before = await fieldVersion();
    const saved = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note: 'The league moved her.', participants: [{ sportEventParticipantId: ana.id, tierKey: 'B' }] } });

    expect(saved.statusCode).toBe(200);
    expect(await anaTier()).toBe(tierB);
    expect(await fieldVersion()).toBe(before + 1);
  });

  it('holds no hand tier once a root admin removes it on a row the tiering does not place, which closes the hand value with no tier write and moves the event\'s field version (#3688)', async () => {
    const { event, ana } = await golfEvent();
    const admin = await createTestUser({ isRootAdmin: true });
    const fieldService = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationSyncFindings(), testDomainEvents());
    const anaHandTier = async () => (await fieldService.adminField(event.id)).find((row) => row.entry.id === ana.id)?.handValues.tierOverrideId;
    const fieldVersion = async () => (await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: event.id }, select: { fieldVersion: true } })).fieldVersion;
    const saved = await getApp().inject({ method: 'PATCH', url: `/api/v1/events/${event.id}/participants`, headers: admin.headers, payload: { note: 'The league moved her.', participants: [{ sportEventParticipantId: ana.id, tierKey: 'B' }] } });
    expect(saved.statusCode).toBe(200);
    // Out of the field, Ana is placed by no tiering: removing her hand tier writes no tier.
    const withdrawn = await getApp().inject({ method: 'POST', url: `/api/v1/events/${event.id}/participants/${ana.id}/status`, headers: admin.headers, payload: { toStatus: SportEventParticipantStatus.WITHDRAWN, note: 'She withdrew before the first round.' } });
    expect(withdrawn.statusCode).toBe(200);
    const held = await getPrisma().adminOverride.findFirstOrThrow({ where: { fact: AdminOverrideFact.SLOT_VALUATION_TIER, status: 'OPEN', valuation: { sportEventParticipantId: ana.id } }, select: { id: true } });

    expect(await anaHandTier()).toBe(held.id);
    const before = await fieldVersion();
    const removed = await getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${held.id}/removal`, headers: admin.headers, payload: {} });

    expect(removed.statusCode).toBe(200);
    expect(await anaHandTier()).toBeNull();
    expect(await fieldVersion()).toBe(before + 1);
  });

  it('shows an admin write to the event on the next read', async () => {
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

  it('shows a participant\'s new name, and a new ranking in the event\'s sport league, on the next read', async () => {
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
  // The field's readers ask who is in it, at what price and how they stand. Its games are the event's,
  // read by the reads of games; each row once carried its team's games, a megabyte for a bracket of 68 (#3985).
  it.each<[string, (event: FieldReadEvent, rowId: string) => Promise<unknown>]>([
    ['the whole field', (event) => integrationAdapters().sportEventParticipants.findFieldForEvent(event, undefined)],
    ['its player rows', (event) => integrationAdapters().sportEventParticipants.findPlayerFieldForEvent(event, [])],
    ['several events\' fields', (event) => integrationAdapters().sportEventParticipants.findFieldsForEvents([event], new Map())],
    ['a slot\'s field', (event) => integrationAdapters().sportEventParticipants.findSlotField(event, randomUUID())],
    ['the rows to score', (event) => integrationAdapters().sportEventParticipants.findScoringFields([event])],
    ['the players to score', (event) => integrationAdapters().sportEventParticipants.findScoringPlayers(event.sportEventId)],
    ['how far it has played', (event) => integrationAdapters().sportEventParticipants.findRoundProgress(event)],
    ['its bracket\'s teams', (event) => integrationAdapters().sportEventParticipants.findBracketTeams([event.sportEventId])],
    ['its teams\' names', (event) => integrationAdapters().sportEventParticipants.findFieldTeams(event.sportEventId)],
    ['one field row', (event, rowId) => integrationAdapters().sportEventParticipants.findFieldRow(event, rowId, undefined)],
  ])('loads no game when a head-to-head event\'s field is read: %s', async (_read, readField) => {
    const prisma = getPrisma();
    const { event, field: [duke, unc] } = await eventWithField(Sport.BASKETBALL, ['Duke', 'UNC']);
    const sportEventSlotId = await oneEventSlotId(prisma, event.id);
    const [round] = await createEventRounds(prisma, event.id, 1);
    await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId, matchNumber: 1, teams: [duke.id, unc.id], isNeutralSite: true });

    const { statements } = await recordStatements(() => readField({ sportEventId: event.id, sportLeagueId: event.sportLeagueId, playsField: false }, duke.id));

    expect(statementsOn(statements, StatementVerb.SELECT, 'sport_event_participants')).toHaveLength(1);
    expect(statementCounts(statements).filter(([statement]) => statement.includes('sport_event_round_match'))).toEqual([]);
  });

  it('gives a runner its race result on the race\'s FIELD Game once one is entered, and none to a runner without one, as the event\'s race read gives them', async () => {
    const prisma = getPrisma();
    const { event, field: [winner, scratched, unplaced] } = await eventWithField(Sport.HORSE_RACING, ['Secretariat', 'Sham', 'Twice A Prince']);
    await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, event, [{ roundNumber: 1, scheduledDate: event.startDate }]));
    const fieldGames = integrationOwners().events.fieldGames;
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

    const rows = await createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationSyncFindings(), testDomainEvents()).adminField(event.id);
    const results = await fieldGames.findResults(event.id);

    const byRow = new Map(rows.map((row) => [row.entry.id, row]));
    expect(byRow.get(winner.id)?.fieldResults.map(({ roundNumber, gameStatus, result }) => [roundNumber, gameStatus, result.position, result.startPosition, result.status]))
      .toEqual([[1, MatchStatus.COMPLETED, 1, 2, GameSideStatus.FINISHED]]);
    expect(byRow.get(scratched.id)?.fieldResults.map(({ result }) => [result.position, result.status])).toEqual([[null, GameSideStatus.DID_NOT_START]]);
    expect(byRow.get(unplaced.id)?.fieldResults).toEqual([]);
    for (const row of rows) {
      const result = results.find((entry) => entry.sportEventParticipantId === row.entry.id);
      expect(row.fieldResults.map(({ result: side }) => side.position)).toEqual(result ? [result.position] : []);
    }
  });
});

describe('A write to one field row', () => {
  it('reads that row alone to answer, with the values the whole field read gives it', async () => {
    const { event, ana } = await golfEvent();
    const service = createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationSyncFindings(), testDomainEvents());

    const { result: row, statements } = await recordStatements(() => service.getEventParticipant(event.id, ana.id));

    const fieldReads = statementsOn(statements, StatementVerb.SELECT, 'sport_event_participants');
    expect(fieldReads).toHaveLength(1);
    expect(statementParams(expectDefined(fieldReads[0]))).toContain(ana.id);
    expect(expectDefined(fieldReads[0]).sql).toContain('LIMIT');
    const [fromField] = await createSportEventParticipantService(integrationAdapters(), integrationEventDerivations(), integrationPlayerFieldRows(testDomainEvents()), integrationSyncFindings(), testDomainEvents()).adminField(event.id);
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
    const field = integrationOwners(appClientOver(countingQueries(getPrisma()))).events.sportEventParticipants;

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
    const fieldGames = integrationOwners(appClientOver(countingQueries(getPrisma()))).events.fieldGames;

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
