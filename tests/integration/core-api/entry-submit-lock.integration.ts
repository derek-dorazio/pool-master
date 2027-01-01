/**
 * #1300 — a submit and a pick change on one entry take the entry's row lock and judge the lineup
 * and the entry's status under it, so neither decides on what the other is about to change.
 *
 * Each case holds the entry's lock in a transaction of its own, as the other writer would, makes
 * that writer's change in it, starts the request under test, waits until Postgres reports it
 * blocked behind the holder, and only then commits. The interleaving is fixed, not timed.
 *
 * #3990 — a submit's statements stay the same however many entries the contest holds, which its
 * route's query ceiling rests on.
 *
 * #4379 — the pick page's read says beforehand what a submit of the same lineup then does.
 *
 * #4119 — a submit whose caller's membership has left its cache stays within that ceiling.
 */
import { ContestEntryStatus, ContestStatus, ContestType, PicksSubmitRefusal, TiebreakerKind } from '@poolmaster/shared/domain';
import { SelectionStateResponseSchema } from '@poolmaster/shared/dto';
import { RequestQueryUsage } from '../../../packages/core-api/src/core/request-query-usage';
import { expectDefined } from '../../support/expect-defined';
import {
  authHeaders,
  cleanupTestData,
  deliverQueuedEmailAlone,
  getApp,
  getPrisma,
  leagueMembershipCache,
  setupIntegrationTests,
  teardownIntegrationTests,
  withoutJsonBodyHeaders,
} from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { holdEntryLock, waitUntilBlockedBy } from '../contest-lock';
import { okBody, seedEventWithField, seedLeagueWithTeams, seedTiers } from '../list-route-seeds';
import { contestOnEvents, contestTemplateId, entrySlotIdsOfRow, entrySlotsCreate } from '../../support/contest-rows';
import { scoringConfigurationIdWithTiebreaker } from '../../support/scoring-configuration';
import { linkTestSlot } from '../../support/test-slots';
import { newRulesConfigurationId } from '../../support/rules-configuration';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/**
 * An OPEN two-tier golf contest with a tiebreaker, one golfer a tier, and one team's entry holding both golfers
 * with the event in `status`: a complete lineup. `entries` in all, each other team's submitted, as
 * the room lists another team's only then, with no picks.
 */
async function seedFullEntry(status: ContestEntryStatus, entries = 1) {
  const prisma = getPrisma();
  const seeded = await seedLeagueWithTeams(entries);
  const squad = expectDefined(seeded.squads[0]);
  const owner = await prisma.user.findUniqueOrThrow({ where: { id: squad.createdBy } });
  const { event, field } = await seedEventWithField(2);
  await seedTiers(event.id, field, 2);
  const contest = await prisma.contest.create({
    data: {
      leagueId: seeded.league.id,
      ...(await contestOnEvents(prisma, [event.id])),
      name: `Lock ${seeded.suffix}`,
      status: ContestStatus.OPEN,
      contestType: ContestType.TIERED,
    },
  });
  await prisma.contestConfiguration.create({
    data: {
      scoringConfigurationId: await scoringConfigurationIdWithTiebreaker(prisma, { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -40, max: 10 }),
      contestId: contest.id,
      templateId: await contestTemplateId(prisma, contest.id),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 2 }),
    },
  });
  const entry = await prisma.contestEntry.create({
    data: {
      contestId: contest.id,
      squadId: squad.id,
      entryNumber: 1,
      name: squad.name,
      slots: await entrySlotsCreate(prisma, contest.id, { status, tiebreakerValue: -8, submittedAt: status === ContestEntryStatus.SUBMITTED ? new Date() : null }),
    },
  });
  await prisma.contestEntryPick.createMany({
    data: field.map((row, index) => ({
      entryId: entry.id, sportEventParticipantId: row.id, lineupSlot: index + 1,
    })),
  });
  for (const other of seeded.squads.slice(1)) {
    await prisma.contestEntry.create({
      data: { contestId: contest.id, squadId: other.id, entryNumber: 1, name: other.name, slots: await entrySlotsCreate(prisma, contest.id, { status: ContestEntryStatus.SUBMITTED, submittedAt: new Date() }) },
    });
  }
  // The roster entry's one row sits on the contest's entry slot (#2016).
  const [entrySlotId] = await entrySlotIdsOfRow(prisma, contest.id);
  return { contest, entry, event, entrySlotId, field, owner, headers: authHeaders(owner.id, owner.email) };
}

/** The roster entry's status: its one slot row's (#2016). */
async function entryStatus(entryId: string): Promise<string> {
  const row = await getPrisma().contestEntrySlot.findFirstOrThrow({ where: { contestEntryId: entryId } });
  return row.status;
}

