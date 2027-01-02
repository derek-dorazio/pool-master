/**
 * Domain types — TypeScript interfaces for the full PoolMaster domain model.
 *
 * Aligned to poolmaster-contest-structures-v4.md and the active refactor plans.
 * The current backend is centered on roster-based contests and core league/
 * contest operations; deferred mechanics remain in the shared type catalog
 * until they are rebuilt or removed.
 */

import type { SlotPeriods } from './slot-periods';
import type {
  SeriesFormat,
  TemplateCoverageMode,
  AuthProvider,
  ProviderCode,
  UserStatus,
  ContestEntryStatus,
  EmailSubjectKind,
  ContestStatus,
  CupCoverage,
  CupName,
  CupStatus,
  CupTrophy,
  EmailMessageStatus,
  EmailSkipReason,
  EmailSuppressionReason,
  EmailTemplateKey,
  EventEmailDelivery,
  LeagueFeatureSwitch,
  InvitationStatus,
  InviteType,
  LeagueIconKey,
  LeaguePlan,
  LeagueMembershipStatus,
  LeagueRole,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  JobTrigger,
  ParticipantStatus,
  ParticipantType,
  SeasonSlotStatus,
  ContestType,
  SlotKind,
  Sport,
  SquadMembershipStatus,
  SquadStatus,
  LeagueStatus,
  SquadOwnerInvitationStatus,
  TeamIconKey,
  TierAssignmentMode,
  TimeFormat,
  ColorScheme,
  PredictionVoidReason,
} from '@poolmaster/contract';
import type { SettledPick } from './settled-results';
import type { ContestTypeDefinition } from './contest-type-definition';

// --- Base ---

export interface DomainEntity {
  id: string;
  createdAt: Date;
  updatedAt: Date;
}

// --- Identity ---

/** Core user-account record used across PoolMaster services. */
export interface User extends DomainEntity {
  email: string;
  username: string;
  firstName: string;
  lastName: string;
  /** Active, inactive (left the site) or suspended (locked out by a root admin) (#2415). */
  status: UserStatus;
  authProvider?: AuthProvider;
  isRootAdmin?: boolean;
  timezone?: string;
  locale?: string;
  timeFormat?: TimeFormat;
  colorScheme?: ColorScheme;
}

// --- League ---

/** Core league record that powers league-home, invites, and commissioner management. */
export interface League extends DomainEntity {
  leagueCode: string;
  name: string;
  /** `null` in an update clears it; `undefined` leaves it unchanged. */
  description?: string | null;
  /** Moves only by `LEAGUE_STATUS_MOVES`, in the league repository adapter; read through `isActiveLeague`. */
  status: LeagueStatus;
  iconKey: LeagueIconKey;
  /** The league championship's name (#863), shown after its year: "2026 Derek's Pool Cup". */
  cupName: string;
  /** The points profile every open cup and the open championship year score on (#2035). Standard at creation. */
  platformPointsProfileId: string;
  /** Which finishes the open championship year counts (#2035). All contests at creation. */
  platformChampionshipProfileId: string;
  /** Whether the record book shows its Hall of Lame rows (#873). On at creation. */
  hallOfLameVisible: boolean;
  /** What the league may do (#943): ask the plan entitlements service, never compare plans. PREMIUM at creation. */
  plan: LeaguePlan;
  /** When the league's gifted plan ends (#986, the #931 plan §3): six months after signup at creation. */
  planRenewsAt: Date;
  /** How the commissioners hear about upcoming events (#851): one email per event, or a weekly digest. PER_EVENT at creation. */
  eventEmailDelivery: EventEmailDelivery;
  /** Whether the league championship shows (#2667). ON at creation; OFF hides it, and the year still closes. */
  championshipSwitch: LeagueFeatureSwitch;
  /** Whether the league's cups and trophy shelf show (#2667). ON at creation; OFF hides them, and cups are still crowned. */
  cupsSwitch: LeagueFeatureSwitch;
}

/** User membership within a league. */
export interface LeagueMembership extends DomainEntity {
  leagueId: string;
  userId: string;
  role: LeagueRole;
  status: LeagueMembershipStatus;
  joinedAt: Date;
}

/** Team-like grouping owned inside a league for contests that need squad context. */
export interface Squad extends DomainEntity {
  leagueId: string;
  createdBy: string;
  name: string;
  iconKey: TeamIconKey;
  /** Moves only by `SQUAD_STATUS_MOVES`, in the squad repository adapter; read through `isActiveSquad`. */
  status: SquadStatus;
}

