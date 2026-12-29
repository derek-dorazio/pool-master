import { entrySlotPath } from '../support/entry-slots';
import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestEntryStanding,
  getContestLeaderboard,
  listEventParticipants,
  openContest,
  getEvent,
  releaseEvent,
  replaceEventSlotTiers,
  submitContestEntry,
  selectContestPick,
  getContestConfiguration,
  updateEvent,
  type Client,
} from '@poolmaster/contract/sdk';
import { LeaderboardKind, ContestStatus, ContestType } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, copyOfSeededTemplate, promoteToRootAdmin, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectEntryStanding } from '../support/expect-entry-standing';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { committedEventLeague, deleteTestDataLeagues, loadedEventId, sendCommittedSet } from '../support/test-data-league';
import { scoreOfText } from '../support/score-text';

// Auto racing end to end over HTTP (#624): the Brickyard 400 loads from the committed NASCAR Cup
// Series set (#3290) into a series of the test's own, its field ranked as the documents state. A
// commissioner runs a contest from the series' default tiered template (its NASCAR points table
// comes with it), two entries pick one driver from each of the five tiers, the official finishing
// order loads through the scores sync, and the board and the settled contest score each entry by
// NASCAR Cup Series points. Then Formula 1 (#625): the Austrian Grand Prix from the committed
// Formula 1 set, set to four tiers, a contest from the series' default budget template, scored by
// F1 points with four drivers out of the race.

const RUN = `auto-${Date.now()}`;
const NASCAR_CUP_POINTS = [40, 35, ...Array.from({ length: 34 }, (_, index) => 34 - index), 1, 1, 1, 1];
// The four best ranked drivers of the race's 39, one to a tier; the fifth tier takes the rest.
const TOP_RANKED = ['Denny Hamlin', 'Ryan Blaney', 'Tyler Reddick', 'Ty Gibbs'];
// The official order the set states for the drivers the entries pick.
const FINISH: Record<string, number> = {
  'Corey Heim': 1, 'Christopher Bell': 2, 'Denny Hamlin': 5, 'Tyler Reddick': 10, 'Ty Gibbs': 12, 'Ryan Blaney': 26,
};

const created = { sportEventIds: new Set<string>() };

afterAll(async () => {
  await cleanupFunctionalData();
  const db = getFunctionalPrisma();
  await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: [...created.sportEventIds] } } } });
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

/** One race of a committed set loaded into a series of the test's own, with its lifecycle held: answers the series, the set and the race's id. */
async function loadedRace(a: Client, input: { setFolder: string; eventExternalId: string; slotKey: string; name: string }) {
  const { league, set } = await committedEventLeague(getFunctionalPrisma(), {
    setFolder: input.setFolder, eventExternalId: input.eventExternalId, slotKeys: [input.slotKey], name: input.name,
  });
  // The race and its field load first, a few days out, since release refuses a started event.
  await sendCommittedSet(a, set, 'BEFORE_PLAY');
  const eventId = await loadedEventId(a, league, input.eventExternalId);
  created.sportEventIds.add(eventId);
  await updateEvent({ client: a, path: { eventId }, body: { autoLifecycleEnabled: false } });
  return { set, eventId };
}

