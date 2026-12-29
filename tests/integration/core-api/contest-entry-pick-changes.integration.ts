/**
 * The one pick-change path, `changeEntryPick` (#1259): what an added pick stores, numbering,
 * swaps, removals and the entry row lock, and how it and `settleEntryEvent` settle the entry's
 * status under that lock (#1300). A pick no longer copies its contest's format (#2042).
 */
import { TEST_JOB_START } from '../../support/in-memory-background-jobs';
import { randomUUID } from 'node:crypto';
import { RosterPickPool } from '@poolmaster/shared/db';
import {
  cleanupTestData,
  getPrisma,
  setupIntegrationTests,
  teardownIntegrationTests,
  withBackgroundJobsFailing,
  integrationPickWrites,
  asWriteRoute,
  integrationAdapters,
} from '../helpers';
import { ContestEntryStatus, ParticipantType, contestEntryStatusMoveTo } from '@poolmaster/shared/domain';
import {
} from '../../../packages/core-api/src/modules/contest-entry-picks';
import { expectDefined } from '../../support/expect-defined';
import { whileTableRefuses } from '../refused-writes';
import { freshEventEdition } from '../../support/event-edition';
import { holdEntryLock, waitUntilBlockedBy } from '../contest-lock';
import { participantLeagueId } from '../../support/participant-league';
import { sportRowKeys } from '../../support/sport-rows';
import { contestOnEvents, entrySlotIdsOfRow } from '../../support/contest-rows';
import { contestLiveStandingsJob } from '../../support/live-standings-jobs';
import { createSlottedEvent } from '../../support/slotted-events';
import { pickChangeOnAnotherConnection } from '../../support/unreachable-states';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

/** Each seeded field row's canonical participant, which an added pick names. */
const participantBySportEventParticipant = new Map<string, string>();

interface FormatFixture {
  contestId: string;
  entryId: string;
  sportEventId: string;
  sportLeagueSeasonId: string;
  /** The contest's covered slot the entry's one row sits on (#2016). */
  contestSeasonSlotId: string;
  /** Two golfers in the event's field. */
  fieldIds: [string, string];
}

async function seedFixture(): Promise<FormatFixture> {
  const prisma = getPrisma();
  const suffix = randomUUID().slice(0, 8);

  const user = await prisma.user.create({
    data: {
      email: `pick-invariant-${suffix}@integration.test`,
      username: `pick-invariant-${suffix}`,
      firstName: 'Invariant',
      lastName: 'Pick',
      status: 'ACTIVE',
    },
  });
  const league = await prisma.league.create({
    data: {
      cupName: 'Test Cup', leagueCode: `PIN${suffix.toUpperCase()}`,
      name: `Invariant League ${suffix}`,
      iconKey: 'TROPHY',
    },
  });
  await prisma.leagueMembership.create({
    data: {
      leagueId: league.id,
      userId: user.id,
      role: 'COMMISSIONER',
      status: 'ACTIVE',
      joinedAt: new Date(),
    },
  });
  const squad = await prisma.squad.create({
    data: {
      leagueId: league.id,
      name: `Invariant Squad ${suffix}`,
      createdBy: user.id,
    },
  });

  const sport = await prisma.sport.upsert({
    where: { sport: 'GOLF' },
    create: { sport: 'GOLF', ...sportRowKeys('GOLF') },
    update: {},
  });
  const sportEvent = await createSlottedEvent(prisma, { ...(await freshEventEdition(prisma)), name: `Invariant Event ${suffix}`, status: 'SCHEDULED', slots: [{ startsAt: new Date('2030-01-01T12:00:00.000Z') }] });
  const fieldIds: [string, string] = ['', ''];
  for (const [index, name] of (['One', 'Two'] as const).entries()) {
    const participant = await prisma.sportLeagueParticipant.create({
      data: {
        sportLeagueId: await participantLeagueId(prisma, sport.id),
        name: `Invariant Participant ${name} ${suffix}`,
        participantType: ParticipantType.INDIVIDUAL,
      },
    });
    const sep = await prisma.sportEventParticipant.create({
      data: { sportEventId: sportEvent.id, participantId: participant.id },
    });
    fieldIds[index] = sep.id;
    participantBySportEventParticipant.set(sep.id, participant.id);
  }
  const contest = await prisma.contest.create({
    data: {
      leagueId: league.id,
      ...(await contestOnEvents(prisma, [sportEvent.id])),
      name: `Invariant Contest ${suffix}`,
      status: 'OPEN',
      contestType: 'TIERED',
    },
  });
  // The event's one covered slot: a roster entry's one row sits on it.
  const contestSeasonSlotId = expectDefined((await entrySlotIdsOfRow(prisma, contest.id)).at(0));
  const entry = await prisma.contestEntry.create({
    data: {
      contestId: contest.id,
      squadId: squad.id,
      entryNumber: 1,
      name: `Invariant Entry ${suffix}`,
      slots: { create: { contestSeasonSlotId, status: 'SUBMITTED', submittedAt: new Date() } },
    },
  });

  return {
    contestId: contest.id,
    entryId: entry.id,
    sportEventId: sportEvent.id,
    sportLeagueSeasonId: sportEvent.sportLeagueSeasonId,
    contestSeasonSlotId,
    fieldIds,
  };
}

