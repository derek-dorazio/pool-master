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
  [SportLeagueSetupCheckKey.SYNC_PROVIDERS]: [
    ProviderSyncFindingKind.SYNC_FAILED,
    ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN,
    ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING,
    ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS,
  ],
  [SportLeagueSetupCheckKey.SEASON_KNOWN]: [ProviderSyncFindingKind.SEASON_MISSING, ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED],
  [SportLeagueSetupCheckKey.SLOTS_MATCHED]: [
    ProviderSyncFindingKind.SLOT_NAME_UNMATCHED,
    ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS,
    ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING,
    ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED,
    ProviderSyncFindingKind.CONFERENCE_UNMAPPED,
    ProviderSyncFindingKind.DIVISION_UNMAPPED,
    ProviderSyncFindingKind.SEED_GROUP_UNMAPPED,
    ProviderSyncFindingKind.POSITION_UNMAPPED,
    ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING,
  ],
  [SportLeagueSetupCheckKey.SLOTS_DATED]: [ProviderSyncFindingKind.SLOT_DATES_NEEDED, ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON],
  [SportLeagueSetupCheckKey.NEXT_SEASON]: [ProviderSyncFindingKind.NEXT_SEASON_MISSING],
} as const satisfies { readonly [Check in SportLeagueSetupCheckKey]: readonly ProviderSyncFindingKind[] };

/** A finding kind that is a setup check's home. */
type SetupCheckFindingKind = (typeof SETUP_CHECK_FINDING_KINDS)[SportLeagueSetupCheckKey][number];

/**
 * What a root admin does about a failing check, by the kind of the finding it is: the action that
 * fixes that finding, never one the check's other kinds would want. Exhaustive over the homed kinds,
 * so a kind does not get a home without its action. SET_SLOT_DATES targets the finding's slot, and
 * falls back to opening the finding when it names none; ADD_SEASON targets the league.
 */
const SETUP_ACTION_OF_FINDING_KIND = {
  [ProviderSyncFindingKind.SYNC_FAILED]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.WEBHOOK_SECRET_MISSING]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.SEASON_MISSING]: SportLeagueSetupAction.ADD_SEASON,
  [ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.SLOT_NAME_UNMATCHED]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.CONFERENCE_UNMAPPED]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.DIVISION_UNMAPPED]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.SEED_GROUP_UNMAPPED]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.POSITION_UNMAPPED]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.SLOT_DATES_NEEDED]: SportLeagueSetupAction.SET_SLOT_DATES,
  [ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON]: SportLeagueSetupAction.OPEN_FINDING,
  [ProviderSyncFindingKind.NEXT_SEASON_MISSING]: SportLeagueSetupAction.ADD_SEASON,
} as const satisfies { readonly [Kind in SetupCheckFindingKind]: SportLeagueSetupAction };

/** Every finding kind that is a setup check's home: what the setup checks read asks for. */
export function setupCheckFindingKinds(): ProviderSyncFindingKind[] {
  return Object.values(SETUP_CHECK_FINDING_KINDS).flat();
}

/** A league's open findings needing action of one kind, as the setup checks read them: how many, and the one first seen. */
export interface SetupCheckOpenFindings {
  kind: ProviderSyncFindingKind;
  count: number;
  /** The first seen of them, which the check's action opens. */
  firstFindingId: string;
  /** The slot the first one is about; null for one about no slot. */
  firstSeasonSlotId: string | null;
  /** When the first one was first seen: across a check's kinds, the earliest is the finding it is. */
  firstSeenAt: Date;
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
  /** Whether switch-on can go (`hasSwitchOnProvider`): its events sync has a provider. */
  hasEventsProvider: boolean;
  seasons: readonly SetupCheckSeason[];
  /** Its open findings needing action of the checks' kinds (`setupCheckFindingKinds`), one entry a kind; read only once it is switched on. */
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
  /** The finding it is, the first seen of its open findings needing action; null before switch-on and while none is open. */
  findingId: string | null;
  /**
   * How many things it fails on: once switched on, its open findings needing action; before, the
   * slots needing dates for slots dated, and 1 for any other failing check. 0 while it passes.
   */
  failingCount: number;
}

const PASSED = { state: SportLeagueSetupCheckState.PASSED, action: null, actionTargetId: null } as const;
const NOT_CHECKED = { state: SportLeagueSetupCheckState.NOT_CHECKED, action: null, actionTargetId: null } as const;
const failing = (action: SportLeagueSetupAction, actionTargetId: string, failingCount = 1) => ({ state: SportLeagueSetupCheckState.FAILING, action, actionTargetId, failingCount });
type Verdict = typeof PASSED | typeof NOT_CHECKED | ReturnType<typeof failing>;

