import type { CupTrophy, EmailTemplateKey, Medals, SwitchableEmailTemplateKey } from '@poolmaster/shared/domain';
import { EMAIL_CHANGE_UNDO_LINK_DAYS, PASSWORD_RESET_LINK_MINUTES } from '@poolmaster/shared/dto';
import { displayString, enumLabel } from '@poolmaster/shared/display-strings';
import { ContestEventChangeKind, PickWindowScope, DEFAULT_DISPLAY_LOCALE, DigestEventState, EmailCategory, BRAND_COLORS, PRODUCT_NAME, colorWithAlpha, PRODUCT_TAGLINE, PlanFeature, formatDollars, onlyOne, soleItem } from '@poolmaster/shared/domain';

export type SystemEmailTemplateKey = EmailTemplateKey;

export interface SystemEmailMessage {
  templateKey: SystemEmailTemplateKey;
  subject: string;
  text: string;
  html: string;
}

export interface LeagueMemberInviteEmailData {
  recipientEmail: string;
  inviterName: string;
  leagueName: string;
  leagueCode: string;
  inviteUrl: string;
  message?: string;
  expiresAt?: Date | string;
}

export interface LeagueJoinSuccessEmailData {
  userName: string;
  leagueName: string;
  leagueCode: string;
  leagueHomeUrl: string;
  teamName?: string;
  /** The league's contests open for entries (#903 B3), oldest first; empty for none. */
  openContests: Array<{ name: string; url: string }>;
}

/** B4: someone with no account yet is invited to co-own a squad; accepting signs them up. */
export interface SquadOwnerInviteEmailData {
  recipientEmail: string;
  inviterName: string;
  squadName: string;
  leagueName: string;
  leagueCode: string;
  inviteUrl: string;
  expiresAt?: Date | string;
  /** Accepting makes them the squad's only owner: a replacement for its sole owner. */
  soleOwner: boolean;
}

/** B5: someone with an account was made a co-owner of a squad straight away. */
export interface SquadOwnerAddedEmailData {
  userName: string;
  inviterName: string;
  squadName: string;
  leagueName: string;
  leagueCode: string;
  leagueHomeUrl: string;
  /** They are the squad's only owner: they replaced its sole owner. */
  soleOwner: boolean;
}

export interface ContestEntryCompletedTierSelection {
  tierName: string;
  participantNames: string[];
}

/** What an entry receipt shows (#867): each entry type lists its own content. */
export const EntryReceiptKind = {
  /** A roster: its picks by tier, and in a budget contest what they cost against the cap. */
  LINEUP: 'LINEUP',
  /** A pick'em week: every game's pick. */
  GAME_PICKS: 'GAME_PICKS',
  /** A bracket: its picks for the last rounds, champion first. */
  BRACKET: 'BRACKET',
  /** A survivor week: the one team picked. */
  SURVIVOR: 'SURVIVOR',
  /** A sweepstakes contest's entry once the draw deals it its picks: nothing to submit or change. */
  QUICK_PICK: 'QUICK_PICK',
  /** A squares entry's boxes once the numbers are drawn, each with its two numbers. */
  SQUARES: 'SQUARES',
} as const;
export type EntryReceiptKind = (typeof EntryReceiptKind)[keyof typeof EntryReceiptKind];

export interface LineupReceipt {
  kind: typeof EntryReceiptKind.LINEUP;
  tiers: ContestEntryCompletedTierSelection[];
  /** A budget roster's total price against the salary cap. */
  budget?: { spent: number; salaryCap: number };
  /** When the event's picks close; until then the entry's owners can still change it. Null while the round it covers is not scheduled yet. */
  changeUntil: Date | null;
}

/** One game of a pick'em week as a receipt lists it. */
export interface GamePickLine {
  /** "Bears at Lions". */
  matchup: string;
  /** "Bears", "Bears -3.5" against the spread, or the sport's word for a tie. */
  pick: string;
  /** The pick's confidence value, in a confidence pool. */
  confidence?: number;
}

export interface GamePicksReceipt {
  kind: typeof EntryReceiptKind.GAME_PICKS;
  eventName: string;
  games: GamePickLine[];
}

export interface BracketReceipt {
  kind: typeof EntryReceiptKind.BRACKET;
  eventName: string;
  /** The last rounds, the final first: "Championship: Duke", "Final Four: Duke, Houston". */
  rounds: Array<{ name: string; picks: string[] }>;
  /** When the bracket's picks lock: its first game's start; null while that is not scheduled yet. */
  changeUntil: Date | null;
}

export interface SurvivorPickLine {
  team: string;
  /** "Bears at Lions". */
  matchup: string;
  /** The game's start: the pick locks then. */
  kickoff: Date;
}

export interface SurvivorReceipt {
  kind: typeof EntryReceiptKind.SURVIVOR;
  eventName: string;
  /** One pick a week, or more where the contest asks for more. */
  picks: SurvivorPickLine[];
}

export interface QuickPickReceipt {
  kind: typeof EntryReceiptKind.QUICK_PICK;
  /** The field members the draw dealt the entry. */
  picks: string[];
}

export interface SquaresReceipt {
  kind: typeof EntryReceiptKind.SQUARES;
  /** The team whose score's last digit picks the row (the away team), and the one that picks the column (home); null while a team is not known. */
  rowTeam: string | null;
  columnTeam: string | null;
  /** The entry's boxes by their drawn numbers, row then column. */
  boxes: Array<{ rowNumber: number; columnNumber: number }>;
}

export type EntryReceipt = LineupReceipt | GamePicksReceipt | BracketReceipt | SurvivorReceipt | QuickPickReceipt | SquaresReceipt;

export interface ContestEntryCompletedEmailData {
  userName: string;
  leagueName: string;
  /** The event the picks are for, as a strip across the top. */
  event: EmailEventHeader;
  contestName: string;
  teamName: string;
  entryName: string;
  entryUrl: string;
  submittedAt?: Date | string;
  /** The entry's tiebreaker in its sport's words; absent where the contest has none. */
  tiebreaker?: string;
  receipt: EntryReceipt;
}

/** One event as a contest email lists it. */
export interface ContestEmailEvent {
  name: string;
  startsAt: Date;
}

export interface ContestStartedSummaryEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  event: EmailEventHeader;
  /** The contest's way to play. */
  format: EmailContestFormat;
  /** How the event plays, such as "4 rounds" or "16 games", when known. */
  eventFormat?: string;
  /** The contest's rules in a sentence, as its page states them. */
  rules: string;
  entryCount: number;
  /** Whether the reader has an entry in the contest; a reader without one is told they can still follow it. */
  hasEntry: boolean;
  leaderboardUrl: string;
}

export interface ContestOpenedEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  /** The contest's first event, across the top. */
  event: EmailEventHeader;
  /** The contest's events in sequence order: one for most contests, several for a season. */
  events: ContestEmailEvent[];
  /** The contest's way to play, on its card. */
  format: EmailContestFormat;
  /** The contest's rules in a sentence, as its page states them. */
  rules: string;
  /** "1 entry per member". */
  entriesPerMember: string;
  /** When the first event's picks close; null while the round it covers is not scheduled yet (#2013). */
  closesAt: Date | null;
  contestUrl: string;
}

/** Why a reminder goes to its reader (#845, catalog row D2), which decides what it asks of them. */
export const EntryReminderKind = {
  /** No entry for the event yet, in a contest whose members pick. */
  NOT_ENTERED: 'NOT_ENTERED',
  /** An entry saved for the event but not submitted. */
  DRAFT: 'DRAFT',
  /** Not in a random draw yet: the draw deals the picks, so joining is all there is to do. */
  NOT_JOINED: 'NOT_JOINED',
  /** No box claimed on a squares grid yet. */
  NO_BOX: 'NO_BOX',
} as const;
export type EntryReminderKind = (typeof EntryReminderKind)[keyof typeof EntryReminderKind];

/** How far along a draft is: "4 of 6 picked". */
export interface DraftProgress {
  made: number;
  of: number;
}

export type EntryReminderStanding =
  | { kind: typeof EntryReminderKind.NOT_ENTERED }
  /** `progress` is shown for a reader with one draft, in a format that counts picks. */
  | { kind: typeof EntryReminderKind.DRAFT; drafts: number; progress?: DraftProgress }
  | { kind: typeof EntryReminderKind.NOT_JOINED }
  | { kind: typeof EntryReminderKind.NO_BOX };

export interface ContestEntryReminderEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  /** The event whose picks close, as a strip across the top. */
  event: EmailEventHeader;
  /** The contest's way to play and its rules in a sentence, on its card. */
  format: EmailContestFormat;
  rules: string;
  /** Entries submitted for the event so far: "14 entries so far". */
  entryCount: number;
  /** When the event's picks, the draw's entries or the grid's boxes close. */
  closesAt: Date;
  /**
   * How long before closesAt this reminder goes (one of EMAIL_CONFIG.entryReminderHours). One
   * sent less than a day ahead gives the closing time; one sent further ahead, the date only.
   */
  hoursBefore: number;
  /**
   * The covered slot whose picks just opened, by name ("Week 15"), when this is its window-opened
   * notice (18.C): it says the picks are open and when they close, to the minute. Null for a countdown.
   */
  openedSlotName: string | null;
  standing: EntryReminderStanding;
  contestUrl: string;
}

/** What a live standings email reports on (#877), which decides its subject and opening line. */
export const StandingsMomentKind = {
  /** A stroke-play round finished, and more rounds remain (catalog row E2). */
  ROUND: 'ROUND',
  /** Events of a season contest settled, and more events remain (E6). */
  EVENT: 'EVENT',
  /** Pick'em weeks settled, and more weeks remain (E3). */
  PICK_EM_WEEK: 'PICK_EM_WEEK',
  /** Survivor weeks settled, and more weeks remain (E3, with E5 for the reader's entries that went out). */
  SURVIVOR_WEEK: 'SURVIVOR_WEEK',
  /** Every game of a bracket round has a result, and more rounds remain (E4). */
  BRACKET_ROUND: 'BRACKET_ROUND',
} as const;
export type StandingsMomentKind = (typeof StandingsMomentKind)[keyof typeof StandingsMomentKind];

/** The event after the one that just finished, in a season contest. */
export interface StandingsNextEvent {
  name: string;
  startsAt: Date;
  /** When its picks close, while they are still open. */
  picksCloseAt?: Date;
}

/** The week after the one that just settled, in a pick'em or survivor contest. */
export interface StandingsNextWeek {
  name: string;
  /** Its first game's kickoff, when its first picks lock. */
  firstKickoffAt: Date;
}

/** An entry named in a standings email: a week's winner. */
export interface StandingsEntryName {
  entryName: string;
  squadName: string;
}

/** One pick'em week a standings email covers, and its news. */
export interface StandingsPickEmWeek {
  name: string;
  /** The week's winners: more than one when they tie. */
  winners: StandingsEntryName[];
  /** The week's leaders by the week's points, at most 10 and anyone tied with the 10th. */
  weekLeaders: StandingsLine[];
  /** How many entries played the week. */
  weekEntryCount: number;
}

/**
 * Event results and week results cover every event or week settled since the contest's last
 * standings email, oldest first (#882): a backlog settled in one sitting is one email, whose board
 * is the standings after the last of them.
 */
export type StandingsMoment =
  | { kind: typeof StandingsMomentKind.ROUND; eventName: string; roundNumber: number }
  | { kind: typeof StandingsMomentKind.EVENT; eventNames: string[]; nextEvent?: StandingsNextEvent }
  | { kind: typeof StandingsMomentKind.PICK_EM_WEEK; weeks: StandingsPickEmWeek[]; nextWeek?: StandingsNextWeek }
  | {
    kind: typeof StandingsMomentKind.SURVIVOR_WEEK;
    weekNames: string[];
    /** Entries still in after the last of the weeks, of `entryCount`. */
    stillIn: number;
    nextWeek?: StandingsNextWeek;
  }
  | {
    kind: typeof StandingsMomentKind.BRACKET_ROUND;
    eventName: string;
    /** The round that just finished, in the sport league's words ("Sweet 16"). */
    roundName: string;
    /** The next round and its first game's start, once that is set. */
    nextRound?: { name: string; startsAt: Date };
  };

/** One entry's line in a standings email. */
export interface StandingsLine {
  /** "1", "T3"; null for an entry with nothing scored yet. */
  place: string | null;
  entryName: string;
  /** The entry's total as the leaderboard shows it, such as "-8"; null with nothing scored. */
  score: string | null;
  /** Places gained (positive) or lost since the last standings email; null when there is none to compare with. */
  movement: number | null;
  /** Whether a squad the reader owns holds the entry. */
  isYours: boolean;
  /**
   * On the reader's own line, the entry opened on the contest page (buildContestEntryUrl, #1762):
   * its name links there. Absent on everyone else's.
   */
  entryUrl?: string;
  /** In a season contest, the entry's place and score in the event that just finished; null for either not decided. */
  eventResult?: { place: string | null; score: string | null };
  /** In a survivor contest, whether the entry is out. */
  isOut?: boolean;
}

/** One of the reader's bracket entries' pick to win it all, and what the entry can still reach (E4). */
export interface StandingsChampion {
  entryName: string;
  /** The entry opened on the contest page (buildContestEntryUrl): its name links there. */
  entryUrl: string;
  team: string;
  /** Whether the team is still playing. */
  alive: boolean;
  maxPossiblePoints: number;
}

/** One of the reader's survivor entries that went out in the week (E5). */
export interface StandingsElimination {
  entryName: string;
  /** The entry opened on the contest page (buildContestEntryUrl): its name links there. */
  entryUrl: string;
  /** The team it picked; null when it had no pick. */
  team: string | null;
  /** The week it went out in, a playoff round by its own name. */
  weekName: string;
}

/** Which of an entry's picks went out in the round: golfers who missed the cut. */
export interface StandingsCutNews {
  entryName: string;
  /** The entry opened on the contest page (buildContestEntryUrl): its name links there. */
  entryUrl: string;
  names: string[];
}

export interface ContestStandingsEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  /** The event the moment is in, as a strip across the top. */
  event: EmailEventHeader;
  moment: StandingsMoment;
  /** The leaders, at most 10, best first. */
  top: StandingsLine[];
  /** The reader's entries placed below the leaders, best first. */
  yours: StandingsLine[];
  entryCount: number;
  /** The reader's picks cut in the round, by entry; empty when none were. */
  cut: StandingsCutNews[];
  /** The reader's survivor entries that went out in the week; empty when none did. */
  out: StandingsElimination[];
  /** The reader's bracket entries' champion picks; empty outside a bracket. */
  champions: StandingsChampion[];
  leaderboardUrl: string;
  /** Where the reader makes next week's picks, when they have picks to make. */
  picksUrl?: string;
}

/** How a contest ended, which decides what its final results email says (#845 F1, F2). */
export const ContestResultsKind = {
  /** It settled with places: winners, the final top 10 and the reader's entries (F1, with F3). */
  SCORED: 'SCORED',
  /** It ended with no scores: nothing it covered was played (F2). */
  NO_SCORES: 'NO_SCORES',
} as const;
export type ContestResultsKind = (typeof ContestResultsKind)[keyof typeof ContestResultsKind];

export type ContestResultsOutcome =
  | {
    kind: typeof ContestResultsKind.SCORED;
    /** The entries placed first: more than one when they tie. */
    winners: StandingsEntryName[];
    /** The final leaders, at most 10 and anyone tied with the 10th. */
    top: StandingsLine[];
    /** The reader's entries placed below the leaders. */
    yours: StandingsLine[];
    entryCount: number;
    /** The reader's entries among the winners (F3), each with its entry opened on the contest page. */
    yourWins: Array<StandingsEntryName & { entryUrl: string }>;
  }
  | {
    kind: typeof ContestResultsKind.NO_SCORES;
    /** The names of the contest's events when every one was cancelled; empty when any was played. */
    cancelledEvents: string[];
  };

export interface ContestResultsEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  outcome: ContestResultsOutcome;
  /** Every results email opens the final leaderboard: a final contest's landing page. */
  leaderboardUrl: string;
}

export type ContestEventChange =
  | {
    kind: typeof ContestEventChangeKind.RESCHEDULED;
    /** The start the event moved to; the start it left is not told (#3039). */
    newStart: Date;
  }
  | {
    /** Only for a contest with other events: one it was the only event of ends, and F2 says so. */
    kind: typeof ContestEventChangeKind.CANCELLED;
  }
  | {
    kind: typeof ContestEventChangeKind.TIEBREAKER_GAME_CHANGED;
    /** What the slot is called on screen, "Week 14". */
    slotName: string;
    /** When the new tiebreaker game starts: the guess can be changed until then. Null while it has no start. */
    gameStartsAt: Date | null;
  }
  | {
    /** When the contest's entries close on the event moved before it passed (#3440). */
    kind: typeof ContestEventChangeKind.LOCK_MOVED;
    /** The new closing time: the pick window's lock (#3078). */
    entriesCloseAt: Date;
    /** The contest's one window on the event, or one week's, named as the contest names it ("Week 5"). */
    window: { scope: typeof PickWindowScope.CONTEST } | { scope: typeof PickWindowScope.SLOT; contestSeasonSlotId: string; slotName: string };
  };

export interface ContestEventChangedEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  /** The event that changed, as a strip across the top; its start is the new one. */
  event: EmailEventHeader;
  change: ContestEventChange;
  contestUrl: string;
}

/**
 * "Event postponed, picks are open again" (#1808, #1910): a postponement took a live contest back
 * to open, so its members can make or change picks until the event's new start. It is the one
 * email the contest's members get for that postponement: the event changed email (C6) leaves out
 * a contest the change reopens.
 */
export interface ContestReopenedEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  /** The postponed event, as a strip across the top; its start is the new one. */
  event: EmailEventHeader;
  /** When the reopened contest's picks close: its first event's new start. */
  closesAt: Date;
  contestUrl: string;
}

/** "Results corrected" (18.B): a root admin re-settled a slot of the commissioner's contest. */
export interface ContestResultsCorrectedEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  /** The slot whose results were corrected, by its label ("Week 12", "Final Four"). */
  slotName: string;
  leaderboardUrl: string;
}

/** The league's contest on an event's previous edition, and who won it. */
export interface PreviousContestWinners {
  contestName: string;
  /** The winning entries' names; two or more on a tie. */
  winners: string[];
}

