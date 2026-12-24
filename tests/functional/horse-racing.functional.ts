import {
  acceptInvitation,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  enterContest,
  generateInviteLink,
  getContest,
  getContestLeaderboard,
  getSelectionState,
  listContestConfigTemplates,
  listEventParticipants,
  openContest,
  getEvent,
  releaseEvent,
  runContestDraw,
  updateEvent,
} from '@poolmaster/contract/sdk';
import { ContestFormat, ContestStatus, ContestType } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, placedTemplate, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { copyContestSetups } from '../support/contest-setups';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { committedEventLeague, deleteTestDataLeagues, loadedEventId, sendCommittedSet } from '../support/test-data-league';
import { scoreOfText } from '../support/score-text';

// Horse racing end to end over HTTP (#622, #623): the Kentucky Derby loads from the committed US
// Thoroughbred set (#3290) into a circuit of the test's own, a commissioner runs a Win/Place/Show
// contest from the sport's template, the draw deals each entry a horse, the official finishing
// order loads through the scores sync (six horses scratched, which never started), and the board
// and the settled contest score each entry by its horse's place.

const RUN = `race-${Date.now()}`;
// The template's points table is 5, 3, 1, with 0 for a horse that did not finish or never started.
const POINTS_BY_HORSE: Record<string, number> = { 'Golden Tempo': 5, Renegade: 3, Ocelli: 1 };
const SCRATCHED = ['Corona de Oro', 'Fulleffort', 'Great White', 'Right to Party', 'Silent Tactic', 'The Puma'];

const created = { sportEventIds: new Set<string>(), sportLeagueIds: new Set<string>() };