/** User membership within a squad. */
export interface SquadMembership extends DomainEntity {
  squadId: string;
  leagueId: string;
  userId: string;
  status: SquadMembershipStatus;
  joinedAt: Date;
}

/** Email-driven invitation to add or replace a team owner inside a league. */
export interface SquadOwnerInvitation extends DomainEntity {
  leagueId: string;
  squadId: string;
  email: string;
  inviteCode: string;
  status: SquadOwnerInvitationStatus;
  /** Who sent it; null once that account is deleted. */
  invitedBy: string | null;
  expiresAt?: Date;
  acceptedAt?: Date;
  acceptedBy?: string;
  replacementForUserId?: string;
}

/** Direct email or link-based invitation into a league. */
export interface LeagueInvitation extends DomainEntity {
  leagueId: string;
  email?: string;
  inviteCode: string;
  inviteType: InviteType;
  status: InvitationStatus;
  maxUses: number;
  currentUses: number;
  /** Who sent it; null once that account is deleted. */
  invitedBy: string | null;
  expiresAt?: Date;
  acceptedAt?: Date;
  acceptedBy?: string;
}

/**
 * One system email to one person, in the outbox (#844): queued, then sent by the sender, or
 * skipped with the reason. Its content is rendered when it is queued, so what is sent is what was
 * stored; the bodies are cleared after 7 days and the row is deleted after 30.
 */
export interface EmailMessage extends DomainEntity {
  templateKey: EmailTemplateKey;
  /** The user it goes to; absent for an address with no account yet (an invite). */
  recipientUserId?: string;
  recipientEmail: string;
  leagueId?: string;
  contestId?: string;
  entryId?: string;
  invitationId?: string;
  /** What it is about (#2418): its kind's own table holds the typed subject. */
  subjectKind: EmailSubjectKind;
  /** Who it is to, as a subject's unique key compares recipients (`emailRecipientKey`). */
  recipientKey: string;
  /** The email a root admin's copy repeats (#1870); unset on every other email. */
  adminCopyOfEmailMessageId?: string;
  fromName: string;
  fromAddress: string;
  /** Absent on a skipped email and once the bodies are cleared. */
  subject?: string;
  textBody?: string;
  htmlBody?: string;
  /** The one-click unsubscribe URL, sent as List-Unsubscribe, on an email a member can turn off. */
  listUnsubscribeUrl?: string;
  status: EmailMessageStatus;
  /** Set exactly when the status is SKIPPED. */
  skipReason?: EmailSkipReason;
  /** Tries so far, the current one included. */
  attempts: number;
  /** When a queued email is due, or when a sender's claim on it lapses. */
  nextAttemptAt?: Date;
  lastError?: string;
  /** The transport's id for the sent email; SES's id matches its delivery events. */
  providerMessageId?: string;
  sentAt?: Date;
}

/** An address the app no longer emails: it bounced for good or its owner marked an email as spam. */
export interface EmailSuppression extends DomainEntity {
  /** Lower-cased. */
  email: string;
  suppressionReason: EmailSuppressionReason;
  /** The email whose bounce or complaint put the address here, while that row exists. */
  emailMessageId?: string;
}

// --- Sport & Participant ---

/**
 * The reference row for a built sport (#603). `sport` is the sport itself; what a screen calls it
 * comes from code, not from this row. Who competes and how it is scored are each sport league's (#2001).
 */
export interface SportConfig extends DomainEntity {
  sport: Sport;
  /** Its name in addresses (#2042): `football`. Stored, never built from the code. */
  urlSegment: string;
  /** Where it sits wherever sports are listed together, the most popular first; lower first. */
  displayOrder: number;
}


/** Normalized participant record imported from one or more data providers. */
export interface SportLeagueParticipant extends DomainEntity {
  /** The one sport league the participant competes in (#1853); the sport is the league's. */
  sportLeagueId: string;
  /** Current rank in the sport league; 1 is best. Null when unranked. */
  ranking: number | null;
  name: string;
  participantType: ParticipantType;

  // Enriched profile fields
  firstName?: string;
  lastName?: string;
  shortName?: string;
  nationality?: string;
  /** A team's abbreviation as its feed sends it (KC); a player's team and position are their roster row's (#2025). */
  abbreviation?: string;
  status: ParticipantStatus;
}