/**
 * Each check judged by its one function, for a league not yet switched on: no sync has run, so no
 * finding exists. A check only a sync can judge (slots matched) is not checked yet; so are the
 * Season checks while no events provider names a Season.
 */
function verdictsBeforeSwitchOn(facts: SportLeagueSetupFacts, now: Date, nextSeasonLeadDays: number): { readonly [Check in SportLeagueSetupCheckKey]: Verdict } {
  const byStart = [...facts.seasons].sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
  const undated = byStart.filter((season) => season.readBySync).flatMap((season) => season.slots).filter(slotNeedsDates);
  const notEnded = byStart.filter((season) => season.endsAt >= now);
  const league = facts.sportLeagueId;
  return {
    // Switch-on is offered only when it would go; until then the step that lets it go is.
    [SportLeagueSetupCheckKey.SWITCHED_ON]: failing(facts.hasEventsProvider ? SportLeagueSetupAction.SWITCH_ON : SportLeagueSetupAction.CHOOSE_SYNC_PROVIDER, league),
    [SportLeagueSetupCheckKey.SYNC_PROVIDERS]: facts.hasEventsProvider ? PASSED : failing(SportLeagueSetupAction.CHOOSE_SYNC_PROVIDER, league),
    [SportLeagueSetupCheckKey.SEASON_KNOWN]: !facts.hasEventsProvider ? NOT_CHECKED : isSeasonMissing(byStart, now) ? failing(SportLeagueSetupAction.ADD_SEASON, league) : PASSED,
    [SportLeagueSetupCheckKey.SLOTS_MATCHED]: NOT_CHECKED,
    [SportLeagueSetupCheckKey.SLOTS_DATED]: undated[0] === undefined ? PASSED : failing(SportLeagueSetupAction.SET_SLOT_DATES, undated[0].id, undated.length),
    [SportLeagueSetupCheckKey.NEXT_SEASON]: isNextSeasonNeeded(notEnded, now, nextSeasonLeadDays) ? failing(SportLeagueSetupAction.ADD_SEASON, league) : PASSED,
  };
}

/** The action a switched-on league's failing check offers: the one its first seen finding's kind names. */
function actionOfFinding(first: SetupCheckOpenFindings & { kind: SetupCheckFindingKind }, sportLeagueId: string): ReturnType<typeof failing> {
  const action = SETUP_ACTION_OF_FINDING_KIND[first.kind];
  switch (action) {
    case SportLeagueSetupAction.ADD_SEASON:
      return failing(action, sportLeagueId);
    case SportLeagueSetupAction.SET_SLOT_DATES:
      return first.firstSeasonSlotId === null ? failing(SportLeagueSetupAction.OPEN_FINDING, first.firstFindingId) : failing(action, first.firstSeasonSlotId);
    case SportLeagueSetupAction.OPEN_FINDING:
      return failing(action, first.firstFindingId);
  }
}

/** Whether a kind is one of these homed kinds: narrows an open findings entry to a homed kind. */
function isOneOf<Kind extends ProviderSyncFindingKind>(kinds: readonly Kind[], kind: ProviderSyncFindingKind): kind is Kind {
  return (kinds as readonly ProviderSyncFindingKind[]).includes(kind);
}

/**
 * A league's setup checks, in check order: before switch-on each judged by its function; after, each
 * failing while a finding of its home is open, with the first seen of them as the finding it is.
 */
export function sportLeagueSetupChecksOf(facts: SportLeagueSetupFacts, now: Date, nextSeasonLeadDays: number): SportLeagueSetupCheck[] {
  const before = facts.isActive ? null : verdictsBeforeSwitchOn(facts, now, nextSeasonLeadDays);
  return explicitOrderValues(SportLeagueSetupCheckKeyOrder).map((key): SportLeagueSetupCheck => {
    if (before !== null) return { failingCount: 0, key, ...before[key], findingId: null };
    const kinds: readonly SetupCheckFindingKind[] = SETUP_CHECK_FINDING_KINDS[key];
    const open = facts.openFindings.flatMap((entry) => (isOneOf(kinds, entry.kind) ? [{ ...entry, kind: entry.kind }] : []));
    const first = open.reduce<(typeof open)[number] | undefined>((earliest, entry) => (earliest === undefined || entry.firstSeenAt < earliest.firstSeenAt ? entry : earliest), undefined);
    if (first === undefined) return { key, ...PASSED, findingId: null, failingCount: 0 };
    return { key, ...actionOfFinding(first, facts.sportLeagueId), findingId: first.firstFindingId, failingCount: open.reduce((sum, entry) => sum + entry.count, 0) };
  });
}
