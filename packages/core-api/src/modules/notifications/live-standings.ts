/**
 * Live standings emails (#877): while a roster, pick'em or
 * survivor contest is live, where it stands after each round, event and week.
 *
 * - **Round standings (E2):** a stroke-play round is finished (see `lastFinishedRound`). Not
 *   after an event's last round: the event's result, or the contest's final results, cover it.
 * - **Event results (E6):** one event of a season contest settles, and more events remain. Not
 *   after the last one: the contest's final results cover it. One email covers every event settled
 *   since the contest's last standings email ("After the Masters and the PGA Championship"), so two
 *   that settle within the hour are both told, with the board as it stands after the later (#882).
 * - **Week results (E3):** one week of a pick'em or survivor contest settles, and more weeks
 *   remain: the week's winners and leaders in pick'em, how many are still in for survivor, and
 *   next week's first kickoff. A survivor reader whose entry went out that week is told so in the
 *   same email (E5). A week is a covered slot (`contestWeeksOf`), so a playoff event a survivor
 *   contest plays a week per round, and a season played as one event, are told week by week (#885).
 *   Weeks settled in one sitting share one email that carries each week's news (#882).
 * - **Bracket round results (E4):** every game of a bracket round is decided (see
 *   `lastFinishedMatchRound`), and more rounds remain: the leaders by points, each reader's
 *   champion pick and what their entries can still reach, and the next round's start. Not after
 *   the final: the contest's final results cover it.
 *
 * Each goes once its moment is a buffer old (EMAIL_CONFIG.standingsBufferMinutes, Q3.11), so a
 * late correction lands first, and only within the hour after that: past it the moment is gone.
 * Events and weeks settled in one sitting wait for the last of them, so one email tells them all
 * and its board is the standings after the last; an email tells only those settled since the
 * last one told, whose places were its baseline.
 *
 * No sweep looks for them (#2849). Every moment follows a write of its event's results: a round's
 * scores, a settled event's or week's standings (settlement says so for each event it settles), a
 * decided bracket game. Each such write queues the event's SPORT_EVENT_LIVE_STANDINGS job
 * (`queueEventContests`), which queues one CONTEST_LIVE_STANDINGS job per live contest on the event,
 * due a buffer later (`tellContest`), when the moment the write made is due. The first such job in
 * the hour queues the email and records the board's places; later ones find the email already in
 * the outbox and leave both alone, so the next email's movement is measured from the places this
 * one showed, whatever a correction changes after it. The outbox idempotency key (the contest, the
 * moment and the person) keeps two jobs that overlap from sending it twice.
 *
 * It goes to every active league member who owns an entry on the board, plus the league's
 * commissioners, each once. It shows the top 10 (and anyone tied with the 10th), the reader's
 * entries placed below them, and each entry's movement since the contest's last standings email,
 * whose places each email records for the next.
 */

