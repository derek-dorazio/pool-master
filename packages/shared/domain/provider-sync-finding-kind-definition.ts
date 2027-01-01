import type { ProviderSyncFindingAction, ProviderSyncFindingKind, SportLeagueSetupAction, SportLeagueSetupCheckKey } from '@poolmaster/contract';
// Type only: the list's value is the static adapter's to load (`static-data/README.md`).
import type { PROVIDER_SYNC_FINDING_KIND_DEFINITIONS } from './static-data/provider-sync-finding-kind-definition';

/** A subject column that names one of our own rows (#2347), as opposed to what the feed sent. */
export type ProviderSyncFindingOwnSubject = 'participantId' | 'seasonSlotId' | 'cupId' | 'adminOverrideId' | 'sportLeagueCompetitionId' | 'sportLeagueSeasonId' | 'sportEventRoundMatchId';

/** The setup check a finding kind is, and what fixes a finding of it. */
export interface FindingSetupCheck {
  readonly check: SportLeagueSetupCheckKey;
  /**
   * The action that fixes a finding of this kind, never one the check's other kinds would want.
   * SET_SLOT_DATES targets the finding's slot, and falls back to opening the finding when it names
   * none; ADD_SEASON targets the league.
   */
  readonly action: typeof SportLeagueSetupAction.OPEN_FINDING | typeof SportLeagueSetupAction.ADD_SEASON | typeof SportLeagueSetupAction.SET_SLOT_DATES;
}

/**
 * What a sync finding kind is: one object per `ProviderSyncFindingKind`, holding every fact that is
 * true of the kind itself and changes only with a deployment (#4423;
 * `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition, read
 * through a port*).
 *
 * How code gets one: a finding carries it (`ProviderSyncFinding.kindDefinition`, attached by the
 * adapter that reads it), and a domain function takes the finding or the definition. Code that
 * holds only a kind, or needs the kinds of a group, asks `ProviderSyncFindingKindDefinitionReader`
 * in its service. Nothing else looks a fact up by kind: no list of kinds beside this one.
 *
 * A group of kinds is one yes or no here. The kinds a Re-settle corrects need none: they are the
 * ones that offer it (`isResettleFindingKind`).
 *
 * To add a fact: add the field here, and the compiler names every entry of the list that lacks it.
 */
export interface ProviderSyncFindingKindDefinition {
  /** Which finding kind this is. The key a table, a job payload and the API hold; never the definition. */
  readonly code: ProviderSyncFindingKind;
  /** What the finding says, in English, for agents and root admins. Not a display string: screens read `enum.ProviderSyncFindingKind`. */
  readonly description: string;
  /**
   * The kind's own fixes, offered while a finding of it is OPEN, in the order to offer them.
   * Resolving, waiving and reopening are every kind's (`providerSyncFindingActions`). What each
   * action is, is `ProviderSyncFindingActionDefinition`.
   */
  readonly actions: readonly ProviderSyncFindingAction[];
  /**
   * The subject columns that name one of our own rows (#2347): every raise of the kind sets exactly
   * these. Our ids never go into `providerValue`, which holds only what a feed sent.
   */
  readonly ownSubjects: readonly ProviderSyncFindingOwnSubject[];
  /** The own-row columns a raise of the kind may name but need not (#2388). */
  readonly optionalOwnSubjects: readonly ProviderSyncFindingOwnSubject[];
  /**
   * Whether it is about a root admin's override (#3281). Such a finding is closed only by its own
   * actions, which act on the override: it is never resolved or waived by hand and never opened
   * again. Either side may be right, and the record of the admin's decision lives on the override.
   */
  readonly isAboutOverride: boolean;
  /**
   * Whether it is about a provider value none of a league's mapping rows names, of the definitions
   * the identity mapping action writes rows for (#3282). For a provider that names our own keys
   * the value is a definition's key or code, so the finding's own action is to write the missing rows.
   */
  readonly isIdentityMappedValue: boolean;
  /**
   * Whether each raise says a settled slot's result or stats changed again, so each is a new
   * correction that settles the slot again (#3060). SLOT_CHANGED_AFTER_COMPLETED is not one: it is
   * raised again on every sync while a completed slot's games no longer complete it, and the
   * slot's correction, once its games are decided, comes as a changed result.
   */
  readonly isSettledSlotCorrection: boolean;
  /** Whether the slot's finish answers it, so a slot's move to a final status resolves it (#3301, #2644). */
  readonly resolvesOnSlotFinish: boolean;
  /** Whether the overdue games check raises it on a Game, and resolves it once the Game no longer holds it (#2013). */
  readonly isOverdueGame: boolean;
  /** Whether it says a start is missing or late, which a row of Upcoming starts shows (#3064, #3068). */
  readonly isStartFinding: boolean;
  /**
   * The sport league setup check a finding of this kind is, once the league is switched on (#3303),
   * and the action that fixes it. Null for a kind that is no check. A check no kind names is judged
   * before switch-on only.
   */
  readonly setupCheck: FindingSetupCheck | null;
}

/** The finding kinds whose definition says yes to a fact, read from the list's type: no second list. */
type FindingKindWith<Fact extends 'isIdentityMappedValue' | 'isOverdueGame' | 'isAboutOverride'> = Extract<(typeof PROVIDER_SYNC_FINDING_KIND_DEFINITIONS)[ProviderSyncFindingKind], { readonly [Key in Fact]: true }>['code'];

/** The kinds about a root admin's override (#3281). */
export type OverrideFindingKind = FindingKindWith<'isAboutOverride'>;
/** The kinds the identity mapping action states the values it mapped for. */
export type IdentityMappedValueKind = FindingKindWith<'isIdentityMappedValue'>;
/** The kinds the overdue games check raises on a Game. */
export type OverdueGameFindingKind = FindingKindWith<'isOverdueGame'>;
