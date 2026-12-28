/**
 * `ContestRepository.findSquadsYetToEnter` against Postgres: the teams an Open contest is still
 * waiting on, which the commissioner's contest page names under "Yet to enter".
 */
import { randomUUID } from 'node:crypto';
import { ContestEntryStatus, ContestStatus, ContestType, entrySlotIdsOf, type ContestWithDraw } from '@poolmaster/shared/domain';
import { asWriteRoute, cleanupTestData, createTestUser, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedContest, seedEvent, seedLeague } from '../contracts/postgres-rows';
import { expectDefined } from '../../support/expect-defined';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const NO_LIMITS = { entriesPerContest: () => null, entriesPerSquad: null };

async function squad(leagueId: string, name: string, options: { isActive?: boolean } = {}): Promise<string> {
  const owner = (await createTestUser({ displayName: `Owner ${randomUUID().slice(0, 8)}` })).user.id;
  const { id } = await getPrisma().squad.create({ data: { leagueId, createdBy: owner, name } });
  // No owner is seated here, so the owner's move takes it inactive.
  if (options.isActive === false) await asWriteRoute(() => integrationAdapters().squads.inactivateIfOwnerless(id));
  return id;
}

async function openContest(leagueId: string): Promise<ContestWithDraw> {
  const eventId = await seedEvent();
  const contestId = await seedContest(leagueId, [eventId], { contestType: ContestType.PICK_EM, status: ContestStatus.OPEN });
  return expectDefined(await integrationAdapters().contests.findWithDrawById(contestId) ?? undefined);
}

async function enter(contest: ContestWithDraw, squadId: string, options: { submitted: boolean }): Promise<void> {
  const result = await integrationAdapters().contestEntries.create({ contestId: contest.id, squadId, nameOf: (n) => `Entry ${String(n)}`, contestSeasonSlotIds: entrySlotIdsOf(contest) }, NO_LIMITS);
  if (result.status !== 'created') throw new Error(`seed: entry refused (${result.status})`);
  if (options.submitted) {
    const contestSeasonSlotId = expectDefined(entrySlotIdsOf(contest)[0]);
    await getPrisma().contestEntrySlot.update({
      where: { contestEntryId_contestSeasonSlotId: { contestEntryId: result.entry.id, contestSeasonSlotId } },
      data: { status: ContestEntryStatus.SUBMITTED, submittedAt: new Date() },
    });
  }
}

describe('ContestRepository', () => {
  describe('findSquadsYetToEnter', () => {
    it('names the league\'s active teams with no submitted entry, by name, marking one that started an entry, and leaves out entered, inactive and other leagues\' teams', async () => {
      const { leagueId } = await seedLeague('Yet To Enter');
      const other = await seedLeague('Other League');
      const contest = await openContest(leagueId);
      const entered = await squad(leagueId, 'Entered Eagles');
      const started = await squad(leagueId, 'Started Sharks');
      const untouched = await squad(leagueId, 'Absent Ants');
      await squad(leagueId, 'Gone Geese', { isActive: false });
      await squad(other.leagueId, 'Elsewhere Elks');
      await enter(contest, entered, { submitted: true });
      await enter(contest, started, { submitted: false });
      // An entry submitted in another contest of the league does not enter this one.
      await enter(await openContest(leagueId), untouched, { submitted: true });

      await expect(integrationAdapters().contests.findSquadsYetToEnter(contest.id)).resolves.toEqual([
        { squadId: untouched, name: 'Absent Ants', hasUnsubmittedEntry: false },
        { squadId: started, name: 'Started Sharks', hasUnsubmittedEntry: true },
      ]);
    });

    it('answers no teams once every active team has entered, and none for a contest that does not exist', async () => {
      const { leagueId } = await seedLeague('All In');
      const contest = await openContest(leagueId);
      await enter(contest, await squad(leagueId, 'Only Team'), { submitted: true });

      await expect(integrationAdapters().contests.findSquadsYetToEnter(contest.id)).resolves.toEqual([]);
      await expect(integrationAdapters().contests.findSquadsYetToEnter(randomUUID())).resolves.toEqual([]);
    });
  });
});
