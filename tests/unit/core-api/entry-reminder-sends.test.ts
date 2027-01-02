/**
 * A commissioner's "Send reminder" on a contest (#4109): when the contest page offers it, what a
 * press refuses, and that a press writes one send with one job. Who is emailed is
 * `entry-reminders.test.ts`'.
 */
import { BackgroundJobType, EntryReminderBlock, LeaguePlan, LeagueStatus, type ContestWithDraw } from '@poolmaster/shared/domain';
import type { ContestEntryReminderSendWrite } from '@poolmaster/shared/db';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events/domain-event';
import { EntryReminderSends } from '../../../packages/core-api/src/modules/notifications/entry-reminder-sends';
import { manualReminderSlotOf, type ManualReminder } from '../../../packages/core-api/src/modules/notifications/entry-reminders';
import { buildLeague } from '../../factories';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { testDomainEvents } from '../../support/domain-events';
import { expectDefined } from '../../support/expect-defined';
import { fakeLogger } from '../../support/fake-logger';
import { calledVia, viaCommissioner } from '../../support/in-memory-background-jobs';
import { planEntitlementsOver } from '../../support/plan-entitlements';

const HOUR = 60 * 60_000;
const NOW = new Date('2026-04-06T12:00:00.000Z');
const CLOSES_AT = new Date('2026-04-09T11:40:00.000Z');
/** The shipped wait between two sends. */
const WAIT_HOURS = 24;

interface Setup {
  plan?: LeaguePlan;
  leagueStatus?: LeagueStatus;
  /** When the slot's newest send went; null for none. */
  lastSentAt?: Date | null;
  /** How many people are left to remind; null while the contest takes no entries. */
  peopleLeft?: number | null;
}

async function setup({ plan = LeaguePlan.PRO, leagueStatus = LeagueStatus.ACTIVE, lastSentAt = null, peopleLeft = 22 }: Setup = {}) {
  const world = new InMemoryContestWorld();
  const league = world.addLeague();
  const event = world.addSportEvent({ startDate: CLOSES_AT });
  const { id } = world.addContest(league.id, { sportEventIds: [event.id], leagueStatus });
  const contest: ContestWithDraw = expectDefined(await world.contestRepo().findWithDrawById(id), 'the contest');
  const slotId = expectDefined(manualReminderSlotOf(contest, NOW), 'its slot');
  const calls: string[] = [];
  const recorded: Array<{ send: ContestEntryReminderSendWrite; jobs: Array<{ type: string; payload: unknown }> }> = [];
  const reminder: ManualReminder | null = peopleLeft === null ? null : { contestSeasonSlotId: slotId, countPeople: () => Promise.resolve(peopleLeft) };
  // The app's own map of what follows a send, over a queue in memory.
  const domainEvents = testDomainEvents();
  const collect = jest.spyOn(domainEvents, 'collect');
  const sends = calledVia(new EntryReminderSends({
    contests: { findWithDrawById: async (contestId) => { calls.push('read contest'); return contestId === id ? contest : null; } },
    sends: {
      lockContest: async () => { calls.push('lock'); },
      findNewestSentAt: async (contestId, contestSeasonSlotId) => (contestId === id && contestSeasonSlotId === slotId ? lastSentAt : null),
      record: async (send, jobs) => { calls.push('record'); recorded.push({ send, jobs: jobs.map(({ type, payload }) => ({ type, payload })) }); },
    },
    reminders: { findManual: async () => reminder },
    planEntitlements: planEntitlementsOver({ findById: async (leagueId) => buildLeague({ id: leagueId, plan }) }),
    readConfig: () => ({ manualEntryReminderWaitHours: WAIT_HOURS }),
    domainEvents,
    now: () => NOW,
    logger: fakeLogger(),
  }), { send: viaCommissioner() });
  return { sends, contest, slotId, leagueId: league.id, calls, recorded, collect };
}

const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