/**
 * The top of an email about one event (`rules/ux-rules.md` §14 *System Email*): its sport's picture, then a
 * band with its sport league, its name and when it starts.
 */
export interface EmailEventHeader {
  sportLeagueName: string;
  eventName: string;
  startsAt: Date;
  /** The sport's picture, from buildEmailSportImageUrl. */
  imageUrl: string;
}

/** A contest's way to play, on its card: "Tiered" and its How to Play picture. */
export interface EmailContestFormat {
  /** As formatContestTypeName names it. */
  name: string;
  /** From buildEmailFormatImageUrl. */
  imageUrl: string;
}

/** A default contest setup offered on an event, drawn as a tile that is one link. */
export interface ContestSetupTile {
  /** Its way to play, as formatContestTypeName names it: "Tiered". */
  formatName: string;
  /** The setup's name, "Tiered: 1 golfer per tier, best 4 count"; the tile leaves out the format. */
  name: string;
  /** How an entry picks, then how it scores. */
  description: string;
  /** The way to play's How to Play picture, from buildEmailFormatImageUrl. */
  imageUrl: string;
  url: string;
}

/** C1: a slot set (#2020) starts in about 10 days, for a commissioner to plan a contest on it. */
export interface EventComingUpEmailData {
  userName: string;
  leagueName: string;
  event: EmailEventHeader;
  /** Whether the slot set is open for contests yet: false while its event is a draft. */
  released: boolean;
  /** The default setups offered on it, each linking to the event's page, or to the league's contest types page when no page offers it (Q9). */
  setups: ContestSetupTile[];
  /** The league's contests on last year's edition, with their winners. */
  lastYear: PreviousContestWinners[];
  /** The league's contests page for its commissioners. */
  contestsUrl: string;
}

/** C2: a default setup can open on a slot set (#2020) starting within 7 days, and the league has no contest on that set. */
export interface EventReadyForContestsEmailData {
  userName: string;
  leagueName: string;
  event: EmailEventHeader;
  /** "89 golfers", or null while the field is empty. */
  field: string | null;
  /** The default setups offered on it, each opening Create contest with it and the event chosen. */
  setups: ContestSetupTile[];
  /** The league's contests on last year's edition, with their winners. */
  lastYear: PreviousContestWinners[];
  /** The event page offering it, from buildEventPageUrl, or null when no page does. */
  eventPageUrl: string | null;
  /** The league's contest types page, where "See every way to play" goes without an event page. */
  contestTypesUrl: string;
}

/**
 * When a "New member joined" email goes (#903 B6): at once for each of the first three people to
 * join on a day (US Eastern), and the rest of a busy day together the next day.
 */
export const MemberJoinedTiming = {
  AT_ONCE: 'AT_ONCE',
  NEXT_DAY: 'NEXT_DAY',
} as const;
export type MemberJoinedTiming = (typeof MemberJoinedTiming)[keyof typeof MemberJoinedTiming];

/** One person in a "New member joined" email. */
export interface JoinedMember {
  name: string;
  /** Their squad's name; null when they have none yet. */
  squadName: string | null;
}

/** B6: people joined the league, for its commissioners. */
export interface LeagueMemberJoinedEmailData {
  userName: string;
  leagueName: string;
  timing: MemberJoinedTiming;
  /** Who joined, in the order they joined: one at once, or every one after the third the next day. */
  joined: JoinedMember[];
  /** The league's active members now, commissioners included. */
  memberCount: number;
  /** The league's Members and owners page. */
  membersUrl: string;
}

/** A contest was expanded (#987), for the league's commissioners other than whoever expanded it. */
export interface ContestExpandedEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  /** The contest's entry cap now. */
  entriesPerContest: number;
  /** The commissioner who expanded it; null when Poolmaster (a root admin) gave the expansion. */
  expandedBy: string | null;
  /** The contest's Manage contest page. */
  contestUrl: string;
}

/** How many days before a league's Premium preview period ends its commissioners are reminded (#986). */
export const PLAN_PREVIEW_REMINDER_DAYS = [30, 7, 1] as const;
export type PlanPreviewReminderDays = (typeof PLAN_PREVIEW_REMINDER_DAYS)[number];

/** #986: the league's Premium preview period ends soon, for its commissioners. */
export interface LeaguePlanPreviewEndingEmailData {
  userName: string;
  leagueName: string;
  /** The days left until the preview period ends, counted in US Eastern dates: 30, 7 or 1, or fewer for a missed reminder. */
  daysLeft: number;
  /** When the preview period ends and the league moves to Free: its renewal date. */
  endsAt: Date;
  /** Free's limits; null for one Free doesn't limit. */
  freeEntriesPerContest: number | null;
  freeSportsLeaguesPerYear: number | null;
  /** The league's Plan page. */
  planUrl: string;
}

/** One event in a weekly digest; only a READY one has a Create contest link. */
export type WeeklyDigestEvent = {
  eventName: string;
  sportLeagueName: string;
  startsAt: Date;
  /** Its sport's picture, from buildEmailSportImageUrl, shown small beside it. */
  imageUrl: string;
  /** The event page offering it, from buildEventPageUrl; its name links there. Null without one. */
  eventPageUrl: string | null;
} & (
  | { state: typeof DigestEventState.READY; createContestUrl: string }
  | { state: typeof DigestEventState.CONTEST_SET_UP | typeof DigestEventState.NOT_READY }
);

/** The league's Monday list of its chosen sport leagues' events in the next two weeks (#851). */
export interface EventWeeklyDigestEmailData {
  userName: string;
  leagueName: string;
  /** Events starting in the 7 days from the digest, soonest first. */
  thisWeek: WeeklyDigestEvent[];
  /** Events starting 7 to 14 days from the digest, soonest first. */
  nextWeek: WeeklyDigestEvent[];
  /** The league's contests page for its commissioners. */
  contestsUrl: string;
}

/** C4: a contest is still a draft 48 hours before its picks close. */
export interface ContestNotOpenEmailData {
  userName: string;
  leagueName: string;
  contestName: string;
  closesAt: Date;
  /** The contest's commissioner page, where it is opened. */
  contestAdminUrl: string;
}

/** G1: an event's next slot to start is within 7 days and it is still a draft, so no league can build a contest on it. */
export interface EventStillDraftEmailData {
  firstName: string;
  eventName: string;
  /** When its next slot to start starts (#2049): its own start until its first slot is under way. */
  startsAt: Date;
  /** Whole days until then, counting a part day as one: 7 down to 1. */
  daysLeft: number;
  /** What it needs before release, in the release refusal's words; empty when it is ready. */
  stillNeeded: string[];
  eventAdminUrl: string;
}

/** How an automatic Re-settle of a slot ended (#3060). */
export type SlotResettleOutcome =
  /** Every contest on the slot in an open year was settled again. */
  | 'RESETTLED'
  /** Some contests were never settled again within a day: their jobs failed. */
  | 'CONTESTS_NOT_RESETTLED'
  /** The slot's games stopped completing it and did not complete it again within a day. */
  | 'SLOT_NOT_COMPLETE';

/** One contest on the slot, and what the Re-settle did with it (#3060). */
export interface SlotResettleContestLine {
  contestName: string;
  leagueName: string;
  /** Settled again; standing because its league closed that year; or not settled again. */
  state: 'RESETTLED' | 'YEAR_CLOSED' | 'NOT_RESETTLED';
}

/**
 * G2 (#3060): a correction to a settled slot re-settled it by itself, for the root admins; or it
 * could not, and the slot's findings stay open for them.
 */
export interface SlotResettledAutomaticallyEmailData {
  firstName: string;
  eventName: string;
  slotName: string;
  outcome: SlotResettleOutcome;
  /** The contests covering the slot; empty when the slot's games never completed it again. */
  contests: SlotResettleContestLine[];
  eventAdminUrl: string;
}

export interface PasswordResetEmailData {
  firstName: string;
  username: string;
  resetUrl: string;
  expiresInMinutes: number;
}

export interface PasswordChangedEmailData {
  firstName: string;
  username: string;
  changedAt: Date;
  forgotPasswordUrl: string;
}

/** Who changed an account's email address, for the email-changed email (#903 A5). */
export const EmailChangedBy = {
  ACCOUNT_OWNER: 'ACCOUNT_OWNER',
  ROOT_ADMIN: 'ROOT_ADMIN',
} as const;
export type EmailChangedBy = (typeof EmailChangedBy)[keyof typeof EmailChangedBy];

/** Sent to the account's old address, which is no longer the account's. */
export interface EmailChangedEmailData {
  firstName: string;
  username: string;
  newEmail: string;
  changedAt: Date;
  changedBy: EmailChangedBy;
  /** Puts the old address back and signs every session out. */
  undoUrl: string;
  undoDays: number;
}

/** A root admin's test of the email setup (#910): no league, no member data. */
export interface EmailTestEmailData {
  /** POOLMASTER_ENVIRONMENT, so a test from QA can't be mistaken for one from prod. */
  environment: string;
  /** The name of the root admin who sent it. */
  requestedBy: string;
  requestedAt: Date;
}

/** A squad's place in its league championship or in a cup, as its year in review lists it (#872). */
export interface YearInReviewPlace {
  /** "2026 Derek's Pool Cup", "2026 NFL Cup". */
  name: string;
  /** "2nd", or "T2" for a shared 2nd. */
  place: string;
  squadCount: number;
  /** "180", "612.5". */
  points: string;
  /** The trophy it took; null below the podium, at 0 points, or for a cup not crowned. */
  trophy: CupTrophy | null;
}

/** A squad's championship section of its year in review (#872). */
export interface YearInReviewChampionship {
  /** Its place in the league championship; null when no championship contest counted for it that year. */
  place: YearInReviewPlace | null;
  /**
   * Its medals over its counted contests that year (`medalsOf`), and every one it placed in; null
   * when the league's cups are switched off (#2667), which takes the trophy shelf with them.
   */
  medals: (Medals & { played: number }) | null;
}

/** One squad's year, sent to each of its owners once the league's year closes (#872, #2666). */
export interface YearInReviewEmailData {
  userName: string;
  leagueName: string;
  squadName: string;
  year: number;
  /** Null when the league's championship is off (#2667): the email has no championship section. */
  championship: YearInReviewChampionship | null;
  /** The cups it placed in, by sports league; none when the league's cups are off. */
  cups: YearInReviewPlace[];
  /** Its squad page for that year. */
  squadYearUrl: string;
}

export interface SystemEmailTemplateDataByKey {
  LEAGUE_MEMBER_INVITE: LeagueMemberInviteEmailData;
  LEAGUE_JOIN_SUCCESS: LeagueJoinSuccessEmailData;
  SQUAD_OWNER_INVITE: SquadOwnerInviteEmailData;
  SQUAD_OWNER_ADDED: SquadOwnerAddedEmailData;
  CONTEST_ENTRY_COMPLETED: ContestEntryCompletedEmailData;
  CONTEST_STARTED_SUMMARY: ContestStartedSummaryEmailData;
  CONTEST_ENTRY_REMINDER: ContestEntryReminderEmailData;
  CONTEST_OPENED: ContestOpenedEmailData;
  CONTEST_STANDINGS: ContestStandingsEmailData;
  CONTEST_RESULTS: ContestResultsEmailData;
  CONTEST_EVENT_CHANGED: ContestEventChangedEmailData;
  EVENT_COMING_UP: EventComingUpEmailData;
  EVENT_READY_FOR_CONTESTS: EventReadyForContestsEmailData;
  CONTEST_NOT_OPEN: ContestNotOpenEmailData;
  EVENT_STILL_DRAFT: EventStillDraftEmailData;
  SLOT_RESETTLED_AUTOMATICALLY: SlotResettledAutomaticallyEmailData;
  PASSWORD_RESET: PasswordResetEmailData;
  PASSWORD_CHANGED: PasswordChangedEmailData;
  EMAIL_CHANGED: EmailChangedEmailData;
  EMAIL_TEST: EmailTestEmailData;
  YEAR_IN_REVIEW: YearInReviewEmailData;
  EVENT_WEEKLY_DIGEST: EventWeeklyDigestEmailData;
  LEAGUE_MEMBER_JOINED: LeagueMemberJoinedEmailData;
  CONTEST_EXPANDED: ContestExpandedEmailData;
  LEAGUE_PLAN_PREVIEW_ENDING: LeaguePlanPreviewEndingEmailData;
  CONTEST_REOPENED: ContestReopenedEmailData;
  CONTEST_RESULTS_CORRECTED: ContestResultsCorrectedEmailData;
}

/** What a renderer knows about the person it renders for, beyond the template's own data. */
export interface EmailRenderContext {
  /** IANA time zone dates are shown in: the recipient's, or US Eastern when they have none. */
  timeZone: string;
  /** BCP 47 locale dates are written in: English in the recipient's region (englishLocaleFor), or en-US when absent. */
  locale?: string;
  /**
   * The recipient's own locale, which picks the display-string module the email's words for
   * codes are read from (`rules/ux-rules.md` §16); absent reads en-US.
   */
  language?: string;
  /** True for a 12-hour clock, false for 24-hour, absent for the locale's own. */
  hour12?: boolean;
  /**
   * The recipient's "Stop these emails" page for this email's category (#844 slice 5), on an
   * email a member can turn off; absent on the rest.
   */
  unsubscribeUrl?: string;
}

/** How an email writes dates and times for its recipient. */
type EmailDateStyle = Pick<EmailRenderContext, 'timeZone' | 'locale' | 'hour12'>;

/** How an email writes dates, and the words for codes, for its recipient. */
type EmailReaderStyle = EmailDateStyle & Pick<EmailRenderContext, 'language'>;

type TemplateRenderer<Key extends SystemEmailTemplateKey> = (
  data: SystemEmailTemplateDataByKey[Key],
  context: EmailRenderContext,
) => SystemEmailMessage;

export interface EmailTemplateDefinition<Key extends SystemEmailTemplateKey> {
  /** Decides whether a member can turn the email off, and which unsubscribe link it carries. */
  category: EmailCategory;
  /**
   * The plan feature that sends it (#944), so a league whose plan lacks it gets none; null for
   * an email every league always gets (account, security and membership, root admin notices).
   */
  planFeature: PlanFeature | null;
  /**
   * Whether EMAIL_CONFIG has a switch for this email, under its key. An email without one (an
   * account email such as a password reset) follows only the overall switch.
   */
  settingsSwitch: boolean;
  /**
   * Whether the outbox keeps the email's subject and bodies once it is sent (for 7 days). False
   * for an email that carries a secret, such as a password reset link: the outbox clears it the
   * moment the email is sent or given up on.
   */
  keepsContent: boolean;
  /**
   * How long after it is queued the email may still go out, or null for no limit. Past it the
   * outbox gives up instead of sending or retrying: a password reset is useless once its link
   * has expired. An email with a limit is also claimed ahead of the rest.
   */
  sendWithinMs: number | null;
  render: TemplateRenderer<Key>;
}

/**
 * Whom each email is about. A LEAGUE email comes from that league's address and must be sent
 * with the league; a PLATFORM email (account and root admin email) comes from the app. A type,
 * not a registry field: EmailService.send requires `league` exactly for the LEAGUE ones, and a
 * key missing here doesn't compile.
 */
export const EmailTemplateScope = {
  LEAGUE: 'LEAGUE',
  PLATFORM: 'PLATFORM',
} as const;
export type EmailTemplateScope = (typeof EmailTemplateScope)[keyof typeof EmailTemplateScope];

export interface EmailTemplateScopeByKey {
  LEAGUE_MEMBER_INVITE: typeof EmailTemplateScope.LEAGUE;
  LEAGUE_JOIN_SUCCESS: typeof EmailTemplateScope.LEAGUE;
  SQUAD_OWNER_INVITE: typeof EmailTemplateScope.LEAGUE;
  SQUAD_OWNER_ADDED: typeof EmailTemplateScope.LEAGUE;
  CONTEST_ENTRY_COMPLETED: typeof EmailTemplateScope.LEAGUE;
  CONTEST_STARTED_SUMMARY: typeof EmailTemplateScope.LEAGUE;
  CONTEST_ENTRY_REMINDER: typeof EmailTemplateScope.LEAGUE;
  CONTEST_OPENED: typeof EmailTemplateScope.LEAGUE;
  CONTEST_STANDINGS: typeof EmailTemplateScope.LEAGUE;
  CONTEST_RESULTS: typeof EmailTemplateScope.LEAGUE;
  CONTEST_EVENT_CHANGED: typeof EmailTemplateScope.LEAGUE;
  EVENT_COMING_UP: typeof EmailTemplateScope.LEAGUE;
  EVENT_READY_FOR_CONTESTS: typeof EmailTemplateScope.LEAGUE;
  CONTEST_NOT_OPEN: typeof EmailTemplateScope.LEAGUE;
  EVENT_STILL_DRAFT: typeof EmailTemplateScope.PLATFORM;
  SLOT_RESETTLED_AUTOMATICALLY: typeof EmailTemplateScope.PLATFORM;
  PASSWORD_RESET: typeof EmailTemplateScope.PLATFORM;
  PASSWORD_CHANGED: typeof EmailTemplateScope.PLATFORM;
  EMAIL_CHANGED: typeof EmailTemplateScope.PLATFORM;
  EMAIL_TEST: typeof EmailTemplateScope.PLATFORM;
  YEAR_IN_REVIEW: typeof EmailTemplateScope.LEAGUE;
  EVENT_WEEKLY_DIGEST: typeof EmailTemplateScope.LEAGUE;
  LEAGUE_MEMBER_JOINED: typeof EmailTemplateScope.LEAGUE;
  CONTEST_EXPANDED: typeof EmailTemplateScope.LEAGUE;
  LEAGUE_PLAN_PREVIEW_ENDING: typeof EmailTemplateScope.LEAGUE;
  CONTEST_REOPENED: typeof EmailTemplateScope.LEAGUE;
  CONTEST_RESULTS_CORRECTED: typeof EmailTemplateScope.LEAGUE;
}

type EmailTemplateRegistry = {
  [Key in SystemEmailTemplateKey]: EmailTemplateDefinition<Key>;
};

/** The email's width; the event picture is drawn at twice it. */
const EMAIL_WIDTH = 640;

/** An event strip's picture, at the sport photos' 5:2. */
const STRIP_IMAGE_WIDTH = 200;
const STRIP_IMAGE_HEIGHT = 80;