/** A pick change that leaves the entry's status as it is. */
const unsettled = { at: new Date('2026-06-01T12:00:00.000Z'), settle: () => null };
const add = (sportEventParticipantId: string, lineupSlot = 1) => ({
  removePickId: null,
  add: { sportEventParticipantId, participantId: expectDefined(participantBySportEventParticipant.get(sportEventParticipantId)), lineupSlot },
});

describe('ContestEntryPick rows a pick change adds', () => {
  it('stores the added pick on its participant in the first lineup slot, not auto-picked', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();

    const result = await service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      ...unsettled,
      decide: () => add(fixture.fieldIds[0]),
    });

    const row = await prisma.contestEntryPick.findFirstOrThrow({ where: { entryId: fixture.entryId } });
    expect(result).toMatchObject({ picksChanged: true, statusChanged: false });
    expect(row).toEqual(expect.objectContaining({
      sportEventParticipantId: fixture.fieldIds[0],
      lineupSlot: 1,
      isAutoPicked: false,
    }));
  });
});

describe('ContestEntryPickService.changeEntryPick', () => {
  it('leaves a member\'s added picks unnumbered, since only a draw\'s deal has an order to keep, whichever entries pick at once (#2630)', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    const squad = await prisma.contestEntry.findUniqueOrThrow({ where: { id: fixture.entryId }, select: { squadId: true } });
    const rival = await prisma.contestEntry.create({
      data: { contestId: fixture.contestId, squadId: squad.squadId, entryNumber: 2, name: 'Rival entry' },
    });
    await service.changeEntryPick({ entryId: rival.id, sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, ...unsettled, decide: () => add(fixture.fieldIds[0]) });

    await service.changeEntryPick({ entryId: fixture.entryId, sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, ...unsettled, decide: () => add(fixture.fieldIds[1]) });

    const rows = await prisma.contestEntryPick.findMany({ where: { entry: { contestId: fixture.contestId } } });
    expect(rows.map((row) => row.pickSequence)).toEqual([null, null]);
    // Listed in the order they were made.
    const listed = await integrationAdapters().rosterPicks.findByEntriesAndEvents([rival.id, fixture.entryId], [fixture.sportEventId], RosterPickPool.EVENT_FIELD);
    expect(listed.map((pick) => pick.entryId)).toEqual([rival.id, fixture.entryId]);
    // Only the asked entry's picks, and only in the asked events.
    const own = await integrationAdapters().rosterPicks.findByEntriesAndEvents([fixture.entryId], [fixture.sportEventId], RosterPickPool.EVENT_FIELD);
    expect(own.map((pick) => pick.entryId)).toEqual([fixture.entryId]);
    await expect(integrationAdapters().rosterPicks.findByEntriesAndEvents([fixture.entryId], [randomUUID()], RosterPickPool.EVENT_FIELD)).resolves.toEqual([]);
  });

  it('hands decide the entry\'s picks in the event, and swaps one out for another in one change', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    await service.changeEntryPick({ entryId: fixture.entryId, sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, ...unsettled, decide: () => add(fixture.fieldIds[0]) });
    const first = await prisma.contestEntryPick.findFirstOrThrow({ where: { entryId: fixture.entryId } });
    const seen: unknown[] = [];

    const result = await service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      ...unsettled,
      decide: (picks) => {
        seen.push(...picks);
        return { ...add(fixture.fieldIds[1]), removePickId: first.id };
      },
    });

    const participant = await prisma.sportEventParticipant.findUniqueOrThrow({ where: { id: fixture.fieldIds[0] } });
    expect(seen).toEqual([{ id: first.id, sportEventParticipantId: fixture.fieldIds[0], participantId: participant.participantId, lineupSlot: 1 }]);
    expect(result).toMatchObject({ picksChanged: true, statusChanged: false });
    const remaining = await prisma.contestEntryPick.findMany({ where: { entryId: fixture.entryId } });
    expect(remaining.map((pick) => pick.sportEventParticipantId)).toEqual([fixture.fieldIds[1]]);
  });

  it('removes only the pick named, leaving the entry and its other picks in place', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    await service.changeEntryPick({ entryId: fixture.entryId, sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, ...unsettled, decide: () => add(fixture.fieldIds[0], 1) });
    await service.changeEntryPick({ entryId: fixture.entryId, sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, ...unsettled, decide: () => add(fixture.fieldIds[1], 2) });
    const removed = await prisma.contestEntryPick.findFirstOrThrow({ where: { entryId: fixture.entryId, sportEventParticipantId: fixture.fieldIds[1] } });

    await service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      ...unsettled,
      decide: () => ({ removePickId: removed.id, add: null }),
    });

    const remaining = await prisma.contestEntryPick.findMany({ where: { entryId: fixture.entryId } });
    expect(remaining.map((pick) => pick.sportEventParticipantId)).toEqual([fixture.fieldIds[0]]);
    await expect(prisma.contestEntry.count({ where: { id: fixture.entryId } })).resolves.toBe(1);
  });

  it('writes nothing and answers unchanged when decide declines the change', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();

    const result = await service.changeEntryPick({ entryId: fixture.entryId, sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, ...unsettled, decide: () => null });

    expect(result).toMatchObject({ picksChanged: false, statusChanged: false });
    await expect(prisma.contestEntryPick.count({ where: { entryId: fixture.entryId } })).resolves.toBe(0);
  });

  it('waits on the entry\'s row lock and decides on the pick the holder committed, so two changes never decide on the same picks', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    // The holder adds the first golfer under the entry's lock, as a concurrent pick change would.
    const holder = holdEntryLock(prisma, fixture.entryId, async (tx) => {
      await pickChangeOnAnotherConnection(tx, { entryId: fixture.entryId, sportEventParticipantId: fixture.fieldIds[0], lineupSlot: 1 });
    });
    const holderPid = await holder.ready;
    const seen: string[] = [];

    const change = service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      ...unsettled,
      decide: (picks) => {
        seen.push(...picks.map((pick) => pick.sportEventParticipantId));
        // A one-place roster: full once the holder's pick is there.
        return picks.length >= 1 ? null : add(fixture.fieldIds[1]);
      },
    });
    await waitUntilBlockedBy(prisma, holderPid);
    await holder.release();

    await expect(change).resolves.toMatchObject({ picksChanged: false, statusChanged: false });
    expect(seen).toEqual([fixture.fieldIds[0]]);
    const rows = await prisma.contestEntryPick.findMany({ where: { entryId: fixture.entryId } });
    expect(rows.map((row) => row.sportEventParticipantId)).toEqual([fixture.fieldIds[0]]);
  });
});