/**
 * A provider's id for a participant (#2040): the only place a participant's feed id is kept. Unique
 * per provider, sport league and kind of participant, so `externalId` is the provider's raw id.
 */
export interface SportLeagueParticipantProviderMapping extends DomainEntity {
  participantId: string;
  /** The participant's sport league: a feed id names one participant per sport league (#1853). */
  sportLeagueId: string;
  /** The participant's kind: a team id and a player id the feed numbers alike never collide. */
  participantType: ParticipantType;
  /** The Provider row's id. */
  providerId: string;
  /** The provider's own id for the participant, never prefixed. */
  externalId: string;
  mappedAt: Date;
}

/** A participant's id at a provider with that provider's name, as a root admin reads it. */
export interface NamedParticipantProviderMapping extends SportLeagueParticipantProviderMapping {
  providerName: string;
}

// --- Contest ---

/** The Game a squares contest is played on (#2050): every squares read starts from its id (#2019). */
export interface ContestSquaresGame {
  sportEventRoundMatchGameId: string;
}

/**
 * Core contest record representing a pool or competition within a league: the one home of each of
 * its properties, for a function to name the ones it reads (`Pick<Contest, ...>`). A read answers
 * one of the depths below it (`ContestRow`, `ContestWithCoverage`, `ContestWithDraw`,
 * `ContestWithSport`).
 */
export interface Contest extends DomainEntity {
  leagueId: string;
  /**
   * The events of the slots the contest covers (#2014), each once, by start date. One for a golf
   * or race contest, several for a pick'em season.
   */
  sportEventIds: string[];
  name: string;
  status: ContestStatus;
  contestType: ContestType;
  /**
   * What its contest type is (#4419): the type's definition, attached by the adapter that builds
   * the contest and never stored (the row holds `contestType`). Read a type's fact here
   * (`contest.typeDefinition.board`), never from a list or a branch keyed by the type.
   */
  typeDefinition: ContestTypeDefinition;
  /** The sport of its Season's league, and that sport's URL segment (#2042). */
  sport: Sport;
  sportUrlSegment: string;
  /** Its Season's name ("2025-26") and its sport league's ("NFL"): what names what it is played on (`contestEventName`, #3980). */
  seasonName: string;
  sportLeagueName: string;
  /** How the contest covers its Season's slots: its template's coverage mode, read through its configuration (#2010). Null for a contest with no configuration. */
  coverageMode: TemplateCoverageMode | null;

  // Timing
  /**
   * When the commissioner opened the contest to the league (#845). Absent for a draft, and for a
   * contest opened before this was kept.
   */
  openedAt?: Date;
  endsAt?: Date;
  /**
   * When a random-draw contest's draw dealt its picks (#601). Set only by the draw; from then
   * on the contest takes no entry changes and its picks are public. Undefined, never left out,
   * while it is not drawn: a contest read without its draw must not pass for one not drawn.
   */
  drawnAt: Date | undefined;
  /**
   * A squares contest's one Game (#711, #2050), in a covered slot, and the match it is a Game
   * of: its kickoff closes the contest. Undefined, never left out, for every other contest: a
   * contest read without its Game must not pass for one with none. The squares digits' draw sets
   * `drawnAt` too.
   */
  squaresGame: ContestSquaresGame | undefined;
  /**
   * The definitions of the slots the contest covers (#2014), one per covered Season slot, in play
   * order: what knockout round values, bracket games and coverage checks read.
   */
  coveredSlotDefinitionIds: string[];
  /** The Season slots themselves, in the same order: a contest's coverage, written once at creation. */
  coveredSeasonSlotIds: string[];
  /** The same Season slots with what a screen shows of each (#2014): its event, kind, status and competition. */
  coveredSlots: ContestCoveredSlot[];
  /**
   * The contest's league's status (#2692, #3024), read from the league on every read and never
   * stored: an inactive league is read-only (`isLeagueReadOnly`), so its contests take no entries
   * or pick changes, while results and standings go on.
   */
  leagueStatus: LeagueStatus;
  /** The Season the contest plays in (#2014), fixed at creation: every covered slot is one of its. */
  sportLeagueSeasonId: string;
  /**
   * That Season's championship year (#2021), copied onto the contest at creation and held to the
   * Season by a composite key: the year its cup, championship and history count it in.
   */
  championshipYear: number;
}

