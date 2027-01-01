import { entrySlotPath } from '../support/entry-slots';
import {
  acceptInvitation,
  createContest,
  enterContest,
  generateInviteLink,
  getSelectionState,
  openContest,
  selectContestPick,
  submitContestEntry,
  unselectContestPick,
} from '@poolmaster/contract/sdk';
import { ContestType, PicksSubmitRefusal } from '@poolmaster/shared/domain';
import { attachContestEvent, buildLeagueWithCommissioner, buildRegisteredUser, seedContestFixture, contestTemplateFor } from './builders';
import {
  cleanupFunctionalData,
  disconnectFunctionalPrisma,
  expectFunctionalError,
  getFunctionalPrisma,
} from './setup';
import { randomUUID } from 'node:crypto';
import { expectDefined } from '../support/expect-defined';
import { SelectionPickResponseSchema } from '@poolmaster/shared/dto';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { unlinkContestsFromSportEvents } from '../support/contest-event-links';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedGolfTournament, priceWith, releaseTournament, tierByHand } from './loaded-golf';

// The suite's events are loaded into tours of the run's own (#3291): `deleteTestDataLeagues` takes
// them with their fields, once the contests and picks on them have gone.
const createdSportEventIds: string[] = [];

async function cleanupDraftArtifacts(): Promise<void> {
  const prisma = getFunctionalPrisma();
  if (createdSportEventIds.length > 0) {
    await prisma.contestEntryPick.deleteMany({ where: { sportEventParticipant: { sportEventId: { in: createdSportEventIds } } } });
    await unlinkContestsFromSportEvents(prisma, createdSportEventIds);
    createdSportEventIds.length = 0;
  }
}

/**
 * A tiered contest with two entries on one small event, attached after both entered: enough for
 * the selection-room guards that answer before any participant is read (whose entry it is,
 * whether the contest exists).
 */
async function seedRoomGuardFixture() {
  const { commissioner, league } = await buildLeagueWithCommissioner({
    displayName: 'Draft Commissioner',
    leagueName: 'Draft Functional League',
  });
  const challenger = await buildRegisteredUser({
    displayName: 'Draft Challenger',
  });

  const inviteResponse = await generateInviteLink({
    client: commissioner.client,
    path: {
      id: league.id,
    },
    body: {
      maxUses: 1,
    },
  });

  await acceptInvitation({
    client: challenger.client,
    body: {
      inviteCode: inviteResponse.data.invitation.inviteCode,
    },
  });

  const { contestId } = await seedContestFixture(league.id, {
    name: 'Draft Functional Contest',
    contestType: ContestType.TIERED,
  });

  const commissionerEntry = await enterContest({
    client: commissioner.client,
    path: {
      contestId,
    },
  });

  const challengerEntry = await enterContest({
    client: challenger.client,
    path: {
      contestId,
    },
  });
  // A selection room is always one event's (#713).
  const event = await seedMultiTierGolfEvent({ tierCount: 1, golfersPerTier: 1 });
  await attachContestEvent(contestId, event.sportEventId);

  return {
    contestId,
    commissioner,
    challenger,
    commissionerEntryId: commissionerEntry.data.entry.id,
    challengerEntryId: challengerEntry.data.entry.id,
  };
}

/**
 * A budget-pick room of three picks with two entries and four priced golfers: $3,200, $5,100 and
 * two fillers at $1,000. Pass a cap to test the budget.
 */
