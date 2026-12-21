import { expect } from '@jest/globals';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  PeriodKind,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  StartPrecision,
  type AdminOverrideRecord,
  type AdminOverrideSubject,
  type ProviderSyncFinding,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { AdminOverrideOffers } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-offers';
import { ADMIN_OVERRIDE_FACT_POLICIES, type SidePeriodScore } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';

// Which actions an override offers now (#3349): the one rule the override's own read and the
// Findings rows share, so a finding never offers what the override's read refuses.

const PERIODS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];
const KICKOFF = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];
const quarters = (...scores: number[]): SidePeriodScore[] => scores.map((score, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score }));
const KICKOFF_AT = { at: new Date('2027-01-12T18:00:00Z'), precision: StartPrecision.DATE_TIME };

function record(overrides: Partial<AdminOverrideRecord> = {}): AdminOverrideRecord {
  return {
    id: 'override-1',
    fact: AdminOverrideFact.GAME_PERIOD_SCORES,
    kind: AdminOverrideKind.CORRECTION,
    status: AdminOverrideStatus.OPEN,
    subjectId: 'side-result-1',
    gameId: 'game-1',
    sideNumber: 1,
    sportEventId: 'event-1',
    enteredByUserId: 'admin-1',
    enteredBy: { id: 'admin-1', firstName: 'Ada', lastName: 'Admin', username: 'ada', email: 'ada@example.test' },
    enteredAt: new Date('2027-01-10T12:00:00Z'),
    note: 'Scoring change announced by the league',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    closeReason: null,
    closedValue: null,
    ...overrides,
  };
}

/** A fill the feed replaced with another value, closed with what it held. */
function replacedFill(overrides: Partial<AdminOverrideRecord> = {}): AdminOverrideRecord {
  return record({ kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: PERIODS.toStored(quarters(7, 3)), ...overrides });
}

function findingOf(override: AdminOverrideRecord, kind: ProviderSyncFindingKind, overrides: Partial<ProviderSyncFinding> = {}): Pick<ProviderSyncFinding, 'id' | 'kind' | 'status' | 'provider' | 'adminOverride'> {
  return { id: `finding-${override.id}`, kind, status: ProviderSyncFindingStatus.OPEN, provider: null, adminOverride: { id: override.id, fact: override.fact }, ...overrides };
}

/** The offers over stored overrides, the fact's values now and what stands on each subject, counting every read. */
function offersOver(overrides: AdminOverrideRecord[], state: { periods?: SidePeriodScore[] | null; standing?: StandingAdminOverride[] } = {}) {
  const reads: string[] = [];
  const offers = new AdminOverrideOffers({
    overrides: {
      findMany: (ids) => { reads.push('findMany'); return Promise.resolve(overrides.filter((override) => ids.includes(override.id))); },
      standingOverridesOf: (subjects: readonly AdminOverrideSubject[]) => {
        reads.push('standingOverridesOf');
        return Promise.resolve((state.standing ?? []).filter((each) => subjects.some((subject) => subject.fact === each.fact && subject.subjectId === each.subjectId)));
      },
    },
    values: {
      [AdminOverrideFact.GAME_KICKOFF]: (asked) => { reads.push('kickoff values'); return Promise.resolve(new Map(asked.map(({ id }) => [id, KICKOFF_AT] as const))); },
      [AdminOverrideFact.GAME_PERIOD_SCORES]: (asked) => { reads.push('period values'); return Promise.resolve(new Map(asked.map(({ id }) => [id, state.periods ?? null] as const))); },
    },
  });
  return { offers, reads };
}

describe('AdminOverrideOffers.findingActionsOf', () => {
  it('offers putting a replaced fill\'s value back and acknowledging it while nothing stands on the value and the value differs', async () => {
    const fill = replacedFill();
    const { offers } = offersOver([fill], { periods: quarters(7, 4) });

    const actions = await offers.findingActionsOf([findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]);

    expect(actions.get('finding-override-1')).toEqual([ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
  });

  it('offers only acknowledging a replaced fill once a new entry stands on its value, as the override\'s own read does', async () => {
    const fill = replacedFill();
    const later: StandingAdminOverride = { ...record({ id: 'override-2', enteredAt: new Date('2027-01-11T12:00:00Z') }), status: AdminOverrideStatus.OPEN };
    const { offers } = offersOver([fill], { periods: quarters(7, 4), standing: [later] });

    const actions = await offers.findingActionsOf([findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]);

    expect(actions.get('finding-override-1')).toEqual([ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
  });

  it('offers only acknowledging a replaced fill whose value the fact already holds again, or of a fact an admin may only fill in', async () => {
    const same = replacedFill();
    const kickoff = replacedFill({ id: 'override-2', fact: AdminOverrideFact.GAME_KICKOFF, closedValue: KICKOFF.toStored({ ...KICKOFF_AT, at: new Date('2027-01-12T20:00:00Z') }) });
    const { offers } = offersOver([same, kickoff], { periods: quarters(7, 3) });

    const actions = await offers.findingActionsOf([findingOf(same, ProviderSyncFindingKind.ADMIN_FILL_REPLACED), findingOf(kickoff, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]);

    expect([actions.get('finding-override-1'), actions.get('finding-override-2')]).toEqual([[ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL], [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]]);
  });

  it('offers removing and keeping an open correction the feed disagrees with, and only removing once it is kept over the feed', async () => {
    const held = record({ heldFeedValue: PERIODS.toStored(quarters(7, 4)) });
    const kept = record({ id: 'override-2', status: AdminOverrideStatus.KEPT_OVER_FEED, heldFeedValue: PERIODS.toStored(quarters(7, 4)) });
    const { offers } = offersOver([held, kept]);

    const actions = await offers.findingActionsOf([findingOf(held, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE), findingOf(kept, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE)]);

    expect([actions.get('finding-override-1'), actions.get('finding-override-2')]).toEqual([
      [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE],
      [ProviderSyncFindingAction.REMOVE_OVERRIDE],
    ]);
  });

  it('gives every other finding its kind\'s actions, and a closed override finding none, reading no override for a page with none open', async () => {
    const fill = replacedFill();
    const { offers, reads } = offersOver([fill]);
    const other = { id: 'season', kind: ProviderSyncFindingKind.SEASON_MISSING, status: ProviderSyncFindingStatus.OPEN, provider: null, adminOverride: null };

    const actions = await offers.findingActionsOf([other, findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED, { status: ProviderSyncFindingStatus.RESOLVED })]);

    expect([actions.get('season'), actions.get('finding-override-1')]).toEqual([[ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE], []]);
    expect(reads).toEqual([]);
  });

  it('answers a whole page in one read of the overrides, one value read per fact asked and one read of what stands, however many rows', async () => {
    const fills = Array.from({ length: 6 }, (_, index) => replacedFill({ id: `fill-${index}`, subjectId: `side-result-${index}` }));
    const kickoffs = Array.from({ length: 3 }, (_, index) => replacedFill({ id: `kickoff-${index}`, fact: AdminOverrideFact.GAME_KICKOFF, subjectId: `game-${index}`, closedValue: KICKOFF.toStored({ ...KICKOFF_AT, at: new Date('2027-01-12T20:00:00Z') }) }));
    const { offers, reads } = offersOver([...fills, ...kickoffs], { periods: quarters(7, 4) });

    await offers.findingActionsOf([...fills, ...kickoffs].map((override) => findingOf(override, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)));

    // A kickoff is a fact an admin may only fill in: Put back never asks its value.
    expect(reads).toEqual(['findMany', 'period values', 'standingOverridesOf']);
  });
});
