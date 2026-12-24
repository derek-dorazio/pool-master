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

// Cycling end to end over HTTP (#626): Milano-Sanremo loads from the committed UCI WorldTour set
// (#3290) into a tour of the test's own, its field ranked as the documents state. A commissioner
// runs a contest from the tour's default tiered template (its Top 10 points table comes with it),
// two entries pick one rider from each of the five tiers, the race's official order loads through
// the scores sync, and the board and the settled contest score each entry by Top 10 points.

const RUN = `cycling-${Date.now()}`;
const TOP_10_POINTS = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
// The race's ten riders as its field states them, best ranked first. Tiered two to a tier, the
// pairs are Pogačar and Pidcock, van Aert and Pedersen, Strong and Stuyven, Vendrame and van der
// Poel, and Trentin and Zambanini.
const RIDERS = [
  'Tadej Pogačar', 'Tom Pidcock', 'Wout van Aert', 'Mads Pedersen', 'Corbin Strong',
  'Jasper Stuyven', 'Andrea Vendrame', 'Mathieu van der Poel', 'Matteo Trentin', 'Edoardo Zambanini',
];
// The official order the set states: Vendrame sixth and Stuyven seventh, the rest as ranked.
const FINISH: Record<string, number> = {
  'Tadej Pogačar': 1, 'Tom Pidcock': 2, 'Wout van Aert': 3, 'Mads Pedersen': 4, 'Corbin Strong': 5,
  'Andrea Vendrame': 6, 'Jasper Stuyven': 7, 'Mathieu van der Poel': 8, 'Matteo Trentin': 9, 'Edoardo Zambanini': 10,
};

const created = { sportEventIds: new Set<string>() };

afterAll(async () => {
  await cleanupFunctionalData();
  const db = getFunctionalPrisma();
  await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: [...created.sportEventIds] } } } });
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Cycling UCI WorldTour Top 10 points', () => {
  it('scores and settles two tiered entries by Top 10 points on the loaded official order', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Race Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- The race and its field, loaded from the committed set ---------------------------------
    const { league: tour, set } = await committedEventLeague(getFunctionalPrisma(), {
      setFolder: 'cycling-2026/uci-men', eventExternalId: 'milano-sanremo', slotKeys: ['MILAN_SAN_REMO'], name: `UCI WorldTour ${RUN}`,
    });
    // The race and its field load first, a few days out, since release refuses a started event.
    await sendCommittedSet(a, set, 'BEFORE_PLAY');
    const eventId = await loadedEventId(a, tour, 'milano-sanremo');
    created.sportEventIds.add(eventId);
    await updateEvent({ client: a, path: { eventId }, body: { autoLifecycleEnabled: false } });
    // A one-day race is one round: its result is the official order.
    expect(expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.roundCount).toBe(1);

    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 2 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    await releaseEvent({ client: a, path: { eventId } });
    expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    expect(field.map((row) => row.participant.name).sort()).toEqual([...RIDERS].sort());
    const riderOf = (fieldRowId: string) => expectDefined(field.find((row) => row.id === fieldRowId)).participant.name;
    const fieldRowOf = (rider: string) => expectDefined(field.find((row) => row.participant.name === rider), rider).id;
    const tierOf = (rider: string) => expectDefined(field.find((row) => row.id === fieldRowOf(rider))?.valuation?.sportEventTierId);
    expect(new Set(RIDERS.map(tierOf)).size).toBe(5);
    expect(tierOf('Tadej Pogačar')).toBe(tierOf('Tom Pidcock'));

    // --- A contest from the UCI WorldTour's default template -----------------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Directeur Sportif', leagueName: `Peloton ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Soigneur' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    // The UCI WorldTour's default setup, in the test's tour: its Top 10 points table comes with it.
    const templateId = await copyOfSeededTemplate([eventId], 'uci-worldtour-tiered-top-10');

    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Milano-Sanremo Picks ${RUN}`,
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

    // --- Two entries, one rider from each tier -------------------------------------------------
    const enterWith = async (client: typeof a, lineup: string[]) => {
      const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
      for (const rider of lineup) {
        const pick = await selectContestPick({ throwOnError: false, client, path: { contestId, entryId, sportEventParticipantId: fieldRowOf(rider) } });
        expect(pick.response?.status).toBe(200);
      }
      expect((await submitContestEntry({ throwOnError: false, client, path: await entrySlotPath(client, contestId, entryId, eventId) })).response?.status).toBe(200);
      return entryId;
    };
    const commissionerEntryId = await enterWith(commissioner.client, ['Tadej Pogačar', 'Wout van Aert', 'Corbin Strong', 'Andrea Vendrame', 'Matteo Trentin']);
    const memberEntryId = await enterWith(member.client, ['Tom Pidcock', 'Mads Pedersen', 'Jasper Stuyven', 'Mathieu van der Poel', 'Edoardo Zambanini']);

    // --- The race runs, and its official order loads through the scores sync -----------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await sendCommittedSet(a, set, 'AFTER_PLAY');
    const results = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    expect(Object.fromEntries(results.map((row) => [riderOf(row.id), row.race?.finishPosition ?? null]))).toEqual(FINISH);

    // --- The board, then the settled contest --------------------------------------------------
    // Commissioner: 10 (first) + 8 (third) + 6 (fifth) + 5 (sixth) + 2 (ninth) = 31.
    // Member: 9 (second) + 7 (fourth) + 4 (seventh) + 3 (eighth) + 1 (tenth) = 24.
    const expected = {
      [commissionerEntryId]: { totalScore: 31, displayPosition: '1' },
      [memberEntryId]: { totalScore: 24, displayPosition: '2' },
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
