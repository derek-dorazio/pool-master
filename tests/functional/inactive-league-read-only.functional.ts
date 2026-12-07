import {
  activateLeague,
  deleteContest,
  enterContest,
  getContest,
  inactivateLeague,
  leaveContest,
  listLeagueSquads,
  openContest,
  updateLeagueSquad,
} from '@poolmaster/shared/generated/hey-api';
import { ContestType } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, seedContestFixture } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';

// An inactive league is read-only: inactivating it "stops new entries and changes", and the API
// keeps that promise for every write, whatever the screen offers. Activating it lifts it.

const RUN = `read-only-${Date.now()}`;
const READ_ONLY = [400, 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE'];

afterAll(async () => {
  await cleanupFunctionalData();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: an inactive league is read-only', () => {
  it('refuses entering, leaving, renaming a team and setting up or deleting contests once the league is inactive, says no one can enter, and takes them all again once it is active', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Shutter Keeper', leagueName: `Shuttered ${RUN}` });
    const client = commissioner.client;
    const { contestId } = await seedContestFixture(league.id, { name: `Shuttered Picks ${RUN}`, contestType: ContestType.TIERED, status: 'OPEN', configuration: { maxEntriesPerSquad: 5 } });
    const draft = await seedContestFixture(league.id, { name: `Shuttered Draft ${RUN}`, contestType: ContestType.TIERED, status: 'DRAFT' });
    expect((await enterContest({ client, path: { contestId } })).response?.status).toBe(201);
    const squad = expectDefined(expectDefined((await listLeagueSquads({ client, path: { id: league.id } })).data).squads[0]);
    expect((await inactivateLeague({ client, path: { id: league.id } })).response?.status).toBe(200);

    const refusals = [
      await enterContest({ client, path: { contestId } }),
      await leaveContest({ client, path: { contestId } }),
      await updateLeagueSquad({ client, path: { id: league.id, squadId: squad.id }, body: { name: `Renamed ${RUN}` } }),
      await openContest({ client, path: { id: league.id, contestId: draft.contestId } }),
      await deleteContest({ client, path: { contestId: draft.contestId } }),
    ];
    const read = expectDefined((await getContest({ client, path: { contestId } })).data).contest;

    expect(refusals.map((refused) => [refused.response?.status, refused.error?.error.code])).toEqual(refusals.map(() => READ_ONLY));
    expect(read.canEnter).toBe(false);

    expect((await activateLeague({ client, path: { id: league.id } })).response?.status).toBe(200);
    expect((await enterContest({ client, path: { contestId } })).response?.status).toBe(201);
    expect(expectDefined((await getContest({ client, path: { contestId } })).data).contest.canEnter).toBe(true);
  });
});
