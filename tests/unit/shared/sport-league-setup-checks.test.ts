/**
 * A sport league's setup checks (#3303): before switch-on each judged by the one function its
 * finding's raiser asks, after it each the open findings of its home, with one action and target.
 */
import { expect } from '@jest/globals';
import {
  ProviderSyncFindingKind,
  setupCheckFindingKinds,
  SlotWindowStatus,
  SportLeagueSetupAction,
  SportLeagueSetupCheckKey,
  SportLeagueSetupCheckState,
  sportLeagueSetupChecksOf,
  type SetupCheckSeason,
  type SportLeagueSetupFacts,
} from '@poolmaster/shared/domain';

const NOW = new Date('2027-03-01T12:00:00Z');
const LEAD_DAYS = 60;
const DAY = 24 * 60 * 60 * 1000;
const LEAGUE = 'league-1';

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
  const open = (kind: ProviderSyncFindingKind, count: number, firstSeasonSlotId: string | null = null) => ({ kind, count, firstFindingId: `finding-${kind}`, firstSeasonSlotId });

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

  it('gives each finding kind at most one check as its home', () => {
    const kinds = setupCheckFindingKinds();

    expect(new Set(kinds).size).toBe(kinds.length);
  });
});