/** Email's colours: the brand's, from `BRAND_COLORS`, plus the few only email draws. */
const EMAIL_THEME = {
  canvas: BRAND_COLORS.paper,
  raised: BRAND_COLORS.raised,
  navy: BRAND_COLORS.navy,
  navyDeep: BRAND_COLORS.navyDeep,
  gold: BRAND_COLORS.gold,
  /** The reader's own rows and callouts. Email only. */
  goldTint: '#fff6d6',
  /** Text on goldTint. Email only. */
  goldInk: '#5c4600',
  /** A rise in the standings. Email only. */
  green: '#1f7a3a',
  red: BRAND_COLORS.red,
  ink: BRAND_COLORS.ink,
  muted: BRAND_COLORS.muted,
  /** Small uppercase labels on white: a format's name, a row's name. */
  label: BRAND_COLORS.fieldBlue,
  /** Small uppercase labels on navy: a band's eyebrow. */
  labelOnInverse: BRAND_COLORS.navyHaze,
  border: colorWithAlpha(BRAND_COLORS.navy, 0.18),
  subtleBorder: colorWithAlpha(BRAND_COLORS.navy, 0.1),
  /** Text on navy. */
  onInverse: BRAND_COLORS.onInverse,
  /** Second lines on navy: an event's day, a trophy's line. */
  onInverseSoft: colorWithAlpha(BRAND_COLORS.onInverse, 0.86),
  /** Quiet text on navy: the tagline, the footer, the league's name. */
  onInverseMuted: colorWithAlpha(BRAND_COLORS.onInverse, 0.7),
} as const;

/** Whether EMAIL_CONFIG has a switch for `templateKey`, as the registry says. */
export function hasSettingsSwitch(templateKey: SystemEmailTemplateKey): templateKey is SwitchableEmailTemplateKey {
  return EMAIL_TEMPLATES[templateKey].settingsSwitch;
}

/** The app's sender name, for email that is not about one league. */
export const PLATFORM_SENDER_NAME = PRODUCT_NAME;

export function renderSystemEmailTemplate<Key extends SystemEmailTemplateKey>(
  templateKey: Key,
  data: SystemEmailTemplateDataByKey[Key],
  context: EmailRenderContext,
): SystemEmailMessage {
  const renderer = EMAIL_TEMPLATES[templateKey].render;
  return renderer(data, context);
}

/**
 * Every system email: its category and its renderer. Adding a key to
 * EmailTemplateKey without an entry here is a compile error.
 */
export const EMAIL_TEMPLATES: EmailTemplateRegistry = {
  LEAGUE_MEMBER_INVITE: {
    category: EmailCategory.MEMBERSHIP,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderLeagueMemberInviteEmail,
  },
  LEAGUE_JOIN_SUCCESS: {
    category: EmailCategory.MEMBERSHIP,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderLeagueJoinSuccessEmail,
  },
  SQUAD_OWNER_INVITE: {
    category: EmailCategory.MEMBERSHIP,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderSquadOwnerInviteEmail,
  },
  SQUAD_OWNER_ADDED: {
    category: EmailCategory.MEMBERSHIP,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderSquadOwnerAddedEmail,
  },
  CONTEST_ENTRY_COMPLETED: {
    category: EmailCategory.RECEIPTS,
    planFeature: PlanFeature.EMAIL_CONTEST_ENTRY_COMPLETED,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestEntryCompletedEmail,
  },
  CONTEST_STARTED_SUMMARY: {
    category: EmailCategory.LIVE_STANDINGS,
    planFeature: PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestStartedSummaryEmail,
  },
  CONTEST_ENTRY_REMINDER: {
    category: EmailCategory.CONTEST_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestEntryReminderEmail,
  },
  CONTEST_OPENED: {
    category: EmailCategory.CONTEST_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_OPENED,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestOpenedEmail,
  },
  CONTEST_STANDINGS: {
    category: EmailCategory.LIVE_STANDINGS,
    planFeature: PlanFeature.EMAIL_CONTEST_STANDINGS,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestStandingsEmail,
  },
  CONTEST_RESULTS: {
    category: EmailCategory.RESULTS,
    planFeature: PlanFeature.EMAIL_CONTEST_RESULTS,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestResultsEmail,
  },
  CONTEST_EVENT_CHANGED: {
    category: EmailCategory.CONTEST_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_EVENT_CHANGED,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestEventChangedEmail,
  },
  EVENT_COMING_UP: {
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: PlanFeature.EMAIL_EVENT_COMING_UP,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderEventComingUpEmail,
  },
  EVENT_READY_FOR_CONTESTS: {
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: PlanFeature.EMAIL_EVENT_READY_FOR_CONTESTS,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderEventReadyForContestsEmail,
  },
  CONTEST_NOT_OPEN: {
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_NOT_OPEN,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestNotOpenEmail,
  },
  EVENT_STILL_DRAFT: {
    category: EmailCategory.ROOT_ADMIN,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderEventStillDraftEmail,
  },
  SLOT_RESETTLED_AUTOMATICALLY: {
    category: EmailCategory.ROOT_ADMIN,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderSlotResettledAutomaticallyEmail,
  },
  PASSWORD_RESET: {
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: false,
    keepsContent: false,
    // A reset email is never sent after its link is dead.
    sendWithinMs: PASSWORD_RESET_LINK_MINUTES * 60_000,
    render: renderPasswordResetEmail,
  },
  PASSWORD_CHANGED: {
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: false,
    keepsContent: true,
    sendWithinMs: null,
    render: renderPasswordChangedEmail,
  },
  EMAIL_CHANGED: {
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: false,
    // The email carries the undo link, so the outbox keeps no copy of it, and never sends it
    // after the link is dead.
    keepsContent: false,
    sendWithinMs: EMAIL_CHANGE_UNDO_LINK_DAYS * 24 * 60 * 60_000,
    render: renderEmailChangedEmail,
  },
  EMAIL_TEST: {
    category: EmailCategory.ROOT_ADMIN,
    planFeature: null,
    settingsSwitch: false,
    keepsContent: true,
    sendWithinMs: null,
    render: renderEmailTestEmail,
  },
  YEAR_IN_REVIEW: {
    category: EmailCategory.RESULTS,
    planFeature: PlanFeature.EMAIL_YEAR_IN_REVIEW,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderYearInReviewEmail,
  },
  EVENT_WEEKLY_DIGEST: {
    category: EmailCategory.COMMISSIONER_UPDATES,
    // It replaces "Coming up soon" for a league that chose it, so it starts on the same plan.
    planFeature: PlanFeature.EMAIL_EVENT_COMING_UP,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderEventWeeklyDigestEmail,
  },
  LEAGUE_MEMBER_JOINED: {
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: PlanFeature.EMAIL_LEAGUE_MEMBER_JOINED,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderLeagueMemberJoinedEmail,
  },
  CONTEST_EXPANDED: {
    // About the league's account, so always sent (the #931 plan §8).
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestExpandedEmail,
  },
  LEAGUE_PLAN_PREVIEW_ENDING: {
    // The only warning before the league moves to Free (no grace period), so it can't be turned off.
    category: EmailCategory.ACCOUNT,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderLeaguePlanPreviewEndingEmail,
  },
  CONTEST_REOPENED: {
    // "New contest open" again, so the same switch and plan feature turn it off.
    category: EmailCategory.CONTEST_UPDATES,
    planFeature: PlanFeature.EMAIL_CONTEST_OPENED,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestReopenedEmail,
  },
  CONTEST_RESULTS_CORRECTED: {
    // Every league's commissioners hear of a correction to their settled results: no plan leaves it out.
    category: EmailCategory.COMMISSIONER_UPDATES,
    planFeature: null,
    settingsSwitch: true,
    keepsContent: true,
    sendWithinMs: null,
    render: renderContestResultsCorrectedEmail,
  },
};

function renderLeagueMemberInviteEmail(
  data: LeagueMemberInviteEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const expiresLine = formatOptionalDay(data.expiresAt, context);
  const subject = displayString('email.leagueMemberInvite.subject', { inviter: data.inviterName, league: data.leagueName }, language);
  const message = data.message?.trim() ? data.message : null;
  const join = displayString('email.leagueMemberInvite.join', undefined, language);
  const details: Array<[string, string]> = [
    [displayString('email.common.leagueCode', undefined, language), data.leagueCode],
    [displayString('email.common.inviteEmail', undefined, language), data.recipientEmail],
    ...(expiresLine ? ([[displayString('email.common.expires', undefined, language), expiresLine]] as Array<[string, string]>) : []),
  ];
  const bodyBlocks = [
    paragraph(displayString('email.leagueMemberInvite.invited', { inviter: escapeHtml(data.inviterName), league: strong(data.leagueName) }, language)),
    ...(message === null
      ? []
      : [paragraph(displayString('email.leagueMemberInvite.message', { inviter: escapeHtml(data.inviterName), message: escapeHtml(message) }, language))]),
    detailList(details),
    button(join, data.inviteUrl),
  ].join('');
  const textLines = [
    displayString('email.leagueMemberInvite.invited', { inviter: data.inviterName, league: data.leagueName }, language),
    ...(message === null ? [] : [displayString('email.leagueMemberInvite.message', { inviter: data.inviterName, message }, language)]),
    ...details.map(([label, value]) => `${label}: ${value}`),
    `${join}: ${data.inviteUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'LEAGUE_MEMBER_INVITE',
    leagueName: data.leagueName,
    subject,
    preheader: displayString('email.leagueMemberInvite.preheader', { league: data.leagueName, product: PRODUCT_NAME }, language),
    title: displayString('email.leagueMemberInvite.title', undefined, language),
    bodyBlocks,
    textLines,
  });
}

function renderLeagueJoinSuccessEmail(
  data: LeagueJoinSuccessEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const subject = displayString('email.leagueJoinSuccess.subject', { league: data.leagueName }, language);
  const leagueCode = displayString('email.common.leagueCode', undefined, language);
  const playingAs = displayString('email.common.playingAs', undefined, language);
  const openForEntries = displayString('email.leagueJoinSuccess.openForEntries', undefined, language);
  const openLeague = displayString('email.common.openLeague', undefined, language);
  const bodyBlocks = [
    paragraph(displayString('email.leagueJoinSuccess.joined', { name: escapeHtml(data.userName), league: strong(data.leagueName) }, language)),
    detailList([
      [displayString('email.common.league', undefined, language), data.leagueName],
      [leagueCode, data.leagueCode],
      ...(data.teamName ? ([[playingAs, data.teamName]] as Array<[string, string]>) : []),
    ]),
    ...(data.openContests.length > 0
      ? [
        sectionTitle(openForEntries),
        paragraph(data.openContests
          .map((contest) => `<a href="${escapeAttribute(contest.url)}" style="color:${EMAIL_THEME.navy};">${escapeHtml(contest.name)}</a>`)
          .join('<br>')),
      ]
      : []),
    button(openLeague, data.leagueHomeUrl),
  ].join('');
  const textLines = [
    displayString('email.leagueJoinSuccess.joined', { name: data.userName, league: data.leagueName }, language),
    `${leagueCode}: ${data.leagueCode}`,
    ...(data.teamName ? [`${playingAs}: ${data.teamName}`] : []),
    ...(data.openContests.length > 0
      ? ['', `${openForEntries}:`, ...data.openContests.map((contest) => `${contest.name}: ${contest.url}`), '']
      : []),
    `${openLeague}: ${data.leagueHomeUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'LEAGUE_JOIN_SUCCESS',
    leagueName: data.leagueName,
    subject,
    preheader: displayString('email.leagueJoinSuccess.preheader', { product: PRODUCT_NAME }, language),
    title: displayString('email.leagueJoinSuccess.title', undefined, language),
    bodyBlocks,
    textLines,
  });
}

function joinedMemberLine(member: JoinedMember, language: string | undefined): string {
  return member.squadName === null
    ? member.name
    : displayString('email.leagueMemberJoined.memberWithTeam', { name: member.name, team: member.squadName }, language);
}

function renderLeagueMemberJoinedEmail(
  data: LeagueMemberJoinedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const members = displayString('email.leagueMemberJoined.members', { count: data.memberCount }, language);
  // An email sent at once is about the one join that sent it.
  const single = data.timing === MemberJoinedTiming.AT_ONCE ? onlyOne(data.joined, 'member who joined') : undefined;
  const subject = single !== undefined
    ? displayString('email.leagueMemberJoined.subjectOne', { name: single.name, league: data.leagueName }, language)
    : displayString('email.leagueMemberJoined.subjectMore', { count: data.joined.length, league: data.leagueName }, language);
  const intro = single === undefined
    ? displayString('email.leagueMemberJoined.joinedYesterday', { count: data.joined.length, league: data.leagueName }, language)
    : single.squadName === null
      ? displayString('email.leagueMemberJoined.joined', { name: single.name, league: data.leagueName }, language)
      : displayString('email.leagueMemberJoined.joinedAs', { name: single.name, league: data.leagueName, team: single.squadName }, language);
  const total = displayString('email.leagueMemberJoined.total', { members }, language);
  const membersAndOwners = displayString('email.leagueMemberJoined.membersAndOwners', undefined, language);
  return buildMessage(context, {
    templateKey: 'LEAGUE_MEMBER_JOINED',
    leagueName: data.leagueName,
    subject,
    preheader: `${intro} ${total}`,
    title: displayString('email.leagueMemberJoined.title', undefined, language),
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(escapeHtml(intro)),
      ...(single ? [] : [paragraph(data.joined.map((member) => escapeHtml(joinedMemberLine(member, language))).join('<br>'))]),
      paragraph(escapeHtml(total)),
      button(membersAndOwners, data.membersUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      intro,
      ...(single ? [] : data.joined.map((member) => joinedMemberLine(member, language))),
      '',
      total,
      '',
      `${membersAndOwners}: ${data.membersUrl}`,
    ],
  });
}

function renderContestExpandedEmail(
  data: ContestExpandedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const intro = displayString('email.contestExpanded.expanded', { contest: data.contestName, entries: data.entriesPerContest, by: data.expandedBy ?? PRODUCT_NAME }, language);
  const manage = displayString('email.contestExpanded.manageContest', undefined, language);
  return buildMessage(context, {
    templateKey: 'CONTEST_EXPANDED',
    leagueName: data.leagueName,
    subject: displayString('email.contestExpanded.subject', { contest: data.contestName, entries: data.entriesPerContest }, language),
    preheader: intro,
    title: displayString('email.contestExpanded.title', undefined, language),
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(`${escapeHtml(intro)} ${displayString('email.contestExpanded.paymentHistory', { league: escapeHtml(data.leagueName) }, language)}`),
      button(manage, data.contestUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      `${intro} ${displayString('email.contestExpanded.paymentHistory', { league: data.leagueName }, language)}`,
      '',
      `${manage}: ${data.contestUrl}`,
    ],
  });
}

function renderLeaguePlanPreviewEndingEmail(
  data: LeaguePlanPreviewEndingEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const when = data.daysLeft === 1
    ? displayString('email.leaguePlanPreviewEnding.tomorrow', undefined, language)
    : displayString('email.leaguePlanPreviewEnding.inDays', { count: String(data.daysLeft) }, language);
  const lead = displayString('email.leaguePlanPreviewEnding.lead', { league: data.leagueName, when, day: formatDay(data.endsAt, context) }, language);
  const limits = [
    ...(data.freeEntriesPerContest === null ? [] : [displayString('email.leaguePlanPreviewEnding.entriesPerContest', { count: data.freeEntriesPerContest.toLocaleString('en-US') }, language)]),
    ...(data.freeSportsLeaguesPerYear === null ? [] : [displayString('email.leaguePlanPreviewEnding.sportsLeaguesPerYear', { count: data.freeSportsLeaguesPerYear.toLocaleString('en-US') }, language)]),
  ];
  const after = limits.length === 0
    ? displayString('email.leaguePlanPreviewEnding.after', { league: data.leagueName }, language)
    : displayString('email.leaguePlanPreviewEnding.afterWithLimits', { league: data.leagueName, limits: listOf(limits, 'conjunction', language) }, language);
  const kept = displayString('email.leaguePlanPreviewEnding.kept', undefined, language);
  const enjoy = displayString('email.leaguePlanPreviewEnding.enjoy', undefined, language);
  const seePlan = displayString('email.leaguePlanPreviewEnding.seePlan', undefined, language);
  return buildMessage(context, {
    templateKey: 'LEAGUE_PLAN_PREVIEW_ENDING',
    leagueName: data.leagueName,
    subject: displayString('email.leaguePlanPreviewEnding.subject', { league: possessive(data.leagueName, language), when }, language),
    preheader: lead,
    title: displayString('email.leaguePlanPreviewEnding.title', undefined, language),
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(escapeHtml(lead)),
      paragraph(escapeHtml(after)),
      paragraph(escapeHtml(kept)),
      paragraph(escapeHtml(enjoy)),
      button(seePlan, data.planUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      lead,
      '',
      after,
      '',
      kept,
      '',
      enjoy,
      '',
      `${seePlan}: ${data.planUrl}`,
    ],
  });
}

function renderSquadOwnerInviteEmail(
  data: SquadOwnerInviteEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const expiresLine = formatOptionalDay(data.expiresAt, context);
  const invitedKey = data.soleOwner ? 'email.squadOwnerInvite.invitedToOwn' : 'email.squadOwnerInvite.invitedToCoOwn';
  const intro = displayString(invitedKey, { inviter: data.inviterName, team: data.squadName, league: data.leagueName }, language);
  const shared = data.soleOwner ? [] : [displayString('email.squadOwnerInvite.shared', undefined, language)];
  const accept = displayString('email.squadOwnerInvite.accept', undefined, language);
  const details: Array<[string, string]> = [
    [displayString('email.common.leagueCode', undefined, language), data.leagueCode],
    [displayString('email.common.inviteEmail', undefined, language), data.recipientEmail],
    ...(expiresLine ? ([[displayString('email.common.expires', undefined, language), expiresLine]] as Array<[string, string]>) : []),
  ];
  return buildMessage(context, {
    templateKey: 'SQUAD_OWNER_INVITE',
    leagueName: data.leagueName,
    subject: displayString(data.soleOwner ? 'email.squadOwnerInvite.subjectOwn' : 'email.squadOwnerInvite.subjectCoOwn', { inviter: data.inviterName, team: data.squadName }, language),
    preheader: intro,
    title: displayString(data.soleOwner ? 'email.squadOwnerInvite.titleOwn' : 'email.squadOwnerInvite.titleCoOwn', undefined, language),
    bodyBlocks: [
      paragraph(displayString(invitedKey, { inviter: escapeHtml(data.inviterName), team: strong(data.squadName), league: strong(data.leagueName) }, language)),
      ...shared.map((line) => paragraph(escapeHtml(line))),
      detailList(details),
      button(accept, data.inviteUrl),
    ].join(''),
    textLines: [
      intro,
      ...shared,
      ...details.map(([label, value]) => `${label}: ${value}`),
      `${accept}: ${data.inviteUrl}`,
    ],
  });
}

