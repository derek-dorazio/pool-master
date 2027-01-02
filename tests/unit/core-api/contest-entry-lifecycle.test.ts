import { RosterPickPool } from '@poolmaster/shared/db';
/**
 * Contest entries end to end through ContestService, against the stateful in-memory world:
 * who may enter, rename, set a tiebreaker on and leave a contest, in which contest statuses,
 * and what the reads show to whom. Tests assert the stored rows, not the calls made.
 */
import { ContestService, type EntrySubmittedReceiptInput } from '../../../packages/core-api/src/modules/contests/service';
import {
  isCodedError,
  LeagueStatus,
  PlanCap,
  ContestEntryStatus,
  ContestStatus,
  SeasonSlotStatus,
  TemplateCoverageMode,
  type Contest,
  LeagueMembershipStatus,
  LeagueRole,
  ContestType,
  SportEventStatus,
  SquadMembershipStatus,
  TiebreakerKind,
} from '@poolmaster/shared/domain';
import type { MailDeliveryProvider } from '../../../packages/core-api/src/modules/email/mail-delivery';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { deliverQueuedEmail, emailServiceOver } from '../../support/email-service';
import { expectDefined } from '../../support/expect-defined';
import { entrySlotOfEventInFixture } from '../../support/contest-rows';
import { buildCoveredSlot } from '../../factories';
import { withTypeDefinition } from '../../support/contest-type-definitions';

function setup(options: { mailDelivery?: MailDeliveryProvider } = {}) {
  const world = new InMemoryContestWorld();
  const league = world.addLeague({ name: 'Augusta Club', leagueCode: 'AUGUSTA' });
  const commissioner = world.addUser({ firstName: 'Carla', lastName: 'Commish' });
  world.addMember(league.id, commissioner.id, { role: LeagueRole.COMMISSIONER });
  const owner = world.addUser({ firstName: 'Olive', lastName: 'Owner', email: 'olive@example.com' });
  world.addMember(league.id, owner.id);
  const squad = world.addSquad(league.id, 'Birdie Brigade');
  world.addSquadMember(squad.id, owner.id);
  const rival = world.addUser({ firstName: 'Rex', lastName: 'Rival' });
  world.addMember(league.id, rival.id);
  const rivalSquad = world.addSquad(league.id, 'Bogey Bunch');
  world.addSquadMember(rivalSquad.id, rival.id);
  // One upcoming event covered: the roster entry's one slot row holds its status and tiebreaker (#2016).
  const upcoming = world.addSportEvent({ startDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000) });
  const contest = world.addContest(league.id, { status: ContestStatus.OPEN, ...world.coverageOfEvents([upcoming.id]) });
  // The golf contest's tiebreaker, as its template seeds it: the winning score to par (#2018).
  world.addConfiguration(contest.id, { tiebreaker: { kind: TiebreakerKind.WINNING_SCORE_TO_PAR, min: -30, max: 10 } });
  const service = new ContestService(world.contestServiceDeps({ email: options.mailDelivery ? emailServiceOver(options.mailDelivery) : undefined }));
  return { world, league, commissioner, owner, squad, rival, rivalSquad, contest, service };
}

function capturingMail(): MailDeliveryProvider & { sent: Array<{ to: string; subject: string; text: string }> } {
  const sent: Array<{ to: string; subject: string; text: string }> = [];
  return {
    sent,
    providerName: 'smtp',
    send: async (message) => {
      sent.push({ to: message.to, subject: message.subject, text: message.text });
      return { provider: 'smtp', messageId: `message-${sent.length}` };
    },
  };
}

describe('ContestService entries — entering a contest', () => {
  it('stores entry number 1 named after the squad, a draft on the roster contest\'s one entry slot, when a squad owner enters an open contest', async () => {
    const { world, owner, squad, contest, service } = setup();
    const masters = world.addSportEvent({ startDate: new Date(Date.now() + 24 * 60 * 60 * 1000) });
    const pga = world.addSportEvent({ name: 'PGA Championship', startDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) });
    world.contests.set(contest.id, { ...contest, ...world.coverageOfEvents([masters.id, pga.id]) });
    // A roster entry keeps one row, on the contest's first covered slot (#2016).
    const entrySlotId = expectDefined(world.contests.get(contest.id)?.coveredSlots[0]).contestSeasonSlotId;

    const dto = await service.createEntry(contest.id, owner.id);

    const stored = world.entriesOf(contest.id, squad.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ entryNumber: 1, name: 'Birdie Brigade 1' });
    expect(stored[0].slots).toEqual([{ contestSeasonSlotId: entrySlotId, status: 'DRAFT' }]);
    expect(dto.slots).toEqual([{ contestSeasonSlotId: entrySlotId, status: 'DRAFT', editRefusal: null }]);
    expect(dto).toMatchObject({ id: stored[0].id, squad: { id: squad.id, name: 'Birdie Brigade' }, picksCount: 0, lineups: [] });
  });

  it.each([
    ContestStatus.DRAFT,
    ContestStatus.ACTIVE,
    ContestStatus.COMPLETED,
  ])('refuses a new entry with CONTEST_ENTRY_LOCKED and stores nothing while the contest is %s', async (status) => {
    const { world, owner, squad, contest, service } = setup();
    world.contests.set(contest.id, { ...contest, status });

    await expect(service.createEntry(contest.id, owner.id)).rejects.toMatchObject({
      code: 'CONTEST_ENTRY_LOCKED',
    });
    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(0);
  });

  it('refuses a new entry with CONTEST_ENTRY_FIELD_NOT_LOADED while the contest event has no field yet', async () => {
    const { world, owner, squad, contest, service } = setup();
    world.contests.set(contest.id, { ...contest, sportEventIds: ['event-1'], coveredSlots: [buildCoveredSlot({ sportEventId: 'event-1' })] });

    await expect(service.createEntry(contest.id, owner.id)).rejects.toMatchObject({
      code: 'CONTEST_ENTRY_FIELD_NOT_LOADED',
    });
    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(0);

    world.fieldSizes.set('event-1', 40);
    await service.createEntry(contest.id, owner.id);
    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(1);
  });

  it('refuses entering an unknown contest with CONTEST_NOT_FOUND', async () => {
    const { owner, service } = setup();

    await expect(service.createEntry('no-such-contest', owner.id)).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
  });

  it('numbers a squad\'s entries 1, 2, 3 and refuses the fourth with CONTEST_ENTRY_LIMIT_REACHED when the cap is 3', async () => {
    const { world, owner, squad, contest, service } = setup();
    const configuration = [...world.configurations.values()][0];
    world.configurations.set(configuration.id, { ...configuration, maxEntriesPerSquad: 3 });

    await service.createEntry(contest.id, owner.id);
    await service.createEntry(contest.id, owner.id);
    await service.createEntry(contest.id, owner.id);
    await expect(service.createEntry(contest.id, owner.id)).rejects.toMatchObject({
      code: 'CONTEST_ENTRY_LIMIT_REACHED',
    });

    expect(world.entriesOf(contest.id, squad.id).map((entry) => entry.entryNumber)).toEqual([1, 2, 3]);
  });

  it('allows any number of entries when a managed configuration leaves the cap empty', async () => {
    const { world, owner, squad, contest, service } = setup();

    for (let i = 0; i < 5; i++) {
      await service.createEntry(contest.id, owner.id);
    }

    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(5);
  });

  it('lets a squad enter again after leaving, without colliding with the entry number it still holds', async () => {
    const { world, owner, squad, contest, service } = setup();
    const first = await service.createEntry(contest.id, owner.id);
    await service.createEntry(contest.id, owner.id);
    // Withdrawing entry 1 keeps entry 2.
    await service.withdrawEntry(contest.id, first.id, owner.id);
    expect(world.entriesOf(contest.id, squad.id).map((entry) => entry.entryNumber)).toEqual([2]);

    await service.createEntry(contest.id, owner.id);

    expect(world.entriesOf(contest.id, squad.id).map((entry) => entry.entryNumber)).toEqual([2, 3]);
  });
});

