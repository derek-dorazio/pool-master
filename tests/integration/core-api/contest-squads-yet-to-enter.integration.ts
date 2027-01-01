/**
 * The teams an Open contest is still waiting on, which the commissioner's contest page names under
 * "Yet to enter", against Postgres: `ContestRepository.findSquadsHoldingEntries` and
 * `SquadRepository.findActiveNames`, joined by `SquadsYetToEnterReader`.
 */
import { randomUUID } from 'node:crypto';
import { ContestEntryStatus, ContestStatus, ContestType, entrySlotIdsOf, type ContestWithDraw } from '@poolmaster/shared/domain';
import { asWriteRoute, cleanupTestData, createTestUser, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { seedContest, seedEvent, seedLeague } from '../contracts/postgres-rows';
import { seedSquaresContest } from '../squares-fixture';
import { SquadsYetToEnterReader } from '../../../packages/core-api/src/modules/contest-management/squads-yet-to-enter';
import { expectDefined } from '../../support/expect-defined';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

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

async function openContest(leagueId: string, contestType: ContestType = ContestType.PICK_EM): Promise<ContestWithDraw> {
  const eventId = await seedEvent();
  const contestId = await seedContest(leagueId, [eventId], { contestType, status: ContestStatus.OPEN });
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

const turnout = (contest: Pick<ContestWithDraw, 'id' | 'leagueId' | 'typeDefinition'>) => new SquadsYetToEnterReader(integrationAdapters()).ofContest(contest);
const yetToEnter = async (contest: Parameters<typeof turnout>[0]) => (await turnout(contest)).squadsYetToEnter;

describe('ContestRepository.findSquadsHoldingEntries with SquadRepository.findActiveNames', () => {
  describe('SquadsYetToEnterReader.ofContest', () => {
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

      await expect(yetToEnter(contest)).resolves.toEqual([
        { squadId: untouched, name: 'Absent Ants', hasUnsubmittedEntry: false },
        { squadId: started, name: 'Started Sharks', hasUnsubmittedEntry: true },
      ]);
    });

    it('answers no teams once every active team has entered, and names every active team for a contest nobody holds an entry in', async () => {
      const { leagueId } = await seedLeague('All In');
      const contest = await openContest(leagueId);
      await enter(contest, await squad(leagueId, 'Only Team'), { submitted: true });

      await expect(yetToEnter(contest)).resolves.toEqual([]);
      await expect(yetToEnter({ id: randomUUID(), leagueId, typeDefinition: typeDefinitionOf(ContestType.PICK_EM) })).resolves.toMatchObject([{ name: 'Only Team', hasUnsubmittedEntry: false }]);
    });

    it('leaves out a squares team holding a box, which submits nothing until the draw, and names one with an entry and no box as started', async () => {
      const fixture = await seedSquaresContest();
      const [holding, empty] = await Promise.all(fixture.entryIds.map((id) => getPrisma().contestEntry.findUniqueOrThrow({ where: { id }, select: { squad: true } })));
      await getPrisma().contestEntrySquare.create({ data: { contestId: fixture.contestId, contestEntryId: fixture.entryIds[0], rowIndex: 4, columnIndex: 4, claimedByUserId: fixture.userId } });

      const waiting = await yetToEnter({ id: fixture.contestId, leagueId: empty.squad.leagueId, typeDefinition: typeDefinitionOf(ContestType.SQUARES) });

      expect(waiting).toContainEqual({ squadId: empty.squad.id, name: empty.squad.name, hasUnsubmittedEntry: true });
      expect(waiting.map((team) => team.squadId)).not.toContain(holding.squad.id);
    });

    it('leaves out a team that joined a random draw, where nobody submits a pick, and names one that has not', async () => {
      const { leagueId } = await seedLeague('Draw League');
      const contest = await openContest(leagueId, ContestType.RANDOM_DRAW);
      await enter(contest, await squad(leagueId, 'Joined Jays'), { submitted: false });
      const absent = await squad(leagueId, 'Absent Ants');

      await expect(yetToEnter(contest)).resolves.toEqual([
        { squadId: absent, name: 'Absent Ants', hasUnsubmittedEntry: false },
      ]);
      await expect(turnout(contest)).resolves.toMatchObject({ nobodyHasEntered: false });
    });

    it('says nobody has entered while the only entry is a draft, and stops once one is submitted, by a team since gone inactive too', async () => {
      const { leagueId } = await seedLeague('Nobody Yet');
      const contest = await openContest(leagueId);
      await expect(turnout(contest)).resolves.toMatchObject({ nobodyHasEntered: true });

      await enter(contest, await squad(leagueId, 'Started Sharks'), { submitted: false });
      await expect(turnout(contest)).resolves.toMatchObject({ nobodyHasEntered: true });

      const gone = await squad(leagueId, 'Gone Geese');
      await enter(contest, gone, { submitted: true });
      await asWriteRoute(() => integrationAdapters().squads.inactivateIfOwnerless(gone));
      await expect(turnout(contest)).resolves.toMatchObject({ nobodyHasEntered: false, squadsYetToEnter: [{ name: 'Started Sharks' }] });
    });
  });
});
