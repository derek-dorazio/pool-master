import type { CupTrophy, EmailTemplateKey, Medals, SwitchableEmailTemplateKey } from '@poolmaster/shared/domain';
import { EMAIL_CHANGE_UNDO_LINK_DAYS, PASSWORD_RESET_LINK_MINUTES } from '@poolmaster/shared/dto';
import { displayString, enumLabel } from '@poolmaster/shared/display-strings';
import { DEFAULT_DISPLAY_LOCALE, DigestEventState, EmailCategory, BRAND_COLORS, PRODUCT_NAME, colorWithAlpha, PRODUCT_TAGLINE, PlanFeature, formatDollars } from '@poolmaster/shared/domain';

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
  /** One event of a season contest settled, and more events remain (E6). */
  EVENT: 'EVENT',
  /** A pick'em week settled, and more weeks remain (E3). */
  PICK_EM_WEEK: 'PICK_EM_WEEK',
  /** A survivor week settled, and more weeks remain (E3, with E5 for the reader's entries that went out). */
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

export type StandingsMoment =
  | { kind: typeof StandingsMomentKind.ROUND; eventName: string; roundNumber: number }
  | { kind: typeof StandingsMomentKind.EVENT; eventName: string; nextEvent?: StandingsNextEvent }
  | {
    kind: typeof StandingsMomentKind.PICK_EM_WEEK;
    eventName: string;
    /** The week's winners: more than one when they tie. */
    winners: StandingsEntryName[];
    /** The week's leaders by the week's points, at most 10 and anyone tied with the 10th. */
    weekLeaders: StandingsLine[];
    /** How many entries played the week. */
    weekEntryCount: number;
    nextWeek?: StandingsNextWeek;
  }
  | {
    kind: typeof StandingsMomentKind.SURVIVOR_WEEK;
    eventName: string;
    /** Entries still in after the week, of `entryCount`. */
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
  /** The playoff round (a covered slot of its event) it went out in, by name; null for an event of one week. */
  roundName: string | null;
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

/** What happened to an event a contest is on (#845 C6, C7). */
export const ContestEventChangeKind = {
  /** A released event's start moved. */
  RESCHEDULED: 'RESCHEDULED',
  /** It goes `CANCELLED`: it counts for nothing. */
  CANCELLED: 'CANCELLED',
  /**
   * One of its slots' tiebreaker game was replaced by another (#2016): told only to the entries
   * that guessed it, whose guess stays and reopens until the new game starts.
   */
  TIEBREAKER_GAME_CHANGED: 'TIEBREAKER_GAME_CHANGED',
} as const;
export type ContestEventChangeKind = (typeof ContestEventChangeKind)[keyof typeof ContestEventChangeKind];

export type ContestEventChange =
  | {
    kind: typeof ContestEventChangeKind.RESCHEDULED;
    previousStart: Date;
    newStart: Date;
    picksOpen: boolean;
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

/** One squad's year, sent to each of its owners by the commissioner once the year is over (#872). */
export interface YearInReviewEmailData {
  userName: string;
  leagueName: string;
  squadName: string;
  year: number;
  /** Null when no championship contest counted for the squad that year. */
  championship: YearInReviewPlace | null;
  /** Its medals over its counted contests that year (`medalsOf`), and every one it placed in. */
  medals: Medals & { played: number };
  /** The cups it placed in, by sports league. */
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
    // About the league's account, so always sent (plans/payments.md §8).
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
  const playingAs = displayString('email.leagueJoinSuccess.playingAs', undefined, language);
  const openForEntries = displayString('email.leagueJoinSuccess.openForEntries', undefined, language);
  const openLeague = displayString('email.common.openLeague', undefined, language);
  const bodyBlocks = [
    paragraph(displayString('email.leagueJoinSuccess.joined', { name: escapeHtml(data.userName), league: strong(data.leagueName) }, language)),
    detailList([
      [displayString('email.leagueJoinSuccess.league', undefined, language), data.leagueName],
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
  const single = data.timing === MemberJoinedTiming.AT_ONCE;
  const first = data.joined[0];
  const subject = single
    ? displayString('email.leagueMemberJoined.subjectOne', { name: first.name, league: data.leagueName }, language)
    : displayString('email.leagueMemberJoined.subjectMore', { count: data.joined.length, league: data.leagueName }, language);
  const intro = !single
    ? displayString('email.leagueMemberJoined.joinedYesterday', { count: data.joined.length, league: data.leagueName }, language)
    : first.squadName === null
      ? displayString('email.leagueMemberJoined.joined', { name: first.name, league: data.leagueName }, language)
      : displayString('email.leagueMemberJoined.joinedAs', { name: first.name, league: data.leagueName, team: first.squadName }, language);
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
function entryReceiptContent(receipt: EntryReceipt, dates: EmailDateStyle): {
  sections: Array<{ title: string; rows: Array<[string, string]> }>;
  changeLine: string;
  event?: { subject: string; lead: string };
} {
  switch (receipt.kind) {
    case EntryReceiptKind.LINEUP:
      return {
        sections: [{
          title: 'Selections',
          rows: [
            ...receipt.tiers.map((tier): [string, string] => [
              tier.tierName,
              tier.participantNames.length > 0 ? tier.participantNames.join(', ') : 'No selections',
            ]),
            ...(receipt.budget === undefined
              ? []
              : [['Salary', `${formatDollars(receipt.budget.spent)} of ${formatDollars(receipt.budget.salaryCap)}`] as [string, string]]),
          ],
        }],
        changeLine: receipt.changeUntil === null
          ? 'You can change your picks until the first game starts.'
          : `You can change your picks until ${formatDay(receipt.changeUntil, dates)}.`,
      };
    case EntryReceiptKind.GAME_PICKS:
      return {
        sections: [{
          title: `${receipt.eventName} picks`,
          rows: receipt.games.map((game): [string, string] => [
            game.matchup,
            game.confidence === undefined ? game.pick : `${game.pick} (${String(game.confidence)})`,
          ]),
        }],
        changeLine: 'You can change each pick until its game starts.',
      };
    case EntryReceiptKind.BRACKET:
      return {
        sections: [{
          title: `${receipt.eventName} bracket`,
          rows: receipt.rounds.map((round): [string, string] => [round.name, round.picks.join(', ')]),
        }],
        changeLine: receipt.changeUntil === null
          ? 'You can change your bracket until the first game starts.'
          : `You can change your bracket until ${formatDay(receipt.changeUntil, dates)}.`,
      };
    case EntryReceiptKind.SURVIVOR:
      return {
        sections: [{
          title: `${receipt.eventName} ${receipt.picks.length === 1 ? 'pick' : 'picks'}`,
          rows: receipt.picks.map((pick): [string, string] => [pick.team, `${pick.matchup}, ${formatDay(pick.kickoff, dates)}`]),
        }],
        changeLine: receipt.picks.length === 1
          ? `You can change your pick until ${formatDay(receipt.picks[0].kickoff, dates)}.`
          : 'You can change each pick until its game starts.',
      };
    case EntryReceiptKind.QUICK_PICK:
      return {
        sections: [{ title: 'Your picks', rows: receipt.picks.map((pick, index): [string, string] => [`Pick ${String(index + 1)}`, pick]) }],
        changeLine: 'The sweepstakes draw made these picks for you, so there\'s nothing to change.',
        event: { subject: 'Your sweepstakes picks', lead: 'got its picks in the sweepstakes draw for' },
      };
    case EntryReceiptKind.SQUARES:
      return {
        sections: [{
          title: 'Your boxes',
          rows: receipt.boxes.map((box, index): [string, string] => [
            `Box ${String(index + 1)}`,
            `${receipt.rowTeam ?? 'Away'} ${String(box.rowNumber)}, ${receipt.columnTeam ?? 'Home'} ${String(box.columnNumber)}`,
          ]),
        }],
        changeLine: 'A box wins when the last digit of each team\'s score matches its numbers.',
        event: { subject: 'Your numbers', lead: 'has its numbers drawn for' },
      };
  }
}

function renderContestEntryCompletedEmail(
  data: ContestEntryCompletedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const submittedLine = formatDateTime(data.submittedAt, context);
  const { sections, changeLine, event } = entryReceiptContent(data.receipt, context);
  const subject = `${event?.subject ?? 'Entry submitted'}: ${data.contestName}`;
  const lead = event?.lead ?? 'was submitted for';
  const bodyBlocks = [
    paragraph(`${escapeHtml(data.userName)}, your ${strong(data.entryName)} entry ${lead} ${strong(data.contestName)}.`),
    detailList([
      ['League', data.leagueName],
      ['Playing as', data.teamName],
      ['Entry', data.entryName],
      ...(submittedLine ? ([['Submitted', submittedLine]] as Array<[string, string]>) : []),
      ...(data.tiebreaker ? ([['Tiebreaker', data.tiebreaker]] as Array<[string, string]>) : []),
    ]),
    ...sections.flatMap((section) => [sectionTitle(section.title), detailList(section.rows)]),
    paragraph(escapeHtml(changeLine)),
    button('Review entry', data.entryUrl),
  ].join('');
  const textLines = [
    `${data.userName}, your ${data.entryName} entry ${lead} ${data.contestName}.`,
    `League: ${data.leagueName}`,
    `Playing as: ${data.teamName}`,
    ...(submittedLine ? [`Submitted: ${submittedLine}`] : []),
    ...(data.tiebreaker ? [`Tiebreaker: ${data.tiebreaker}`] : []),
    ...sections.flatMap((section) => [`${section.title}:`, ...section.rows.map(([label, value]) => `- ${label}: ${value}`)]),
    changeLine,
    `Review entry: ${data.entryUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'CONTEST_ENTRY_COMPLETED',
    subject,
    preheader: `Your ${data.contestName} entry is saved.`,
    title: 'Entry completed',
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
  const subject = `${data.contestName} is live`;
  const entries = `${String(data.entryCount)} ${data.entryCount === 1 ? 'entry' : 'entries'}`;
  const intro = `Good luck, everyone. ${data.contestName} is live with ${entries}.`;
  const followAlong = data.hasEntry
    ? null
    : 'You didn\'t enter this one, but you can follow every entry on the leaderboard.';
  // The live email lists no entries (Derek, 2026-10-21): the leaderboard has them.
  const stats: Array<[string, string]> = [
    ['Entries', String(data.entryCount)],
    ['Format', data.format.name],
    ...(data.eventFormat ? ([['Event', data.eventFormat]] as Array<[string, string]>) : []),
  ];
  const action = 'Watch the leaderboard';
  const bodyBlocks = [
    paragraph(`Good luck, everyone. ${strong(data.contestName)} is live with ${escapeHtml(entries)}.`),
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
    title: 'Contest is live',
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
  const subject = `New contest: ${data.contestName}`;
  // When picks close, to the minute: an entry made the evening before a start is still in time. A
  // round not scheduled yet closes at its first game, whenever that is.
  const closesLine = data.closesAt === null ? 'When the first game starts' : formatInstant(data.closesAt, context);
  const closesLabel = data.events.length === 1 ? 'Picks close' : 'First picks close';
  const intro = `${data.contestName} is open in ${data.leagueName}.`;
  // A season's events after the first, which the header doesn't name.
  const laterEvents = data.events.slice(1).map((event) => `${event.name}, ${formatDay(event.startsAt, context)}`);
  const laterTitle = 'Then';
  const bodyBlocks = [
    paragraph(`Hi ${escapeHtml(data.userName)},`),
    paragraph(`${strong(data.contestName)} is open in ${strong(data.leagueName)}.`),
    contestCard(data.format, data.contestName, data.rules, data.entriesPerMember),
    ...(laterEvents.length > 0 ? [sectionTitle(laterTitle), ...laterEvents.map((line) => paragraph(escapeHtml(line)))] : []),
    goldBand(closesLabel, closesLine),
    button('Enter contest', data.contestUrl),
  ].join('');
  const textLines = [
    `Hi ${data.userName},`,
    '',
    intro,
    '',
    ...contestCardLines(data.format, data.contestName, data.rules, data.entriesPerMember),
    ...(laterEvents.length > 0 ? ['', `${laterTitle}:`, ...laterEvents] : []),
    '',
    `${closesLabel}: ${closesLine}`,
    `Enter contest: ${data.contestUrl}`,
  ];

  return buildMessage(context, {
    templateKey: 'CONTEST_OPENED',
    subject,
    preheader: `${data.contestName} is open. ${closesLabel} ${data.closesAt === null ? 'when the first game starts' : closesLine}.`,
    title: 'New contest open',
    leagueName: data.leagueName,
    eventHeader: data.event,
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks,
    textLines,
  });
}

/** What a reminder says to its reader, by why it goes to them. */
function entryReminderWording(data: ContestEntryReminderEmailData): {
  subject: string;
  title: string;
  message: string;
  closesLabel: string;
  action: string;
} {
  const { standing } = data;
  if (data.openedSlotName !== null) {
    return {
      subject: `${data.openedSlotName} picks are open: ${data.contestName}`,
      title: `${data.openedSlotName} picks are open`,
      message: `${data.openedSlotName}'s games are set. Make your ${data.contestName} picks for it before they close.`,
      closesLabel: 'Picks close',
      action: 'Make your picks',
    };
  }
  switch (standing.kind) {
    case EntryReminderKind.NOT_JOINED:
      return {
        subject: `Entries close soon: ${data.contestName}`,
        title: 'Entries close soon',
        message: `Just join ${data.contestName} before entries close. It's a sweepstakes, so your picks are made for you.`,
        closesLabel: 'Entries close',
        action: 'Join the contest',
      };
    case EntryReminderKind.NO_BOX:
      return {
        subject: `Boxes close soon: ${data.contestName}`,
        title: 'Boxes close soon',
        message: `You haven't claimed a box on the ${data.contestName} grid yet. Boxes close when the game starts, or sooner if the numbers are drawn first.`,
        closesLabel: 'Game starts',
        action: 'Claim your boxes',
      };
    case EntryReminderKind.DRAFT:
      return {
        subject: `Picks close soon: ${data.contestName}`,
        title: 'Picks close soon',
        message: standing.drafts > 1
          ? `You have ${String(standing.drafts)} draft entries for ${data.event.eventName}. They won't count until you submit them.`
          : standing.progress === undefined
            ? `Your ${data.event.eventName} entry is saved as a draft. It won't count until you submit it.`
            : `Your ${data.event.eventName} entry is a draft with ${String(standing.progress.made)} of ${String(standing.progress.of)} picked. It won't count until you submit it.`,
        closesLabel: 'Picks close',
        action: 'Make your picks',
      };
    case EntryReminderKind.NOT_ENTERED:
      return {
        subject: `Picks close soon: ${data.contestName}`,
        title: 'Picks close soon',
        message: `You haven't entered ${data.contestName} for ${data.event.eventName} yet.`,
        closesLabel: 'Picks close',
        action: 'Make your picks',
      };
  }
}

/**
 * Emails sent less than this long before a moment give its time; ones sent further ahead give
 * only its date (Derek, #1039).
 */
const SAME_DAY_HOURS = 24;

/** How long a reminder's countdown says is left: "3 hours", "1 day", "2 days". */
function timeLeft(hoursBefore: number): string {
  if (hoursBefore < SAME_DAY_HOURS) return `${String(hoursBefore)} ${hoursBefore === 1 ? 'hour' : 'hours'}`;
  const days = Math.round(hoursBefore / SAME_DAY_HOURS);
  return `${String(days)} ${days === 1 ? 'day' : 'days'}`;
}

function renderContestEntryReminderEmail(
  data: ContestEntryReminderEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  // The opened notice gives the closing time to the minute however far ahead it is.
  const closesLine = data.hoursBefore < SAME_DAY_HOURS || data.openedSlotName !== null
    ? formatInstant(data.closesAt, context)
    : formatDay(data.closesAt, context);
  const wording = entryReminderWording(data);
  const countdownLabel = `${wording.closesLabel} in`;
  const left = timeLeft(data.hoursBefore);
  const soFar = `${String(data.entryCount)} ${data.entryCount === 1 ? 'entry' : 'entries'} so far`;
  const bodyBlocks = [
    countdown(countdownLabel, left, closesLine),
    paragraph(`Hi ${escapeHtml(data.userName)},`),
    paragraph(escapeHtml(wording.message)),
    contestCard(data.format, data.contestName, data.rules, soFar),
    button(wording.action, data.contestUrl),
  ].join('');
  const textLines = [
    `${countdownLabel} ${left}: ${closesLine}`,
    '',
    `Hi ${data.userName},`,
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
    preheader: `${wording.closesLabel} ${closesLine}.`,
    title: wording.title,
    leagueName: data.leagueName,
    eventStrip: { event: data.event, line: formatDay(data.event.startsAt, context) },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks,
    textLines,
  });
}

/** What a standings email is called and how it opens, by what it reports on. */
function standingsWording(data: ContestStandingsEmailData): { subject: string; title: string; lead: string } {
  const { moment } = data;
  switch (moment.kind) {
    case StandingsMomentKind.ROUND:
      return {
        subject: `After round ${String(moment.roundNumber)}: ${data.contestName}`,
        title: `Round ${String(moment.roundNumber)} standings`,
        lead: `Here's where ${data.contestName} stands after round ${String(moment.roundNumber)} of ${moment.eventName}.`,
      };
    case StandingsMomentKind.EVENT:
      return {
        subject: `After ${moment.eventName}: ${data.contestName}`,
        title: `${moment.eventName} results`,
        lead: `${moment.eventName} is done. Here's where ${data.contestName} stands.`,
      };
    case StandingsMomentKind.PICK_EM_WEEK:
      return {
        subject: `After ${moment.eventName}: ${data.contestName}`,
        title: `${moment.eventName} results`,
        lead: [`${moment.eventName} is done.`, describeWeekWinners(moment.winners), `Here's where ${data.contestName} stands.`]
          .filter((sentence) => sentence !== null)
          .join(' '),
      };
    case StandingsMomentKind.BRACKET_ROUND:
      return {
        subject: `After ${moment.roundName}: ${data.contestName}`,
        title: `${moment.roundName} results`,
        lead: `${moment.roundName} of ${moment.eventName} is done. Here's where ${data.contestName} stands.`,
      };
    case StandingsMomentKind.SURVIVOR_WEEK:
      return {
        subject: `After ${moment.eventName}: ${data.contestName}`,
        title: `${moment.eventName} results`,
        lead: `${moment.eventName} is done. ${String(moment.stillIn)} of ${String(data.entryCount)} ${data.entryCount === 1 ? 'entry' : 'entries'} ${moment.stillIn === 1 ? 'is' : 'are'} still in ${data.contestName}.`,
      };
  }
}

/** "Eagle Eyes won the week."; null when nobody did. Entries go by their names alone (#1564). */
function describeWeekWinners(winners: readonly StandingsEntryName[]): string | null {
  const names = winners.map((winner) => winner.entryName);
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} won the week.`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''} tied for the week.`;
}

/** The heading over the contest's leaders, by how its entries are scored. */
function standingsLeadersTitle(data: ContestStandingsEmailData): string {
  const shown = data.top.length < data.entryCount ? `Top ${String(data.top.length)} of ${String(data.entryCount)}` : 'Standings';
  switch (data.moment.kind) {
    case StandingsMomentKind.PICK_EM_WEEK:
      return `Season ${shown.toLowerCase()}, by points`;
    case StandingsMomentKind.BRACKET_ROUND:
      return `${shown}, by points`;
    case StandingsMomentKind.SURVIVOR_WEEK:
      return `${shown}, by weeks survived`;
    case StandingsMomentKind.ROUND:
    case StandingsMomentKind.EVENT:
      return shown;
  }
}

/** "Chalk Talk: your champion, Duke, is still alive, with 96 points possible." */
function describeChampion(champion: StandingsChampion): string {
  return `${champion.entryName}: your champion, ${champion.team}, ${champion.alive ? 'is still alive' : 'is out'}, with ${String(champion.maxPossiblePoints)} points possible.`;
}

/** "Lucky Picks is out: Chicago didn't win in Week 5." */
function describeElimination(out: StandingsElimination, eventName: string): string {
  const when = out.roundName === null ? eventName : `the ${out.roundName} of ${eventName}`;
  return out.team === null
    ? `${out.entryName} is out: it had no pick in ${when}.`
    : `${out.entryName} is out: ${out.team} didn't win in ${when}.`;
}

/** "up 2", "down 1", "no change"; null with nothing to compare with. */
function describeMovement(movement: number | null): string | null {
  if (movement === null) return null;
  if (movement === 0) return 'no change';
  return movement > 0 ? `up ${String(movement)}` : `down ${String(-movement)}`;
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

function standingsTextLine(line: StandingsLine): string {
  const movement = describeMovement(line.movement);
  return [
    `${line.place ?? '-'}. ${line.entryName}${line.isYours ? ', yours' : ''}`,
    line.score ?? 'no score yet',
    ...(line.isOut ? ['out'] : []),
    ...(line.eventResult ? [`this event ${formatEventResult(line.eventResult)}`] : []),
    ...(movement ? [movement] : []),
  ].join(', ') + (line.entryUrl ? ` <${line.entryUrl}>` : '');
}

/** The colour of a movement mark: green up, red down, grey otherwise. */
function movementColor(movement: number | null): string {
  if (movement === null || movement === 0) return EMAIL_THEME.muted;
  return movement > 0 ? EMAIL_THEME.green : EMAIL_THEME.red;
}

/** Entries by place; the reader's rows are tinted gold and marked "YOU". */
function standingsTable(lines: StandingsLine[]): string {
  const cell = `padding:10px 12px;border-top:1px solid ${EMAIL_THEME.subtleBorder};font-size:14px;line-height:1.4;color:${EMAIL_THEME.navy};vertical-align:top;`;
  const rows = lines.map((line) => {
    const row = line.isYours ? `${cell}background:${EMAIL_THEME.goldTint};` : cell;
    const you = line.isYours ? ` <span style="font-size:12px;font-weight:700;color:${EMAIL_THEME.goldInk};">YOU</span>` : '';
    return `<tr>
        <td style="${row}font-weight:700;">${escapeHtml(line.place ?? '-')}</td>
        <td style="${row}">${line.entryUrl ? entryLink(line.entryName, line.entryUrl) : strong(line.entryName)}${you}${line.eventResult ? `<br><span style="font-size:12px;color:${EMAIL_THEME.muted};">This event ${escapeHtml(formatEventResult(line.eventResult))}</span>` : ''}</td>
        <td style="${row}text-align:right;font-weight:700;">${escapeHtml(line.score ?? '-')}${line.isOut ? `<br><span style="font-size:12px;font-weight:400;color:${EMAIL_THEME.muted};">out</span>` : ''}</td>
        <td style="${row}text-align:right;font-weight:700;color:${movementColor(line.movement)};">${escapeHtml(movementMark(line.movement))}</td>
      </tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;border:1px solid ${EMAIL_THEME.border};border-radius:12px;border-collapse:separate;border-spacing:0;overflow:hidden;">${rows}</table>`;
}

function renderContestStandingsEmail(
  data: ContestStandingsEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const wording = standingsWording(data);
  const { moment } = data;
  const nextRows: Array<[string, string]> = [];
  if (moment.kind === StandingsMomentKind.EVENT && moment.nextEvent) {
    const next = moment.nextEvent;
    nextRows.push(['Next event', `${next.name}, ${formatDay(next.startsAt, context)}`]);
    if (next.picksCloseAt) nextRows.push(['Picks close', formatDay(next.picksCloseAt, context)]);
  }
  if (moment.kind === StandingsMomentKind.BRACKET_ROUND && moment.nextRound) {
    nextRows.push([displayString('word.nextRound', undefined, context.language), `${moment.nextRound.name}, ${formatDay(moment.nextRound.startsAt, context)}`]);
  }
  if ((moment.kind === StandingsMomentKind.PICK_EM_WEEK || moment.kind === StandingsMomentKind.SURVIVOR_WEEK) && moment.nextWeek) {
    nextRows.push([displayString('word.nextWeek', undefined, context.language), `${moment.nextWeek.name}, first kickoff ${formatDay(moment.nextWeek.firstKickoffAt, context)}`]);
  }
  const weekLeaders = moment.kind === StandingsMomentKind.PICK_EM_WEEK ? moment.weekLeaders : [];
  const weekLeadersTitle = moment.kind === StandingsMomentKind.PICK_EM_WEEK
    ? `${moment.eventName}, ${weekLeaders.length < moment.weekEntryCount ? `top ${String(weekLeaders.length)} of ${String(moment.weekEntryCount)}` : 'everyone'}`
    : '';
  const leadersTitle = standingsLeadersTitle(data);
  const personalLines: EntryNews[] = [
    ...data.out.map((out) => ({ ...out, sentence: describeElimination(out, moment.eventName) })),
    ...data.champions.map((champion) => ({ ...champion, sentence: describeChampion(champion) })),
    ...data.cut.map((news) => ({ ...news, sentence: `Missed the cut from ${news.entryName}: ${news.names.join(', ')}.` })),
  ];
  const picksAction = 'Make picks for next week';
  const leaderboardAction = 'Full leaderboard';
  const yourBest = yourBestLine([...data.top, ...data.yours]);
  const placeNote = yourBest ? describePlaceMove(yourBest.movement) : null;
  const bodyBlocks = [
    paragraph(`Hi ${escapeHtml(data.userName)},`),
    paragraph(escapeHtml(wording.lead)),
    ...(yourBest ? [placeCallout(yourBest, placeNote)] : []),
    ...personalLines.map((line) => paragraph(entryNewsHtml(line))),
    ...(weekLeaders.length > 0 ? [sectionTitle(weekLeadersTitle), standingsTable(weekLeaders)] : []),
    sectionTitle(leadersTitle),
    standingsTable(data.top),
    ...(data.yours.length > 0 ? [sectionTitle(data.yours.length === 1 ? 'Your entry' : 'Your entries'), standingsTable(data.yours)] : []),
    ...(nextRows.length > 0 ? [detailList(nextRows)] : []),
    ...(data.picksUrl ? [button(picksAction, data.picksUrl)] : []),
    button(leaderboardAction, data.leaderboardUrl),
  ].join('');
  const textLines = [
    `Hi ${data.userName},`,
    '',
    wording.lead,
    ...(yourBest ? ['', placeCalloutLine(yourBest, placeNote)] : []),
    ...(personalLines.length > 0 ? ['', ...personalLines.map(entryNewsText)] : []),
    ...(weekLeaders.length > 0 ? ['', `${weekLeadersTitle}:`, ...weekLeaders.map(standingsTextLine)] : []),
    '',
    `${leadersTitle}:`,
    ...data.top.map(standingsTextLine),
    ...(data.yours.length > 0 ? ['', `${data.yours.length === 1 ? 'Your entry' : 'Your entries'}:`, ...data.yours.map(standingsTextLine)] : []),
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
    eventStrip: { event: data.event, line: `${data.contestName} · ${String(data.entryCount)} ${data.entryCount === 1 ? 'entry' : 'entries'}` },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks,
    textLines,
  });
}

/** "Chalk won." or "Chalk and Upsets tied for first."; null with no winner. Entries go by their names alone (#1564). */
function describeWinners(winners: readonly StandingsEntryName[]): string | null {
  const names = winners.map((winner) => winner.entryName);
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} won.`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''} tied for first.`;
}

/** "Chalk Talk wins", or "Chalk Talk and Upsets tie for first". */
function winnersHeadline(winners: readonly StandingsEntryName[]): string {
  const names = winners.map((winner) => winner.entryName);
  if (names.length === 0) return 'Final results';
  if (names.length === 1) return `${names[0]} wins`;
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''} tie for first`;
}

/** Under the headline: the winners' squads and the winning score, "Sam · -17". */
function winnersLine(outcome: Extract<ContestResultsOutcome, { kind: typeof ContestResultsKind.SCORED }>): string {
  const squads = [...new Set(outcome.winners.map((winner) => winner.squadName))].join(' and ');
  const score = outcome.top[0]?.score ?? null;
  return score === null ? squads : `${squads} · ${score}`;
}

function renderContestResultsEmail(
  data: ContestResultsEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { outcome } = data;
  if (outcome.kind === ContestResultsKind.NO_SCORES) {
    const cancelled = outcome.cancelledEvents.length === 1 ? `${outcome.cancelledEvents[0]} was` : 'Every event was';
    const lead = outcome.cancelledEvents.length === 0
      ? `${data.contestName} has ended with no scores.`
      : `${cancelled} cancelled, so ${data.contestName} ends with no scores.`;
    return buildMessage(context, {
      templateKey: 'CONTEST_RESULTS',
      subject: `${data.contestName} ended with no scores`,
      preheader: lead,
      title: 'No scores',
      leagueName: data.leagueName,
      bodyBlocks: [paragraph(`Hi ${escapeHtml(data.userName)},`), paragraph(escapeHtml(lead)), button('View contest', data.leaderboardUrl)].join(''),
      textLines: [`Hi ${data.userName},`, '', lead, '', `View contest: ${data.leaderboardUrl}`],
    });
  }
  const lead = [`${data.contestName} is over.`, describeWinners(outcome.winners)].filter((sentence) => sentence !== null).join(' ');
  const tied = outcome.winners.length > 1;
  const congratulations: EntryNews[] = outcome.yourWins.map((win) => ({
    ...win,
    sentence: `Congratulations, ${win.squadName}${tied ? ' tied for first in' : ' won'} ${data.contestName} with ${win.entryName}!`,
  }));
  const leadersTitle = outcome.top.length < outcome.entryCount
    ? `Final top ${String(outcome.top.length)} of ${String(outcome.entryCount)}`
    : 'Final standings';
  const yoursTitle = outcome.yours.length === 1 ? 'Your entry' : 'Your entries';
  const yourBest = yourBestLine([...outcome.top, ...outcome.yours]);
  const placeNote = 'Your final place.';
  const bodyBlocks = [
    paragraph(`Hi ${escapeHtml(data.userName)},`),
    ...congratulations.map((line) => paragraph(`<strong style="color:${EMAIL_THEME.navy};">${entryNewsHtml(line)}</strong>`)),
    paragraph(escapeHtml(lead)),
    ...(yourBest ? [placeCallout(yourBest, placeNote)] : []),
    sectionTitle(leadersTitle),
    standingsTable(outcome.top),
    ...(outcome.yours.length > 0 ? [sectionTitle(yoursTitle), standingsTable(outcome.yours)] : []),
    button('Final leaderboard', data.leaderboardUrl),
  ].join('');
  const textLines = [
    `Hi ${data.userName},`,
    '',
    ...(congratulations.length > 0 ? [...congratulations.map(entryNewsText), ''] : []),
    lead,
    ...(yourBest ? ['', placeCalloutLine(yourBest, placeNote)] : []),
    '',
    `${leadersTitle}:`,
    ...outcome.top.map(standingsTextLine),
    ...(outcome.yours.length > 0 ? ['', `${yoursTitle}:`, ...outcome.yours.map(standingsTextLine)] : []),
    '',
    `Final leaderboard: ${data.leaderboardUrl}`,
  ];
  return buildMessage(context, {
    templateKey: 'CONTEST_RESULTS',
    subject: `Final results: ${data.contestName}`,
    preheader: lead,
    title: 'Final results',
    leagueName: data.leagueName,
    trophy: { eyebrow: `${data.contestName} · Final results`, headline: winnersHeadline(outcome.winners), line: winnersLine(outcome) },
    bodyBlocks,
    textLines,
  });
}

/** The subject, title and sentences an event change email says, by what happened. */
function contestEventChangeWording(data: ContestEventChangedEmailData, dates: EmailDateStyle): { subject: string; title: string; sentences: string[] } {
  const { change } = data;
  switch (change.kind) {
    case ContestEventChangeKind.RESCHEDULED:
      return {
        subject: `New date: ${data.event.eventName}`,
        title: 'Event moved',
        sentences: [
          `${data.event.eventName} has moved from ${formatMove(change.previousStart, change.newStart, dates)}.`,
          ...(change.picksOpen ? [`Picks for ${data.contestName} stay open until the new start.`] : []),
        ],
      };
    case ContestEventChangeKind.CANCELLED:
      return {
        subject: `Cancelled: ${data.event.eventName}`,
        title: 'Event cancelled',
        sentences: [`${data.event.eventName} has been cancelled. It counts for nothing in ${data.contestName}.`],
      };
    case ContestEventChangeKind.TIEBREAKER_GAME_CHANGED: {
      const until = change.gameStartsAt === null ? 'it starts' : `it starts on ${formatInstant(change.gameStartsAt, dates)}`;
      return {
        subject: `New tiebreaker game: ${change.slotName}`,
        title: 'Tiebreaker game changed',
        sentences: [
          `The tiebreaker game for ${change.slotName} in ${data.contestName} has changed.`,
          `Your guess of the total score stays on your entry, and you can change it until ${until}.`,
        ],
      };
    }
  }
}

function renderContestEventChangedEmail(
  data: ContestEventChangedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const { subject, title, sentences } = contestEventChangeWording(data, context);
  return buildMessage(context, {
    templateKey: 'CONTEST_EVENT_CHANGED',
    subject,
    preheader: sentences[0] ?? subject,
    title,
    leagueName: data.leagueName,
    // Only a move has a start worth showing: a cancelled event never will.
    eventStrip: {
      event: data.event,
      line: data.change.kind === ContestEventChangeKind.RESCHEDULED ? formatDay(data.change.newStart, context) : null,
    },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks: [
      paragraph(`Hi ${escapeHtml(data.userName)},`),
      ...sentences.map((sentence) => paragraph(escapeHtml(sentence))),
      button('View contest', data.contestUrl),
    ].join(''),
    textLines: [`Hi ${data.userName},`, '', ...sentences, '', `View contest: ${data.contestUrl}`],
  });
}

function renderContestReopenedEmail(
  data: ContestReopenedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const closesLabel = 'Picks close';
  // To the minute: a postponement is often to later the same day, which the day alone can't say.
  const closesLine = formatInstant(data.closesAt, context);
  const newDay = formatDay(data.event.startsAt, context);
  const postponed = `${data.event.eventName} has been postponed to ${newDay}.`;
  const reopened = `${data.contestName} is open again, so you can make or change your picks before the new start.`;
  return buildMessage(context, {
    templateKey: 'CONTEST_REOPENED',
    subject: `Postponed: ${data.event.eventName}. Picks are open again`,
    preheader: postponed,
    title: 'Event postponed',
    leagueName: data.leagueName,
    eventStrip: { event: data.event, line: newDay },
    notAffiliatedWith: [data.event.sportLeagueName],
    bodyBlocks: [
      paragraph(`Hi ${escapeHtml(data.userName)},`),
      paragraph(escapeHtml(postponed)),
      paragraph(`${strong(data.contestName)} is open again, so you can make or change your picks before the new start.`),
      goldBand(closesLabel, closesLine),
      button('Make your picks', data.contestUrl),
    ].join(''),
    textLines: [
      `Hi ${data.userName},`,
      '',
      postponed,
      reopened,
      '',
      `${closesLabel}: ${closesLine}`,
      `Make your picks: ${data.contestUrl}`,
    ],
  });
}

function renderContestResultsCorrectedEmail(
  data: ContestResultsCorrectedEmailData,
  context: EmailRenderContext,
): SystemEmailMessage {
  const corrected = `A result in ${data.slotName} was corrected after ${data.contestName} settled, so ${data.slotName} was settled again.`;
  const counted = 'The standings and finishes now count the corrected result.';
  return buildMessage(context, {
    templateKey: 'CONTEST_RESULTS_CORRECTED',
    subject: `Results corrected: ${data.contestName}`,
    preheader: corrected,
    title: 'Results corrected',
    leagueName: data.leagueName,
    bodyBlocks: [
      paragraph(`Hi ${escapeHtml(data.userName)},`),
      paragraph(`A result in ${strong(data.slotName)} was corrected after ${strong(data.contestName)} settled, so ${escapeHtml(data.slotName)} was settled again.`),
      paragraph(escapeHtml(counted)),
      button('See the standings', data.leaderboardUrl),
    ].join(''),
    textLines: [
      `Hi ${data.userName},`,
      '',
      corrected,
      counted,
      '',
      `See the standings: ${data.leaderboardUrl}`,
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
  const championshipLine = data.championship === null
    ? displayString('email.yearInReview.noChampionship', { team: data.squadName, year }, language)
    : yearInReviewPlaceLine(data.championship, context);
  const medals: Array<[string, string]> = [
    [displayString('email.yearInReview.firsts', undefined, language), String(data.medals.firsts)],
    [displayString('email.yearInReview.seconds', undefined, language), String(data.medals.seconds)],
    [displayString('email.yearInReview.thirds', undefined, language), String(data.medals.thirds)],
    [displayString('email.yearInReview.topTens', undefined, language), String(data.medals.topTens)],
    [displayString('email.yearInReview.played', undefined, language), String(data.medals.played)],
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
      sectionTitle(championship),
      paragraph(escapeHtml(championshipLine)),
      detailList(medals),
      ...(cupLines.length > 0 ? [sectionTitle(cups), ...cupLines.map((line) => paragraph(escapeHtml(line)))] : []),
      button(buttonLabel, data.squadYearUrl),
    ].join(''),
    textLines: [
      greeting(data.userName, language),
      '',
      lead,
      '',
      `${championship}:`,
      championshipLine,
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

/** "3rd" for a place of 3; a tie ("T3") stays as it is. */
function ordinalPlace(place: string): string {
  if (!/^\d+$/.test(place)) return place;
  const value = Number(place);
  const lastTwo = value % 100;
  const suffix = lastTwo >= 11 && lastTwo <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[value % 10] ?? 'th';
  return `${place}${suffix}`;
}

/** "Up 4 places since the last update."; null with nothing to compare with. */
function describePlaceMove(movement: number | null): string | null {
  if (movement === null) return null;
  if (movement === 0) return 'Same place as the last update.';
  const places = Math.abs(movement) === 1 ? 'place' : 'places';
  return `${movement > 0 ? 'Up' : 'Down'} ${String(Math.abs(movement))} ${places} since the last update.`;
}

/** The reader's place in big type on a gold band, with their entry, its score and `note` beside it. */
function placeCallout(line: StandingsLine, note: string | null): string {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 20px;background:${EMAIL_THEME.goldTint};border-radius:12px;">
    <tr>
      <td width="1" style="padding:16px 0 16px 18px;font-family:Archivo,Arial,sans-serif;font-size:40px;font-weight:800;line-height:1;color:${EMAIL_THEME.navy};white-space:nowrap;vertical-align:middle;">${escapeHtml(ordinalPlace(line.place ?? ''))}</td>
      <td style="padding:16px 18px;font-size:15px;line-height:1.45;color:${EMAIL_THEME.navy};vertical-align:middle;">
        <strong>${line.entryUrl ? entryLink(line.entryName, line.entryUrl) : escapeHtml(line.entryName)}${line.score === null ? '' : ` · ${escapeHtml(line.score)}`}</strong>
        ${note === null ? '' : `<br><span style="color:${EMAIL_THEME.ink};">${escapeHtml(note)}</span>`}
      </td>
    </tr>
  </table>`;
}

/** The callout's plain-text twin: "Your place: 3rd, Fairway Bandits, -8", then the entry's link when it has one. */
function placeCalloutLine(line: StandingsLine, note: string | null): string {
  const place = `Your place: ${ordinalPlace(line.place ?? '')}, ${line.entryName}${line.score === null ? '' : `, ${line.score}`}`;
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

/** "<old> to <new>" for a moved start: the days, or the times when it moved within one day. */
function formatMove(previousStart: Date, newStart: Date, dates: EmailDateStyle): string {
  const sameDay = formatDay(previousStart, dates) === formatDay(newStart, dates);
  const format = sameDay ? formatInstant : formatDay;
  return `${format(previousStart, dates)} to ${format(newStart, dates)}`;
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
