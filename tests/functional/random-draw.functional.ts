import {
  acceptInvitation,
  enterContest,
  generateInviteLink,
  getContest,
  getSelectionState,
  runContestDraw,
  selectContestPick,
  unselectContestPick,
} from '@poolmaster/contract/sdk';
import { ContestType, PicksSubmitRefusal } from '@poolmaster/shared/domain';
import { attachContestEvent, buildLeagueWithCommissioner, buildRegisteredUser, seedContestFixture } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { randomUUID } from 'node:crypto';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedGolfTournament } from './loaded-golf';
import { replaceContestRules } from '../support/rules-configuration';

// The random draw (#601) end to end over HTTP: members enter, nobody can pick, the
// commissioner's draw deals every entry its golfers, and the deal is then final and public.

// The suite's events are loaded into tours of the run's own (#3291): `deleteTestDataLeagues` takes
// them with their fields, once the contests and picks on them have gone.
const createdSportEventIds: string[] = [];

async function cleanupDrawArtifacts(): Promise<void> {
  const prisma = getFunctionalPrisma();
  if (createdSportEventIds.length > 0) {
    await prisma.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: createdSportEventIds } } } });
    await unlinkContestsFromSportEvents(prisma, createdSportEventIds);
    createdSportEventIds.length = 0;
  }
}

/** An open random-draw contest dealing one golfer each, entered by the commissioner and a member, on a field of three. */
async function seedRandomDrawFixture() {
  const { commissioner, league } = await buildLeagueWithCommissioner({
    displayName: 'Draw Commissioner',
    leagueName: 'Draw Functional League',
  });
  const member = await buildRegisteredUser({ displayName: 'Draw Member' });
  const invite = await generateInviteLink({ client: commissioner.client, path: { id: league.id }, body: { maxUses: 1 } });
  await acceptInvitation({ client: member.client, body: { inviteCode: invite.data.invitation.inviteCode } });

  const { contestId } = await seedContestFixture(league.id, {
    name: 'Draw Functional Contest',
    contestType: ContestType.RANDOM_DRAW,
    configuration: {
      rules: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1 },
    },
  });

  const commissionerEntry = await enterContest({ client: commissioner.client, path: { contestId } });
  const memberEntry = await enterContest({ client: member.client, path: { contestId } });

  // The event and its field of three are loaded as test data documents (#3291).
  const tournament = await loadedGolfTournament({ eventName: 'Draw Functional Event', golferNames: Array.from({ length: 3 }, () => `Draw Golfer ${randomUUID().slice(0, 8)}`) });
  const event = { id: tournament.sportEventId };
  createdSportEventIds.push(event.id);
  const fieldIds = tournament.participants.map((golfer) => golfer.sportEventParticipantId);
  await attachContestEvent(contestId, event.id);

  return {
    contestId,
    commissioner,
    member,
    commissionerEntryId: commissionerEntry.data.entry.id,
    memberEntryId: memberEntry.data.entry.id,
    fieldIds,
  };
}