async function seedBudgetPickFixture(options: { salaryCap?: number } = {}) {
  const { commissioner, league } = await buildLeagueWithCommissioner({
    displayName: 'Budget Commissioner',
    leagueName: 'Budget Functional League',
  });
  const challenger = await buildRegisteredUser({
    displayName: 'Budget Challenger',
  });

  const inviteResponse = await generateInviteLink({
    client: commissioner.client,
    path: {
      id: league.id,
    },
    body: {
      maxUses: 1,
    },
  });

  await acceptInvitation({
    client: challenger.client,
    body: {
      inviteCode: inviteResponse.data.invitation.inviteCode,
    },
  });

  const { contestId } = await seedContestFixture(league.id, {
    name: 'Budget Functional Contest',
    contestType: ContestType.BUDGET_PICK,
    configuration: {
      rules: {
        contestType: ContestType.BUDGET_PICK,
        rosterSize: 3,
        countedScores: 1,
      },
    },
  });

  const commissionerEntry = await enterContest({
    client: commissioner.client,
    path: {
      contestId,
    },
  });

  const challengerEntry = await enterContest({
    client: challenger.client,
    path: {
      contestId,
    },
  });

  // The event and its golfers are loaded as test data documents (#3291), then given the test's prices.
  const tournament = await loadedGolfTournament({ eventName: 'Budget Functional Event', golferNames: Array.from({ length: 4 }, () => `Draft Budget Player ${randomUUID().slice(0, 8)}`) });
  const event = { id: tournament.sportEventId };
  createdSportEventIds.push(event.id);
  const [firstGolfer, secondGolfer, ...fillers] = tournament.participants;
  const firstEventParticipant = { id: firstGolfer.sportEventParticipantId };
  const secondEventParticipant = { id: secondGolfer.sportEventParticipantId };
  // The cap is the event's slot's pricing, which the contest reads there (#2050).
  await priceWith(tournament, options.salaryCap ?? 10_000, [{ sportEventParticipantId: firstEventParticipant.id, price: 3200 }, { sportEventParticipantId: secondEventParticipant.id, price: 5100 }, ...fillers.map((golfer) => ({ sportEventParticipantId: golfer.sportEventParticipantId, price: 1000 }))]);

  await attachContestEvent(contestId, event.id);

  return {
    contestId,
    commissioner,
    challenger,
    commissionerEntryId: commissionerEntry.data.entry.id,
    challengerEntryId: challengerEntry.data.entry.id,
    sportEventId: event.id,
    firstEventParticipantId: firstEventParticipant.id,
    secondEventParticipantId: secondEventParticipant.id,
    /** The two $1,000 golfers, which fill a roster out. */
    fillerIds: fillers.map((golfer) => golfer.sportEventParticipantId),
  };
}

/** A tiered room with one tier and only the commissioner entered. */
async function seedTieredDraftFixture(options: {
  participantCount?: number;
  picksFromTier?: number;
} = {}) {
  const participantCount = options.participantCount ?? 1;
  const picksFromTier = options.picksFromTier ?? 1;
  const { commissioner, league } = await buildLeagueWithCommissioner({
    displayName: 'Tiered Draft Commissioner',
    leagueName: 'Tiered Draft Functional League',
  });
  const { contestId } = await seedContestFixture(league.id, {
    name: 'Tiered Draft Functional Contest',
    contestType: ContestType.TIERED,
    configuration: {
      // The contest's picks per tier, which every event tier takes (#479).
      rules: { contestType: ContestType.TIERED, picksPerTier: picksFromTier, countedScores: 1 },
    },
  });

  const entryResponse = await enterContest({
    client: commissioner.client,
    path: {
      contestId,
    },
  });

  // The event and its field are loaded as test data documents (#3291), then tiered by hand:
  // the selection room resolves selectionGroups through SportEventTierService, so every golfer
  // needs a real tier placement (plans/124 §4.5/§4.6b).
  const tournament = await loadedGolfTournament({ eventName: 'Tiered Functional Event', golferNames: Array.from({ length: participantCount }, (_, index) => `Draft Tiered Player ${index + 1} ${randomUUID().slice(0, 8)}`) });
  const event = { id: tournament.sportEventId };
  createdSportEventIds.push(event.id);
  const eventParticipantIds = tournament.participants.map((golfer) => golfer.sportEventParticipantId);
  await tierByHand(tournament, [{ tierKey: 'tier-1', tierNumber: 1 }], eventParticipantIds.map((sportEventParticipantId, index) => ({ sportEventParticipantId, tierKey: 'tier-1', tierOrderIndex: index + 1 })));

  await attachContestEvent(contestId, event.id);

  return {
    contestId,
    commissioner,
    entryId: entryResponse.data.entry.id,
    sportEventParticipantId: eventParticipantIds[0],
    sportEventParticipantIds: eventParticipantIds,
  };
}

/**
 * A contest-ready golf event with `tierCount` tiers of `golfersPerTier` golfers each, for a
 * contest made through the one managed create. Returns each tier's field-row ids in tier order.
 */
