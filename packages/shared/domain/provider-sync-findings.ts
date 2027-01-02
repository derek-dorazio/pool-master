/**
 * Sync findings (#1999, league model 2): one list of the problems the sync found, each with its
 * severity, its status and what an admin can do about it. A finding always names its sport
 * league; its event, Provider and the provider's own value are there when its kind has them.
 */
import { MINUTE_MS } from './durations';
import { type AdminOverrideFact, ProviderSyncFindingAction, type ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, ProviderSyncFindingReason, SlotProviderMatchType, type CupName, type EventNameFields, type ProviderSyncKind, type SeriesFormat, type SlotKind, type Sport } from '@poolmaster/contract';
import type { BackgroundJobStarter } from './background-jobs';
import type { IdentityMappedValueKind, OverdueGameFindingKind, ProviderSyncFindingKindDefinition, ProviderSyncFindingOwnSubject } from './provider-sync-finding-kind-definition';
import type { ProviderPlace, ProviderSeasonPlace } from './slot-matching';

/**
 * A place as a finding's subject names it (#2442): a season place in its typed columns, a vendor
 * id (a tournament's) as the feed's value.
 */
export function findingSubjectOfPlace(place: ProviderPlace): { providerValue: string | null; providerSeasonPlace: ProviderSeasonPlace | null } {
  return place.matchType === SlotProviderMatchType.SEASON_PLACE
    ? { providerValue: null, providerSeasonPlace: { seasonType: place.seasonType, place: place.place } }
    : { providerValue: place.code, providerSeasonPlace: null };
}

/** What a finding is about: one row per kind and subject. */
export interface ProviderSyncFindingSubject {
  kind: ProviderSyncFindingKind;
  sportLeagueId: string;
  sportEventId: string | null;
  /** The Provider row (`providers.id`). */
  providerId: string | null;
  /** What the feed sent that nothing maps, such as a participant id. */
  providerValue: string | null;
  /**
   * The season type and place the feed put games in, for a finding about a place (#2442): typed,
   * never a code in `providerValue`. Left out, or null, for every other finding.
   */
  providerSeasonPlace?: ProviderSeasonPlace | null;
  /** The sync a SYNC_FAILED (#2092) or SYNC_ROWS_FAILED (#4494) finding is about; no other kind has one, so it is left out. */
  syncKind?: ProviderSyncKind | null;
  /** Our own participant the finding is about, for a kind that declares it (#2347); left out otherwise. */
  participantId?: string | null;
  /** Our own Season slot the finding is about, for a kind that declares it (#2347); left out otherwise. */
  seasonSlotId?: string | null;
  /** Our own cup the finding is about, for a kind that declares it (#2036); left out otherwise. */
  cupId?: string | null;
  /** The root admin's override the finding is about, for a kind that declares it (#3281); left out otherwise. */
  adminOverrideId?: string | null;
  /** The competition a seed load raised it for (SEED_GROUP_UNMAPPED, #3398); left out otherwise. */
  sportLeagueCompetitionId?: string | null;
  /** The Season whose schedule is unstated (SEASON_SCHEDULE_NOT_COMPLETE, #2644); left out otherwise. */
  sportLeagueSeasonId?: string | null;
  /** The series match whose Games do not fit it (SERIES_GAMES_DO_NOT_FIT, #3656); left out otherwise. */
  sportEventRoundMatchId?: string | null;
}

/** The sync raising a finding: its subject, how serious it is, and the feed's name for the value. */
export interface ProviderSyncFindingRaise extends ProviderSyncFindingSubject {
  severity: ProviderSyncFindingSeverity;
  providerValueName: string | null;
  /** Why it was raised, where its kind alone does not say (#2677); left out, the stored reason stays. */
  reason?: ProviderSyncFindingReason | null;
  /** How many, for a reason that counts (GAME_AMBIGUOUS_ON_DAY, ROUNDS_NOT_SCORED), a SERIES_GAMES_DO_NOT_FIT finding's decided Games, and a SYNC_ROWS_FAILED finding's rows; left out otherwise. */
  reasonCount?: number | null;
  /** The run that raised it, kept as the latest (the run a SYNC_FAILED or SYNC_ROWS_FAILED finding is about). */
  syncRunId?: string | null;
}

/** A finding the sync's raise opened: new, or resolved before and seen again. */
export interface ProviderSyncFindingOpened {
  id: string;
  kind: ProviderSyncFindingKind;
  severity: ProviderSyncFindingSeverity;
  sportLeagueId: string;
}

/** The root admin who last set a finding's status, named as screens name a person. */
export type ProviderSyncFindingChanger = BackgroundJobStarter;

