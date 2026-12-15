import { deleteTestSportLeagues } from '../support/test-slots';
import {
  acceptInvitation,
  addEventParticipants,
  applyEventRaceResults,
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  createContest,
  createParticipant,
  enterContest,
  generateInviteLink,
  getContest,
  getContestLeaderboard,
  getSelectionState,
  listContestConfigTemplates,
  listEventParticipants,
  openContest,
  previewEventRaceResults,
  getEvent,
  releaseEvent,
  runContestDraw,
  updateEventParticipants,
} from '@poolmaster/shared/generated/hey-api';
import { ContestFormat, ContestStatus, ContestType, Sport } from '@poolmaster/shared/domain';
import { buildLeagueWithCommissioner, buildRegisteredUser, promoteToRootAdmin, createTestEvent, placedTemplate, setEventSlotsStatus } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { expectDefined } from '../support/expect-defined';
import { copyContestSetups } from '../support/contest-setups';
import { standardPricingFor } from './standard-pricing';
import { sportRowKeys } from '../support/sport-rows';
import { insertTestSportLeague } from '../support/test-sport-league';
import { byParticipantId } from './field-rows';
import { tierSetSlotPath } from './tier-set-slot';

// Horse racing end to end over HTTP (#622, #623): an admin builds a race and its field, a
// commissioner runs a Win/Place/Show contest from the sport's template, the draw deals each entry
// a horse, the admin enters the finishing order (provisional, then official), and the board and
// the settled contest score each entry by its horse's place.

const RUN = `race-${Date.now()}`;
const HORSES = ['Arrow', 'Bolt', 'Comet', 'Drift'];
// The template's points table is 5, 3, 1 with 0 for a non-finisher: Bolt and Comet dead-heat for
// second, so each takes second's 3 points.
const POINTS_BY_HORSE: Record<string, number> = { Arrow: 5, Bolt: 3, Comet: 3, Drift: 0 };

const created = {
  sportEventIds: new Set<string>(),
  sportLeagueIds: new Set<string>(),
  participantIds: new Set<string>(),
};

async function cleanup(): Promise<void> {
  const db = getFunctionalPrisma();
  const eventIds = [...created.sportEventIds];
  if (eventIds.length) {
    // Race results cascade with their field rows; standings, valuations and picks do not.
    await db.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventParticipantStanding.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    await db.sportEventSlotParticipantValuation.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: eventIds } } } });
    // A race is a FIELD match in its event (#2008); its sides hold the field rows.
    await db.sportEventRoundMatch.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventParticipant.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventRound.deleteMany({ where: { sportEventId: { in: eventIds } } });
    await db.sportEventSlotTier.deleteMany({ where: { slot: { sportEventId: { in: eventIds } } } });
    await db.sportEvent.deleteMany({ where: { id: { in: eventIds } } });
  }
  const leagueIds = [...created.sportLeagueIds];
  if (leagueIds.length) {
    await db.contestConfigTemplate.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  }
  if (created.participantIds.size) {
    await db.participant.deleteMany({ where: { id: { in: [...created.participantIds] } } });
  }
  if (leagueIds.length) {
    await deleteTestSportLeagues(db, leagueIds);
  }
}