describe('ContestService entries — who may act', () => {
  it('refuses a user who is not in the league with LEAGUE_MEMBERSHIP_REQUIRED', async () => {
    const { world, contest, service } = setup();
    const outsider = world.addUser();

    await expect(service.createEntry(contest.id, outsider.id)).rejects.toMatchObject({
      code: 'LEAGUE_MEMBERSHIP_REQUIRED',
    });
  });

  it('refuses a member who has left the league with LEAGUE_MEMBERSHIP_INACTIVE, even with a squad row left behind', async () => {
    const { world, owner, contest, service } = setup();
    for (const [id, row] of world.memberships) {
      if (row.userId === owner.id) world.memberships.set(id, { ...row, status: LeagueMembershipStatus.INACTIVE });
    }

    await expect(service.createEntry(contest.id, owner.id)).rejects.toMatchObject({
      code: 'LEAGUE_MEMBERSHIP_INACTIVE',
    });
  });

  it('fails as a fault (a 500) for an active league member whose team membership has ended, writing no entry', async () => {
    const { world, owner, contest, service } = setup();
    for (const [id, row] of world.squadMemberships) {
      if (row.userId === owner.id) world.squadMemberships.set(id, { ...row, status: SquadMembershipStatus.INACTIVE });
    }

    await expect(service.createEntry(contest.id, owner.id)).rejects.toThrow(/with no active team/);
  });

  it('fails as a fault (a 500) for an active league member with no team at all', async () => {
    const { commissioner, contest, service } = setup();

    await expect(service.createEntry(contest.id, commissioner.id)).rejects.toThrow(/with no active team/);
  });

  it('fails as a fault (a 500) when the team a membership names no longer exists', async () => {
    const { world, owner, squad, contest, service } = setup();
    world.squads.delete(squad.id);

    await expect(service.createEntry(contest.id, owner.id)).rejects.toThrow(/which does not exist/);
  });
});

describe('ContestService entries — leaving a contest', () => {
  it('deletes the squad\'s entry when it has no picks', async () => {
    const { world, owner, squad, contest, service } = setup();
    const dto = await service.createEntry(contest.id, owner.id);

    await service.withdrawEntry(contest.id, dto.id, owner.id);

    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(0);
  });

  it('withdraws only the entry it names when the team holds two, keeping the other and its picks', async () => {
    const { world, owner, squad, contest, service } = setup();
    const kept = await service.createEntry(contest.id, owner.id);
    const dropped = await service.createEntry(contest.id, owner.id);
    world.addPick(kept.id, 'sep-1');

    await service.withdrawEntry(contest.id, dropped.id, owner.id);

    expect(world.entriesOf(contest.id, squad.id).map((entry) => entry.id)).toEqual([kept.id]);
    expect([...world.picks.values()].filter((pick) => pick.entryId === kept.id)).toHaveLength(1);
  });

  it('answers CONTEST_ENTRY_NOT_FOUND and withdraws nothing for an entry of another team', async () => {
    const { world, owner, rival, squad, contest, service } = setup();
    const mine = await service.createEntry(contest.id, owner.id);
    const theirs = await service.createEntry(contest.id, rival.id);

    await expect(service.withdrawEntry(contest.id, theirs.id, owner.id)).rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
    expect(world.entriesOf(contest.id, squad.id).map((entry) => entry.id)).toEqual([mine.id]);
  });

  it('withdraws the squad\'s entry with its picks before the entry cutoff, picks made or not', async () => {
    const { world, owner, squad, contest, service } = setup();
    const dto = await service.createEntry(contest.id, owner.id);
    world.addPick(dto.id, 'sep-1');

    await service.withdrawEntry(contest.id, dto.id, owner.id);

    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(0);
    expect([...world.picks.values()].filter((pick) => pick.entryId === dto.id)).toEqual([]);
  });

  it('refuses withdrawing with CONTEST_ENTRY_LOCKED and keeps the entry once its event has started, though the contest still reads Open', async () => {
    const { world, owner, squad, contest, service } = setup();
    const dto = await service.createEntry(contest.id, owner.id);
    world.setEventStatus(contest.sportEventIds[0], SportEventStatus.IN_PROGRESS, new Date(Date.now() - 60_000));
    world.contests.set(contest.id, { ...expectDefined(world.contests.get(contest.id), 'contest'), status: ContestStatus.OPEN });

    await expect(service.withdrawEntry(contest.id, dto.id, owner.id)).rejects.toMatchObject({
      code: 'CONTEST_ENTRY_LOCKED',
    });
    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(1);
  });

  it('refuses leaving with CONTEST_ENTRY_LOCKED and keeps the entry once the contest is underway', async () => {
    const { world, owner, squad, contest, service } = setup();
    const dto = await service.createEntry(contest.id, owner.id);
    world.contests.set(contest.id, { ...contest, status: ContestStatus.ACTIVE });

    await expect(service.withdrawEntry(contest.id, dto.id, owner.id)).rejects.toMatchObject({
      code: 'CONTEST_ENTRY_LOCKED',
    });
    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(1);
  });

  it('offers withdrawing and renaming only to a team holding an entry, and only until the entry cutoff, the rule the entry update applies (#2873)', async () => {
    const { world, owner, rival, contest, service } = setup();
    const dto = await service.createEntry(contest.id, owner.id);
    const canWithdraw = async (userId: string) => expectDefined(await service.getContestDetail(contest.id, { userId, isRootAdmin: false }), 'contest').canWithdraw;

    const before = [await canWithdraw(owner.id), await canWithdraw(rival.id)];
    world.setEventStatus(contest.sportEventIds[0], SportEventStatus.IN_PROGRESS, new Date(Date.now() - 60_000));
    const after = await canWithdraw(owner.id);

    expect(before).toEqual([true, false]);
    expect(after).toBe(false);
    await expect(service.updateEntry(contest.id, dto.id, owner.id, { name: 'Too late' })).rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
  });

  it.each<[ContestStatus, { canOpen: boolean; canDelete: boolean; isBeingSetUp: boolean; resultsShown: boolean }]>([
    [ContestStatus.DRAFT, { canOpen: true, canDelete: true, isBeingSetUp: true, resultsShown: false }],
    [ContestStatus.OPEN, { canOpen: false, canDelete: false, isBeingSetUp: false, resultsShown: false }],
    [ContestStatus.ACTIVE, { canOpen: false, canDelete: false, isBeingSetUp: false, resultsShown: true }],
    [ContestStatus.COMPLETED, { canOpen: false, canDelete: false, isBeingSetUp: false, resultsShown: true }],
  ])('says whether a %s contest can be opened or deleted, on the contest read and its list row alike, and whether it is being set up or shows its results (#4386)', async (status, facts) => {
    const { world, league, owner, contest, service } = setup();
    world.contests.set(contest.id, { ...contest, status });
    const viewer = { userId: owner.id, isRootAdmin: true };

    expect(await service.getContestDetail(contest.id, viewer)).toMatchObject(facts);
    // A finished contest is on its year's finished contests, not on this list.
    const { contests: rows } = await service.listCurrentContests(league.id, viewer);
    expect(rows.map(({ canOpen, canDelete }) => ({ canOpen, canDelete }))).toEqual(status === ContestStatus.COMPLETED ? [] : [{ canOpen: facts.canOpen, canDelete: facts.canDelete }]);
  });

  it('says where the viewer\'s own entries finished, best first, once the contest is final: not before, not another team\'s, and not an entry that was never placed', async () => {
    const { world, owner, rival, contest, service } = setup();
    for (const [userId, position] of [[owner.id, 12], [owner.id, 3], [owner.id, null], [rival.id, 1]] as const) {
      const { id } = await service.createEntry(contest.id, userId);
      world.standings.set(id, { id, contestId: contest.id, contestEntryId: id, position, displayPosition: null, scoredPickCount: 0, correctPickCount: null, asOf: null, settledAt: new Date(), totalScore: null });
    }
    const finishesAt = async (status: ContestStatus) => {
      world.contests.set(contest.id, { ...contest, status });
      return expectDefined(await service.getContestDetail(contest.id, { userId: owner.id, isRootAdmin: false }), 'contest').myFinishes;
    };

    expect([await finishesAt(ContestStatus.ACTIVE), await finishesAt(ContestStatus.COMPLETED)]).toEqual([[], [3, 12]]);
  });

  it('shows who entered, not results, in a drawn contest that has not gone live, though its picks are dealt (#4386)', async () => {
    const { world, owner, contest, service } = setup();
    world.contests.set(contest.id, { ...contest, contestType: ContestType.RANDOM_DRAW, drawnAt: new Date() });

    expect(await service.getContestDetail(contest.id, { userId: owner.id, isRootAdmin: false })).toMatchObject({ resultsShown: false });
  });

  it('says the contest takes entries while it is open and still to start, and not once its league is inactive or its event has started, on the contest read and on its list row alike (#2881, #3980)', async () => {
    const { world, league, owner, contest, service } = setup();
    const viewer = { userId: owner.id, isRootAdmin: false };
    const entriesOpen = async () => [
      expectDefined(await service.getContestDetail(contest.id, viewer), 'contest').entriesOpen,
      expectDefined((await service.listCurrentContests(league.id, viewer)).contests.find((row) => row.contest.id === contest.id), 'row').entriesOpen,
    ];

    const whileOpen = await entriesOpen();
    world.contests.set(contest.id, { ...contest, leagueStatus: LeagueStatus.INACTIVE });
    const inactiveLeague = await entriesOpen();
    world.contests.set(contest.id, contest);
    world.setEventStatus(contest.sportEventIds[0], SportEventStatus.IN_PROGRESS, new Date(Date.now() - 60_000));
    const started = await entriesOpen();

    expect([whileOpen, inactiveLeague, started]).toEqual([[true, true], [false, false], [false, false]]);
  });


  it('fails as a fault (a 500) on leaving, as on entering, for an active league member with no team', async () => {
    const { commissioner, contest, service } = setup();

    await expect(service.withdrawEntry(contest.id, 'entry-1', commissioner.id)).rejects.toThrow(/with no active team/);
  });

  it('answers CONTEST_ENTRY_NOT_FOUND when the squad never entered', async () => {
    const { owner, contest, service } = setup();

    await expect(service.withdrawEntry(contest.id, 'entry-1', owner.id)).rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
  });
});