describe('ContestEntryPickService settling an entry\'s status under its lock (#1300)', () => {
  const eventRow = (fixture: FormatFixture) => getPrisma().contestEntrySlot.findUniqueOrThrow({
    where: { contestEntryId_contestSeasonSlotId: { contestEntryId: fixture.entryId, contestSeasonSlotId: fixture.contestSeasonSlotId } },
  });

  it('hands settle the lineup a change left and the status read under the lock, and returns the entry to DRAFT with its submit time cleared', async () => {
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    const seen: unknown[] = [];

    const result = await service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      at: new Date('2026-06-01T12:00:00.000Z'),
      decide: () => add(fixture.fieldIds[0]),
      settle: (state) => {
        seen.push({ status: state.status, picksChanged: state.picksChanged, picks: state.picks.map((pick) => pick.sportEventParticipantId) });
        return ContestEntryStatus.DRAFT;
      },
    });

    expect(seen).toEqual([{ status: ContestEntryStatus.SUBMITTED, picksChanged: true, picks: [fixture.fieldIds[0]] }]);
    expect(result).toEqual({ picksChanged: true, status: ContestEntryStatus.DRAFT, submittedAt: null, statusChanged: true });
    expect(await eventRow(fixture)).toMatchObject({ status: ContestEntryStatus.DRAFT, submittedAt: null });
  });

  it('hands settle a swap\'s lineup with the removed pick gone and the added pick as it was stored, without reading the picks again', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    await service.changeEntryPick({ entryId: fixture.entryId, sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, ...unsettled, decide: () => add(fixture.fieldIds[0]) });
    const first = await prisma.contestEntryPick.findFirstOrThrow({ where: { entryId: fixture.entryId } });
    const seen: unknown[] = [];

    await service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      at: new Date(),
      decide: () => ({ ...add(fixture.fieldIds[1], 2), removePickId: first.id }),
      settle: ({ picks }) => {
        seen.push(...picks);
        return null;
      },
    });

    const stored = await prisma.contestEntryPick.findFirstOrThrow({ where: { entryId: fixture.entryId } });
    expect(seen).toEqual([{
      id: stored.id,
      sportEventParticipantId: fixture.fieldIds[1],
      participantId: participantBySportEventParticipant.get(fixture.fieldIds[1]),
      lineupSlot: 2,
    }]);
  });

  it('writes neither the pick nor the status when settle refuses the change', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();

    await expect(service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      at: new Date(),
      decide: () => add(fixture.fieldIds[0]),
      settle: () => { throw new Error('refused'); },
    })).rejects.toThrow('refused');

    await expect(prisma.contestEntryPick.count({ where: { entryId: fixture.entryId } })).resolves.toBe(0);
    expect(await eventRow(fixture)).toMatchObject({ status: ContestEntryStatus.SUBMITTED });
  });

  it('puts back the removed pick and drops the added one when the status move cannot be written, so a swap and its status land together or not at all', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    await service.changeEntryPick({ entryId: fixture.entryId, sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, ...unsettled, decide: () => add(fixture.fieldIds[0]) });
    const kept = await prisma.contestEntryPick.findFirstOrThrow({ where: { entryId: fixture.entryId } });

    await expect(whileTableRefuses(getPrisma(), 'contest_entry_slots', 'UPDATE', () => service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      at: new Date(),
      decide: () => ({ ...add(fixture.fieldIds[1], 2), removePickId: kept.id }),
      settle: () => ContestEntryStatus.DRAFT,
    }))).rejects.toThrow();

    await expect(prisma.contestEntryPick.findMany({ where: { entryId: fixture.entryId } })).resolves.toEqual([kept]);
    expect(await eventRow(fixture)).toMatchObject({ status: ContestEntryStatus.SUBMITTED });
  });

  it('submits an event with no pick write, stamping its submit time, and answers unchanged for one already submitted', async () => {
    const prisma = getPrisma();
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    await prisma.contestEntrySlot.update({
      where: { contestEntryId_contestSeasonSlotId: { contestEntryId: fixture.entryId, contestSeasonSlotId: fixture.contestSeasonSlotId } },
      data: { status: ContestEntryStatus.DRAFT, submittedAt: null },
    });
    const at = new Date('2026-06-02T08:00:00.000Z');
    const submit = () => service.settleEntryEvent({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, field: [],
      at,
      settle: ({ status }) => (status === ContestEntryStatus.SUBMITTED ? null : ContestEntryStatus.SUBMITTED),
    });

    await expect(submit()).resolves.toEqual({ picksChanged: false, status: ContestEntryStatus.SUBMITTED, submittedAt: at, statusChanged: true });
    expect(await eventRow(fixture)).toMatchObject({ status: ContestEntryStatus.SUBMITTED, submittedAt: at });
    await expect(submit()).resolves.toEqual({ picksChanged: false, status: ContestEntryStatus.SUBMITTED, submittedAt: at, statusChanged: false });
  });
});

