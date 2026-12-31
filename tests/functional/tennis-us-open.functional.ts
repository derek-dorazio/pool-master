import { gameOneScores } from '../support/game-results';
import { entrySlotPath } from '../support/entry-slots';
import {
  acceptInvitation,
  autoAssignEventSlotTiers,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getEvent,
  getEventSchedule,
  listContestConfigTemplates,
  listEventParticipants,
  openContest,
  releaseEvent,
  submitContestEntry,
  selectContestPick,
  updateEvent,
  type Client,
} from '@poolmaster/contract/sdk';
import { ContestStatus, ContestType, MatchStatus, Sport } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, contestTemplateFor, promoteToRootAdmin, setEventSlotsStatus } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { sportRowKeys } from '../support/sport-rows';
import { withHomeAwayRead } from '../support/match-requests';
import { committedEventLeague, deleteTestDataLeagues, loadedEventId, sendCommittedSet, type TestDataLeague } from '../support/test-data-league';
import { tierSetSlotPath } from './tier-set-slot';
import { openedLineupBoard } from '../support/opened-lineups';
import { scoreOfText } from '../support/score-text';

// The 2026 US Open men's and women's singles end to end over HTTP (#704, #3685): each draw's
// committed test data set (128 players, every match as played, the two men's retirements stated
// with the sets finished) loads into a league of this run's own through the load route and its
// syncs, as a root admin loads a pushed league. A commissioner runs a contest from the ATP's
// tiered setup (one player from each of six tiers, round values doubling from 1 to 64), and the
// settled contest scores each player for the matches they won.

const RUN = `tennis-${Date.now()}`;

afterAll(async () => {
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
  await disconnectFunctionalPrisma();
});

/**
 * One draw's set loaded into a league of the run's own: the draw and its field load first, dated
 * a few days out since release refuses an event that has started; the draw is tiered and released
 * with its lifecycle held, so the suite moves it; then every match's result loads.
 */
async function loadDraw(client: Client, tour: 'atp' | 'wta', label: string): Promise<{ league: TestDataLeague; eventId: string }> {
  const { league, set } = await committedEventLeague(getFunctionalPrisma(), {
    setFolder: `tennis-2026-us-open/${tour}`, eventExternalId: `${tour}-us-open-2026`, slotKeys: ['US_OPEN'], name: `US Open ${tour.toUpperCase()} ${label} ${RUN}`,
  });
  await sendCommittedSet(client, set, 'BEFORE_PLAY');
  const eventId = await loadedEventId(client, league, `${tour}-us-open-2026`);
  await updateEvent({ client, path: { eventId }, body: { autoLifecycleEnabled: false } });
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client, path: await tierSetSlotPath(client, eventId), body: {} })).response?.status).toBe(200);
  expect((await releaseEvent({ throwOnError: false, client, path: { eventId } })).response?.status).toBe(200);
  await sendCommittedSet(client, set, 'AFTER_PLAY');
  return { league, eventId };
}