function renderSquadOwnerAddedEmail(
  data: SquadOwnerAddedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const addedKey = data.soleOwner ? 'email.squadOwnerAdded.madeOwner' : 'email.squadOwnerAdded.addedCoOwner';
  const added = displayString(addedKey, { inviter: data.inviterName, team: data.squadName, league: data.leagueName }, language);
  const shared = data.soleOwner ? [] : [displayString('email.squadOwnerAdded.shared', undefined, language)];
  const leagueCode = displayString('email.common.leagueCode', undefined, language);
  const openLeague = displayString('email.common.openLeague', undefined, language);
  return buildMessage(context, {
    templateKey: 'SQUAD_OWNER_ADDED',
    leagueName: data.leagueName,
    subject: displayString(data.soleOwner ? 'email.squadOwnerAdded.subjectOwn' : 'email.squadOwnerAdded.subjectCoOwn', { team: data.squadName }, language),
    preheader: added,
    title: displayString(data.soleOwner ? 'email.squadOwnerAdded.titleOwn' : 'email.squadOwnerAdded.titleCoOwn', undefined, language),
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(displayString(addedKey, { inviter: escapeHtml(data.inviterName), team: strong(data.squadName), league: strong(data.leagueName) }, language)),
      ...shared.map((line) => paragraph(escapeHtml(line))),
      detailList([[leagueCode, data.leagueCode]]),
      button(openLeague, data.leagueHomeUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      added,
      ...shared,
      `${leagueCode}: ${data.leagueCode}`,
      `${openLeague}: ${data.leagueHomeUrl}`,
    ],
  });
}

/**
 * A receipt's content: its sections, and when its picks can still change or why they can't. A
 * receipt for an entry nobody submitted (a sweepstakes draw, a squares draw) says what happened
 * instead of "was submitted".
 */
function entryReceiptContent(receipt: EntryReceipt, dates: EmailReaderStyle): {
  sections: Array<{ title: string; rows: Array<[string, string]> }>;
  changeLine: string;
  kind: 'submitted' | 'quickPicked' | 'numbersDrawn';
} {
  const { language } = dates;
  switch (receipt.kind) {
    case EntryReceiptKind.LINEUP:
      return {
        sections: [{
          title: displayString('email.contestEntryCompleted.selections', undefined, language),
          rows: [
            ...receipt.tiers.map((tier): [string, string] => [
              tier.tierName,
              tier.participantNames.length > 0 ? tier.participantNames.join(', ') : displayString('email.contestEntryCompleted.noSelections', undefined, language),
            ]),
            ...(receipt.budget === undefined
              ? []
              : [[
                displayString('email.contestEntryCompleted.salary', undefined, language),
                displayString('email.contestEntryCompleted.salaryOfCap', { spent: formatDollars(receipt.budget.spent), cap: formatDollars(receipt.budget.salaryCap) }, language),
              ] as [string, string]]),
          ],
        }],
        changeLine: receipt.changeUntil === null
          ? displayString('email.contestEntryCompleted.changePicksUntilFirstGame', undefined, language)
          : displayString('email.contestEntryCompleted.changePicksUntil', { day: formatDay(receipt.changeUntil, dates) }, language),
        kind: 'submitted',
      };
    case EntryReceiptKind.GAME_PICKS:
      return {
        sections: [{
          title: displayString('email.contestEntryCompleted.eventPicks', { event: receipt.eventName }, language),
          rows: receipt.games.map((game): [string, string] => [
            game.matchup,
            game.confidence === undefined ? game.pick : displayString('email.contestEntryCompleted.pickWithConfidence', { pick: game.pick, confidence: String(game.confidence) }, language),
          ]),
        }],
        changeLine: displayString('email.contestEntryCompleted.changeEachPick', undefined, language),
        kind: 'submitted',
      };
    case EntryReceiptKind.BRACKET:
      return {
        sections: [{
          title: displayString('email.contestEntryCompleted.eventBracket', { event: receipt.eventName }, language),
          rows: receipt.rounds.map((round): [string, string] => [round.name, round.picks.join(', ')]),
        }],
        changeLine: receipt.changeUntil === null
          ? displayString('email.contestEntryCompleted.changeBracketUntilFirstGame', undefined, language)
          : displayString('email.contestEntryCompleted.changeBracketUntil', { day: formatDay(receipt.changeUntil, dates) }, language),
        kind: 'submitted',
      };
    case EntryReceiptKind.SURVIVOR: {
      const onlyPick = soleItem(receipt.picks);
      return {
        sections: [{
          title: displayString('email.contestEntryCompleted.survivorPicks', { event: receipt.eventName, count: receipt.picks.length }, language),
          rows: receipt.picks.map((pick): [string, string] => [pick.team, displayString('email.contestEntryCompleted.survivorGame', { matchup: pick.matchup, day: formatDay(pick.kickoff, dates) }, language)]),
        }],
        changeLine: onlyPick !== undefined
          ? displayString('email.contestEntryCompleted.changePickUntil', { day: formatDay(onlyPick.kickoff, dates) }, language)
          : displayString('email.contestEntryCompleted.changeEachPick', undefined, language),
        kind: 'submitted',
      };
    }
    case EntryReceiptKind.QUICK_PICK:
      return {
        sections: [{
          title: displayString('email.contestEntryCompleted.yourPicks', undefined, language),
          rows: receipt.picks.map((pick, index): [string, string] => [displayString('email.contestEntryCompleted.pickNumber', { number: String(index + 1) }, language), pick]),
        }],
        changeLine: displayString('email.contestEntryCompleted.quickPickNoChange', undefined, language),
        kind: 'quickPicked',
      };
    case EntryReceiptKind.SQUARES:
      return {
        sections: [{
          title: displayString('email.contestEntryCompleted.yourBoxes', undefined, language),
          rows: receipt.boxes.map((box, index): [string, string] => [
            displayString('email.contestEntryCompleted.boxNumber', { number: String(index + 1) }, language),
            displayString('email.contestEntryCompleted.box', {
              rowTeam: receipt.rowTeam ?? displayString('email.contestEntryCompleted.away', undefined, language),
              row: String(box.rowNumber),
              columnTeam: receipt.columnTeam ?? displayString('email.contestEntryCompleted.home', undefined, language),
              column: String(box.columnNumber),
            }, language),
          ]),
        }],
        changeLine: displayString('email.contestEntryCompleted.squaresHowToWin', undefined, language),
        kind: 'numbersDrawn',
      };
  }
}

/** A receipt's subject and lead sentence, by how the entry got its picks. */
const RECEIPT_WORDING = {
  submitted: { subject: 'email.contestEntryCompleted.subjectSubmitted', lead: 'email.contestEntryCompleted.submitted' },
  quickPicked: { subject: 'email.contestEntryCompleted.subjectQuickPick', lead: 'email.contestEntryCompleted.quickPicked' },
  numbersDrawn: { subject: 'email.contestEntryCompleted.subjectSquares', lead: 'email.contestEntryCompleted.numbersDrawn' },
} as const;

function renderContestEntryCompletedEmail(
  data: ContestEntryCompletedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const submittedLine = formatDateTime(data.submittedAt, context);
  const { sections, changeLine, kind } = entryReceiptContent(data.receipt, context);
  const wording = RECEIPT_WORDING[kind];
  const subject = displayString(wording.subject, { contest: data.contestName }, language);
  const league = displayString('email.common.league', undefined, language);
  const playingAs = displayString('email.common.playingAs', undefined, language);
  const submitted = displayString('email.contestEntryCompleted.submittedAt', undefined, language);
  const tiebreaker = displayString('email.contestEntryCompleted.tiebreaker', undefined, language);
  const review = displayString('email.contestEntryCompleted.reviewEntry', undefined, language);
  const bodyBlocks = [
    paragraph(displayString(wording.lead, { name: escapeHtml(data.userName), entry: strong(data.entryName), contest: strong(data.contestName) }, language)),
    detailList([
      [league, data.leagueName],
      [playingAs, data.teamName],
      [displayString('email.contestEntryCompleted.entry', undefined, language), data.entryName],
      ...(submittedLine ? ([[submitted, submittedLine]] as Array<[string, string]>) : []),
      ...(data.tiebreaker ? ([[tiebreaker, data.tiebreaker]] as Array<[string, string]>) : []),
    ]),
    ...sections.flatMap((section) => [sectionTitle(section.title), detailList(section.rows)]),
    paragraph(escapeHtml(changeLine)),
    button(review, data.entryUrl),
  ].join('');
  const textLines = [
    displayString(wording.lead, { name: data.userName, entry: data.entryName, contest: data.contestName }, language),
    `${league}: ${data.leagueName}`,
    `${playingAs}: ${data.teamName}`,
    ...(submittedLine ? [`${submitted}: ${submittedLine}`] : []),
    ...(data.tiebreaker ? [`${tiebreaker}: ${data.tiebreaker}`] : []),
    ...sections.flatMap((section) => [`${section.title}:`, ...section.rows.map(([label, value]) => `- ${label}: ${value}`)]),
    changeLine,
    `${review}: ${data.entryUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'CONTEST_ENTRY_COMPLETED',
    subject,
    preheader: displayString('email.contestEntryCompleted.preheader', { contest: data.contestName }, language),
    title: displayString('email.contestEntryCompleted.title', undefined, language),
    leagueName: data.leagueName,
    eventStrip: { event: data.event, line: formatDay(data.event.startsAt, context) },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks,
    textLines,
  });
}

function renderContestStartedSummaryEmail(
  data: ContestStartedSummaryEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const subject = displayString('email.contestStartedSummary.subject', { contest: data.contestName }, language);
  const entries = displayString('email.common.entries', { count: data.entryCount }, language);
  const intro = displayString('email.contestStartedSummary.intro', { contest: data.contestName, entries }, language);
  const followAlong = data.hasEntry
    ? null
    : displayString('email.contestStartedSummary.followAlong', undefined, language);
  // The live email lists no entries (Derek, 2026-10-21): the leaderboard has them.
  const stats: Array<[string, string]> = [
    [displayString('email.contestStartedSummary.entries', undefined, language), String(data.entryCount)],
    [displayString('email.contestStartedSummary.format', undefined, language), data.format.name],
    ...(data.eventFormat ? ([[displayString('email.contestStartedSummary.event', undefined, language), data.eventFormat]] as Array<[string, string]>) : []),
  ];
  const action = displayString('email.contestStartedSummary.watchLeaderboard', undefined, language);
  const bodyBlocks = [
    paragraph(displayString('email.contestStartedSummary.intro', { contest: strong(data.contestName), entries: escapeHtml(entries) }, language)),
    statRow(stats),
    paragraph(escapeHtml(data.rules)),
    ...(followAlong ? [paragraph(escapeHtml(followAlong))] : []),
    button(action, data.leaderboardUrl),
  ].join('');
  const textLines = [
    intro,
    '',
    ...stats.map(([label, value]) => `${label}: ${value}`),
    data.rules,
    ...(followAlong ? ['', followAlong] : []),
    '',
    `${action}: ${data.leaderboardUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'CONTEST_STARTED_SUMMARY',
    subject,
    preheader: intro,
    title: displayString('email.contestStartedSummary.title', undefined, language),
    leagueName: data.leagueName,
    eventHeader: data.event,
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks,
    textLines,
  });
}

function renderContestOpenedEmail(
  data: ContestOpenedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const subject = displayString('email.contestOpened.subject', { contest: data.contestName }, language);
  // When picks close, to the minute: an entry made the evening before a start is still in time. A
  // round not scheduled yet closes at its first game, whenever that is.
  const closesLine = data.closesAt === null ? displayString('email.contestOpened.beforeFirstGameOnceTimed', undefined, language) : formatInstant(data.closesAt, context);
  const closesLabel = data.events.length === 1
    ? displayString('email.common.picksClose', undefined, language)
    : displayString('email.contestOpened.firstPicksClose', undefined, language);
  const intro = displayString('email.contestOpened.intro', { contest: data.contestName, league: data.leagueName }, language);
  // A season's events after the first, which the header doesn't name.
  const laterEvents = data.events.slice(1).map((event) => displayString('email.contestOpened.laterEvent', { event: event.name, day: formatDay(event.startsAt, context) }, language));
  const laterTitle = displayString('email.contestOpened.then', undefined, language);
  const enter = displayString('email.contestOpened.enterContest', undefined, language);
  const bodyBlocks = [
    paragraph(greeting(data.userName, language, escapeHtml)),
    paragraph(displayString('email.contestOpened.intro', { contest: strong(data.contestName), league: strong(data.leagueName) }, language)),
    contestCard(data.format, data.contestName, data.rules, data.entriesPerMember),
    ...(laterEvents.length > 0 ? [sectionTitle(laterTitle), ...laterEvents.map((line) => paragraph(escapeHtml(line)))] : []),
    goldBand(closesLabel, closesLine),
    button(enter, data.contestUrl),
  ].join('');
  const textLines = [
    greeting(data.userName, language),
    '',
    intro,
    '',
    ...contestCardLines(data.format, data.contestName, data.rules, data.entriesPerMember),
    ...(laterEvents.length > 0 ? ['', `${laterTitle}:`, ...laterEvents] : []),
    '',
    `${closesLabel}: ${closesLine}`,
    `${enter}: ${data.contestUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'CONTEST_OPENED',
    subject,
    preheader: displayString('email.contestOpened.preheader', {
      contest: data.contestName,
      closes: closesLabel,
      when: data.closesAt === null ? displayString('email.contestOpened.beforeFirstGameOnceTimedInSentence', undefined, language) : closesLine,
    }, language),
    title: displayString('email.contestOpened.title', undefined, language),
    leagueName: data.leagueName,
    eventHeader: data.event,
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks,
    textLines,
  });
}

/** What a reminder says to its reader, by why it goes to them. */
function entryReminderWording(data: ContestEntryReminderEmailData, language: string | undefined): {
  subject: string;
  title: string;
  message: string;
  closesLabel: string;
  action: string;
} {
  const { standing } = data;
  const contest = data.contestName;
  const picksClose = displayString('email.common.picksClose', undefined, language);
  const makeYourPicks = displayString('email.common.makeYourPicks', undefined, language);
  if (data.openedSlotName !== null) {
    const slot = data.openedSlotName;
    return {
      subject: displayString('email.contestEntryReminder.slotOpenSubject', { slot, contest }, language),
      title: displayString('email.contestEntryReminder.slotOpenTitle', { slot }, language),
      message: displayString('email.contestEntryReminder.slotOpenMessage', { slot, contest }, language),
      closesLabel: picksClose,
      action: makeYourPicks,
    };
  }
  const picksCloseSoon = {
    subject: displayString('email.contestEntryReminder.picksSubject', { contest }, language),
    title: displayString('email.contestEntryReminder.picksTitle', undefined, language),
    closesLabel: picksClose,
    action: makeYourPicks,
  };
  const event = data.event.eventName;
  switch (standing.kind) {
    case EntryReminderKind.NOT_JOINED:
      return {
        subject: displayString('email.contestEntryReminder.notJoinedSubject', { contest }, language),
        title: displayString('email.contestEntryReminder.notJoinedTitle', undefined, language),
        message: displayString('email.contestEntryReminder.notJoinedMessage', { contest }, language),
        closesLabel: displayString('email.contestEntryReminder.entriesClose', undefined, language),
        action: displayString('email.contestEntryReminder.joinContest', undefined, language),
      };
    case EntryReminderKind.NO_BOX:
      return {
        subject: displayString('email.contestEntryReminder.noBoxSubject', { contest }, language),
        title: displayString('email.contestEntryReminder.noBoxTitle', undefined, language),
        message: displayString('email.contestEntryReminder.noBoxMessage', { contest }, language),
        closesLabel: displayString('email.contestEntryReminder.gameStarts', undefined, language),
        action: displayString('email.contestEntryReminder.claimBoxes', undefined, language),
      };
    case EntryReminderKind.DRAFT:
      return {
        ...picksCloseSoon,
        message: standing.drafts > 1
          ? displayString('email.contestEntryReminder.drafts', { count: String(standing.drafts), event }, language)
          : standing.progress === undefined
            ? displayString('email.contestEntryReminder.draft', { event }, language)
            : displayString('email.contestEntryReminder.draftProgress', { event, made: String(standing.progress.made), of: String(standing.progress.of) }, language),
      };
    case EntryReminderKind.NOT_ENTERED:
      return { ...picksCloseSoon, message: displayString('email.contestEntryReminder.notEntered', { contest, event }, language) };
  }
}

/**
 * Emails sent less than this long before a moment give its time; ones sent further ahead give
 * only its date (Derek, #1039).
 */
const SAME_DAY_HOURS = 24;

/** How long a reminder's countdown says is left: "3 hours", "1 day", "2 days". */
function timeLeft(hoursBefore: number, language: string | undefined): string {
  if (hoursBefore < SAME_DAY_HOURS) return displayString('email.contestEntryReminder.hoursLeft', { count: hoursBefore }, language);
  return displayString('email.contestEntryReminder.daysLeft', { count: Math.round(hoursBefore / SAME_DAY_HOURS) }, language);
}

function renderContestEntryReminderEmail(
  data: ContestEntryReminderEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  // The opened notice gives the closing time to the minute however far ahead it is.
  const closesLine = data.hoursBefore < SAME_DAY_HOURS || data.openedSlotName !== null
    ? formatInstant(data.closesAt, context)
    : formatDay(data.closesAt, context);
  const wording = entryReminderWording(data, language);
  const countdownLabel = displayString('email.contestEntryReminder.closesIn', { label: wording.closesLabel }, language);
  const left = timeLeft(data.hoursBefore, language);
  const soFar = displayString('email.contestEntryReminder.soFar', { count: data.entryCount }, language);
  const bodyBlocks = [
    countdown(countdownLabel, left, closesLine),
    paragraph(greeting(data.userName, language, escapeHtml)),
    paragraph(escapeHtml(wording.message)),
    contestCard(data.format, data.contestName, data.rules, soFar),
    button(wording.action, data.contestUrl),
  ].join('');
  const textLines = [
    `${countdownLabel} ${left}: ${closesLine}`,
    '',
    greeting(data.userName, language),
    '',
    wording.message,
    '',
    ...contestCardLines(data.format, data.contestName, data.rules, soFar),
    '',
    `${wording.action}: ${data.contestUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'CONTEST_ENTRY_REMINDER',
    subject: wording.subject,
    preheader: displayString('email.contestEntryReminder.preheader', { label: wording.closesLabel, when: closesLine }, language),
    title: wording.title,
    leagueName: data.leagueName,
    eventStrip: { event: data.event, line: formatDay(data.event.startsAt, context) },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks,
    textLines,
  });
}

