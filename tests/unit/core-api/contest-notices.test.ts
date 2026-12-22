/**
 * The contest milestone emails (#845): "New contest open" (D1), "Contest is live, good luck"
 * (E1), "Final results" (F1 with F3, and F2) and an event on it postponed, moved or cancelled
 * (C6, C7). The contest world is in memory; the email service is the real one over an in-memory
 * outbox, so the tests assert on the emails recorded.
 */
import { legacyMatch } from '../../support/match-sides';
import { slotLabel } from '@poolmaster/shared/display-strings';
import { expectDefined } from '../../support/expect-defined';
import {
  ContestEntryStatus,
  ContestStatus,
  EmailCategory,
  EmailSubjectKind,
  LeagueMembershipStatus,
  LeagueRole,
  ContestType,
  MatchStatus,
  SlotPollStatus,
  Sport,
  SportEventStatus,
  type SportEvent,
  type SportEventRoundMatch,
  UserStatus,
  ContestEventChangeKind,
} from '@poolmaster/shared/domain';
import type { ContestFinalStandings } from '../../../packages/core-api/src/modules/contests/final-standings';
import { EMAIL_SETTINGS, EmailService } from '../../../packages/core-api/src/modules/email';
import { ContestEmailJobs, ContestNotices, type ContestNoticeDeps, type SportEventChange } from '../../../packages/core-api/src/modules/notifications';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { RunAgainLater } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events/domain-event';
import { inMemoryBackgroundJobs, type InMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryEmailMessages, inMemoryEmailOptOuts, inMemoryEmailSuppressions, type InMemoryEmailMessages } from '../../support/in-memory-email-messages';
import { TEST_UNSUBSCRIBE, TEST_PLAN_ENTITLEMENTS } from '../../support/email-service';
import { InMemoryContestWorld } from '../../support/in-memory-contest-world';
import { buildSportLeague } from '../../factories';
import { ContestEventChangedEmailsJobPayloadSchema } from '../../../packages/core-api/src/modules/notifications/contest-email-job-requests';

const STARTS_AT = new Date('2026-04-09T11:40:00.000Z');
/** A start an event moved from, before `STARTS_AT`. */
/** The tests' clock: a week before STARTS_AT. */
const NOW = new Date('2026-04-02T11:40:00.000Z');