afterAll(async () => {
  await cleanupFunctionalData();
  await cleanup();
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Horse racing Win/Place/Show', () => {
  it('scores and settles each drawn horse by its official finishing place, after refusing an incomplete official result', async () => {
    // The migration's reference row, restored in case an earlier suite cleared the sports table.
    await getFunctionalPrisma().sport.upsert({
      where: { sport: Sport.HORSE_RACING },
      create: { sport: Sport.HORSE_RACING, ...sportRowKeys(Sport.HORSE_RACING) },
      update: {},
    });
    const admin = await buildRegisteredUser({ displayName: 'Race Admin' });
    await promoteToRootAdmin(admin);
    const a = admin.client;

    // --- The race and its field ------------------------------------------------------------
    const circuit = await insertTestSportLeague(getFunctionalPrisma(), { sport: Sport.HORSE_RACING, name: `Harbour Racing ${RUN}` });
    const sportLeagueId = circuit.id;
    created.sportLeagueIds.add(sportLeagueId);
    await copyContestSetups(getFunctionalPrisma(), { fromSportLeagueName: 'US Thoroughbred', toSportLeagueId: sportLeagueId });

    const race = await createTestEvent({
      client: a,
      body: { sportLeagueId: sportLeagueId, championshipYear: 2099, name: `Harbour Stakes ${RUN}`, startDate: '2099-05-02T22:00:00.000Z', autoLifecycleEnabled: false },
    });
    expect(race.response?.status).toBe(201);
    const eventId = expectDefined(race.data).event.id;
    created.sportEventIds.add(eventId);
    // A race is one round by the sport's default.
    expect(expectDefined(race.data).event.roundCount).toBe(1);

    const horseIds: string[] = [];
    for (const horse of HORSES) {
      const participant = await createParticipant({
        client: a,
        body: { sportLeagueId, participantType: 'INDIVIDUAL', name: `${horse} ${RUN}` },
      });
      const id = expectDefined(participant.data).participant.id;
      created.participantIds.add(id);
      horseIds.push(id);
    }
    expect((await addEventParticipants({ client: a, path: { eventId }, body: { participantIds: horseIds } })).data.added).toBe(4);
    const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
    const horseByFieldRow = new Map(field.map((row) => [row.id, row.participant.name.replace(` ${RUN}`, '')]));
    // Release needs every runner tiered and priced and no tier empty: the admin enters each horse's
    // odds, and tiers and prices follow from them. Four runners can't fill three tiers of three, so
    // auto-assign spreads them 2/1/1.
    await updateEventParticipants({
      client: a,
      path: { eventId },
      body: { participants: field.map((row, index) => ({ sportEventParticipantId: row.id, oddsToWin: 2 + index * 3 })) },
    });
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

    // The race runs.
    expect((await setEventSlotsStatus(a, eventId, 'IN_PROGRESS')).data.event.status).toBe('IN_PROGRESS');

    // --- The finishing order: previewed, provisional, refused incomplete, then official -----
    const rows = await byParticipantId(a, eventId, [
      { playerName: `Arrow ${RUN}`, resultStatus: 'FINISHED' as const, finishPosition: 1, startPosition: 3 },
      { playerName: `Bolt ${RUN}`, resultStatus: 'FINISHED' as const, finishPosition: 2, startPosition: 1 },
      { playerName: `Comet ${RUN}`, resultStatus: 'FINISHED' as const, finishPosition: 2, startPosition: null },
      { playerName: `Drift ${RUN}`, resultStatus: 'DID_NOT_FINISH' as const, finishPosition: null, startPosition: null },
    ]);
    const preview = expectDefined((await previewEventRaceResults({ client: a, path: { eventId }, body: { isOfficial: true, rows } })).data);
    expect(preview.rollup).toMatchObject({ total: 4, matched: 4, unresolved: 0, invalid: 0 });
    expect(preview.orderErrors).toEqual([]);

    // Official needs every active runner: an official result missing one is refused, writing nothing.
    expectFunctionalError(
      await applyEventRaceResults({ throwOnError: false, client: a, path: { eventId }, body: { isOfficial: true, rows: rows.slice(0, 3) } }),
      { status: 422, code: 'RACE_RESULT_FIELD_INCOMPLETE' },
    );

    const provisional = await applyEventRaceResults({ throwOnError: false, client: a, path: { eventId }, body: { isOfficial: false, rows } });
    expect(provisional.response?.status).toBe(200);
    expect(expectDefined(provisional.data).participants.map((row) => row.race?.isOfficial)).toEqual([false, false, false, false]);
    const provisionalBoard = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(provisionalBoard.entries.map((entry) => entry.totalScore)).toEqual([null, null]);

    const official = await applyEventRaceResults({ throwOnError: false, client: a, path: { eventId }, body: { isOfficial: true, rows } });
    expect(official.response?.status).toBe(200);
    const officialField = expectDefined(official.data).participants;
    expect(Object.fromEntries(officialField.map((row) => [horseByFieldRow.get(row.id), row.standing?.displayPosition ?? null]))).toEqual({
      Arrow: '1', Bolt: 'T2', Comet: 'T2', Drift: null,
    });

    // --- The board, then the settled contest ------------------------------------------------
    // Each entry scores its drawn horse's points, ranked higher first (two 3s share first as T1).
    const pointsOf = (entryId: string) => POINTS_BY_HORSE[expectDefined(horseOfEntry.get(entryId))];
    const [commissionerPoints, memberPoints] = [pointsOf(commissionerEntryId), pointsOf(memberEntryId)];
    const placeOf = (own: number, other: number) => (own === other ? 'T1' : own > other ? '1' : '2');
    const expected = {
      [commissionerEntryId]: { totalScore: commissionerPoints, displayPosition: placeOf(commissionerPoints, memberPoints) },
      [memberEntryId]: { totalScore: memberPoints, displayPosition: placeOf(memberPoints, commissionerPoints) },
    };
    const standingsOf = (entries: Array<{ entryId: string; displayPosition: string | null; totalScore?: number | null }>) =>
      Object.fromEntries(entries.map((entry) => [entry.entryId, { totalScore: entry.totalScore, displayPosition: entry.displayPosition }]));
    const board = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(board.scoringDefinitionId).toBe('FINISH_POSITION_POINTS');
    expect(standingsOf(board.entries)).toEqual(expected);

    expect((await setEventSlotsStatus(a, eventId, 'COMPLETED')).data.event.status).toBe('COMPLETED');
    expect(expectDefined((await getContest({ client: member.client, path: { contestId } })).data).contest.status).toBe(ContestStatus.COMPLETED);
    const settled = expectDefined((await getContestLeaderboard({ client: member.client, path: { contestId } })).data);
    expect(standingsOf(settled.entries)).toEqual(expected);
  });
});