/**
 * A contest's own columns (#3986): which contest it is, its league, name, type (with what that
 * type is, `typeDefinition`), status and year.
 * The first of four depths a contest is read at, each holding the one before
 * (`ContestWithCoverage`, `ContestWithDraw`, `ContestWithSport`): a function takes the narrowest it
 * reads, so a deeper read can always be handed to it and a shallower one does not compile.
 * Don't use for: its slots or events (`ContestWithCoverage`).
 */
export type ContestRow = Pick<Contest,
  'id' | 'leagueId' | 'name' | 'status' | 'contestType' | 'typeDefinition' | 'openedAt' | 'endsAt' | 'sportLeagueSeasonId' | 'championshipYear' | 'createdAt' | 'updatedAt'>;

/**
 * A contest's own row and the Season slots it covers, in play order (#3986), with the events those
 * slots are played in: what settling it, moving its coverage or naming one of its slots reads.
 * Don't use for: whether it takes or shows picks, or when a squares contest closes, which also
 * need the league's status, the draw and the Game (`ContestWithDraw`).
 */
export type ContestWithCoverage = ContestRow & Pick<Contest, 'sportEventIds' | 'coveredSlotDefinitionIds' | 'coveredSeasonSlotIds' | 'coveredSlots'>;

/**
 * A contest with its coverage, its league's status, its draw and its squares Game (#3986): what
 * decides whether it takes entries and picks, whether it shows them, and when it closes. The pick
 * rooms, the boards, opening it and its reminders read it.
 * Don't use for: a check of its row (`ContestRow`) or of its slots alone (`ContestWithCoverage`).
 */
export type ContestWithDraw = ContestWithCoverage & Pick<Contest, 'leagueStatus' | 'drawnAt' | 'squaresGame'>;

/**
 * A contest as the contest pages show it (#3986): with its draw, its Season's sport and that
 * sport's URL segment, which a page names it by, and its Season's and sport league's names, which
 * name what it is played on (#3980).
 * Don't use for: a rule or a job, which reads its events' sport (`ContestWithDraw`).
 */
export type ContestWithSport = ContestWithDraw & Pick<Contest, 'sport' | 'sportUrlSegment' | 'seasonName' | 'sportLeagueName' | 'coverageMode'>;

/**
 * What the contest status check works out and keeps a contest's times from (#4095): its draw, its
 * covered slots' times and its squares Game. Its status and last change are its own row's
 * (`ContestRow`), read for each request.
 * Don't use for: showing a contest or one of its slots (`ContestWithSport`), or any other rule.
 */
export type ContestStatusSource = Pick<Contest, 'typeDefinition' | 'drawnAt' | 'squaresGame'> & {
  coveredSlots: Pick<ContestCoveredSlot, 'seasonSlotId' | 'sportEventId' | 'status' | 'startsAt' | 'locksAt' | 'playOrder'>[];
};

/**
 * What decides whether a contest takes entries now, and nothing more (#3978): its status, its
 * league's, its draw, its events, and what its window closes on, its covered slots' locks or a
 * squares grid's Game. Every deeper read holds it, so `ContestService.filterEntriesOpen` takes any.
 * Its slots come in no order and say none, so nothing here answers where the contest starts.
 * Don't use for: its picks or its pages (`ContestWithDraw`).
 */
export type ContestEntryWindow = Pick<Contest, 'id' | 'status' | 'typeDefinition' | 'leagueStatus' | 'drawnAt' | 'squaresGame' | 'sportEventIds'>
  & { coveredSlots: Pick<ContestCoveredSlot, 'seasonSlotId' | 'sportEventId' | 'status' | 'locksAt'>[] };

/**
 * A contest as the league's contest list reads it (#4146): what the row shows of the contest and
 * its Season, and what its close, its start, whether it takes entries and what it is played on are
 * worked out from: every slot it covers, in play order, each with only what those four read.
 * Don't use for: one contest whole (`ContestWithSport`), or a slot as a screen names it
 * (`ContestCoveredSlot`).
 */
export type ListedContest = Omit<ContestEntryWindow, 'coveredSlots'>
  & Pick<Contest, 'name' | 'contestType' | 'leagueId' | 'championshipYear' | 'sport' | 'sportUrlSegment' | 'seasonName' | 'sportLeagueName' | 'coverageMode'>
  & { coveredSlots: Pick<ContestCoveredSlot, 'seasonSlotId' | 'sportEventId' | 'status' | 'startsAt' | 'locksAt' | 'slotKind' | 'weekNumber' | 'playOrder'>[] };

