import { createTestSlot, type Client } from '@poolmaster/contract/sdk';
import { Sport, StartPrecision } from '@poolmaster/shared/domain';
import { enUS } from '@poolmaster/shared/display-strings';
import { addRunSportLeague, buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { deleteTestSportLeagues, testSlotDefinitionId, uniqueTestSlotLabel } from '../support/test-slots';

// #2004 — a root admin adds a test slot to a league's current Season through the API; loaded
// documents land on it by its label, and every other slot is the sync's.

const RUN = `tsl-${Date.now()}`;
const ANY_UUID = '00000000-0000-4000-8000-000000000000';
const created = { sportLeagueIds: new Set<string>(), userIds: new Set<string>() };

let client: Client;
let sportLeagueId: string;
let slotDefinitionId: string;

beforeAll(async () => {
  const admin = await buildRegisteredUser({ displayName: 'Test Slot Admin' });
  created.userIds.add(admin.userId);
  await promoteToRootAdmin(admin);
  client = admin.client;
  sportLeagueId = await addRunSportLeague(Sport.GOLF, `Test Slot Tour ${RUN}`);
  created.sportLeagueIds.add(sportLeagueId);
  const { currentSeasonId } = await getFunctionalPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { currentSeasonId: true } });
  slotDefinitionId = await testSlotDefinitionId(getFunctionalPrisma(), sportLeagueId, expectDefined(currentSeasonId ?? undefined));
});

afterAll(async () => {
  const db = getFunctionalPrisma();
  await deleteTestSportLeagues(db, [...created.sportLeagueIds]);
  await db.refreshToken.deleteMany({ where: { userId: { in: [...created.userIds] } } });
  await db.user.deleteMany({ where: { id: { in: [...created.userIds] } } });
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('createTestSlot', () => {
  it('adds a labelled test slot to the current Season on the definition it plays', async () => {
    const label = uniqueTestSlotLabel();
    const slot = await createTestSlot({ throwOnError: false, client, path: { sportLeagueId }, body: { slotDefinitionId, label, start: { at: '2026-06-01T12:00:00.000Z', precision: StartPrecision.DATE_TIME }, end: { at: '2026-06-04T22:00:00.000Z', precision: StartPrecision.DATE_TIME } } });
    expect(slot.response?.status).toBe(201);
    expect(expectDefined(slot.data).slot).toMatchObject({ label, isTestData: true, startsAt: '2026-06-01T12:00:00.000Z', endsAt: '2026-06-04T22:00:00.000Z' });
  });

  it('refuses a slot that ends before it starts with 422 TEST_SLOT_ENDS_BEFORE_START', async () => {
    const slot = await createTestSlot({ throwOnError: false, client, path: { sportLeagueId }, body: { slotDefinitionId, label: uniqueTestSlotLabel(), start: { at: '2026-06-04T12:00:00.000Z', precision: StartPrecision.DATE_TIME }, end: { at: '2026-06-01T12:00:00.000Z', precision: StartPrecision.DATE_TIME } } });
    expectFunctionalError(slot, { status: 422, code: 'TEST_SLOT_ENDS_BEFORE_START' });
  });

  it('refuses an end sent without its precision with 400 and makes no slot, as a slot\'s end is never stored without one (#3707)', async () => {
    const label = uniqueTestSlotLabel();
    // The SDK's type requires the precision; a caller that leaves it out sends this.
    const end = { at: '2026-06-04T22:00:00.000Z' } as { at: string; precision: StartPrecision };
    const slot = await createTestSlot({ throwOnError: false, client, path: { sportLeagueId }, body: { slotDefinitionId, label, start: { at: '2026-06-01T12:00:00.000Z', precision: StartPrecision.DATE_TIME }, end } });
    expectFunctionalError(slot, { status: 400, code: 'FST_ERR_VALIDATION' });
    expect(await getFunctionalPrisma().sportLeagueSeasonCompetitionSlot.count({ where: { sportLeagueId, label } })).toBe(0);
  });

  it('refuses a second test slot with the same label on the same definition with 409 TEST_SLOT_LABEL_TAKEN', async () => {
    const label = uniqueTestSlotLabel();
    const body = { slotDefinitionId, label, start: { at: '2026-07-01T12:00:00.000Z', precision: StartPrecision.DATE_TIME } };
    expect((await createTestSlot({ throwOnError: false, client, path: { sportLeagueId }, body })).response?.status).toBe(201);
    expectFunctionalError(await createTestSlot({ throwOnError: false, client, path: { sportLeagueId }, body }), { status: 409, code: 'TEST_SLOT_LABEL_TAKEN' });
  });

  it('refuses a definition whose competition the current Season does not have with 422 SLOT_COMPETITION_NOT_IN_SEASON, not a 500', async () => {
    const db = getFunctionalPrisma();
    const phase = await db.sportLeaguePhase.create({ data: { sportLeagueId, phase: 'POSTSEASON', isSynced: true }, select: { id: true } });
    const competition = await db.sportLeagueCompetition.create({ data: { sportLeagueId, sportLeaguePhaseId: phase.id, leaguePhase: 'POSTSEASON', eventGrouping: 'ONE_EVENT', fieldSource: 'FEED', code: 'POSTSEASON', orderIndex: 1 }, select: { id: true } });
    const definition = await db.sportLeagueCompetitionSlot.create({
      data: {
        sportLeagueId, sportLeagueCompetitionId: competition.id, key: 'FINAL', slotKind: 'TOURNAMENT', awardsTrophy: false, squaresEligible: true, isNeutralSite: false,
        seriesFormat: 'SINGLE_GAME', seriesGames: 1, pairing: 'FIXED', matchFormat: 'HEAD_TO_HEAD', canEndTied: false,
      },
      select: { id: true },
    });
    const slot = await createTestSlot({ throwOnError: false, client, path: { sportLeagueId }, body: { slotDefinitionId: definition.id, label: uniqueTestSlotLabel(), start: { at: '2026-06-01T12:00:00.000Z', precision: StartPrecision.DATE_TIME } } });
    expectFunctionalError(slot, { status: 422, code: 'SLOT_COMPETITION_NOT_IN_SEASON' });
    expect(enUS.error.SLOT_COMPETITION_NOT_IN_SEASON).toBeTruthy();
  });

  it('refuses a definition that is not the league\'s with 404 SLOT_DEFINITION_NOT_FOUND', async () => {
    const slot = await createTestSlot({ throwOnError: false, client, path: { sportLeagueId }, body: { slotDefinitionId: ANY_UUID, label: uniqueTestSlotLabel(), start: { at: '2026-06-01T12:00:00.000Z', precision: StartPrecision.DATE_TIME } } });
    expectFunctionalError(slot, { status: 404, code: 'SLOT_DEFINITION_NOT_FOUND' });
  });
});
