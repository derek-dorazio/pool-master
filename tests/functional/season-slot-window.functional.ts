import { randomUUID } from 'node:crypto';
import { setSeasonSlotWindow } from '@poolmaster/shared/generated/hey-api';
import { SeasonSlotWindowResponseSchema } from '@poolmaster/shared/dto';
import { deleteTestSportLeagues } from '../support/test-slots';
import { sportLeagueRowDefaults } from '../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../support/league-sync';
import { syncSlotsFor } from '../support/sync-slots';
import { sportRowKeys } from '../support/sport-rows';
import { sportPlay } from '../support/sport-play';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { setSlotStatusByHand } from '../support/slot-status-by-hand';

// A root admin sets a Season slot's date window over HTTP (#2149), from the published schedule: on a
// slot its provider places by date window the three parts are written together and answered; a
// slot placed by confirmed games takes none, a window that does not end after it starts is
// refused, as is one overlapping another window of the competition, and a completed slot's window is
// locked. Through the SDK.

const createdSportLeagueIds: string[] = [];

afterEach(async () => {
  await deleteTestSportLeagues(getFunctionalPrisma(), createdSportLeagueIds.splice(0));
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

/** The window of the competition's other date-window slot: early January. */
const NEIGHBOUR_WINDOW = { startsAt: new Date('2028-01-01T10:00:00.000Z'), endsAt: new Date('2028-01-03T12:00:00.000Z'), status: 'CONFIRMED' as const };

/** A college football league synced from BALLDONTLIE with one date-window slot and one confirmed-games slot in its 2027 Season. */
async function windowedLeague() {
  const database = getFunctionalPrisma();
  const sport = await database.sport.upsert({ where: { sport: 'FOOTBALL' }, create: { sport: 'FOOTBALL', ...sportRowKeys('FOOTBALL') }, update: {} });
  const league = await database.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(database)), ...sportPlay(sport.sport), sportId: sport.id, name: `FAPI Window League ${randomUUID()}` },
  });
  createdSportLeagueIds.push(league.id);
  const sportLeagueProviderMappingId = await syncLeagueTo(database, league.id, 'ncaaf');
  const [seasonId] = await syncSeasonsTo(database, league.id, sportLeagueProviderMappingId, [2027]);
  const [windowed] = await syncSlotsFor(database, { sportLeagueId: league.id, sportLeagueProviderMappingId, place: null, seasonIds: [seasonId], covered: false, competitionCode: 'CFP' });
  const [bowls] = await syncSlotsFor(database, { sportLeagueId: league.id, sportLeagueProviderMappingId, place: null, restOfPhase: true, seasonIds: [seasonId], covered: false, competitionCode: 'BOWLS' });
  // A second date-window slot of the same competition, its window already set.
  const [neighbour] = await syncSlotsFor(database, {
    sportLeagueId: league.id, sportLeagueProviderMappingId, place: null, seasonIds: [seasonId], covered: false, competitionCode: 'CFP', window: NEIGHBOUR_WINDOW,
  });
  return { windowed, bowls, neighbour };
}

describe('SDK Functional: a Season slot\'s date window', () => {
  it('sets a date-window slot\'s window and answers it; refuses a confirmed-games slot (409), a backwards window (422), one overlapping another window of its competition (422), an unknown slot (404), a member (403) and a completed slot (409)', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Window Root Admin' });
    await promoteToRootAdmin(admin);
    const member = await buildRegisteredUser({ displayName: 'Window Member' });
    const { windowed, bowls } = await windowedLeague();
    const body = { startsAt: '2027-12-18T10:00:00.000Z', endsAt: '2027-12-21T12:00:00.000Z', status: 'CONFIRMED' as const };

    const saved = await setSeasonSlotWindow({ client: admin.client, path: { seasonSlotId: windowed }, body });

    expect(expectMatchesSchema(SeasonSlotWindowResponseSchema, saved.data)).toEqual({ seasonSlotId: windowed, window: body });
    const row = await getFunctionalPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: windowed }, select: { windowStartsAt: true, windowEndsAt: true, windowStatus: true } });
    expect(row).toEqual({ windowStartsAt: new Date(body.startsAt), windowEndsAt: new Date(body.endsAt), windowStatus: 'CONFIRMED' });

    expectFunctionalError(await setSeasonSlotWindow({ throwOnError: false, client: admin.client, path: { seasonSlotId: bowls }, body }), { status: 409, code: 'SEASON_SLOT_TAKES_NO_WINDOW' });
    expectFunctionalError(await setSeasonSlotWindow({ throwOnError: false, client: admin.client, path: { seasonSlotId: windowed }, body: { ...body, endsAt: body.startsAt } }), { status: 422, code: 'SEASON_SLOT_WINDOW_INVALID' });
    expectFunctionalError(await setSeasonSlotWindow({ throwOnError: false, client: admin.client, path: { seasonSlotId: randomUUID() }, body }), { status: 404, code: 'SEASON_SLOT_NOT_FOUND' });
    expectFunctionalError(await setSeasonSlotWindow({ throwOnError: false, client: member.client, path: { seasonSlotId: windowed }, body }), { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });

    // The sync places a game in the first window holding it, so the competition's windows never overlap.
    expectFunctionalError(await setSeasonSlotWindow({ throwOnError: false, client: admin.client, path: { seasonSlotId: windowed }, body: { ...body, endsAt: '2028-01-02T00:00:00.000Z' } }), { status: 422, code: 'SEASON_SLOT_WINDOW_OVERLAPS' });
    const kept = await getFunctionalPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: windowed }, select: { windowEndsAt: true } });
    expect(kept.windowEndsAt).toEqual(new Date(body.endsAt));

    // Once the slot has completed its window is locked, since the sync would re-place its played games.
    await setSlotStatusByHand(getFunctionalPrisma(), [windowed], 'COMPLETED', admin.userId);
    expectFunctionalError(await setSeasonSlotWindow({ throwOnError: false, client: admin.client, path: { seasonSlotId: windowed }, body }), { status: 409, code: 'SEASON_SLOT_WINDOW_LOCKED' });
  });
});