describe('SDK Functional: Auto racing NASCAR Cup Series points', () => {
  it('scores and settles two tiered entries by NASCAR Cup Series points on the loaded official order, from the series\' tiered template', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Race Control' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- The race and its field, loaded from the committed set ---------------------------------
    const { set, eventId } = await loadedRace(a, { setFolder: 'auto-racing-2026/nascar', eventExternalId: 'brickyard-400', slotKey: 'BRICKYARD_400', name: `NASCAR Cup Series ${RUN}` });
    // A race is one round, with the sport's five tiers.
    expect(expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.roundCount).toBe(1);
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 1 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    await releaseEvent({ client: a, path: { eventId } });
    expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    expect(field).toHaveLength(39);
    const driverOf = (fieldRowId: string) => expectDefined(field.find((row) => row.id === fieldRowId)).participant.name;
    const fieldRowOf = (driver: string) => expectDefined(field.find((row) => row.participant.name === driver), driver).id;
    const tierOf = (driver: string) => expectDefined(field.find((row) => row.id === fieldRowOf(driver))?.valuation?.sportEventTierId);
    expect(new Set(field.map((row) => row.valuation?.sportEventTierId)).size).toBe(5);
    expect(new Set(TOP_RANKED.map(tierOf)).size).toBe(4);
    expect(tierOf('Corey Heim')).toBe(tierOf('Christopher Bell'));

    // --- A contest from the NASCAR series' default template ------------------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Crew Chief', leagueName: `Pit Row ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Spotter' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    // The series' default setup, in the test's series: its NASCAR points table comes with it.
    const templateId = await copyOfSeededTemplate([eventId], 'nascar-cup-tiered-points');

    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Brickyard 400 Picks ${RUN}`,
        sportEventIds: [eventId],
        contestType: ContestType.TIERED,
        templateId,
      },
    });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    // The template's NASCAR place points are the contest's scoring.
    const configuration = expectDefined((await getContestConfiguration({ client: commissioner.client, path: { id: league.id, contestId } })).data).contest;
    expect(configuration.configuration.scoring).toEqual({
      scoringDefinition: 'FINISH_POSITION_POINTS',
      settings: { places: NASCAR_CUP_POINTS.map((points, index) => ({ place: index + 1, points })), didNotFinishPoints: 0 },
    });

    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    // --- Two entries, one driver from each tier ------------------------------------------------
    const enterWith = async (client: typeof a, lineup: string[]) => {
      const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
      for (const driver of lineup) {
        const pick = await selectContestPick({ throwOnError: false, client, path: { contestId, entryId, sportEventParticipantId: fieldRowOf(driver) } });
        expect(pick.response?.status).toBe(200);
      }
      expect((await submitContestEntry({ throwOnError: false, client, path: await entrySlotPath(client, contestId, entryId, eventId) })).response?.status).toBe(200);
      return entryId;
    };
    const commissionerEntryId = await enterWith(commissioner.client, [...TOP_RANKED, 'Corey Heim']);
    const memberEntryId = await enterWith(member.client, [...TOP_RANKED, 'Christopher Bell']);

    // --- The race runs, and its official order loads through the scores sync -----------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await sendCommittedSet(a, set, 'AFTER_PLAY');
    const results = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const finishOf = Object.fromEntries(results.map((row) => [driverOf(row.id), row.race?.finishPosition ?? null]));
    expect(Object.fromEntries(Object.keys(FINISH).map((driver) => [driver, finishOf[driver]]))).toEqual(FINISH);

    // --- The board, then the settled contest --------------------------------------------------
    // Both: 32 (Hamlin fifth) + 11 (Blaney 26th) + 27 (Reddick tenth) + 25 (Gibbs twelfth) = 95.
    // Commissioner: Heim won for 40, so 135. Member: Bell second for 35, so 130.
    const expected = {
      [commissionerEntryId]: { totalScore: 135, displayPosition: '1' },
      [memberEntryId]: { totalScore: 130, displayPosition: '2' },
    };
    const standingsOf = (entries: Array<{ entryId: string; displayPosition: string | null; totalScoreText: string | null }>) =>
      Object.fromEntries(entries.map((entry) => [entry.entryId, { totalScore: scoreOfText(entry.totalScoreText), displayPosition: entry.displayPosition }]));
    const board = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(board.scoringDefinitionId).toBe('FINISH_POSITION_POINTS');
    expect(standingsOf(board.entries)).toEqual(expected);
    expect(board.entries.map((entry) => entry.entryId)).toEqual([commissionerEntryId, memberEntryId]);
    // The winning lineup opened, live and then settled: each driver with its place, its points and its tier.
    const openedLineup = async () => {
      const { contestSeasonSlotId, ...rowPath } = await entrySlotPath(member.client, contestId, commissionerEntryId, eventId);
      const opened = expectEntryStanding((await getContestEntryStanding({ client: member.client, path: rowPath, query: { contestSeasonSlotId } })).data);
      if (opened.picks.kind !== LeaderboardKind.ROSTER) throw new Error('expected a lineup');
      return { place: opened.displayPosition, total: opened.totalText, picks: opened.picks.picks.map((pick) => [pick.participantName, pick.race?.finishPosition, pick.totalText, pick.tierNumber !== null]) };
    };
    const expectedLineup = {
      place: '1', total: '135',
      picks: [['Corey Heim', 1, '40', true], ['Denny Hamlin', 5, '32', true], ['Tyler Reddick', 10, '27', true], ['Ty Gibbs', 12, '25', true], ['Ryan Blaney', 26, '11', true]],
    };
    expect(await openedLineup()).toEqual(expectedLineup);

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(standingsOf(settled.entries)).toEqual(expected);
    expect(await openedLineup()).toEqual(expectedLineup);
  });
});

const FORMULA_1_POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
// The official order the set states for the drivers the entries pick: Sainz and Stroll were out
// of the race.
const F1_FINISH: Record<string, number | null> = {
  'George Russell': 1, 'Kimi Antonelli': 3, 'Oscar Piastri': 4, 'Isack Hadjar': 6, 'Lando Norris': 7,
  'Liam Lawson': 9, 'Arvid Lindblad': 10, 'Gabriel Bortoleto': 11, 'Carlos Sainz': null, 'Lance Stroll': null,
};

describe('SDK Functional: Auto racing Formula 1 points', () => {
  it('scores and settles two budget entries by F1 points on the loaded classification from the Formula 1 budget template, on a race set to four tiers', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Race Director' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- A grand prix and its field from the committed set, four tiers and prices --------------
    const { set, eventId } = await loadedRace(a, { setFolder: 'auto-racing-2026/f1', eventExternalId: 'austrian-grand-prix', slotKey: 'AUSTRIAN_GRAND_PRIX', name: `Formula 1 ${RUN}` });

    // A Formula 1 race is set to four tiers on the event's Tiers card, over the sport's five.
    const fourTiers = await replaceEventSlotTiers({
      throwOnError: false,
      client: a,
      path: await tierSetSlotPath(a, eventId),
      body: { tiers: [1, 2, 3, 4].map((n) => ({ tierKey: `tier-${n}`, tierNumber: n })) },
    });
    expect(fourTiers.response?.status).toBe(200);
    expect(expectDefined(fourTiers.data).tiers).toHaveLength(4);
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: 2 } })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    await releaseEvent({ client: a, path: { eventId } });
    expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    expect(field).toHaveLength(22);
    const fieldRowOf = (driver: string) => expectDefined(field.find((row) => row.participant.name === driver), driver);
    expect(new Set(field.map((row) => row.valuation?.sportEventTierId)).size).toBe(4);

    // --- A contest from the Formula 1 default: the budget preset ---------------------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Team Principal', leagueName: `Paddock ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Race Engineer' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    // The series' default setup, in the test's series: its F1 points table comes with it.
    const templateId = await copyOfSeededTemplate([eventId], 'formula-1-budget-points');

    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Austrian Grand Prix Picks ${RUN}`,
        sportEventIds: [eventId],
        contestType: ContestType.BUDGET_PICK,
        templateId,
      },
    });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    const configuration = expectDefined((await getContestConfiguration({ client: commissioner.client, path: { id: league.id, contestId } })).data).contest;
    expect(configuration.configuration.scoring).toEqual({
      scoringDefinition: 'FINISH_POSITION_POINTS',
      settings: { places: FORMULA_1_POINTS.map((points, index) => ({ place: index + 1, points })), didNotFinishPoints: 0 },
    });
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);

    // --- Two five-driver entries under the $50,000 cap -------------------------------------------
    const enterWith = async (client: typeof a, lineup: string[]) => {
      const entryId = expectDefined((await enterContest({ client, path: { contestId } })).data).entry.id;
      for (const driver of lineup) {
        const pick = await selectContestPick({ throwOnError: false, client, path: { contestId, entryId, sportEventParticipantId: fieldRowOf(driver).id } });
        expect(pick.response?.status).toBe(200);
      }
      expect((await submitContestEntry({ throwOnError: false, client, path: await entrySlotPath(client, contestId, entryId, eventId) })).response?.status).toBe(200);
      return entryId;
    };
    const commissionerEntryId = await enterWith(commissioner.client, ['George Russell', 'Oscar Piastri', 'Liam Lawson', 'Gabriel Bortoleto', 'Carlos Sainz']);
    const memberEntryId = await enterWith(member.client, ['Kimi Antonelli', 'Isack Hadjar', 'Lando Norris', 'Arvid Lindblad', 'Lance Stroll']);

    // --- The grand prix runs, and its classification loads through the scores sync -----------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await sendCommittedSet(a, set, 'AFTER_PLAY');
    const results = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const finishOf = Object.fromEntries(results.map((row) => [row.participant.name, row.race?.finishPosition ?? null]));
    expect(Object.fromEntries(Object.keys(F1_FINISH).map((driver) => [driver, finishOf[driver]]))).toEqual(F1_FINISH);

    // Commissioner: 25 (Russell won) + 12 (Piastri fourth) + 2 (Lawson ninth) + 0 (Bortoleto
    // eleventh) + 0 (Sainz out) = 39. Member: 15 (Antonelli third) + 8 (Hadjar sixth) + 6 (Norris
    // seventh) + 1 (Lindblad tenth) + 0 (Stroll out) = 30.
    const expected = {
      [commissionerEntryId]: { totalScore: 39, displayPosition: '1' },
      [memberEntryId]: { totalScore: 30, displayPosition: '2' },
    };
    const standingsOf = (entries: Array<{ entryId: string; displayPosition: string | null; totalScoreText: string | null }>) =>
      Object.fromEntries(entries.map((entry) => [entry.entryId, { totalScore: scoreOfText(entry.totalScoreText), displayPosition: entry.displayPosition }]));

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(settled.scoringDefinitionId).toBe('FINISH_POSITION_POINTS');
    expect(standingsOf(settled.entries)).toEqual(expected);
    expect(settled.entries.map((entry) => entry.entryId)).toEqual([commissionerEntryId, memberEntryId]);
  });
});
