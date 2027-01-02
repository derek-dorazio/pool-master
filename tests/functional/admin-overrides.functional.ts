import { refusedFieldOf } from '@poolmaster/contract/error-details';
import { AdminEntryReach } from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideRemoval, AdminOverrideStatus, AdminOverrideSubject, ProviderSyncFindingAction, SeasonScheduleState, SeasonSlotStatus, Sport, StartPrecision } from '@poolmaster/shared/domain';
import {
  acknowledgeAdminOverrideReplaced,
  enterGameKickoff,
  getAdminOverride,
  getEventSchedule,
  getSportLeagueSeasonScheduleState,
  listSeasonSlotStatusMoves,
  setSeasonSlotStatus,
  keepAdminOverride,
  listStandingAdminOverrides,
  putBackAdminOverrideValue,
  removeAdminOverride,
  setSportLeagueSeasonScheduleState,
  updateEvent,
  updateEventParticipants,
} from '@poolmaster/contract/sdk';
import { testSlotIdIn } from '../support/test-slots';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { loadedGolfTournament } from './loaded-golf';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { SportEventScheduleResponseSchema } from '@poolmaster/shared/dto';
import { deleteTestDataLeagues, headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague } from '../support/test-data-league';
import { unmappedSlotFor } from '../support/sync-slots';
import { awaitLeagueJobsStopped, cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';

// A root admin's override of a fact the feed also writes (#3281), through the SDK: a kickoff the
// feed has not sent is filled with a note, Upcoming starts names the override, the override
// says what removing it would do, and removing it does exactly that.

// The loaded leagues, whose syncs a removed override queues: the clean-up waits for them, then
// `deleteTestDataLeagues` takes them with their events, fields, games and overrides.
const loadedSportLeagueIds: string[] = [];

afterEach(async () => {
  await cleanupFunctionalData();
  await awaitLeagueJobsStopped(loadedSportLeagueIds.splice(0));
  await deleteTestDataLeagues(getFunctionalPrisma());
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

/**
 * A loaded league's Game tomorrow, whose kickoff the feed has not sent: its documents state only its
 * day (#3291). Its kickoff to fill is that day's 18:00, inside Upcoming starts' two days.
 */
async function gameWithNoKickoff() {
  const database = getFunctionalPrisma();
  const loader = await buildRegisteredUser({ displayName: 'Override Loader' });
  await promoteToRootAdmin(loader);
  const run = randomUUID().slice(0, 8);
  const league = await testDataLeague(database, { sport: Sport.FOOTBALL, name: `FAPI Override League ${run}` });
  loadedSportLeagueIds.push(league.sportLeagueId);
  const { key: slotKey } = await unmappedSlotFor(database, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId] });
  const calendar = testDataCalendar(1);
  const teams = ['Owls', 'Hawks'].map((team) => ({ externalId: team, name: `${team} ${run}` }));
  const week = {
    externalId: 'override-week',
    name: 'Override Week',
    slotKeys: [slotKey],
    startDay: calendar.day(0),
    endDay: calendar.day(0),
    field: teams.map((team, index) => ({ externalId: team.externalId, ranking: index + 1 })),
    matches: [{ slotKey, games: [{ externalId: 'override-game', gameNumber: 1, start: { day: calendar.day(0) }, homeTeam: 'Owls', awayTeam: 'Hawks' }] }],
  };
  await headToHeadSeason(league, calendar, { teams, events: [week] }).load(loader.client);
  const eventId = await loadedEventId(loader.client, league, week.externalId);
  const game = await database.sportEventRoundMatchGame.findFirstOrThrow({ where: { match: { sportEventId: eventId } }, select: { id: true } });
  return { eventId, gameId: game.id, kickoff: calendar.moved(calendar.at(0, 18)) };
}

/** A loaded tour's event with one golfer on its field, whose odds the feed has not sent (#3291). */
async function golferWithNoOdds() {
  const tournament = await loadedGolfTournament({ eventName: 'Override Open', golferNames: [`Override Golfer ${randomUUID().slice(0, 8)}`] });
  loadedSportLeagueIds.push(tournament.sportLeagueId);
  return { eventId: tournament.sportEventId, rowId: expectDefined(tournament.participants[0]).sportEventParticipantId };
}

describe('SDK Functional: a root admin\'s override of a fed value', () => {
  // Upcoming starts naming the override is held by tests/integration/core-api/upcoming-starts.integration.ts:
  // a loaded game is a test event's, which Upcoming starts leaves out by design (`REAL_EVENT`), and
  // a vendor's game reaches a functional run only as rows written by hand (#3291).
  it('fills a kickoff the feed has not sent with a note, lists the override standing with what removing it would do, and removing it clears the kickoff and answers that same consequence', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Override Root Admin' });
    await promoteToRootAdmin(admin);
    const { eventId, gameId, kickoff } = await gameWithNoKickoff();

    await enterGameKickoff({ client: admin.client, path: { eventId, gameId }, body: { kickoff: kickoff.toISOString(), note: 'The league published it.' } });
    const standing = (await listStandingAdminOverrides({ client: admin.client })).data.rows.flatMap((row) => row.standingOverrides).find(({ where }) => where.subject === AdminOverrideSubject.GAME && where.gameId === gameId);
    const overrideId = standing?.id ?? '';
    const filled = expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: admin.client, path: { eventId } })).data).matches.flatMap((match) => match.games).find((game) => game.id === gameId);
    const read = (await getAdminOverride({ client: admin.client, path: { overrideId } })).data.adminOverride;
    const removed = (await removeAdminOverride({ client: admin.client, path: { overrideId } })).data;
    const after = (await getAdminOverride({ client: admin.client, path: { overrideId } })).data.adminOverride;

    expect(filled?.scheduledDate).toBe(kickoff.toISOString());
    expect(read).toMatchObject({
      id: overrideId,
      fact: AdminOverrideFact.GAME_KICKOFF,
      kind: AdminOverrideKind.FILL,
      status: AdminOverrideStatus.OPEN,
      note: 'The league published it.',
      value: { fact: AdminOverrideFact.GAME_KICKOFF, kickoff: kickoff.toISOString(), precision: StartPrecision.DATE_TIME },
      actions: [{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null }],
    });
    expect(removed).toEqual({ adminOverrideId: overrideId, where: { subject: AdminOverrideSubject.GAME, sportEventId: eventId, gameId }, consequence: read.actions[0], resettleQueued: null });
    expect(after).toMatchObject({ status: AdminOverrideStatus.CLOSED, actions: [] });
    await expect(getFunctionalPrisma().sportEventRoundMatch.findFirstOrThrow({ where: { sportEventId: eventId }, select: { scheduledDate: true } })).resolves.toEqual({ scheduledDate: null });
  });

  it('refuses every action a removed override no longer offers with 409, an unknown override with 404, and a member who is not a root admin with 403', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Override Root Admin' });
    await promoteToRootAdmin(admin);
    const member = await buildRegisteredUser({ displayName: 'Override Member' });
    const { eventId, gameId, kickoff } = await gameWithNoKickoff();
    await enterGameKickoff({ client: admin.client, path: { eventId, gameId }, body: { kickoff: kickoff.toISOString(), note: 'The league published it.' } });
    const { id: overrideId } = await getFunctionalPrisma().adminOverride.findFirstOrThrow({ where: { sportEventRoundMatchGameId: gameId }, select: { id: true } });
    const forbidden = await removeAdminOverride({ throwOnError: false, client: member.client, path: { overrideId } });
    await removeAdminOverride({ client: admin.client, path: { overrideId } });
    const path = { overrideId };
    const body = { note: 'Mine was right.' };

    const refusals = [
      await removeAdminOverride({ throwOnError: false, client: admin.client, path }),
      await keepAdminOverride({ throwOnError: false, client: admin.client, path, body }),
      await putBackAdminOverrideValue({ throwOnError: false, client: admin.client, path, body }),
      await acknowledgeAdminOverrideReplaced({ throwOnError: false, client: admin.client, path }),
    ];
    const unknown = await getAdminOverride({ throwOnError: false, client: admin.client, path: { overrideId: randomUUID() } });

    expectFunctionalError(forbidden, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    for (const refusal of refusals) expectFunctionalError(refusal, { status: 409, code: 'ADMIN_OVERRIDE_ACTION_NOT_OFFERED' });
    expectFunctionalError(unknown, { status: 404, code: 'ADMIN_OVERRIDE_NOT_FOUND' });
  });

  it('lists a filled kickoff among the standing overrides with its league, event and value while it stands, drops it once removed, and refuses a member with 403', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Override Root Admin' });
    await promoteToRootAdmin(admin);
    const member = await buildRegisteredUser({ displayName: 'Override Member' });
    const { eventId, gameId, kickoff } = await gameWithNoKickoff();
    await enterGameKickoff({ client: admin.client, path: { eventId, gameId }, body: { kickoff: kickoff.toISOString(), note: 'The league published it.' } });

    const standing = (await listStandingAdminOverrides({ client: admin.client })).data.rows.flatMap((row) => row.standingOverrides).find(({ where }) => where.subject === AdminOverrideSubject.GAME && where.gameId === gameId);
    await removeAdminOverride({ client: admin.client, path: { overrideId: standing?.id ?? '' } });
    const after = (await listStandingAdminOverrides({ client: admin.client })).data.rows.flatMap((row) => row.standingOverrides).filter(({ where }) => where.subject === AdminOverrideSubject.GAME && where.gameId === gameId);
    const forbidden = await listStandingAdminOverrides({ throwOnError: false, client: member.client });

    expect(standing).toMatchObject({
      fact: AdminOverrideFact.GAME_KICKOFF,
      kind: AdminOverrideKind.FILL,
      status: AdminOverrideStatus.OPEN,
      sportLeague: { sport: Sport.FOOTBALL },
      where: { subject: AdminOverrideSubject.GAME, sportEvent: { id: eventId, name: 'Override Week' }, gameId },
      note: 'The league published it.',
      value: { fact: AdminOverrideFact.GAME_KICKOFF, kickoff: kickoff.toISOString(), precision: StartPrecision.DATE_TIME },
      lastSyncRunId: null,
      openFindingId: null,
    });
    expect(after).toEqual([]);
    expectFunctionalError(forbidden, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });

  it('fills an Event Field row\'s odds the feed has not sent with a note, reads the override with what removing it would do, and removing it clears the odds; a member is refused with 403', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Override Root Admin' });
    await promoteToRootAdmin(admin);
    const member = await buildRegisteredUser({ displayName: 'Override Member' });
    const { eventId, rowId } = await golferWithNoOdds();
    const body = { note: 'The tour published his odds.', participants: [{ sportEventParticipantId: rowId, oddsToWin: 25 }] };

    const forbidden = await updateEventParticipants({ throwOnError: false, client: member.client, path: { eventId }, body });
    await updateEventParticipants({ client: admin.client, path: { eventId }, body });
    const standing = (await listStandingAdminOverrides({ client: admin.client })).data.rows.flatMap((row) => row.standingOverrides).find(({ where }) => where.subject === AdminOverrideSubject.FIELD_ROW && where.sportEventParticipantId === rowId);
    const overrideId = standing?.id ?? '';
    const read = (await getAdminOverride({ client: admin.client, path: { overrideId } })).data.adminOverride;
    const removed = (await removeAdminOverride({ client: admin.client, path: { overrideId } })).data;

    expectFunctionalError(forbidden, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expect(standing).toMatchObject({ fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, where: { subject: AdminOverrideSubject.FIELD_ROW, sportEvent: { id: eventId, name: 'Override Open' }, sportEventParticipantId: rowId } });
    expect(read).toMatchObject({
      fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN,
      kind: AdminOverrideKind.FILL,
      status: AdminOverrideStatus.OPEN,
      where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: eventId, sportEventParticipantId: rowId },
      note: 'The tour published his odds.',
      value: { fact: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, oddsToWin: 25 },
      actions: [{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.CLEARS_VALUE, contestCount: null, automaticResettle: null }],
    });
    expect(removed).toEqual({ adminOverrideId: overrideId, where: { subject: AdminOverrideSubject.FIELD_ROW, sportEventId: eventId, sportEventParticipantId: rowId }, consequence: read.actions[0], resettleQueued: null });
    await expect(getFunctionalPrisma().sportEventParticipant.findUniqueOrThrow({ where: { id: rowId }, select: { oddsToWin: true } })).resolves.toEqual({ oddsToWin: null });
  });

  it('corrects a synced event\'s name with a note through the event edit, lists the correction named by its event with what removing it would do, and removing it answers that same consequence; a member is refused with 403 and a change without a note with 422 (#3285)', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Override Root Admin' });
    await promoteToRootAdmin(admin);
    const member = await buildRegisteredUser({ displayName: 'Override Member' });
    const { eventId } = await golferWithNoOdds();
    const note = 'The tour renamed it this week.';

    const forbidden = await updateEvent({ throwOnError: false, client: member.client, path: { eventId }, body: { name: 'Renamed By Anyone', note } });
    const noNote = await updateEvent({ throwOnError: false, client: admin.client, path: { eventId }, body: { name: 'The Override Open' } });
    const corrected = (await updateEvent({ client: admin.client, path: { eventId }, body: { name: 'The Override Open', note } })).data;
    const standing = (await listStandingAdminOverrides({ client: admin.client })).data.rows.flatMap((row) => row.standingOverrides).find((each) => each.where.subject === AdminOverrideSubject.EVENT && each.where.sportEvent.id === eventId);
    const read = (await getAdminOverride({ client: admin.client, path: { overrideId: standing?.id ?? '' } })).data.adminOverride;
    const removed = (await removeAdminOverride({ client: admin.client, path: { overrideId: read.id } })).data;

    expectFunctionalError(forbidden, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expectFunctionalError(noNote, { status: 422, code: 'ADMIN_OVERRIDE_NOTE_REQUIRED' });
    expect(refusedFieldOf(noNote.error?.error)).toBe('note');
    expect(corrected.event.name).toBe('The Override Open');
    expect(standing).toMatchObject({ fact: AdminOverrideFact.EVENT_NAME, kind: AdminOverrideKind.CORRECTION, note, where: { subject: AdminOverrideSubject.EVENT, sportEvent: { id: eventId } }, value: { fact: AdminOverrideFact.EVENT_NAME, name: 'The Override Open' } });
    expect(read.actions).toEqual([{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, removal: AdminOverrideRemoval.SYNCS_FEED, feedValue: null, automaticResettle: null }]);
    expect(removed).toMatchObject({ adminOverrideId: read.id, where: { subject: AdminOverrideSubject.EVENT, sportEventId: eventId }, consequence: read.actions[0] });
  });

  it('states a Season\'s schedule complete with a note, answering the consequence its read offered, lists it as a standing override named by its Season, and removing it leaves the Season unstated; a member is refused with 403 (#2644)', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Override Root Admin' });
    await promoteToRootAdmin(admin);
    const member = await buildRegisteredUser({ displayName: 'Override Member' });
    const { eventId } = await gameWithNoKickoff();
    const event = await getFunctionalPrisma().sportEvent.findUniqueOrThrow({ where: { id: eventId }, select: { sportLeagueId: true, sportLeagueSeasonId: true } });
    const path = { sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId };
    const body = { scheduleState: SeasonScheduleState.COMPLETE, note: 'The league published its last week.' };

    const offered = (await getSportLeagueSeasonScheduleState({ client: admin.client, path })).data;
    const forbidden = await setSportLeagueSeasonScheduleState({ throwOnError: false, client: member.client, path, body });
    const stated = (await setSportLeagueSeasonScheduleState({ client: admin.client, path, body })).data;
    const standing = (await listStandingAdminOverrides({ client: admin.client })).data.rows.flatMap((row) => row.standingOverrides).find((each) => each.id === stated.adminOverrideId);
    await removeAdminOverride({ client: admin.client, path: { overrideId: stated.adminOverrideId } });
    const after = (await getSportLeagueSeasonScheduleState({ client: admin.client, path })).data;

    expectFunctionalError(forbidden, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expect(offered).toMatchObject({ scheduleState: null, adminOverrideId: null });
    expect(stated).toEqual({ scheduleState: SeasonScheduleState.COMPLETE, adminOverrideId: standing?.id, entry: { reach: AdminEntryReach.SEASON_SCHEDULE, ...offered.completeConsequence } });
    expect(standing).toMatchObject({ fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, kind: AdminOverrideKind.FILL, where: { subject: AdminOverrideSubject.SEASON, sportLeagueSeason: { id: event.sportLeagueSeasonId } }, value: { fact: AdminOverrideFact.SEASON_SCHEDULE_STATE, scheduleState: SeasonScheduleState.COMPLETE } });
    expect(after).toEqual({ scheduleState: null, adminOverrideId: null, completeConsequence: offered.completeConsequence });
  });

  it('completes a real Season slot no event plays from its Season, answering the consequence its moves offered, and refuses a member with 403 (#2644)', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Override Root Admin' });
    await promoteToRootAdmin(admin);
    const member = await buildRegisteredUser({ displayName: 'Override Member' });
    const { eventId } = await gameWithNoKickoff();
    const prisma = getFunctionalPrisma();
    const event = await prisma.sportEvent.findUniqueOrThrow({ where: { id: eventId }, select: { sportLeagueId: true, sportLeagueSeasonId: true } });
    // A real slot of the Season the import made no event for.
    const seasonSlotId = await testSlotIdIn(prisma, event.sportLeagueId, event.sportLeagueSeasonId, new Date('2027-01-02T18:00:00Z'), new Date('2027-01-02T22:00:00Z'), false);
    const path = { sportLeagueId: event.sportLeagueId, sportLeagueSeasonId: event.sportLeagueSeasonId, seasonSlotId };

    const offered = (await listSeasonSlotStatusMoves({ client: admin.client, path })).data;
    const forbidden = await setSeasonSlotStatus({ throwOnError: false, client: member.client, path, body: { toStatus: SeasonSlotStatus.COMPLETED } });
    const set = (await setSeasonSlotStatus({ client: admin.client, path, body: { toStatus: SeasonSlotStatus.COMPLETED } })).data;
    const after = (await listSeasonSlotStatusMoves({ client: admin.client, path })).data;

    expectFunctionalError(forbidden, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expect(offered.moves.map((move) => move.toStatus)).toEqual([SeasonSlotStatus.COMPLETED, SeasonSlotStatus.CANCELLED]);
    expect(set).toEqual({ seasonSlotId, consequence: offered.moves[0] });
    expect(after.moves).toEqual([]);
    await expect(prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { status: true } })).resolves.toEqual({ status: SeasonSlotStatus.COMPLETED });
  });
});