describe('SDK Functional: the 2026 US Open singles draws', () => {
  beforeAll(async () => {
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await getFunctionalPrisma().sport.upsert({
      where: { sport: Sport.TENNIS },
      create: { sport: Sport.TENNIS, ...sportRowKeys(Sport.TENNIS) },
      update: {},
    });
  });

  it('loads both draws from their test data documents as seven rounds of 127 matches, every match played, Zverev and Rybakina the champions, the men\'s two retirements counting the sets finished', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Tennis Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // The men's draw has 31 seeds: Ruud, the 19th, withdrew and a lucky loser took his place.
    for (const [tour, champion, runnerUp, finalScore, seeded] of [
      ['atp', 'Alexander Zverev', 'Ben Shelton', [3, 1], 31],
      ['wta', 'Elena Rybakina', 'Aryna Sabalenka', [2, 1], 32],
    ] as const) {
      const { eventId } = await loadDraw(a, tour, 'draws');
      const event = expectDefined((await getEvent({ client: a, path: { eventId } })).data).event;
      expect([event.status, event.roundCount]).toEqual(['SCHEDULED', 7]);
      const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
      expect(field).toHaveLength(128);
      expect(field.filter((row) => row.seedNumber !== null)).toHaveLength(seeded);

      const bracket = expectDefined((await getEventSchedule({ client: a, path: { eventId } })).data).matches.map(withHomeAwayRead);
      expect(bracket).toHaveLength(127);
      // 64 first-round matches, halving each round to the final.
      expect([1, 2, 3, 4, 5, 6, 7].map((round) => bracket.filter((match) => match.roundNumber === round).length)).toEqual([64, 32, 16, 8, 4, 2, 1]);
      expect(bracket.every((match) => match.status === MatchStatus.COMPLETED)).toBe(true);
      const final = expectDefined(bracket.find((match) => match.roundNumber === 7));
      const nameOf = (rowId: string | null) => expectDefined(field.find((row) => row.id === rowId)).participant.name;
      const sets = await gameOneScores(a, final);
      const [winnerRow, loserRow, winnerSets, loserSets] = final.winnerSide === 'HOME'
        ? [final.homeSportEventParticipantId, final.awaySportEventParticipantId, sets.homeScore, sets.awayScore]
        : [final.awaySportEventParticipantId, final.homeSportEventParticipantId, sets.awayScore, sets.homeScore];
      expect([nameOf(winnerRow), nameOf(loserRow), winnerSets, loserSets]).toEqual([champion, runnerUp, ...finalScore]);

      if (tour === 'atp') {
        // A men's match is best of five, so a winner short of three sets is one whose opponent retired.
        const scored: (typeof bracket[number] & Awaited<ReturnType<typeof gameOneScores>>)[] = [];
        for (const match of bracket) scored.push({ ...match, ...(await gameOneScores(a, match)) });
        const shortWins = scored.filter((match) => Math.max(match.homeScore ?? 0, match.awayScore ?? 0) < 3)
          .map((match) => [match.roundNumber, nameOf(match.winnerSide === 'HOME' ? match.homeSportEventParticipantId : match.awaySportEventParticipantId), match.homeScore, match.awayScore]);
        expect(shortWins).toEqual([[1, 'Dane Sweeny', 2, 0], [5, 'Karen Khachanov', 2, 0]]);
      }
    }
  }, 420_000);

  it('scores and settles an entry from the ATP\'s tiered setup by matches won, a retirement a full win for the player who went through', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Tennis Settler' });
    await promoteToRootAdmin(admin);
    const a = admin.client;
    const { league: atp, eventId } = await loadDraw(a, 'atp', 'pool');
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const rowOf = (player: string) => expectDefined(field.find((row) => row.participant.name === player), player).id;

    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Tennis Commissioner', leagueName: `Baseline ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Tennis Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    // The run's league copies the ATP's tiered setup, as the migration that adds a league seeds it.
    const templateId = await contestTemplateFor([eventId], ContestType.TIERED, { templateKey: 'atp-tiered-doubling-upset-bonus' });
    const listed = expectDefined((await listContestConfigTemplates({ client: commissioner.client, query: { sportLeagueId: atp.sportLeagueId } })).data).templates;
    expect(listed.map((template) => template.id)).toContain(templateId);

    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: { name: `Slam Pool ${RUN}`, sportEventIds: [eventId], contestType: ContestType.TIERED, templateId },
    });
    expect([contest.response?.status, contest.error]).toEqual([201, undefined]);
    const contestId = expectDefined(contest.data).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    // One player from each tier of the field, as the tiers' auto-assignment fills them.
    const lineup = ['Alexander Zverev', 'Frances Tiafoe', 'Luciano Darderi', 'Alexander Blockx', 'Botic van de Zandschulp', 'Dane Sweeny'];
    const entryId = expectDefined((await enterContest({ client: member.client, path: { contestId } })).data).entry.id;
    for (const player of lineup) {
      expect((await selectContestPick({ throwOnError: false, client: member.client, path: { contestId, entryId, sportEventParticipantId: rowOf(player) } })).response?.status).toBe(200);
    }
    expect((await submitContestEntry({ body: {}, throwOnError: false, client: member.client, path: await entrySlotPath(member.client, contestId, entryId, eventId) })).response?.status).toBe(200);

    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    const board = await openedLineupBoard(member.client, contestId);
    const points = Object.fromEntries(board.entries.flatMap((entry) => entry.lineup.picks).map((pick) => [pick.participantName, scoreOfText(pick.totalText)]));
    // Zverev wins all seven rounds, 1 + 2 + ... + 64; Tiafoe loses the semifinal; Blockx retires
    // in the quarterfinal, so his four wins count and the retirement is a loss; Sweeny's first-round
    // win over Moutet, who retired, counts in full. The setup adds the upset bonus, so a win over a
    // better seed (an unseeded player counting as the field's worst seed) adds the seed difference.
    expect(points).toEqual({
      'Alexander Zverev': 127,
      'Frances Tiafoe': 35,
      'Luciano Darderi': 7,
      'Alexander Blockx': 42,
      'Botic van de Zandschulp': 42,
      'Dane Sweeny': 22,
    });

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = await getFunctionalPrisma().contestEntryStanding.findUniqueOrThrow({ where: { contestEntryId: entryId } });
    expect([settled.totalScore, settled.displayPosition]).toEqual([275, '1']);
  }, 300_000);
});