afterAll(async () => {
  await cleanupFunctionalData();
  const db = getFunctionalPrisma();
  await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: [...created.sportEventIds] } } } });
  await db.contestConfigTemplate.deleteMany({ where: { sportLeagueId: { in: [...created.sportLeagueIds] } } });
  await deleteTestDataLeagues(db);
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Horse racing Win/Place/Show', () => {
  it('scores and settles each drawn horse by its place in the loaded official order, a scratched horse scoring nothing', async () => {
    const admin = await buildRegisteredUser({ displayName: 'Race Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- The race and its field, loaded from the committed set ---------------------------------
    const { league: circuit, set } = await committedEventLeague(getFunctionalPrisma(), {
      setFolder: 'horse-racing-2026/thoroughbred', eventExternalId: 'kentucky-derby', slotKeys: ['KENTUCKY_DERBY'], name: `US Thoroughbred ${RUN}`,
    });
    const sportLeagueId = circuit.sportLeagueId;
    created.sportLeagueIds.add(sportLeagueId);
    await copyContestSetups(getFunctionalPrisma(), { fromSportLeagueName: 'US Thoroughbred', toSportLeagueId: sportLeagueId });
    // The race and its field load first, a few days out, since release refuses a started event.
    await sendCommittedSet(a, set, 'BEFORE_PLAY');
    const eventId = await loadedEventId(a, circuit, 'kentucky-derby');
    created.sportEventIds.add(eventId);
    await updateEvent({ client: a, path: { eventId }, body: { autoLifecycleEnabled: false } });
    // A race is one round by the sport's default.
    expect(expectDefined((await getEvent({ client: a, path: { eventId } })).data).event.roundCount).toBe(1);

    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    expect(field).toHaveLength(24);
    const horseByFieldRow = new Map(field.map((row) => [row.id, row.participant.name]));
    // Release needs every runner tiered and priced and no tier empty: tiers and prices follow from
    // the rankings the field states.
    expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: {} })).response?.status).toBe(200);
    expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);
    await releaseEvent({ client: a, path: { eventId } });
    expect((await getEvent({ client: a, path: { eventId } })).data.event.status).toBe('SCHEDULED');


    // --- A Win/Place/Show contest from the sport's template, entered and drawn ------------------
    const { commissioner, league } = await buildLeagueWithCommissioner({ displayName: 'Race Commissioner', leagueName: `Paddock ${RUN}` });
    const member = await buildRegisteredUser({ displayName: 'Race Member' });
    const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
    await acceptInvitation({ client: member.client, body: { inviteCode: expectDefined(invite.data).invitation.inviteCode } });

    // A contest is made from a contest type (#2014): sent no template, it is refused before its rules are read.
    expectFunctionalError(await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `No Points ${RUN}`,
        sportEventIds: [eventId],
        contestType: ContestType.RANDOM_DRAW,
        configuration: { contestType: ContestType.RANDOM_DRAW, maxEntriesPerSquad: 1, picksPerEntry: 1, countedScores: 1 },
      },
    }), { status: 400, code: 'CONTEST_CONFIGURATION_REQUIRED' });

    const templates = expectDefined((await listContestConfigTemplates({
      client: commissioner.client,
      query: { sportLeagueId },
    })).data).templates
      .filter((template) => template.contestFormat === ContestFormat.ROSTER);
    const drawTemplate = expectDefined(templates.find((template) => template.contestType === ContestType.RANDOM_DRAW), 'the random-draw template');
    const contest = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: `Win Place Show ${RUN}`,
        sportEventIds: [eventId],
        contestType: ContestType.RANDOM_DRAW,
        templateId: await placedTemplate([eventId], drawTemplate.id),
      },
    });
    expect(contest.response?.status).toBe(201);
    const contestId = expectDefined(contest.data).contest.id;
    expect((await openContest({ client: commissioner.client, path: { id: league.id, contestId } })).data.contest.status).toBe(ContestStatus.OPEN);
    const commissionerEntryId = expectDefined((await enterContest({ client: commissioner.client, path: { contestId } })).data).entry.id;
    const memberEntryId = expectDefined((await enterContest({ client: member.client, path: { contestId } })).data).entry.id;
    expect((await runContestDraw({ throwOnError: false, client: commissioner.client, path: { contestId } })).response?.status).toBe(200);
    const picks = expectDefined((await getSelectionState({ client: commissioner.client, path: { contestId }, query: { entryId: commissionerEntryId } })).data).pickHistories;
    const horseOfEntry = new Map(picks.map((pick) => [pick.entryId, expectDefined(horseByFieldRow.get(expectDefined(pick.participantId)))]));
    expect(horseOfEntry.size).toBe(2);

    // --- The race runs, and its official order loads through the scores sync -----------------
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');
    await sendCommittedSet(a, set, 'AFTER_PLAY');
    const officialField = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const placeOfHorse = Object.fromEntries(officialField.map((row) => [row.participant.name, row.standing?.displayPosition ?? null]));
    expect([placeOfHorse['Golden Tempo'], placeOfHorse['Renegade'], placeOfHorse['Ocelli']]).toEqual(['1', '2', '3']);
    expect(SCRATCHED.map((horse) => placeOfHorse[horse])).toEqual(SCRATCHED.map(() => null));
    expect(officialField.map((row) => row.race?.isOfficial)).toEqual(officialField.map(() => true));

    // --- The board, then the settled contest ------------------------------------------------
    // Each entry scores its drawn horse's points, ranked higher first (equal points share first as T1).
    const pointsOf = (entryId: string) => POINTS_BY_HORSE[expectDefined(horseOfEntry.get(entryId))] ?? 0;
    const [commissionerPoints, memberPoints] = [pointsOf(commissionerEntryId), pointsOf(memberEntryId)];
    const placeOf = (own: number, other: number) => (own === other ? 'T1' : own > other ? '1' : '2');
    const expected = {
      [commissionerEntryId]: { totalScore: commissionerPoints, displayPosition: placeOf(commissionerPoints, memberPoints) },
      [memberEntryId]: { totalScore: memberPoints, displayPosition: placeOf(memberPoints, commissionerPoints) },
    };
    const standingsOf = (entries: Array<{ entryId: string; displayPosition: string | null; totalScoreText: string | null }>) =>
      Object.fromEntries(entries.map((entry) => [entry.entryId, { totalScore: scoreOfText(entry.totalScoreText), displayPosition: entry.displayPosition }]));
    const board = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(board.scoringDefinitionId).toBe('FINISH_POSITION_POINTS');
    expect(standingsOf(board.entries)).toEqual(expected);

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(standingsOf(settled.entries)).toEqual(expected);
  });
});