afterEach(async () => {
  await cleanupDrawArtifacts();
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Sweepstakes', () => {
  it('refuses a member\'s pick and a member\'s draw, then the commissioner\'s draw deals and submits every entry, revealing each entry\'s golfer to the league', async () => {
    const fixture = await seedRandomDrawFixture();
    const { contestId } = fixture;

    const memberPick = await selectContestPick({
      throwOnError: false,
      client: fixture.member.client,
      path: { contestId, entryId: fixture.memberEntryId, sportEventParticipantId: fixture.fieldIds[0] ?? '' },
    });
    expectFunctionalError(memberPick, { status: 409, code: 'SELECTION_DEALT_BY_DRAW' });

    const memberDraw = await runContestDraw({ throwOnError: false, client: fixture.member.client, path: { contestId } });
    expect(memberDraw.response?.status).toBe(403);

    const drawn = await runContestDraw({ client: fixture.commissioner.client, path: { contestId } });
    expect(drawn.data.drawnAt).toEqual(expect.any(String));
    expect(drawn.data.entries.map((entry) => entry.status)).toEqual(['SUBMITTED', 'SUBMITTED']);

    // The member reads the commissioner's entry while the contest is still open: a draw is public.
    const memberView = await getSelectionState({
      client: fixture.member.client,
      path: { contestId },
      query: { entryId: fixture.commissionerEntryId },
    });
    expect(memberView.data.selectedEntryId).toBe(fixture.commissionerEntryId);
    // A drawn field is listed by name, with no tier or price (#4080).
    const listed = memberView.data.selectionGroups?.[0]?.participants ?? [];
    const names = listed.map((row) => row.participantName);
    expect(names).toHaveLength(fixture.fieldIds.length);
    expect(names).toEqual([...names].sort((left, right) => left.localeCompare(right)));
    expect(listed.every((row) => row.price === null && row.orderIndex === null)).toBe(true);
    const dealt = memberView.data.pickHistories.map((pick) => pick.participantId);
    expect(dealt).toHaveLength(2);
    expect(new Set(dealt).size).toBe(2);
    expect(dealt.every((id) => id !== null && fixture.fieldIds.includes(id))).toBe(true);
    expect(memberView.data.pickHistories.map((pick) => pick.entryId).sort())
      .toEqual([fixture.commissionerEntryId, fixture.memberEntryId].sort());

    // A dealt golfer cannot be unselected either: the draw is final (#1259).
    const memberDealt = memberView.data.pickHistories.find((pick) => pick.entryId === fixture.memberEntryId)?.participantId;
    const memberUnpick = await unselectContestPick({
      throwOnError: false,
      client: fixture.member.client,
      path: { contestId, entryId: fixture.memberEntryId, sportEventParticipantId: memberDealt ?? '' },
    });
    expectFunctionalError(memberUnpick, { status: 409, code: 'SELECTION_DEALT_BY_DRAW' });
  });

  it('says a sweepstakes\' members do not pick, that an entry is still owed its picks before the draw, and that its dealt picks are closed after it (#4379)', async () => {
    const { contestId, commissioner, commissionerEntryId } = await seedRandomDrawFixture();
    const room = async () => (await getSelectionState({ client: commissioner.client, path: { contestId }, query: { entryId: commissionerEntryId } })).data;

    const contest = await getContest({ client: commissioner.client, path: { contestId } });
    expect(contest.data.contest.membersPick).toBe(false);
    expect(await room()).toMatchObject({ submitRefusal: PicksSubmitRefusal.PICKS_INCOMPLETE, lineupSummary: null });

    await runContestDraw({ client: commissioner.client, path: { contestId } });
    expect((await room()).submitRefusal).toBe(PicksSubmitRefusal.PICKS_CLOSED);
  });

  it('answers drawOpen true in the room before the draw, and false in the draw\'s answer and the room once drawn', async () => {
    const fixture = await seedRandomDrawFixture();
    const { contestId } = fixture;

    const before = await getSelectionState({ client: fixture.commissioner.client, path: { contestId } });
    expect(before.data.drawOpen).toBe(true);

    const drawn = await runContestDraw({ client: fixture.commissioner.client, path: { contestId } });
    expect(drawn.data.drawOpen).toBe(false);

    const after = await getSelectionState({ client: fixture.commissioner.client, path: { contestId } });
    expect(after.data.drawOpen).toBe(false);
  });

  it('refuses a second draw, and closes entries once drawn', async () => {
    const fixture = await seedRandomDrawFixture();
    const { contestId } = fixture;
    await runContestDraw({ client: fixture.commissioner.client, path: { contestId } });

    const again = await runContestDraw({ throwOnError: false, client: fixture.commissioner.client, path: { contestId } });
    expectFunctionalError(again, { status: 409, code: 'CONTEST_DRAW_ALREADY_RUN' });

    const lateEntry = await enterContest({ throwOnError: false, client: fixture.member.client, path: { contestId } });
    expectFunctionalError(lateEntry, { status: 400, code: 'CONTEST_ENTRY_LOCKED' });
  });

  it('refuses a draw the field cannot deal, dealing nothing', async () => {
    const fixture = await seedRandomDrawFixture();
    const { contestId } = fixture;
    const prisma = getFunctionalPrisma();
    await replaceContestRules(prisma, contestId, { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 2, countedScores: 1 });

    const refused = await runContestDraw({ throwOnError: false, client: fixture.commissioner.client, path: { contestId } });

    expectFunctionalError(refused, { status: 409, code: 'CONTEST_DRAW_FIELD_TOO_SMALL' });
    expect(await prisma.contestEntryPick.count({ where: { entry: { contestId } } })).toBe(0);
  });
});
