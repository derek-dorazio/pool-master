/**
 * Contest mappers — convert internal domain/Prisma objects to DTOs.
 */
import type {
  ContestDetailDto,
  ContestEntryReminderOfferDto,
  ContestSummaryDto,
  ContestCoveredSlotDto,
  ContestSportEventDto,
  ContestResponse,
  ContestListResponse,
  LeagueHomeContestsResponse,
  ContestEntryDetailDto,
  ContestEntrySummaryDto,
  ContestEntryParticipantDetailDto,
  ContestEntryListResponse,
  ContestEntryDetailResponse,
  ContestEntryResponse,
  ContestLeaderboardEventDto,
  ContestStatusResponse,
  MyContestEntryListResponse,
} from '@poolmaster/shared/dto';
import type {
  SlotPicksRefusal, EventWeekName,
  ParticipantType,
  Sport,
  Contest,
  ContestCoveredSlot,
  ContestEntry,
  ContestStatus,
  ParticipantScoringDefinitionId,
  ContestType,
  ContestTypeDefinition,
  KnockoutStanding,
  LineupValue,
  PodiumPlace,
  ScoringFamily,
  SportEventStatus } from '@poolmaster/shared/domain';
import type { ContestEntrySummaryRow, SportEventParticipantView } from '@poolmaster/shared/db';
import {
  slotsPlayed,
  entrySlotOfCoveredSlot,
  formatParticipantScore,
  contestHistoryYear,
} from '@poolmaster/shared/domain';
import {
  type ContestLeaderboardCountingRule,
  type ParticipantScore,
} from '../modules/contests/contest-leaderboard-calculator';
import { toCheckTimes } from './contest-board.mapper';
import type { EntryReminderOffer } from '../modules/notifications/entry-reminder-sends';
import type { ContestStatusCheck } from '../modules/contests/contest-status-check';
import type { ContestDetail, CurrentContest, CurrentContestListView, LeagueHomeContestsView, MyLeagueEntryList } from '../modules/contests/service';

