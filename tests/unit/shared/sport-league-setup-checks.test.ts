/**
 * A sport league's setup checks (#3303): before switch-on each judged by the one function its
 * finding's raiser asks, after it each the open findings of its home, with one action and target.
 */
import { expect } from '@jest/globals';
import {
  ProviderSyncFindingKind,
  isSetupCheckFindingKind,
  SlotWindowStatus,
  SportLeagueSetupAction,
  SportLeagueSetupCheckKey,
  SportLeagueSetupCheckState,
  sportLeagueSetupChecksOf,
  type SetupCheckSeason,
  type SportLeagueSetupFacts,
} from '@poolmaster/shared/domain';
import { syncFindingKindDefinitions } from '../../support/sync-finding-definitions';

const NOW = new Date('2027-03-01T12:00:00Z');
const LEAD_DAYS = 60;
const DAY = 24 * 60 * 60 * 1000;
const LEAGUE = 'league-1';
/** The finding kinds that are a setup check. */
const SETUP_CHECK_KINDS = syncFindingKindDefinitions.allDefinitions().filter(isSetupCheckFindingKind).map((definition) => definition.code);

function season(overrides: Partial<SetupCheckSeason> = {}): SetupCheckSeason {
  return { startsAt: new Date(NOW.getTime() - 100 * DAY), endsAt: new Date(NOW.getTime() + 200 * DAY), providerSeasonId: '2027', readBySync: true, slots: [], ...overrides };
}

function facts(overrides: Partial<SportLeagueSetupFacts> = {}): SportLeagueSetupFacts {
  return { sportLeagueId: LEAGUE, isActive: false, hasEventsProvider: true, seasons: [season()], openFindings: [], ...overrides };
}

/** Each check's state and action, by key. */
const verdicts = (input: SportLeagueSetupFacts) => Object.fromEntries(sportLeagueSetupChecksOf(input, NOW, LEAD_DAYS).map((check) => [check.key, [check.state, check.action, check.actionTargetId]]));