describe('ContestService entries — renaming and tiebreakers', () => {
  it('stores a trimmed new name and a tiebreaker on the owner\'s entry', async () => {
    const { world, owner, contest, service } = setup();
    const created = await service.createEntry(contest.id, owner.id);

    const dto = await service.updateEntry(contest.id, created.id, owner.id, {
      name: '  Sunday Charge  ',
      tiebreakerValue: -12,
    });

    expect(world.entries.get(created.id)).toMatchObject({ name: 'Sunday Charge' });
    expect(world.entries.get(created.id)?.slots.map((slot) => slot.tiebreakerValue)).toEqual([-12]);
    expect(dto).toMatchObject({ name: 'Sunday Charge', tiebreakerValue: -12 });
  });

  it('refuses to clear the tiebreaker with CONTEST_TIEBREAKER_MISSING, keeping the saved guess and the name sent beside it unsaved', async () => {
    const { world, owner, contest, service } = setup();
    const created = await service.createEntry(contest.id, owner.id);
    await service.updateEntry(contest.id, created.id, owner.id, { tiebreakerValue: -8 });

    await expect(service.updateEntry(contest.id, created.id, owner.id, { name: 'Sunday Charge', tiebreakerValue: null }))
      .rejects.toMatchObject({ code: 'CONTEST_TIEBREAKER_MISSING', details: { field: 'tiebreakerValue' } });

    expect(world.entries.get(created.id)).toMatchObject({ name: 'Birdie Brigade 1' });
    expect(world.entries.get(created.id)?.slots.map((slot) => slot.tiebreakerValue)).toEqual([-8]);
  });

  it('refuses a name another of the squad\'s entries already has, ignoring case and spaces, with CONTEST_ENTRY_NAME_DUPLICATE', async () => {
    const { owner, contest, service } = setup();
    await service.createEntry(contest.id, owner.id);
    const second = await service.createEntry(contest.id, owner.id);

    await expect(service.updateEntry(contest.id, second.id, owner.id, { name: ' birdie brigade 1 ' }))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_NAME_DUPLICATE', details: { field: 'name' } });
  });

  it('refuses a new entry with CONTEST_ENTRY_DEFAULT_NAME_TAKEN, never the code of a typed name, when the team renamed another entry to the name it would take', async () => {
    const { owner, contest, service } = setup();
    const first = await service.createEntry(contest.id, owner.id);
    await service.updateEntry(contest.id, first.id, owner.id, { name: 'Birdie Brigade 2' });

    await expect(service.createEntry(contest.id, owner.id)).rejects.toMatchObject({ code: 'CONTEST_ENTRY_DEFAULT_NAME_TAKEN' });
  });

  it('accepts re-saving an entry under its own name in different case', async () => {
    const { world, owner, contest, service } = setup();
    const created = await service.createEntry(contest.id, owner.id);

    await service.updateEntry(contest.id, created.id, owner.id, { name: 'BIRDIE BRIGADE 1' });

    expect(world.entries.get(created.id)?.name).toBe('BIRDIE BRIGADE 1');
  });

  it('allows two different squads to use the same entry name', async () => {
    const { world, owner, rival, contest, service } = setup();
    const mine = await service.createEntry(contest.id, owner.id);
    const theirs = await service.createEntry(contest.id, rival.id);
    await service.updateEntry(contest.id, mine.id, owner.id, { name: 'Green Jacket' });

    await service.updateEntry(contest.id, theirs.id, rival.id, { name: 'Green Jacket' });

    expect(world.entries.get(theirs.id)?.name).toBe('Green Jacket');
  });

  it('refuses changing another squad\'s entry with CONTEST_ENTRY_NOT_FOUND and leaves it untouched', async () => {
    const { world, owner, rival, contest, service } = setup();
    const theirs = await service.createEntry(contest.id, rival.id);

    await expect(service.updateEntry(contest.id, theirs.id, owner.id, { name: 'Hijacked' }))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
    expect(world.entries.get(theirs.id)?.name).toBe('Bogey Bunch 1');
  });

  it('refuses changes with CONTEST_ENTRY_LOCKED once the contest is underway', async () => {
    const { world, owner, contest, service } = setup();
    const created = await service.createEntry(contest.id, owner.id);
    world.contests.set(contest.id, { ...contest, status: ContestStatus.ACTIVE });

    await expect(service.updateEntry(contest.id, created.id, owner.id, { tiebreakerValue: -3 }))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
    expect(world.entries.get(created.id)?.slots.every((slot) => slot.tiebreakerValue === undefined)).toBe(true);
  });

  it('refuses a tiebreaker on a squares entry with CONTEST_FORMAT_MISMATCH, since its boxes win by the game\'s score, and saves nothing', async () => {
    const { world, owner, contest, service } = setup();
    const created = await service.createEntry(contest.id, owner.id);
    world.contests.set(contest.id, withTypeDefinition({ ...contest, contestType: ContestType.SQUARES }));

    await expect(service.updateEntry(contest.id, created.id, owner.id, { tiebreakerValue: -3 })).rejects.toMatchObject({
      code: 'CONTEST_FORMAT_MISMATCH',
      message: 'A squares contest has no tiebreaker: its boxes win by the game\'s score.',
    });
    expect(world.entries.get(created.id)?.slots.every((slot) => slot.tiebreakerValue === undefined)).toBe(true);
  });

  it('passes on a failed save as it is, never as a taken name, when a new entry or a rename fails for another reason', async () => {
    const { world, owner, contest } = setup();
    const deps = world.contestServiceDeps();
    const service = new ContestService(deps);
    const created = await service.createEntry(contest.id, owner.id);
    jest.spyOn(deps.entries, 'edit').mockRejectedValue(new Error('connection lost'));
    jest.spyOn(deps.entries, 'create').mockRejectedValue(new Error('connection lost'));

    await expect(service.updateEntry(contest.id, created.id, owner.id, { name: 'Sunday Charge' })).rejects.toThrow('connection lost');
    await expect(service.createEntry(contest.id, owner.id)).rejects.toThrow('connection lost');
  });

  it('fails as a fault (a 500) on a change by an active league member with no team', async () => {
    const { owner, commissioner, contest, service } = setup();
    const created = await service.createEntry(contest.id, owner.id);

    await expect(service.updateEntry(contest.id, created.id, commissioner.id, { name: 'Mine now' }))
      .rejects.toThrow(/with no active team/);
  });
});

