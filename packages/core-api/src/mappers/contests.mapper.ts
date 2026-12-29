/**
 * Contest mappers — convert internal domain/Prisma objects to DTOs.
 */
import type {
  ContestDto,
  ContestProgressDto,
  ContestEntryReminderOfferDto,
  ContestCoveredSlotDto,
  ContestSportEventDto,
  ContestResponse,
  ContestListResponse,
  ContestEntryDetailDto,
  ContestEntrySummaryDto,
  ContestEntryParticipantDetailDto,
  ContestEntryListResponse,
  ContestEntryDetailResponse,
  ContestEntryResponse,
  ContestLeaderboardEventDto,
  ContestStatusResponse,
  MyContestEntriesResponse,
} from '@poolmaster/shared/dto';
import type { EventWeekName,
  ParticipantType,
  Sport,
  Contest,
  ContestCoveredSlot,
  ContestEntry,
  ContestStatus,
  ParticipantScoringDefinitionId,
  ContestType,
  LineupValue,
  ScoringFamily,
  SportEventStatus } from '@poolmaster/shared/domain';
import type { ContestEntrySummaryRow, SportEventParticipantView } from '@poolmaster/shared/db';
import {
  contestFormatForContestType,
  contestHasEntryRoom,
  entrySlotOfCoveredSlot,
  formatParticipantScore,
  membersPick,
  picksPlayers,
} from '@poolmaster/shared/domain';
import {
  type ContestLeaderboardCountingRule,
  type ParticipantScore,
} from '../modules/contests/contest-leaderboard-calculator';
import type { EntryReminderOffer } from '../modules/notifications/entry-reminder-sends';
import type { ContestStatusCheck } from '../modules/contests/contest-status-check';
import type { ContestTimes, MyLeagueEntries } from '../modules/contests/service';