describe('ContestEntryPickService writing a status move\'s follow-ups with it (#1969)', () => {
  const eventRow = (fixture: FormatFixture) => getPrisma().contestEntrySlot.findUniqueOrThrow({
    where: { contestEntryId_contestSeasonSlotId: { contestEntryId: fixture.entryId, contestSeasonSlotId: fixture.contestSeasonSlotId } },
  });
  const rebuildJobs = (contestId: string) => getPrisma().backgroundJob.findMany({
    where: { dedupeKey: contestLiveStandingsJob(contestId, TEST_JOB_START).dedupeKey },
    select: { type: true, status: true },
  });
  const asDraft = (fixture: FormatFixture) => getPrisma().contestEntrySlot.update({
    where: { contestEntryId_contestSeasonSlotId: { contestEntryId: fixture.entryId, contestSeasonSlotId: fixture.contestSeasonSlotId } },
    data: { status: ContestEntryStatus.DRAFT, submittedAt: null },
  });
  const submitWith = (service: ReturnType<typeof integrationPickWrites>, fixture: FormatFixture) => service.settleEntryEvent({
    entryId: fixture.entryId,
    sportEventId: fixture.sportEventId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD, field: [],
    at: new Date('2026-06-02T08:00:00.000Z'),
    settle: ({ status }) => (status === ContestEntryStatus.SUBMITTED ? null : ContestEntryStatus.SUBMITTED),
    jobs: [contestLiveStandingsJob(fixture.contestId, TEST_JOB_START)],
  });

  it('writes the contest\'s leaderboard rebuild with a submit, and none for a submit that changes nothing', async () => {
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    await asDraft(fixture);

    await submitWith(service, fixture);
    await expect(rebuildJobs(fixture.contestId)).resolves.toEqual([{ type: 'CONTEST_LIVE_STANDINGS', status: 'QUEUED' }]);

    await getPrisma().backgroundJob.deleteMany({ where: { dedupeKey: contestLiveStandingsJob(fixture.contestId, TEST_JOB_START).dedupeKey } });
    await expect(submitWith(service, fixture)).resolves.toMatchObject({ statusChanged: false });
    await expect(rebuildJobs(fixture.contestId)).resolves.toEqual([]);
  });

  it('leaves the entry a draft when the submit\'s standings job cannot be written, so a submit never lands without the jobs it carries', async () => {
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    await asDraft(fixture);

    await expect(withBackgroundJobsFailing('CONTEST_LIVE_STANDINGS', () => submitWith(service, fixture))).rejects.toThrow();

    expect(await eventRow(fixture)).toMatchObject({ status: ContestEntryStatus.DRAFT, submittedAt: null });
  });

  it('writes the contest\'s leaderboard rebuild with a pick change that sends a submitted entry back to draft, and none with a change that keeps its status', async () => {
    const service = integrationPickWrites();
    const fixture = await seedFixture();
    const change = (fieldId: string, settle: () => ContestEntryStatus | null) => service.changeEntryPick({
      entryId: fixture.entryId,
      sportEventId: fixture.sportEventId, sportLeagueSeasonId: fixture.sportLeagueSeasonId, contestSeasonSlotId: fixture.contestSeasonSlotId, pool: RosterPickPool.EVENT_FIELD,
      at: new Date('2026-06-01T12:00:00.000Z'),
      decide: () => add(fieldId),
      settle,
      jobs: [contestLiveStandingsJob(fixture.contestId, TEST_JOB_START)],
    });

    await change(fixture.fieldIds[0], () => null);
    await expect(rebuildJobs(fixture.contestId)).resolves.toEqual([]);

    await change(fixture.fieldIds[1], () => ContestEntryStatus.DRAFT);
    await expect(rebuildJobs(fixture.contestId)).resolves.toEqual([{ type: 'CONTEST_LIVE_STANDINGS', status: 'QUEUED' }]);
    expect(await eventRow(fixture)).toMatchObject({ status: ContestEntryStatus.DRAFT });
  });
});