interface ContestRow {
  id: string;
  leagueId: string;
  sportEventIds: string[];
  coveredSlots: ContestCoveredSlot[];
  championshipYear: number;
  name: string;
  status: ContestStatus;
  contestType: ContestType;
  typeDefinition: ContestTypeDefinition;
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

/** An entry's picks in one event, and what a budget entry spent there (#3140). */
export interface ContestEntryLineupRow {
  sportEventId: string;
  picks: readonly ContestEntryParticipantRow[];
  spend: { spent: number; salaryCap: number | null } | null;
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
  /** Its place on the final board's podium (`contestPodiumPlace`). */
  podiumPlace: PodiumPlace | null;
  squadName: string;
  events: ContestEntryEventResultRow[];
  /**
   * The Season teams the entry holds that have no row in the shown event's field (#2971): they
   * score nothing there, and are out once that field is known to be whole (`knockoutStandingWithNoFieldRow`).
   */
  picksOutsideField: Array<{ pickId: string; participantId: string; participantName: string; pickedAt: Date; standing: KnockoutStanding }>;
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
  /** The covered slot an entry's row opens on: the first of the shown event (`firstCoveredSlotOfEvent`). */
  contestSeasonSlotId: string;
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
  tierSetSeasonSlots: ReadonlyMap<string, string>,
): ContestSportEventDto {
  return {
    tierSetSeasonSlotId: tierSetSeasonSlots.get(event.id) ?? null,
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

function toContestCoveredSlotDto(contest: Pick<ContestRow, 'typeDefinition' | 'coveredSlots'>, slot: ContestCoveredSlot, pickWindow: SlotPickWindowRow): ContestCoveredSlotDto {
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
    closesAt: pickWindow.closesAt?.toISOString() ?? null,
    isOpen: pickWindow.isOpen,
    isRevealed: pickWindow.isRevealed,
  };
}

/**
 * A contest as a list row (`ContestSummaryDto`): its own columns, its sport, when it closes and
 * starts, whether it takes entries now, and whether it can be opened or deleted.
 * Don't use for: one contest whole. Use `toContestDetail`, which calls this.
 */
function toContestSummary({ contest, locksAt, startsAt, eventName, entriesOpen, canOpen, canDelete }: CurrentContest): ContestSummaryDto {
  return {
    id: contest.id,
    name: contest.name,
    status: contest.status,
    contestFormat: contest.typeDefinition.contestFormat,
    contestType: contest.contestType,
    board: contest.typeDefinition.board,
    leagueId: contest.leagueId,
    championshipYear: contest.championshipYear,
    membersPick: contest.typeDefinition.membersPick,
    drawnAt: contest.drawnAt?.toISOString() ?? null,
    sport: contest.sport,
    sportUrlSegment: contest.sportUrlSegment,
    locksAt: locksAt?.toISOString() ?? null,
    startsAt: startsAt?.toISOString() ?? null,
    eventName,
    entriesOpen,
    canOpen,
    canDelete,
  };
}

/**
 * One contest whole (`ContestDetailDto`): its list row, and its events in the order their covered
 * slots are played (#713), each covered slot with its pick window, its entry cap, and what the
 * viewer may do in it. `entryReminder` is a commissioner's offer of the entry reminder (#4109), null
 * for a viewer who does not manage the contest and while it takes no entries.
 * Don't use for: a list of contests. Use `toContestSummary`.
 */
function toContestDetail(detail: ContestDetail, entryReminder: EntryReminderOffer | null): ContestDetailDto {
  const { contest } = detail;
  return {
    ...toContestSummary({ contest, ...detail.times, eventName: detail.eventName, entriesOpen: detail.entriesOpen, canOpen: detail.canOpen, canDelete: detail.canDelete }),
    sportEvents: contest.sportEventIds.flatMap((sportEventId) => {
      const event = detail.eventsById.get(sportEventId);
      return event ? [toContestSportEventDto(event, detail.tierSetSeasonSlots)] : [];
    }),
    coveredSlots: slotsPlayed(contest.coveredSlots).map((slot) => {
      const pickWindow = detail.pickWindows.get(slot.contestSeasonSlotId);
      if (pickWindow === undefined) throw new Error(`Contest ${contest.id} has no pick window for its covered slot ${slot.contestSeasonSlotId}.`);
      return toContestCoveredSlotDto(contest, slot, pickWindow);
    }),
    currentSlotId: detail.currentSlotId,
    entryMethod: contest.typeDefinition.entryMethod,
    picksPlayers: contest.typeDefinition.picksPlayers,
    entriesPerContest: detail.entriesPerContest,
    isFull: detail.isFull,
    entryRefusal: detail.entryRefusal,
    canWithdraw: detail.canWithdraw,
    canManage: detail.canManage,
    entryReminder: entryReminder && toContestEntryReminderOfferDto(entryReminder),
    isBeingSetUp: detail.isBeingSetUp,
    isPickingOver: detail.isPickingOver,
    resultsShown: detail.resultsShown,
    historyYear: contestHistoryYear(contest),
    myEntryIds: detail.myEntryIds,
    myFinishes: detail.myFinishes,
    endsAt: contest.endsAt?.toISOString() ?? null,
    createdAt: contest.createdAt.toISOString(),
    updatedAt: contest.updatedAt.toISOString(),
  };
}

/** Whether the viewer may send the contest's entry reminder now (#4109). */
function toContestEntryReminderOfferDto({ block, availableAgainAt, unlockedBy }: EntryReminderOffer): ContestEntryReminderOfferDto {
  return { block, availableAgainAt: availableAgainAt?.toISOString() ?? null, unlockedBy };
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
      ...toCheckTimes(check),
    },
  };
}

/** One contest whole, with its commissioner's offer of the entry reminder (null for anyone else). */
export function toContestResponse(detail: ContestDetail, entryReminder: EntryReminderOffer | null): ContestResponse {
  return { contest: toContestDetail(detail, entryReminder) };
}

/** The league's current contests, in the order the service lists them, whether it has no contest at all, and when to read them again. */
export function toContestListResponse({ contests, noneInAnyView, times }: CurrentContestListView): ContestListResponse {
  return { contests: contests.map(toContestSummary), noneInAnyView, ...toCheckTimes(times) };
}

/** The league's current contests as League Home shows them (#4267): the leading ones, every other, and when to read them again. */
export function toLeagueHomeContestsResponse({ leading, others, times }: LeagueHomeContestsView): LeagueHomeContestsResponse {
  return { leading: leading.map(toContestSummary), others: others.map(toContestSummary), ...toCheckTimes(times) };
}