describe('a submit and a pick change on one entry wait on its row lock (#1300)', () => {
  it('makes a submit wait for an unselect in flight and refuse the lineup the unselect left short', async () => {
    const prisma = getPrisma();
    const { contest, entry, entrySlotId, field, headers } = await seedFullEntry(ContestEntryStatus.DRAFT);
    const removed = expectDefined(field[1]);
    // The unselect, holding the entry's lock: its delete is made but not yet committed.
    const unselect = holdEntryLock(prisma, entry.id, async (tx) => {
      await tx.contestEntryPick.deleteMany({ where: { entryId: entry.id, sportEventParticipantId: removed.id } });
    });
    const holderPid = await unselect.ready;

    const submit = getApp().inject({
      method: 'POST',
      url: `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${entrySlotId}/submit`,
      headers: withoutJsonBodyHeaders(headers),
    });
    await waitUntilBlockedBy(prisma, holderPid);
    await unselect.release();

    const answer = await submit;
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ error: { code: 'ENTRY_LINEUP_INCOMPLETE' } });
    expect(await entryStatus(entry.id)).toBe(ContestEntryStatus.DRAFT);
  });

  it('sends a lineup back to DRAFT when a submit committed while the unselect waited on the lock', async () => {
    const prisma = getPrisma();
    const { contest, entry, field, headers } = await seedFullEntry(ContestEntryStatus.DRAFT);
    const removed = expectDefined(field[1]);
    // The submit, holding the entry's lock: the full lineup is SUBMITTED but not yet committed.
    const submit = holdEntryLock(prisma, entry.id, async (tx) => {
      await tx.contestEntrySlot.updateMany({
        where: { contestEntryId: entry.id },
        data: { status: ContestEntryStatus.SUBMITTED, submittedAt: new Date() },
      });
    });
    const holderPid = await submit.ready;

    const unselect = getApp().inject({
      method: 'DELETE',
      url: `/api/v1/selections/${contest.id}/entries/${entry.id}/picks/${removed.id}`,
      headers: withoutJsonBodyHeaders(headers),
    });
    await waitUntilBlockedBy(prisma, holderPid);
    await submit.release();

    const answer = await unselect;
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ entryStatus: ContestEntryStatus.DRAFT });
    expect(await entryStatus(entry.id)).toBe(ContestEntryStatus.DRAFT);
    await expect(prisma.contestEntryPick.count({ where: { entryId: entry.id } })).resolves.toBe(1);
  });
});

describe('the pick page\'s read says beforehand what the submit then does (#4379)', () => {
  it.each([
    { lineup: 'one golfer short', removed: 1, refusal: PicksSubmitRefusal.PICKS_INCOMPLETE, status: 409, code: 'ENTRY_LINEUP_INCOMPLETE' },
    { lineup: 'complete', removed: 0, refusal: null, status: 200, code: undefined },
  ])('answers submitRefusal $refusal for a tiered lineup that is $lineup, and the submit answers $status', async ({ removed, refusal, status, code }) => {
    const { contest, entry, entrySlotId, field, headers } = await seedFullEntry(ContestEntryStatus.DRAFT);
    await getPrisma().contestEntryPick.deleteMany({
      where: { entryId: entry.id, sportEventParticipantId: { in: field.slice(0, removed).map((row) => row.id) } },
    });

    const read = await getApp().inject({ method: 'GET', url: `/api/v1/selections/${contest.id}?entryId=${entry.id}`, headers });
    const room = okBody(read, SelectionStateResponseSchema);
    expect(room.submitRefusal).toBe(refusal);
    expect(room.lineupSummary).toBeNull();

    const submit = await getApp().inject({
      method: 'POST',
      url: `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${entrySlotId}/submit`,
      headers: withoutJsonBodyHeaders(headers),
    });
    expect(submit.statusCode).toBe(status);
    expect(submit.json<{ error?: { code: string } }>().error?.code).toBe(code);
  });
});

describe('a submit costs the same however many entries the contest holds (#3990)', () => {
  it('sends the same statements to submit one entry of 2 as one of 20 on an event of two slots, its receipt included', async () => {
    await expectSameStatementCount({
      route: 'POST /api/v1/selections/{contestId}/entries/{entryId}/slots/{contestSeasonSlotId}/submit',
      seed: async (entries) => {
        const seeded = await seedFullEntry(ContestEntryStatus.DRAFT, entries);
        await linkTestSlot(getPrisma(), { ...seeded.event, startDate: new Date(seeded.event.startDate.getTime() + 7 * 24 * 60 * 60 * 1000) });
        return seeded;
      },
      // The receipt goes out inside each run's count, not in one and after the other.
      call: async ({ contest, entry, entrySlotId, headers }) => {
        const response = await getApp().inject({
          method: 'POST',
          url: `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${entrySlotId}/submit`,
          headers: withoutJsonBodyHeaders(headers),
        });
        await deliverQueuedEmailAlone();
        return response;
      },
      rowsShown: (response) => {
        const room = okBody(response, SelectionStateResponseSchema);
        expect(room.entries.find((row) => row.id === room.selectedEntryId)?.status).toBe(ContestEntryStatus.SUBMITTED);
        return room.entries.length;
      },
    });
  });
});

describe('a submit whose caller\'s membership is not cached (#4119)', () => {
  it('reads the membership too, saves the name and tiebreaker the submit carries (#4313), and stays within the query ceiling its route declares', async () => {
    const { contest, entry, entrySlotId, event, owner, headers } = await seedFullEntry(ContestEntryStatus.DRAFT);
    // An event of a second slot is the costliest: which slot's set the lineup picks from is read too.
    await linkTestSlot(getPrisma(), { ...event, startDate: new Date(event.startDate.getTime() + 7 * 24 * 60 * 60 * 1000) });
    leagueMembershipCache.forget(contest.leagueId, owner.id);
    // The budget check asks each finished request's usage whether it went over: the asked one is the submit's.
    const asked = jest.spyOn(RequestQueryUsage.prototype, 'overBudget', 'get');
    try {
      const response = await getApp().inject({
        method: 'POST',
        url: `/api/v1/selections/${contest.id}/entries/${entry.id}/slots/${entrySlotId}/submit`,
        headers,
        payload: { entryName: 'Costliest Submit', tiebreakerValue: 0 },
      });

      expect(response.statusCode).toBe(200);
      const usage = asked.mock.contexts.find((each) => each instanceof RequestQueryUsage);
      expect(usage?.limit).toBe(34);
      expect(usage?.queryCount).toBe(34);
      expect(asked).toHaveLastReturnedWith(false);
    } finally {
      asked.mockRestore();
    }
  });
});
