/**
 * A sport league's setup checks (#3303): what must hold for it to run, as one list. Before the
 * league is switched on, each check is judged by its one function, the same function its
 * finding's raiser asks (`isSeasonMissing`, `slotNeedsDates`, `isNextSeasonNeeded`, the switch-on's
 * events-provider rule). Once it is on, each check IS its open findings: the findings named for it in
 * `SETUP_CHECK_FINDING_KINDS`, which Findings and the Issues count also read. Nothing here or in
 * the web judges a check a second way.
 */
import {
  explicitOrderValues,
  ProviderSyncFindingKind,
  SportLeagueSetupAction,
  SportLeagueSetupCheckKey,
  SportLeagueSetupCheckKeyOrder,
  SportLeagueSetupCheckState,
} from '@poolmaster/contract';
import { isNextSeasonNeeded, isSeasonMissing, slotNeedsDates } from './sport-league-seasons';
import type { SlotWindow } from './sport-league-seasons';

/**
 * The findings each setup check is, once the league is switched on: its one home. A kind is the
 * home of one check at most, and a check that is judged before switch-on only has none. Exhaustive
 * over the checks, so a new check does not compile without saying where it lives.
 */
const SETUP_CHECK_FINDING_KINDS = {
  [SportLeagueSetupCheckKey.SWITCHED_ON]: [],
  [SportLeagueSetupCheckKey.SYNC_PROVIDERS]: [ProviderSyncFindingKind.SYNC_FAILED, ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN],
  [SportLeagueSetupCheckKey.SEASON_KNOWN]: [ProviderSyncFindingKind.SEASON_MISSING],
  [SportLeagueSetupCheckKey.SLOTS_MATCHED]: [
    ProviderSyncFindingKind.SLOT_NAME_UNMATCHED,
    ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS,
    ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING,
    ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED,
    ProviderSyncFindingKind.CONFERENCE_UNMAPPED,
    ProviderSyncFindingKind.DIVISION_UNMAPPED,
    ProviderSyncFindingKind.SEED_GROUP_UNMAPPED,
  ],
  [SportLeagueSetupCheckKey.SLOTS_DATED]: [ProviderSyncFindingKind.SLOT_DATES_NEEDED],
  [SportLeagueSetupCheckKey.NEXT_SEASON]: [ProviderSyncFindingKind.NEXT_SEASON_MISSING],
} as const satisfies { readonly [Check in SportLeagueSetupCheckKey]: readonly ProviderSyncFindingKind[] };

/** Every finding kind that is a setup check's home: what the setup checks read asks for. */
export function setupCheckFindingKinds(): ProviderSyncFindingKind[] {
  return Object.values(SETUP_CHECK_FINDING_KINDS).flat();
}

/** A league's open findings of one kind, as the setup checks read them: how many, and the one first seen. */
export interface SetupCheckOpenFindings {
  kind: ProviderSyncFindingKind;
  count: number;
  /** The first seen of them, which the check's action opens. */
  firstFindingId: string;
  /** The slot the first one is about; null for one about no slot. */
  firstSeasonSlotId: string | null;
}

/** One Season as the setup checks judge it. */
export interface SetupCheckSeason {
  startsAt: Date;
  endsAt: Date;
  /** The events provider's id for it; null when that provider has none (or the league has no events provider). */
  providerSeasonId: string | null;
  /** Whether the events sync reads it (`seasonsToSync`): only such a Season's slots need dates. */
  readBySync: boolean;
  slots: ReadonlyArray<{ id: string; placedByWindow: boolean; window: SlotWindow | null }>;
}

/** What a league's setup checks are judged on. */
export interface SportLeagueSetupFacts {
  sportLeagueId: string;
  isActive: boolean;
  /** Whether its events sync has a provider: the one sync switch-on refuses without (SPORT_LEAGUE_NOT_SYNCED). */
  hasEventsProvider: boolean;
  seasons: readonly SetupCheckSeason[];
  /** Its open findings of the checks' kinds (`setupCheckFindingKinds`), one entry a kind; read only once it is switched on. */
  openFindings: readonly SetupCheckOpenFindings[];
}

/** One setup check as the API answers it. */
export interface SportLeagueSetupCheck {
  key: SportLeagueSetupCheckKey;
  state: SportLeagueSetupCheckState;
  /** What a root admin does about it while it fails; null while it passes or is not checked. */
  action: SportLeagueSetupAction | null;
  /** The id the action is about: the league, a Season slot, or a finding. Null with no action. */
  actionTargetId: string | null;
  /** The finding it is, the first seen of its open findings; null before switch-on and while none is open. */
  findingId: string | null;
  /** How many of its findings are open; 0 before switch-on. */
  findingCount: number;
}