/** What a standings email is called and how it opens, by what it reports on. */
function standingsWording(data: ContestStandingsEmailData, language: string | undefined): { subject: string; title: string; lead: string } {
  const { moment } = data;
  const contest = data.contestName;
  const standsNow = displayString('email.contestStandings.standsNow', { contest }, language);
  switch (moment.kind) {
    case StandingsMomentKind.ROUND: {
      const round = String(moment.roundNumber);
      return {
        subject: displayString('email.contestStandings.roundSubject', { round, contest }, language),
        title: displayString('email.contestStandings.roundTitle', { round }, language),
        lead: displayString('email.contestStandings.roundLead', { contest, round, event: moment.eventName }, language),
      };
    }
    case StandingsMomentKind.EVENT: {
      const event = listOf(moment.eventNames, 'conjunction', language);
      return {
        subject: displayString('email.contestStandings.afterSubject', { event, contest }, language),
        title: displayString('email.contestStandings.resultsTitle', { event }, language),
        lead: `${describeDone(moment.eventNames, language)} ${standsNow}`,
      };
    }
    case StandingsMomentKind.PICK_EM_WEEK: {
      const names = moment.weeks.map((week) => week.name);
      const event = listOf(names, 'conjunction', language);
      return {
        subject: displayString('email.contestStandings.afterSubject', { event, contest }, language),
        title: displayString('email.contestStandings.resultsTitle', { event }, language),
        lead: [describeDone(names, language), ...moment.weeks.map((week) => describeWeekWinners(week, language)), standsNow]
          .filter((sentence) => sentence !== null)
          .join(' '),
      };
    }
    case StandingsMomentKind.BRACKET_ROUND:
      return {
        subject: displayString('email.contestStandings.afterSubject', { event: moment.roundName, contest }, language),
        title: displayString('email.contestStandings.resultsTitle', { event: moment.roundName }, language),
        lead: `${displayString('email.contestStandings.bracketRoundDone', { round: moment.roundName, event: moment.eventName }, language)} ${standsNow}`,
      };
    case StandingsMomentKind.SURVIVOR_WEEK: {
      const event = listOf(moment.weekNames, 'conjunction', language);
      return {
        subject: displayString('email.contestStandings.afterSubject', { event, contest }, language),
        title: displayString('email.contestStandings.resultsTitle', { event }, language),
        lead: `${describeDone(moment.weekNames, language)} ${displayString('email.contestStandings.stillIn', {
          count: moment.stillIn,
          entries: displayString('email.common.entries', { count: data.entryCount }, language),
          contest,
        }, language)}`,
      };
    }
  }
}

/** "Week 5 is done.", or "Week 4 and Week 5 are done." */
function describeDone(names: readonly string[], language: string | undefined): string {
  return displayString('email.contestStandings.eventDone', { event: listOf(names, 'conjunction', language), count: names.length }, language);
}

/** "Eagle Eyes won Week 5."; null when nobody did. Entries go by their names alone (#1564). */
function describeWeekWinners(week: StandingsPickEmWeek, language: string | undefined): string | null {
  const names = week.winners.map((winner) => winner.entryName);
  if (names.length === 0) return null;
  if (names.length === 1) return displayString('email.contestStandings.weekWinner', { winner: names[0] ?? '', week: week.name }, language);
  return displayString('email.contestStandings.weekTie', { winners: listOf(names, 'conjunction', language), week: week.name }, language);
}

/** The heading over the contest's leaders, by how its entries are scored. */
function standingsLeadersTitle(data: ContestStandingsEmailData, language: string | undefined): string {
  const partial = data.top.length < data.entryCount;
  const counts = { shown: String(data.top.length), count: String(data.entryCount) };
  const shown = partial
    ? displayString('email.contestStandings.topOf', counts, language)
    : displayString('email.contestStandings.standings', undefined, language);
  switch (data.moment.kind) {
    case StandingsMomentKind.PICK_EM_WEEK:
      return partial
        ? displayString('email.contestStandings.seasonTopOf', counts, language)
        : displayString('email.contestStandings.seasonStandings', undefined, language);
    case StandingsMomentKind.BRACKET_ROUND:
      return displayString('email.contestStandings.byPoints', { shown }, language);
    case StandingsMomentKind.SURVIVOR_WEEK:
      return displayString('email.contestStandings.byWeeksSurvived', { shown }, language);
    case StandingsMomentKind.ROUND:
    case StandingsMomentKind.EVENT:
      return shown;
  }
}

/** "Chalk Talk: your champion, Duke, is still alive, with 96 points possible." */
function describeChampion(champion: StandingsChampion, language: string | undefined): string {
  return displayString(champion.alive ? 'email.contestStandings.championAlive' : 'email.contestStandings.championOut', {
    entry: champion.entryName,
    team: champion.team,
    points: String(champion.maxPossiblePoints),
  }, language);
}

/** "Lucky Picks is out: Chicago didn't win in Week 5." The week it went out in, a playoff round by its own name. */
function describeElimination(out: StandingsElimination, language: string | undefined): string {
  return out.team === null
    ? displayString('email.contestStandings.outNoPick', { entry: out.entryName, when: out.weekName }, language)
    : displayString('email.contestStandings.outLost', { entry: out.entryName, team: out.team, when: out.weekName }, language);
}

/** "up 2", "down 1", "no change"; null with nothing to compare with. */
function describeMovement(movement: number | null, language: string | undefined): string | null {
  if (movement === null) return null;
  if (movement === 0) return displayString('email.common.noChange', undefined, language);
  return movement > 0
    ? displayString('email.common.movedUp', { count: String(movement) }, language)
    : displayString('email.common.movedDown', { count: String(-movement) }, language);
}

/** "▲2", "▼1", "="; blank with nothing to compare with. */
function movementMark(movement: number | null): string {
  if (movement === null) return '';
  if (movement === 0) return '=';
  return movement > 0 ? `▲${String(movement)}` : `▼${String(-movement)}`;
}

/** "T2, -6", with a dash for a part not decided. */
function formatEventResult(result: { place: string | null; score: string | null }): string {
  return `${result.place ?? '-'}, ${result.score ?? '-'}`;
}

function standingsTextLine(line: StandingsLine, language: string | undefined): string {
  const movement = describeMovement(line.movement, language);
  const name = { place: line.place ?? '-', entry: line.entryName };
  return [
    line.isYours ? displayString('email.common.standingsLineYours', name, language) : displayString('email.common.standingsLine', name, language),
    line.score ?? displayString('email.common.noScoreYet', undefined, language),
    ...(line.isOut ? [displayString('email.common.out', undefined, language)] : []),
    ...(line.eventResult ? [displayString('email.common.thisEventText', { result: formatEventResult(line.eventResult) }, language)] : []),
    ...(movement ? [movement] : []),
  ].join(', ') + (line.entryUrl ? ` <${line.entryUrl}>` : '');
}

/** The colour of a movement mark: green up, red down, grey otherwise. */
function movementColor(movement: number | null): string {
  if (movement === null || movement === 0) return EMAIL_THEME.muted;
  return movement > 0 ? EMAIL_THEME.green : EMAIL_THEME.red;
}