async function seedMultiTierGolfEvent(options: { tierCount: number; golfersPerTier: number }) {
  // The event and its field are loaded as test data documents (#3291), then tiered by hand.
  const names = Array.from({ length: options.tierCount }, (_, tierIndex) => Array.from({ length: options.golfersPerTier }, (_unused, golferIndex) => `Multi Tier Golfer ${tierIndex + 1}-${golferIndex + 1} ${randomUUID().slice(0, 8)}`));
  const tournament = await loadedGolfTournament({ eventName: 'Multi Tier Functional Event', golferNames: names.flat() });
  createdSportEventIds.push(tournament.sportEventId);
  const tierKeyOf = (tierIndex: number) => `tier-${tierIndex + 1}`;
  const rowOf = (name: string) => expectDefined(tournament.participants.find((golfer) => golfer.participantName === name)).sportEventParticipantId;
  const tierFieldRowIds = names.map((tier) => tier.map(rowOf));
  await tierByHand(
    tournament,
    Array.from({ length: options.tierCount }, (_, tierIndex) => ({ tierKey: tierKeyOf(tierIndex), tierNumber: tierIndex + 1 })),
    tierFieldRowIds.flatMap((tier, tierIndex) => tier.map((sportEventParticipantId, golferIndex) => ({ sportEventParticipantId, tierKey: tierKeyOf(tierIndex), tierOrderIndex: golferIndex + 1 }))),
  );
  // A contest is created only on a released event.
  await releaseTournament(tournament);

  return { sportEventId: tournament.sportEventId, tierFieldRowIds };
}