describe('ContestService entries — confirmation email', () => {
  function completeLineup(world: InMemoryContestWorld, entryId: string) {
    for (let i = 1; i <= 6; i++) world.addPick(entryId, `sep-${i}`);
  }

  /**
   * A contest on an event with six tiers. The world's configuration takes one pick per tier, so
   * a complete lineup is 6 picks (#479: the roster is derived, never stored).
   */
  /** What the selection room hands the receipt once the entry is submitted in the contest's event (#1196). */
  async function receiptFor(world: InMemoryContestWorld, contest: Contest, entryId: string): Promise<EntrySubmittedReceiptInput> {
    const squadId = expectDefined(world.entries.get(entryId), 'entry').squadId;
    const sportEventId = contest.sportEventIds[0] ?? '';
    const contestSeasonSlotId = expectDefined(entrySlotOfEventInFixture(contest, sportEventId), 'entry slot');
    world.setEntrySlotStatus(entryId, contestSeasonSlotId, ContestEntryStatus.SUBMITTED, new Date());
    return {
      contest,
      sportEventId,
      contestSeasonSlotId,
      configuration: [...world.configurations.values()].find((configuration) => configuration.contestId === contest.id) ?? null,
      salaryCap: null,
      valuations: [],
      squadMemberships: await world.squadMembershipRepo().findBySquads([squadId]),
      entries: [expectDefined(await world.entriesWithSquads().findByIdWithSquad(entryId), 'entry')],
      picks: await world.rosterPickReads().findByEntriesInEvent([entryId], contest.sportEventIds[0] ?? '', RosterPickPool.EVENT_FIELD),
    };
  }

  function setupOnTieredEvent(options: { mailDelivery?: MailDeliveryProvider } = {}) {
    const context = setup(options);
    const event = context.world.addSportEvent({ startDate: new Date(Date.now() + 24 * 60 * 60 * 1000) });
    context.world.addEventTiers(event.id, 6);
    const contest = { ...context.contest, ...context.world.coverageOfEvents([event.id]) };
    context.world.contests.set(contest.id, contest);
    return { ...context, contest };
  }

  it('emails the owner a confirmation when a complete entry with a tiebreaker is submitted', async () => {
    const mail = capturingMail();
    const { world, owner, contest, service } = setupOnTieredEvent({ mailDelivery: mail });
    const created = await service.createEntry(contest.id, owner.id);
    completeLineup(world, created.id);
    await service.updateEntry(contest.id, created.id, owner.id, { tiebreakerValue: -10 });
    // Saving the tiebreaker sends nothing: the confirmation is the submit's (#481).
    await deliverQueuedEmail();
    expect(mail.sent).toHaveLength(0);

    await service.sendEntrySubmittedEmails(await receiptFor(world, contest, created.id));
    await deliverQueuedEmail();

    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].to).toBe('olive@example.com');
    expect(mail.sent[0].text).toContain('Birdie Brigade 1');
    expect(mail.sent[0].text).toContain('-10');
  });

  it('emails the confirmation to every active owner of the entry\'s squad, each saying until when the picks can change (#845)', async () => {
    const mail = capturingMail();
    const { world, league, owner, squad, contest, service } = setupOnTieredEvent({ mailDelivery: mail });
    const coOwner = world.addUser({ firstName: 'Cora', lastName: 'Owner', email: 'cora@example.com' });
    world.addMember(league.id, coOwner.id);
    world.addSquadMember(squad.id, coOwner.id);
    const closed = world.addUser({ firstName: 'Cal', lastName: 'Closed', email: 'cal@example.com', status: 'INACTIVE' });
    world.addMember(league.id, closed.id);
    world.addSquadMember(squad.id, closed.id);
    const created = await service.createEntry(contest.id, owner.id);
    completeLineup(world, created.id);

    await service.sendEntrySubmittedEmails(await receiptFor(world, contest, created.id));

    await deliverQueuedEmail();
    expect(mail.sent.map((message) => message.to).sort()).toEqual(['cora@example.com', 'olive@example.com']);
    expect(mail.sent.every((message) => message.text.includes('You can change your picks until'))).toBe(true);
  });

  it('emails the confirmation for a lineup submitted without a tiebreaker, showing the tiebreaker as None', async () => {
    const mail = capturingMail();
    const { world, owner, contest, service } = setupOnTieredEvent({ mailDelivery: mail });
    const created = await service.createEntry(contest.id, owner.id);
    completeLineup(world, created.id);

    await service.sendEntrySubmittedEmails(await receiptFor(world, contest, created.id));

    await deliverQueuedEmail();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].text).toContain('Tiebreaker: None');
  });

  it('resolves without throwing when the confirmation email fails to send', async () => {
    const { world, owner, contest, service } = setupOnTieredEvent({
      mailDelivery: { providerName: 'smtp', send: async () => { throw new Error('SMTP down'); } },
    });
    const created = await service.createEntry(contest.id, owner.id);
    completeLineup(world, created.id);
    await service.updateEntry(contest.id, created.id, owner.id, { tiebreakerValue: -4 });

    await expect(service.sendEntrySubmittedEmails(await receiptFor(world, contest, created.id))).resolves.toBeUndefined();
    expect(world.entries.get(created.id)?.slots.map((slot) => slot.tiebreakerValue)).toEqual([-4]);
  });
});

/** Gives the setup's contest one event that has not started, so its entries can be submitted for it. */
function withUpcomingEvent(world: InMemoryContestWorld, contest: { id: string }) {
  const event = world.addSportEvent({ startDate: new Date(Date.now() + 60 * 60 * 1000) });
  const stored = expectDefined(world.contests.get(contest.id));
  world.contests.set(contest.id, { ...stored, ...world.coverageOfEvents([event.id]) });
  return event;
}

describe('ContestService entries — reads', () => {
  it('lists another team\'s entry only once it is submitted, while the reader\'s own drafts stay listed', async () => {
    const { world, owner, rival, contest, service } = setup();
    const event = withUpcomingEvent(world, contest);
    const theirDraft = await service.createEntry(contest.id, rival.id);
    const myDraft = await service.createEntry(contest.id, owner.id);

    const beforeSubmit = await service.listEntries(contest.id, owner.id);
    world.setEntryEventStatus(theirDraft.id, event.id, 'SUBMITTED', new Date());
    const afterSubmit = await service.listEntries(contest.id, owner.id);
    const asRival = await service.listEntries(contest.id, rival.id);

    expect(beforeSubmit.entries.map((entry) => entry.id)).toEqual([myDraft.id]);
    expect(afterSubmit.entries.map((entry) => entry.id)).toEqual([myDraft.id, theirDraft.id]);
    expect(asRival.entries.map((entry) => entry.id)).toEqual([theirDraft.id]);
  });

  it('lists the reader\'s own entries first, each as its id, its name, its team and whether it has entered, and nothing it holds', async () => {
    const { world, owner, rival, contest, service } = setup();
    const event = withUpcomingEvent(world, contest);
    const theirs = await service.createEntry(contest.id, rival.id);
    const mine = await service.createEntry(contest.id, owner.id);
    world.addPick(theirs.id, 'sep-1');
    world.addPick(mine.id, 'sep-2');
    world.setEntryEventStatus(theirs.id, event.id, 'SUBMITTED', new Date());

    const result = await service.listEntries(contest.id, owner.id);

    expect(result.entries).toEqual([
      { id: mine.id, name: mine.name, squadId: mine.squad.id, squadName: mine.squad.name, hasEntered: false, currentPick: null, currentSlotStatus: 'DRAFT' },
      { id: theirs.id, name: theirs.name, squadId: theirs.squad.id, squadName: theirs.squad.name, hasEntered: true, currentPick: null, currentSlotStatus: null },
    ]);
  });

  it('says on the reader\'s own rows whether each entry\'s picks are in, reading the team\'s entries once, and nothing of it on another team\'s', async () => {
    const { world, owner, rival, contest, service } = setup();
    const event = withUpcomingEvent(world, contest);
    const submitted = await service.createEntry(contest.id, owner.id);
    const draft = await service.createEntry(contest.id, owner.id);
    world.setEntryEventStatus(submitted.id, event.id, 'SUBMITTED', new Date());

    const statusesFor = async (userId: string) => (await service.listEntries(contest.id, userId)).entries.map((entry) => [entry.id, entry.currentSlotStatus]);

    expect(await statusesFor(owner.id)).toEqual([[submitted.id, 'SUBMITTED'], [draft.id, 'DRAFT']]);
    expect(await statusesFor(rival.id)).toEqual([[submitted.id, null]]);
    // The entry whole answers the same, and another team's says nothing either.
    expect((await service.getEntryDetail(contest.id, submitted.id, owner.id)).entry.currentSlotStatus).toBe('SUBMITTED');
    expect((await service.getEntryDetail(contest.id, submitted.id, rival.id)).entry.currentSlotStatus).toBeNull();
  });

  it('lists names alone once the contest is underway too: revealed picks are the leaderboard\'s and the one-entry read\'s', async () => {
    const { world, owner, rival, contest, service } = setup();
    const event = world.addSportEvent({ startDate: new Date(Date.now() + 60 * 60 * 1000) });
    world.contests.set(contest.id, { ...contest, ...world.coverageOfEvents([event.id]) });
    const theirs = await service.createEntry(contest.id, rival.id);
    world.addPick(theirs.id, 'sep-1');
    world.setEntryEventStatus(theirs.id, event.id, 'SUBMITTED', new Date());
    world.sportEvents.set(event.id, { ...event, startDate: new Date(Date.now() - 60 * 1000) });
    world.contests.set(contest.id, { ...contest, ...world.coverageOfEvents([event.id]), status: ContestStatus.ACTIVE });

    const result = await service.listEntries(contest.id, owner.id);
    const detail = await service.getEntryDetail(contest.id, theirs.id, owner.id);

    expect(result.entries).toEqual([{ id: theirs.id, name: theirs.name, squadId: theirs.squad.id, squadName: theirs.squad.name, hasEntered: true, currentPick: null, currentSlotStatus: null }]);
    expect(detail.entry.lineups.flatMap(({ picks }) => picks).map((pick) => pick.sportEventParticipantId)).toEqual(['sep-1']);
  });

  it('shows a member with no team every submitted entry as someone else\'s', async () => {
    const { world, owner, commissioner, contest, service } = setup();
    const event = withUpcomingEvent(world, contest);
    const theirs = await service.createEntry(contest.id, owner.id);
    world.addPick(theirs.id, 'sep-1');
    world.setEntryEventStatus(theirs.id, event.id, 'SUBMITTED', new Date());

    const result = await service.listEntries(contest.id, commissioner.id);

    expect(result.entries).toEqual([{ id: theirs.id, name: theirs.name, squadId: theirs.squad.id, squadName: theirs.squad.name, hasEntered: true, currentPick: null, currentSlotStatus: null }]);
  });

  it('hides another squad\'s picks in entry detail while open and shows the owner their own', async () => {
    const { world, owner, rival, contest, service } = setup();
    const event = withUpcomingEvent(world, contest);
    const theirs = await service.createEntry(contest.id, rival.id);
    world.addPick(theirs.id, 'sep-1');
    world.setEntryEventStatus(theirs.id, event.id, 'SUBMITTED', new Date());

    const asOwner = await service.getEntryDetail(contest.id, theirs.id, rival.id);
    const asOther = await service.getEntryDetail(contest.id, theirs.id, owner.id);

    expect(asOwner.entry.lineups.map(({ picks }) => picks.length)).toEqual([1]);
    expect(asOther.entry.lineups).toEqual([]);
  });

  it('answers CONTEST_ENTRY_NOT_FOUND for an entry that belongs to another contest', async () => {
    const { world, league, owner, contest, service } = setup();
    const other = world.addContest(league.id);
    world.addConfiguration(other.id);
    const elsewhere = await service.createEntry(other.id, owner.id);

    await expect(service.getEntryDetail(contest.id, elsewhere.id, owner.id))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_NOT_FOUND' });
  });

  it('refuses the contest leaderboard with CONTEST_LEADERBOARD_PICKS_HIDDEN while picks are still hidden', async () => {
    const { world, owner, contest, service } = setup();
    const event = world.addSportEvent({ startDate: new Date(Date.now() + 60 * 60 * 1000) });
    world.contests.set(contest.id, { ...contest, ...world.coverageOfEvents([event.id]) });

    await expect(service.getLeaderboard(contest.id, owner.id)).rejects.toMatchObject({
      code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN',
    });
  });

  it('refuses a live contest\'s leaderboard with CONTEST_LEADERBOARD_PICKS_HIDDEN while its one event has not started', async () => {
    const { world, owner, contest, service } = setup();
    world.contests.set(contest.id, { ...contest, status: ContestStatus.ACTIVE });

    await expect(service.getLeaderboard(contest.id, owner.id)).rejects.toMatchObject({ code: 'CONTEST_LEADERBOARD_PICKS_HIDDEN' });
  });
});