/** An open contest as the plan usage names it (#3978): its entry window and its name. */
export type OpenContestWindow = ContestEntryWindow & Pick<Contest, 'name'>;

/**
 * One Season slot a contest covers (#2014), with what a screen names and orders it by. Its status
 * is the Season slot's own; its event is the event that plays it, absent until one does.
 */
export interface ContestCoveredSlot {
  /** The contest's own row for the slot (`ContestSeasonSlot`): what an entry's slot rows key by (#2016). */
  contestSeasonSlotId: string;
  seasonSlotId: string;
  slotDefinitionId: string;
  /** The definition's code in its league, such as WEEK_14 or FINAL; nothing parses it. */
  key: string;
  /** The league's proper name for the slot, or a test slot's name with its label (`testSlotName`); null when the kind names it. */
  name: string | null;
  slotKind: SlotKind;
  /** How a match of the slot is won, the Season slot's own: what a bracket board's tiebreaker line reads of its final (#4622). */
  seriesFormat: SeriesFormat;
  /** Whether a game of the slot can finish level, its definition's: what a pick'em's rules line reads (`contestGamesOf`, #4623). */
  canEndTied: boolean;
  /** What a game of the slot is played in, its definition's (#2047): what a squares contest's rules line reads (`contestGamesOf`, #4623). Null for a game kept by no period. */
  periods: SlotPeriods | null;
  /** For a WEEK slot, its week. */
  weekNumber: number | null;
  status: SeasonSlotStatus;
  /** The earliest start of the slot's Games; null until the sync places one (a playoff round before the one ahead of it is played). */
  startsAt: Date | null;
  endsAt: Date | null;
  /**
   * When entries and picks on the slot close (#3074): Poolmaster's own lock, kept apart from the
   * start (`LockTimeService`). Null while the slot has no Game lock, start or window: it takes none.
   */
  locksAt: Date | null;
  /** A test slot (QA only): the sync never schedules it, so its event's start stands for its own. */
  isTestData: boolean;
  sportEventId: string | null;
  /**
   * Whether the contest has settled the slot's games (#4064): a pick'em or survivor week, or a
   * bracket, whose picks then show what the settle saved on them
   * (`ContestEntryRoundMatchPrediction.settled`). As of when the contest was read, so a reader of
   * the picks reads the contest first. Always false for a roster contest, which counts no games.
   */
  gamesSettled: boolean;
  /** The competition the slot is in, such as REGULAR or CFP, and its name when it has one. */
  competitionCode: string;
  competitionName: string | null;
  /** Whether the contest ended before this slot, so it does not play it (`slotsPlayed`, #4625). */
  isAfterEnd: boolean;
  /**
   * Its place in the contest's play order, 0 first, given by the contests adapter as it puts the
   * slots in that order (`coveredSlotsInPlayOrder`). What says which slot the contest starts on
   * (`startingSlotOf`), never a slot's index in a list.
   */
  playOrder: number;
}

/**
 * A cup a sport league's Seasons can have (#2036): the PGA TOUR's Season Cup or Majors Cup, with
 * what it covers and which contest types it counts. Seeded by migration.
 */
export interface CupDefinition {
  id: string;
  sportLeagueId: string;
  key: string;
  coverage: CupCoverage;
  nameKind: CupName;
  /** The proper part of a NAMED cup's name ("US Open"); null for every other kind. */
  properName: string | null;
  /** The slot definitions a LISTED_SLOTS cup covers; empty for ALL_SLOTS. */
  slotDefinitionIds: string[];
  /** The contest types it counts: at least one. */
  contestTypes: ContestType[];
}

/**
 * One of a sport league Season's cups in a league (#841, #2036): the 2026 PGA TOUR Season Cup.
 * Made with the league's first contest its definition counts, never deleted; while OPEN its
 * standings are worked out from its contests' frozen places. What a crowned one shows is its saved
 * record (`CrownedCupReader`), not this row.
 */
export interface Cup {
  id: string;
  leagueId: string;
  sportLeagueId: string;
  /** The Season it adds up, whose championship year is the cup's. */
  sportLeagueSeasonId: string;
  /** Which of the sport league's cups it is. */
  cupDefinitionId: string;
  status: CupStatus;
  /** When it crowned, on its own once its season was over (#2036); null while OPEN. */
  crownedAt: Date | null;
  createdAt: Date;
}