/** An entry's list row with its one pick and its status on the slot the contest's pages open on, the viewer's own only (`currentPicksOf`, `currentSlotStatusOf`). */
type ListedEntry = ContestEntrySummaryRow & Pick<ContestEntrySummaryDto, 'currentPick' | 'currentSlotStatus'>;

/** A contest's entry list as the service answers it: its rows, and the two numbers beside them (#4108). */
export interface ContestEntryListView {
  entries: readonly ListedEntry[];
  /** The teams that have entered, each once, worked out from the rows. */
  enteredTeamCount: number;
  /** The league's active teams. */
  leagueTeamCount: number;
}

/**
 * An entry as a list row: its id and name, the team that made it and, the viewer's own, its one pick and its status.
 * Don't use for: one entry whole. Use `toContestEntryDetail`, which calls this.
 */
function toContestEntrySummary(entry: ListedEntry): ContestEntrySummaryDto {
  return {
    id: entry.id,
    name: entry.name,
    squad: { id: entry.squadId, name: entry.squadName },
    currentPick: entry.currentPick,
    currentSlotStatus: entry.currentSlotStatus,
  };
}

/** An entry's slots as its page needs them for one viewer (`modules/contests/entry-slot-edits.ts`). */
export interface EntrySlotsShown {
  /** Why the viewer may not change each slot's picks, null while they may (`entrySlotRefusals`). */
  refusals: ReadonlyMap<string, SlotPicksRefusal | null>;
  /** The slot the page opens on (`entryPageSlot`). */
  shownSlotId: string | null;
  /** The slots the page offers results for (`entryResultSlots`). */
  resultSlotIds: readonly string[];
}

function refusalOfSlot(refusals: EntrySlotsShown['refusals'], contestSeasonSlotId: string): SlotPicksRefusal | null {
  const refusal = refusals.get(contestSeasonSlotId);
  // Never read as "may edit": every slot of the entry is answered.
  if (refusal === undefined) throw new Error(`No answer for whether slot ${contestSeasonSlotId} of the entry takes picks.`);
  return refusal;
}

/**
 * One entry whole: its list row, and its slots, tiebreaker, pick count and its lineup as the
 * viewer may see it (`lineup` holds only the picks shown, and no event without one), and
 * for this viewer what may be done on its slots (`EntrySlotsShown`).
 * Don't use for: a list of entries. Use `toContestEntryListResponse`.
 */
export function toContestEntryDetail(
  entry: ContestEntryRow & { squadName: string } & Pick<ListedEntry, 'currentPick' | 'currentSlotStatus'>,
  lineup: { lineupValue: LineupValue | null; lineups: readonly ContestEntryLineupRow[] },
  { refusals, shownSlotId, resultSlotIds }: EntrySlotsShown,
): ContestEntryDetailDto {
  return {
    ...toContestEntrySummary(entry),
    contestId: entry.contestId,
    slots: entry.slots.map((slot) => ({
      contestSeasonSlotId: slot.contestSeasonSlotId,
      status: slot.status,
      editRefusal: refusalOfSlot(refusals, slot.contestSeasonSlotId),
    })),
    shownSlotId,
    resultSlotIds: [...resultSlotIds],
    tiebreakerValue: entry.tiebreakerValue,
    picksCount: entry.picksCount,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
    lineupValue: lineup.lineupValue,
    lineups: lineup.lineups.map(({ sportEventId, picks, spend }) => ({
      sportEventId,
      picks: picks.map(toContestEntryParticipantDetailDto),
      spend: spend === null ? null : { spent: spend.spent, salaryCap: spend.salaryCap },
    })),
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

/** The viewer's own squad's entries across a league's current contests (#1197), as the service lists them, and when to read them again. */
export function toMyContestEntryListResponse({ entries, times }: MyLeagueEntryList): MyContestEntryListResponse {
  return { entries, ...toCheckTimes(times) };
}

/** A score as the scoring definition shows it (#2122), null while unscored: the text a client shows as given. */
export function scoreText(definitionId: ParticipantScoringDefinitionId, score: number | null): string | null {
  return score === null ? null : formatParticipantScore(definitionId, score);
}