describe('ContestService.getContestDetail — whether the viewer can start an entry, and why not (#2633, #3980)', () => {
  const refusalFor = async (service: ContestService, contestId: string, userId: string) => {
    const detail = expectDefined(await service.getContestDetail(contestId, { userId, isRootAdmin: false }), 'contest');
    return { entryRefusal: detail.entryRefusal, isFull: detail.isFull };
  };

  it.each([
    ['a team owner', 'owner'],
    ['a commissioner', 'commissioner'],
  ] as const)('answers a contest just made for %s as its own read does, and still when the league\'s plan caps its entries (#4044)', async (_name, viewerKey) => {
    const { world, league, contest, service, ...people } = setup();
    const viewer = { userId: people[viewerKey].id, isRootAdmin: false };
    const defaults = world.planConfig;
    world.planConfig = { ...defaults, caps: { ...defaults.caps, [PlanCap.ENTRIES_PER_CONTEST]: { ...defaults.caps[PlanCap.ENTRIES_PER_CONTEST], [league.plan]: 7 } } };

    const created = expectDefined(await service.getCreatedContestDetail(contest.id, viewer), 'contest');

    expect(created).toEqual(await service.getContestDetail(contest.id, viewer));
    expect(created).toMatchObject({ entriesPerContest: 7, isFull: false, myEntryIds: [], canWithdraw: false });
  });

  it('lets a team owner start an entry while the open contest holds fewer entries than its cap, and says CONTEST_FULL once it holds as many', async () => {
    const { world, league, owner, rival, contest, service } = setup();
    // The league's plan holds one entry per contest here, so the rival's entry fills it.
    const defaults = world.planConfig;
    world.planConfig = { ...defaults, caps: { ...defaults.caps, [PlanCap.ENTRIES_PER_CONTEST]: { ...defaults.caps[PlanCap.ENTRIES_PER_CONTEST], [league.plan]: 1 } } };

    const withRoom = await refusalFor(service, contest.id, owner.id);
    await service.createEntry(contest.id, rival.id);
    const full = await refusalFor(service, contest.id, owner.id);

    expect(withRoom).toEqual({ entryRefusal: null, isFull: false });
    expect(full).toEqual({ entryRefusal: 'CONTEST_FULL', isFull: true });
  });

  it('says TEAM_ENTRIES_USED once the team holds as many entries as the contest gives one team, though the contest has room', async () => {
    const { world, owner, contest, service } = setup();
    const configuration = expectDefined([...world.configurations.values()][0], 'configuration');
    world.configurations.set(configuration.id, { ...configuration, maxEntriesPerSquad: 1 });
    const before = await refusalFor(service, contest.id, owner.id);
    await service.createEntry(contest.id, owner.id);

    expect(before.entryRefusal).toBeNull();
    expect(await refusalFor(service, contest.id, owner.id)).toEqual({ entryRefusal: 'TEAM_ENTRIES_USED', isFull: false });
  });

  it('says ENTRIES_CLOSED for a contest that no longer takes entries, however much room it has, before any other reason', async () => {
    const { world, owner, contest, service } = setup();
    world.setEventStatus(contest.sportEventIds[0], SportEventStatus.IN_PROGRESS, new Date(Date.now() - 60_000));

    expect(await refusalFor(service, contest.id, owner.id)).toEqual({ entryRefusal: 'ENTRIES_CLOSED', isFull: false });
  });

  it('says NO_TEAM to a viewer with no active team in the league', async () => {
    const { commissioner, contest, service } = setup();

    expect(await refusalFor(service, contest.id, commissioner.id)).toEqual({ entryRefusal: 'NO_TEAM', isFull: false });
  });

  it('refuses the entry itself for the reason the contest read gives, so the read and the write apply one rule', async () => {
    const { world, owner, contest, service } = setup();
    const configuration = expectDefined([...world.configurations.values()][0], 'configuration');
    world.configurations.set(configuration.id, { ...configuration, maxEntriesPerSquad: 1 });
    await service.createEntry(contest.id, owner.id);

    expect((await refusalFor(service, contest.id, owner.id)).entryRefusal).toBe('TEAM_ENTRIES_USED');
    await expect(service.createEntry(contest.id, owner.id)).rejects.toMatchObject({ code: 'CONTEST_ENTRY_LIMIT_REACHED' });
  });
});