/** One squad's frozen place in a crowned cup (#841), written once at crowning. */
export interface CupStanding {
  cupId: string;
  squadId: string;
  position: number;
  displayPosition: string;
  /** Tenths of a point. */
  points: number;
  wins: number;
  podiums: number;
  contestsCounted: number;
  /** Its trophy for 1st, 2nd or 3rd; null below the podium or at 0 points. */
  trophy: CupTrophy | null;
}

/**
 * One squad's finish in one settled contest (#863, #2022), from its best entry: written when the
 * contest settles, rewritten only by a Re-settle. A squares contest has none.
 */
export interface ContestSquadFinish {
  leagueId: string;
  /** Its contest's championship year (#2021). */
  championshipYear: number;
  squadId: string;
  contestId: string;
  /** The squad's best entry's place, 1 best. */
  place: number;
  /** Squads tied at the place, this one included; a squad's own entries never count twice (#4624). */
  tiedCount: number;
  rankedEntryCount: number;
}

/** A finish with when its contest settled (`Contest.settledAt`), the one completion time, as an open year's standings order it. */
export interface SettledContestSquadFinish extends ContestSquadFinish {
  settledAt: Date;
}

/** Tier definition used for tiered contest-selection modes. */
export interface TierDefinition {
  tierId: string;
  tierName: string;
  tierNumber: number;
  picksFromTier: number;
  rankingRange?: [number, number];
  priceRange?: [number, number];
  maxParticipants?: number;
  participantIds: string[];
}

// --- Pricing & Tier Configuration ---

/** Tier assignment configuration for contests that use tier-based selection. */
export interface TierConfig {
  contestId: string;
  sport: Sport;
  assignmentMode: TierAssignmentMode;
  tiers: TierDefinition[];
}

// --- Entry & Picks ---

/**
 * An entry in a contest — one per league member per contest.
 * For roster-based contests, this owns the selected roster.
 */
export interface ContestEntry extends DomainEntity {
  contestId: string;
  squadId: string;
  entryNumber: number;
  name: string;
  /** The entry's row for each slot of its contest it has one for (#2016), in no particular order. */
  slots: ContestEntrySlotStatus[];
}

/**
 * An entry's draft/submitted status for one covered slot of its contest (#2016): "submit week 6",
 * "submit your Masters picks". Pick'em and survivor have one per covered slot, every other type
 * one, for its first covered slot. Only a slot the entry submitted counts for it.
 */
export interface ContestEntrySlotStatus {
  /** The contest's covered slot (`ContestCoveredSlot.contestSeasonSlotId`). */
  contestSeasonSlotId: string;
  status: ContestEntryStatus;
  /** When the slot's picks were last submitted; absent while a draft. */
  submittedAt?: Date;
  /**
   * The entry's tiebreaker guess, stored once on this row (#717, #2016): the total points of the
   * slot's tiebreaker game in a prediction contest, the entry's tiebreaker in a roster contest.
   * Absent until given.
   */
  tiebreakerValue?: number;
}

/**
 * A single pick within an entry's roster (for squad selection contests).
 * Created during a snake draft, tiered pick, or budget pick.
 */
export interface ContestEntryPick extends DomainEntity {
  entryId: string;
  sportEventParticipantId: string;
  isAutoPicked: boolean;
  lineupSlot?: number;
  /** A random draw's deal order; none for a member's pick, ordered by `pickedAt` (#2630). */
  pickSequence?: number;
  pickedAt: Date;
}

/**
 * A prediction contest entry's pick of one game (#716): the team it says wins (there are no tie
 * picks, #2016), and in a confidence pool the value it gives that pick. One per entry per game.
 */
