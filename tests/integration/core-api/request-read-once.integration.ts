import { expect, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { API_ROUTES } from '@poolmaster/shared/api-routes';
import { BackgroundJobType, ContestStatus, PeriodUnit, ContestType, Sport } from '@poolmaster/shared/domain';
import type {
  ContestResponse,
  LeagueContextResponse,
  SendLeagueInvitationsResponse,
  SquadListResponse,
  TeamOwnerInvitationResponse,
} from '@poolmaster/shared/dto';
import {
  buildContestEligibleEventTiming,
  buildCreateLeaguePayload,
  cleanupTestData,
  createTestUser,
  getApp,
  drainBackgroundJobs,
  getPrisma,
  holdingBackgroundJobs,
  integrationBackgroundJobs,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
  withBackgroundJobsFailing,
  asWriteRoute,
  integrationAdapters,
} from '../helpers';
import {
  recordStatements,
  statementCounts,
  statementParams,
  statementsOn,
  StatementVerb,
  type RecordedStatement,
} from '../statement-log';
import { freshEventEdition } from '../../support/event-edition';
import { PrismaContestRepository } from '../../../packages/core-api/src/adapters';
import { expectDefined } from '../../support/expect-defined';
import { resultBody } from '../../support/match-requests';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { setEventSlotPeriods } from '../../support/test-slots';
import { createMatchRow } from '../../support/match-rows';
import { contestOnEvents, coverEvents, templateForEvent, entrySlotsCreate } from '../../support/contest-rows';
import { tierSetSlot, defineTiersByHand, valueByHand } from '../../support/event-tier-sets';
import { squaresGameCreate } from '../../support/squares-game-row';
import { createSlottedEvent } from '../../support/slotted-events';
import { enqueueOne } from '../../support/enqueue-one';
import { MatchSide } from '../../support/match-sides';
import { callThrough } from '../../support/call-through';

// The routes #1355 brought under the request query budget, against Postgres: each reads the
// joiner, the team, the league and the contest's events once however many steps of the request
// need them, and sends exactly the statements pinned here. A count that moves is a read added
// or lost: look at which table moved before changing the pin. The two settling routes (a game's
// result, an event's status change) build no email in the request: each contest they start or
// complete writes its email job with the move (#1387), and the job queues the emails after.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const TIER_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'];

/**
 * What saving a game's result sends on an event under way (#1460): the game and its standings, the
 * contests on the event a result may start, and in one insert written with the game the job that
 * settles its squares contests and the one that rebuilds the event's leaderboards (#1463, #1466);
 * then the event's one derivation (#3111), in the same unit of work: its slots' tiebreaker games
 * (#3117), reading the event's bracket once, then its slot status, its own status and its
 * competitions. A result cancels no Game, so no lock is read (only a Game cancelled moves one).
 * No contest is settled and no board is rebuilt, so the count is the same however many contests
 * the game holds.
 */
const PINNED_GAME_RESULT_COUNTS: Array<[string, number]> = [
  // A result clears the Game's shoot-out scores before it writes its own (#2046).
  ['DELETE sport_event_round_match_game_side_result_period_scores', 1],
  // The result's jobs with it; then, in the derivation, the tiebreaker games' write, the moved
  // slot's follow-ups and the event's.
  ['INSERT background_jobs', 4],
  ['INSERT sport_event_participant_standings', 1],
  // No contest is read: the contests past cutoff go live in the job the result queues (#2914).
  ['SELECT sport_event_participant_standings', 1],
  // The tiebreaker step's read of the bracket names each side's entrant.
  ['SELECT sport_event_participants', 1],
  // The result's read of its sides' feed ids, and the derivation's event read (#3111).
  ['SELECT sport_event_provider_mappings', 2],
  // The match is read with its sides, Games, side results and their periods (#2046); the writer
  // reads the sides and side results it writes once more, and the outcome its sides again; the
  // tiebreaker step reads the event's Games and Matches once.
  ['SELECT sport_event_round_match_game_side_result_period_scores', 1],
  ['SELECT sport_event_round_match_game_side_results', 2],
  ['SELECT sport_event_round_match_games', 2],
  ['SELECT sport_event_round_match_sides', 4],
  // The result's own read, the tiebreaker step's read, and the derivation's read of the event's
  // slots with their Matches' statuses.
  ['SELECT sport_event_round_matches', 3],
  // The result's own round read, the event read counting its Round rows (#2008), and the
  // derivation's event, tiebreaker and slot reads.
  ['SELECT sport_event_rounds', 5],
  // The slot definitions the event plays, read with it (#2010), the slot the game's round is
  // played in, read with the games (#2006), and the derivation's event, tiebreaker and slot reads.
  ['SELECT sport_event_slots', 5],
  // The result's event read, and the derivation's (#3117); the result writer's lock on the event
  // before its first write (#3113), which the tiebreaker step reads its slots under, taking none again.
  ['SELECT sport_events', 3],
  // The event covers a test slot, as every event an admin scores does (#2074): its slot, the slot's
  // definition, the definition's competition and that competition's phase are read once each
  // (#2153: the competition is one more nested read). The games' round slot and its definition
  // are one more read each (#2006). The derivation's reads reach them again.
  ['SELECT sport_league_competition_slots', 4],
  ['SELECT sport_league_competitions', 2],
  ['SELECT sport_league_phases', 2],
  // The tiebreaker step reads the slots' poll ranks, which pick a slot's game (#2048).
  ['SELECT sport_league_season_competition_slot_poll_ranks', 1],
  ['SELECT sport_league_season_competition_slots', 5],
  // The event's sport (#2042): an event keeps no copy, so its read reaches it through the event's
  // Season and league, one statement per level without relation joins. Constant, and kept (#2089):
  // a copy on the event would undo #2042, and a process-wide copy of the sports would be a second
  // source. The derivation's steps read the Season and league again.
  ['SELECT sport_league_seasons', 3],
  ['SELECT sport_league_sync_providers', 3], // each league read reads its per-kind sync providers (#3288)
  ['SELECT sport_leagues', 3],
  ['SELECT sports', 2],
  // The match, its Game 1, each side's outcome and each side's score (#2046).
  ['SELECT users', 1], // the unit of work's hold on its actor's account, its first lock (#3580)
  ['UPDATE sport_event_round_match_game_side_results', 2],
  ['UPDATE sport_event_round_match_games', 1],
  ['UPDATE sport_event_round_match_sides', 2],
  ['UPDATE sport_event_round_matches', 1],
  // The slots' tiebreaker games, in one write (#3117): no tiebreaker job waits.
  ['UPDATE sport_event_slots', 1],
  // The event following its slot, in the request (#3111): no refresh job waits; and the event's
  // new results version, once for the request's results (#3113).
  ['UPDATE sport_events', 2],
  // The slot the result completes, in the request (#3111). A test slot moves no competition, and
  // the event plays no FINAL, so no competition is read.
  ['UPDATE sport_league_season_competition_slots', 1],
];

/**
 * What a root admin's completing an event's one slot sends (#1448, #2013): the slot and its
 * follow-ups, then the event following it, the job that settles its contests, and the job that
 * rebuilds its leaderboards (#1463), both in the one insert written with the status (#1466), and
 * the counts its answer says the move reached (#3300). The answer is what the move did, so the
 * event is not read again for it. No contest or board is read or written, so the count is the same
 * however many contests the event holds.
 */
const PINNED_TRANSITION_COUNTS: Array<[string, number]> = [
  // The slot's follow-ups, written with it, then the event's, written with its status.
  ['INSERT background_jobs', 2],
  // The answer's consequence (#3300): the contests the slot settles and those that finish with it,
  // and the leagues of each, four bounded counts whatever the slot covers.
  ['SELECT contests', 2],
  ['SELECT leagues', 2],
  ['SELECT sport_event_participants', 1],
  ['SELECT sport_event_provider_mappings', 2],
  ['SELECT sport_event_round_match_sides', 1],
  // The event's slots read once with their Matches' statuses, which the slot route checks the slot against (#2013).
  ['SELECT sport_event_round_matches', 2],
  ['SELECT sport_event_rounds', 4], // each read of the event counts its Round rows (#2008)
  // The slot definitions the event plays, read with it (#2010).
  ['SELECT sport_event_slots', 4],
  // The event read, the derivation's, and the event's row lock the slot move takes before it reads the slot (#3080).
  ['SELECT sport_events', 3],
  // The event's round is played in its slot (#2006), so its event reads take the slot's definition
  // and its place in play.
  ['SELECT sport_league_competition_slots', 3],
  ['SELECT sport_league_competitions', 2],
  ['SELECT sport_league_phases', 2],
  ['SELECT sport_league_season_competition_slots', 4], // the event reads' (#2006); the event plays no FINAL, so none is looked for (#3111)
  // The slot's competition, read once by the competition step and once by its phase's read of its competitions (#3111).
  ['SELECT sport_league_season_competitions', 2],
  ['SELECT sport_league_season_phases', 2],
  // The event's sport through its Season and league, once for the slot's event and once for the
  // event following it (#2042): one statement per level, constant, and kept for the reason the game
  // result's pin gives (#2089).
  ['SELECT sport_league_seasons', 2],
  ['SELECT sport_league_sync_providers', 2], // each league read reads its per-kind sync providers (#3288)
  ['SELECT sport_leagues', 2],
  ['SELECT sports', 2],
  // The settle resolves the slot's own SLOT_NOT_SETTLED finding in its transaction (#3301): one guarded write, none open here.
  ['SELECT users', 1], // the unit of work's hold on its actor's account, its first lock (#3580)
  ['UPDATE provider_sync_findings', 1],
  ['UPDATE sport_events', 1],
  ['UPDATE sport_league_season_competition_slots', 1], // the slot a root admin set, guarded by the status it was read in
  // The completed slot completes its competition in the request (#3111) ...
  ['UPDATE sport_league_season_competitions', 1],
  // ... and the competition its phase, with no refresh job.
  ['UPDATE sport_league_season_phases', 1],
];

/**
 * The request's response and every statement it sent. The background jobs it queues are held
 * until it has returned, so their statements are not counted as its own.
 */
async function measureRequest(request: InjectOptions): Promise<{ response: LightMyRequestResponse; statements: RecordedStatement[] }> {
  const { result, statements } = await holdingBackgroundJobs(() => recordStatements(() => getApp().inject(request)));
  return { response: result, statements };
}

/** The emails queued about one contest, by template, and to whom. */
/**
 * A contest's emails. Each one about a contest is about the one it is filed under (#2418): its subject row's
 * contest and its own are written from one subject value, so they agree.
 */
async function contestEmails(contestId: string): Promise<Array<{ templateKey: string; recipientUserId: string | null }>> {
  const rows = await getPrisma().emailMessage.findMany({
    where: { contestId },
    select: { templateKey: true, recipientUserId: true, contestId: true, subjectKind: true, subjectContests: { select: { contestId: true } } },
    orderBy: [{ templateKey: 'asc' }, { recipientUserId: 'asc' }],
  });
  for (const row of rows.filter((email) => email.subjectKind === 'CONTEST')) {
    expect(row.subjectContests.map((about) => about.contestId)).toEqual([row.contestId]);
  }
  return rows.map(({ templateKey, recipientUserId }) => ({ templateKey, recipientUserId }));
}

/**
 * `statementCounts` without the mail outbox's tables: the outbox sends queued mail on its own,
 * so how many of its statements fall inside a record changes from run to run.
 */
function requestCounts(statements: readonly RecordedStatement[]): Array<[string, number]> {
  return statementCounts(statements).filter(([target]) => !target.includes(' email_'));
}

/** The reads of `table` sent with `value` among their values. */
function readsWith(statements: readonly RecordedStatement[], table: string, value: string): RecordedStatement[] {
  return statementsOn(statements, StatementVerb.SELECT, table)
    .filter((statement) => statementParams(statement).includes(value));
}

/**
 * How many reads of one `table` row by its id alone: a point read, not a relation load, nor a row
 * lock such as the unit of work's hold on its actor's account (#3580), which reads no column.
 */
function pointReads(statements: readonly RecordedStatement[], table: string, id: string): number {
  return readsWith(statements, table, id)
    .filter((statement) => /"id" = \$1\b/.test(statement.sql) && !/ FOR (KEY SHARE|NO KEY UPDATE|UPDATE|SHARE)$/.test(statement.sql)).length;
}

/** A league made through the API, with its commissioner and the commissioner's team. */
async function leagueWithTeam() {
  const commissioner = await createTestUser();
  const created = await getApp().inject({
    method: 'POST',
    url: API_ROUTES.leagues.create,
    headers: commissioner.headers,
    payload: buildCreateLeaguePayload(`Read Once ${randomUUID().slice(0, 6)}`),
  });
  expect(created.statusCode).toBe(201);
  const leagueId = created.json<LeagueContextResponse>().league.id;
  const squads = await getApp().inject({ method: 'GET', url: API_ROUTES.squads.list(leagueId), headers: commissioner.headers });
  return { commissioner, leagueId, squadId: squads.json<SquadListResponse>().squads[0].id };
}

describe('Joining a league by invitation (#1355)', () => {
  it('reads the joiner once and sends a fixed set of statements when accepting a league invitation', async () => {
    const { commissioner, leagueId } = await leagueWithTeam();
    const joiner = await createTestUser();
    const invited = await getApp().inject({
      method: 'POST',
      url: `/api/v1/leagues/${leagueId}/invitations`,
      headers: commissioner.headers,
      payload: { emails: [joiner.user.email] },
    });
    expect(invited.statusCode).toBe(201);

    const { response, statements } = await measureRequest({
      method: 'POST',
      url: API_ROUTES.invitations.accept,
      headers: joiner.headers,
      payload: { inviteCode: invited.json<SendLeagueInvitationsResponse>().sent[0].inviteCode },
    });

    expect(response.statusCode).toBe(201);
    const { squadId } = await getPrisma().squadMembership.findUniqueOrThrow({ where: { leagueId_userId: { leagueId, userId: joiner.user.id } } });
    expect([pointReads(statements, 'users', joiner.user.id), pointReads(statements, 'squads', squadId)]).toEqual([1, 0]);
    expect(requestCounts(statements)).toEqual([
      // The joined notice and the joiner's welcome are two jobs queued in one insert, in the join's own
      // transaction; what each reads (recipients, the team's name, open contests) is read when it runs (#3446, #3646).
      ['INSERT background_jobs', 1],
      ['INSERT league_memberships', 1],
      ['INSERT squad_memberships', 1],
      ['INSERT squads', 1],
      ['SELECT league_invitations', 1],
      ['SELECT league_memberships', 1],
      ['SELECT leagues', 3], // two of them the league's row lock: taken before the membership read (#2948), and again by the membership writer (#3503)
      ['SELECT squad_memberships', 1],
      ['SELECT squads', 1], // the joiner's team takes its name at the index, with no read for a free name first (#3158); the seat takes the team's row lock (#3024)
      ['SELECT users', 2], // one of them the unit of work's hold on the joiner's account (#3580)
      ['UPDATE league_invitations', 1],
    ]);
  });
});

describe('Adding a co-owner to a team (#1355)', () => {
  it('reads the invitee and the team once and sends a fixed set of statements when inviting a co-owner who has an account', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithTeam();
    const invitee = await createTestUser();

    const { response, statements } = await measureRequest({
      method: 'POST',
      url: API_ROUTES.squads.createOwnerInvitation(leagueId, squadId),
      headers: commissioner.headers,
      payload: { email: invitee.user.email },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json<TeamOwnerInvitationResponse>().invitation.status).toBe('ACCEPTED');
    expect([readsWith(statements, 'users', invitee.user.email).length, pointReads(statements, 'squads', squadId)]).toEqual([1, 1]);
    expect(requestCounts(statements)).toEqual([
      // The joined notice is one job queued in the join's own transaction; its recipients are read when it runs (#3446).
      ['INSERT background_jobs', 1],
      ['INSERT league_memberships', 1],
      ['INSERT squad_memberships', 1],
      ['INSERT squad_owner_invitations', 1],
      // The commissioner's own membership is kept from setting up the team (#1438), and the
      // invitee's is read once, under the league's row lock (#2896).
      ['SELECT league_memberships', 1],
      ['SELECT leagues', 3], // two of them the league's row lock: taken before the account is seated (#2896), and again by the membership writer (#3503)
      ['SELECT squad_memberships', 2],
      ['SELECT squad_owner_invitations', 1],
      ['SELECT squads', 2], // the seat takes the team's row lock (#3024)
      ['SELECT users', 3], // one of them the unit of work's hold on the commissioner's account (#3580)
      // The invitation is written once, already accepted: no update follows (#2685).
    ]);
  });

  it('reads the new co-owner and the team once and sends a fixed set of statements when an invitee registers and joins', async () => {
    const { commissioner, leagueId, squadId } = await leagueWithTeam();
    const tag = randomUUID().slice(0, 8);
    const email = `read-once-${tag}@integration.test`;
    const invited = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.squads.createOwnerInvitation(leagueId, squadId),
      headers: commissioner.headers,
      payload: { email },
    });
    expect(invited.statusCode).toBe(201);

    const { response, statements } = await measureRequest({
      method: 'POST',
      url: '/api/v1/team-invitations/register',
      payload: {
        inviteCode: invited.json<TeamOwnerInvitationResponse>().invitation.inviteCode,
        username: `read-once-${tag}`,
        password: 'CorrectHorse9',
        firstName: 'Co',
        lastName: 'Owner',
      },
    });

    expect(response.statusCode).toBe(201);
    const { id: userId } = await getPrisma().user.findUniqueOrThrow({ where: { email } });
    expect([pointReads(statements, 'users', userId), pointReads(statements, 'squads', squadId)]).toEqual([0, 1]);
    expect(requestCounts(statements)).toEqual([
      // The joined notice is one job queued in the join's own transaction; its recipients are read when it runs (#3446).
      ['INSERT background_jobs', 1],
      ['INSERT league_memberships', 1],
      ['INSERT refresh_tokens', 1],
      ['INSERT squad_memberships', 1],
      ['INSERT users', 1],
      ['SELECT league_memberships', 1],
      ['SELECT leagues', 3], // one more is the membership writer's own league lock (#3503)
      ['SELECT squad_memberships', 1],
      ['SELECT squad_owner_invitations', 2],
      ['SELECT squads', 2], // the seat takes the team's row lock (#3024)
      ['SELECT users', 3],
      ['UPDATE squad_owner_invitations', 1],
      // The new account's first sign-in (#1882).
      ['UPDATE users', 1],
    ]);
  });
});