describe('EntryReminderSends.offerOf', () => {
  it('allows a reminder on a plan with entry reminders when none was sent, and again once the wait after the last has passed to the minute', async () => {
    const never = await setup();
    await expect(never.sends.offerOf({ contest: never.contest, canManage: true, entriesOpen: true })).resolves.toEqual({ block: null, availableAgainAt: null, unlockedBy: null });

    const waited = await setup({ lastSentAt: ago(WAIT_HOURS) });
    await expect(waited.sends.offerOf({ contest: waited.contest, canManage: true, entriesOpen: true })).resolves.toEqual({ block: null, availableAgainAt: null, unlockedBy: null });
  });

  it('says a reminder was sent recently, and when the next may go, until the wait has passed', async () => {
    const { sends, contest } = await setup({ lastSentAt: ago(1) });

    await expect(sends.offerOf({ contest, canManage: true, entriesOpen: true })).resolves.toEqual({ block: EntryReminderBlock.SENT_RECENTLY, availableAgainAt: new Date(NOW.getTime() + 23 * HOUR), unlockedBy: null });
  });

  it('says the plan leaves reminders out on a Free league, even just after one was sent', async () => {
    const { sends, contest } = await setup({ plan: LeaguePlan.FREE, lastSentAt: ago(1) });

    await expect(sends.offerOf({ contest, canManage: true, entriesOpen: true })).resolves.toEqual({ block: EntryReminderBlock.NOT_IN_PLAN, availableAgainAt: null, unlockedBy: LeaguePlan.PRO });
  });

  it('offers nothing to a viewer who does not manage the contest, nor to one who does while it takes no entries', async () => {
    const { sends, contest } = await setup();

    await expect(sends.offerOf({ contest, canManage: false, entriesOpen: true })).resolves.toBeNull();
    await expect(sends.offerOf({ contest, canManage: true, entriesOpen: false })).resolves.toBeNull();
  });
});

describe('EntryReminderSends.send', () => {
  it('takes the contest\'s lock before it reads it, then writes one send with its one job and answers how many people it is for', async () => {
    const { sends, contest, slotId, leagueId, calls, recorded, collect } = await setup();

    const sent = await sends.send(leagueId, contest.id, 'commissioner-1');

    expect(sent.peopleCount).toBe(22);
    expect(recorded).toEqual([{
      send: { id: sent.id, contestId: contest.id, contestSeasonSlotId: slotId, sentAt: NOW, sentByUserId: 'commissioner-1' },
      jobs: [{ type: BackgroundJobType.SEND_CONTEST_ENTRY_REMINDER, payload: { contestEntryReminderSendId: sent.id } }],
    }]);
    expect(collect).toHaveBeenCalledWith({ type: DomainEventType.CONTEST_ENTRY_REMINDER_SENT, contestEntryReminderSendId: sent.id });
    expect(calls).toEqual(['lock', 'read contest', 'record']);
  });

  it.each<[string, Setup, { code: string }]>([
    ['a contest that takes no entries', { peopleLeft: null }, { code: 'CONTEST_ENTRY_REMINDER_ENTRIES_CLOSED' }],
    ['a league whose plan leaves reminders out', { plan: LeaguePlan.FREE }, { code: 'PLAN_FEATURE_NOT_INCLUDED' }],
    ['a second press within the wait', { lastSentAt: ago(WAIT_HOURS - 0.1) }, { code: 'CONTEST_ENTRY_REMINDER_SENT_RECENTLY' }],
    ['a contest every member has entered', { peopleLeft: 0 }, { code: 'CONTEST_ENTRY_REMINDER_NOBODY_LEFT' }],
    ['an inactive league, which is read-only', { leagueStatus: LeagueStatus.INACTIVE }, { code: 'LEAGUE_DETAILS_READ_ONLY_WHEN_INACTIVE' }],
  ])('refuses %s, writing no send and queueing no job', async (_case, options, refusal) => {
    const { sends, contest, leagueId, recorded, collect } = await setup(options);

    await expect(sends.send(leagueId, contest.id, 'commissioner-1')).rejects.toMatchObject(refusal);
    expect(recorded).toEqual([]);
    expect(collect).not.toHaveBeenCalled();
  });

  it('answers a contest of another league, or one that is gone, as not found', async () => {
    const { sends, contest, leagueId, recorded } = await setup();

    await expect(sends.send('other-league', contest.id, 'commissioner-1')).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
    await expect(sends.send(leagueId, 'no-such-contest', 'commissioner-1')).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
    expect(recorded).toEqual([]);
  });
});
