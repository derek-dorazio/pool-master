import { randomUUID } from 'node:crypto';
import { AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, AdminOverrideSubject, ProviderSyncFindingAction, Sport, StartPrecision, ProviderCode } from '@poolmaster/shared/domain';
import {
  acknowledgeAdminOverrideReplaced,
  enterGameKickoff,
  getAdminOverride,
  keepAdminOverride,
  listStandingAdminOverrides,
  listUpcomingStarts,
  putBackAdminOverrideValue,
  removeAdminOverride,
} from '@poolmaster/contract/sdk';
import { linkedProviderEvent } from '../support/event-edition';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { createMatchRow } from '../support/match-rows';
import { syncLeagueTo } from '../support/league-sync';
import { sportPlay } from '../support/sport-play';
import { sportRowKeys } from '../support/sport-rows';
import { dateSyncedSlot, deleteTestSportLeagues } from '../support/test-slots';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';

// A root admin's override of a fact the feed also writes (#3281), through the SDK: a kickoff the
// feed has not sent is filled with a note, Upcoming starts names the override, the override
// says what removing it would do, and removing it does exactly that.

const HOUR = 60 * 60 * 1000;
const createdSportLeagueIds: string[] = [];

afterEach(async () => {
  // Its events first: an event's slot holds on to the Season slot the league's cleanup deletes.
  const ofLeagues = { sportEvent: { sportLeagueId: { in: createdSportLeagueIds } } };
  await getFunctionalPrisma().sportEventRoundMatch.deleteMany({ where: ofLeagues });
  await getFunctionalPrisma().sportEventRound.deleteMany({ where: ofLeagues });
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
      actions: [{ action: ProviderSyncFindingAction.REMOVE_OVERRIDE, clearsValue: true, feedValue: null, automaticResettle: null }],
    });
    expect(removed).toEqual({ adminOverrideId: overrideId, sportEventId: eventId, consequence: read.actions[0], resettleQueued: null });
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

    const standing = (await listStandingAdminOverrides({ client: admin.client })).data.standingOverrides.find(({ where }) => where.subject === AdminOverrideSubject.GAME && where.gameId === gameId);
    await removeAdminOverride({ client: admin.client, path: { overrideId: standing?.id ?? '' } });
    const after = (await listStandingAdminOverrides({ client: admin.client })).data.standingOverrides.filter(({ where }) => where.subject === AdminOverrideSubject.GAME && where.gameId === gameId);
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
});