export interface ProviderSyncFinding {
  id: string;
  kind: ProviderSyncFindingKind;
  /** What its kind is (#4423), attached by the adapter that reads it: the facts of the kind are read from here. */
  kindDefinition: ProviderSyncFindingKindDefinition;
  severity: ProviderSyncFindingSeverity;
  status: ProviderSyncFindingStatus;
  sportLeague: { id: string; name: string; sport: Sport; sportUrlSegment: string };
  /** Its event, named as every read names one (#2314). */
  sportEvent: ({ id: string } & EventNameFields) | null;
  /** The Provider it is about, with whether that provider names our own keys (#3282). */
  provider: { id: string; name: string; namesOurKeys: boolean } | null;
  providerValue: string | null;
  providerValueName: string | null;
  /** Why it was raised (#2677); null where its kind says it all. */
  reason: ProviderSyncFindingReason | null;
  /** How many, for a reason that counts; null otherwise. */
  reasonCount: number | null;
  /** The season type and place the finding is about (#2442); null for a finding about no place, or a vendor id's. */
  providerSeasonPlace: ProviderSeasonPlace | null;
  /** The sync a SYNC_FAILED or SYNC_ROWS_FAILED finding is about; null for every other kind. */
  syncKind: ProviderSyncKind | null;
  /** Our own participant it is about (a PLAYER_RATING_HISTORY_MISSING or ROSTER_TEAM_NOT_IN_SEASON finding's team); null for other kinds. */
  participant: { id: string; name: string } | null;
  /** Our own Season slot it is about; null for kinds that name none. */
  seasonSlot: ProviderSyncFindingSeasonSlot | null;
  /** Our own cup it is about (#2036); null for kinds that name none. */
  cup: ProviderSyncFindingCup | null;
  /** The root admin override it is about (#3281), the fact that override is of and the id of the row it hangs on (#3284); null for kinds that name none. */
  adminOverride: { id: string; fact: AdminOverrideFact; subjectId: string } | null;
  /** The competition it is about (a SEED_GROUP_UNMAPPED finding's, #3398); null for kinds that name none. */
  competition: ProviderSyncFindingCompetition | null;
  /** The Season it is about (a SEASON_SCHEDULE_NOT_COMPLETE finding's, #2644), by its name; null for kinds that name none. */
  sportLeagueSeason: { id: string; name: string } | null;
  /** The match it is about, with its series' length: a SERIES_GAMES_DO_NOT_FIT finding's series (#3656), or the match whose fed final a FEED_RESULT_NOT_APPLIED finding says was refused (#3833); null for kinds and rows that name none. */
  match: ProviderSyncFindingMatch | null;
  waiveNote: string | null;
  firstSeenAt: Date;
  lastSeenAt: Date;
  /** How many sync passes have raised it. */
  seenCount: number;
  statusChangedAt: Date;
  /** Null when the sync set its status, or the admin's account is gone. */
  statusChangedBy: ProviderSyncFindingChanger | null;
}

/** A finding's match: where it is in its event's bracket, how many games it has (1 for a single game), and how it is won. */
export interface ProviderSyncFindingMatch {
  id: string;
  roundNumber: number;
  matchNumber: number;
  seriesGames: number;
  seriesFormat: SeriesFormat;
}

/** A finding's competition: its key, and the league's own proper name for it where it has one. */
export interface ProviderSyncFindingCompetition {
  id: string;
  code: string;
  name: string | null;
}

/** A finding's cup, with what the screens name a cup by: its league, year and name kind. */
export interface ProviderSyncFindingCup {
  id: string;
  leagueName: string;
  championshipYear: number;
  nameKind: CupName;
  properName: string | null;
}

/** A finding's Season slot, named as the screens name a slot. */
export interface ProviderSyncFindingSeasonSlot {
  id: string;
  /** The league's proper name for the slot, or a test slot's label; null: screens use the word for its kind. */
  name: string | null;
  slotKind: SlotKind;
  weekNumber: number | null;
}

/** A root admin's status change: WAIVED needs a note; the others clear it. */
export interface ProviderSyncFindingStatusChange {
  /**
   * The status the root admin saw (#3022): the write moves the finding only while it still holds
   * it, so a RESOLVED the sync wrote after their read is never overwritten.
   */
  from: ProviderSyncFindingStatus;
  status: ProviderSyncFindingStatus;
  waiveNote: string | null;
  changedByUserId: string;
  changedAt: Date;
}

const OWN_SUBJECT_COLUMNS = ['participantId', 'seasonSlotId', 'cupId', 'adminOverrideId', 'sportLeagueCompetitionId', 'sportLeagueSeasonId', 'sportEventRoundMatchId'] as const satisfies readonly ProviderSyncFindingOwnSubject[];

