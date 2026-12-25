import { AdminEntryReach } from '@poolmaster/shared/domain';
import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideRemoval, AdminOverrideStatus, AdminOverrideSubject, ParticipantType, ProviderSyncFindingAction, SeasonScheduleState, SeasonSlotStatus, Sport, StartPrecision, ProviderCode } from '@poolmaster/shared/domain';
import {
  acknowledgeAdminOverrideReplaced,
  enterGameKickoff,
  getAdminOverride,
  getSportLeagueSeasonScheduleState,
  listSeasonSlotStatusMoves,
  setSeasonSlotStatus,
  keepAdminOverride,
  listStandingAdminOverrides,
  listUpcomingStarts,
  putBackAdminOverrideValue,
  removeAdminOverride,
  setSportLeagueSeasonScheduleState,
  updateEvent,
  updateEventParticipants,
} from '@poolmaster/contract/sdk';
import { linkedProviderEvent } from '../support/event-edition';
import { participantLeagueIdForSport } from '../support/participant-league';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { createMatchRow } from '../support/match-rows';
import { syncLeagueTo, syncMappingIdOf } from '../support/league-sync';
import { sportPlay } from '../support/sport-play';
import { sportRowKeys } from '../support/sport-rows';
import { dateSyncedSlot, deleteTestSportLeagues, testSlotIdIn } from '../support/test-slots';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { deleteFieldRowsAndOverrides, deleteMatchesAndOverrides } from '../support/override-held-deletes';

// A root admin's override of a fact the feed also writes (#3281), through the SDK: a kickoff the
// feed has not sent is filled with a note, Upcoming starts names the override, the override
// says what removing it would do, and removing it does exactly that.

const HOUR = 60 * 60 * 1000;
const createdSportLeagueIds: string[] = [];
const createdParticipantIds: string[] = [];

afterEach(async () => {
  // Its events first: an event's slot holds on to the Season slot the league's cleanup deletes. Its
  // matches and field rows go with their overrides, whose keys restrict a bare delete (#3499,
  // #3500), and the golfers made for them go before it.
  const ofLeagues = { sportEvent: { sportLeagueId: { in: createdSportLeagueIds } } };
  await deleteMatchesAndOverrides(getFunctionalPrisma(), ofLeagues);
  await getFunctionalPrisma().sportEventRound.deleteMany({ where: ofLeagues });
  await deleteFieldRowsAndOverrides(getFunctionalPrisma(), ofLeagues);
  await getFunctionalPrisma().participant.deleteMany({ where: { id: { in: createdParticipantIds.splice(0) } } });
  // An event's own overrides restrict its delete too (#3285).
  await getFunctionalPrisma().adminOverride.deleteMany({ where: ofLeagues });
  await getFunctionalPrisma().sportEvent.deleteMany({ where: { sportLeagueId: { in: createdSportLeagueIds } } });
  await deleteTestSportLeagues(getFunctionalPrisma(), createdSportLeagueIds.splice(0));
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

/** A synced league's Game in a slot starting in two hours, whose kickoff the feed has not sent. */
async function gameWithNoKickoff() {
  const database = getFunctionalPrisma();
  const startsAt = new Date(Date.now() + 2 * HOUR);
  const sport = await database.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const league = await database.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(database)), ...sportPlay(sport.sport), sportId: sport.id, name: `FAPI Override League ${randomUUID().slice(0, 8)}`, isActive: true },
  });
  createdSportLeagueIds.push(league.id);
  await syncLeagueTo(database, league.id, 'nfl');
  const event = await linkedProviderEvent(database, { providerCode: ProviderCode.BALLDONTLIE, externalId: `override-${randomUUID()}`, name: 'Override Week', startDate: startsAt, sportLeagueId: league.id });
  const slot = await database.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportLeagueSeasonCompetitionSlotId: true } });
  await dateSyncedSlot(database, slot.sportLeagueSeasonCompetitionSlotId, { startsAt, endsAt: new Date(startsAt.getTime() + 4 * HOUR) });
  const round = await database.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, roundNumber: 1 }, select: { id: true } });
  const match = await createMatchRow(database, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: slot.id, matchNumber: 1, teams: [null, null], isNeutralSite: false, scheduledDate: null });
  const game = await database.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id, gameNumber: 1 }, select: { id: true } });
  return { eventId: event.id, gameId: game.id, kickoff: new Date(startsAt.getTime() + HOUR / 2) };
}