afterEach(async () => {
  await cleanupDraftArtifacts();
  await cleanupFunctionalData();
  await deleteTestDataLeagues(getFunctionalPrisma());
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: Roster Selection', () => {
  it('#200 rejects a selection for another squad\'s entry and a selection-state read for an unknown contest', async () => {
    const fixture = await seedRoomGuardFixture();

    const wrongEntryResponse = await selectContestPick({
      throwOnError: false,
      client: fixture.challenger.client,
      path: {
        contestId: fixture.contestId,
        entryId: fixture.commissionerEntryId,
        sportEventParticipantId: randomUUID(),
      },
    });

    expectFunctionalError(wrongEntryResponse, {
      status: 403,
      code: 'ENTRY_ACCESS_DENIED',
    });

    const wrongEntryUnselect = await unselectContestPick({
      throwOnError: false,
      client: fixture.challenger.client,
      path: {
        contestId: fixture.contestId,
        entryId: fixture.commissionerEntryId,
        sportEventParticipantId: randomUUID(),
      },
    });

    expectFunctionalError(wrongEntryUnselect, {
      status: 403,
      code: 'ENTRY_ACCESS_DENIED',
    });

    const missingStateResponse = await getSelectionState({
      throwOnError: false,
      client: fixture.commissioner.client,
      path: {
        contestId: randomUUID(),
      },
    });

    expectFunctionalError(missingStateResponse, {
      status: 404,
      code: 'CONTEST_NOT_FOUND',
    });
  });

  it('reads a budget-pick room and records a pick with its price, leaving the golfer open to other entries', async () => {
    const fixture = await seedBudgetPickFixture();

    const stateResponse = await getSelectionState({
      client: fixture.commissioner.client,
      path: {
        contestId: fixture.contestId,
      },
    });

    expect(stateResponse.data).toBeDefined();
    expect(stateResponse.data.contestId).toBe(fixture.contestId);
    expect(stateResponse.data.contestType).toBe(ContestType.BUDGET_PICK);
    expect(stateResponse.data.myEntryId).toBe(fixture.commissionerEntryId);
    expect(stateResponse.data.rosterSize).toBe(3);
    expect(stateResponse.data.pickHistories).toHaveLength(0);
    expect(stateResponse.data.selectionGroups?.flatMap((group) => group.participants.map((row) => row.sportEventParticipantId))).toEqual(
      expect.arrayContaining([fixture.firstEventParticipantId, fixture.secondEventParticipantId]),
    );

    const firstPickResponse = await selectContestPick({
      client: fixture.commissioner.client,
      path: {
        contestId: fixture.contestId,
        entryId: fixture.commissionerEntryId,
        sportEventParticipantId: fixture.firstEventParticipantId,
      },
    });

    expect(firstPickResponse.data).toBeDefined();
    expectMatchesSchema(SelectionPickResponseSchema, firstPickResponse.data);
    expect(firstPickResponse.data.picks).toHaveLength(1);
    expect(firstPickResponse.data.picks[0]).toEqual(
      expect.objectContaining({
        entryId: fixture.commissionerEntryId,
        participantId: fixture.firstEventParticipantId,
        price: 3200,
      }),
    );
    expect(firstPickResponse.data.lineupSummary).toMatchObject({ spent: 3200, openSlots: 2 });

    const afterPickStateResponse = await getSelectionState({
      client: fixture.commissioner.client,
      path: {
        contestId: fixture.contestId,
      },
    });

    expect(afterPickStateResponse.data.pickHistories).toHaveLength(1);
    expect(afterPickStateResponse.data.pickHistories[0]).toEqual(
      expect.objectContaining({
        entryId: fixture.commissionerEntryId,
        participantId: fixture.firstEventParticipantId,
        price: 3200,
      }),
    );
    expect(afterPickStateResponse.data.selectionGroups?.flatMap((group) => group.participants.map((row) => row.sportEventParticipantId))).toEqual(
      expect.arrayContaining([fixture.firstEventParticipantId, fixture.secondEventParticipantId]),
    );
  });

  // #93: the cap never refuses a pick; it refuses the submit, and the room shows the spend.
  it.each([
    { salaryCap: 9000, expectSubmitted: false },
    { salaryCap: 9300, expectSubmitted: true },
  ])('lets a budget entry pick three golfers ($9,300) under a $$salaryCap cap, and submits it only when it fits', async ({ salaryCap, expectSubmitted }) => {
    const fixture = await seedBudgetPickFixture({ salaryCap });
    const pickFor = (sportEventParticipantId: string) => selectContestPick({
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.commissionerEntryId, sportEventParticipantId },
    });

    expect((await pickFor(fixture.secondEventParticipantId)).response.status).toBe(200);
    expect((await pickFor(fixture.fillerIds[0])).response.status).toBe(200);
    const fullRoom = await pickFor(fixture.firstEventParticipantId);
    expect(fullRoom.response.status).toBe(200);
    expect(fullRoom.data.lineupSummary).toEqual({
      contestType: ContestType.BUDGET_PICK,
      salaryCap,
      spent: 9300,
      remaining: salaryCap - 9300,
      isOverBudget: !expectSubmitted,
      openSlots: 0,
      cheapestFill: 0,
    });
    // The pick's answer and the room say beforehand what the submit then does (#4364).
    const refusal = expectSubmitted ? null : PicksSubmitRefusal.OVER_BUDGET;
    expect(fullRoom.data.submitRefusal).toBe(refusal);
    const room = expectDefined((await getSelectionState({ client: fixture.commissioner.client, path: { contestId: fixture.contestId }, query: { entryId: fixture.commissionerEntryId } })).data);
    expect(room.submitRefusal).toBe(refusal);

    const submitted = await submitContestEntry({
      body: {},
      throwOnError: false,
      client: fixture.commissioner.client,
      path: await entrySlotPath(fixture.commissioner.client, fixture.contestId, fixture.commissionerEntryId, fixture.sportEventId),
    });

    if (expectSubmitted) {
      expect(submitted.response?.status).toBe(200);
      expect(submitted.data?.entries.find((entry) => entry.id === fixture.commissionerEntryId)?.status).toBe('SUBMITTED');
    } else {
      expectFunctionalError(submitted, { status: 409, code: 'ENTRY_OVER_BUDGET' });
      await expect(getFunctionalPrisma().contestEntrySlot.findFirstOrThrow({
        // A roster entry keeps one slot row (#2016).
        where: { contestEntryId: fixture.commissionerEntryId },
      })).resolves.toMatchObject({ status: 'DRAFT' });
    }
  });

  // #93: a full budget roster takes a new golfer only after one comes off, so a swap is unselect
  // then pick. The unselect leaves the submitted entry short, which sends it back to DRAFT, and
  // the dearer golfer leaves it over the cap, so it cannot count again until it fits.
  it('sends a submitted budget entry back to DRAFT when it swaps to a golfer over the cap, and refuses to resubmit it', async () => {
    const fixture = await seedBudgetPickFixture({ salaryCap: 6000 });
    const pickFor = (sportEventParticipantId: string) => selectContestPick({
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.commissionerEntryId, sportEventParticipantId },
    });
    const unpickFor = (sportEventParticipantId: string) => unselectContestPick({
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.commissionerEntryId, sportEventParticipantId },
    });
    const submit = async () => submitContestEntry({
      body: {},
      throwOnError: false,
      client: fixture.commissioner.client,
      path: await entrySlotPath(fixture.commissioner.client, fixture.contestId, fixture.commissionerEntryId, fixture.sportEventId),
    });
    const entryStatus = async () => (await getFunctionalPrisma().contestEntrySlot.findFirstOrThrow({
      // A roster entry keeps one slot row (#2016).
      where: { contestEntryId: fixture.commissionerEntryId },
    })).status;

    for (const id of [...fixture.fillerIds, fixture.firstEventParticipantId]) expect((await pickFor(id)).response.status).toBe(200);
    expect((await submit()).response?.status).toBe(200);
    expect(await entryStatus()).toBe('SUBMITTED');

    const unpicked = await unpickFor(fixture.firstEventParticipantId);
    expect(unpicked.response.status).toBe(200);
    expect(unpicked.data.entryStatus).toBe('DRAFT');
    // The answer says this change sent the submitted entry back to draft, and matches the published schema.
    expectMatchesSchema(SelectionPickResponseSchema, unpicked.data);
    expect(unpicked.data.returnedToDraft).toBe(true);
    const overCap = await pickFor(fixture.secondEventParticipantId);
    expect(overCap.response.status).toBe(200);
    expect(overCap.data.lineupSummary).toMatchObject({ spent: 7100, isOverBudget: true, openSlots: 0 });
    expect(overCap.data.entryStatus).toBe('DRAFT');
    // A draft before and after: this change sent nothing back.
    expect(overCap.data.returnedToDraft).toBe(false);
    expect(await entryStatus()).toBe('DRAFT');

    expectFunctionalError(await submit(), { status: 409, code: 'ENTRY_OVER_BUDGET' });
    expect(await entryStatus()).toBe('DRAFT');
  });

  // #1259: a pick change locks the entry row before it reads the entry's picks, so two changes
  // racing on one entry decide one after the other, never on the same picks.
  it('lets only one of two simultaneous selections onto a roster\'s last open place, refusing the other as complete', async () => {
    const fixture = await seedBudgetPickFixture();
    const pickFor = (sportEventParticipantId: string) => selectContestPick({
      throwOnError: false,
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.commissionerEntryId, sportEventParticipantId },
    });

    for (const id of fixture.fillerIds) expect((await pickFor(id)).response?.status).toBe(200);
    const answers = await Promise.all([pickFor(fixture.firstEventParticipantId), pickFor(fixture.secondEventParticipantId)]);

    expect(answers.map((answer) => answer.response?.status).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([200, 409]);
    expectFunctionalError(expectDefined(answers.find((answer) => answer.response?.status === 409), 'the refused selection'), { status: 409, code: 'ENTRY_COMPLETE' });
    const rows = await getFunctionalPrisma().contestEntryPick.findMany({ where: { entryId: fixture.commissionerEntryId } });
    expect(rows).toHaveLength(3);
  });

  it('answers both of two simultaneous selections of the same golfer with the one pick they hold', async () => {
    const fixture = await seedBudgetPickFixture();
    const pickFirst = () => selectContestPick({
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.commissionerEntryId, sportEventParticipantId: fixture.firstEventParticipantId },
    });

    const answers = await Promise.all([pickFirst(), pickFirst()]);

    expect(answers.map((answer) => answer.response.status)).toEqual([200, 200]);
    // Both answers show the entry holding the one golfer.
    expect(answers.map((answer) => answer.data.picks.length)).toEqual([1, 1]);
    expect(answers[0].data.picks[0]?.participantId).toEqual(answers[1].data.picks[0]?.participantId);
    const rows = await getFunctionalPrisma().contestEntryPick.findMany({ where: { entryId: fixture.commissionerEntryId } });
    expect(rows).toHaveLength(1);
  });

  it('reads a tiered room, submits a selection, and returns updated tiered state', async () => {
    const fixture = await seedTieredDraftFixture();

    const stateResponse = await getSelectionState({
      client: fixture.commissioner.client,
      path: {
        contestId: fixture.contestId,
      },
      query: {
        entryId: fixture.entryId,
      },
    });

    expect(stateResponse.data).toBeDefined();
    expect(stateResponse.data.contestId).toBe(fixture.contestId);
    expect(stateResponse.data.contestType).toBe(ContestType.TIERED);
    expect(stateResponse.data.myEntryId).toBe(fixture.entryId);
    expect(stateResponse.data.selectedEntryId).toBe(fixture.entryId);
    expect(stateResponse.data.selectionGroups).toHaveLength(1);
    expect(stateResponse.data.selectionGroups?.[0]).toEqual(
      expect.objectContaining({
        groupId: 'tier-1',
        groupName: 'Tier 1',
        groupNumber: 1,
        picksFromGroup: 1,
      }),
    );
    expect(stateResponse.data.selectionGroups?.[0]?.participants[0]).toEqual(
      expect.objectContaining({
        sportEventParticipantId: fixture.sportEventParticipantId,
        isSelected: false,
      }),
    );
    expect(stateResponse.data.pickHistories).toHaveLength(0);

    const submitResponse = await selectContestPick({
      client: fixture.commissioner.client,
      path: {
        contestId: fixture.contestId,
        entryId: fixture.entryId,
        sportEventParticipantId: fixture.sportEventParticipantId,
      },
    });

    // #1259: the answer is the entry's own change, not the room.
    expect(submitResponse.data).toBeDefined();
    expectMatchesSchema(SelectionPickResponseSchema, submitResponse.data);
    expect(submitResponse.data.contestId).toBe(fixture.contestId);
    expect(submitResponse.data.entryId).toBe(fixture.entryId);
    expect(submitResponse.data.entryStatus).toBe('DRAFT');
    expect(submitResponse.data.lineupSummary).toBeNull();
    expect(submitResponse.data.picks).toHaveLength(1);
    expect(submitResponse.data.picks[0]).toEqual(
      expect.objectContaining({
        entryId: fixture.entryId,
        participantId: fixture.sportEventParticipantId,
        tierId: 'tier-1',
        tierName: 'Tier 1',
      }),
    );
    expect(submitResponse.data).not.toHaveProperty('selectionGroups');

    // Selecting the held golfer again changes nothing: a repeat never unselects (#1259).
    const repeatResponse = await selectContestPick({
      client: fixture.commissioner.client,
      path: {
        contestId: fixture.contestId,
        entryId: fixture.entryId,
        sportEventParticipantId: fixture.sportEventParticipantId,
      },
    });
    expect(repeatResponse.data.picks.map((pick) => pick.participantId)).toEqual([fixture.sportEventParticipantId]);

    const afterPickStateResponse = await getSelectionState({
      client: fixture.commissioner.client,
      path: {
        contestId: fixture.contestId,
      },
      query: {
        entryId: fixture.entryId,
      },
    });

    expect(afterPickStateResponse.data.pickHistories).toHaveLength(1);
    expect(afterPickStateResponse.data.pickHistories[0]).toEqual(
      expect.objectContaining({
        participantId: fixture.sportEventParticipantId,
        tierId: 'tier-1',
        tierName: 'Tier 1',
      }),
    );
    expect(afterPickStateResponse.data.isComplete).toBe(true);
    expect(afterPickStateResponse.data.selectionGroups?.[0]?.selectedParticipantIds).toEqual([
      fixture.sportEventParticipantId,
    ]);
    expect(afterPickStateResponse.data.selectionGroups?.[0]?.participants[0]?.isSelected).toBe(true);
  });

  it('pool-master-mab replaces and unselects participants in a completed tiered entry group', async () => {
    const fixture = await seedTieredDraftFixture({ participantCount: 3, picksFromTier: 2 });
    const [firstParticipantId, secondParticipantId, replacementParticipantId] = fixture.sportEventParticipantIds;

    const pick = (sportEventParticipantId: string) => selectContestPick({
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.entryId, sportEventParticipantId },
    });
    const heldIds = (response: Awaited<ReturnType<typeof pick>>) => response.data.picks.map((row) => row.participantId);

    await pick(firstParticipantId);
    const secondPickResponse = await pick(secondParticipantId);

    expect(heldIds(secondPickResponse)).toEqual([firstParticipantId, secondParticipantId]);

    const replacementResponse = await pick(replacementParticipantId);

    expect(heldIds(replacementResponse)).toEqual([firstParticipantId, replacementParticipantId]);

    const unselectResponse = await unselectContestPick({
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.entryId, sportEventParticipantId: firstParticipantId },
    });

    expect(heldIds(unselectResponse)).toEqual([replacementParticipantId]);

    // Unselecting a golfer the entry no longer holds changes nothing.
    const repeatUnselect = await unselectContestPick({
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.entryId, sportEventParticipantId: firstParticipantId },
    });
    expect(heldIds(repeatUnselect)).toEqual([replacementParticipantId]);

    const room = await getSelectionState({ client: fixture.commissioner.client, path: { contestId: fixture.contestId }, query: { entryId: fixture.entryId } });
    expect(room.data.selectionGroups?.[0]?.selectedParticipantIds).toEqual([replacementParticipantId]);
  });

  // #479 — the defect: the selection room took each tier's pick count from the event and ignored
  // the commissioner's setting, so a "2 per tier" contest still allowed one golfer per tier.
  it('honours the commissioner\'s picksPerTier: a 3-tier contest at 2 per tier has a roster of 6, holds 2 golfers from one tier, and a third from that tier replaces the newest', async () => {
    const { commissioner, league } = await buildLeagueWithCommissioner({
      displayName: 'Picks Per Tier Commissioner',
      leagueName: 'Picks Per Tier Functional League',
    });
    const event = await seedMultiTierGolfEvent({ tierCount: 3, golfersPerTier: 3 });
    const [firstId, secondId, thirdId] = event.tierFieldRowIds[0];

    const created = await createContest({
      throwOnError: false,
      client: commissioner.client,
      path: { id: league.id },
      body: {
        name: 'Two Per Tier Contest',
        sportEventIds: [event.sportEventId],
        templateId: await contestTemplateFor([event.sportEventId], ContestType.TIERED),
        contestType: ContestType.TIERED,
        configuration: { maxEntriesPerSquad: 1, contestType: ContestType.TIERED, picksPerTier: 2, countedScores: 4 },
      },
    });
    expect(created.response?.status).toBe(201);
    const contestId = created.data?.contest.id as string;

    const opened = await openContest({ throwOnError: false, client: commissioner.client, path: { id: league.id, contestId } });
    expect(opened.response?.status).toBe(200);
    const entered = await enterContest({ client: commissioner.client, path: { contestId } });
    const entryId = entered.data.entry.id;
    expect(entryId).toBeTruthy();

    const room = await getSelectionState({ client: commissioner.client, path: { contestId }, query: { entryId } });
    expect(room.data.rosterSize).toBe(6);
    expect(room.data.selectionGroups?.map((group) => group.picksFromGroup)).toEqual([2, 2, 2]);

    const pick = (sportEventParticipantId: string) => selectContestPick({
      client: commissioner.client,
      path: { contestId, entryId, sportEventParticipantId },
    });
    await pick(firstId);
    const secondPick = await pick(secondId);
    expect(secondPick.data.picks.map((row) => row.participantId)).toEqual([firstId, secondId]);

    const thirdPick = await pick(thirdId);
    expect(thirdPick.data.picks.map((row) => row.participantId)).toEqual([firstId, thirdId]);
  });

  it('#198 lets two entries in a budget-pick room hold the same participant', async () => {
    const fixture = await seedBudgetPickFixture();

    const firstPickResponse = await selectContestPick({
      client: fixture.commissioner.client,
      path: { contestId: fixture.contestId, entryId: fixture.commissionerEntryId, sportEventParticipantId: fixture.firstEventParticipantId },
    });

    expect(firstPickResponse.data.picks).toHaveLength(1);

    const samePickResponse = await selectContestPick({
      client: fixture.challenger.client,
      path: { contestId: fixture.contestId, entryId: fixture.challengerEntryId, sportEventParticipantId: fixture.firstEventParticipantId },
    });

    // Both entries now hold it; each answer carries only its own entry's picks, so the challenger
    // sees one row, their own, and the commissioner's pick never reaches them.
    expect(samePickResponse.data.picks).toEqual([
      expect.objectContaining({
        entryId: fixture.challengerEntryId,
        participantId: fixture.firstEventParticipantId,
      }),
    ]);
    expect(samePickResponse.data.lineupSummary).toMatchObject({ openSlots: 2 });
  });
});