const PASSED = { state: SportLeagueSetupCheckState.PASSED, action: null, actionTargetId: null } as const;
const NOT_CHECKED = { state: SportLeagueSetupCheckState.NOT_CHECKED, action: null, actionTargetId: null } as const;
const failing = (action: SportLeagueSetupAction, actionTargetId: string) => ({ state: SportLeagueSetupCheckState.FAILING, action, actionTargetId });
type Verdict = typeof PASSED | typeof NOT_CHECKED | ReturnType<typeof failing>;

/** Whether switch-on can go: the events provider the switch-on needs (`assertActiveLeagueSynced`). */
function hasSwitchOnProvider(league: { hasEventsProvider: boolean }): boolean {
  return league.hasEventsProvider;
}

/**
 * Each check judged by its one function, for a league not yet switched on: no sync has run, so no
 * finding exists. A check only a sync can judge (slots matched) is not checked yet; so are the
 * Season checks while no events provider names a Season.
 */
function verdictsBeforeSwitchOn(facts: SportLeagueSetupFacts, now: Date, nextSeasonLeadDays: number): { readonly [Check in SportLeagueSetupCheckKey]: Verdict } {
  const byStart = [...facts.seasons].sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
  const undated = byStart.filter((season) => season.readBySync).flatMap((season) => season.slots).find(slotNeedsDates);
  const notEnded = byStart.filter((season) => season.endsAt >= now);
  const league = facts.sportLeagueId;
  return {
    [SportLeagueSetupCheckKey.SWITCHED_ON]: failing(SportLeagueSetupAction.SWITCH_ON, league),
    [SportLeagueSetupCheckKey.SYNC_PROVIDERS]: hasSwitchOnProvider(facts) ? PASSED : failing(SportLeagueSetupAction.CHOOSE_SYNC_PROVIDER, league),
    [SportLeagueSetupCheckKey.SEASON_KNOWN]: !facts.hasEventsProvider ? NOT_CHECKED : isSeasonMissing(byStart, now) ? failing(SportLeagueSetupAction.ADD_SEASON, league) : PASSED,
    [SportLeagueSetupCheckKey.SLOTS_MATCHED]: NOT_CHECKED,
    [SportLeagueSetupCheckKey.SLOTS_DATED]: undated === undefined ? PASSED : failing(SportLeagueSetupAction.SET_SLOT_DATES, undated.id),
    [SportLeagueSetupCheckKey.NEXT_SEASON]: isNextSeasonNeeded(notEnded, now, nextSeasonLeadDays) ? failing(SportLeagueSetupAction.ADD_SEASON, league) : PASSED,
  };
}

/** The action a switched-on league's failing check offers, from its first open finding. */
function actionOfFinding(check: SportLeagueSetupCheckKey, first: SetupCheckOpenFindings, sportLeagueId: string): ReturnType<typeof failing> {
  switch (check) {
    case SportLeagueSetupCheckKey.SEASON_KNOWN:
    case SportLeagueSetupCheckKey.NEXT_SEASON:
      return failing(SportLeagueSetupAction.ADD_SEASON, sportLeagueId);
    case SportLeagueSetupCheckKey.SLOTS_DATED:
      return first.firstSeasonSlotId === null ? failing(SportLeagueSetupAction.OPEN_FINDING, first.firstFindingId) : failing(SportLeagueSetupAction.SET_SLOT_DATES, first.firstSeasonSlotId);
    case SportLeagueSetupCheckKey.SWITCHED_ON:
    case SportLeagueSetupCheckKey.SYNC_PROVIDERS:
    case SportLeagueSetupCheckKey.SLOTS_MATCHED:
      return failing(SportLeagueSetupAction.OPEN_FINDING, first.firstFindingId);
  }
}

/**
 * A league's setup checks, in check order: before switch-on each judged by its function; after, each
 * failing while a finding of its home is open, with the first seen of them as the finding it is.
 */
export function sportLeagueSetupChecksOf(facts: SportLeagueSetupFacts, now: Date, nextSeasonLeadDays: number): SportLeagueSetupCheck[] {
  const before = facts.isActive ? null : verdictsBeforeSwitchOn(facts, now, nextSeasonLeadDays);
  return explicitOrderValues(SportLeagueSetupCheckKeyOrder).map((key): SportLeagueSetupCheck => {
    if (before !== null) return { key, ...before[key], findingId: null, findingCount: 0 };
    const kinds: readonly ProviderSyncFindingKind[] = SETUP_CHECK_FINDING_KINDS[key];
    const open = facts.openFindings.filter((entry) => kinds.includes(entry.kind));
    const first = open[0];
    if (first === undefined) return { key, ...PASSED, findingId: null, findingCount: 0 };
    return { key, ...actionOfFinding(key, first, facts.sportLeagueId), findingId: first.firstFindingId, findingCount: open.reduce((sum, entry) => sum + entry.count, 0) };
  });
}