interface ContestRow {
  id: string;
  leagueId: string;
  sportEventIds: string[];
  coveredSlots: ContestCoveredSlot[];
  championshipYear: number;
  name: string;
  status: ContestStatus;
  contestType: ContestType;
  sport: Contest['sport'];
  sportUrlSegment: string;
  endsAt?: Date | null;
  drawnAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ContestEntryRow {
  id: string;
  contestId: string;
  squadId: string;
  entryNumber: number;
  name: string;
  /** The entry's status per slot row, already in the contest's slot order. */
  slots: ContestEntry['slots'];
  /** A roster contest's tiebreaker, from its one slot row; null otherwise. */
  tiebreakerValue: number | null;
  picksCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ContestEntryParticipantRow {
  pickId: string;
  sportEventParticipantId: string;
  sportEventId: string;
  participantId: string;
  participantName: string;
  pickedAt: Date;
  /** Its tier in a tiered contest's set; null in any other contest, or with no tier (#3140). */
  tierNumber: number | null;
  /** Its price in a budget contest's set; null in any other contest, or with no price (#3140). */
  price: number | null;
}

/** A budget entry's spend in one event (#3140). */
export interface ContestEntrySpendRow {
  sportEventId: string;
  spent: number;
  salaryCap: number | null;
}

/** One pick, with whether it counts and the score it joins to. */
export interface ScoredContestEntryPickRow {
  pickId: string;
  sportEventParticipantId: string;
  pickedAt: Date;
  isCounting: boolean;
  isDropped: boolean;
  participant: ParticipantScore;
}

/** One entry's standing. `score` is its total under the contest's scoring definition. */
export interface ContestEntryStandingRow {
  entryId: string;
  entryName: string;
  entryNumber: number;
  squadId: string;
  score: number | null;
  /** The entry's tiebreaker guess for the event (#368); null when it gave none. */
  tiebreakerValue: number | null;
  position: number | null;
  displayPosition: string | null;
  scoredPickCount: number;
  picks: ScoredContestEntryPickRow[];
}

/** An entry's result in one event of its contest (#713). */
export interface ContestEntryEventResultRow {
  sportEventId: string;
  score: number | null;
  position: number | null;
  displayPosition: string | null;
}

/**
 * A leaderboard entry: its contest total and rank (`score`, `position`), its result in each
 * event, and its picks in the shown event with that event's counting.
 */
export interface ContestLeaderboardEntryRow extends ContestEntryStandingRow {
  squadName: string;
  events: ContestEntryEventResultRow[];
  /**
   * The Season teams the entry holds that have no row in the shown event's field (#2971): they
   * score nothing there, and are out once that field is known to be whole (`isOutWithNoFieldRow`).
   */
  picksOutsideField: Array<{ pickId: string; participantId: string; participantName: string; pickedAt: Date; isAlive: boolean }>;
}

export type ContestLeaderboardEventRow = Pick<ContestSportEventRow, 'id' | 'name' | 'weekName' | 'startDate' | 'status'> & { isRevealed: boolean };

/** One of a contest's events as every leaderboard lists it. */
export function toContestLeaderboardEvent({ id, name, weekName, startDate, status, isRevealed }: ContestLeaderboardEventRow): ContestLeaderboardEventDto {
  return { sportEventId: id, name, weekName, startDate: startDate.toISOString(), status, isRevealed };
}

export interface ContestLeaderboardModel {
  contestId: string;
  contestStatus: ContestStatus;
  /** Every event the contest covers, in play order, with whether its picks are revealed (#4095). */
  events: ContestLeaderboardEventRow[];
  /** The event whose field and picks are shown. */
  sportEventId: string;
  sport: Sport;
  /**
   * The shown event's sport league's participant type and scoring family (#2001). The family
   * names the pick detail its picks carry.
   */
  participantType: ParticipantType;
  scoringFamily: ScoringFamily;
  scoringDefinitionId: ParticipantScoringDefinitionId;
  countingRule: ContestLeaderboardCountingRule;
  /** Whether the contest scores an upset bonus: a knockout contest with its bonus on (#1748). */
  upsetBonus: boolean;
  /** What an unplayed golf round adds to par, the contest's setting; null when not golf's to-par total. */
  unplayedRoundToPar: number | null;
  /** The round the shown event's field is on; null before one is scored, or with no rounds. */
  currentRound: { roundNumber: number; isComplete: boolean } | null;
  /** The shown event's field rows, published as the event's own canonical DTO. */
  participants: SportEventParticipantView[];
  entries: ContestLeaderboardEntryRow[];
  /**
   * Live before the first score (#1768, #2632): every entry holds 1st together, its total the
   * level score. A final board with nothing scored keeps its entries unplaced instead.
   */
  standsLevel: boolean;
  asOf: Date | null;
}

/** What a contest read shows of each of its events. */
export interface ContestSportEventRow {
  id: string;
  /** Its shown name (#2314, `eventNameOf`): its stored name, or a week event's parts. */
  name: string | null;
  weekName: EventWeekName | null;
  startDate: Date;
  endDate?: Date;
  status: SportEventStatus;
  /** Its sport league's participant type and scoring family (#2001). */
  participantType: ParticipantType;
  scoringFamily: ScoringFamily;
}

function toContestSportEventDto(
  event: ContestSportEventRow,
  tierSetSeasonSlots?: ReadonlyMap<string, string>,
): ContestSportEventDto {
  return {
    ...(tierSetSeasonSlots === undefined ? {} : { tierSetSeasonSlotId: tierSetSeasonSlots.get(event.id) ?? null }),
    sportEventId: event.id,
    name: event.name,
    weekName: event.weekName,
    startDate: event.startDate.toISOString(),
    endDate: event.endDate?.toISOString() ?? null,
    status: event.status,
    participantType: event.participantType,
    scoringFamily: event.scoringFamily,
  };
}

/** One covered slot's pick window as the single-contest read shows it (#2016). */
export interface SlotPickWindowRow { closesAt: Date | null; isOpen: boolean; isRevealed: boolean }

function toContestCoveredSlotDto(contest: Pick<ContestRow, 'contestType' | 'coveredSlots'>, slot: ContestCoveredSlot, pickWindow: SlotPickWindowRow | undefined): ContestCoveredSlotDto {
  return {
    contestSeasonSlotId: slot.contestSeasonSlotId,
    seasonSlotId: slot.seasonSlotId,
    slotDefinitionId: slot.slotDefinitionId,
    key: slot.key,
    name: slot.name,
    slotKind: slot.slotKind,
    weekNumber: slot.weekNumber,
    status: slot.status,
    startsAt: slot.startsAt?.toISOString() ?? null,
    endsAt: slot.endsAt?.toISOString() ?? null,
    sportEventId: slot.sportEventId,
    // A covered slot always has its entry slot: itself, or the contest's first.
    entrySlotId: entrySlotOfCoveredSlot(contest, slot.contestSeasonSlotId) ?? slot.contestSeasonSlotId,
    competitionCode: slot.competitionCode,
    ...(pickWindow === undefined ? {} : {
      closesAt: pickWindow.closesAt?.toISOString() ?? null,
      isOpen: pickWindow.isOpen,
      isRevealed: pickWindow.isRevealed,
    }),
  };
}

/** A contest with its events in the order their covered slots are played, read from `eventsById` (#713). */
export function toContestDto(
  contest: ContestRow,
  eventsById: ReadonlyMap<string, ContestSportEventRow>,
  opts: { entriesPerContest: number | null; currentSlotId: string | null; openPickSlotId?: string | null; times: ContestTimes | null; entryCount?: number; allEntryCount?: number; entriesOpen?: boolean; canEnter?: boolean; canWithdraw?: boolean; canManage?: boolean; entryReminder?: EntryReminderOffer | null; progress?: ContestProgressDto | null; detail?: ContestEntryFactsRow; tierSetSeasonSlots?: ReadonlyMap<string, string> },
): ContestDto {
  return {
    id: contest.id,
    name: contest.name,
    status: contest.status,
    contestFormat: contestFormatForContestType(contest.contestType),
    contestType: contest.contestType,
    membersPick: membersPick(contest.contestType),
    picksPlayers: picksPlayers(contest.contestType),
    leagueId: contest.leagueId,
    championshipYear: contest.championshipYear,
    sportEvents: contest.sportEventIds.flatMap((sportEventId) => {
      const event = eventsById.get(sportEventId);
      return event ? [toContestSportEventDto(event, opts.tierSetSeasonSlots)] : [];
    }),
    coveredSlots: contest.coveredSlots.map((slot) => toContestCoveredSlotDto(contest, slot, opts.detail?.pickWindows?.get(slot.contestSeasonSlotId))),
    currentSlotId: opts.currentSlotId,
    ...(opts.openPickSlotId === undefined ? {} : { openPickSlotId: opts.openPickSlotId }),
    sport: contest.sport,
    sportUrlSegment: contest.sportUrlSegment,
    ...(opts.entryCount === undefined ? {} : { entryCount: opts.entryCount }),
    // The cap rule the entry create applies (#3133): screens read this, never a count.
    ...(opts.allEntryCount === undefined ? {} : { isFull: !contestHasEntryRoom(opts.allEntryCount, opts.entriesPerContest) }),
    myEntryIds: opts.detail?.myEntryIds,
    ...(opts.entriesOpen === undefined ? {} : { entriesOpen: opts.entriesOpen }),
    ...(opts.canEnter === undefined ? {} : { canEnter: opts.canEnter }),
    ...(opts.canWithdraw === undefined ? {} : { canWithdraw: opts.canWithdraw }),
    ...(opts.canManage === undefined ? {} : { canManage: opts.canManage }),
    ...(opts.entryReminder === undefined ? {} : { entryReminder: opts.entryReminder && toContestEntryReminderOfferDto(opts.entryReminder) }),
    ...(opts.detail?.isPickingOver === undefined ? {} : { isPickingOver: opts.detail.isPickingOver }),
    ...(opts.progress === undefined ? {} : { progress: opts.progress }),
    entriesPerContest: opts.entriesPerContest,
    locksAt: opts.times?.locksAt?.toISOString() ?? null,
    startsAt: opts.times?.startsAt?.toISOString() ?? null,
    endsAt: contest.endsAt?.toISOString() ?? null,
    drawnAt: contest.drawnAt?.toISOString() ?? null,
    createdAt: contest.createdAt.toISOString(),
    updatedAt: contest.updatedAt.toISOString(),
  };
}

/** Whether the viewer may send the contest's entry reminder now (#4109). */
function toContestEntryReminderOfferDto({ block, availableAgainAt }: EntryReminderOffer): ContestEntryReminderOfferDto {
  return { block, availableAgainAt: availableAgainAt?.toISOString() ?? null };
}

/** The contest status check as the API answers it (#4095). */
export function toContestStatusResponse(check: ContestStatusCheck): ContestStatusResponse {
  return {
    contestStatus: {
      contestId: check.contestId,
      status: check.status,
      locksAt: check.locksAt?.toISOString() ?? null,
      startsAt: check.startsAt?.toISOString() ?? null,
      drawnAt: check.drawnAt?.toISOString() ?? null,
      updatedAt: check.updatedAt.toISOString(),
      answeredAt: check.answeredAt.toISOString(),
      checkAgainAt: check.checkAgainAt?.toISOString() ?? null,
    },
  };
}

/**
 * What the single-contest read adds (#1197): the viewer's entry ids, the Season slot whose set each event's picks come from (#2044), by event id, and each
 * covered slot's pick window with whether picking is over (#2016).
 */
export interface ContestEntryFactsRow {
  myEntryIds: string[];
  tierSetSeasonSlots?: ReadonlyMap<string, string>;
  /** Each covered slot's pick window, by `contestSeasonSlotId` (#2016). */
  pickWindows?: ReadonlyMap<string, SlotPickWindowRow>;
  /** Whether the contest takes no more picks on any slot (#2016). */
  isPickingOver?: boolean;
}

/** One contest; the single-contest read passes the viewer's entry ids (#1197), the writes do not. */
export function toContestResponse(
  contest: ContestRow,
  eventsById: ReadonlyMap<string, ContestSportEventRow>,
  counts: { entriesPerContest: number | null; allEntryCount?: number; currentSlotId: string | null; openPickSlotId?: string | null; times: ContestTimes | null; entriesOpen?: boolean; canEnter?: boolean; canWithdraw?: boolean; canManage?: boolean; entryReminder?: EntryReminderOffer | null },
  detail?: ContestEntryFactsRow,
): ContestResponse {
  return { contest: toContestDto(contest, eventsById, { ...counts, detail, tierSetSeasonSlots: detail?.tierSetSeasonSlots }) };
}

/**
 * Each listed contest with its submitted and total entry counts (#1781), its entry cap (#987), its
 * events' names and starts (#577), and a live contest's progress (#1782).
 */
export function toContestListResponse(
  contests: ContestRow[],
  counts: {
    allEntryCounts: ReadonlyMap<string, number>;
    entryCaps: ReadonlyMap<string, number | null>;
    entryCounts: ReadonlyMap<string, number>;
    progress: ReadonlyMap<string, ContestProgressDto>;
    currentSlotIds: ReadonlyMap<string, string>;
    /** Each live weekly contest's slot taking picks now (`findOpenPickSlots`), by contest id. */
    openPickSlotIds: ReadonlyMap<string, string>;
    /** Each contest's lock and first start (`findContestTimes`), by contest id. */
    times: ReadonlyMap<string, ContestTimes>;
    /** Whether the viewer can start an entry in each contest now (#2633), by contest id. */
    canEnter: ReadonlyMap<string, boolean>;
    /** The ids of the contests taking entries now (#2881, `filterEntriesOpen`). */
    entriesOpen: ReadonlySet<string>;
  },
  eventsById: ReadonlyMap<string, ContestSportEventRow>,
): ContestListResponse {
  return {
    contests: contests.map((c) => toContestDto(c, eventsById, {
      entryCount: counts.entryCounts.get(c.id),
      allEntryCount: counts.allEntryCounts.get(c.id),
      canEnter: counts.canEnter.get(c.id) ?? false,
      entriesOpen: counts.entriesOpen.has(c.id),
      entriesPerContest: counts.entryCaps.get(c.id) ?? null,
      progress: counts.progress.get(c.id) ?? null,
      currentSlotId: counts.currentSlotIds.get(c.id) ?? null,
      openPickSlotId: counts.openPickSlotIds.get(c.id) ?? null,
      times: counts.times.get(c.id) ?? null,
    })),
  };
}

/** A contest's entry list as the service answers it: its rows, and the two numbers beside them (#4108). */
export interface ContestEntryListView {
  entries: readonly ContestEntrySummaryRow[];
  /** The teams that have entered, each once, worked out from the rows. */
  enteredTeamCount: number;
  /** The league's active teams. */
  leagueTeamCount: number;
}

/**
 * An entry as a list row: its id and name and the team that made it.
 * Don't use for: one entry whole. Use `toContestEntryDetail`, which calls this.
 */
function toContestEntrySummary(entry: ContestEntrySummaryRow): ContestEntrySummaryDto {
  return {
    id: entry.id,
    name: entry.name,
    squad: { id: entry.squadId, name: entry.squadName },
  };
}

/**
 * One entry whole: its list row, and its slots, tiebreaker, pick count and its lineup as the
 * viewer may see it (`lineup` holds only the picks shown; none of them is an empty lineup), and
 * which slots' picks the viewer may still change (`editableEntrySlots`) and which slot its page
 * opens on (`entryPageSlot`).
 * Don't use for: a list of entries. Use `toContestEntryListResponse`.
 */
export function toContestEntryDetail(
  entry: ContestEntryRow & { squadName: string },
  lineup: { lineupValue: LineupValue | null; participants: readonly ContestEntryParticipantRow[]; spends: readonly ContestEntrySpendRow[] },
  { editableSlotIds, shownSlotId }: { editableSlotIds: ReadonlySet<string>; shownSlotId: string | null },
): ContestEntryDetailDto {
  return {
    ...toContestEntrySummary(entry),
    contestId: entry.contestId,
    slots: entry.slots.map((slot) => ({
      contestSeasonSlotId: slot.contestSeasonSlotId,
      status: slot.status,
      canEdit: editableSlotIds.has(slot.contestSeasonSlotId),
    })),
    shownSlotId,
    tiebreakerValue: entry.tiebreakerValue,
    picksCount: entry.picksCount,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
    lineupValue: lineup.lineupValue,
    participants: lineup.participants.map(toContestEntryParticipantDetailDto),
    spends: lineup.spends.map((spend) => ({ sportEventId: spend.sportEventId, spent: spend.spent, salaryCap: spend.salaryCap })),
  };
}

export function toContestEntryResponse(contestId: string, entry: ContestEntryDetailDto): ContestEntryResponse {
  return { contestId, entry };
}

export function toContestEntryParticipantDetailDto(
  participant: ContestEntryParticipantRow,
): ContestEntryParticipantDetailDto {
  return {
    pickId: participant.pickId,
    sportEventParticipantId: participant.sportEventParticipantId,
    sportEventId: participant.sportEventId,
    participantId: participant.participantId,
    participantName: participant.participantName,
    pickedAt: participant.pickedAt.toISOString(),
    tierNumber: participant.tierNumber,
    price: participant.price,
  };
}

export function toContestEntryDetailResponse(
  contestId: string,
  entry: ContestEntryDetailDto,
): ContestEntryDetailResponse {
  return { contestId, entry };
}

export function toContestEntryListResponse({ entries, enteredTeamCount, leagueTeamCount }: ContestEntryListView): ContestEntryListResponse {
  return { entries: entries.map(toContestEntrySummary), enteredTeamCount, leagueTeamCount };
}

/** The viewer's own squad's entries across a league's current contests (#1197). */
export function toMyContestEntriesResponse(mine: MyLeagueEntries): MyContestEntriesResponse {
  return { contests: mine.contests.map((contest) => ({ contestId: contest.contestId, entries: contest.entries.map(({ entry, place }) => ({ entry: { id: entry.id, name: entry.name, slots: entry.slots.map((slot) => ({ contestSeasonSlotId: slot.contestSeasonSlotId, status: slot.status })) }, place })), bestPlace: contest.bestPlace })) };
}

/** A score as the scoring definition shows it (#2122), null while unscored: the text a client shows as given. */
export function scoreText(definitionId: ParticipantScoringDefinitionId, score: number | null): string | null {
  return score === null ? null : formatParticipantScore(definitionId, score);
}