/** A synced PGA TOUR league's event with one golfer on its field, whose odds the feed has not sent. */
async function golferWithNoOdds() {
  const database = getFunctionalPrisma();
  const sport = await database.sport.upsert({ where: { sport: Sport.GOLF }, create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) }, update: {} });
  const league = await database.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(database)), ...sportPlay(sport.sport), sportId: sport.id, name: `FAPI Field Override Tour ${randomUUID().slice(0, 8)}`, isActive: true },
  });
  createdSportLeagueIds.push(league.id);
  await syncLeagueTo(database, league.id, 'pga');
  const event = await linkedProviderEvent(database, { providerCode: ProviderCode.BALLDONTLIE, externalId: `field-override-${randomUUID()}`, name: 'Override Open', startDate: new Date(Date.now() + 48 * HOUR), sportLeagueId: league.id });
  const golfer = await database.participant.create({ data: { sportLeagueId: await participantLeagueIdForSport(database, Sport.GOLF), participantType: ParticipantType.INDIVIDUAL, name: 'Override Golfer' }, select: { id: true } });
  createdParticipantIds.push(golfer.id);
  const row = await database.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: golfer.id, ranking: 1 }, select: { id: true } });
  return { eventId: event.id, rowId: row.id };
}

describe('SDK Functional: a root admin\'s override of a fed value', () => {
  it('fills a kickoff the feed has not sent with a note, reads the override Upcoming starts names with what removing it would do, and removing it clears the kickoff and answers that same consequence', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Override Root Admin' });
    await promoteToRootAdmin(admin);
    const { eventId, gameId, kickoff } = await gameWithNoKickoff();

    await enterGameKickoff({ client: admin.client, path: { eventId, gameId }, body: { kickoff: kickoff.toISOString(), note: 'The league published it.' } });
    const starts = await listUpcomingStarts({ client: admin.client });
    const row = starts.data.slots.flatMap((slot) => slot.games).find((game) => game.id === gameId);
    const overrideId = row?.kickoffOverrideId ?? '';
    const read = (await getAdminOverride({ client: admin.client, path: { overrideId } })).data.adminOverride;
    const removed = (await removeAdminOverride({ client: admin.client, path: { overrideId } })).data;
    const after = (await getAdminOverride({ client: admin.client, path: { overrideId } })).data.adminOverride;

    expect(row).toMatchObject({ kickoff: kickoff.toISOString(), kickoffOverrideId: read.id });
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
    // The event's Season has the provider's id for it, so its events sync can run.
    const database = getFunctionalPrisma();
    const { sportLeagueId, sportLeagueSeasonId } = await database.sportEvent.findUniqueOrThrow({ where: { id: eventId }, select: { sportLeagueId: true, sportLeagueSeasonId: true } });
    const sportLeagueProviderMappingId = await syncMappingIdOf(database, sportLeagueId);
    if (sportLeagueProviderMappingId === null) throw new Error('fixture: the league has no events provider');
    await database.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId, sportLeagueSeasonId, sportLeagueProviderMappingId, providerSeasonId: 'fapi-season' } });
    const note = 'The tour renamed it this week.';

    const forbidden = await updateEvent({ throwOnError: false, client: member.client, path: { eventId }, body: { name: 'Renamed By Anyone', note } });
    const noNote = await updateEvent({ throwOnError: false, client: admin.client, path: { eventId }, body: { name: 'The Override Open' } });
    const corrected = (await updateEvent({ client: admin.client, path: { eventId }, body: { name: 'The Override Open', note } })).data;
    const standing = (await listStandingAdminOverrides({ client: admin.client })).data.rows.flatMap((row) => row.standingOverrides).find((each) => each.where.subject === AdminOverrideSubject.EVENT && each.where.sportEvent.id === eventId);
    const read = (await getAdminOverride({ client: admin.client, path: { overrideId: standing?.id ?? '' } })).data.adminOverride;
    const removed = (await removeAdminOverride({ client: admin.client, path: { overrideId: read.id } })).data;

    expectFunctionalError(forbidden, { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
    expectFunctionalError(noNote, { status: 422, code: 'ADMIN_OVERRIDE_NOTE_REQUIRED' });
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
