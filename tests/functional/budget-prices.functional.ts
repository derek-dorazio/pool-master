import {
  acceptInvitation,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestConfiguration,
  getContestEntryStanding,
  getSelectionState,
  openContest,
  releaseEvent,
  selectContestPick,
  submitContestEntry,
  unselectContestPick,
  updateEvent,
  autoAssignEventSlotPrices,
  type Client,
} from '@poolmaster/contract/sdk';
import { ContestStatus, ContestType, LeaderboardKind, PicksSubmitRefusal, Sport } from '@poolmaster/shared/domain';
import { SelectionStateResponseSchema } from '@poolmaster/shared/dto';
import { entrySlotPath } from '../support/entry-slots';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { AWAY_SIDE, HOME_SIDE } from '../support/match-sides';
import { expectEntryStanding } from '../support/registered-schema';
import { sportRowKeys } from '../support/sport-rows';
import { committedEventLeague, deleteTestDataLeagues, loadedEventId, sendCommittedSet } from '../support/test-data-league';
import { buildLeagueWithCommissioner, buildRegisteredUser, copyOfSeededTemplate, promoteToRootAdmin, setEventSlotsStatus } from './builders';
import { loadedKnockout } from './loaded-knockout';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { tierSetSlotPath } from './tier-set-slot';

// Budget contests end to end on the prices the app works out (#4428): a field is priced in bands
// for the number of picks the contest asks for, so the favorites together never fit the salary cap
// and one favorite with the cheapest others always does. One team playoff and one golf tournament,
// each from its league's own budget setup, through submit and settle.

const RUN = `budget-prices-${Date.now()}`;

beforeAll(async () => {
  // The migration's reference rows, restored in case an earlier suite cleared the sports table.
  for (const sport of [Sport.BASKETBALL, Sport.GOLF]) {
    await getFunctionalPrisma().sport.upsert({ where: { sport }, create: { sport, ...sportRowKeys(sport) }, update: {} });
  }
});

afterAll(async () => {
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

/** A released, priced event, and the step that states it as played. */
interface PricedEvent {
  admin: Client;
  eventId: string;
  play: () => Promise<void>;
}

/** An eight-team basketball playoff, seeded 1 to 8, which the better seed of every game wins. */
async function teamPlayoff(): Promise<PricedEvent> {
  const at = (roundNumber: number, matchNumber: number) => ({ roundNumber, matchNumber });
  const matches = [
    { ...at(1, 1), home: 1, away: 8, day: 0 }, { ...at(1, 2), home: 4, away: 5, day: 0 }, { ...at(1, 3), home: 3, away: 6, day: 0 }, { ...at(1, 4), home: 2, away: 7, day: 0 },
    { ...at(2, 1), home: 1, away: 4, day: 1 }, { ...at(2, 2), home: 2, away: 3, day: 1 },
    { ...at(3, 1), home: 1, away: 2, day: 2 },
  ];
  const { admin, eventId, play } = await loadedKnockout({
    label: 'Budget Playoff',
    run: RUN,
    seeds: [1, 2, 3, 4, 5, 6, 7, 8],
    tierSize: 2,
    rounds: [
      { slotKind: 'QUARTERFINAL', seats: matches.slice(0, 4).flatMap((match) => [[match.home, match.matchNumber, HOME_SIDE], [match.away, match.matchNumber, AWAY_SIDE]] as const) },
      { slotKind: 'SEMIFINAL' },
      { slotKind: 'FINAL' },
    ],
    matches,
  });
  return { admin, eventId, play: () => play(matches.map((match) => ({ place: at(match.roundNumber, match.matchNumber), seed: match.home, winnerScore: 90, loserScore: 80 }))) };
}

/** An LPGA tournament from its committed set, its field ordered by the odds the set states. */
async function golfTournament(): Promise<PricedEvent> {
  const user = await buildRegisteredUser({ displayName: 'Budget Golf Director' });
  await promoteToRootAdmin(user);
  const admin = user.client;
  const externalId = 'lpga-tour-2026-lotte-championship-presented-by-hoakalei';
  const { league, set } = await committedEventLeague(getFunctionalPrisma(), { setFolder: 'golf-2026/lpga', eventExternalId: externalId, slotKeys: ['LOTTE_CHAMPIONSHIP'], name: `Budget LPGA ${RUN}` });
  await sendCommittedSet(admin, set, 'BEFORE_PLAY');
  const eventId = await loadedEventId(admin, league, externalId);
  await updateEvent({ client: admin, path: { eventId }, body: { autoLifecycleEnabled: false } });
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client: admin, path: await tierSetSlotPath(admin, eventId) })).response?.status).toBe(200);
  const released = await releaseEvent({ throwOnError: false, client: admin, path: { eventId } });
  expect([released.error, released.response?.status]).toEqual([undefined, 200]);
  return { admin, eventId, play: async () => { await sendCommittedSet(admin, set, 'AFTER_PLAY'); } };
}