/**
 * A scheduled PGA TOUR event with six tiers and a two-golfer field. One a contest is made on
 * through the API is first put in a slot its league's tiered template lists (#2014).
 */
async function tieredGolfEvent(name: string, contestMadeOnIt: boolean) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { onPgaTour: true })), name, status: 'SCHEDULED', slots: [{ startsAt: buildContestEligibleEventTiming().startDate }] });
  if (contestMadeOnIt) await templateForEvent(prisma, event.id, ContestType.TIERED);
  const slot = await tierSetSlot(prisma, event.id);
  await defineTiersByHand(prisma, slot, TIER_KEYS.map((tierKey, index) => ({ tierKey, tierNumber: index + 1 })));
  for (const [index, tierKey] of TIER_KEYS.slice(0, 2).entries()) {
    const golfer = await prisma.participant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Read Once Golfer ${randomUUID().slice(0, 6)}`, participantType: 'INDIVIDUAL', status: 'ACTIVE' },
    });
    const fieldRow = await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id, ranking: index + 1 } });
    await valueByHand(prisma, slot, [{ sportEventParticipantId: fieldRow.id, tierKey, tierOrderIndex: 1 }]);
  }
  return event;
}

describe('Opening a contest (#1355)', () => {
  it('reads a two-event tiered contest\'s events together, never one by one, and sends a fixed set of statements when opening it', async () => {
    const { commissioner, leagueId } = await leagueWithTeam();
    const first = await tieredGolfEvent(`Read Once Open ${randomUUID().slice(0, 6)}`, true);
    const second = await tieredGolfEvent(`Read Once Classic ${randomUUID().slice(0, 6)}`, false);
    const created = await getApp().inject({
      method: 'POST',
      url: API_ROUTES.leagues.contests(leagueId),
      headers: commissioner.headers,
      payload: {
        name: 'Read Once Picks',
        sportEventIds: [first.id],
        contestType: 'TIERED',
        templateId: await templateForEvent(getPrisma(), first.id, ContestType.TIERED),
        configuration: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 4, maxEntriesPerSquad: null },
      },
    });
    expect(created.statusCode).toBe(201);
    const contestId = created.json<ContestResponse>().contest.id;
    // A template covers one tournament now (domain-model-concepts §4 *Not in the model*); a contest made before that covers two.
    await coverEvents(getPrisma(), contestId, [second.id]);

    const { response, statements } = await measureRequest({
      method: 'POST',
      url: `${API_ROUTES.contestManagement.detail(leagueId, contestId)}/open`,
      headers: withoutJsonBodyHeaders(commissioner.headers),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<ContestResponse>().contest.status).toBe(ContestStatus.OPEN);
    // Every read of the events or their slots takes both events together: the reply's pick groups
    // read the first event's tier slots from the opening's read of both (#2044).
    // A read by the contest's covered Season slots names neither event, so it is a read of both too (#2014).
    const eachEvent = (table: string) => statementsOn(statements, StatementVerb.SELECT, table)
      .filter((statement) => statementParams(statement).includes(first.id) !== statementParams(statement).includes(second.id)).length;
    expect([eachEvent('sport_events'), eachEvent('sport_event_slots')]).toEqual([0, 0]);
    expect(requestCounts(statements)).toEqual([
      ['INSERT background_jobs', 1], // the opened contest's board rebuild, written with the move (#1973)
      ['SELECT contest_config_template_slots', 1], // the templates listing the tier slots, which pick the tier-set slot (#2044)
      // Those templates themselves, read with their listings once a PGA TOUR template lists the slot (#2014).
      ['SELECT contest_config_templates', 1],
      // The configuration with its rules, each shape's settings, its scoring, each definition's
      // settings and its tiebreaker: one joined statement (#2120, #2018, #2544), where the
      // separate loads took 13, one per table.
      ['SELECT contest_configurations', 1],
      ['SELECT contest_draws', 2],
      ['SELECT contest_entries', 1], // which teams yet to enter have started an entry, read with the teams (#3437)
      ['SELECT contest_season_slots', 2], // the contest's covered Season slots, which give its events (#2014)
      ['SELECT contest_squares_draws', 2],
      ['SELECT contest_squares_games', 2],
      ['SELECT contests', 2],
      ['SELECT league_memberships', 1], // the commissioner's own membership is kept from creating the contest (#1438)
      // The league once, and the contest's league with each of its two reads (#2692).
      ['SELECT leagues', 3],
      // The field once for the opening checks and once for the reply's tiers; the opened email counts
      // the tiers from their rows alone, so it reads no field (#3437).
      ['SELECT sport_event_participants', 2],
      ['SELECT sport_event_provider_mappings', 1],
      // The event read counts its Round rows (#2008). A contest read no longer reads its covered
      // slots' rounds: their definitions' places put an event's slots in play order (#2287).
      ['SELECT sport_event_rounds', 1],
      ['SELECT sport_event_slot_participant_valuations', 2], // one more: the rules check's grouped count of each tier's size (#2107)
      ['SELECT sport_event_slot_tiers', 2], // the rules check and the reply share one read of the tiers (#2107)
      // The slot definitions the event plays, read with it (#2010), and one read of both events'
      // tier slots, each with its Season slot and definition for play order, remembered for the
      // request's later steps (#2044); a fixed number however many events the contest covers. The
      // contest's events come from its covered Season slots' event slots (#2014), two reads more,
      // and the events read with them, two fewer.
      ['SELECT sport_event_slots', 4],
      ['SELECT sport_events', 2], // one more: the tier slots' read takes their event's status, which keeps a released event's built set (#2248)
      // The covered slots' definitions and their competitions, read with each contest read
      // (#2014 part B), two reads more each.
      ['SELECT sport_league_competition_slots', 4],
      ['SELECT sport_league_competitions', 3],
      // Each contest read's covered slots' phases, their place in play (#2287), in place of their rounds.
      ['SELECT sport_league_phases', 3],
      // Each event's Season seats, which give a seated field its seeds (10h.2c.5), remembered per
      // event for the request: one read, for the event whose tiers the reply reads, however often
      // its field is read.
      ['SELECT sport_league_season_competition_slot_bracket_seats', 1],
      ['SELECT sport_league_season_competition_slots', 4], // with the covered slots, and the tier slots'
      // A contest's and its events' sport through each one's Season and league (#2042, #2004):
      // one statement per level for each read that carries a sport, never one per event.
      // Constant, and kept for the reason the game result's pin gives (#2089).
      ['SELECT sport_league_seasons', 3],
      ['SELECT sport_league_sync_providers', 2], // each league read reads its per-kind sync providers (#3288)
      ['SELECT sport_leagues', 4],
      ['SELECT sports', 3],
      ['SELECT squads', 1], // the league's teams yet to enter the now open contest (#3437)
      ['SELECT users', 2], // one of them the unit of work's hold on the commissioner's account (#3580)
      ['UPDATE contests', 1],
    ]);
  });
});

/**
 * A league's squares contest under way on a football game: the league's team holds the top row,
 * the numbers are drawn, and the first three quarters are scored. With `gameFinished`, the game's
 * final result is already in, as an event finished after its last game would have it.
 */
/**
 * A game under way, or finished, on a test event, with `contests` pools on it, each with one entry:
 * squares pools on the game holding a row of boxes, or with `contestType` SURVIVOR, survivor pools
 * on its slot, which settle when the slot finishes (18.A) as squares settle with their game.
 */
async function squaresContestUnderWay(options: { gameFinished: boolean; contests?: number; contestType?: 'SQUARES' | 'SURVIVOR' }) {
  // A game whose result an admin saves is on a test event: the admin result routes write only there (#2074).
  const prisma = getPrisma();
  const { commissioner, leagueId, squadId } = await leagueWithTeam();
  const admin = await createTestUser({ isRootAdmin: true });
  const suffix = randomUUID().slice(0, 8);
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL })), name: `Read Once Bowl ${suffix}`, status: 'IN_PROGRESS', slots: [{ startsAt: new Date(Date.now() - 3 * 60 * 60 * 1000) }], isTestData: !options.gameFinished, rounds: 1 });
  const [home, away] = await Promise.all(['Home', 'Away'].map(async (side) => {
    const team = await prisma.participant.create({
      data: { sportLeagueId: await participantLeagueId(prisma, sport.id), name: `Read Once ${side} ${suffix}`, participantType: 'TEAM', status: 'ACTIVE' },
    });
    return prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: team.id } });
  }));
  // A football game of four quarters, its slot's periods (#2047), which a squares board is drawn for.
  await setEventSlotPeriods(prisma, event.id, { unit: PeriodUnit.QUARTER, count: 4 });
  const round = await prisma.sportEventRound.findUniqueOrThrow({ where: { sportEventId_roundNumber: { sportEventId: event.id, roundNumber: 1 } } });
  // The away team on side 1 and the home team on side 2, each period its own points.
  const game = await createMatchRow(prisma, {
    sportEventId: event.id,
    sportEventRoundId: round.id,
    sportEventSlotId: round.sportEventSlotId,
    matchNumber: 1,
    isNeutralSite: true,
    teams: [away.id, home.id],
    ...(options.gameFinished ? { result: { winnerSideNumber: 1, scores: [31, 27] } } : { inProgress: true }),
    periods: [[0, 7], [10, 7], [14, 7]],
  });
  const survivor = options.contestType === 'SURVIVOR';
  const contestIds: string[] = [];
  for (let number = 1; number <= (options.contests ?? 1); number++) {
    const contest = await prisma.contest.create({
      data: {
        leagueId,
        ...(await contestOnEvents(prisma, [event.id])),
        ...(survivor ? {} : { squaresGame: await squaresGameCreate(prisma, game.id) }),
        name: `Read Once ${survivor ? 'Survivor' : 'Squares'} ${suffix} ${number}`,
        status: 'ACTIVE',
        contestType: options.contestType ?? 'SQUARES',
      },
    });
    const entry = await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId, entryNumber: 1, name: `Read Once Entry ${suffix} ${number}`, slots: await entrySlotsCreate(prisma, contest.id) },
    });
    contestIds.push(contest.id);
    if (survivor) continue;
    await prisma.contestEntrySquare.createMany({
      data: TIER_KEYS.map((_, columnIndex) => ({ contestId: contest.id, contestEntryId: entry.id, rowIndex: 0, columnIndex })),
    });
    // Fixed digits, so the test knows which box wins, recorded through the draw's own writer; the
    // draw itself shuffles them.
    await asWriteRoute(() => integrationAdapters().squares.recordDraw({ contestId: contest.id, seed: 'read-once', rowDigits: [1, 0, 2, 3, 4, 5, 6, 7, 8, 9], columnDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], drawnByUserId: null, drawnAt: new Date() }));
  }
  return { admin, eventId: event.id, contestId: contestIds[0] ?? '', contestIds, gameId: game.id, gameOneId: (await squaresGameCreate(prisma, game.id)).create.sportEventRoundMatchGameId, commissionerId: commissioner.user.id };
}

/** Fails `contestId`'s first move to COMPLETED, as a lost connection would; restore it after. */
function failSecondContestCompletionOnce(contestId: string | undefined) {
  const moveStatus = callThrough(PrismaContestRepository.prototype, 'moveStatus');
  let failed = false;
  return jest.spyOn(PrismaContestRepository.prototype, 'moveStatus')
    .mockImplementation(async function (this: PrismaContestRepository, ids, move) {
      if (!failed && contestId !== undefined && ids.includes(contestId) && move.to === ContestStatus.COMPLETED) {
        failed = true;
        throw new Error('connection lost');
      }
      return moveStatus(this, ids, move);
    });
}

/** Each contest's id and status, in the order given. */
async function contestStatuses(contestIds: readonly string[]): Promise<Array<[string, string]>> {
  const rows = await getPrisma().contest.findMany({ where: { id: { in: [...contestIds] } }, select: { id: true, status: true } });
  return contestIds.map((id) => [id, rows.find((row) => row.id === id)?.status ?? 'missing']);
}

/**
 * How many reads of the contest's final places, best first: what its championship finishes and
 * its results email take. The standings write reads the rows it replaces too, unordered.
 */
function finalPlaceReads(statements: readonly RecordedStatement[], contestId: string): number {
  return readsWith(statements, 'contest_entry_standings', contestId).filter((statement) => statement.sql.includes('ORDER BY')).length;
}

describe('Settling a squares contest with its game (#1355, #1460)', () => {
  it('answers a game\'s result with a fixed set of statements that settles nothing, then settles its squares contest in the job from the bracket as it stands', async () => {
    const { admin, eventId, contestId, gameOneId, commissionerId } = await squaresContestUnderWay({ gameFinished: false });

    const { response, statements } = await measureRequest({
      method: 'PUT',
      url: `/api/v1/events/${eventId}/bracket/rounds/1/matches/1/result`,
      headers: admin.headers,
      payload: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 27, awayScore: 31 }),
    });

    expect(response.statusCode).toBe(200);
    // The request saves the result and writes the job that settles the game's contests.
    expect((await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId } })).status).toBe(ContestStatus.ACTIVE);
    expect(requestCounts(statements)).toEqual(PINNED_GAME_RESULT_COUNTS);
    await expect(getPrisma().backgroundJob.findMany({ select: { type: true, payload: true }, orderBy: { type: 'asc' } })).resolves.toEqual([
      // Ordered as the job types are declared.
      { type: 'SETTLE_GAME_CONTESTS', payload: { sportEventId: eventId, sportEventRoundMatchGameId: gameOneId, completedAt: expect.any(String) } },
      { type: 'REBUILD_LEADERBOARDS', payload: { subject: 'EVENT', id: eventId } },
      // A decided game moves its Match, and the request's derivation completes its slot (#2013,
      // #3111), which settles its contests in a job of its own (18.A); no slot refresh waits.
      { type: 'SETTLE_SLOT_CONTESTS', payload: { seasonSlotId: expect.any(String), sportEventId: eventId, settleAt: expect.any(String) } },
      // A decided game can fill a later slot's matchups, so its contests' reminders are looked at again (18.C).
      { type: 'RECHECK_EVENT_REMINDERS', payload: { sportEventId: eventId } },
      // A decided game tells its event's live contests their standings, in a job, not in the request (#2849).
      { type: 'SPORT_EVENT_LIVE_STANDINGS', payload: { sportEventId: eventId } },
      // No tiebreaker or lock job: the request's derivation works both out (#3117).
    ]);

    const { statements: jobStatements } = await recordStatements(() => drainBackgroundJobs());

    expect((await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId } })).status).toBe(ContestStatus.COMPLETED);
    // The game's job reads the decided game once to find its contests, the contest's own job (#2691)
    // once to settle it, and the slot's settle job (18.A), queued by the slot the request completed
    // (#3111), once for its Matches. The locks are no job of their own any more (#3117).
    expect(statementsOn(jobStatements, StatementVerb.SELECT, 'sport_event_round_matches')).toHaveLength(3);
    // Once by settlement for its championship finishes, and once by the results email job it queued.
    expect(finalPlaceReads(jobStatements, contestId)).toBe(2);
    await expect(contestEmails(contestId)).resolves.toEqual([{ templateKey: 'CONTEST_RESULTS', recipientUserId: commissionerId }]);
    // A retry of the email job queues nothing twice: each email is recorded once for its contest and recipient.
    await enqueueOne(integrationBackgroundJobs().queue, BackgroundJobType.CONTEST_SETTLED_EMAILS, { contestId });
    await drainBackgroundJobs();
    await expect(contestEmails(contestId)).resolves.toEqual([{ templateKey: 'CONTEST_RESULTS', recipientUserId: commissionerId }]);
  });

  it('sends the same statements to save a game\'s result with three squares contests on it as with one', async () => {
    const one = await squaresContestUnderWay({ gameFinished: false });
    const three = await squaresContestUnderWay({ gameFinished: false, contests: 3 });
    const result = (eventId: string, headers: InjectOptions['headers']): InjectOptions => ({
      method: 'PUT', url: `/api/v1/events/${eventId}/bracket/rounds/1/matches/1/result`, headers, payload: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 27, awayScore: 31 }),
    });

    const withOne = await measureRequest(result(one.eventId, one.admin.headers));
    const withThree = await measureRequest(result(three.eventId, three.admin.headers));

    expect([withOne.response.statusCode, withThree.response.statusCode]).toEqual([200, 200]);
    expect(requestCounts(withThree.statements)).toEqual(requestCounts(withOne.statements));
    await drainBackgroundJobs();
    const statuses = await getPrisma().contest.findMany({ where: { id: { in: [...one.contestIds, ...three.contestIds] } }, select: { status: true } });
    expect(statuses.map(({ status }) => status)).toEqual(Array(4).fill(ContestStatus.COMPLETED));
  });

  it('settles each squares contest in its own job (#2691): one contest failing leaves the other Final, and its retry completes it once', async () => {
    const { admin, eventId, contestIds } = await squaresContestUnderWay({ gameFinished: false, contests: 2 });
    const [first, second] = contestIds;
    const failing = failSecondContestCompletionOnce(second);

    try {
      await measureRequest({ method: 'PUT', url: `/api/v1/events/${eventId}/bracket/rounds/1/matches/1/result`, headers: admin.headers, payload: resultBody({ winnerSide: MatchSide.AWAY, homeScore: 27, awayScore: 31 }) });
      await drainBackgroundJobs();

      await expect(getPrisma().backgroundJob.findFirst({ where: { type: 'SETTLE_GAME_CONTESTS' }, select: { status: true } })).resolves.toEqual({ status: 'SUCCEEDED' });
      const contestJobs = await getPrisma().backgroundJob.findMany({ where: { type: 'SETTLE_GAME_CONTEST' }, select: { status: true, attempts: true, lastError: true, payload: true } });
      expect(Object.fromEntries(contestJobs.map(({ payload, ...job }) => [(payload as { contestId: string }).contestId, job]))).toEqual({
        [first]: { status: 'SUCCEEDED', attempts: 1, lastError: null },
        [second]: { status: 'QUEUED', attempts: 1, lastError: expect.stringContaining('connection lost') },
      });
      await expect(contestStatuses(contestIds)).resolves.toEqual([[first, ContestStatus.COMPLETED], [second, ContestStatus.ACTIVE]]);

      // The retry, made due now rather than after its backoff.
      await getPrisma().backgroundJob.updateMany({ where: { type: 'SETTLE_GAME_CONTEST', status: 'QUEUED' }, data: { runAt: new Date() } });
      await drainBackgroundJobs();

      await expect(contestStatuses(contestIds)).resolves.toEqual([[first, ContestStatus.COMPLETED], [second, ContestStatus.COMPLETED]]);
      const winners = await getPrisma().contestSquaresWinner.groupBy({ by: ['contestId'], where: { contestId: { in: contestIds } }, _count: true, orderBy: { contestId: 'asc' } });
      expect(winners).toHaveLength(2);
      const emailJobs = await getPrisma().backgroundJob.findMany({ where: { type: 'CONTEST_SETTLED_EMAILS' }, select: { payload: true } });
      expect(emailJobs.map(({ payload }) => (payload as { contestId: string }).contestId).sort()).toEqual([...contestIds].sort());
    } finally {
      failing.mockRestore();
    }
  });
});

/**
 * A root admin setting the event's one slot to a status (#2013): the way an event is finished or
 * cancelled by hand, its event following in the same request.
 */
async function slotStatusRequest(headers: Record<string, string>, eventId: string, toStatus: 'COMPLETED' | 'CANCELLED'): Promise<InjectOptions> {
  const { sportLeagueSeasonCompetitionSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
  return { method: 'POST', url: `/api/v1/events/${eventId}/slots/${sportLeagueSeasonCompetitionSlotId}/status`, headers, payload: { toStatus } };
}

describe('Finishing an event (#1355, #1448, 18.A)', () => {
  it('answers an event\'s status change with a fixed set of statements that settles nothing, then settles its contest in the job, reading its final places once for its championship finishes and once for its results email', async () => {
    const { admin, eventId, contestId, commissionerId } = await squaresContestUnderWay({ gameFinished: true, contestType: 'SURVIVOR' });

    const { response, statements } = await measureRequest(await slotStatusRequest(admin.headers, eventId, 'COMPLETED'));

    expect(response.statusCode).toBe(200);
    // The request moves the slot, the event, the slot's Season competition and its phase (#3111),
    // and writes the jobs that follow them; it settles nothing.
    expect((await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId } })).status).toBe(ContestStatus.ACTIVE);
    const { sportLeagueSeasonCompetitionSlotId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportEventId: eventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
    const { seasonCompetition } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
      where: { id: sportLeagueSeasonCompetitionSlotId },
      select: { seasonCompetition: { select: { status: true, seasonPhase: { select: { status: true } } } } },
    });
    expect(seasonCompetition).toEqual({ status: 'COMPLETED', seasonPhase: { status: 'COMPLETED' } });
    expect(requestCounts(statements)).toEqual(PINNED_TRANSITION_COUNTS);
    await expect(getPrisma().backgroundJob.findMany({ select: { type: true, payload: true }, orderBy: { type: 'asc' } })).resolves.toEqual([
      // Ordered as the job types are declared: the event's, then the slot's, which is settled
      // (18.A). Its contests went live at their lock, never at a status (#3078).
      { type: 'REBUILD_LEADERBOARDS', payload: { subject: 'EVENT', id: eventId } },
      // The completed slot asks for its league's player ratings again (#2028).
      { type: 'RATE_LEAGUE_PLAYERS', payload: { sportLeagueId: expect.any(String) } },
      // The completed slot settles its contests in a job of its own (18.A).
      { type: 'SETTLE_SLOT_CONTESTS', payload: { seasonSlotId: expect.any(String), sportEventId: eventId, settleAt: expect.any(String) } },
      // The completed slot can be the last one a cup waits on (#2036).
      { type: 'CROWN_DUE_CUPS', payload: { of: 'SEASON_SLOT', sportLeagueId: expect.any(String), seasonSlotId: expect.any(String) } },
    ]);

    const { statements: jobStatements } = await recordStatements(() => drainBackgroundJobs());

    expect((await getPrisma().contest.findUniqueOrThrow({ where: { id: contestId } })).status).toBe(ContestStatus.COMPLETED);
    // Once by settlement for its championship finishes, and once by the results email job it queued.
    expect(finalPlaceReads(jobStatements, contestId)).toBe(2);
    // The settle job's contest wrote its final results email job, which queued the email, and the
    // settlement's frozen week asked for one more rebuild of the event's boards after the status
    // change's own, and its completion the rebuild of its own boards. No event closes a
    // championship year (#2666).
    await expect(getPrisma().backgroundJob.findMany({ select: { type: true, status: true }, orderBy: { type: 'asc' } })).resolves.toEqual([
      { type: 'CONTEST_SETTLED_EMAILS', status: 'SUCCEEDED' },
      { type: 'REBUILD_LEADERBOARDS', status: 'SUCCEEDED' },
      { type: 'REBUILD_LEADERBOARDS', status: 'SUCCEEDED' },
      { type: 'REBUILD_LEADERBOARDS', status: 'SUCCEEDED' },
      // This app runs no rating either, so the completed slot's rating of its league waits.
      { type: 'RATE_LEAGUE_PLAYERS', status: 'QUEUED' },
      // The slot's settle job, and the one settle job it queued for its one contest (18.A).
      { type: 'SETTLE_SLOT_CONTESTS', status: 'SUCCEEDED' },
      { type: 'SETTLE_CONTEST', status: 'SUCCEEDED' },
      // The completed slot and the contest gone final each look for a cup due to crown (#2036). No
      // open cup covers the slot, so its run queues no cup's run and leaves no row (#2915).
      { type: 'CROWN_DUE_CUPS', status: 'SUCCEEDED' },
    ]);
    await expect(contestEmails(contestId)).resolves.toEqual([{ templateKey: 'CONTEST_RESULTS', recipientUserId: commissionerId }]);
  });

  it('sends the same statements to finish an event with three contests as with one, as their settling is the job\'s', async () => {
    const one = await squaresContestUnderWay({ gameFinished: true, contestType: 'SURVIVOR' });
    const three = await squaresContestUnderWay({ gameFinished: true, contests: 3, contestType: 'SURVIVOR' });

    const [withOne, withThree] = [
      await measureRequest(await slotStatusRequest(one.admin.headers, one.eventId, 'COMPLETED')),
      await measureRequest(await slotStatusRequest(three.admin.headers, three.eventId, 'COMPLETED')),
    ];

    expect([withOne.response.statusCode, withThree.response.statusCode]).toEqual([200, 200]);
    expect(requestCounts(withThree.statements)).toEqual(requestCounts(withOne.statements));
    await drainBackgroundJobs();
    const statuses = await getPrisma().contest.findMany({ where: { id: { in: [...one.contestIds, ...three.contestIds] } }, select: { status: true } });
    expect(statuses.map(({ status }) => status)).toEqual(Array(4).fill(ContestStatus.COMPLETED));
  });

  it('leaves no contest half settled when one contest\'s settle job fails: its retry completes it once, and the one already completed keeps its result', async () => {
    const { admin, eventId, contestIds } = await squaresContestUnderWay({ gameFinished: true, contests: 2, contestType: 'SURVIVOR' });
    const [first, second] = contestIds;
    const failing = failSecondContestCompletionOnce(second);
    const settled = () => getPrisma().contest.findMany({
      where: { id: { in: contestIds } },
      select: { id: true, status: true, endsAt: true },
      orderBy: { name: 'asc' },
    });

    try {
      await measureRequest(await slotStatusRequest(admin.headers, eventId, 'COMPLETED'));
      await drainBackgroundJobs();

      // Each contest settles in its own job: the second's failed and waits for its retry.
      const secondJob = async () => expectDefined((await getPrisma().backgroundJob.findMany({ where: { type: 'SETTLE_CONTEST' }, select: { payload: true, status: true, attempts: true, lastError: true } }))
        .find(({ payload }) => (payload as { contestId: string }).contestId === second));
      const afterFailure = await secondJob();
      expect({ status: afterFailure.status, attempts: afterFailure.attempts, lastError: afterFailure.lastError })
        .toEqual({ status: 'QUEUED', attempts: 1, lastError: expect.stringContaining('connection lost') });
      const [firstSettled, secondUnsettled] = await settled();
      expect([firstSettled.status, secondUnsettled.status]).toEqual([ContestStatus.COMPLETED, ContestStatus.ACTIVE]);

      // The retry, made due now rather than after its backoff.
      await getPrisma().backgroundJob.updateMany({ where: { type: 'SETTLE_CONTEST' }, data: { runAt: new Date() } });
      await drainBackgroundJobs();

      await expect(settled()).resolves.toEqual([
        { id: first, status: ContestStatus.COMPLETED, endsAt: firstSettled.endsAt },
        { id: second, status: ContestStatus.COMPLETED, endsAt: firstSettled.endsAt },
      ]);
      // Each contest was completed, and told of its results, once.
      const emailJobs = await getPrisma().backgroundJob.findMany({ where: { type: 'CONTEST_SETTLED_EMAILS' }, select: { payload: true } });
      expect(emailJobs.map(({ payload }) => (payload as { contestId: string }).contestId).sort()).toEqual([...contestIds].sort());
      await expect(secondJob()).resolves.toMatchObject({ status: 'SUCCEEDED', attempts: 2 });
    } finally {
      failing.mockRestore();
    }
  });
});

/**
 * A released event a week out and the week after it, with OPEN contests on both: one in the first
 * league, and with `contests: 3`, two there and one in a second league. A cancellation of the first
 * leaves each contest a week to play, so each is told (C7).
 */
async function openContestsOnScheduledEvent(options: { contests: 1 | 3 }) {
  const prisma = getPrisma();
  const admin = await createTestUser({ isRootAdmin: true });
  const suffix = randomUUID().slice(0, 8);
  const event = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL })), name: `Read Once Changed ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) }] });
  const nextWeek = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma, { sport: Sport.FOOTBALL })), name: `Read Once Next Week ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000) }] });
  const leagues = options.contests === 1 ? [await leagueWithTeam()] : [await leagueWithTeam(), await leagueWithTeam()];
  const contestIds: string[] = [];
  for (let number = 1; number <= options.contests; number++) {
    const { leagueId } = expectDefined(leagues[number === 3 ? 1 : 0]);
    const contest = await prisma.contest.create({
      data: {
        leagueId,
        ...(await contestOnEvents(prisma, [event.id, nextWeek.id])),
        name: `Read Once Changed ${suffix} ${number}`,
        status: 'OPEN',
        contestType: ContestType.PICK_EM,
        openedAt: new Date(),
      },
    });
    contestIds.push(contest.id);
  }
  return { admin, eventId: event.id, startDate: event.startDate, contestIds, commissionerIds: leagues.map(({ commissioner }) => commissioner.user.id) };
}

/**
 * An admin's cancellation of the event. An admin no longer moves the start of an event that holds
 * a contest: the contest covers its Season slots, so its dates are its slots' (#2014). The sync's
 * move, which tells its leagues, is pinned in the event service's unit tests. Postponement is a
 * Game's, from the feed (#2013), so the change an admin makes that tells leagues is a cancellation.
 */
type EventChangeRequest = (seeded: Awaited<ReturnType<typeof openContestsOnScheduledEvent>>) => Promise<InjectOptions>;
const cancel: EventChangeRequest = ({ admin, eventId }) => slotStatusRequest(admin.headers, eventId, 'CANCELLED');
/**
 * What an admin's cancellation sends (#1458): the event and its answer, then one read of the
 * contests told and one insert of their email jobs, the settle job and the event's leaderboard
 * rebuild job, written with the status (#1466). No league, member or entry is read, so the count is
 * the same however many contests, in however many leagues, the event holds.
 */
const PINNED_CANCEL_COUNTS: Array<[string, number]> = [
  // The slot's follow-ups, written with it, then the event's, written with its status.
  ['INSERT background_jobs', 2],
  ['SELECT contest_draws', 1],
  // The contests' own read of the Season slots they cover (#2014).
  ['SELECT contest_season_slots', 1],
  ['SELECT contest_squares_draws', 1],
  ['SELECT contest_squares_games', 1],
  // The contests told, and the answer's consequence (#3300): the contests the slot settles and
  // those that finish with it, two bounded counts.
  ['SELECT contests', 3],
  // The contests' league, read with them: an inactive league's contests take no changes (#2692);
  // and the consequence's leagues, two bounded counts (#3300).
  ['SELECT leagues', 3],
  // Each read of an event takes its provider ids, Round rows, slots and Season: the event, and
  // the contests' other events, to tell which contests the cancellation leaves a week to play.
  ['SELECT sport_event_provider_mappings', 3],
  // Those event reads' Round rows, and the event's slots read once with their rounds' Matches'
  // statuses in one read (#2013, #2371), which the slot route checks the slot against. The
  // contests' covered slots are put in play order by their definitions' places, read with the
  // phases below, not by their rounds (#2287).
  ['SELECT sport_event_rounds', 5],
  // The slot definitions the events play, read with them (#2010), and the slots its contests cover (#2014).
  ['SELECT sport_event_slots', 6],
  // The event reads, and the event's row lock the slot move takes before it reads the slot (#3080).
  ['SELECT sport_events', 4],
  // Each event's slot takes its definition and its place in play (#2006), and the contests' covered
  // slots take theirs, read together for every contest (#2014 part B).
  ['SELECT sport_league_competition_slots', 5],
  ['SELECT sport_league_competitions', 4],
  ['SELECT sport_league_phases', 4], // one more: the contests' covered slots' phases, their place in play (#2287)
  ['SELECT sport_league_season_competition_slots', 6], // the event reads' and the contests' Season slots
  // The cancelled slot's competition and its phase, read in the request (#3111); neither moves here.
  ['SELECT sport_league_season_competitions', 1],
  ['SELECT sport_league_season_phases', 1],
  ['SELECT sport_league_seasons', 4], // a sport is read through its event's Season and league (#2042, #2004), kept as the game result's pin says (#2089)
  ['SELECT sport_league_sync_providers', 3], // each league read reads its per-kind sync providers (#3288)
  ['SELECT sport_leagues', 4],
  ['SELECT sports', 4],
  // The settle resolves the slot's own SLOT_NOT_SETTLED finding in its transaction (#3301): one guarded write, none open here.
  ['SELECT users', 1], // the unit of work's hold on its actor's account, its first lock (#3580)
  ['UPDATE provider_sync_findings', 1],
  ['UPDATE sport_events', 1],
  ['UPDATE sport_league_season_competition_slots', 1],
];

describe('Cancelling an event whose email jobs cannot be written (#1464)', () => {
  it('leaves the event SCHEDULED, and answers with an error, when its cancellation\'s email jobs fail to write, so nobody is left untold', async () => {
    const seeded = await openContestsOnScheduledEvent({ contests: 1 });

    const response = await withBackgroundJobsFailing('CONTEST_EVENT_CHANGED_EMAILS', async () => getApp().inject(await cancel(seeded)));

    expect(response.statusCode).toBe(500);
    await expect(getPrisma().sportEvent.findUniqueOrThrow({ where: { id: seeded.eventId }, select: { status: true } }))
      .resolves.toEqual({ status: 'SCHEDULED' });
  });
});

describe('Cancelling an event (#1458)', () => {
  it('answers an admin\'s cancellation with a fixed set of statements that builds no email, writing one email job per contest for the job runner', async () => {
    const seeded = await openContestsOnScheduledEvent({ contests: 3 });

    const { response, statements } = await measureRequest(await cancel(seeded));

    expect(response.statusCode).toBe(200);
    expect(requestCounts(statements)).toEqual(PINNED_CANCEL_COUNTS);
    const jobs = await getPrisma().backgroundJob.findMany({ where: { type: 'CONTEST_EVENT_CHANGED_EMAILS' }, select: { payload: true } });
    expect(jobs).toHaveLength(3);
    expect(jobs.map(({ payload }) => (payload as { contestId: string }).contestId).sort()).toEqual([...seeded.contestIds].sort());

    await drainBackgroundJobs();

    // Each contest's job tells that contest's own league: its commissioner, once per contest.
    for (const [index, contestId] of seeded.contestIds.entries()) {
      await expect(contestEmails(contestId)).resolves.toEqual([
        { templateKey: 'CONTEST_EVENT_CHANGED', recipientUserId: seeded.commissionerIds[index === 2 ? 1 : 0] },
      ]);
    }
  });

  it('sends the same statements to cancel an event with three contests across two leagues as with one', async () => {
    const one = await openContestsOnScheduledEvent({ contests: 1 });
    const three = await openContestsOnScheduledEvent({ contests: 3 });

    const withOne = await measureRequest(await cancel(one));
    const withThree = await measureRequest(await cancel(three));

    expect([withOne.response.statusCode, withThree.response.statusCode]).toEqual([200, 200]);
    expect(requestCounts(withThree.statements)).toEqual(requestCounts(withOne.statements));
  });
});