describe('ContestService entries — the viewer\'s own entries, and who has entered (#1197, #4108)', () => {
  function submit(world: InMemoryContestWorld, entryId: string) {
    const entry = world.entries.get(entryId);
    if (!entry) throw new Error(`unknown entry ${entryId}`);
    world.entries.set(entryId, { ...entry, slots: [{ contestSeasonSlotId: 'contest-slot-1', status: ContestEntryStatus.SUBMITTED }] });
  }

  it('names the viewer\'s own squad\'s entries, drafts included, and none for a viewer with no squad in the league', async () => {
    const { owner, rival, commissioner, contest, service } = setup();
    const mine = await service.createEntry(contest.id, owner.id);
    await service.createEntry(contest.id, rival.id);

    const forOwner = expectDefined(await service.getContestDetail(contest.id, { userId: owner.id, isRootAdmin: false }), 'contest');
    const forCommissioner = expectDefined(await service.getContestDetail(contest.id, { userId: commissioner.id, isRootAdmin: false }), 'contest');

    expect(forOwner.myEntryIds).toEqual([mine.id]);
    // The commissioner has no squad in the league, so no entry is theirs.
    expect(forCommissioner.myEntryIds).toEqual([]);
  });

  it('counts beside the entry list each team with a submitted entry once and no team with only a draft, against the league\'s active teams', async () => {
    const { world, owner, rival, contest, service } = setup();
    const theirs = await service.createEntry(contest.id, rival.id);
    submit(world, theirs.id);
    const twin = { ...expectDefined(world.entries.get(theirs.id)), id: 'their-second', entryNumber: 2, name: 'Their second' };
    world.entries.set(twin.id, twin);
    const mine = await service.createEntry(contest.id, owner.id);

    const list = await service.listEntries(contest.id, owner.id);

    // The owner's own draft is listed to them, and their team has still not entered.
    expect(list.entries.map((entry) => entry.id)).toEqual([mine.id, theirs.id, twin.id]);
    expect(list).toMatchObject({ enteredTeamCount: 1, leagueTeamCount: [...world.squads.values()].filter((squad) => squad.leagueId === contest.leagueId).length });

    submit(world, mine.id);
    await expect(service.listEntries(contest.id, owner.id)).resolves.toMatchObject({ enteredTeamCount: 2 });
  });

  it('lists every joined team of a random draw to everyone before it runs and counts each as entered, since its members make no picks', async () => {
    const { world, owner, rival, contest, service } = setup();
    const theirs = await service.createEntry(contest.id, rival.id);

    // In a contest whose members pick, the rival's unsubmitted entry is a draft: theirs alone to see.
    await expect(service.listEntries(contest.id, owner.id)).resolves.toMatchObject({ entries: [], enteredTeamCount: 0 });

    world.contests.set(contest.id, withTypeDefinition({ ...contest, contestType: ContestType.RANDOM_DRAW }));
    const list = await service.listEntries(contest.id, owner.id);
    expect(list.entries.map((entry) => entry.id)).toEqual([theirs.id]);
    expect(list.enteredTeamCount).toBe(1);
  });

  it('names none of the entries as the viewer\'s once their squad membership has ended', async () => {
    const { world, owner, squad, contest, service } = setup();
    await service.createEntry(contest.id, owner.id);
    for (const [id, membership] of world.squadMemberships) {
      if (membership.squadId === squad.id) world.squadMemberships.set(id, { ...membership, status: SquadMembershipStatus.INACTIVE });
    }

    const detail = expectDefined(await service.getContestDetail(contest.id, { userId: owner.id, isRootAdmin: false }), 'contest');

    expect(detail.myEntryIds).toEqual([]);
  });

  it('lists the viewer\'s squad\'s entries across the league\'s open and live contests only, with pick counts and without picks', async () => {
    const { world, league, owner, rival, commissioner, contest, service } = setup();
    const live = world.addContest(league.id, { status: ContestStatus.OPEN, ...world.coverageOfEvents(contest.sportEventIds) });
    world.addConfiguration(live.id);
    const finished = world.addContest(league.id, { status: ContestStatus.OPEN, ...world.coverageOfEvents(contest.sportEventIds) });
    world.addConfiguration(finished.id);
    const mineOpen = await service.createEntry(contest.id, owner.id);
    const mineLive = await service.createEntry(live.id, owner.id);
    await service.createEntry(finished.id, owner.id);
    await service.createEntry(contest.id, rival.id);
    world.addPick(mineOpen.id, 'sep-1');
    world.contests.set(live.id, { ...live, status: ContestStatus.ACTIVE });
    world.contests.set(finished.id, { ...finished, status: ContestStatus.COMPLETED });

    const { entries } = await service.listMyLeagueEntries(league.id, owner.id);

    expect(entries.map((entry) => entry.id).sort()).toEqual([mineOpen.id, mineLive.id].sort());
    expect(entries.find((entry) => entry.id === mineOpen.id)).toMatchObject({ contestId: contest.id, name: mineOpen.name });
    // A viewer with no team in the league has no rows, and nothing to read the list again for (#4401).
    const none = await service.listMyLeagueEntries(league.id, commissioner.id);
    expect([none.entries, none.times.checkAgainAt]).toEqual([[], null]);
  });

  it('lists the viewer\'s entry in a live contest whose leaderboard cannot be shown, since the list works out no leaderboard (#4166)', async () => {
    const { world, league, owner, contest, service } = setup();
    // A live contest whose one event has not started hides its picks: CONTEST_LEADERBOARD_PICKS_HIDDEN.
    const live = world.addContest(league.id, { status: ContestStatus.OPEN, ...world.coverageOfEvents(contest.sportEventIds) });
    world.addConfiguration(live.id);
    const mine = await service.createEntry(live.id, owner.id);
    world.contests.set(live.id, { ...live, status: ContestStatus.ACTIVE });

    expect((await service.listMyLeagueEntries(league.id, owner.id)).entries.map((entry) => entry.id)).toEqual([mine.id]);
  });
});

describe('ContestService.listMyLeagueEntries — what each of the viewer\'s entry rows answers (#3980)', () => {
  // Each reason both ways (#4445): what the row says, and what the create does with the same facts.
  const rowsAndCreate = async (service: ContestService, leagueId: string, contestId: string, userId: string) => ({
    rows: (await service.listMyLeagueEntries(leagueId, userId)).entries.map((entry) => entry.addEntryRefusal),
    create: await service.createEntry(contestId, userId).then(() => 'created', (error: unknown) => (isCodedError(error) ? error.code : error)),
  });

  it('gives no reason while the team can start another entry, and the create takes it', async () => {
    const { league, owner, contest, service } = setup();
    await service.createEntry(contest.id, owner.id);

    expect(await rowsAndCreate(service, league.id, contest.id, owner.id)).toEqual({ rows: [null], create: 'created' });
  });

  it('says TEAM_ENTRIES_USED on every entry of a team at the contest\'s limit for one team, not before, and the create refuses it there', async () => {
    const { world, league, owner, contest, service } = setup();
    const configuration = expectDefined([...world.configurations.values()][0], 'configuration');
    world.configurations.set(configuration.id, { ...configuration, maxEntriesPerSquad: 2 });
    await service.createEntry(contest.id, owner.id);

    const underLimit = await rowsAndCreate(service, league.id, contest.id, owner.id);
    const atLimit = await rowsAndCreate(service, league.id, contest.id, owner.id);

    expect(underLimit).toEqual({ rows: [null], create: 'created' });
    expect(atLimit).toEqual({ rows: ['TEAM_ENTRIES_USED', 'TEAM_ENTRIES_USED'], create: 'CONTEST_ENTRY_LIMIT_REACHED' });
  });

  it('gives no reason on a row of a full contest, which the list does not weigh, while the contest\'s own page says CONTEST_FULL and the create refuses it', async () => {
    const { world, league, owner, rival, contest, service } = setup();
    const defaults = world.planConfig;
    world.planConfig = { ...defaults, caps: { ...defaults.caps, [PlanCap.ENTRIES_PER_CONTEST]: { ...defaults.caps[PlanCap.ENTRIES_PER_CONTEST], [league.plan]: 2 } } };
    await service.createEntry(contest.id, owner.id);
    await service.createEntry(contest.id, rival.id);

    expect(await rowsAndCreate(service, league.id, contest.id, owner.id)).toEqual({ rows: [null], create: 'CONTEST_FULL' });
    expect((await service.getContestDetail(contest.id, { userId: owner.id, isRootAdmin: false }))?.entryRefusal).toBe('CONTEST_FULL');
  });

  it('says ENTRIES_CLOSED once the contest\'s event has started, though the contest still reads Open and the team has entries left, and the create refuses it', async () => {
    const { world, league, owner, contest, service } = setup();
    await service.createEntry(contest.id, owner.id);
    world.setEventStatus(contest.sportEventIds[0], SportEventStatus.IN_PROGRESS, new Date(Date.now() - 60_000));

    expect(await rowsAndCreate(service, league.id, contest.id, owner.id)).toEqual({ rows: ['ENTRIES_CLOSED'], create: 'CONTEST_ENTRY_LOCKED' });
  });

  it.each([
    ['its picks are drawn', { drawnAt: new Date() }],
    ['its league is inactive, so read-only', { leagueStatus: LeagueStatus.INACTIVE }],
  ])('says ENTRIES_CLOSED on an Open contest still to start once %s, and the create refuses it', async (_when, change) => {
    const { world, league, owner, contest, service } = setup();
    await service.createEntry(contest.id, owner.id);
    world.contests.set(contest.id, { ...contest, ...change });

    expect(await rowsAndCreate(service, league.id, contest.id, owner.id)).toEqual({ rows: ['ENTRIES_CLOSED'], create: 'CONTEST_ENTRY_LOCKED' });
  });

  it('says whether each entry\'s picks are in on the slot its contest\'s pages open on, and names no open pick slot on an open contest\'s entry', async () => {
    const { world, league, owner, contest, service } = setup();
    const draft = await service.createEntry(contest.id, owner.id);
    const submitted = await service.createEntry(contest.id, owner.id);
    world.setEntryEventStatus(submitted.id, expectDefined(contest.sportEventIds[0]), 'SUBMITTED', new Date());

    const { entries: mine } = await service.listMyLeagueEntries(league.id, owner.id);

    expect(mine.map((entry) => [entry.id, entry.status, entry.openPickSlot])).toEqual([
      [draft.id, ContestEntryStatus.DRAFT, null],
      [submitted.id, ContestEntryStatus.SUBMITTED, null],
    ]);
  });
});