describe('a sport league\'s setup checks before it is switched on', () => {
  it('lists all six in check order, the switch-on failing with SWITCH_ON, the slots matched not checked, and the rest passing for a provider with a Season under way', () => {
    const checks = sportLeagueSetupChecksOf(facts(), NOW, LEAD_DAYS);

    expect(checks.map((check) => [check.key, check.state, check.action, check.findingId, check.failingCount])).toEqual([
      [SportLeagueSetupCheckKey.SWITCHED_ON, SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.SWITCH_ON, null, 1],
      [SportLeagueSetupCheckKey.SYNC_PROVIDERS, SportLeagueSetupCheckState.PASSED, null, null, 0],
      [SportLeagueSetupCheckKey.SEASON_KNOWN, SportLeagueSetupCheckState.PASSED, null, null, 0],
      [SportLeagueSetupCheckKey.SLOTS_MATCHED, SportLeagueSetupCheckState.NOT_CHECKED, null, null, 0],
      [SportLeagueSetupCheckKey.SLOTS_DATED, SportLeagueSetupCheckState.PASSED, null, null, 0],
      [SportLeagueSetupCheckKey.NEXT_SEASON, SportLeagueSetupCheckState.PASSED, null, null, 0],
    ]);
  });

  it('fails the providers check with CHOOSE_SYNC_PROVIDER, offers that and not SWITCH_ON on the switch-on check, and leaves the Season check unjudged with no events provider, as the switch-on refuses', () => {
    const v = verdicts(facts({ hasEventsProvider: false, seasons: [season({ providerSeasonId: null })] }));

    expect(v[SportLeagueSetupCheckKey.SWITCHED_ON]).toEqual([SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.CHOOSE_SYNC_PROVIDER, LEAGUE]);
    expect(v[SportLeagueSetupCheckKey.SYNC_PROVIDERS]).toEqual([SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.CHOOSE_SYNC_PROVIDER, LEAGUE]);
    expect(v[SportLeagueSetupCheckKey.SEASON_KNOWN]).toEqual([SportLeagueSetupCheckState.NOT_CHECKED, null, null]);
  });

  it('fails the Season check with ADD_SEASON by isSeasonMissing: the last Season its provider has an id for has ended, whatever order the Seasons come in', () => {
    const ended = season({ startsAt: new Date(NOW.getTime() - 400 * DAY), endsAt: new Date(NOW.getTime() - DAY) });
    const unmapped = season({ providerSeasonId: null });

    expect(verdicts(facts({ seasons: [unmapped, ended] }))[SportLeagueSetupCheckKey.SEASON_KNOWN]).toEqual([SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.ADD_SEASON, LEAGUE]);
    expect(verdicts(facts({ seasons: [season(), ended] }))[SportLeagueSetupCheckKey.SEASON_KNOWN]).toEqual([SportLeagueSetupCheckState.PASSED, null, null]);
  });

  it('fails the slots dated check by slotNeedsDates on a Season the sync reads, naming the first such slot for SET_SLOT_DATES and counting them all, and passes a tentative slot of a Season the sync does not read', () => {
    const tentative = { startsAt: NOW, endsAt: NOW, status: SlotWindowStatus.TENTATIVE };
    const slots = [{ id: 'dated', placedByWindow: true, window: { ...tentative, status: SlotWindowStatus.CONFIRMED } }, { id: 'undated', placedByWindow: true, window: tentative }];

    expect(verdicts(facts({ seasons: [season({ slots })] }))[SportLeagueSetupCheckKey.SLOTS_DATED]).toEqual([SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.SET_SLOT_DATES, 'undated']);
    const twoUndated = sportLeagueSetupChecksOf(facts({ seasons: [season({ slots: [...slots, { id: 'also-undated', placedByWindow: true, window: null }] })] }), NOW, LEAD_DAYS);
    expect(twoUndated.find((check) => check.key === SportLeagueSetupCheckKey.SLOTS_DATED)?.failingCount).toBe(2);
    expect(verdicts(facts({ seasons: [season({ slots, readBySync: false })] }))[SportLeagueSetupCheckKey.SLOTS_DATED]).toEqual([SportLeagueSetupCheckState.PASSED, null, null]);
  });

  it('fails the next Season check with ADD_SEASON by isNextSeasonNeeded at the platform lead: a Season ending inside the lead with none after it, and passes one ending a day past the lead', () => {
    const insideLead = season({ endsAt: new Date(NOW.getTime() + (LEAD_DAYS - 1) * DAY) });
    const pastLead = season({ endsAt: new Date(NOW.getTime() + (LEAD_DAYS + 1) * DAY) });

    expect(verdicts(facts({ seasons: [insideLead] }))[SportLeagueSetupCheckKey.NEXT_SEASON]).toEqual([SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.ADD_SEASON, LEAGUE]);
    expect(verdicts(facts({ seasons: [pastLead] }))[SportLeagueSetupCheckKey.NEXT_SEASON]).toEqual([SportLeagueSetupCheckState.PASSED, null, null]);
  });
});

