import { entrySlotPath } from '../support/entry-slots';
import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestLeaderboard,
  listEventParticipants,
  openContest,
  getEvent,
  updateEvent,
  releaseEvent,
  submitContestEntry,
  selectContestPick,
  getContestConfiguration,
} from '@poolmaster/contract/sdk';
import { ContestStatus, ContestType } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, copyOfSeededTemplate, promoteToRootAdmin, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { committedEventLeague, deleteTestDataLeagues, loadedEventId, sendCommittedSet } from '../support/test-data-league';
import { scoreOfText } from '../support/score-text';

// Running end to end over HTTP (#627): the Sydney Marathon loads from the committed World Marathon
// Majors (men) set (#3290) into a series of the test's own, its elite field ranked as the documents
// state and with no odds: odds are optional for every sport, so tiers and prices come from ranking.
// A commissioner runs a contest from the series' default tiered template (its Top 10 points table
// comes with it), two entries pick one runner from each of the four tiers, the official finishing
// order loads through the scores sync, and the board and the settled contest score each entry by
// Top 10 points.

const RUN = `running-${Date.now()}`;
const TOP_10_POINTS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
// The race's ten runners as its field ranks them, best first. Tiered by ranking one to a tier, the
// fourth and last tier takes the last seven, so the two entries differ only in their fourth pick.
const RUNNERS = [
  'Chimdessa Debele', 'Alphonce Simbu', 'Addisu Gobena', 'Tebello Ramakongoana', 'Hailemaryam Kiros',
  'Jemal Mekonnen', 'Dawit Wolde', 'Vincent Kipkemoi Ngetich', 'Kennedy Kimutai', 'Gilbert Kibet',
];
// The official finishing order the set states.
const FINISH: Record<string, number> = {
  'Addisu Gobena': 1, 'Chimdessa Debele': 2, 'Tebello Ramakongoana': 3, 'Alphonce Simbu': 4, 'Jemal Mekonnen': 5,
  'Hailemaryam Kiros': 6, 'Vincent Kipkemoi Ngetich': 7, 'Dawit Wolde': 8, 'Kennedy Kimutai': 9, 'Gilbert Kibet': 10,
};

const created = { sportEventIds: new Set<string>() };