describe('ContestService.listCurrentContests — the league\'s contest rows (#3980)', () => {
  it('lists Open contests soonest closing first, then Live, then Set up for a commissioner, each with its close and start and whether it takes entries, counting no entries', async () => {
    const { world, league, commissioner, owner, contest, service } = setup();
    const [soonEvent, liveEvent, setUpEvent] = [world.addSportEvent({ startDate: inDays(1) }), world.addSportEvent({ startDate: inDays(5) }), world.addSportEvent({ startDate: inDays(9) })];
    const soon = world.addContest(league.id, { status: ContestStatus.OPEN, ...world.coverageOfEvents([soonEvent.id]) });
    const live = world.addContest(league.id, { status: ContestStatus.ACTIVE, ...world.coverageOfEvents([liveEvent.id]) });
    const setUp = world.addContest(league.id, { status: ContestStatus.DRAFT, ...world.coverageOfEvents([setUpEvent.id]) });
    await service.createEntry(contest.id, owner.id);

    const { contests: forCommissioner } = await service.listCurrentContests(league.id, { userId: commissioner.id, isRootAdmin: false });
    const { contests: forMember } = await service.listCurrentContests(league.id, { userId: owner.id, isRootAdmin: false });

    expect(forCommissioner.map((row) => [row.contest.id, row.entriesOpen])).toEqual([[soon.id, true], [contest.id, true], [live.id, false], [setUp.id, false]]);
    expect(forCommissioner.map((row) => row.startsAt)).toEqual([soonEvent.startDate, expectDefined(world.sportEvents.get(expectDefined(contest.sportEventIds[0]))).startDate, liveEvent.startDate, setUpEvent.startDate]);
    expect(forCommissioner.every((row) => row.locksAt !== null)).toBe(true);
    expect(forMember.map((row) => row.contest.id)).toEqual([soon.id, contest.id, live.id]);
    // The row holds the contest, its two times and the one answer: no count, cap or viewer fact.
    expect(Object.keys(expectDefined(forCommissioner.at(0))).sort()).toEqual(['canDelete', 'canOpen', 'contest', 'entriesOpen', 'eventName', 'locksAt', 'startsAt']);
  });

  it('lists a league\'s only contest while it is on no event yet, with no close, no start and no event name, taking no entries', async () => {
    const { world, league, commissioner, service } = setup();
    world.contests.clear();
    const bare = world.addContest(league.id, { status: ContestStatus.DRAFT, ...world.coverageOfEvents([]) });

    const { contests, noneInAnyView } = await service.listCurrentContests(league.id, { userId: commissioner.id, isRootAdmin: false });

    expect(contests.map((row) => [row.contest.id, row.locksAt, row.startsAt, row.eventName, row.entriesOpen])).toEqual([[bare.id, null, null, null, false]]);
    expect(noneInAnyView).toBe(false);
  });

  it('says a league has no contest in any view only when it has none at all: not while one is listed, and not when its only one has finished', async () => {
    const { world, league, commissioner, service } = setup();
    const viewer = { userId: commissioner.id, isRootAdmin: false };

    const withOneOpen = await service.listCurrentContests(league.id, viewer);
    for (const contest of world.contests.values()) world.contests.set(contest.id, { ...contest, status: ContestStatus.COMPLETED });
    const withOneFinished = await service.listCurrentContests(league.id, viewer);
    world.contests.clear();
    const withNone = await service.listCurrentContests(league.id, viewer);

    expect([withOneOpen, withOneFinished, withNone].map(({ contests, noneInAnyView }) => [contests.length, noneInAnyView])).toEqual([[1, false], [0, false], [0, true]]);
    // With no contest listed there is no time ahead to read again for (#4401).
    expect([withOneFinished, withNone].map(({ times }) => times.checkAgainAt)).toEqual([null, null]);
  });

  const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  type World = ReturnType<typeof setup>['world'];

  it.each<[string, ContestStatus, (world: World) => string[]]>([
    ['whose first slot was cancelled', ContestStatus.OPEN, (world) => {
      const event = world.addSportEvent({ startDate: inDays(2) });
      world.addSeasonSlot(event.id, { startsAt: inDays(1), status: SeasonSlotStatus.CANCELLED });
      world.addSeasonSlot(event.id, { startsAt: inDays(3), status: SeasonSlotStatus.SCHEDULED });
      return [event.id];
    }],
    ['covering several slots of one event', ContestStatus.OPEN, (world) => {
      const event = world.addSportEvent({ startDate: inDays(2) });
      [4, 3, 6].forEach((days) => world.addSeasonSlot(event.id, { startsAt: inDays(days), status: SeasonSlotStatus.SCHEDULED }));
      return [event.id];
    }],
    ['open across several events', ContestStatus.OPEN, (world) => [5, 3, 8].map((days) => world.addSportEvent({ startDate: inDays(days) }).id)],
    ['live across several events', ContestStatus.ACTIVE, (world) => [-2, 3, 8].map((days) => world.addSportEvent({ startDate: inDays(days) }).id)],
    ['covering eighteen slots', ContestStatus.OPEN, (world) => Array.from({ length: 18 }, (_, week) => world.addSportEvent({ startDate: inDays(week + 2) }).id)],
  ])('gives a contest %s the same lock and first start on its list row as on its own read (#3980)', async (_name, status, eventsOf) => {
    const { world, league, commissioner, service } = setup();
    const viewer = { userId: commissioner.id, isRootAdmin: false };
    const contest = world.addContest(league.id, { status, ...world.coverageOfEvents(eventsOf(world)) });

    const row = expectDefined((await service.listCurrentContests(league.id, viewer)).contests.find((listed) => listed.contest.id === contest.id), 'row');
    const whole = expectDefined(await service.getContestDetail(contest.id, viewer), 'contest');

    expect({ locksAt: row.locksAt, startsAt: row.startsAt }).toEqual(whole.times);
    expect(row.locksAt).not.toBeNull();
    expect(row.entriesOpen).toBe(whole.entriesOpen);
    expect(row.eventName).toEqual(whole.eventName);
  });

  it('names a contest on one event by that event, a contest across several by its Season, and a contest on no event by nothing (#3980)', async () => {
    const { world, league, commissioner, service } = setup();
    const [first, second] = [world.addSportEvent({ startDate: inDays(1), name: 'The Open' }), world.addSportEvent({ startDate: inDays(8) })];
    const one = world.addContest(league.id, { status: ContestStatus.OPEN, ...world.coverageOfEvents([first.id]) });
    const several = world.addContest(league.id, { status: ContestStatus.OPEN, seasonName: '2026-27', ...world.coverageOfEvents([first.id, second.id]) });
    const none = world.addContest(league.id, { status: ContestStatus.DRAFT, ...world.coverageOfEvents([]) });

    const { contests: rows } = await service.listCurrentContests(league.id, { userId: commissioner.id, isRootAdmin: false });

    const nameOf = (contestId: string) => expectDefined(rows.find((row) => row.contest.id === contestId), 'row').eventName;
    expect(nameOf(one.id)).toEqual({ name: 'The Open', weekName: null });
    expect(nameOf(several.id)).toEqual({ name: '2026-27', weekName: null });
    expect(nameOf(none.id)).toBeNull();
  });

  it('names a contest by how its template covers the Season, not by the events made so far: a whole-Season contest with one event made by its Season, one covering several slots of one event by that event, and one running from a week on by its Season before and after its later weeks have events (#3980)', async () => {
    const { world, league, commissioner, service } = setup();
    const event = world.addSportEvent({ startDate: inDays(1), name: 'Week 1' });
    const rounds = world.addSportEvent({ startDate: inDays(2), name: 'The Playoffs' });
    [3, 4].forEach((days) => world.addSeasonSlot(rounds.id, { startsAt: inDays(days), status: SeasonSlotStatus.SCHEDULED }));
    const add = (coverageMode: TemplateCoverageMode | null, sportEventId: string) => world.addContest(league.id, { status: ContestStatus.OPEN, seasonName: '2026-27', coverageMode, ...world.coverageOfEvents([sportEventId]) });
    const season = add(TemplateCoverageMode.SEASON, event.id);
    const oneWeek = add(TemplateCoverageMode.ONE_SLOT, event.id);
    const allRounds = add(TemplateCoverageMode.ALL_LISTED, rounds.id);
    const fromRound = add(TemplateCoverageMode.FROM_SLOT, rounds.id);
    // From a week on, with a later week no event plays yet: several events, though one is made.
    const onward = add(TemplateCoverageMode.FROM_SLOT, event.id);
    const later = buildCoveredSlot({ seasonSlotId: 'season-slot-later', sportEventId: null, startsAt: null });
    world.contests.set(onward.id, { ...onward, coveredSlots: [...onward.coveredSlots, later] });

    const viewer = { userId: commissioner.id, isRootAdmin: false };
    const { contests: rows } = await service.listCurrentContests(league.id, viewer);
    // Once its later week's event is made, it is named the same.
    const week2 = world.addSportEvent({ startDate: inDays(8), name: 'Week 2' });
    world.contests.set(onward.id, { ...onward, ...world.coverageOfEvents([event.id, week2.id]) });
    const afterWeek2 = expectDefined((await service.listCurrentContests(league.id, viewer)).contests.find((row) => row.contest.id === onward.id), 'row');
    expect(afterWeek2.eventName).toEqual({ name: '2026-27', weekName: null });

    const nameOf = (contestId: string) => expectDefined(rows.find((row) => row.contest.id === contestId), 'row').eventName?.name;
    expect([season, oneWeek, allRounds, fromRound, onward].map((contest) => nameOf(contest.id))).toEqual(['2026-27', 'Week 1', 'The Playoffs', 'The Playoffs', '2026-27']);
  });
});