import { eventNameLabel, roundLabels } from '@poolmaster/shared/display-strings';
import type { FastifyBaseLogger } from 'fastify';
import type {
  ContestEntrySlotStandingRepository,
  ContestRepository,
  LeagueRepository,
  SportEventRoundRepository,
  SportEventRepository,
  SquadMembershipRepository,
  StandingsEmailPositionRepository,
  UserRepository,
  ContestTypeDefinitionReader,
  ScoringFamilyDefinitionReader,
  EmailTemplateDefinitionReader,
} from '@poolmaster/shared/db';
import type { EmailConfig } from '@poolmaster/shared/dto';
import {
  formatPersonName,
  isRosterContestType,
  ContestStatus,
  PickOutcome,
  PARTICIPANT_SCORING_DEFINITIONS,
  ContestType,
  finalRoundsOfMatches,
  type SportEventRoundMatchStructure,
  SportEventStatus,
  type Contest,
  type ContestTypeDefinition,
  type ContestRow,
  type ContestWithCoverage,
  type ContestWithDraw,
  type League,
  type SportEvent,
  type SportEventWithRoundCount,
  type User,
  isSportEventStatusFinished,
  latestParticipantRound,
  ParticipantStandingStatus,
  eventOfCoveredSlot,
  EmailSubjectKind,
  isSlotStatusSettled,
  MINUTE_MS,
  type EmailTemplateDefinitionOf,
} from '@poolmaster/shared/domain';
import type { ContestLeaderboardEntryRow, ContestLeaderboardModel } from '../../mappers/contests.mapper';
import type { ContestService } from '../contests/service';
import { contestWeeksOf, type ContestWeek } from '../contests/contest-weeks';
import { contestEventWindow } from '../contests/entry-window';
import {
  emailRecipientOf,
  StandingsMomentKind,
  buildContestUrl,
  buildEmailEventHeader,
  buildEntryUrl,
  type ContestStandingsEmailData,
  type EmailService,
  type StandingsCutNews,
  type StandingsElimination,
  type StandingsLine,
  type StandingsMoment,
  type StandingsNextWeek,
} from '../email';
import type { EmailSubjectByTemplate } from '../email/email-subjects';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { DISCARD_BACKGROUND_JOB, QueuesJobs, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { contestLiveStandingsJob, contestStandingsMomentJob, sameStandingsAbout, type ContestStandingsAbout } from './live-standings-job-requests';
import type { EventFieldReader } from '../events/event-field-reader';
import { scoredRoundsOf } from '../scoring-families/stroke-play/scored-rounds';
import type { EventGamesReads } from '../events/event-games-reader';
import { lastFinishedMatchRound } from '../scoring-families/head-to-head/finished-rounds';
import { lastFinishedRound } from '../scoring-families/stroke-play/finished-rounds';
import { holesPerRound } from '../scoring-families/stroke-play/unplayed-rounds';
import { errorMessage } from '../../core/error-message';

export interface LiveStandingsDeps {
  /** How late a standings email may still go, and how many leaders it shows (#4441). */
  emailTemplateDefinitions: Pick<EmailTemplateDefinitionReader, 'definitionOf'>;
  /** Every contest type's definition, for the types whose live contests on an event are told (#4419). */
  contestTypeDefinitions: Pick<ContestTypeDefinitionReader, 'allDefinitions'>;
  /** What an event's scoring family is: only one that keeps golf round scores has a round's standings to tell (#4420). */
  scoringFamilyDefinitions: Pick<ScoringFamilyDefinitionReader, 'definitionOf'>;
  /** The league's commissioners and entrants, whom the email goes to. */
  users: Pick<UserRepository, 'findActiveCommissionersAnd'>;
  contests: Pick<ContestRepository, 'findWithDrawById' | 'findLiveIdsOnEvent'>;
  /** Where a results write's event job queues each live contest's check (#2849). */
  jobs: JobRequests;
  sportEvents: Pick<SportEventRepository, 'findWithRoundCounts'>;
  /** How far each golfer of an event has played, for when a round finished. */
  eventField: Pick<EventFieldReader, 'roundProgress'>;
  /** When each covered slot of a contest settled: a season contest's events, a pick'em or survivor contest's weeks. */
  slotStandings: Pick<ContestEntrySlotStandingRepository, 'findByContest'>;
  leaderboards: Pick<ContestService, 'leaderboardOf' | 'pickEmLeaderboardOf' | 'survivorLeaderboardOf' | 'bracketStandingsOf'>;
  /** A bracket under way: which round is finished, and when its last result went in (#4064). */
  eventGames: Pick<EventGamesReads, 'eventShapes' | 'roundCompletedAt'>;
  /** An event's rounds, for the round a round's standings email is about (#2418). */
  rounds: Pick<SportEventRoundRepository, 'findIdByNumber'>;
  positions: StandingsEmailPositionRepository;
  leagues: Pick<LeagueRepository, 'findById'>;
  squadMemberships: Pick<SquadMembershipRepository, 'findBySquads'>;
  email: Pick<EmailService, 'sendMany' | 'toldAbout'>;
  readConfig: () => Pick<EmailConfig, 'standingsBufferMinutes'>;
  appBaseUrl: string;
  logger?: FastifyBaseLogger;
}

/** One standings email due for a contest: what it reports on, and how to read its board. */
interface DueStandings {
  contest: ContestRow;
  sportEvent: SportEvent;
  /** What the email is about (#2418): the contest and the round or event it reports on. */
  about: EmailSubjectByTemplate['CONTEST_STANDINGS'];
  board: (lastPositions: ReadonlyMap<string, number>, league: League) => Promise<StandingsBoard>;
}

/** One entry on a standings email's board. */
interface StandingsBoardRow {
  entryId: string;
  squadId: string;
  /** Its place as a number, for ties and movement; null with nothing scored. */
  position: number | null;
  line: StandingsLine;
}

/** A standings email's board: the moment, the contest's entries best first, and each reader's own news. */
interface StandingsBoard {
  /** The moment as one reader sees it: a pick'em week's leaders mark the reader's entries. */
  momentFor: (ownsSquad: (squadId: string) => boolean, entryUrlOf: (entryId: string) => string) => StandingsMoment;
  rows: StandingsBoardRow[];
  /** The reader's own news; `entryUrlOf` links one of their entries, on its own page. */
  personal: (
    ownsSquad: (squadId: string) => boolean,
    entryUrlOf: (entryId: string) => string,
  ) => Pick<ContestStandingsEmailData, 'cut' | 'out' | 'champions' | 'picksUrl'>;
}

/** The settled events of a season contest, each with when it settled, oldest first, and the next one still to play. */
interface SettledEvents {
  events: Array<{ sportEvent: SportEvent; at: Date }>;
  next: SportEvent;
}

/** When a settled moment's email goes: due once a buffer old, and open (still to tell) until its hour has passed. */
interface StandingsWindow {
  isDue: (at: Date) => boolean;
  isOpen: (at: Date) => boolean;
}

/** Whether a contest of this type is told its live standings: roster, pick'em, survivor and bracket contests. */
function isLiveStandingsType(typeDefinition: ContestTypeDefinition): boolean {
  return isRosterContestType(typeDefinition)
    || typeDefinition.code === ContestType.PICK_EM
    || typeDefinition.code === ContestType.SURVIVOR
    || typeDefinition.code === ContestType.BRACKET;
}

/** Whether a contest is told its live standings, by its type. */
function isLiveStandingsContest(contest: Pick<Contest, 'typeDefinition'>): boolean {
  return isLiveStandingsType(contest.typeDefinition);
}

export class LiveStandings {
  private readonly template: EmailTemplateDefinitionOf<'CONTEST_STANDINGS'>;

  constructor(private readonly deps: LiveStandingsDeps) {
    this.template = deps.emailTemplateDefinitions.definitionOf('CONTEST_STANDINGS');
  }

  /**
   * The SPORT_EVENT_LIVE_STANDINGS job (#2849): one CONTEST_LIVE_STANDINGS job per live contest on
   * the event whose results were written, in one insert, each due a buffer after `now`, when a
   * moment the write made is due. It reads those contests' ids once and tells none itself.
   */
  async queueEventContests(sportEventId: string, now: Date): Promise<BackgroundJobAnswer> {
    const liveStandingsTypes = this.deps.contestTypeDefinitions.allDefinitions().filter(isLiveStandingsType).map((each) => each.code);
    const contestIds = await this.deps.contests.findLiveIdsOnEvent(sportEventId, liveStandingsTypes);
    if (contestIds.length === 0) return DISCARD_BACKGROUND_JOB;
    const runAt = new Date(now.getTime() + this.deps.readConfig().standingsBufferMinutes * 60_000);
    // One check per live contest on the event whose results were written (#2849).
    return new QueuesJobs(
      contestIds.map((contestId) => contestLiveStandingsJob(this.deps.jobs, contestId, runAt)),
      (queuedCount) => ({ changedCount: queuedCount, result: { contestCount: contestIds.length } }),
    );
  }

  /**
   * The CONTEST_LIVE_STANDINGS job (#2849): which standings emails of one live contest are due at
   * `now` and not told yet, each queued as a CONTEST_STANDINGS_MOMENT job of its own (#3069), so a
   * moment whose email fails retries alone and never holds back another. It tells none itself. A
   * contest no longer live, or with none due, leaves no row.
   */
  async tellContest(contestId: string, now: Date): Promise<BackgroundJobAnswer> {
    const contest = await this.deps.contests.findWithDrawById(contestId);
    if (contest?.status !== ContestStatus.ACTIVE || !isLiveStandingsContest(contest)) return DISCARD_BACKGROUND_JOB;
    try {
      const due = await this.dueOf(contest, now);
      if (due.length === 0) return DISCARD_BACKGROUND_JOB;
      const told = await this.deps.email.toldAbout('CONTEST_STANDINGS', due.map(({ about }) => about));
      const untold = due.filter((_standings, index) => !told[index]);
      if (untold.length === 0) return DISCARD_BACKGROUND_JOB;
      return new QueuesJobs(
        untold.map(({ about }) => contestStandingsMomentJob(this.deps.jobs, about)),
        (queuedCount) => ({ changedCount: queuedCount, result: { moments: untold.length } }),
      );
    } catch (error) {
      this.failed(contest, error);
      throw error;
    }
  }

  private failed(contest: ContestRow, error: unknown, about?: ContestStandingsAbout): void {
    this.deps.logger?.error({
      action: 'email.liveStandings.failed',
      data: { contestId: contest.id, leagueId: contest.leagueId, ...(about && { about: about.kind }), error: errorMessage(error) },
    }, 'Failed to queue live standings emails for a contest');
  }

  /**
   * The CONTEST_STANDINGS_MOMENT job (#3069): one standings email of one live contest, `about` the
   * moment its contest's check found due. The moment is worked out again as the job runs, so one no
   * longer due (past its hour, or the contest no longer live) leaves no row. A read or a send that
   * fails fails this job alone, and the runner tries it again: the moment stays due for its hour.
   */
  async tellMoment(about: ContestStandingsAbout, now: Date): Promise<BackgroundJobAnswer> {
    const contest = await this.deps.contests.findWithDrawById(about.contestId);
    if (contest?.status !== ContestStatus.ACTIVE || !isLiveStandingsContest(contest)) return DISCARD_BACKGROUND_JOB;
    try {
      const standings = (await this.dueOf(contest, now)).find((due) => sameStandingsAbout(due.about, about));
      if (standings === undefined || !(await this.queueStandings(standings))) return DISCARD_BACKGROUND_JOB;
      return { changedCount: 1 };
    } catch (error) {
      this.failed(contest, error, about);
      throw error;
    }
  }

  /** The standings emails of a live contest due at `now`, told or not. */
  private async dueOf(contest: ContestWithDraw, now: Date): Promise<DueStandings[]> {
    const contestEvents = await this.deps.sportEvents.findWithRoundCounts(contest.sportEventIds);
    const bufferMs = this.deps.readConfig().standingsBufferMinutes * 60_000;
    const lateBy = (at: Date): number => now.getTime() - (at.getTime() + bufferMs);
    const graceMs = this.template.graceMinutes * MINUTE_MS;
    const isDue = (at: Date): boolean => lateBy(at) >= 0 && lateBy(at) <= graceMs;
    // Still to tell: due now, or not yet due, rather than past its hour.
    const window: StandingsWindow = { isDue, isOpen: (at) => lateBy(at) <= graceMs };
    if (isRosterContestType(contest.typeDefinition)) {
      return [
        ...await this.dueRoundStandings(contest, contestEvents, isDue),
        ...await this.dueEventResults(contest, contestEvents, window),
      ];
    }
    return contest.contestType === ContestType.BRACKET
      ? this.dueBracketRound(contest, contestEvents, isDue)
      : this.dueWeekResults(contest, contestEvents, window);
  }

  /** E2: the last finished round of each stroke-play event under way, unless it is the event's last. */
  private async dueRoundStandings(
    contest: ContestWithDraw,
    contestEvents: SportEventWithRoundCount[],
    isDue: (at: Date) => boolean,
  ): Promise<DueStandings[]> {
    const due: DueStandings[] = [];
    for (const sportEvent of contestEvents) {
      if (sportEvent.status !== SportEventStatus.IN_PROGRESS || !this.deps.scoringFamilyDefinitions.definitionOf(sportEvent.scoringFamily).storesGolfRoundScores) continue;
      // With no rounds there is no telling the last round, and a one-round event has none to report between.
      if (sportEvent.roundCount < 2) continue;
      const finished = lastFinishedRound(await this.deps.eventField.roundProgress(sportEvent.id), holesPerRound(sportEvent));
      if (!finished || finished.roundNumber >= sportEvent.roundCount || !isDue(finished.finishedAt)) continue;
      const roundNumber = finished.roundNumber;
      const sportEventRoundId = await this.roundIdOf(sportEvent.id, roundNumber);
      due.push({
        contest,
        sportEvent,
        about: { kind: EmailSubjectKind.CONTEST_ROUND, contestId: contest.id, sportEventRoundId },
        board: (lastPositions) => this.rosterBoard(
          contest,
          sportEvent,
          { kind: StandingsMomentKind.ROUND, eventName: eventNameLabel(sportEvent), roundNumber },
          lastPositions,
        ),
      });
    }
    return due;
  }

  /**
   * E6: one email for the events of a season contest settled since its last standings email, while
   * other events remain to play. It goes once the latest of them is due, and is about that one.
   */
  private async dueEventResults(
    contest: ContestWithDraw,
    contestEvents: SportEventWithRoundCount[],
    window: StandingsWindow,
  ): Promise<DueStandings[]> {
    const settled = this.settledEvents(contest, contestEvents, await this.slotsSettledAt(contest));
    if (!settled) return [];
    const aboutOf = (sportEvent: SportEvent): EmailSubjectByTemplate['CONTEST_STANDINGS'] =>
      ({ kind: EmailSubjectKind.CONTEST_EVENT, contestId: contest.id, sportEventId: sportEvent.id });
    const covered = await this.untoldSince(settled.events.filter(({ at }) => window.isOpen(at)), ({ sportEvent }) => aboutOf(sportEvent));
    const latest = covered.at(-1);
    if (!latest || !window.isDue(latest.at)) return [];
    return [this.eventResults(contest, covered.map(({ sportEvent }) => sportEvent), latest.sportEvent, settled.next, aboutOf(latest.sportEvent))];
  }

  /**
   * The result email of a season contest's events `covered`, oldest first, after the last of which,
   * `latest`, the board stands; `next` is the event still to play.
   */
  private eventResults(
    contest: ContestWithDraw,
    covered: readonly SportEvent[],
    latest: SportEvent,
    next: SportEvent,
    about: EmailSubjectByTemplate['CONTEST_STANDINGS'],
  ): DueStandings {
    // Picks for the next event close at the contest's lock on it (#3078), not at its start: the
    // window every pick check reads. A window with no lock yet names no close.
    const picksCloseAt = contestEventWindow(contest, undefined, next, []).startDate;
    const moment: StandingsMoment = {
      kind: StandingsMomentKind.EVENT,
      eventNames: covered.map((sportEvent) => eventNameLabel(sportEvent)),
      nextEvent: {
        name: eventNameLabel(next),
        startsAt: next.startDate,
        ...(next.status === SportEventStatus.SCHEDULED && picksCloseAt !== null && { picksCloseAt }),
      },
    };
    return {
      contest,
      sportEvent: latest,
      about,
      board: (lastPositions) => this.rosterBoard(contest, latest, moment, lastPositions),
    };
  }

  /**
   * E3 (with E5): one email for the weeks of a pick'em or survivor contest settled since its last
   * standings email, in play order, while another week remains to play. It goes once the latest of
   * them is due, and is about that one. A week is a covered slot, settled when its standings froze.
   */
  private async dueWeekResults(
    contest: ContestWithDraw,
    contestEvents: SportEventWithRoundCount[],
    window: StandingsWindow,
  ): Promise<DueStandings[]> {
    const weeks = contestWeeksOf(contest, new Map(contestEvents.map((sportEvent) => [sportEvent.id, sportEvent])));
    const settledAt = await this.slotsSettledAt(contest);
    const isWeekSettled = (week: ContestWeek): boolean => settledAt.has(week.slot.contestSeasonSlotId);
    // A week whose play is over counts as played even with nothing settled, as one no entry submitted.
    const next = weeks.find((week) => !isWeekSettled(week) && !isSlotStatusSettled(week.slot.status));
    if (!next) return [];
    const aboutOf = (week: ContestWeek): EmailSubjectByTemplate['CONTEST_STANDINGS'] =>
      ({ kind: EmailSubjectKind.CONTEST_SLOT, contestId: contest.id, contestSeasonSlotId: week.slot.contestSeasonSlotId });
    const openWeeks = weeks.filter((week) => {
      const at = settledAt.get(week.slot.contestSeasonSlotId);
      return at !== undefined && window.isOpen(at);
    });
    const covered = await this.untoldSince(openWeeks, aboutOf);
    const latest = covered.at(-1);
    const latestAt = latest && settledAt.get(latest.slot.contestSeasonSlotId);
    // A week settled in the same sitting but not yet due holds the email back, so it can cover that week too.
    if (!latest || !latestAt || !window.isDue(latestAt)) return [];
    // Each game's picks lock at its kickoff, so the week's first kickoff is when its first picks lock.
    const nextWeek: StandingsNextWeek = { name: next.name, firstKickoffAt: next.startDate };
    return [{
      contest,
      sportEvent: latest.event,
      about: aboutOf(latest),
      board: (lastPositions, league) => {
        const picksUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
        return contest.contestType === ContestType.SURVIVOR
          ? this.survivorBoard(contest, covered, nextWeek, picksUrl, lastPositions)
          : this.pickEmBoard(contest, covered, nextWeek, picksUrl, lastPositions);
      },
    }];
  }

  /**
   * The moments of `open`, in order, that come after the latest one a standings email of the contest
   * already told: a later email covers every moment before it, so only those after it are news.
   */
  private async untoldSince<Moment>(
    open: readonly Moment[],
    aboutOf: (moment: Moment) => EmailSubjectByTemplate['CONTEST_STANDINGS'],
  ): Promise<Moment[]> {
    const told = await this.deps.email.toldAbout('CONTEST_STANDINGS', open.map(aboutOf));
    return open.slice(told.lastIndexOf(true) + 1);
  }

  /** E4: the last finished round of a bracket under way, unless it is the final. */
  private async dueBracketRound(
    contest: ContestWithDraw,
    contestEvents: SportEventWithRoundCount[],
    isDue: (at: Date) => boolean,
  ): Promise<DueStandings[]> {
    const sportEvent = contestEvents.at(0);
    if (sportEvent?.status !== SportEventStatus.IN_PROGRESS) return [];
    const matches = await this.deps.eventGames.eventShapes([sportEvent.id]);
    const roundNumber = lastFinishedMatchRound(matches);
    // A finished final ends the bracket, so it sends no round email.
    if (roundNumber === null || finalRoundsOfMatches(matches, sportEvent.roundCount).has(roundNumber)) return [];
    if (!isDue(await this.roundFinishedAt(sportEvent.id, roundNumber, matches))) return [];
    const sportEventRoundId = await this.roundIdOf(sportEvent.id, roundNumber);
    const roundName = roundLabels(matches);
    const nextStart = matches
      .flatMap((match) => (match.roundNumber === roundNumber + 1 && match.scheduledDate !== null ? [match.scheduledDate.getTime()] : []))
      .sort((left, right) => left - right)
      .at(0);
    const moment: StandingsMoment = {
      kind: StandingsMomentKind.BRACKET_ROUND,
      eventName: eventNameLabel(sportEvent),
      roundName: roundName(roundNumber),
      ...(nextStart !== undefined && { nextRound: { name: roundName(roundNumber + 1), startsAt: new Date(nextStart) } }),
    };
    return [{
      contest,
      sportEvent,
      about: { kind: EmailSubjectKind.CONTEST_ROUND, contestId: contest.id, sportEventRoundId },
      board: (lastPositions) => this.bracketBoard(contest, moment, lastPositions),
    }];
  }

  /**
   * When a finished round finished: when its last result went in. A round whose every match was
   * cancelled has no result, so it finished when the last of them was written off.
   */
  private async roundFinishedAt(sportEventId: string, roundNumber: number, matches: readonly SportEventRoundMatchStructure[]): Promise<Date> {
    const completedAt = await this.deps.eventGames.roundCompletedAt(sportEventId, roundNumber);
    if (completedAt !== null) return completedAt;
    return new Date(Math.max(...matches.filter((match) => match.roundNumber === roundNumber).map((match) => match.updatedAt.getTime())));
  }

  /**
   * The id of the event's round `roundNumber`, which a round's standings email is about. A finished
   * round is one of the event's Round rows, so a missing one is a broken event, failed for its contest.
   */
  private async roundIdOf(sportEventId: string, roundNumber: number): Promise<string> {
    const roundId = await this.deps.rounds.findIdByNumber(sportEventId, roundNumber);
    if (roundId === null) throw new Error(`Event ${sportEventId} has no round ${String(roundNumber)} to report standings after`);
    return roundId;
  }

  /** When each of the contest's covered slots settled: when the first of its standings froze. */
  private async slotsSettledAt(contest: ContestRow): Promise<Map<string, Date>> {
    const settledAt = new Map<string, Date>();
    for (const standing of await this.deps.slotStandings.findByContest(contest.id)) {
      const earlier = settledAt.get(standing.contestSeasonSlotId);
      if (!earlier || standing.settledAt < earlier) settledAt.set(standing.contestSeasonSlotId, standing.settledAt);
    }
    return settledAt;
  }

  /**
   * The settled events of a season contest, oldest settled first, with the next event still to play.
   * An event settles when the first of its covered slots' standings froze. None once no event
   * remains to play: the final results cover the last ones.
   */
  private settledEvents(
    contest: ContestWithCoverage,
    contestEvents: SportEventWithRoundCount[],
    slotSettledAt: ReadonlyMap<string, Date>,
  ): SettledEvents | null {
    if (contestEvents.length < 2) return null;
    const settledAt = new Map<string, Date>();
    for (const [contestSeasonSlotId, at] of slotSettledAt) {
      // Each event's standings are kept on a covered slot of it (#2016).
      const sportEventId = eventOfCoveredSlot(contest, contestSeasonSlotId);
      if (sportEventId === null) continue;
      const earlier = settledAt.get(sportEventId);
      if (!earlier || at < earlier) settledAt.set(sportEventId, at);
    }
    const next = contestEvents
      .filter((sportEvent) => !settledAt.has(sportEvent.id) && !isSportEventStatusFinished(sportEvent.status))
      .sort((left, right) => left.startDate.getTime() - right.startDate.getTime())
      .at(0);
    if (!next) return null;
    const events = contestEvents
      .flatMap((sportEvent) => {
        const at = settledAt.get(sportEvent.id);
        return at ? [{ sportEvent, at }] : [];
      })
      .sort((left, right) => left.at.getTime() - right.at.getTime());
    return { events, next };
  }

  /** A roster contest's board: its leaderboard as of the event, with cut news for a round. */
  private async rosterBoard(
    contest: ContestWithDraw,
    sportEvent: SportEvent,
    moment: StandingsMoment,
    lastPositions: ReadonlyMap<string, number>,
  ): Promise<StandingsBoard> {
    const leaderboard = await this.deps.leaderboards.leaderboardOf(contest, sportEvent.id);
    const format = PARTICIPANT_SCORING_DEFINITIONS[leaderboard.scoringDefinitionId].format;
    const resultEventId = moment.kind === StandingsMomentKind.EVENT ? sportEvent.id : null;
    const fieldRows = new Map(leaderboard.participants.map((row) => [row.entry.id, row]));
    return {
      momentFor: () => moment,
      rows: leaderboard.entries.map((row) => ({
        entryId: row.entryId,
        squadId: row.squadId,
        position: row.position,
        line: toLine(row, lastPositions, format, resultEventId),
      })),
      personal: (ownsSquad, entryUrlOf) => ({
        cut: moment.kind === StandingsMomentKind.ROUND
          ? cutNews(leaderboard.entries.filter((row) => ownsSquad(row.squadId)), fieldRows, moment.roundNumber, entryUrlOf)
          : [],
        out: [],
        champions: [],
      }),
    };
  }

  /** A pick'em contest's board: the season's points, with each shown week's winners and leaders. */
  private async pickEmBoard(
    contest: ContestWithDraw,
    shownWeeks: readonly ContestWeek[],
    nextWeek: StandingsNextWeek,
    picksUrl: string,
    lastPositions: ReadonlyMap<string, number>,
  ): Promise<StandingsBoard> {
    const leaderboard = await this.deps.leaderboards.pickEmLeaderboardOf(contest, new Set(shownWeeks.map((week) => week.slot.contestSeasonSlotId)));
    const weekNews = shownWeeks.map((shownWeek) => {
      const shownWeekId = shownWeek.slot.contestSeasonSlotId;
      const winnerIds = new Set(leaderboard.weeks.find((week) => week.contestSeasonSlotId === shownWeekId)?.winnerEntryIds);
      const weekRows = leaderboard.entries
        .flatMap((entry) => {
          const week = entry.weeks.find((candidate) => candidate.contestSeasonSlotId === shownWeekId);
          return week?.position == null ? [] : [{ entry, week, position: week.position }];
        })
        .sort((left, right) => left.position - right.position);
      return { name: shownWeek.name, winnerIds, weekRows, weekLeaders: weekRows.slice(0, leaderCount(weekRows, this.template)) };
    });
    return {
      momentFor: (ownsSquad, entryUrlOf) => ({
        kind: StandingsMomentKind.PICK_EM_WEEK,
        weeks: weekNews.map(({ name, winnerIds, weekRows, weekLeaders }) => ({
          name,
          winners: leaderboard.entries
            .filter((entry) => winnerIds.has(entry.entryId))
            .map((entry) => ({ entryName: entry.entryName, squadName: entry.squadName })),
          weekLeaders: weekLeaders.map(({ entry, week }) => ({
            place: week.displayPosition,
            entryName: entry.entryName,
            score: week.points === null ? null : String(week.points),
            movement: null,
            isYours: ownsSquad(entry.squadId),
            ...(ownsSquad(entry.squadId) && { entryUrl: entryUrlOf(entry.entryId) }),
          })),
          weekEntryCount: weekRows.length,
        })),
        nextWeek,
      }),
      rows: leaderboard.entries.map((entry) => ({
        entryId: entry.entryId,
        squadId: entry.squadId,
        position: entry.position,
        line: {
          place: entry.displayPosition,
          entryName: entry.entryName,
          score: entry.position === null ? null : String(entry.totalPoints),
          movement: movementOf(entry.entryId, entry.position, lastPositions),
          isYours: false,
        },
      })),
      personal: (ownsSquad) => ({
        cut: [],
        out: [],
        champions: [],
        // Every week is picked afresh: a reader with an entry has picks to make.
        ...(leaderboard.entries.some((entry) => ownsSquad(entry.squadId)) && { picksUrl }),
      }),
    };
  }

  /** A bracket contest's board: points, with each reader's champion picks and what their entries can still reach. */
  private async bracketBoard(
    contest: ContestWithDraw,
    moment: StandingsMoment,
    lastPositions: ReadonlyMap<string, number>,
  ): Promise<StandingsBoard> {
    const { leaderboard } = await this.deps.leaderboards.bracketStandingsOf(contest);
    return {
      momentFor: () => moment,
      rows: leaderboard.entries.map((entry) => ({
        entryId: entry.entryId,
        squadId: entry.squadId,
        position: entry.position,
        line: {
          place: entry.displayPosition,
          entryName: entry.entryName,
          score: String(entry.points),
          movement: movementOf(entry.entryId, entry.position, lastPositions),
          isYours: false,
        },
      })),
      personal: (ownsSquad, entryUrlOf) => ({
        cut: [],
        out: [],
        champions: leaderboard.entries
          .filter((entry) => ownsSquad(entry.squadId))
          .flatMap(({ champion, entryId, entryName, maxPossiblePoints }) => (champion
            ? [{
              entryName,
              entryUrl: entryUrlOf(entryId),
              team: champion.name,
              alive: champion.outcome !== PickOutcome.BUSTED,
              maxPossiblePoints,
            }]
            : [])),
      }),
    };
  }

  /**
   * A survivor contest's board: entries still in first, then weeks survived, and the reader's entries
   * out in a shown week. The count still in is after the last shown week.
   */
  private async survivorBoard(
    contest: ContestWithDraw,
    shownWeeks: readonly ContestWeek[],
    nextWeek: StandingsNextWeek,
    picksUrl: string,
    lastPositions: ReadonlyMap<string, number>,
  ): Promise<StandingsBoard> {
    const shownWeekNames = new Map(shownWeeks.map((week) => [week.slot.contestSeasonSlotId, week.name]));
    const leaderboard = await this.deps.leaderboards.survivorLeaderboardOf(contest, new Set(shownWeekNames.keys()));
    const lastShownWeekId = shownWeeks.at(-1)?.slot.contestSeasonSlotId;
    const boardWeek = leaderboard.weeks.find((week) => week.contestSeasonSlotId === lastShownWeekId);
    const outInShownWeek = new Map<string, Omit<StandingsElimination, 'entryUrl'>>();
    for (const entry of leaderboard.entries) {
      const outWeekId = entry.eliminatedInSlotId ?? undefined;
      const weekName = outWeekId === undefined ? undefined : shownWeekNames.get(outWeekId);
      if (weekName === undefined) continue;
      outInShownWeek.set(entry.entryId, {
        entryName: entry.entryName,
        team: entry.weeks.find((candidate) => candidate.contestSeasonSlotId === outWeekId)?.team ?? null,
        weekName,
      });
    }
    return {
      momentFor: () => ({
        kind: StandingsMomentKind.SURVIVOR_WEEK,
        weekNames: shownWeeks.map((week) => week.name),
        stillIn: boardWeek?.aliveCount ?? leaderboard.entries.filter((entry) => entry.alive).length,
        nextWeek,
      }),
      rows: leaderboard.entries.map((entry) => ({
        entryId: entry.entryId,
        squadId: entry.squadId,
        position: entry.position,
        line: {
          place: entry.displayPosition,
          entryName: entry.entryName,
          score: String(entry.weeksSurvived),
          movement: movementOf(entry.entryId, entry.position, lastPositions),
          isYours: false,
          isOut: !entry.alive,
        },
      })),
      personal: (ownsSquad, entryUrlOf) => {
        const yours = leaderboard.entries.filter((entry) => ownsSquad(entry.squadId));
        return {
          cut: [],
          champions: [],
          out: yours.flatMap((entry) => {
            const out = outInShownWeek.get(entry.entryId);
            return out ? [{ ...out, entryUrl: entryUrlOf(entry.entryId) }] : [];
          }),
          // Only an entry still in picks next week.
          ...(yours.some((entry) => entry.alive) && { picksUrl }),
        };
      },
    };
  }

  /** Queues one due standings email to each reader, unless it went already; whether it queued them. */
  private async queueStandings(due: DueStandings): Promise<boolean> {
    const { contest, sportEvent } = due;
    const [told] = await this.deps.email.toldAbout('CONTEST_STANDINGS', [due.about]);
    if (told) return false;
    const league = await this.deps.leagues.findById(contest.leagueId);
    if (!league) return false;
    const event = buildEmailEventHeader(this.deps.appBaseUrl, sportEvent, sportEvent.sportLeagueName);
    const board = await due.board(await this.deps.positions.findByContest(contest.id), league);
    const { rows } = board;
    const leaders = leaderCount(rows, this.template);
    const recipients = await this.recipients(league, rows);
    const leaderboardUrl = buildContestUrl(this.deps.appBaseUrl, league.leagueCode, contest.id);
    const entryUrlOf = (entryId: string): string => buildEntryUrl(this.deps.appBaseUrl, league.leagueCode, contest.id, entryId);

    try {
      await this.deps.email.sendMany('CONTEST_STANDINGS', recipients.map(({ user, squadIds }) => {
        const ownsSquad = (squadId: string): boolean => squadIds.has(squadId);
        const lines = rows.map((row): StandingsLine => (ownsSquad(row.squadId)
          ? { ...row.line, isYours: true, entryUrl: entryUrlOf(row.entryId) }
          : { ...row.line, isYours: false }));
        return {
          to: emailRecipientOf(user),
          about: due.about,
          league: { id: league.id, name: league.name, leagueCode: league.leagueCode, plan: league.plan },
          data: {
            userName: formatPersonName(user),
            leagueName: league.name,
            contestName: contest.name,
            event,
            moment: board.momentFor(ownsSquad, entryUrlOf),
            top: lines.slice(0, leaders),
            yours: lines.slice(leaders).filter((line) => line.isYours),
            entryCount: lines.length,
            leaderboardUrl,
            ...board.personal(ownsSquad, entryUrlOf),
          },
        };
      }));
    } catch (error) {
      this.deps.logger?.error({
        action: 'email.liveStandings.sendFailed',
        data: { contestId: contest.id, leagueId: league.id, recipients: recipients.length, error: errorMessage(error) },
      }, 'Failed to queue the live standings emails');
      // Nothing was recorded, so the job's next try sends it again, measured from the last baseline.
      throw error;
    }
    // After the emails: the places they showed are the next email's baseline.
    await this.deps.positions.record(rows.map((row) => ({ contestEntryId: row.entryId, position: row.position })));
    this.deps.logger?.info({
      action: 'email.liveStandings.queued',
      data: { contestId: contest.id, leagueId: league.id, sportEventId: sportEvent.id, about: due.about.kind, recipients: recipients.length },
    }, 'Live standings email queued for each recipient');
    return true;
  }

  /** The league's active commissioners and the active members who own an entry on the board, each once. */
  private async recipients(league: League, rows: readonly StandingsBoardRow[]): Promise<Array<{ user: User; squadIds: Set<string> }>> {
    const owners = await this.deps.squadMemberships.findBySquads([...new Set(rows.map((row) => row.squadId))]);
    const squadsByOwner = new Map<string, Set<string>>();
    for (const owner of owners) {
      squadsByOwner.set(owner.userId, (squadsByOwner.get(owner.userId) ?? new Set<string>()).add(owner.squadId));
    }
    return (await this.deps.users.findActiveCommissionersAnd(league.id, [...squadsByOwner.keys()]))
      .map((user) => ({ user, squadIds: squadsByOwner.get(user.id) ?? new Set<string>() }));
  }
}

/** How many entries a standings or results email lists: its leaders shown, and any tied with the last of them. */
export function leaderCount(
  entries: ReadonlyArray<{ position: number | null }>,
  { leadersShown }: EmailTemplateDefinitionOf<'CONTEST_STANDINGS' | 'CONTEST_RESULTS'>,
): number {
  const last = entries.at(leadersShown - 1);
  if (last?.position == null) return Math.min(leadersShown, entries.length);
  // The entries after the last one shown that are tied with it, up to the first that is not.
  const untied = entries.slice(leadersShown).findIndex((entry) => entry.position !== last.position);
  return untied === -1 ? entries.length : leadersShown + untied;
}

function toLine(
  row: ContestLeaderboardEntryRow,
  lastPositions: ReadonlyMap<string, number>,
  format: (value: number) => string,
  resultEventId: string | null,
): StandingsLine {
  const result = resultEventId === null ? undefined : row.events.find((event) => event.sportEventId === resultEventId);
  return {
    place: row.displayPosition,
    entryName: row.entryName,
    score: row.score === null ? null : format(row.score),
    movement: movementOf(row.entryId, row.position, lastPositions),
    isYours: false,
    ...(result && { eventResult: { place: result.displayPosition, score: result.score === null ? null : format(result.score) } }),
  };
}

/** Places gained since the last standings email; null with no place then or now. */
function movementOf(entryId: string, position: number | null, lastPositions: ReadonlyMap<string, number>): number | null {
  const last = lastPositions.get(entryId);
  return last === undefined || position === null ? null : last - position;
}

/** The reader's picks cut in `roundNumber`, by entry. */
function cutNews(
  entries: readonly ContestLeaderboardEntryRow[],
  fieldRows: ReadonlyMap<string, ContestLeaderboardModel['participants'][number]>,
  roundNumber: number,
  entryUrlOf: (entryId: string) => string,
): StandingsCutNews[] {
  return entries.flatMap((row) => {
    const names = row.picks.flatMap((pick) => {
      const fieldRow = fieldRows.get(pick.sportEventParticipantId);
      // Cut in this round (#2008): out of the event on its standing, with this round its last played.
      const lastRound = fieldRow ? latestParticipantRound(scoredRoundsOf(fieldRow), (round) => round) : null;
      return fieldRow && fieldRow.standing?.status === ParticipantStandingStatus.ELIMINATED && lastRound?.roundNumber === roundNumber
        ? [fieldRow.participant.name]
        : [];
    });
    return names.length > 0 ? [{ entryName: row.entryName, entryUrl: entryUrlOf(row.entryId), names }] : [];
  });
}