describe('a sport league\'s setup checks once it is switched on', () => {
  const open = (kind: ProviderSyncFindingKind, count: number, firstSeasonSlotId: string | null = null, firstSeenAt = new Date(NOW.getTime() - DAY)) => ({ kind, kindDefinition: syncFindingKindDefinitions.definitionOf(kind), count, firstFindingId: `finding-${kind}`, firstSeasonSlotId, firstSeenAt });

  it('is each check\'s open findings, whatever its function would say: passing with none, failing with their count and the first as the finding it is', () => {
    const checks = sportLeagueSetupChecksOf(facts({
      isActive: true,
      // A Season the functions would fail: the findings are the check now.
      seasons: [season({ endsAt: new Date(NOW.getTime() - DAY) })],
      openFindings: [open(ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, 2), open(ProviderSyncFindingKind.CONFERENCE_UNMAPPED, 1), open(ProviderSyncFindingKind.SLOT_DATES_NEEDED, 3, 'slot-7')],
    }), NOW, LEAD_DAYS);

    expect(checks.map((check) => [check.key, check.state, check.action, check.actionTargetId, check.findingId, check.failingCount])).toEqual([
      [SportLeagueSetupCheckKey.SWITCHED_ON, SportLeagueSetupCheckState.PASSED, null, null, null, 0],
      [SportLeagueSetupCheckKey.SYNC_PROVIDERS, SportLeagueSetupCheckState.PASSED, null, null, null, 0],
      [SportLeagueSetupCheckKey.SEASON_KNOWN, SportLeagueSetupCheckState.PASSED, null, null, null, 0],
      [SportLeagueSetupCheckKey.SLOTS_MATCHED, SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.OPEN_FINDING, 'finding-SLOT_VALUE_UNMAPPED', 'finding-SLOT_VALUE_UNMAPPED', 3],
      [SportLeagueSetupCheckKey.SLOTS_DATED, SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.SET_SLOT_DATES, 'slot-7', 'finding-SLOT_DATES_NEEDED', 3],
      [SportLeagueSetupCheckKey.NEXT_SEASON, SportLeagueSetupCheckState.PASSED, null, null, null, 0],
    ]);
  });

  it('offers ADD_SEASON for an open Season or next-Season finding, OPEN_FINDING for a failed sync and for a slot finding naming no slot', () => {
    const v = verdicts(facts({
      isActive: true,
      openFindings: [open(ProviderSyncFindingKind.SEASON_MISSING, 1), open(ProviderSyncFindingKind.NEXT_SEASON_MISSING, 1), open(ProviderSyncFindingKind.SYNC_FAILED, 1), open(ProviderSyncFindingKind.SLOT_DATES_NEEDED, 1)],
    }));

    expect([v[SportLeagueSetupCheckKey.SEASON_KNOWN], v[SportLeagueSetupCheckKey.NEXT_SEASON], v[SportLeagueSetupCheckKey.SYNC_PROVIDERS], v[SportLeagueSetupCheckKey.SLOTS_DATED]]).toEqual([
      [SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.ADD_SEASON, LEAGUE],
      [SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.ADD_SEASON, LEAGUE],
      [SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.OPEN_FINDING, `finding-${ProviderSyncFindingKind.SYNC_FAILED}`],
      [SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.OPEN_FINDING, `finding-${ProviderSyncFindingKind.SLOT_DATES_NEEDED}`],
    ]);
  });

  it('names the earliest seen finding across a check\'s kinds as the finding it is, not the first kind by name', () => {
    const v = sportLeagueSetupChecksOf(facts({
      isActive: true,
      openFindings: [
        open(ProviderSyncFindingKind.CONFERENCE_UNMAPPED, 1, null, new Date(NOW.getTime() - DAY)),
        open(ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, 1, null, new Date(NOW.getTime() - 3 * DAY)),
      ],
    }), NOW, LEAD_DAYS).find((check) => check.key === SportLeagueSetupCheckKey.SLOTS_MATCHED);

    expect([v?.findingId, v?.actionTargetId, v?.failingCount]).toEqual([`finding-${ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED}`, `finding-${ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED}`, 2]);
  });

  it('offers OPEN_FINDING, not Add the next Season, for a Season known check failing only on a Season with no team rows from its provider', () => {
    const v = verdicts(facts({ isActive: true, openFindings: [open(ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED, 1)] }));

    expect(v[SportLeagueSetupCheckKey.SEASON_KNOWN]).toEqual([SportLeagueSetupCheckState.FAILING, SportLeagueSetupAction.OPEN_FINDING, `finding-${ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED}`]);
  });

  it('offers for each finding kind a check can show the action that fixes that kind: Add Season for a missing Season, slot dates for a slot needing them, and the finding itself for every other kind', () => {
    const expected: Record<string, SportLeagueSetupAction> = {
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
    };
    const offered = SETUP_CHECK_KINDS.map((kind) => {
      const failingCheck = sportLeagueSetupChecksOf(facts({ isActive: true, openFindings: [open(kind, 1, 'slot-7')] }), NOW, LEAD_DAYS).find((check) => check.state === SportLeagueSetupCheckState.FAILING);
      return [kind, failingCheck?.action];
    });

    expect(Object.fromEntries(offered)).toEqual(expected);
  });
});