describe('ContestNotices', () => {
  let world: InMemoryContestWorld;
  let outbox: InMemoryEmailMessages;
  let matches: SportEventRoundMatch[];
  let tierCount: number;
  /** The cap of every event's covered slot, as the tier service reads it from the slot's pricing. */
  let salaryCap: number | null;
  let final: ContestFinalStandings;
  let logger: ReturnType<typeof fakeLogger>;
  let optOuts: ReturnType<typeof inMemoryEmailOptOuts>;
  /** Each shared event read the notices made, as "<read>:<id>". */
  let eventReads: string[];
  let jobRows: InMemoryBackgroundJobs;
  /** Each Season slot's tiebreaker game as it stands, which a tiebreaker change's job checks again (#3112). */
  let tiebreakerGames: Map<string, string>;
  /** Each Game's start as it stands, which a tiebreaker change's job reads for its email (#3039); none, no start yet. */
  let gameStarts: Map<string, Date>;

  beforeEach(() => {
    world = new InMemoryContestWorld();
    outbox = inMemoryEmailMessages();
    optOuts = inMemoryEmailOptOuts();
    matches = [];
    tierCount = 6;
    salaryCap = null;
    final = { scoringDefinitionId: null, entries: [] };
    logger = fakeLogger();
    eventReads = [];
    jobRows = inMemoryBackgroundJobs(() => NOW);
    tiebreakerGames = new Map();
    gameStarts = new Map();
  });

  function notices(overrides: Partial<ContestNoticeDeps> = {}): ContestNotices {
    const config = EMAIL_SETTINGS.defaults({ POOLMASTER_ENVIRONMENT: 'prod' });
    const email = new EmailService({ now: () => new Date(),
      messages: outbox,
      providerName: 'smtp',
      readConfig: () => config,
      planEntitlements: TEST_PLAN_ENTITLEMENTS,
      senderAddress: 'noreply@poolmaster.test',
      suppressions: inMemoryEmailSuppressions(),
      optOuts,
      unsubscribe: TEST_UNSUBSCRIBE,
      logger,
    });
    // An event change the feed sync job writes builds these notices (#3414).
    return calledVia(new ContestNotices({
      contests: world.contestRepo(),
      configurations: world.configurationRepo(),
      sportEvents: {
        ...world.sportEventRepo(),
        findByIds: async (ids) => {
          eventReads.push(...ids.map((id) => `event:${id}`));
          return world.sportEventRepo().findByIds(ids);
        },
      },
      sportLeagues: {
        findById: async (id) => {
          eventReads.push(`sportLeague:${id}`);
          return buildSportLeague({ name: 'PGA Tour' });
        },
      },
      matches: {
        findBySportEvent: async (sportEventId) => {
          eventReads.push(`matches:${sportEventId}`);
          return matches.filter((match) => match.sportEventId === sportEventId);
        },
        findBySportEvents: async (sportEventIds) => {
          eventReads.push(...sportEventIds.map((sportEventId) => `matches:${sportEventId}`));
          return matches.filter((match) => sportEventIds.includes(match.sportEventId));
        },
      },
      tiers: {
        listTiers: async (sportEventId) => {
          eventReads.push(`tiers:${sportEventId}`);
          return world.addEventTiers(sportEventId, tierCount);
        },
        salaryCaps: async (sportEventIds) => {
          eventReads.push(...sportEventIds.map((sportEventId) => `salaryCap:${sportEventId}`));
          const cap = salaryCap;
          return new Map(cap === null ? [] : sportEventIds.map((sportEventId): [string, number] => [sportEventId, cap]));
        },
      },
      entries: world.entryRepo(),
      leagues: world.leagueRepo(),
      memberships: world.membershipRepo(),
      squadMemberships: world.squadMembershipRepo(),
      users: world.userRepo(),
      email,
      jobs: new BackgroundJobQueue({ now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }),
      appBaseUrl: 'https://app.example.test/',
      logger,
      now: () => NOW,
      ...overrides,
    }), viaJobHandler);
  }

  /** The event changed jobs' handler, reading the world as it stands, at `now` (the real clock by default). */
  function eventChangedJobs(now: () => Date = () => new Date()): ContestEmailJobs {
    return new ContestEmailJobs({ now,
      contests: world.contestRepo(),
      sportEvents: world.sportEventRepo(),
      finalStandings: { configurations: world.configurationRepo(), standings: world.standingRepo(), entries: world.entryRepo() },
      matches: { findBySportEvent: async () => [] },
      slots: { findBySportEvents: async ([sportEventId = '']) => [...tiebreakerGames].map(([seasonSlotId, tiebreakerGameId]) => ({
        sportEventId, sportEventSlotId: `event-${seasonSlotId}`, seasonSlotId, sportLeagueId: 'sport-league-1', pollStatus: SlotPollStatus.NOT_POLLED, tiebreakerGameId, chosen: null, locksAt: null,
        games: [{ id: tiebreakerGameId, scheduledDate: gameStarts.get(tiebreakerGameId) ?? null, roundNumber: 1, status: MatchStatus.SCHEDULED, moved: false, sportEventRoundMatchId: 'match-1', gameNumber: 1, ranked: false }],
      })) },
      messages: outbox,
      readEmailConfig: () => ({ rescheduleNoticeGapHours: 24 }),
      notices: notices(),
      logger,
    });
  }

  /** The event changed jobs queued and not yet run, each run once, as the job runner would (#1458); what each try answered. */
  async function runEventChangedJobs(now?: () => Date): Promise<unknown[]> {
    const jobs = eventChangedJobs(now);
    const answers: unknown[] = [];
    for (const row of jobRows.rows.filter((candidate) => candidate.status === 'QUEUED')) {
      Object.assign(row, { status: 'SUCCEEDED', dedupeKey: undefined });
      answers.push(await jobs.contestEventChanged(ContestEventChangedEmailsJobPayloadSchema.parse(row.payload), { jobId: row.id }));
    }
    return answers;
  }

  /** The jobs C6 or C7 answers for a change, written in one write as the change's own write carries them. */
  async function writeChangedJobs(sportEvent: SportEvent, change: SportEventChange, overrides: Partial<ContestNoticeDeps> = {}): Promise<void> {
    await jobRows.enqueueAll(await notices(overrides).sportEventChangedJobs(sportEvent.id, change));
  }

  /** C6 or C7 as an event change tells it: the event takes the change, its write carries each contest's job, and the jobs run. */
  async function tellChanged(sportEvent: SportEvent, change: SportEventChange): Promise<void> {
    world.sportEvents.set(sportEvent.id, sportEvent);
    await writeChangedJobs(sportEvent, change);
    await runEventChangedJobs();
  }

  /** A member of the league who owns a squad of their own. */
  function member(leagueId: string, firstName: string, options: { membership?: LeagueMembershipStatus; status?: UserStatus; role?: LeagueRole } = {}) {
    const user = world.addUser({ firstName, lastName: 'Member', status: options.status ?? UserStatus.ACTIVE });
    world.addMember(leagueId, user.id, { status: options.membership ?? LeagueMembershipStatus.ACTIVE, role: options.role ?? LeagueRole.MEMBER });
    const squad = world.addSquad(leagueId, `${firstName}'s Squad`);
    world.addSquadMember(squad.id, user.id);
    return { user, squad };
  }

  function textTo(userId: string): string {
    return outbox.rows.find((row) => row.recipientUserId === userId)?.textBody ?? '';
  }

  function recipientIds(): string[] {
    return outbox.rows.map((row) => row.recipientUserId ?? '').sort();
  }

  describe('contestOpened (D1)', () => {
    it('tells every active league member once, from the league, with the event across the top, the contest card with its rules and entry limit, when picks close and a link to the contest', async () => {
      const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const masters = world.addSportEvent({ name: 'The Masters', venue: 'Augusta National', startDate: STARTS_AT });
      const contest = world.addContest(league.id, { name: 'Masters Pick 6', sportEventIds: [masters.id] });
      world.addConfiguration(contest.id, { maxEntriesPerSquad: 2 });
      const nora = member(league.id, 'Nora');
      const dana = member(league.id, 'Dana');
      member(league.id, 'Gone', { membership: LeagueMembershipStatus.INACTIVE });
      member(league.id, 'Closed', { status: UserStatus.INACTIVE });
      const elsewhere = world.addLeague();
      member(elsewhere.id, 'Other');

      await notices().contestOpened(contest.id);
      await notices().contestOpened(contest.id);

      expect(recipientIds()).toEqual([nora.user.id, dana.user.id].sort());
      expect(outbox.rows.every((row) => row.templateKey === 'CONTEST_OPENED' && row.fromName === 'Office League')).toBe(true);
      const text = textTo(nora.user.id);
      expect(text).toContain('Masters Pick 6 is open in Office League.');
      expect(text).toContain('New contest open\nThe Masters (PGA Tour), Thu, Apr 9, 2026');
      expect(text).toContain('Masters Pick 6 (Tiered)\nPick 1 golfer from each of 6 tiers. The best 4 scores count.\n2 entries per member');
      expect(text).toContain('Picks close: Apr 9, 2026, 7:40 AM EDT');
      expect(outbox.rows[0]?.htmlBody).toContain('src="https://app.example.test/email/formats/tiered.png"');
      expect(text).toContain(`Enter contest: https://app.example.test/league/OFFICE24/contests/${contest.id}`);
    });

    it.each([
      ['its covered slot\'s salary cap, read from the slot\'s pricing', 50_000, 'Pick 6 golfers whose prices fit under the $50,000 salary cap.'],
      ['no amount while its slot is not priced', null, 'Pick 6 golfers whose prices fit under the salary cap.'],
    ])('states a budget contest\'s rules with %s, never a cap on its rules', async (_case, cap, rules) => {
      salaryCap = cap;
      const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT });
      const contest = world.addContest(league.id, { name: 'Masters Budget', sportEventIds: [masters.id], contestType: ContestType.BUDGET_PICK });
      world.addConfiguration(contest.id, {
        rules: { contestType: ContestType.BUDGET_PICK, rosterSize: 6, countedScores: 4 },
      });
      const nora = member(league.id, 'Nora');

      await notices().contestOpened(contest.id);

      expect(textTo(nora.user.id)).toContain(rules);
      expect(eventReads).toContain(`salaryCap:${masters.id}`);
    });

    it('sends nothing, and says why, for a contest whose rules are gone', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      member(league.id, 'Nora');

      await notices().contestOpened(contest.id);

      expect(outbox.rows).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'email.contestOpened.skipped' }),
        expect.any(String),
      );
    });

    it('queues every member\'s email in one write, so a league of any size costs the same', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      world.addConfiguration(contest.id);
      const members = ['Nora', 'Dana', 'Sam'].map((name) => member(league.id, name));
      const recordMany = jest.spyOn(outbox, 'recordMany');

      await notices().contestOpened(contest.id);

      // Members come in name order, as the user read answers them.
      const byName = [...members].sort((left, right) => left.user.lastName.localeCompare(right.user.lastName) || left.user.firstName.localeCompare(right.user.firstName));
      expect(recordMany.mock.calls.map(([rows]) => rows.map((row) => row.recipientUserId)))
        .toEqual([byName.map(({ user }) => user.id)]);
    });

    it('logs it and still finishes opening the contest when the league\'s emails cannot be queued', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      world.addConfiguration(contest.id);
      member(league.id, 'Nora');
      member(league.id, 'Dana');
      outbox.recordMany = () => Promise.reject(new Error('database unavailable'));

      await expect(notices().contestOpened(contest.id)).resolves.toBeUndefined();

      expect(recipientIds()).toEqual([]);
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'email.contestNotice.failed', data: expect.objectContaining({ recipients: 2 }) as unknown }),
        'Failed to queue a contest email',
      );
    });
  });

  describe('contestStarted (E1)', () => {
    it('wishes every active member good luck with the event, the rules and the entry count, and tells members without an entry they can follow along', async () => {
      const league = world.addLeague({ leagueCode: 'OFFICE24' });
      const week = world.addSportEvent({ name: 'NFL Week 1', sport: Sport.FOOTBALL, startDate: STARTS_AT });
      const contest = world.addContest(league.id, { name: 'Week 1 Pick\'em', contestType: ContestType.PICK_EM, sportEventIds: [week.id] });
      world.addConfiguration(contest.id, {
        rules: { contestType: ContestType.PICK_EM, mode: 'STRAIGHT_UP', rankedTopN: null },
      });
      matches = [1, 2].map((matchNumber) => legacyMatch({ id: `game-${String(matchNumber)}`, sportEventId: week.id, matchNumber }));
      const entrant = member(league.id, 'Sam');
      const drafting = member(league.id, 'Dana');
      const onlooker = member(league.id, 'Nora');
      for (const [owner, submitted] of [[entrant, true], [drafting, false]] as const) {
        const created = await world.entryRepo().create({ contestId: contest.id, squadId: owner.squad.id, nameOf: () => 'Entry 1', contestSeasonSlotIds: world.entrySlotIdsOfContest(contest.id) }, { entriesPerContest: () => null, entriesPerSquad: null });
        if (created.status !== 'created') throw new Error('entry not created');
        if (submitted) world.setEntryEventStatus(created.entry.id, week.id, ContestEntryStatus.SUBMITTED, new Date());
      }

      await notices().contestStarted(contest, week);

      expect(recipientIds()).toEqual([entrant.user.id, drafting.user.id, onlooker.user.id].sort());
      expect(outbox.rows.every((row) => row.templateKey === 'CONTEST_STARTED_SUMMARY')).toBe(true);
      const text = textTo(entrant.user.id);
      expect(text).toContain('Contest is live\nNFL Week 1 (PGA Tour), ');
      expect(text).toContain('Good luck, everyone. Week 1 Pick\'em is live with 1 entry.');
      expect(text).toContain('Entries: 1\nFormat: Pick’em\nEvent: 2 games\nPick the winner of every game.');
      expect(text).toContain(`Watch the leaderboard: https://app.example.test/league/OFFICE24/contests/${contest.id}`);
      expect(text).not.toContain('You didn\'t enter this one');
      expect(textTo(drafting.user.id)).toContain('You didn\'t enter this one');
      expect(textTo(onlooker.user.id)).toContain('You didn\'t enter this one');
    });

    it('queues the good luck email once per member and event, however often it is asked, counting only the emails each ask queued', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: STARTS_AT, roundCount: 4 });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      world.addConfiguration(contest.id);
      member(league.id, 'Nora');

      await expect(notices().contestStarted(contest, event)).resolves.toBe(1);
      await expect(notices().contestStarted(contest, event)).resolves.toBe(0);

      expect(outbox.rows).toHaveLength(1);
      expect(outbox.rows[0]?.textBody).toContain('Event: 4 rounds');
    });

    it('sends nothing when the contest\'s league is gone', async () => {
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest('no-such-league', { sportEventIds: [event.id] });
      world.addConfiguration(contest.id);

      await notices().contestStarted(contest, event);

      expect(outbox.rows).toHaveLength(0);
    });

    it('reads the event\'s matches, sport league and tiers once each, and never the event it was handed', async () => {
      const event = world.addSportEvent({ startDate: STARTS_AT });
      matches = [1, 2].map((matchNumber) => legacyMatch({ id: `game-${String(matchNumber)}`, sportEventId: event.id, matchNumber }));
      const league = world.addLeague();
      member(league.id, 'Nora');
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      world.addConfiguration(contest.id);

      await notices().contestStarted(contest, event);

      expect(outbox.rows).toHaveLength(1);
      expect(outbox.rows[0]?.textBody).toContain('Event: 2 games');
      expect(eventReads.sort()).toEqual([`matches:${event.id}`, `sportLeague:${event.sportLeagueId}`, `tiers:${event.id}`]);
    });

    it('throws when the good luck email cannot be queued, so the job that asked retries it', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      world.addConfiguration(contest.id);
      member(league.id, 'Nora');
      outbox.recordMany = () => Promise.reject(new Error('database unavailable'));

      await expect(notices().contestStarted(contest, event)).rejects.toThrow('database unavailable');

      expect(outbox.rows).toHaveLength(0);
    });
  });

  describe('tiebreakerGamesChangedJobs (a replaced tiebreaker game, #2016)', () => {
    const GAME_STARTS_AT = new Date('2026-04-12T23:20:00.000Z');

    /** An entry of the member's squad in the contest, with a tiebreaker guess on every slot or none. */
    async function enterGuessing(contestId: string, owner: { squad: { id: string } }, tiebreakerValue: number | null) {
      const created = await world.entryRepo().create({ contestId, squadId: owner.squad.id, nameOf: () => 'Entry 1', contestSeasonSlotIds: world.entrySlotIdsOfContest(contestId), tiebreakerValue }, { entriesPerContest: () => null, entriesPerSquad: null });
      if (created.status !== 'created') throw new Error('entry not created');
    }

    it('queues one job per open or live contest covering the slot, none for a draft or a contest on another slot, and tells only the owners of entries that guessed, with the slot\'s name and when the guess closes', async () => {
      const week = world.addSportEvent({ name: 'Week 14', startDate: STARTS_AT });
      const other = world.addSportEvent({ name: 'Week 15', startDate: STARTS_AT });
      const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const pickEm = world.addContest(league.id, { name: 'Office Pick\'em', contestType: ContestType.PICK_EM, status: ContestStatus.ACTIVE, sportEventIds: [week.id] });
      world.addContest(league.id, { status: ContestStatus.DRAFT, sportEventIds: [week.id] });
      world.addContest(league.id, { sportEventIds: [other.id] });
      const seasonSlotId = expectDefined(pickEm.coveredSlots[0]).seasonSlotId;
      const guesser = member(league.id, 'Nora');
      const silent = member(league.id, 'Dana');
      member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      await enterGuessing(pickEm.id, guesser, 41);
      await enterGuessing(pickEm.id, silent, null);

      tiebreakerGames.set(seasonSlotId, 'game-9');
      gameStarts.set('game-9', GAME_STARTS_AT);
      await jobRows.enqueueAll(await notices().tiebreakerGamesChangedJobs(week.id, [{ seasonSlotId, tiebreakerGameId: 'game-9' }]));

      expect(jobRows.rows.map((row) => row.payload)).toEqual([{
        contestId: pickEm.id,
        sportEventId: week.id,
        change: { kind: 'TIEBREAKER_GAME_CHANGED', seasonSlotId, tiebreakerGameId: 'game-9' },
      }]);

      await runEventChangedJobs();

      expect(recipientIds()).toEqual([guesser.user.id]);
      const toNora = expectDefined(outbox.rows[0]);
      expect(toNora.subject).toBe(`New tiebreaker game: ${slotLabel(expectDefined(pickEm.coveredSlots[0]))}`);
      expect(textTo(guesser.user.id)).toContain(`The tiebreaker game for ${slotLabel(expectDefined(pickEm.coveredSlots[0]))} in Office Pick'em has changed.`);
      expect(textTo(guesser.user.id)).toContain('Your guess of the total score stays on your entry, and you can change it until it starts on');
    });

    it('tells a guesser once however often the same replacement is told, and again for a later one', async () => {
      const week = world.addSportEvent({ name: 'Week 14', startDate: STARTS_AT });
      const league = world.addLeague();
      const pickEm = world.addContest(league.id, { contestType: ContestType.PICK_EM, sportEventIds: [week.id] });
      const seasonSlotId = expectDefined(pickEm.coveredSlots[0]).seasonSlotId;
      const guesser = member(league.id, 'Nora');
      await enterGuessing(pickEm.id, guesser, 41);
      const tell = async (tiebreakerGameId: string) => {
        tiebreakerGames.set(seasonSlotId, tiebreakerGameId);
        await jobRows.enqueueAll(await notices().tiebreakerGamesChangedJobs(week.id, [{ seasonSlotId, tiebreakerGameId }]));
        await runEventChangedJobs();
      };

      await tell('game-9');
      await tell('game-9');
      await tell('game-10');

      expect(outbox.rows).toHaveLength(2);
      expect(textTo(guesser.user.id)).toContain('you can change it until it starts.');
    });

    it('sends nothing when the contest no longer covers the slot by the time its job runs', async () => {
      const week = world.addSportEvent({ name: 'Week 14', startDate: STARTS_AT });
      const league = world.addLeague();
      const pickEm = world.addContest(league.id, { contestType: ContestType.PICK_EM, sportEventIds: [week.id] });
      member(league.id, 'Nora');

      const sent = await notices().contestEventChanged(pickEm, week, { kind: ContestEventChangeKind.TIEBREAKER_GAME_CHANGED, seasonSlotId: 'slot-gone', tiebreakerGameId: 'game-9', gameStartsAt: null });

      expect(sent).toBe(0);
      expect(outbox.rows).toEqual([]);
    });
  });

  describe('contestReopened ("Picks are open again")', () => {
    const NEW_START = new Date('2026-04-16T11:40:00.000Z');
    const reopenOf = (contestId: string, sportEventId: string, startsAt: Date = NEW_START) => ({ contestId, sportEventId, startsAt: startsAt.toISOString() });

    it('tells every active league member, entered or not, that the postponed event\'s contest takes picks again until the new start, with a link to it', async () => {
      const league = world.addLeague({ leagueCode: 'OFFICE24' });
      const other = world.addLeague();
      const event = world.addSportEvent({ name: 'Masters Tournament', startDate: NEW_START });
      const contest = world.addContest(league.id, { name: 'Masters Pick 6', sportEventIds: [event.id] });
      const nora = member(league.id, 'Nora');
      const sam = member(league.id, 'Sam');
      member(league.id, 'Gone', { membership: LeagueMembershipStatus.INACTIVE });
      member(other.id, 'Elsewhere');

      await notices().contestReopened(contest, event, reopenOf(contest.id, event.id));

      expect(recipientIds()).toEqual([nora.user.id, sam.user.id].sort());
      expect(outbox.rows.every((row) => row.templateKey === 'CONTEST_REOPENED')).toBe(true);
      const text = textTo(nora.user.id);
      expect(text).toContain('Masters Tournament has been postponed to Thu, Apr 16, 2026.');
      expect(text).toContain('Masters Pick 6 is open again, so you can make or change your picks before the new start.');
      expect(text).toContain('Picks close: Apr 16, 2026, 7:40 AM EDT');
      expect(text).toContain(`Make your picks: https://app.example.test/league/OFFICE24/contests/${contest.id}`);
    });

    it('tells each member once per reopen, and again when a second postponement reopens it to a later start', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: NEW_START });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      member(league.id, 'Nora');

      await notices().contestReopened(contest, event, reopenOf(contest.id, event.id));
      await notices().contestReopened(contest, event, reopenOf(contest.id, event.id));
      expect(outbox.rows).toHaveLength(1);

      await notices().contestReopened(contest, event, reopenOf(contest.id, event.id, new Date('2026-04-23T11:40:00.000Z')));
      expect(outbox.rows).toHaveLength(2);
    });

    it('sends nothing, and says why, when the contest\'s league or the event\'s sport league is gone', async () => {
      const event = world.addSportEvent({ startDate: NEW_START });
      const orphan = world.addContest('no-such-league', { sportEventIds: [event.id] });
      const league = world.addLeague();
      member(league.id, 'Nora');
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });

      await notices().contestReopened(orphan, event, reopenOf(orphan.id, event.id));
      await notices({ sportLeagues: { findById: async () => null } }).contestReopened(contest, event, reopenOf(contest.id, event.id));

      expect(outbox.rows).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.contestReopened.skipped' }), expect.any(String));
    });

    it('throws when the email cannot be queued, so the job that asked retries it', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: NEW_START });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      member(league.id, 'Nora');
      outbox.recordMany = () => Promise.reject(new Error('database unavailable'));

      await expect(notices().contestReopened(contest, event, reopenOf(contest.id, event.id))).rejects.toThrow('database unavailable');
    });
  });

  describe('contestResultsCorrected ("Results corrected", 18.B)', () => {
    const WEEK = { seasonSlotId: 'week-12', name: 'Week 12' };
    /** 11pm and 11:30pm Eastern on one day, and 12:30am Eastern the next: the cap's day is US Eastern (#3060). */
    const LATE = new Date('2026-04-03T03:00:00.000Z');
    const LATER_SAME_DAY = new Date('2026-04-03T03:30:00.000Z');
    const NEXT_DAY = new Date('2026-04-03T04:30:00.000Z');

    it('tells each commissioner once per slot per US Eastern day, however often the slot re-settles, and again the next day or for another slot', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      const casey = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      member(league.id, 'Nora');

      await expect(notices().contestResultsCorrected(contest, WEEK, LATE)).resolves.toBe(1);
      await expect(notices().contestResultsCorrected(contest, WEEK, LATER_SAME_DAY)).resolves.toBe(0);
      expect(recipientIds()).toEqual([casey.user.id]);

      await expect(notices().contestResultsCorrected(contest, WEEK, NEXT_DAY)).resolves.toBe(1);
      await expect(notices().contestResultsCorrected(contest, { seasonSlotId: 'week-13', name: 'Week 13' }, LATER_SAME_DAY)).resolves.toBe(1);
      expect(outbox.rows.map((row) => row.templateKey)).toEqual(['CONTEST_RESULTS_CORRECTED', 'CONTEST_RESULTS_CORRECTED', 'CONTEST_RESULTS_CORRECTED']);
    });
  });

  describe('contestSettled (F1, F2, F3)', () => {
    /** A settled place for an entry of the squad, as `readFinalStandings` answers it. */
    function place(squad: { id: string; name: string }, entryName: string, position: number, displayPosition: string, score: number) {
      return { entryId: `entry-${entryName}`, entryName, squadId: squad.id, squadName: squad.name, position, displayPosition, score };
    }

    it('tells every active member who won, the final leaders in the contest\'s own scoring and where their entries finished, each of their own entries linked, once each', async () => {
      const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const masters = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest(league.id, { name: 'Masters Pick 6', sportEventIds: [masters.id] });
      const nora = member(league.id, 'Nora');
      const dana = member(league.id, 'Dana');
      const onlooker = member(league.id, 'Sam');
      member(league.id, 'Gone', { membership: LeagueMembershipStatus.INACTIVE });
      member(world.addLeague().id, 'Other');
      final = {
        scoringDefinitionId: 'STROKES_TO_PAR_TOTAL',
        entries: [
          place(nora.squad, 'Green Jackets', 1, '1', -14),
          ...Array.from({ length: 10 }, (_, index) => place(dana.squad, `Dana ${String(index + 1)}`, index + 2, String(index + 2), index - 9)),
          place(nora.squad, 'Long Shots', 12, '12', 3),
        ],
      };

      await notices().contestSettled(contest, final);
      await notices().contestSettled(contest, final);

      expect(recipientIds()).toEqual([nora.user.id, dana.user.id, onlooker.user.id].sort());
      expect(outbox.rows.every((row) => row.templateKey === 'CONTEST_RESULTS' && row.fromName === 'Office League')).toBe(true);
      const toDana = textTo(dana.user.id);
      expect(toDana).toContain('Masters Pick 6 is over. Green Jackets won.');
      expect(toDana).toContain('Final top 10 of 12:');
      expect(toDana).toContain('1. Green Jackets, -14');
      expect(toDana).not.toContain('Long Shots');
      const contestUrl = `https://app.example.test/league/OFFICE24/contests/${contest.id}`;
      expect(toDana).toContain(`Your entry:\n11. Dana 10, yours, E <${contestUrl}?entry=entry-Dana%2010>`);
      expect(toDana).not.toContain('Congratulations');
      expect(toDana).toContain(`Final leaderboard: https://app.example.test/league/OFFICE24/contests/${contest.id}`);
      const toNora = textTo(nora.user.id);
      expect(toNora).toContain(`Congratulations, Nora's Squad won Masters Pick 6 with Green Jackets! <${contestUrl}?entry=entry-Green%20Jackets>`);
      expect(toNora).toContain('Your entry:');
      expect(toNora).toContain(`12. Long Shots, yours, +3 <${contestUrl}?entry=entry-Long%20Shots>`);
      expect(toNora).not.toContain('?entry=entry-Dana');
      expect(textTo(onlooker.user.id)).not.toContain('Your entr');
    });

    it('names every entry tied for first and congratulates each of their owners on the tie', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest(league.id, { name: 'Week 1 Pick\'em', sportEventIds: [event.id] });
      const nora = member(league.id, 'Nora');
      const dana = member(league.id, 'Dana');
      const sam = member(league.id, 'Sam');
      final = {
        scoringDefinitionId: null,
        entries: [place(nora.squad, 'Chalk', 1, 'T1', 12), place(dana.squad, 'Upsets', 1, 'T1', 12), place(sam.squad, 'Coin Flip', 3, '3', 9)],
      };

      await notices().contestSettled(contest, final);

      expect(textTo(sam.user.id)).toContain('Week 1 Pick\'em is over. Chalk and Upsets tied for first.');
      expect(textTo(sam.user.id)).toContain('Final standings:');
      expect(textTo(sam.user.id)).toContain('3. Coin Flip, yours, 9');
      expect(textTo(sam.user.id)).not.toContain('Congratulations');
      expect(textTo(nora.user.id)).toContain('Congratulations, Nora\'s Squad tied for first in Week 1 Pick\'em with Chalk!');
      expect(textTo(dana.user.id)).toContain('Congratulations, Dana\'s Squad tied for first in Week 1 Pick\'em with Upsets!');
    });

    it('tells only the commissioners and the members with a submitted entry, not a draft, that a season contest whose every event was cancelled ended with no scores', async () => {
      const league = world.addLeague({ leagueCode: 'OFFICE24' });
      const event = world.addSportEvent({ startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const later = world.addSportEvent({ startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const contest = world.addContest(league.id, { name: 'Masters Pick 6', sportEventIds: [event.id, later.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      const entrant = member(league.id, 'Nora');
      const drafting = member(league.id, 'Dana');
      const onlooker = member(league.id, 'Sam');
      for (const [owner, submitted] of [[entrant, true], [drafting, false]] as const) {
        const created = await world.entryRepo().create({ contestId: contest.id, squadId: owner.squad.id, nameOf: () => 'Entry 1', contestSeasonSlotIds: world.entrySlotIdsOfContest(contest.id) }, { entriesPerContest: () => null, entriesPerSquad: null });
        if (created.status !== 'created') throw new Error('entry not created');
        if (submitted) world.setEntryEventStatus(created.entry.id, event.id, ContestEntryStatus.SUBMITTED, new Date());
      }

      await notices().contestSettled(contest, final);

      expect(recipientIds()).toEqual([commissioner.user.id, entrant.user.id].sort());
      expect(recipientIds()).not.toContain(drafting.user.id);
      expect(recipientIds()).not.toContain(onlooker.user.id);
      const text = textTo(entrant.user.id);
      expect(outbox.rows[0]?.subject).toBe('Masters Pick 6 ended with no scores');
      expect(text).toContain('Every event was cancelled, so Masters Pick 6 ends with no scores.');
      expect(text).toContain(`View contest: https://app.example.test/league/OFFICE24/contests/${contest.id}`);
    });

    it('says only that the contest ended with no scores when some of its events were played', async () => {
      const league = world.addLeague();
      const played = world.addSportEvent({ startDate: STARTS_AT, status: SportEventStatus.COMPLETED });
      const cancelled = world.addSportEvent({ startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const contest = world.addContest(league.id, { name: 'Super Bowl Squares', sportEventIds: [played.id, cancelled.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await notices().contestSettled(contest, final);

      expect(textTo(commissioner.user.id)).toContain('Super Bowl Squares has ended with no scores.');
    });

    it('throws when the final results email cannot be queued, so the job that asked retries it', async () => {
      const league = world.addLeague();
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest(league.id, { sportEventIds: [event.id] });
      member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      outbox.recordMany = () => Promise.reject(new Error('database unavailable'));

      await expect(notices().contestSettled(contest, { scoringDefinitionId: null, entries: [] })).rejects.toThrow('database unavailable');
    });

    it('sends nothing, and says why, when the contest\'s league is gone', async () => {
      const event = world.addSportEvent({ startDate: STARTS_AT });
      const contest = world.addContest('no-such-league', { sportEventIds: [event.id] });

      await notices().contestSettled(contest, final);

      expect(outbox.rows).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'email.contestSettled.skipped' }),
        expect.any(String),
      );
    });
  });

  describe('lockMovedJobs and its job: "Entries close at a new time" (#3440)', () => {
    const FIRST_LOCK = new Date('2099-10-08T00:10:00.000Z');
    const LATER_LOCK = new Date('2099-10-09T00:10:00.000Z');

    /** An open contest on a week whose covered slot locks at `FIRST_LOCK`, with a commissioner and a member who has not entered. */
    function openContest() {
      const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const week = world.addSportEvent({ name: 'Week 5', startDate: new Date('2099-10-08T00:15:00.000Z') });
      const added = world.addContest(league.id, { name: 'Masters Pick 6', status: ContestStatus.OPEN, sportEventIds: [week.id] });
      const seasonSlotId = expectDefined(added.coveredSlots[0]).seasonSlotId;
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      const nora = member(league.id, 'Nora');
      lockSlot(added.id, FIRST_LOCK);
      return { contestId: added.id, week, seasonSlotId, commissioner, nora };
    }

    /** The contest's covered slots locked at `locksAt`, as the lock write leaves them. */
    function lockSlot(contestId: string, locksAt: Date): void {
      const contest = expectDefined(world.contests.get(contestId), 'the contest');
      world.contests.set(contestId, { ...contest, coveredSlots: contest.coveredSlots.map((slot) => ({ ...slot, locksAt })) });
    }

    /** The lock write moving the slot's lock from `from` to `to`: its event, and the jobs it carries. */
    async function moveLock(sportEventId: string, seasonSlotId: string, contestId: string, from: Date | null, to: Date): Promise<void> {
      lockSlot(contestId, to);
      await jobRows.enqueueAll(await notices().lockMovedJobs({
        type: DomainEventType.CONTEST_LOCKS_MOVED,
        sportEventId,
        slotLocks: [{ seasonSlotId, locksAt: to, previousLocksAt: from }],
        gameLocks: [],
      }));
    }

    it('tells every active member of a contest still taking entries when its entries now close, once, and records the lock it told and the telling job', async () => {
      const { contestId, week, seasonSlotId, commissioner, nora } = openContest();

      await moveLock(week.id, seasonSlotId, contestId, FIRST_LOCK, LATER_LOCK);
      await runEventChangedJobs();

      expect(recipientIds()).toEqual([commissioner.user.id, nora.user.id].sort());
      expect(outbox.rows[0]?.subject).toBe('New entry deadline: Masters Pick 6');
      expect(textTo(nora.user.id)).toContain('Entries for Masters Pick 6 now close');
      expect(outbox.abouts.get(expectDefined(outbox.rows[0]).id)).toMatchObject({
        kind: EmailSubjectKind.CONTEST_LOCK_MOVED, contestId, sportEventId: week.id, backgroundJobId: expectDefined(jobRows.rows[0]).id, locksAt: LATER_LOCK,
      });

      // The same move told again by another job tells no one: its members were last told this lock.
      await moveLock(week.id, seasonSlotId, contestId, FIRST_LOCK, LATER_LOCK);
      await runEventChangedJobs();
      expect(outbox.rows).toHaveLength(2);
    });

    it('queues nothing for a lock set for the first time, a moved slot the contest does not cover, or a new lock already passed', async () => {
      const { contestId, week, seasonSlotId } = openContest();

      await moveLock(week.id, seasonSlotId, contestId, null, LATER_LOCK);
      await jobRows.enqueueAll(await notices().lockMovedJobs({
        type: DomainEventType.CONTEST_LOCKS_MOVED, sportEventId: week.id, slotLocks: [{ seasonSlotId: 'another-slot', locksAt: LATER_LOCK, previousLocksAt: FIRST_LOCK }], gameLocks: [],
      }));
      await moveLock(week.id, seasonSlotId, contestId, FIRST_LOCK, new Date('2020-01-01T00:00:00.000Z'));

      expect(jobRows.rows).toEqual([]);
    });

    it('holds a second move inside the reschedule notice gap and tells only the lock it settled on, once, when the gap ends', async () => {
      const { contestId, week, seasonSlotId, nora } = openContest();
      await moveLock(week.id, seasonSlotId, contestId, FIRST_LOCK, LATER_LOCK);
      await runEventChangedJobs();
      const told = outbox.rows.length;

      const SETTLED_LOCK = new Date('2099-10-10T00:10:00.000Z');
      await moveLock(week.id, seasonSlotId, contestId, LATER_LOCK, SETTLED_LOCK);
      const held = await runEventChangedJobs();
      expect(outbox.rows).toHaveLength(told);
      expect(held).toEqual([expect.any(RunAgainLater)]);

      // The runner runs the held job again once the gap has ended (`RunAgainLater` puts it back as it was).
      expectDefined(jobRows.rows.at(-1)).status = 'QUEUED';
      await runEventChangedJobs(() => new Date(Date.now() + 25 * 60 * 60 * 1000));
      expect(outbox.rows.length - told).toBe(2);
      expect(textTo(nora.user.id)).toContain('now close');
      for (const row of outbox.rows.slice(told)) {
        expect(outbox.abouts.get(row.id)).toMatchObject({ kind: EmailSubjectKind.CONTEST_LOCK_MOVED, locksAt: SETTLED_LOCK });
      }
    });
    it('tells a move to an earlier deadline inside the reschedule notice gap at once, not held until the gap ends, when the new lock could pass first (#3471)', async () => {
      const { contestId, week, seasonSlotId, nora } = openContest();
      await moveLock(week.id, seasonSlotId, contestId, FIRST_LOCK, LATER_LOCK);
      await runEventChangedJobs();
      const told = outbox.rows.length;

      const EARLIER_LOCK = new Date(Date.now() + 2 * 60 * 60 * 1000);
      await moveLock(week.id, seasonSlotId, contestId, LATER_LOCK, EARLIER_LOCK);
      const ran = await runEventChangedJobs();

      expect(ran.some((end) => end instanceof RunAgainLater)).toBe(false);
      expect(outbox.rows.length - told).toBe(2);
      expect(textTo(nora.user.id)).toContain('now close');
      for (const row of outbox.rows.slice(told)) {
        expect(outbox.abouts.get(row.id)).toMatchObject({ kind: EmailSubjectKind.CONTEST_LOCK_MOVED, locksAt: EARLIER_LOCK });
      }
    });
  });

  describe('sportEventChangedJobs (C6, C7)', () => {
    /** An entry of the member's squad in the contest, submitted for the event or left a draft. */
    async function enter(contestId: string, owner: { squad: { id: string } }, sportEventId: string, submitted: boolean) {
      const created = await world.entryRepo().create({ contestId, squadId: owner.squad.id, nameOf: () => 'Entry 1', contestSeasonSlotIds: world.entrySlotIdsOfContest(contestId) }, { entriesPerContest: () => null, entriesPerSquad: null });
      if (created.status !== 'created') throw new Error('entry not created');
      if (submitted) world.setEntryEventStatus(created.entry.id, sportEventId, ContestEntryStatus.SUBMITTED, new Date());
    }

    it('sends no event changed email when a cancelled event ends a one-event contest, and the no-scores result names the event to the commissioners and members with a submitted entry, Contest updates turned off or not', async () => {
      const league = world.addLeague({ name: 'Office League', leagueCode: 'OFFICE24' });
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const contest = world.addContest(league.id, { name: 'Masters Pick 6', sportEventIds: [masters.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      const entrant = member(league.id, 'Nora');
      const drafting = member(league.id, 'Dana');
      member(league.id, 'Sam');
      await enter(contest.id, entrant, masters.id, true);
      await enter(contest.id, drafting, masters.id, false);
      await optOuts.setOptedOut(entrant.user.id, EmailCategory.CONTEST_UPDATES, true);

      await tellChanged(masters, { kind: ContestEventChangeKind.CANCELLED });

      expect(outbox.rows).toEqual([]);

      await notices().contestSettled(contest, final);

      expect(recipientIds()).toEqual([commissioner.user.id, entrant.user.id].sort());
      expect(outbox.rows.every((row) => row.templateKey === 'CONTEST_RESULTS')).toBe(true);
      const toNora = outbox.rows.find((row) => row.recipientUserId === entrant.user.id);
      expect(toNora?.fromName).toBe('Office League');
      expect(toNora?.subject).toBe('Masters Pick 6 ended with no scores');
      expect(textTo(entrant.user.id)).toContain('The Masters was cancelled, so Masters Pick 6 ends with no scores.');
      expect(textTo(entrant.user.id)).toContain(`View contest: https://app.example.test/league/OFFICE24/contests/${contest.id}`);
    });

    it('sends no event changed email when a cancelled event was the last of a contest\'s events still to play, and the no-scores result is the only email', async () => {
      const league = world.addLeague();
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const open = world.addSportEvent({ name: 'The Open', startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const contest = world.addContest(league.id, { name: 'Majors Pool', status: ContestStatus.ACTIVE, sportEventIds: [masters.id, open.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await tellChanged(open, { kind: ContestEventChangeKind.CANCELLED });
      await notices().contestSettled(contest, final);

      expect(outbox.rows.map((row) => [row.templateKey, row.recipientUserId])).toEqual([['CONTEST_RESULTS', commissioner.user.id]]);
      expect(textTo(commissioner.user.id)).toContain('Every event was cancelled, so Majors Pool ends with no scores.');
    });

    it('tells a member with submitted entries in two contests on a cancelled event once for each contest', async () => {
      const league = world.addLeague();
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const open = world.addSportEvent({ name: 'The Open', startDate: STARTS_AT });
      const majors = world.addContest(league.id, { name: 'Majors Pool', sportEventIds: [masters.id, open.id] });
      const season = world.addContest(league.id, { name: 'Season Pool', sportEventIds: [masters.id, open.id] });
      const entrant = member(league.id, 'Nora');
      await enter(majors.id, entrant, masters.id, true);
      await enter(season.id, entrant, masters.id, true);

      await tellChanged(masters, { kind: ContestEventChangeKind.CANCELLED });

      const told = outbox.rows.map((row) => [row.templateKey, row.recipientUserId, row.contestId]);
      expect(told).toHaveLength(2);
      expect(told).toEqual(expect.arrayContaining([
        ['CONTEST_EVENT_CHANGED', entrant.user.id, majors.id],
        ['CONTEST_EVENT_CHANGED', entrant.user.id, season.id],
      ]));
    });

    it('queues one event changed job per open or live contest on the event, across leagues, in one write, and builds no email in the request (#1458)', async () => {
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT });
      const office = world.addLeague();
      const club = world.addLeague();
      const first = world.addContest(office.id, { sportEventIds: [masters.id] });
      const second = world.addContest(office.id, { status: ContestStatus.ACTIVE, sportEventIds: [masters.id] });
      const third = world.addContest(club.id, { sportEventIds: [masters.id] });
      world.addContest(club.id, { status: ContestStatus.DRAFT, sportEventIds: [masters.id] });
      member(office.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      member(club.id, 'Robin', { role: LeagueRole.COMMISSIONER });
      const leagues = world.leagueRepo();
      const memberships = world.membershipRepo();
      const entries = world.entryRepo();
      const memberReads = [jest.spyOn(leagues, 'findById'), jest.spyOn(memberships, 'findByLeagues'), jest.spyOn(entries, 'findByContest')];
      const writes = jest.spyOn(jobRows, 'enqueueAll');

      await writeChangedJobs(masters, { kind: ContestEventChangeKind.RESCHEDULED }, { leagues, memberships, entries });

      expect(writes).toHaveBeenCalledTimes(1);
      expect(jobRows.rows.map((row) => row.payload)).toEqual([first, second, third].map((contest) => ({
        contestId: contest.id,
        sportEventId: masters.id,
        change: { kind: 'RESCHEDULED' },
      })));
      expect(memberReads.map((read) => read.mock.calls.length)).toEqual([0, 0, 0]);
      expect(outbox.rows).toEqual([]);
    });

    it('queues no job for a contest a cancellation ends, since its no-scores result tells it, and one for a contest that goes on', async () => {
      const league = world.addLeague();
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const open = world.addSportEvent({ name: 'The Open', startDate: STARTS_AT });
      world.addContest(league.id, { name: 'Masters Pick 6', sportEventIds: [masters.id] });
      const season = world.addContest(league.id, { name: 'Season Pool', sportEventIds: [masters.id, open.id] });

      await writeChangedJobs(masters, { kind: ContestEventChangeKind.CANCELLED });

      expect(jobRows.rows.map((row) => ContestEventChangedEmailsJobPayloadSchema.parse(row.payload).contestId)).toEqual([season.id]);
    });

    it('queues one job for moves told before it runs, which tells the start as it stands when it runs, in one email (#3039)', async () => {
      const league = world.addLeague();
      const newStart = new Date('2026-04-16T11:40:00.000Z');
      const later = new Date('2026-04-23T11:40:00.000Z');
      const masters = world.addSportEvent({ name: 'The Masters', startDate: newStart });
      world.addContest(league.id, { sportEventIds: [masters.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await writeChangedJobs(masters, { kind: ContestEventChangeKind.RESCHEDULED });
      await writeChangedJobs(masters, { kind: ContestEventChangeKind.RESCHEDULED });
      world.sportEvents.set(masters.id, { ...masters, startDate: later });
      await writeChangedJobs({ ...masters, startDate: later }, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(jobRows.rows.map((row) => ContestEventChangedEmailsJobPayloadSchema.parse(row.payload).change)).toEqual([{ kind: 'RESCHEDULED' }]);

      await runEventChangedJobs();

      expect(outbox.rows).toHaveLength(1);
      expect(textTo(commissioner.user.id)).toContain('The Masters has been rescheduled to Apr 23, 2026');
    });

    it('answers one job per open or live contest on the event for the caller to write with its change, writing none itself', async () => {
      const league = world.addLeague();
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT });
      const open = world.addContest(league.id, { sportEventIds: [masters.id] });
      world.addContest(league.id, { sportEventIds: [masters.id], status: ContestStatus.DRAFT });

      const jobs = await notices().sportEventChangedJobs(masters.id, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(jobs.map((job) => ContestEventChangedEmailsJobPayloadSchema.parse(job.payload).contestId)).toEqual([open.id]);
      expect(jobRows.rows).toEqual([]);
    });

    it('tells, from each contest\'s job, its commissioners and its members with a submitted entry, and only them, league by league', async () => {
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT });
      const office = world.addLeague();
      const club = world.addLeague();
      const first = world.addContest(office.id, { sportEventIds: [masters.id] });
      const second = world.addContest(office.id, { sportEventIds: [masters.id] });
      const third = world.addContest(club.id, { sportEventIds: [masters.id] });
      const officeCommissioner = member(office.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      const clubCommissioner = member(club.id, 'Robin', { role: LeagueRole.COMMISSIONER });
      const entrant = member(office.id, 'Nora');
      const clubEntrant = member(club.id, 'Jules');
      member(office.id, 'Sam');
      await enter(second.id, entrant, masters.id, true);
      await enter(third.id, clubEntrant, masters.id, true);

      await tellChanged(masters, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(new Set(outbox.rows.map((row) => `${row.recipientUserId ?? ''}:${row.contestId ?? ''}`))).toEqual(new Set([
        `${officeCommissioner.user.id}:${first.id}`,
        `${officeCommissioner.user.id}:${second.id}`,
        `${entrant.user.id}:${second.id}`,
        `${clubCommissioner.user.id}:${third.id}`,
        `${clubEntrant.user.id}:${third.id}`,
      ]));
      expect(outbox.rows).toHaveLength(5);
    });

    it('still tells a contest that goes on when settlement has completed it before its cancellation job runs', async () => {
      const league = world.addLeague();
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const open = world.addSportEvent({ name: 'The Open', startDate: STARTS_AT });
      const season = world.addContest(league.id, { name: 'Season Pool', status: ContestStatus.ACTIVE, sportEventIds: [masters.id, open.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await writeChangedJobs(masters, { kind: ContestEventChangeKind.CANCELLED });
      await world.contestRepo().moveStatus([season.id], { from: [ContestStatus.ACTIVE], to: ContestStatus.COMPLETED });
      await runEventChangedJobs();

      expect(recipientIds()).toEqual([commissioner.user.id]);
      expect(textTo(commissioner.user.id)).toContain('The Masters has been cancelled. It counts for nothing in Season Pool.');
    });

    it('lets an outbox failure throw from the job, so the runner retries it, and the retry tells each person once', async () => {
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT });
      const league = world.addLeague();
      world.addContest(league.id, { sportEventIds: [masters.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      await writeChangedJobs(masters, { kind: ContestEventChangeKind.RESCHEDULED });
      const [job] = jobRows.rows;
      const payload = ContestEventChangedEmailsJobPayloadSchema.parse(job.payload);
      const jobs = eventChangedJobs();
      jest.spyOn(outbox, 'recordMany').mockRejectedValueOnce(new Error('outbox unavailable'));

      await expect(jobs.contestEventChanged(payload, { jobId: job.id })).rejects.toThrow('outbox unavailable');
      await jobs.contestEventChanged(payload, { jobId: job.id });
      await jobs.contestEventChanged(payload, { jobId: job.id });

      expect(recipientIds()).toEqual([commissioner.user.id]);
    });

    it('tells no commissioner of a draft contest that its event moved', async () => {
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT });
      const drafting = world.addLeague();
      world.addContest(drafting.id, { status: ContestStatus.DRAFT, sportEventIds: [masters.id] });
      member(drafting.id, 'Draft', { role: LeagueRole.COMMISSIONER });

      await tellChanged(masters, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(outbox.rows).toEqual([]);
    });

    it('tells the commissioners of each open or live contest on a cancelled event, and nobody about a draft or finished contest', async () => {
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const open = world.addSportEvent({ name: 'The Open', startDate: STARTS_AT });
      const office = world.addLeague();
      world.addContest(office.id, { name: 'Majors Pool', sportEventIds: [masters.id, open.id] });
      const commissioner = member(office.id, 'Casey', { role: LeagueRole.COMMISSIONER });
      const elsewhere = world.addLeague();
      world.addContest(elsewhere.id, { status: ContestStatus.ACTIVE, sportEventIds: [masters.id, open.id] });
      const otherCommissioner = member(elsewhere.id, 'Other', { role: LeagueRole.COMMISSIONER });
      const drafting = world.addLeague();
      world.addContest(drafting.id, { status: ContestStatus.DRAFT, sportEventIds: [masters.id, open.id] });
      member(drafting.id, 'Draft', { role: LeagueRole.COMMISSIONER });
      const finished = world.addLeague();
      world.addContest(finished.id, { status: ContestStatus.COMPLETED, sportEventIds: [masters.id, open.id] });
      member(finished.id, 'Done', { role: LeagueRole.COMMISSIONER });

      await tellChanged(masters, { kind: ContestEventChangeKind.CANCELLED });
      await tellChanged(masters, { kind: ContestEventChangeKind.CANCELLED });

      expect(recipientIds()).toEqual([commissioner.user.id, otherCommissioner.user.id].sort());
      expect(outbox.rows.every((row) => row.templateKey === 'CONTEST_EVENT_CHANGED')).toBe(true);
    });

    it('says a cancelled event counts for nothing in a season contest, without promising more events that may already be done', async () => {
      const league = world.addLeague();
      const masters = world.addSportEvent({ name: 'The Masters', startDate: STARTS_AT, status: SportEventStatus.CANCELLED });
      const open = world.addSportEvent({ name: 'The Open', startDate: STARTS_AT });
      world.addContest(league.id, { name: 'Majors Pool', status: ContestStatus.ACTIVE, sportEventIds: [masters.id, open.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await tellChanged(masters, { kind: ContestEventChangeKind.CANCELLED });

      expect(textTo(commissioner.user.id)).toContain('The Masters has been cancelled. It counts for nothing in Majors Pool.');
      expect(textTo(commissioner.user.id)).not.toContain('goes on');
    });

    it('tells a move back to an earlier new date again', async () => {
      const league = world.addLeague();
      const first = new Date('2026-04-16T11:40:00.000Z');
      const second = new Date('2026-04-23T11:40:00.000Z');
      const masters = world.addSportEvent({ name: 'The Masters', startDate: first });
      world.addContest(league.id, { name: 'Masters Pick 6', sportEventIds: [masters.id] });
      member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await tellChanged({ ...masters, startDate: first }, { kind: ContestEventChangeKind.RESCHEDULED });
      await tellChanged({ ...masters, startDate: second }, { kind: ContestEventChangeKind.RESCHEDULED });
      await tellChanged({ ...masters, startDate: first }, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(outbox.rows.map((row) => row.subject)).toEqual(['New date: The Masters', 'New date: The Masters', 'New date: The Masters']);
    });

    it('gives only the new start of a moved event whose picks have closed, records the event, the start and the telling job on the email, tells a second job for the same move nothing, and tells a later move again', async () => {
      const league = world.addLeague();
      const newStart = new Date('2026-04-16T11:40:00.000Z');
      const masters = world.addSportEvent({ name: 'The Masters', startDate: newStart });
      world.addContest(league.id, { name: 'Masters Pick 6', sportEventIds: [masters.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await tellChanged(masters, { kind: ContestEventChangeKind.RESCHEDULED });
      await tellChanged(masters, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(outbox.rows).toHaveLength(1);
      expect(outbox.rows[0]?.subject).toBe('New date: The Masters');
      // The email is about the move its job told, at the start it told, which the sync reads to space a feed's moves (#1735).
      expect(outbox.abouts.get(expectDefined(outbox.rows[0]).id))
        .toMatchObject({ kind: EmailSubjectKind.CONTEST_EVENT_RESCHEDULED, sportEventId: masters.id, backgroundJobId: expectDefined(jobRows.rows[0]).id, startsAt: newStart });
      expect(textTo(commissioner.user.id)).toContain('The Masters has been rescheduled to Apr 16, 2026');
      expect(textTo(commissioner.user.id)).not.toContain('moved from');
      expect(textTo(commissioner.user.id)).not.toContain('stay open');

      await tellChanged({ ...masters, startDate: new Date('2026-04-23T11:40:00.000Z') }, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(outbox.rows).toHaveLength(2);
      expect(outbox.rows[1]?.textBody).toContain('rescheduled to Apr 23, 2026');
    });

    it('sends no event moved email to a contest still taking picks on the event, whose lock-moved email tells the new closing time instead, and logs why', async () => {
      const league = world.addLeague();
      const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2099-04-16T11:40:00.000Z') });
      world.addContest(league.id, { name: 'Masters Pick 6', status: ContestStatus.OPEN, sportEventIds: [masters.id] });
      member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await tellChanged(masters, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(outbox.rows).toHaveLength(0);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'email.sportEventChanged.skipped' }),
        expect.stringContaining('still takes picks on the event'),
      );
    });

    it('says nothing of a squares board\'s picks when its event moves, since the board closes at its own game\'s kickoff', async () => {
      const league = world.addLeague();
      const masters = world.addSportEvent({ name: 'The Masters', startDate: new Date('2026-04-16T11:40:00.000Z') });
      world.addContest(league.id, { name: 'Masters Squares', contestType: ContestType.SQUARES, sportEventIds: [masters.id] });
      const commissioner = member(league.id, 'Casey', { role: LeagueRole.COMMISSIONER });

      await tellChanged(masters, { kind: ContestEventChangeKind.RESCHEDULED });

      expect(textTo(commissioner.user.id)).toContain('The Masters has been rescheduled to Apr 16, 2026');
      expect(textTo(commissioner.user.id)).not.toContain('stay open');
    });
  });
});