describe('ContestEntryPickWriter', () => {
  const writer = () => integrationAdapters().contestEntryPickWriter;
  const slotRow = (fixture: FormatFixture) => getPrisma().contestEntrySlot.findUnique({
    where: { contestEntryId_contestSeasonSlotId: { contestEntryId: fixture.entryId, contestSeasonSlotId: fixture.contestSeasonSlotId } },
    select: { status: true, submittedAt: true },
  });
  const rebuildJobsOf = (contestId: string) => getPrisma().backgroundJob.count({ where: { dedupeKey: contestLiveStandingsJob(contestId, TEST_JOB_START).dedupeKey } });

  describe('lockEntry', () => {
    it('waits while another transaction holds the entry\'s row lock, and goes on once it commits', async () => {
      const fixture = await seedFixture();
      const holder = holdEntryLock(getPrisma(), fixture.entryId);
      const holderPid = await holder.ready;

      const locking = asWriteRoute(() => writer().lockEntry(fixture.entryId));
      await waitUntilBlockedBy(getPrisma(), holderPid);
      await holder.release();

      await expect(locking).resolves.toBeUndefined();
    });
  });

  describe('findEntrySlot, and the picks RosterPicks.findOfEntryInEvent reads beside it', () => {
    it('reads the entry\'s contest, its row for the slot and its own picks in the event, oldest first, leaving out another entry\'s pick, and null for an unknown entry', async () => {
      const prisma = getPrisma();
      const fixture = await seedFixture();
      const firstId = await asWriteRoute(() => writer().addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId: fixture.entryId, pickedId: fixture.fieldIds[1], lineupSlot: 2 }));
      const secondId = await asWriteRoute(() => writer().addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId: fixture.entryId, pickedId: fixture.fieldIds[0], lineupSlot: 1 }));
      await prisma.contestEntryPick.update({ where: { id: firstId }, data: { pickedAt: new Date('2026-06-01T10:00:00.000Z') } });
      await prisma.contestEntryPick.update({ where: { id: secondId }, data: { pickedAt: new Date('2026-06-01T11:00:00.000Z') } });
      const other = await seedFixture();
      await asWriteRoute(() => writer().addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId: other.entryId, pickedId: other.fieldIds[0], lineupSlot: 1 }));

      const read = await writer().findEntrySlot(fixture.entryId, fixture.contestSeasonSlotId);
      const picks = await integrationAdapters().rosterPicks.findOfEntryInEvent(fixture.entryId, fixture.sportEventId, RosterPickPool.EVENT_FIELD);

      expect(read).toEqual({
        contestId: fixture.contestId,
        holdsSeasonTeamPicks: false,
        slot: { status: ContestEntryStatus.SUBMITTED, submittedAt: expect.any(Date) as unknown },
      });
      expect(picks).toEqual([
        { id: firstId, sportEventParticipantId: fixture.fieldIds[1], participantId: participantBySportEventParticipant.get(fixture.fieldIds[1]), lineupSlot: 2 },
        { id: secondId, sportEventParticipantId: fixture.fieldIds[0], participantId: participantBySportEventParticipant.get(fixture.fieldIds[0]), lineupSlot: 1 },
      ]);
      await expect(writer().findEntrySlot(randomUUID(), fixture.contestSeasonSlotId)).resolves.toBeNull();
    });
  });

  describe('removePick and addMemberPick', () => {
    it('removes the one pick named, leaving the entry\'s other pick, and adds a member\'s pick with no sequence, not auto-picked', async () => {
      const prisma = getPrisma();
      const fixture = await seedFixture();
      const keptId = await asWriteRoute(() => writer().addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId: fixture.entryId, pickedId: fixture.fieldIds[0], lineupSlot: 1 }));
      const removedId = await asWriteRoute(() => writer().addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId: fixture.entryId, pickedId: fixture.fieldIds[1], lineupSlot: 2 }));

      await asWriteRoute(() => writer().removePick({ pool: RosterPickPool.EVENT_FIELD, pickId: removedId }));
      const addedId = await asWriteRoute(() => writer().addMemberPick({ pool: RosterPickPool.EVENT_FIELD, entryId: fixture.entryId, pickedId: fixture.fieldIds[1], lineupSlot: 3 }));

      const rows = await prisma.contestEntryPick.findMany({ where: { entryId: fixture.entryId }, orderBy: { lineupSlot: 'asc' } });
      expect(rows.map((row) => ({ id: row.id, lineupSlot: row.lineupSlot, pickSequence: row.pickSequence, isAutoPicked: row.isAutoPicked }))).toEqual([
        { id: keptId, lineupSlot: 1, pickSequence: null, isAutoPicked: false },
        { id: addedId, lineupSlot: 3, pickSequence: null, isAutoPicked: false },
      ]);
    });
  });

  describe('moveEntryStatus', () => {
    it('moves the entry\'s row for the slot with its jobs, and answers null writing no job when the row is not in a status the move starts from', async () => {
      const fixture = await seedFixture();
      const slot = { contestEntryId: fixture.entryId, contestId: fixture.contestId, contestSeasonSlotId: fixture.contestSeasonSlotId };
      const jobs = [contestLiveStandingsJob(fixture.contestId, TEST_JOB_START)];

      await expect(asWriteRoute(() => writer().moveEntryStatus(slot, contestEntryStatusMoveTo(ContestEntryStatus.DRAFT), new Date(), jobs)))
        .resolves.toEqual({ status: ContestEntryStatus.DRAFT, submittedAt: null });
      expect(await slotRow(fixture)).toEqual({ status: ContestEntryStatus.DRAFT, submittedAt: null });
      await expect(rebuildJobsOf(fixture.contestId)).resolves.toBe(1);
      await getPrisma().backgroundJob.deleteMany({ where: { dedupeKey: contestLiveStandingsJob(fixture.contestId, TEST_JOB_START).dedupeKey } });

      await expect(asWriteRoute(() => writer().moveEntryStatus(slot, contestEntryStatusMoveTo(ContestEntryStatus.DRAFT), new Date(), jobs))).resolves.toBeNull();
      await expect(rebuildJobsOf(fixture.contestId)).resolves.toBe(0);
    });

    it('writes the entry\'s row for the slot when it has none, then submits it at the time given', async () => {
      const fixture = await seedFixture();
      await getPrisma().contestEntrySlot.deleteMany({ where: { contestEntryId: fixture.entryId } });
      const at = new Date('2026-06-03T09:00:00.000Z');

      await expect(asWriteRoute(() => writer().moveEntryStatus(
        { contestEntryId: fixture.entryId, contestId: fixture.contestId, contestSeasonSlotId: fixture.contestSeasonSlotId },
        contestEntryStatusMoveTo(ContestEntryStatus.SUBMITTED), at, [],
      ))).resolves.toEqual({ status: ContestEntryStatus.SUBMITTED, submittedAt: at });
      expect(await slotRow(fixture)).toEqual({ status: ContestEntryStatus.SUBMITTED, submittedAt: at });
    });
  });
});