describe('ContestService lists — the one time to read a list again (#4401)', () => {
  const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);

  it('gives a league\'s contests the soonest close or start its rows show that is still ahead, passing over the live contest\'s that are behind', async () => {
    const { world, league, commissioner, service } = setup();
    const events = [-3, 1, 6].map((days) => world.addSportEvent({ startDate: inDays(days) }));
    const [live, soon] = [ContestStatus.ACTIVE, ContestStatus.OPEN, ContestStatus.OPEN].map((status, index) => world.addContest(league.id, { status, ...world.coverageOfEvents([events[index].id]) }));

    const { contests, times } = await service.listCurrentContests(league.id, { userId: commissioner.id, isRootAdmin: false });

    const shown = contests.flatMap((row) => [row.locksAt, row.startsAt]).filter((time): time is Date => time !== null);
    const ahead = shown.filter((time) => time > times.answeredAt).map((time) => time.getTime());
    const rowOf = (contestId: string) => expectDefined(contests.find((row) => row.contest.id === contestId), 'row');
    expect(expectDefined(rowOf(live.id).startsAt) < times.answeredAt).toBe(true);
    expect(times.checkAgainAt).toEqual(new Date(Math.min(...ahead)));
    expect(times.checkAgainAt).toEqual(rowOf(soon.id).locksAt);
  });

  it('gives a league with no contest current, and one whose only contest is live with its times behind it, no time to read the list again', async () => {
    const { world, league, commissioner, contest, service } = setup();
    const viewer = { userId: commissioner.id, isRootAdmin: false };
    const checkAgainAt = async () => (await service.listCurrentContests(league.id, viewer)).times.checkAgainAt;
    world.contests.delete(contest.id);

    const whileEmpty = await checkAgainAt();
    world.addContest(league.id, { status: ContestStatus.ACTIVE, ...world.coverageOfEvents([world.addSportEvent({ startDate: inDays(-3) }).id]) });

    expect([whileEmpty, await checkAgainAt()]).toEqual([null, null]);
  });

  it('gives the viewer\'s entries the soonest lock or start still ahead of the slots their contests cover, and not that of a contest they have not entered', async () => {
    const { world, league, owner, rival, contest, service } = setup();
    const [soonest, sooner] = [world.addSportEvent({ startDate: inDays(0.5) }), world.addSportEvent({ startDate: inDays(1) })];
    const notEntered = world.addContest(league.id, { status: ContestStatus.OPEN, ...world.coverageOfEvents([soonest.id]) });
    const entered = world.addContest(league.id, { status: ContestStatus.OPEN, ...world.coverageOfEvents([sooner.id]) });
    [notEntered, entered].forEach((each) => world.addConfiguration(each.id));
    await service.createEntry(contest.id, owner.id);
    await service.createEntry(entered.id, owner.id);
    await service.createEntry(notEntered.id, rival.id);

    const { times } = await service.listMyLeagueEntries(league.id, owner.id);

    const [slot] = entered.coveredSlots;
    expect(times.checkAgainAt).toEqual(expectDefined(slot.locksAt ?? slot.startsAt));
    expect(expectDefined(times.checkAgainAt) > times.answeredAt).toBe(true);
  });
});

describe('ContestService — draft visibility and contest edits', () => {
  it('hides a draft contest from a member and shows it to its commissioner and a root admin', async () => {
    const { world, league, owner, commissioner, service } = setup();
    const draft = world.addContest(league.id, { status: ContestStatus.DRAFT, name: 'Secret draft' });

    const memberList = await service.listByLeague(league.id, { userId: owner.id, isRootAdmin: false });
    const commissionerList = await service.listByLeague(league.id, { userId: commissioner.id, isRootAdmin: false });
    const adminList = await service.listByLeague(league.id, { userId: 'admin', isRootAdmin: true });

    expect(memberList.map((contest) => contest.id)).not.toContain(draft.id);
    expect(commissionerList.map((contest) => contest.id)).toContain(draft.id);
    expect(adminList.map((contest) => contest.id)).toContain(draft.id);
    await expect(service.getContest(draft.id, { userId: owner.id, isRootAdmin: false })).resolves.toBeNull();
    await expect(service.getContest(draft.id, { userId: commissioner.id, isRootAdmin: false }))
      .resolves.toMatchObject({ id: draft.id });
  });

  it('hides a draft contest from a commissioner who has left the league', async () => {
    const { world, league, commissioner, service } = setup();
    const draft = world.addContest(league.id, { status: ContestStatus.DRAFT });
    for (const [id, row] of world.memberships) {
      if (row.userId === commissioner.id) world.memberships.set(id, { ...row, status: LeagueMembershipStatus.INACTIVE });
    }

    await expect(service.getContest(draft.id, { userId: commissioner.id, isRootAdmin: false })).resolves.toBeNull();
  });

  it('says the league\'s commissioner and a root admin manage its contests, and a member or a commissioner who has left does not (#2873)', async () => {
    const { world, league, owner, commissioner, service } = setup();
    const answers = async () => Promise.all([
      service.canManageContests(league.id, { userId: commissioner.id, isRootAdmin: false }),
      service.canManageContests(league.id, { userId: 'admin', isRootAdmin: true }),
      service.canManageContests(league.id, { userId: owner.id, isRootAdmin: false }),
    ]);

    const whileActive = await answers();
    for (const [id, row] of world.memberships) {
      if (row.userId === commissioner.id) world.memberships.set(id, { ...row, status: LeagueMembershipStatus.INACTIVE });
    }
    const afterLeaving = await service.canManageContests(league.id, { userId: commissioner.id, isRootAdmin: false });

    expect(whileActive).toEqual([true, true, false]);
    expect(afterLeaving).toBe(false);
  });

  it('refuses deleting a contest that is open, and leaves it in place', async () => {
    const { world, contest, service } = setup();

    await expect(service.deleteContest(contest.id)).rejects.toMatchObject({
      code: 'CONTEST_DELETE_STATUS_INVALID',
    });
    expect(world.contests.get(contest.id)?.name).toBe('Masters Pool');
  });

  it('deletes a draft contest, and answers CONTEST_NOT_FOUND for an unknown one', async () => {
    const { world, league, service } = setup();
    const draft = world.addContest(league.id, { status: ContestStatus.DRAFT });

    await service.deleteContest(draft.id);

    expect(world.contests.has(draft.id)).toBe(false);
    await expect(service.deleteContest(draft.id)).rejects.toMatchObject({ code: 'CONTEST_NOT_FOUND' });
  });
});

describe('ContestService entries — the event start closes entries', () => {
  const HOUR = 60 * 60 * 1000;

  function onEvent(startDate: Date) {
    const context = setup();
    const event = context.world.addSportEvent({ startDate });
    context.world.contests.set(context.contest.id, { ...context.contest, ...context.world.coverageOfEvents([event.id]) });
    return { ...context, event };
  }

  it('refuses a new entry with CONTEST_ENTRY_LOCKED once the event\'s start time has passed, though its status still says scheduled', async () => {
    const { world, owner, squad, contest, service } = onEvent(new Date(Date.now() - HOUR));

    await expect(service.createEntry(contest.id, owner.id)).rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(0);
  });

  it('refuses renaming or leaving with CONTEST_ENTRY_LOCKED once the event\'s start time has passed', async () => {
    const { world, owner, squad, contest, event, service } = onEvent(new Date(Date.now() + HOUR));
    const created = await service.createEntry(contest.id, owner.id);
    // The event starts: the covered slot's start moves with it, as the sync writes it.
    world.sportEvents.set(event.id, { ...event, startDate: new Date(Date.now() - HOUR) });
    world.contests.set(contest.id, { ...expectDefined(world.contests.get(contest.id)), ...world.coverageOfEvents([event.id]) });

    await expect(service.updateEntry(contest.id, created.id, owner.id, { name: 'Late change' }))
      .rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
    await expect(service.withdrawEntry(contest.id, created.id, owner.id)).rejects.toMatchObject({ code: 'CONTEST_ENTRY_LOCKED' });
    expect(world.entriesOf(contest.id, squad.id)).toMatchObject([{ name: 'Birdie Brigade 1' }]);
  });

  it('accepts an entry on an event that starts later', async () => {
    const { world, owner, squad, contest, service } = onEvent(new Date(Date.now() + 7 * 24 * HOUR));

    await service.createEntry(contest.id, owner.id);

    expect(world.entriesOf(contest.id, squad.id)).toHaveLength(1);
  });
});