afterAll(async () => {
  await cleanupFunctionalData();
  const db = getFunctionalPrisma();
  await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: [...created.sportEventIds] } } } });
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Running World Marathon Majors Top 10 points', () => {
  it('scores and settles two tiered entries by Top 10 points on the loaded official order, tiers and prices from ranking with no odds', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Race Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- The marathon and its elite field, loaded from the committed set -----------------------
    const { league: series, set } = await committedEventLeague(getFunctionalPrisma(), {
      setFolder: 'running-2026/marathon-men', eventExternalId: 'sydney-marathon', slotKeys: ['SYDNEY_MARATHON'], name: `World Marathon Majors (men) ${RUN}`,
    });
    // The race and its field load first, a few days out, since release refuses a started event.
    await sendCommittedSet(a, set, 'BEFORE_PLAY');
    const eventId = await loadedEventId(a, series, 'sydney-marathon');
    created.sportEventIds.add(eventId);
    await updateEvent({ client: a, path: { eventId }, body: { autoLifecycleEnabled: false } });
    expect(expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.roundCount).toBe(1);

    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 1 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    await releaseEvent({ client: a, path: { eventId } });
    expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    expect(field.map((row) => row.participant.name).sort()).toEqual([...RUNNERS].sort());
    const runnerOf = (fieldRowId: string) => expectDefined(field.find((row) => row.id === fieldRowId)).participant.name;
    const rowOf = (runner: string) => expectDefined(field.find((row) => row.participant.name === runner), runner);
    const fieldRowOf = (runner: string) => rowOf(runner).id;
    const tierOf = (runner: string) => expectDefined(rowOf(runner).valuation?.sportEventTierId);
    const priceOf = (runner: string) => expectDefined(rowOf(runner).valuation?.price);
    // No odds anywhere, yet every runner has a tier and a price, so the race released.
    expect(field.map((row) => row.oddsToWin)).toEqual(RUNNERS.map(() => null));
    // A running race has the sport's four tiers: one runner in each of the first three by
    // ranking, the last tier taking the rest.
    expect(new Set(RUNNERS.map(tierOf)).size).toBe(4);
    expect(tierOf('Tebello Ramakongoana')).toBe(tierOf('Gilbert Kibet'));
    // Priced by ranking: the best ranked costs the most.
    const prices = RUNNERS.map(priceOf);
    expect([...prices].sort((left, right) => right - left)).toEqual(prices);
    expect(prices[0]).toBeGreaterThan(prices[9]);

    // --- A contest from the World Marathon Majors (men) default template ------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Pacer', leagueName: `Harriers ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Split Timer' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    // The series' default setup, in the test's series: its Top 10 points table comes with it.
    const templateId = await copyOfSeededTemplate([eventId], 'wmm-men-tiered-top-10');

    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Sydney Marathon Picks ${RUN}`,
        sportEventIds: [eventId],
        contestType: ContestType.TIERED,
        templateId,
      },
    });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    // The template's Top 10 place points are the contest's scoring.
    const configuration = expectDefined((await getContestConfiguration({ client: commissioner.client, path: { id: league.id, contestId } })).data).contest;
    expect(configuration.configuration.scoring).toEqual({
      scoringDefinition: 'FINISH_POSITION_POINTS',
      settings: { places: TOP_10_POINTS.map((points, index) => ({ place: index + 1, points })), didNotFinishPoints: 0 },
    });

    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    // --- Two entries, one runner from each tier ------------------------------------------------
    const enterWith = async (client: typeof a, lineup: string[]) => {
      const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
      for (const runner of lineup) {
        const pick = await selectContestPick({ throwOnError: false, client, path: { contestId, entryId, sportEventParticipantId: fieldRowOf(runner) } });
        expect(pick.response?.status).toBe(200);
      }
      expect((await submitContestEntry({ throwOnError: false, client, path: await entrySlotPath(client, contestId, entryId, eventId) })).response?.status).toBe(200);
      return entryId;
    };
    const commissionerEntryId = await enterWith(commissioner.client, ['Chimdessa Debele', 'Alphonce Simbu', 'Addisu Gobena', 'Tebello Ramakongoana']);
    const memberEntryId = await enterWith(member.client, ['Chimdessa Debele', 'Alphonce Simbu', 'Addisu Gobena', 'Gilbert Kibet']);

    // --- The race runs, and its official order loads through the scores sync -----------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await sendCommittedSet(a, set, 'AFTER_PLAY');
    const results = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    expect(Object.fromEntries(results.map((row) => [runnerOf(row.id), row.race?.finishPosition ?? null]))).toEqual(FINISH);

    // --- The board, then the settled contest --------------------------------------------------
    // Both: 9 (Debele second) + 7 (Simbu fourth) + 10 (Gobena first) = 26. Commissioner: Ramakongoana
    // third for 8, so 34. Member: Kibet tenth for 1, so 27.
    const expected = {
      [commissionerEntryId]: { totalScore: 34, displayPosition: '1' },
      [memberEntryId]: { totalScore: 27, displayPosition: '2' },
    };
    const standingsOf = (entries: Array<{ entryId: string; displayPosition: string | null; totalScoreText: string | null }>) =>
      Object.fromEntries(entries.map((entry) => [entry.entryId, { totalScore: scoreOfText(entry.totalScoreText), displayPosition: entry.displayPosition }]));
    const board = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(board.scoringDefinitionId).toBe('FINISH_POSITION_POINTS');
    expect(standingsOf(board.entries)).toEqual(expected);
    expect(board.entries.map((entry) => entry.entryId)).toEqual([commissionerEntryId, memberEntryId]);

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(standingsOf(settled.entries)).toEqual(expected);
  });
});
