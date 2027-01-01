import { randomUUID } from 'node:crypto';
import {
  activateLeague,
  claimSquaresBox,
  createContest,
  deleteContest,
  enterContest,
  getContest,
  inactivateLeague,
  withdrawContestEntry,
  listLeagueSquads,
  openContest,
  selectContestPick,
  updateLeagueSquad,
} from '@poolmaster/contract/sdk';
import { ContestType } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, seedContestFixture } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';

// An inactive league is read-only: inactivating it "stops new entries and changes", and the API
// keeps that promise for every write, whatever the screen offers. Activating it lifts it.

const RUN = `read-only-${Date.now()}`;
const READ_ONLY = [409, 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE'];

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: an inactive league is read-only', () => {
  it('refuses entering, leaving, picking, claiming a box, renaming a team and creating, opening or deleting contests once the league is inactive, says no one can enter, and takes them all again once it is active', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Shutter Keeper', leagueName: `Shuttered ${RUN}` });
    const client = commissioner.client;
    const { contestId } = await seedContestFixture(league.id, { name: `Shuttered Picks ${RUN}`, contestType: ContestType.TIERED, status: 'OPEN', configuration: { maxEntriesPerSquad: 5 } });
    const draft = await seedContestFixture(league.id, { name: `Shuttered Draft ${RUN}`, contestType: ContestType.TIERED, status: 'DRAFT' });
    const squares = await seedContestFixture(league.id, {
      name: `Shuttered Squares ${RUN}`,
      contestType: ContestType.SQUARES,
      status: 'OPEN',
      configuration: { maxEntriesPerSquad: 1 },
    });
    const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
    const squaresEntryId = expectDefined((await enterContest({ client, path: { contestId: squares.contestId } })).data).entry.id;
    const squad = expectDefined(expectDefined((await listLeagueSquads({ client, path: { id: league.id } })).data).squads[0]);
    expect((await inactivateLeague({ throwOnError: false, client, path: { id: league.id } })).response?.status).toBe(200);

    const refusals = [
      await enterContest({ throwOnError: false, client, path: { contestId } }),
      await withdrawContestEntry({ throwOnError: false, client, path: { contestId, entryId } }),
      // The read-only gate answers before the pick or the box is looked at.
      await selectContestPick({ throwOnError: false, client, path: { contestId, entryId, sportEventParticipantId: randomUUID() } }),
      await claimSquaresBox({ throwOnError: false, client, path: { contestId: squares.contestId, rowIndex: 0, columnIndex: 0 }, body: { contestEntryId: squaresEntryId } }),
      await updateLeagueSquad({ throwOnError: false, client, path: { id: league.id, squadId: squad.id }, body: { name: `Renamed ${RUN}` } }),
      await createContest({
        throwOnError: false,
        client,
        path: { id: league.id },
        body: { name: `Shuttered New ${RUN}`, sportEventIds: [randomUUID()], contestType: ContestType.TIERED, templateId: randomUUID() },
      }),
      await openContest({ throwOnError: false, client, path: { id: league.id, contestId: draft.contestId } }),
      await deleteContest({ throwOnError: false, client, path: { contestId: draft.contestId } }),
    ];
    const read = expectDefined((await getContest({ client, path: { contestId } })).data).contest;

    expect(refusals.map((refused) => [refused.response?.status, refused.error?.error.code])).toEqual(refusals.map(() => READ_ONLY));
    expect(read.entryRefusal).toBe('ENTRIES_CLOSED');

    expect((await activateLeague({ throwOnError: false, client, path: { id: league.id } })).response?.status).toBe(200);
    expect((await enterContest({ throwOnError: false, client, path: { contestId } })).response?.status).toBe(201);
    expect(expectDefined((await getContest({ client, path: { contestId } })).data).contest.entryRefusal).toBeNull();
  });
});