export type ContestEntryRoundMatchPrediction = DomainEntity & {
  contestEntryId: string;
  sportEventRoundMatchId: string;
  /**
   * The field row of the team picked to win; null for a pick of a play-in-fed seat. Exactly one of
   * this and `fedSeasonSeatId` is set: `holderOf` reads which (#3843), and `pickedTeamOf` the team it means.
   */
  sportEventParticipantId: string | null;
  /**
   * The main-round Season seat a play-in feeds, picked as the seat, never as a play-in team
   * (10h.2f.2): the team that comes through it is the pick. Null for a team pick.
   */
  fedSeasonSeatId: string | null;
  /** Null in a straight-up pool, and in a confidence pool until the entry gives one. */
  confidence: number | null;
  pickedAt: Date;
  /** When and why the pick was voided (its game moved or was postponed); null for a pick that stands. */
  void: PredictionVoid | null;
  /**
   * How the pick settled, saved by its slot's settle (#3969); null while its slot is not settled and
   * for a pick the settle scores nothing for (a voided pick, a game outside the contest).
   * Don't use for: a pick still in play, whose outcome the board works out from its game.
   */
  settled: SettledPick | null;
};

/** A voided game pick's when and why (#2016). */
export interface PredictionVoid {
  at: Date;
  reason: PredictionVoidReason;
}

// --- Payout Configuration ---

export interface PayoutConfig {
  entryFee?: number;
  prizePool?: number;
  payoutStructure: PayoutSlot[];
  intermediatePrizes: IntermediatePrize[];
}

/** Single payout slot for final standings. */
export interface PayoutSlot {
  rank: number;
  percentage: number;
  fixedAmount?: number;
}

/** Intermediate prize configured outside the final standings table. */
export interface IntermediatePrize {
  name: string;
  description?: string;
  amount?: number;
  percentage?: number;
}

// --- Platform & Ingestion ---

/** What a sync run did, as its columns hold it (#1999): its outcome code and error (#2095), counts and errors. */
export interface ProviderSyncRunOutcome {
  /** Why it ended as it did, where its status alone does not say; null otherwise (#2095). */
  outcomeCode: ProviderSyncRunOutcomeCode | null;
  /** A FAILED run's error; null for any other run. */
  errorMessage: string | null;
  /** Its numeric counts by name, for the root admin's diagnostics. */
  stats: Record<string, number>;
  /** The rows it created or updated; null until it completes, or when it counted none. */
  changedCount: number | null;
  /** The errors it hit; a FAILED run has at least one. */
  errorCount: number;
}

/**
 * One feed's sync against a provider — the ingestion history, with its outcome in columns
 * (#1999). Its detailed diagnostics are read one run at a time, as a
 * `ProviderSyncRunWithDetails`. A problem the sync found is a sync finding, not part of the run.
 */
export interface ProviderSyncRun {
  id: string;
  /** The Provider row the run read (#2040). */
  providerId: string;
  /** That Provider's code, read with the run (#3421): with `providerId`, the row a finding of the run names. */
  providerCode: ProviderCode;
  /** That Provider's name, read with the run. */
  providerName: string;
  /** Its sport league's sport, read through the league (#2042); null for a run with no sport league. */
  sport: Sport | null;
  /**
   * The provider's id for the run's event, read through `sportEventId` (#2040): null for a
   * whole-sport run, and for a run of a provider event linked to no event of ours.
   */
  eventId: string | null;
  /** What the run syncs and what started it (#1819). */
  kind: ProviderSyncKind;
  trigger: JobTrigger;
  /** The sport league of an EVENTS run, or of a FIELD or SCORES run's event, where known. */
  sportLeagueId: string | null;
  /** The event of a FIELD or SCORES run, in PoolMaster's own ids, where known. */
  sportEventId: string | null;
  /** The background job that ran it; null for a run no job ran. */
  backgroundJobId: string | null;
  status: ProviderSyncRunStatus;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  outcomeCode: ProviderSyncRunOutcomeCode | null;
  errorMessage: string | null;
  stats: Record<string, number>;
  changedCount: number | null;
  errorCount: number;
}

/**
 * One sync run with its detailed diagnostics: the changed rows, the ingestion job record, and
 * the raw provider payload. `details` is null before the run starts and once the nightly
 * cleanup has cleared it, 30 days after submission.
 */
export interface ProviderSyncRunWithDetails extends ProviderSyncRun {
  details: Record<string, unknown> | null;
}

/** A runtime-tunable platform setting, stored as one JSON document per key. */
export interface PlatformRuntimeConfig extends DomainEntity {
  configKey: string;
  configJson: unknown;
  updatedById: string | null;
}

/** One saved change to a platform setting (#450). Append-only. */
export interface PlatformRuntimeConfigChange {
  id: string;
  configKey: string;
  /** Null when the save created the setting's first stored value. */
  previousJson: unknown;
  newJson: unknown;
  changedById: string | null;
  changedAt: Date;
}