/** Entries by place; the reader's rows are tinted gold and marked "YOU". */
function standingsTable(lines: StandingsLine[], language: string | undefined): string {
  const cell = `padding:10px 12px;border-top:1px solid ${EMAIL_THEME.subtleBorder};font-size:14px;line-height:1.4;color:${EMAIL_THEME.navy};vertical-align:top;`;
  const youWord = escapeHtml(displayString('email.common.you', undefined, language));
  const outWord = escapeHtml(displayString('email.common.out', undefined, language));
  const rows = lines.map((line) => {
    const row = line.isYours ? `${cell}background:${EMAIL_THEME.goldTint};` : cell;
    const you = line.isYours ? ` <span style="font-size:12px;font-weight:700;color:${EMAIL_THEME.goldInk};">${youWord}</span>` : '';
    const eventResult = line.eventResult
      ? `<br><span style="font-size:12px;color:${EMAIL_THEME.muted};">${escapeHtml(displayString('email.common.thisEvent', { result: formatEventResult(line.eventResult) }, language))}</span>`
      : '';
    return `<tr>
        <td style="${row}font-weight:700;">${escapeHtml(line.place ?? '-')}</td>
        <td style="${row}">${line.entryUrl ? entryLink(line.entryName, line.entryUrl) : strong(line.entryName)}${you}${eventResult}</td>
        <td style="${row}text-align:right;font-weight:700;">${escapeHtml(line.score ?? '-')}${line.isOut ? `<br><span style="font-size:12px;font-weight:400;color:${EMAIL_THEME.muted};">${outWord}</span>` : ''}</td>
        <td style="${row}text-align:right;font-weight:700;color:${movementColor(line.movement)};">${escapeHtml(movementMark(line.movement))}</td>
      </tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;border:1px solid ${EMAIL_THEME.border};border-radius:12px;border-collapse:separate;border-spacing:0;overflow:hidden;">${rows}</table>`;
}

function renderContestStandingsEmail(
  data: ContestStandingsEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const wording = standingsWording(data, language);
  const { moment } = data;
  const nextRows: Array<[string, string]> = [];
  if (moment.kind === StandingsMomentKind.EVENT && moment.nextEvent) {
    const next = moment.nextEvent;
    nextRows.push([
      displayString('email.contestStandings.nextEvent', undefined, language),
      displayString('email.contestStandings.nextEventValue', { event: next.name, day: formatDay(next.startsAt, context) }, language),
    ]);
    if (next.picksCloseAt) nextRows.push([displayString('email.common.picksClose', undefined, language), formatDay(next.picksCloseAt, context)]);
  }
  if (moment.kind === StandingsMomentKind.BRACKET_ROUND && moment.nextRound) {
    nextRows.push([
      displayString('word.nextRound', undefined, language),
      displayString('email.contestStandings.nextEventValue', { event: moment.nextRound.name, day: formatDay(moment.nextRound.startsAt, context) }, language),
    ]);
  }
  if ((moment.kind === StandingsMomentKind.PICK_EM_WEEK || moment.kind === StandingsMomentKind.SURVIVOR_WEEK) && moment.nextWeek) {
    nextRows.push([
      displayString('word.nextWeek', undefined, language),
      displayString('email.contestStandings.nextWeekValue', { week: moment.nextWeek.name, day: formatDay(moment.nextWeek.firstKickoffAt, context) }, language),
    ]);
  }
  // Each pick'em week's leaders, under the week's own heading, oldest week first.
  const weekTables = (moment.kind === StandingsMomentKind.PICK_EM_WEEK ? moment.weeks : [])
    .filter((week) => week.weekLeaders.length > 0)
    .map((week) => ({
      title: week.weekLeaders.length < week.weekEntryCount
        ? displayString('email.contestStandings.weekLeadersTopOf', { event: week.name, shown: String(week.weekLeaders.length), count: String(week.weekEntryCount) }, language)
        : displayString('email.contestStandings.weekLeadersEveryone', { event: week.name }, language),
      lines: week.weekLeaders,
    }));
  const leadersTitle = standingsLeadersTitle(data, language);
  const personalLines: EntryNews[] = [
    ...data.out.map((out) => ({ ...out, sentence: describeElimination(out, language) })),
    ...data.champions.map((champion) => ({ ...champion, sentence: describeChampion(champion, language) })),
    ...data.cut.map((news) => ({ ...news, sentence: displayString('email.contestStandings.missedCut', { entry: news.entryName, names: news.names.join(', ') }, language) })),
  ];
  const picksAction = displayString('email.contestStandings.picksForNextWeek', undefined, language);
  const leaderboardAction = displayString('email.contestStandings.fullLeaderboard', undefined, language);
  const yoursTitle = displayString('email.common.yourEntries', { count: data.yours.length }, language);
  const yourBest = yourBestLine([...data.top, ...data.yours]);
  const placeNote = yourBest ? describePlaceMove(yourBest.movement, language) : null;
  const bodyBlocks = [
    paragraph(greeting(data.userName, language, escapeHtml)),
    paragraph(escapeHtml(wording.lead)),
    ...(yourBest ? [placeCallout(yourBest, placeNote, language)] : []),
    ...personalLines.map((line) => paragraph(entryNewsHtml(line))),
    ...weekTables.flatMap((table) => [sectionTitle(table.title), standingsTable(table.lines, language)]),
    sectionTitle(leadersTitle),
    standingsTable(data.top, language),
    ...(data.yours.length > 0 ? [sectionTitle(yoursTitle), standingsTable(data.yours, language)] : []),
    ...(nextRows.length > 0 ? [detailList(nextRows)] : []),
    ...(data.picksUrl ? [button(picksAction, data.picksUrl)] : []),
    button(leaderboardAction, data.leaderboardUrl),
  ].join('');
  const textLine = (line: StandingsLine): string => standingsTextLine(line, language);
  const textLines = [
    greeting(data.userName, language),
    '',
    wording.lead,
    ...(yourBest ? ['', placeCalloutLine(yourBest, placeNote, language)] : []),
    ...(personalLines.length > 0 ? ['', ...personalLines.map(entryNewsText)] : []),
    ...weekTables.flatMap((table) => ['', `${table.title}:`, ...table.lines.map(textLine)]),
    '',
    `${leadersTitle}:`,
    ...data.top.map(textLine),
    ...(data.yours.length > 0 ? ['', `${yoursTitle}:`, ...data.yours.map(textLine)] : []),
    ...(nextRows.length > 0 ? ['', ...nextRows.map(([label, value]) => `${label}: ${value}`)] : []),
    '',
    ...(data.picksUrl ? [`${picksAction}: ${data.picksUrl}`] : []),
    `${leaderboardAction}: ${data.leaderboardUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'CONTEST_STANDINGS',
    subject: wording.subject,
    preheader: wording.lead,
    title: wording.title,
    leagueName: data.leagueName,
    eventStrip: {
      event: data.event,
      line: displayString('email.contestStandings.strip', { contest: data.contestName, entries: displayString('email.common.entries', { count: data.entryCount }, language) }, language),
    },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks,
    textLines,
  });
}

/** "Chalk won." or "Chalk and Upsets tied for first."; null with no winner. Entries go by their names alone (#1564). */
function describeWinners(winners: readonly StandingsEntryName[], language: string | undefined): string | null {
  const names = winners.map((winner) => winner.entryName);
  if (names.length === 0) return null;
  if (names.length === 1) return displayString('email.contestResults.winner', { winner: names[0] ?? '' }, language);
  return displayString('email.contestResults.tie', { winners: listOf(names, 'conjunction', language) }, language);
}

/** "Chalk Talk wins", or "Chalk Talk and Upsets tie for first". */
function winnersHeadline(winners: readonly StandingsEntryName[], language: string | undefined): string {
  const names = winners.map((winner) => winner.entryName);
  if (names.length === 0) return displayString('email.contestResults.title', undefined, language);
  if (names.length === 1) return displayString('email.contestResults.headlineWinner', { winner: names[0] ?? '' }, language);
  return displayString('email.contestResults.headlineTie', { winners: listOf(names, 'conjunction', language) }, language);
}

/** Under the headline: the winners' squads and the winning score, "Sam · -17". */
function winnersLine(outcome: Extract<ContestResultsOutcome, { kind: typeof ContestResultsKind.SCORED }>, language: string | undefined): string {
  const squads = listOf([...new Set(outcome.winners.map((winner) => winner.squadName))], 'conjunction', language);
  const score = outcome.top[0]?.score ?? null;
  return score === null ? squads : `${squads} · ${score}`;
}

function renderContestResultsEmail(
  data: ContestResultsEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const { outcome } = data;
  const contest = data.contestName;
  if (outcome.kind === ContestResultsKind.NO_SCORES) {
    const lead = outcome.cancelledEvents.length === 0
      ? displayString('email.contestResults.endedLead', { contest }, language)
      : outcome.cancelledEvents.length === 1
        ? displayString('email.contestResults.cancelledLead', { event: outcome.cancelledEvents[0] ?? '', contest }, language)
        : displayString('email.contestResults.allCancelledLead', { contest }, language);
    const view = displayString('email.common.viewContest', undefined, language);
    return buildMessage(context, {
      templateKey: 'CONTEST_RESULTS',
      subject: displayString('email.contestResults.noScoresSubject', { contest }, language),
      preheader: lead,
      title: displayString('email.contestResults.noScoresTitle', undefined, language),
      leagueName: data.leagueName,
      bodyBlocks: [paragraph(greeting(data.userName, language, escapeHtml)), paragraph(escapeHtml(lead)), button(view, data.leaderboardUrl)].join(''),
      textLines: [greeting(data.userName, language), '', lead, '', `${view}: ${data.leaderboardUrl}`],
    });
  }
  const lead = [displayString('email.contestResults.over', { contest }, language), describeWinners(outcome.winners, language)].filter((sentence) => sentence !== null).join(' ');
  const tied = outcome.winners.length > 1;
  const congratulations: EntryNews[] = outcome.yourWins.map((win) => ({
    ...win,
    sentence: displayString(tied ? 'email.contestResults.congratulationsTie' : 'email.contestResults.congratulations', { team: win.squadName, contest, entry: win.entryName }, language),
  }));
  const leadersTitle = outcome.top.length < outcome.entryCount
    ? displayString('email.contestResults.finalTopOf', { shown: String(outcome.top.length), count: String(outcome.entryCount) }, language)
    : displayString('email.contestResults.finalStandings', undefined, language);
  const yoursTitle = displayString('email.common.yourEntries', { count: outcome.yours.length }, language);
  const yourBest = yourBestLine([...outcome.top, ...outcome.yours]);
  const placeNote = displayString('email.contestResults.yourFinalPlace', undefined, language);
  const finalLeaderboard = displayString('email.contestResults.finalLeaderboard', undefined, language);
  const textLine = (line: StandingsLine): string => standingsTextLine(line, language);
  const bodyBlocks = [
    paragraph(greeting(data.userName, language, escapeHtml)),
    ...congratulations.map((line) => paragraph(`<strong style="color:${EMAIL_THEME.navy};">${entryNewsHtml(line)}</strong>`)),
    paragraph(escapeHtml(lead)),
    ...(yourBest ? [placeCallout(yourBest, placeNote, language)] : []),
    sectionTitle(leadersTitle),
    standingsTable(outcome.top, language),
    ...(outcome.yours.length > 0 ? [sectionTitle(yoursTitle), standingsTable(outcome.yours, language)] : []),
    button(finalLeaderboard, data.leaderboardUrl),
  ].join('');
  const textLines = [
    greeting(data.userName, language),
    '',
    ...(congratulations.length > 0 ? [...congratulations.map(entryNewsText), ''] : []),
    lead,
    ...(yourBest ? ['', placeCalloutLine(yourBest, placeNote, language)] : []),
    '',
    `${leadersTitle}:`,
    ...outcome.top.map(textLine),
    ...(outcome.yours.length > 0 ? ['', `${yoursTitle}:`, ...outcome.yours.map(textLine)] : []),
    '',
    `${finalLeaderboard}: ${data.leaderboardUrl}`,
  ];
  return buildMessage(context, {
    templateKey: 'CONTEST_RESULTS',
    subject: displayString('email.contestResults.subject', { contest }, language),
    preheader: lead,
    title: displayString('email.contestResults.title', undefined, language),
    leagueName: data.leagueName,
    trophy: {
      eyebrow: displayString('email.contestResults.eyebrow', { contest }, language),
      headline: winnersHeadline(outcome.winners, language),
      line: winnersLine(outcome, language),
    },
    bodyBlocks,
    textLines,
  });
}

/** The subject, title and sentences an event change email says, by what happened. */
function contestEventChangeWording(data: ContestEventChangedEmailData, dates: EmailReaderStyle): { subject: string; title: string; sentences: string[] } {
  const { change } = data;
  const { language } = dates;
  const event = data.event.eventName;
  const contest = data.contestName;
  switch (change.kind) {
    case ContestEventChangeKind.RESCHEDULED:
      return {
        subject: displayString('email.contestEventChanged.movedSubject', { event }, language),
        title: displayString('email.contestEventChanged.movedTitle', undefined, language),
        sentences: [
          displayString('email.contestEventChanged.moved', { event, when: formatInstant(change.newStart, dates) }, language),
        ],
      };
    case ContestEventChangeKind.LOCK_MOVED: {
      const when = formatInstant(change.entriesCloseAt, dates);
      const { window } = change;
      return window.scope === PickWindowScope.SLOT
        ? {
          subject: displayString('email.contestEventChanged.slotDeadlineSubject', { slot: window.slotName, contest }, language),
          title: displayString('email.contestEventChanged.deadlineTitle', undefined, language),
          sentences: [
            displayString('email.contestEventChanged.slotEntriesNowClose', { slot: window.slotName, contest, when }, language),
            displayString('email.contestEventChanged.enterUntilThen', undefined, language),
          ],
        }
        : {
          subject: displayString('email.contestEventChanged.deadlineSubject', { contest }, language),
          title: displayString('email.contestEventChanged.deadlineTitle', undefined, language),
          sentences: [
            displayString('email.contestEventChanged.entriesNowClose', { contest, when }, language),
            displayString('email.contestEventChanged.enterUntilThen', undefined, language),
          ],
        };
    }
    case ContestEventChangeKind.CANCELLED:
      return {
        subject: displayString('email.contestEventChanged.cancelledSubject', { event }, language),
        title: displayString('email.contestEventChanged.cancelledTitle', undefined, language),
        sentences: [displayString('email.contestEventChanged.cancelled', { event, contest }, language)],
      };
    case ContestEventChangeKind.TIEBREAKER_GAME_CHANGED:
      return {
        subject: displayString('email.contestEventChanged.tiebreakerSubject', { slot: change.slotName }, language),
        title: displayString('email.contestEventChanged.tiebreakerTitle', undefined, language),
        sentences: [
          displayString('email.contestEventChanged.tiebreakerChanged', { slot: change.slotName, contest }, language),
          change.gameStartsAt === null
            ? displayString('email.contestEventChanged.guessStays', undefined, language)
            : displayString('email.contestEventChanged.guessStaysUntil', { when: formatInstant(change.gameStartsAt, dates) }, language),
        ],
      };
  }
}

/** The event strip's day line of an event change email: the start a move moved to, the event's start for a moved lock, none for the rest. */
function eventChangeStripLine(data: ContestEventChangedEmailData, context: EmailRenderContext): string | null {
  switch (data.change.kind) {
    case ContestEventChangeKind.RESCHEDULED:
      return formatDay(data.change.newStart, context);
    case ContestEventChangeKind.LOCK_MOVED:
      return formatDay(data.event.startsAt, context);
    case ContestEventChangeKind.CANCELLED:
    case ContestEventChangeKind.TIEBREAKER_GAME_CHANGED:
      return null;
  }
}

function renderContestEventChangedEmail(
  data: ContestEventChangedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const { subject, title, sentences } = contestEventChangeWording(data, context);
  const view = displayString('email.common.viewContest', undefined, language);
  return buildMessage(context, {
    templateKey: 'CONTEST_EVENT_CHANGED',
    subject,
    preheader: sentences[0] ?? subject,
    title,
    leagueName: data.leagueName,
    // A move, and a moved lock, show the event's day: a cancelled event never will.
    eventStrip: {
      event: data.event,
      line: eventChangeStripLine(data, context),
    },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      ...sentences.map((sentence) => paragraph(escapeHtml(sentence))),
      button(view, data.contestUrl),
    ].join(''),
    textLines: [greeting(data.userName, language), '', ...sentences, '', `${view}: ${data.contestUrl}`],
  });
}

function renderContestReopenedEmail(
  data: ContestReopenedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const closesLabel = displayString('email.common.picksClose', undefined, language);
  // To the minute: a postponement is often to later the same day, which the day alone can't say.
  const closesLine = formatInstant(data.closesAt, context);
  const newDay = formatDay(data.event.startsAt, context);
  const postponed = displayString('email.contestReopened.postponed', { event: data.event.eventName, day: newDay }, language);
  const reopened = displayString('email.contestReopened.reopened', { contest: data.contestName }, language);
  const makeYourPicks = displayString('email.common.makeYourPicks', undefined, language);
  return buildMessage(context, {
    templateKey: 'CONTEST_REOPENED',
    subject: displayString('email.contestReopened.subject', { event: data.event.eventName }, language),
    preheader: postponed,
    title: displayString('email.contestReopened.title', undefined, language),
    leagueName: data.leagueName,
    eventStrip: { event: data.event, line: newDay },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(escapeHtml(postponed)),
      paragraph(displayString('email.contestReopened.reopened', { contest: strong(data.contestName) }, language)),
      goldBand(closesLabel, closesLine),
      button(makeYourPicks, data.contestUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      postponed,
      reopened,
      '',
      `${closesLabel}: ${closesLine}`,
      `${makeYourPicks}: ${data.contestUrl}`,
    ],
  });
}

function renderContestResultsCorrectedEmail(
  data: ContestResultsCorrectedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const corrected = displayString('email.contestResultsCorrected.corrected', { slot: data.slotName, contest: data.contestName, slotAgain: data.slotName }, language);
  const counted = displayString('email.contestResultsCorrected.counted', undefined, language);
  const seeStandings = displayString('email.contestResultsCorrected.seeStandings', undefined, language);
  return buildMessage(context, {
    templateKey: 'CONTEST_RESULTS_CORRECTED',
    subject: displayString('email.contestResultsCorrected.subject', { contest: data.contestName }, language),
    preheader: corrected,
    title: displayString('email.contestResultsCorrected.title', undefined, language),
    leagueName: data.leagueName,
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(displayString('email.contestResultsCorrected.corrected', { slot: strong(data.slotName), contest: strong(data.contestName), slotAgain: escapeHtml(data.slotName) }, language)),
      paragraph(escapeHtml(counted)),
      button(seeStandings, data.leaderboardUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      corrected,
      counted,
      '',
      `${seeStandings}: ${data.leaderboardUrl}`,
    ],
  });
}

/** "Green Jackets won Masters Pick 6." or "Green Jackets and Azalea tied for Masters Pick 6." */
function previousWinnersSentence(previous: PreviousContestWinners, language: string | undefined): string {
  const { winners } = previous;
  return winners.length === 1
    ? displayString('email.common.previousWinner', { winner: winners.join(''), contest: previous.contestName }, language)
    : displayString('email.common.previousTie', { winners: listOf(winners, 'conjunction', language), contest: previous.contestName }, language);
}

function renderEventComingUpEmail(
  data: EventComingUpEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { event } = data;
  const { language } = context;
  const sentences = [
    displayString('email.eventComingUp.starts', { event: event.eventName, day: formatDay(event.startsAt, context), league: data.leagueName }, language),
    ...(data.released ? [] : [displayString('email.eventComingUp.notReleased', undefined, language)]),
  ];
  const setupsTitle = displayString('email.eventComingUp.waysToPlay', undefined, language);
  const lastYear = data.lastYear.map((previous) => previousWinnersSentence(previous, language));
  const lastYearTitle = displayString('email.common.lastYearIn', { league: data.leagueName }, language);
  const plan = displayString('email.eventComingUp.planContest', undefined, language);
  const howItWorks = displayString('email.eventComingUp.howItWorks', undefined, language);
  return buildMessage(context, {
    templateKey: 'EVENT_COMING_UP',
    subject: displayString('email.eventComingUp.subject', { event: event.eventName }, language),
    preheader: sentences[0] ?? event.eventName,
    title: displayString('email.eventComingUp.title', undefined, language),
    leagueName: data.leagueName,
    eventHeader: event,
    notAffiliatedWith: [event.sportLeagueName],
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      ...sentences.map((sentence) => paragraph(escapeHtml(sentence))),
      ...(data.setups.length > 0 ? [sectionTitle(setupsTitle), ...data.setups.map((tile) => contestTypeTile(tile, howItWorks))] : []),
      ...(lastYear.length > 0 ? [sectionTitle(lastYearTitle), ...lastYear.map((sentence) => paragraph(escapeHtml(sentence)))] : []),
      button(plan, data.contestsUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      ...sentences,
      ...(data.setups.length > 0 ? ['', `${setupsTitle}:`, ...data.setups.map(contestTypeTileLine)] : []),
      ...(lastYear.length > 0 ? ['', `${lastYearTitle}:`, ...lastYear] : []),
      '',
      `${plan}: ${data.contestsUrl}`,
    ],
  });
}

function renderEventReadyForContestsEmail(
  data: EventReadyForContestsEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { event } = data;
  const { language } = context;
  const intro = displayString('email.eventReadyForContests.intro', { event: event.eventName, league: data.leagueName }, language);
  const setupsTitle = displayString('email.eventReadyForContests.chooseWayToPlay', undefined, language);
  const lastYear = data.lastYear.map((previous) => previousWinnersSentence(previous, language));
  const lastYearTitle = displayString('email.common.lastYearIn', { league: data.leagueName }, language);
  const field = data.field === null ? null : displayString('email.eventReadyForContests.field', { field: data.field }, language);
  const seeEveryWayToPlay = displayString('email.common.seeEveryWayToPlay', undefined, language);
  const setUp = displayString('email.eventReadyForContests.setUp', undefined, language);
  return buildMessage(context, {
    templateKey: 'EVENT_READY_FOR_CONTESTS',
    subject: displayString('email.eventReadyForContests.subject', { event: event.eventName }, language),
    preheader: intro,
    title: displayString('email.eventReadyForContests.title', undefined, language),
    leagueName: data.leagueName,
    eventHeader: event,
    notAffiliatedWith: [event.sportLeagueName],
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(escapeHtml(intro)),
      ...(data.setups.length > 0 ? [sectionTitle(setupsTitle), ...data.setups.map((tile) => contestTypeTile(tile, setUp))] : []),
      ...(lastYear.length > 0 ? [sectionTitle(lastYearTitle), ...lastYear.map((sentence) => paragraph(escapeHtml(sentence)))] : []),
      button(seeEveryWayToPlay, data.eventPageUrl ?? data.contestTypesUrl),
      ...(field === null ? [] : [smallPrint(field)]),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      intro,
      ...(data.setups.length > 0 ? ['', `${setupsTitle}:`, ...data.setups.map(contestTypeTileLine)] : []),
      ...(lastYear.length > 0 ? ['', `${lastYearTitle}:`, ...lastYear] : []),
      '',
      `${seeEveryWayToPlay}: ${data.eventPageUrl ?? data.contestTypesUrl}`,
      ...(field === null ? [] : [field]),
    ],
  });
}

/** "Masters Tournament (PGA Tour), Apr 9, 2026, 8:00 AM EDT" */
function digestEventHeading(event: WeeklyDigestEvent, dates: EmailDateStyle): string {
  return `${eventWithSportLeague(event.eventName, event.sportLeagueName)}, ${formatDay(event.startsAt, dates)}`;
}

/** One digest event as a row: a small crop of its sport's picture, then its heading and state. */
function digestEventBlock(event: WeeklyDigestEvent, dates: EmailReaderStyle): string {
  const stateWords = enumLabel('DigestEventState', event.state, { locale: dates.language });
  const state = event.state === DigestEventState.READY
    ? `${escapeHtml(stateWords)}: <a href="${escapeAttribute(event.createContestUrl)}" style="color:${EMAIL_THEME.navy};">${escapeHtml(displayString('email.eventWeeklyDigest.createContest', undefined, dates.language))}</a>`
    : escapeHtml(stateWords);
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 16px;">
    <tr>
      <td width="120" style="width:120px;padding:0 16px 0 0;vertical-align:top;"><img src="${escapeAttribute(event.imageUrl)}" alt="" width="120" height="48" style="display:block;width:120px;height:48px;border:0;border-radius:6px;"></td>
      <td style="vertical-align:top;font-size:15px;line-height:1.5;color:${EMAIL_THEME.ink};">${digestEventTitle(event, dates)}<br>${state}</td>
    </tr>
  </table>`;
}

/** A digest event's heading in bold, a link to its event page when it has one. */
function digestEventTitle(event: WeeklyDigestEvent, dates: EmailDateStyle): string {
  const heading = strong(digestEventHeading(event, dates));
  return event.eventPageUrl === null
    ? heading
    : `<a href="${escapeAttribute(event.eventPageUrl)}" style="color:${EMAIL_THEME.navy};text-decoration:none;">${heading}</a>`;
}

function digestEventLines(event: WeeklyDigestEvent, dates: EmailReaderStyle): string[] {
  const stateWords = enumLabel('DigestEventState', event.state, { locale: dates.language });
  const state = event.state === DigestEventState.READY
    ? `${stateWords}. ${displayString('email.eventWeeklyDigest.createContest', undefined, dates.language)}: ${event.createContestUrl}`
    : stateWords;
  const page = event.eventPageUrl === null ? [] : [`${displayString('email.common.seeEveryWayToPlay', undefined, dates.language)}: ${event.eventPageUrl}`];
  return [digestEventHeading(event, dates), state, ...page];
}

function renderEventWeeklyDigestEmail(
  data: EventWeeklyDigestEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const count = data.thisWeek.length + data.nextWeek.length;
  const intro = displayString('email.eventWeeklyDigest.intro', { count }, language);
  const weeks = [
    { title: displayString('word.thisWeek', undefined, language), events: data.thisWeek },
    { title: displayString('word.nextWeek', undefined, language), events: data.nextWeek },
  ].filter((week) => week.events.length > 0);
  const leagueContests = displayString('email.eventWeeklyDigest.leagueContests', undefined, language);
  return buildMessage(context, {
    templateKey: 'EVENT_WEEKLY_DIGEST',
    subject: displayString('email.eventWeeklyDigest.subject', { league: data.leagueName, count }, language),
    preheader: intro,
    title: displayString('email.eventWeeklyDigest.title', undefined, language),
    leagueName: data.leagueName,
    notAffiliatedWith: [...new Set([...data.thisWeek, ...data.nextWeek].map((event) => event.sportLeagueName))],
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(escapeHtml(intro)),
      ...weeks.flatMap((week) => [sectionTitle(week.title), ...week.events.map((event) => digestEventBlock(event, context))]),
      button(leagueContests, data.contestsUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      intro,
      ...weeks.flatMap((week) => ['', `${week.title}:`, ...week.events.flatMap((event) => ['', ...digestEventLines(event, context)])]),
      '',
      `${leagueContests}: ${data.contestsUrl}`,
    ],
  });
}

function renderContestNotOpenEmail(
  data: ContestNotOpenEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const sentences = [
    displayString('email.contestNotOpen.stillDraft', { contest: data.contestName, when: formatInstant(data.closesAt, context) }, language),
    displayString('email.contestNotOpen.cantEnter', undefined, language),
  ];
  const openContest = displayString('email.contestNotOpen.openContest', undefined, language);
  return buildMessage(context, {
    templateKey: 'CONTEST_NOT_OPEN',
    leagueName: data.leagueName,
    subject: displayString('email.contestNotOpen.subject', { contest: data.contestName }, language),
    preheader: sentences.join(' '),
    title: displayString('email.contestNotOpen.title', undefined, language),
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      ...sentences.map((sentence) => paragraph(escapeHtml(sentence))),
      button(openContest, data.contestAdminUrl),
    ].join(''),
    textLines: [greeting(data.userName, language), '', ...sentences, '', `${openContest}: ${data.contestAdminUrl}`],
  });
}

function renderEventStillDraftEmail(
  data: EventStillDraftEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const startsIn = data.daysLeft === 1 ? 'within a day' : `in ${data.daysLeft} days`;
  const intro = `${data.eventName} starts ${startsIn} (${formatDay(data.startsAt, context)}) and is still a draft, so no league can set up a contest on it.`;
  const neededTitle = 'Still needed before release';
  const ready = 'It has everything it needs: release it.';
  return buildMessage(context, {
    templateKey: 'EVENT_STILL_DRAFT',
    subject: `Still in draft: ${data.eventName}`,
    preheader: intro,
    title: 'Event still in draft',
    bodyBlocks: [
      paragraph(`Hi ${escapeHtml(data.firstName)},`),
      paragraph(escapeHtml(intro)),
      ...(data.stillNeeded.length > 0
        ? [sectionTitle(neededTitle), `<ul style="margin:0 0 20px;padding-left:20px;font-size:16px;line-height:1.55;color:${EMAIL_THEME.ink};">${data.stillNeeded.map((item) => `<li style="margin:0 0 8px;">${escapeHtml(item)}</li>`).join('')}</ul>`]
        : [paragraph(escapeHtml(ready))]),
      button('Open event', data.eventAdminUrl),
    ].join(''),
    textLines: [
      `Hi ${data.firstName},`,
      '',
      intro,
      ...(data.stillNeeded.length > 0 ? ['', `${neededTitle}:`, ...data.stillNeeded.map((item) => `- ${item}`)] : [ready]),
      '',
      `Open event: ${data.eventAdminUrl}`,
    ],
  });
}

const CONTEST_STATE_WORDS: Readonly<Record<SlotResettleContestLine['state'], string>> = {
  RESETTLED: 'settled again',
  YEAR_CLOSED: 'its league closed that year, so its results stand',
  NOT_RESETTLED: 'not settled again',
};

function renderSlotResettledAutomaticallyEmail(
  data: SlotResettledAutomaticallyEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const what = `${data.slotName} of ${data.eventName}`;
  const { subject, title, intro } = {
    RESETTLED: {
      subject: `Re-settled automatically: ${what}`,
      title: 'Slot re-settled automatically',
      intro: `A result or a player's stats in ${what} changed after its contests settled, so the slot was settled again from the results stored now. The commissioners of any contest whose results changed were told.`,
    },
    CONTESTS_NOT_RESETTLED: {
      subject: `Re-settle needs you: ${what}`,
      title: 'Automatic Re-settle not finished',
      intro: `A correction to ${what} started an automatic Re-settle, but some of its contests were not settled again within a day. Its findings stay open: re-settle the slot from them once the cause is fixed.`,
    },
    SLOT_NOT_COMPLETE: {
      subject: `Re-settle needs you: ${what}`,
      title: 'Automatic Re-settle waiting',
      intro: `A correction to ${what} started an automatic Re-settle, but the slot's games have not completed it again for a day, so nothing was settled again. Its findings stay open.`,
    },
  }[data.outcome];
  const contestsTitle = 'Contests on the slot';
  const lineOf = (contest: SlotResettleContestLine) => `${contest.contestName} (${contest.leagueName}): ${CONTEST_STATE_WORDS[contest.state]}`;
  return buildMessage(context, {
    templateKey: 'SLOT_RESETTLED_AUTOMATICALLY',
    subject,
    preheader: intro,
    title,
    bodyBlocks: [
      paragraph(`Hi ${escapeHtml(data.firstName)},`),
      paragraph(escapeHtml(intro)),
      ...(data.contests.length > 0
        ? [sectionTitle(contestsTitle), `<ul style="margin:0 0 20px;padding-left:20px;font-size:16px;line-height:1.55;color:${EMAIL_THEME.ink};">${data.contests.map((contest) => `<li style="margin:0 0 8px;">${escapeHtml(lineOf(contest))}</li>`).join('')}</ul>`]
        : []),
      button('Open event', data.eventAdminUrl),
    ].join(''),
    textLines: [
      `Hi ${data.firstName},`,
      '',
      intro,
      ...(data.contests.length > 0 ? ['', `${contestsTitle}:`, ...data.contests.map((contest) => `- ${lineOf(contest)}`)] : []),
      '',
      `Open event: ${data.eventAdminUrl}`,
    ],
  });
}

function renderPasswordResetEmail(
  data: PasswordResetEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const subject = displayString('email.passwordReset.subject', { product: PRODUCT_NAME }, language);
  const expiryLine = displayString('email.passwordReset.expiry', { minutes: data.expiresInMinutes }, language);
  const choose = displayString('email.passwordReset.choose', undefined, language);
  const bodyBlocks = [
    paragraph(greeting(data.firstName, language, escapeHtml)),
    paragraph(displayString('email.passwordReset.request', { product: PRODUCT_NAME, username: strong(data.username) }, language)),
    button(choose, data.resetUrl),
    paragraph(escapeHtml(expiryLine)),
  ].join('');
  const textLines = [
    greeting(data.firstName, language),
    '',
    displayString('email.passwordReset.request', { product: PRODUCT_NAME, username: data.username }, language),
    '',
    `${choose}: ${data.resetUrl}`,
    '',
    expiryLine,
  ];

  return buildMessage(context, {
    templateKey: 'PASSWORD_RESET',
    subject,
    preheader: displayString('email.passwordReset.preheader', { minutes: data.expiresInMinutes }, language),
    title: displayString('email.passwordReset.title', undefined, language),
    bodyBlocks,
    textLines,
  });
}

function renderPasswordChangedEmail(
  data: PasswordChangedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const subject = displayString('email.passwordChanged.subject', { product: PRODUCT_NAME }, language);
  const changedSentence = displayString('email.passwordChanged.changed', { product: PRODUCT_NAME, username: data.username, when: formatInstant(data.changedAt, context) }, language);
  const bodyBlocks = [
    paragraph(greeting(data.firstName, language, escapeHtml)),
    paragraph(escapeHtml(changedSentence)),
    paragraph(escapeHtml(displayString('email.passwordChanged.ifNotYou', undefined, language))),
    button(displayString('email.passwordChanged.reset', undefined, language), data.forgotPasswordUrl),
  ].join('');
  const textLines = [
    greeting(data.firstName, language),
    '',
    changedSentence,
    '',
    displayString('email.passwordChanged.ifNotYouText', undefined, language),
    data.forgotPasswordUrl,
  ];

  return buildMessage(context, {
    templateKey: 'PASSWORD_CHANGED',
    subject,
    preheader: displayString('email.passwordChanged.preheader', { product: PRODUCT_NAME }, language),
    title: displayString('email.passwordChanged.title', undefined, language),
    bodyBlocks,
    textLines,
  });
}

function renderEmailChangedEmail(
  data: EmailChangedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const subject = displayString('email.emailChanged.subject', { product: PRODUCT_NAME }, language);
  const changed = { product: PRODUCT_NAME, username: data.username, email: data.newEmail, when: formatInstant(data.changedAt, context) };
  const changedSentence = data.changedBy === EmailChangedBy.ROOT_ADMIN
    ? displayString('email.emailChanged.changedByAdmin', changed, language)
    : displayString('email.emailChanged.changed', changed, language);
  const lastEmailSentence = displayString('email.emailChanged.lastEmail', { product: PRODUCT_NAME }, language);
  const undoSentence = displayString('email.emailChanged.undo', { count: data.undoDays }, language);
  const bodyBlocks = [
    paragraph(greeting(data.firstName, language, escapeHtml)),
    paragraph(escapeHtml(changedSentence)),
    paragraph(escapeHtml(lastEmailSentence)),
    paragraph(escapeHtml(undoSentence)),
    button(displayString('email.emailChanged.putBack', undefined, language), data.undoUrl),
  ].join('');
  const textLines = [
    greeting(data.firstName, language),
    '',
    changedSentence,
    '',
    lastEmailSentence,
    '',
    `${undoSentence} ${displayString('email.emailChanged.putBackText', undefined, language)}`,
    data.undoUrl,
  ];

  return buildMessage(context, {
    templateKey: 'EMAIL_CHANGED',
    subject,
    preheader: displayString('email.emailChanged.preheader', { product: PRODUCT_NAME, email: data.newEmail }, language),
    title: displayString('email.emailChanged.title', undefined, language),
    bodyBlocks,
    textLines,
  });
}

function renderEmailTestEmail(
  data: EmailTestEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const subject = `${PRODUCT_NAME} test email (${data.environment})`;
  const sentSentence = `${data.requestedBy} sent this test from the ${data.environment} Email settings on ${formatInstant(data.requestedAt, context)}.`;
  const workingSentence = 'It reached you, so email from this site is working.';
  return buildMessage(context, {
    templateKey: 'EMAIL_TEST',
    subject,
    preheader: workingSentence,
    title: 'Test email',
    bodyBlocks: [paragraph(escapeHtml(sentSentence)), paragraph(workingSentence)].join(''),
    textLines: [sentSentence, '', workingSentence],
  });
}

/**
 * A name's possessive, in the reader's language: `email.common.possessive`. English writes a name
 * ending in s with the apostrophe alone ("Casey Crushers'"), so that ending reads
 * `email.common.possessiveEndingInS`, which a language without the rule gives the same words.
 */
function possessive(name: string, language: string | undefined): string {
  // English-only rule: the trailing-s check picks between two keys; a translator whose language
  // forms possessives otherwise gives both keys the same words.
  return name.endsWith('s')
    ? displayString('email.common.possessiveEndingInS', { name }, language)
    : displayString('email.common.possessive', { name }, language);
}

/** "Hi Casey,", the name escaped for HTML when `escape` is given. */
function greeting(name: string, language: string | undefined, escape: (value: string) => string = (value) => value): string {
  return displayString('email.common.hi', { name: escape(name) }, language);
}

/** "A, B, and C" or "A, B, or C", joined as the reader's language joins a list. */
function listOf(items: readonly string[], type: 'conjunction' | 'disjunction', language: string | undefined): string {
  return new Intl.ListFormat(language ?? DEFAULT_DISPLAY_LOCALE, { style: 'long', type }).format(items);
}

/** "2026 NFL Cup: 2nd of 12, 180 points · Champion", the trophy in its display string. */
function yearInReviewPlaceLine(row: YearInReviewPlace, context: EmailRenderContext): string {
  const line = displayString('email.yearInReview.placeLine', { name: row.name, place: row.place, count: String(row.squadCount), points: row.points }, context.language);
  return row.trophy === null ? line : `${line} · ${enumLabel('CupTrophy', row.trophy, { locale: context.language })}`;
}

function renderYearInReviewEmail(
  data: YearInReviewEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { language } = context;
  const year = String(data.year);
  const lead = displayString('email.yearInReview.lead', { team: data.squadName, league: data.leagueName, year }, language);
  const section = data.championship;
  const championshipLine = section === null
    ? null
    : section.place === null
      ? displayString('email.yearInReview.noChampionship', { team: data.squadName, year }, language)
      : yearInReviewPlaceLine(section.place, context);
  const counts = section?.medals ?? null;
  const medals: Array<[string, string]> = counts === null ? [] : [
    [displayString('email.yearInReview.firsts', undefined, language), String(counts.firsts)],
    [displayString('email.yearInReview.seconds', undefined, language), String(counts.seconds)],
    [displayString('email.yearInReview.thirds', undefined, language), String(counts.thirds)],
    [displayString('email.yearInReview.topTens', undefined, language), String(counts.topTens)],
    [displayString('email.yearInReview.played', undefined, language), String(counts.played)],
  ];
  const cupLines = data.cups.map((cup) => yearInReviewPlaceLine(cup, context));
  const buttonLabel = displayString('email.yearInReview.seeYear', { year }, language);
  const championship = displayString('email.yearInReview.championship', undefined, language);
  const cups = displayString('email.yearInReview.cups', undefined, language);
  return buildMessage(context, {
    templateKey: 'YEAR_IN_REVIEW',
    leagueName: data.leagueName,
    subject: displayString('email.yearInReview.subject', { team: possessive(data.squadName, language), year, league: data.leagueName }, language),
    preheader: lead,
    title: displayString('email.yearInReview.title', { year }, language),
    bodyBlocks: [
      paragraph(greeting(data.userName, language, escapeHtml)),
      paragraph(escapeHtml(lead)),
      ...(championshipLine === null ? [] : [sectionTitle(championship), paragraph(escapeHtml(championshipLine))]),
      ...(medals.length > 0 ? [detailList(medals)] : []),
      ...(cupLines.length > 0 ? [sectionTitle(cups), ...cupLines.map((line) => paragraph(escapeHtml(line)))] : []),
      button(buttonLabel, data.squadYearUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      lead,
      '',
      ...(championshipLine === null ? [] : [`${championship}:`, championshipLine]),
      ...medals.map(([label, value]) => `${label}: ${value}`),
      ...(cupLines.length > 0 ? ['', `${cups}:`, ...cupLines] : []),
      '',
      `${buttonLabel}: ${data.squadYearUrl}`,
    ],
  });
}

function buildMessage(context: EmailRenderContext, input: {
  templateKey: SystemEmailTemplateKey;
  subject: string;
  preheader: string;
  title: string;
  bodyBlocks: string;
  textLines: string[];
  /** The league the email comes from, on the right of the brand bar. */
  leagueName?: string;
  /** The event an email is about: its picture and band replace the title heading, which becomes the band's eyebrow. */
  eventHeader?: EmailEventHeader;
  /** As eventHeader, but a small picture beside the band, with `line` under the name (none when null). */
  eventStrip?: { event: EmailEventHeader; line: string | null };
  /** A navy band with a trophy, in place of the title heading: the final results' winner. */
  trophy?: { eyebrow: string; headline: string; line: string };
  /** The sport leagues an email names, for the footer's "Not affiliated with" line. */
  notAffiliatedWith?: string[];
}): SystemEmailMessage {
  const { language } = context;
  const notAffiliated = input.notAffiliatedWith
    ? displayString('email.common.notAffiliatedWith', {
      leagues: listOf([...input.notAffiliatedWith.filter((name) => name !== ''), displayString('email.common.anySportsLeague', undefined, language)], 'disjunction', language),
    }, language)
    : undefined;
  const notMonitored = displayString('email.common.notMonitored', undefined, language);
  const stopTheseEmails = displayString('email.common.stopTheseEmails', undefined, language);
  return {
    templateKey: input.templateKey,
    subject: input.subject,
    text: [
      PRODUCT_NAME,
      PRODUCT_TAGLINE,
      '',
      input.title,
      ...(input.eventHeader ? [eventHeaderLine(input.eventHeader, context)] : []),
      ...(input.eventStrip ? [eventStripLine(input.eventStrip.event, input.eventStrip.line)] : []),
      ...(input.trophy ? [input.trophy.headline] : []),
      '',
      ...input.textLines,
      '',
      notMonitored,
      ...(notAffiliated ? [notAffiliated] : []),
      ...(context.unsubscribeUrl ? [`${stopTheseEmails}: ${context.unsubscribeUrl}`] : []),
    ].join('\n'),
    html: documentShell({
      preheader: input.preheader,
      title: input.title,
      bodyBlocks: input.bodyBlocks,
      leagueName: input.leagueName,
      header: emailHeader(input, context),
      notAffiliated,
      unsubscribeUrl: context.unsubscribeUrl,
      sentBy: displayString('email.common.sentBy', { product: PRODUCT_NAME }, language),
      notMonitored,
      stopTheseEmails,
    }),
  };
}

function documentShell(input: {
  preheader: string;
  title: string;
  bodyBlocks: string;
  leagueName?: string;
  /** Table rows drawn between the brand bar and the body, in place of the title heading. */
  header?: string;
  notAffiliated?: string;
  unsubscribeUrl?: string;
  /** The footer's words, in the reader's language. */
  sentBy: string;
  notMonitored: string;
  stopTheseEmails: string;
}): string {
  const unsubscribe = input.unsubscribeUrl
    ? `<br><a href="${escapeHtml(input.unsubscribeUrl)}" style="color:${EMAIL_THEME.onInverseSoft};">${escapeHtml(input.stopTheseEmails)}</a>`
    : '';
  const notAffiliated = input.notAffiliated ? `<br>${escapeHtml(input.notAffiliated)}` : '';
  const heading = input.header
    ? ''
    : `<h1 style="margin:0 0 20px;font-family:Archivo,Arial,sans-serif;font-size:28px;line-height:1.15;color:${EMAIL_THEME.navy};">${escapeHtml(input.title)}</h1>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(input.title)}</title>
  </head>
  <body style="margin:0;padding:0;background:${EMAIL_THEME.canvas};color:${EMAIL_THEME.navy};font-family:Inter,Arial,sans-serif;">
    <span style="display:none!important;visibility:hidden;opacity:0;color:transparent;height:0;width:0;overflow:hidden;">${escapeHtml(input.preheader)}</span>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${EMAIL_THEME.canvas};padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:${EMAIL_WIDTH}px;background:${EMAIL_THEME.raised};border:1px solid ${EMAIL_THEME.border};border-radius:16px;overflow:hidden;">
            <tr>
              <td style="background:${EMAIL_THEME.navy};padding:14px 32px;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td style="font-family:Archivo,Arial,sans-serif;font-size:12px;font-weight:800;font-style:italic;letter-spacing:0.18em;text-transform:uppercase;color:${EMAIL_THEME.gold};">${PRODUCT_NAME}<div style="margin-top:2px;font-family:Inter,Arial,sans-serif;font-size:11px;font-weight:400;letter-spacing:0;text-transform:none;color:${EMAIL_THEME.onInverseMuted};">${PRODUCT_TAGLINE}</div></td>
                    <td align="right" style="font-size:13px;color:${EMAIL_THEME.onInverseMuted};">${escapeHtml(input.leagueName ?? '')}</td>
                  </tr>
                </table>
              </td>
            </tr>
            ${input.header ?? ''}
            <tr>
              <td style="padding:32px;">
                ${heading}
                ${input.bodyBlocks}
              </td>
            </tr>
            <tr>
              <td style="background:${EMAIL_THEME.navyDeep};padding:20px 32px;color:${EMAIL_THEME.onInverseMuted};font-size:12px;line-height:1.5;">
                ${escapeHtml(input.sentBy)}<br>${escapeHtml(input.notMonitored)}${notAffiliated}${unsubscribe}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/** The rows between the brand bar and the body: an event's picture and band, a strip or a trophy band. */
function emailHeader(
  input: { title: string; eventHeader?: EmailEventHeader; eventStrip?: { event: EmailEventHeader; line: string | null }; trophy?: { eyebrow: string; headline: string; line: string } },
  dates: EmailDateStyle,
): string | undefined {
  if (input.eventHeader) return eventHeader(input.eventHeader, input.title, dates);
  if (input.eventStrip) return eventStrip(input.eventStrip.event, input.title, input.eventStrip.line);
  if (input.trophy) return trophyBand(input.trophy);
  return undefined;
}

/** "PGA Tour · Ready for contests": the band's eyebrow, the email's title after the sport league. */
function eventEyebrow(event: EmailEventHeader, title: string): string {
  return event.sportLeagueName === '' ? title : `${event.sportLeagueName} · ${title}`;
}

/** "The Masters (PGA Tour)", or the event alone when its sport league has no name. */
function eventWithSportLeague(eventName: string, sportLeagueName: string): string {
  return sportLeagueName === '' ? eventName : `${eventName} (${sportLeagueName})`;
}

/**
 * An event's header: its sport's picture, then a navy band with its sport league and the email's
 * title, its name, and the day it starts. The name sits in the band, not the picture, so it
 * reads when images are blocked; the picture's alt text is empty, so a blocked one is a box.
 */
function eventHeader(event: EmailEventHeader, title: string, dates: EmailDateStyle): string {
  return `<tr>
              <td style="padding:0;line-height:0;font-size:0;"><img src="${escapeAttribute(event.imageUrl)}" alt="" width="${EMAIL_WIDTH}" style="display:block;width:100%;max-width:${EMAIL_WIDTH}px;height:auto;border:0;"></td>
            </tr>
            <tr>
              <td style="background:${EMAIL_THEME.navy};padding:20px 32px 24px;color:${EMAIL_THEME.onInverse};">
                <div style="font-size:12px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:${EMAIL_THEME.labelOnInverse};">${escapeHtml(eventEyebrow(event, title))}</div>
                <div style="margin-top:6px;font-family:Archivo,Arial,sans-serif;font-size:34px;font-weight:800;line-height:1.1;color:${EMAIL_THEME.onInverse};">${escapeHtml(event.eventName)}</div>
                <div style="margin-top:6px;font-size:16px;line-height:1.4;color:${EMAIL_THEME.onInverseSoft};">${escapeHtml(formatDay(event.startsAt, dates))}</div>
              </td>
            </tr>`;
}

/**
 * A smaller event header, for an email about a contest on the event: the sport's picture beside
 * a navy band with its sport league and the email's title, its name and `line`.
 */
function eventStrip(event: EmailEventHeader, title: string, line: string | null): string {
  return `<tr>
              <td style="padding:0;background:${EMAIL_THEME.navy};">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td width="${STRIP_IMAGE_WIDTH}" style="width:${STRIP_IMAGE_WIDTH}px;padding:0;line-height:0;font-size:0;vertical-align:middle;"><img src="${escapeAttribute(event.imageUrl)}" alt="" width="${STRIP_IMAGE_WIDTH}" height="${STRIP_IMAGE_HEIGHT}" style="display:block;width:${STRIP_IMAGE_WIDTH}px;height:${STRIP_IMAGE_HEIGHT}px;border:0;"></td>
                    <td style="padding:14px 24px;vertical-align:middle;color:${EMAIL_THEME.onInverse};">
                      <div style="font-size:12px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:${EMAIL_THEME.labelOnInverse};">${escapeHtml(eventEyebrow(event, title))}</div>
                      <div style="margin-top:4px;font-family:Archivo,Arial,sans-serif;font-size:21px;font-weight:800;line-height:1.15;color:${EMAIL_THEME.onInverse};">${escapeHtml(event.eventName)}</div>
                      ${line === null ? '' : `<div style="margin-top:4px;font-size:15px;line-height:1.4;color:${EMAIL_THEME.onInverseSoft};">${escapeHtml(line)}</div>`}
                    </td>
                  </tr>
                </table>
              </td>
            </tr>`;
}

/** The strip's plain-text twin: "The Masters (PGA Tour), Thu, Apr 8, 2027". */
function eventStripLine(event: EmailEventHeader, line: string | null): string {
  const name = eventWithSportLeague(event.eventName, event.sportLeagueName);
  return line === null ? name : `${name}, ${line}`;
}

/** The final results' header: a trophy, then the contest and the winner on a navy band. */
function trophyBand(trophy: { eyebrow: string; headline: string; line: string }): string {
  return `<tr>
              <td align="center" style="background:${EMAIL_THEME.navy};padding:24px 32px 28px;color:${EMAIL_THEME.onInverse};text-align:center;">
                <div style="font-size:40px;line-height:1;">&#127942;</div>
                <div style="margin-top:10px;font-size:12px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:${EMAIL_THEME.labelOnInverse};">${escapeHtml(trophy.eyebrow)}</div>
                <div style="margin-top:6px;font-family:Archivo,Arial,sans-serif;font-size:32px;font-weight:800;line-height:1.1;color:${EMAIL_THEME.onInverse};">${escapeHtml(trophy.headline)}</div>
                <div style="margin-top:6px;font-size:16px;line-height:1.4;color:${EMAIL_THEME.onInverseSoft};">${escapeHtml(trophy.line)}</div>
              </td>
            </tr>`;
}

/**
 * A contest as a card: its way to play's picture, the format, its name, its rules and `detail`
 * in grey ("1 entry per member").
 */
function contestCard(format: EmailContestFormat, contestName: string, rules: string, detail: string): string {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;border:1px solid ${EMAIL_THEME.border};border-radius:12px;border-collapse:separate;border-spacing:0;overflow:hidden;">
    <tr>
      <td width="150" style="width:150px;padding:0;line-height:0;vertical-align:middle;"><img src="${escapeAttribute(format.imageUrl)}" alt="" width="150" height="94" style="display:block;width:150px;height:94px;border:0;"></td>
      <td style="padding:12px 16px;vertical-align:middle;">
        <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${EMAIL_THEME.label};">${escapeHtml(format.name)}</div>
        <div style="margin-top:4px;font-family:Archivo,Arial,sans-serif;font-size:18px;font-weight:700;line-height:1.2;color:${EMAIL_THEME.navy};">${escapeHtml(contestName)}</div>
        <div style="margin-top:4px;font-size:14px;line-height:1.45;color:${EMAIL_THEME.ink};">${escapeHtml(rules)}</div>
        <div style="margin-top:4px;font-size:13px;line-height:1.45;color:${EMAIL_THEME.muted};">${escapeHtml(detail)}</div>
      </td>
    </tr>
  </table>`;
}

/** The card's plain-text twin. */
function contestCardLines(format: EmailContestFormat, contestName: string, rules: string, detail: string): string[] {
  return [`${contestName} (${format.name})`, rules, detail];
}

/** A gold band with a label on the left and a value on the right: "PICKS CLOSE   Sun, Nov 1, 2026". */
function goldBand(label: string, value: string): string {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;background:${EMAIL_THEME.goldTint};border-radius:10px;">
    <tr>
      <td style="padding:14px 16px;font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${EMAIL_THEME.goldInk};">${escapeHtml(label)}</td>
      <td align="right" style="padding:14px 16px;font-size:16px;font-weight:700;color:${EMAIL_THEME.navy};">${escapeHtml(value)}</td>
    </tr>
  </table>`;
}

/** A big centred countdown: "PICKS CLOSE IN", "3 hours", then when. */
function countdown(label: string, value: string, when: string): string {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 24px;">
    <tr>
      <td align="center" style="text-align:center;">
        <div style="font-size:12px;font-weight:700;letter-spacing:0.14em;text-transform:uppercase;color:${EMAIL_THEME.red};">${escapeHtml(label)}</div>
        <div style="margin-top:4px;font-family:Archivo,Arial,sans-serif;font-size:52px;font-weight:800;line-height:1;color:${EMAIL_THEME.navy};">${escapeHtml(value)}</div>
        <div style="margin-top:6px;font-size:15px;color:${EMAIL_THEME.ink};">${escapeHtml(when)}</div>
      </td>
    </tr>
  </table>`;
}

/** A row of small stats side by side: "ENTRIES 18", "FORMAT Tiered". */
function statRow(stats: Array<[string, string]>): string {
  const cells = stats.map(([label, value], index) => `<td width="${String(Math.floor(100 / stats.length))}%" style="padding:${index === 0 ? '0' : '0 0 0 10px'};vertical-align:top;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${EMAIL_THEME.canvas};border-radius:10px;">
          <tr>
            <td style="padding:14px;">
              <div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${EMAIL_THEME.label};">${escapeHtml(label)}</div>
              <div style="margin-top:4px;font-family:Archivo,Arial,sans-serif;font-size:20px;font-weight:700;line-height:1.2;color:${EMAIL_THEME.navy};">${escapeHtml(value)}</div>
            </td>
          </tr>
        </table>
      </td>`).join('');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;"><tr>${cells}</tr></table>`;
}

/** The reader's best placed entry, the first of theirs in `lines`; undefined when none has a place. */
function yourBestLine(lines: readonly StandingsLine[]): StandingsLine | undefined {
  return lines.find((line) => line.isYours && line.place !== null);
}

/** A place's ordinal form by the reader's language's ordinal rules. */
const ORDINAL_KEYS = {
  one: 'email.common.ordinalOne',
  two: 'email.common.ordinalTwo',
  few: 'email.common.ordinalFew',
  other: 'email.common.ordinalOther',
} as const;

/** "3rd" for a place of 3; a tie ("T3") stays as it is. */
function ordinalPlace(place: string, language: string | undefined): string {
  if (!/^\d+$/.test(place)) return place;
  const category = new Intl.PluralRules(language ?? DEFAULT_DISPLAY_LOCALE, { type: 'ordinal' }).select(Number(place));
  return displayString(category === 'zero' || category === 'many' ? ORDINAL_KEYS.other : ORDINAL_KEYS[category], { place }, language);
}

/** "Up 4 places since the last update."; null with nothing to compare with. */
function describePlaceMove(movement: number | null, language: string | undefined): string | null {
  if (movement === null) return null;
  if (movement === 0) return displayString('email.common.samePlace', undefined, language);
  return displayString(movement > 0 ? 'email.common.upPlaces' : 'email.common.downPlaces', { count: Math.abs(movement) }, language);
}

/** The reader's place in big type on a gold band, with their entry, its score and `note` beside it. */
function placeCallout(line: StandingsLine, note: string | null, language: string | undefined): string {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;background:${EMAIL_THEME.goldTint};border-radius:12px;">
    <tr>
      <td width="1" style="padding:16px 0 16px 18px;font-family:Archivo,Arial,sans-serif;font-size:40px;font-weight:800;line-height:1;color:${EMAIL_THEME.navy};white-space:nowrap;vertical-align:middle;">${escapeHtml(ordinalPlace(line.place ?? '', language))}</td>
      <td style="padding:16px 18px;font-size:15px;line-height:1.45;color:${EMAIL_THEME.navy};vertical-align:middle;">
        <strong>${line.entryUrl ? entryLink(line.entryName, line.entryUrl) : escapeHtml(line.entryName)}${line.score === null ? '' : ` · ${escapeHtml(line.score)}`}</strong>
        ${note === null ? '' : `<br><span style="color:${EMAIL_THEME.ink};">${escapeHtml(note)}</span>`}
      </td>
    </tr>
  </table>`;
}

/** The callout's plain-text twin: "Your place: 3rd, Fairway Bandits, -8", then the entry's link when it has one. */
function placeCalloutLine(line: StandingsLine, note: string | null, language: string | undefined): string {
  const values = { place: ordinalPlace(line.place ?? '', language), entry: line.entryName };
  const place = line.score === null
    ? displayString('email.common.yourPlace', values, language)
    : displayString('email.common.yourPlaceWithScore', { ...values, score: line.score }, language);
  const sentence = note === null ? place : `${place}. ${note}`;
  return line.entryUrl ? `${sentence} <${line.entryUrl}>` : sentence;
}

/** The header's plain-text twin: "The Masters (PGA Tour), Thu, Apr 8, 2027". */
function eventHeaderLine(event: EmailEventHeader, dates: EmailDateStyle): string {
  return `${eventWithSportLeague(event.eventName, event.sportLeagueName)}, ${formatDay(event.startsAt, dates)}`;
}

/** The setup's name without its leading format, which the tile shows above it. */
function setupNameAfterFormat(tile: ContestSetupTile): string {
  const prefix = `${tile.formatName}: `;
  if (!tile.name.startsWith(prefix)) return tile.name;
  // "full bracket, doubling points" heads the tile, so it starts with a capital.
  const rest = tile.name.slice(prefix.length);
  return `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`;
}

/**
 * A contest setup as a tile: its way to play's picture, format, name and description, all one
 * link. `action` names where it goes: "Set up" for Create contest, "How it works" for the
 * contest types page.
 */
function contestTypeTile(tile: ContestSetupTile, action: string): string {
  const href = escapeAttribute(tile.url);
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 12px;border:1px solid ${EMAIL_THEME.border};border-radius:12px;border-collapse:separate;border-spacing:0;overflow:hidden;">
    <tr>
      <td width="150" style="width:150px;padding:0;line-height:0;vertical-align:middle;"><a href="${href}"><img src="${escapeAttribute(tile.imageUrl)}" alt="" width="150" height="94" style="display:block;width:150px;height:94px;border:0;"></a></td>
      <td style="padding:12px 16px;vertical-align:middle;">
        <a href="${href}" style="display:block;text-decoration:none;color:${EMAIL_THEME.navy};">
          <span style="display:block;font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${EMAIL_THEME.label};">${escapeHtml(tile.formatName)}</span>
          <span style="display:block;margin-top:4px;font-family:Archivo,Arial,sans-serif;font-size:17px;font-weight:700;line-height:1.2;color:${EMAIL_THEME.navy};">${escapeHtml(setupNameAfterFormat(tile))}</span>
          <span style="display:block;margin-top:4px;font-size:13px;line-height:1.45;color:${EMAIL_THEME.ink};">${escapeHtml(tile.description)}</span>
        </a>
      </td>
      <td width="80" style="width:80px;padding:0 16px 0 0;vertical-align:middle;white-space:nowrap;"><a href="${href}" style="font-size:14px;font-weight:700;color:${EMAIL_THEME.navy};text-decoration:none;">${escapeHtml(action)} &rarr;</a></td>
    </tr>
  </table>`;
}

/** A tile's plain-text twin: its name and link. */
function contestTypeTileLine(tile: ContestSetupTile): string {
  return `${tile.name}: ${tile.url}`;
}

/** A grey line under the button, for a fact that matters little: "Field: 89 golfers". */
function smallPrint(content: string): string {
  return `<p style="margin:16px 0 0;font-size:13px;line-height:1.5;color:${EMAIL_THEME.muted};">${escapeHtml(content)}</p>`;
}

function paragraph(content: string): string {
  return `<p style="margin:0 0 20px;font-size:16px;line-height:1.55;color:${EMAIL_THEME.ink};">${content}</p>`;
}

function sectionTitle(content: string): string {
  return `<h2 style="margin:28px 0 12px;font-family:Archivo,Arial,sans-serif;font-size:18px;line-height:1.25;color:${EMAIL_THEME.navy};">${escapeHtml(content)}</h2>`;
}

function detailList(rows: Array<[string, string]>): string {
  const renderedRows = rows
    .map(
      ([label, value]) => `<tr>
        <td style="padding:12px 16px;border-top:1px solid ${EMAIL_THEME.subtleBorder};font-size:12px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:${EMAIL_THEME.label};vertical-align:top;">${escapeHtml(label)}</td>
        <td style="padding:12px 16px;border-top:1px solid ${EMAIL_THEME.subtleBorder};font-size:14px;line-height:1.45;color:${EMAIL_THEME.navy};vertical-align:top;">${escapeHtml(value)}</td>
      </tr>`,
    )
    .join('');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;border:1px solid ${EMAIL_THEME.border};border-radius:12px;border-collapse:separate;border-spacing:0;overflow:hidden;">${renderedRows}</table>`;
}

function button(label: string, href: string): string {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:28px 0 4px;">
    <tr>
      <td style="background:${EMAIL_THEME.gold};border-radius:8px;">
        <a href="${escapeAttribute(href)}" style="display:inline-block;padding:14px 20px;font-family:Inter,Arial,sans-serif;font-size:14px;font-weight:700;line-height:1;color:${EMAIL_THEME.navy};text-decoration:none;">${escapeHtml(label)}</a>
      </td>
    </tr>
  </table>`;
}

/** An entry's name linking to it on the contest page, in the email's bold navy (#1762). */
function entryLink(entryName: string, entryUrl: string): string {
  return `<a href="${escapeAttribute(entryUrl)}" style="color:${EMAIL_THEME.navy};font-weight:700;">${escapeHtml(entryName)}</a>`;
}

/** A sentence of news about one of the reader's entries, which names it. */
interface EntryNews {
  sentence: string;
  entryName: string;
  entryUrl: string;
}

/** The sentence with the entry's name, where it first appears, linking to the entry (#1762). */
function entryNewsHtml(news: EntryNews): string {
  const at = news.sentence.indexOf(news.entryName);
  if (at < 0) return escapeHtml(news.sentence);
  return escapeHtml(news.sentence.slice(0, at))
    + entryLink(news.entryName, news.entryUrl)
    + escapeHtml(news.sentence.slice(at + news.entryName.length));
}

/** The sentence, then the entry's link in angle brackets, as a plain-text email gives a link. */
function entryNewsText(news: EntryNews): string {
  return `${news.sentence} <${news.entryUrl}>`;
}

function strong(value: string): string {
  return `<strong style="color:${EMAIL_THEME.navy};">${escapeHtml(value)}</strong>`;
}

/** A day in the recipient's time zone, e.g. "Thu, Oct 22, 2026": an email sent days ahead needs no time. */
function formatDay(date: Date, dates: EmailDateStyle): string {
  return new Intl.DateTimeFormat(dates.locale ?? DEFAULT_DISPLAY_LOCALE, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: dates.timeZone,
  }).format(date);
}

/** formatDay for a date that may be missing or unparseable. */
function formatOptionalDay(value: Date | string | undefined, dates: EmailDateStyle): string | null {
  const date = parseDate(value);
  return date ? formatDay(date, dates) : null;
}

/** A date in the recipient's time zone, with the zone named, e.g. "Oct 22, 2026, 2:30 PM EDT". */
function formatDateTime(value: Date | string | undefined, dates: EmailDateStyle): string | null {
  const date = parseDate(value);
  return date ? formatInstant(date, dates) : null;
}

function parseDate(value: Date | string | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** A moment that is always present, with its time: formatDateTime's format. */
function formatInstant(date: Date, dates: EmailDateStyle): string {
  return new Intl.DateTimeFormat(dates.locale ?? DEFAULT_DISPLAY_LOCALE, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: dates.hour12,
    timeZone: dates.timeZone,
    timeZoneName: 'short',
  }).format(date);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeAttribute(value: string): string {
  return escapeHtml(value);
}