describe('SDK Functional: budget contests on prices worked out for their number of picks', () => {
  it.each([
    { name: 'a team playoff, three picks', event: teamPlayoff, templateKey: 'nba-budget-pick-3', picks: 3 },
    { name: 'a golf tournament, six picks', event: golfTournament, templateKey: 'golf-budget-pick-6-best-4', picks: 6 },
  ])('refuses the favorites together as over budget, takes one favorite with the cheapest others, and settles: $name', async ({ event, templateKey, picks }) => {
    const { admin, eventId, play } = await event();
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Budget Commissioner', leagueName: `Budget League ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Budget Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });
    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Budget ${RUN}`, sportEventIds: [eventId], contestType: ContestType.BUDGET_PICK, templateId: await copyOfSeededTemplate([eventId], templateKey) },
    });
    expect([contest.error, contest.response?.status]).toEqual([undefined, 201]);
    const contestId = expectDefined(contest.data).contest.id;
    // The fewest picks the prices can be worked out for, which the setup form reads rather than holds.
    const configuration = await getContestConfiguration({ client: commissioner.client, path: { id: league.id, contestId } });
    expect(expectDefined(configuration.data).contest.rulesLimits).toMatchObject({ rosterSizeMin: 3 });
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    const roomOf = async (client: Client, entryId: string) => expectMatchesSchema(SelectionStateResponseSchema, (await getSelectionState({ client, path: { contestId }, query: { entryId } })).data);
    const pick = async (client: Client, entryId: string, ids: readonly string[]) => {
      for (const sportEventParticipantId of ids) {
        expect((await selectContestPick({ throwOnError: false, client, path: { contestId, entryId, sportEventParticipantId } })).response?.status).toBe(200);
      }
    };
    // The guess its tiebreaker asks for, where the setup has one.
    let tiebreakerValue: number | null = null;
    const submit = async (client: Client, entryId: string) => submitContestEntry({ body: { tiebreakerValue }, throwOnError: false, client, path: await entrySlotPath(client, contestId, entryId, eventId) });

    const favoritesEntryId = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry.id;
    const room = await roomOf(commissioner.client, favoritesEntryId);
    expect(room.rosterSize).toBe(picks);
    tiebreakerValue = room.tiebreaker?.min ?? null;
    // The whole field, each with the price this number of picks gives it.
    const priced = expectDefined(room.selectionGroups).flatMap((group) => group.participants).map((row) => ({ id: row.sportEventParticipantId, price: expectDefined(row.price, row.sportEventParticipantId) })).sort((left, right) => right.price - left.price);

    // --- The dearest together: every pick taken, the submit refused ------------------------------
    const dearest = priced.slice(0, picks).map((row) => row.id);
    await pick(commissioner.client, favoritesEntryId, dearest);
    expect((await roomOf(commissioner.client, favoritesEntryId)).submitRefusal).toBe(PicksSubmitRefusal.OVER_BUDGET);
    expectFunctionalError(await submit(commissioner.client, favoritesEntryId), { status: 409, code: 'ENTRY_OVER_BUDGET' });

    // --- One favorite and the cheapest others fit, as do the cheapest alone ----------------------
    for (const sportEventParticipantId of dearest.slice(1)) await unselectContestPick({ client: commissioner.client, path: { contestId, entryId: favoritesEntryId, sportEventParticipantId } });
    await pick(commissioner.client, favoritesEntryId, priced.slice(-(picks - 1)).map((row) => row.id));
    expect((await submit(commissioner.client, favoritesEntryId)).response?.status).toBe(200);
    const cheapestEntryId = expectDefined((await enterContest({ client: member.client, path: { contestId } })).data).entry.id;
    await pick(member.client, cheapestEntryId, priced.slice(-picks).map((row) => row.id));
    expect((await submit(member.client, cheapestEntryId)).response?.status).toBe(200);

    // --- Played and settled ------------------------------------------------------------------------
    expect((await setEventSlotsStatus(admin, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await play();
    expect((await setEventSlotsStatus(admin, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const standings = await getFunctionalPrisma().contestEntryStanding.findMany({ where: { contestEntryId: { in: [favoritesEntryId, cheapestEntryId] } }, select: { contestEntryId: true, totalScore: true, displayPosition: true } });
    expect(standings.map((row) => row.contestEntryId).sort()).toEqual([favoritesEntryId, cheapestEntryId].sort());
    expect(standings.every((row) => row.totalScore !== null && row.displayPosition !== null)).toBe(true);

    // --- The favorite's entry opened on the leaderboard: each pick at the price it was picked at ---
    const { contestSeasonSlotId, ...rowPath } = await entrySlotPath(member.client, contestId, favoritesEntryId, eventId);
    const opened = expectEntryStanding((await getContestEntryStanding({ client: member.client, path: rowPath, query: { contestSeasonSlotId } })).data);
    if (opened.picks.kind !== LeaderboardKind.ROSTER) throw new Error('expected a lineup');
    const pickedPrices = [expectDefined(priced[0]), ...priced.slice(-(picks - 1))].map((row) => row.price);
    const byPrice = (left: number, right: number) => right - left;
    expect(opened.picks.picks.map((row) => expectDefined(row.price, row.participantName)).sort(byPrice)).toEqual(pickedPrices.sort(byPrice));
    expect(opened.picks.spend).toMatchObject({ spent: pickedPrices.reduce((sum, price) => sum + price, 0) });
  }, 300_000);
});