/**
 * Why a raise's own-row subject does not fit its kind, or null when it does: it leaves out a
 * column its kind declares, or sets one its kind does not. `kindDefinition` is the raise's kind's.
 */
export function providerSyncFindingSubjectMismatch(raise: Pick<ProviderSyncFindingSubject, 'kind' | ProviderSyncFindingOwnSubject>, kindDefinition: ProviderSyncFindingKindDefinition): string | null {
  const { ownSubjects: declared, optionalOwnSubjects: optional } = kindDefinition;
  for (const column of OWN_SUBJECT_COLUMNS) {
    const set = raise[column] !== undefined && raise[column] !== null;
    if (declared.includes(column) && !set) return `${raise.kind} names its ${column}, and the raise leaves it out`;
    if (!declared.includes(column) && !optional.includes(column) && set) return `${raise.kind} has no ${column}, and the raise sets one`;
  }
  return null;
}

/**
 * What an admin can do with a finding, in the dialog's order: an OPEN one can be fixed by its
 * kind's own action (an unmapped participant is mapped), resolved or waived; a resolved or
 * waived one can be opened again. An open one about a championship year that takes no change any
 * more (#4017) is only waived: its stored results are final, so nothing fixes it. The API sends
 * these; the web app only draws them.
 */
export function providerSyncFindingActions(finding: Pick<ProviderSyncFinding, 'kindDefinition' | 'status' | 'provider' | 'reason'>): ProviderSyncFindingAction[] {
  const { actions, isAboutOverride, isIdentityMappedValue } = finding.kindDefinition;
  if (isAboutOverride) return finding.status === ProviderSyncFindingStatus.OPEN ? [...actions] : [];
  if (finding.status !== ProviderSyncFindingStatus.OPEN) return [ProviderSyncFindingAction.REOPEN];
  if (finding.reason === ProviderSyncFindingReason.CHAMPIONSHIP_YEAR_CLOSED) return [ProviderSyncFindingAction.WAIVE];
  const identity = isIdentityMappedValue && finding.provider?.namesOurKeys === true ? [ProviderSyncFindingAction.WRITE_IDENTITY_MAPPINGS] : [];
  return [...identity, ...actions, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE];
}

/**
 * The severities a root admin must act on (#3308): an ERROR or a WARNING. An INFO finding is
 * information only, something the sync left alone on purpose; Findings hides it behind "show"
 * and the Findings menu count leaves it out.
 */
export const ACTION_NEEDED_SYNC_FINDING_SEVERITIES = [
  ProviderSyncFindingSeverity.ERROR,
  ProviderSyncFindingSeverity.WARNING,
] as const satisfies readonly ProviderSyncFindingSeverity[];

/**
 * Whether a finding needs a root admin's action now (#3308): it is OPEN and of a severity in
 * `ACTION_NEEDED_SYNC_FINDING_SEVERITIES`. The API sends it on each finding and counts the same
 * findings for the Findings menu; the web app only reads it.
 */
export function providerSyncFindingNeedsAction(finding: Pick<ProviderSyncFinding, 'status' | 'severity'>): boolean {
  return finding.status === ProviderSyncFindingStatus.OPEN
    && (ACTION_NEEDED_SYNC_FINDING_SEVERITIES as readonly ProviderSyncFindingSeverity[]).includes(finding.severity);
}

/**
 * Whether a root admin's Re-settle of its Season slot corrects a finding of this kind (18.B,
 * domain-model-concepts §4 *Not in the model*): exactly the kinds that offer it. A Re-settle
 * resolves every open one naming the slot that was last seen before it began.
 */
export function isResettleFindingKind(kindDefinition: ProviderSyncFindingKindDefinition): boolean {
  return kindDefinition.actions.includes(ProviderSyncFindingAction.RESETTLE);
}

/** Whether the identity mapping action writes rows for the kind's values, narrowing its code to one of those (#3282). */
export function isIdentityMappedValueKind(kindDefinition: ProviderSyncFindingKindDefinition): kindDefinition is ProviderSyncFindingKindDefinition & { readonly code: IdentityMappedValueKind } {
  return kindDefinition.isIdentityMappedValue;
}

/** Whether the overdue games check raises the kind on a Game, narrowing its code to one of those (#2013). */
export function isOverdueGameFindingKind(kindDefinition: ProviderSyncFindingKindDefinition): kindDefinition is ProviderSyncFindingKindDefinition & { readonly code: OverdueGameFindingKind } {
  return kindDefinition.isOverdueGame;
}

/** How long a Provider rate limits every call before its leagues get a WARNING: when a root admin is told, so a product rule and not system tuning. */
export const PROVIDER_RATE_LIMITED_WARNING_AFTER_MS = 15 * MINUTE_MS;
