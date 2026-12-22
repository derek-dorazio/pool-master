import { expect } from '@jest/globals';
import type { SlotStatusState } from '@poolmaster/shared/db';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  AdminOverrideSubject,
  PeriodKind,
  SeasonSlotStatus,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  SeasonScheduleState,
  SportEventParticipantStatus,
  ParticipantStatus,
  StartPrecision,
  type AdminOverrideRecord,
  type AdminOverrideKey,
  type ProviderSyncFinding,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { AdminOverrideOffers } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-offers';
import { storedFactReads, type AdminOverrideFactReads } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-actions';
import { ADMIN_OVERRIDE_FACT_POLICIES, type SideFinalScore, type SidePeriodScore } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { factAt, type OverrideFixture } from '../../support/standing-overrides';

// Which actions an override offers now (#3349): the one rule the override's own read and the
// Findings rows share, so a finding never offers what the override's read refuses.

const PERIODS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];
const KICKOFF = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];
const FINAL = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE];
const quarters = (...scores: number[]): SidePeriodScore[] => scores.map((score, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score }));
const KICKOFF_AT = { at: new Date('2027-01-12T18:00:00Z'), precision: StartPrecision.DATE_TIME };

function record(overrides: OverrideFixture<AdminOverrideRecord> = {}): AdminOverrideRecord {
  return {
    id: 'override-1',
    fact: AdminOverrideFact.GAME_PERIOD_SCORES,
    kind: AdminOverrideKind.CORRECTION,
    status: AdminOverrideStatus.OPEN,
    subjectId: 'side-result-1',
    where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 },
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
function replacedFill(overrides: OverrideFixture<AdminOverrideRecord> = {}): AdminOverrideRecord {
  return record({ kind: AdminOverrideKind.FILL, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_STATED, closedValue: PERIODS.toStored(quarters(7, 3)), ...overrides });
}

function findingOf(override: AdminOverrideRecord, kind: ProviderSyncFindingKind, overrides: Partial<ProviderSyncFinding> = {}): Pick<ProviderSyncFinding, 'id' | 'kind' | 'status' | 'provider' | 'adminOverride'> {
  return { id: `finding-${override.id}`, kind, status: ProviderSyncFindingStatus.OPEN, provider: null, adminOverride: { id: override.id, fact: override.fact }, ...overrides };
}

/** The settled slot a change to a value leaves behind, for the closed-year cases. */
const SETTLED_SLOT: SlotStatusState = {
  sportEventId: 'event-1', seasonSlotId: 'slot-1', sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1',
  status: SeasonSlotStatus.COMPLETED, isTestData: false, feedFinal: true, matchStatuses: [],
};

/**
 * The offers over stored overrides, each fact's values now, what stands on each subject, the
 * settled slot a change leaves behind and whether its year is closed, counting every read.
 */
function offersOver(overrides: AdminOverrideRecord[], state: { periods?: SidePeriodScore[] | null; final?: SideFinalScore | null; standing?: StandingAdminOverride[]; settled?: { yearClosed: boolean } } = {}) {
  const reads: string[] = [];
  const reading = <Value, Fact extends AdminOverrideFact>(name: string, value: Value | null, settles: boolean): AdminOverrideFactReads<Value, Fact> => ({
    readValues: (asked) => { reads.push(`${name} values`); return Promise.resolve(new Map(asked.map(({ id }) => [id, value] as const))); },
    settledSlotsOf: (asked) => { reads.push(`${name} settled`); return Promise.resolve(new Map(asked.map(({ id }) => [id, settles && state.settled !== undefined ? SETTLED_SLOT : null] as const))); },
  });
  const offers = new AdminOverrideOffers({
    overrides: {
      findByIds: (ids) => { reads.push('findByIds'); return Promise.resolve(overrides.filter((override) => ids.includes(override.id))); },
      standingOverridesOf: (subjects: readonly AdminOverrideKey[]) => {
        reads.push('standingOverridesOf');
        return Promise.resolve((state.standing ?? []).filter((each) => subjects.some((subject) => subject.fact === each.fact && subject.subjectId === each.subjectId)));
      },
    },
    facts: storedFactReads({
      [AdminOverrideFact.GAME_KICKOFF]: reading('kickoff', KICKOFF_AT, false),
      [AdminOverrideFact.GAME_PERIOD_SCORES]: reading('period', state.periods ?? null, true),
      [AdminOverrideFact.GAME_SIDE_SCORE]: reading('final', state.final ?? null, true),
      // A field row's facts settle nothing: contests settle on results.
      [AdminOverrideFact.FIELD_ROW_RANKING]: reading('ranking', 3, false),
      [AdminOverrideFact.FIELD_ROW_SEED]: reading('seed', 2, false),
      [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: reading('odds', 12.5, false),
      [AdminOverrideFact.FIELD_ROW_STATUS]: reading('status', SportEventParticipantStatus.ACTIVE, false),
      // A Season's stated schedule settles nothing either.
      [AdminOverrideFact.SEASON_SCHEDULE_STATE]: reading('schedule', SeasonScheduleState.COMPLETE, false),
      // Nor does a participant's own fact.
      [AdminOverrideFact.PARTICIPANT_NAME]: reading('name', { name: 'Pat Doe', firstName: 'Pat', lastName: 'Doe' }, false),
      [AdminOverrideFact.PARTICIPANT_NATIONALITY]: reading('nationality', 'USA', false),
      [AdminOverrideFact.PARTICIPANT_STATUS]: reading('participant status', ParticipantStatus.ACTIVE, false),
    }),
    resettles: {
      countCandidatesOfSlots: (asked) => {
        reads.push('countCandidatesOfSlots');
        return Promise.resolve(new Map([...asked.everyStarted, ...asked.narrowed].map((slot) => [slot.seasonSlotId, state.settled?.yearClosed === true ? { resettles: 0, standsYearClosed: 2 } : { resettles: 2, standsYearClosed: 0 }] as const)));
      },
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
    const kickoff = replacedFill({ id: 'override-2', ...factAt(AdminOverrideFact.GAME_KICKOFF), closedValue: KICKOFF.toStored({ ...KICKOFF_AT, at: new Date('2027-01-12T20:00:00Z') }) });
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
    const kickoffs = Array.from({ length: 3 }, (_, index) => replacedFill({ id: `kickoff-${index}`, ...factAt(AdminOverrideFact.GAME_KICKOFF), subjectId: `game-${index}`, closedValue: KICKOFF.toStored({ ...KICKOFF_AT, at: new Date('2027-01-12T20:00:00Z') }) }));
    const { offers, reads } = offersOver([...fills, ...kickoffs], { periods: quarters(7, 4) });

    await offers.findingActionsOf([...fills, ...kickoffs].map((override) => findingOf(override, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)));

    // A kickoff is a fact an admin may only fill in: Put back never asks its value. No slot here is settled, so no year is asked.
    expect(reads).toEqual(['findByIds', 'period values', 'standingOverridesOf', 'period settled']);
  });

  it('answers a page of every fact in one value read and one settled-slot read per fact asked, and one read of the closed years, however many rows', async () => {
    const periods = Array.from({ length: 4 }, (_, index) => record({ id: `periods-${index}`, subjectId: `side-result-${index}` }));
    const finals = Array.from({ length: 4 }, (_, index) => replacedFill({ id: `final-${index}`, ...factAt(AdminOverrideFact.GAME_SIDE_SCORE), subjectId: `final-result-${index}`, closedValue: FINAL.toStored({ score: 21, shootoutScore: null }) }));
    const { offers, reads } = offersOver([...periods, ...finals], { final: { score: 24, shootoutScore: null }, settled: { yearClosed: false } });

    await offers.findingActionsOf([
      ...periods.map((override) => findingOf(override, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE)),
      ...finals.map((override) => findingOf(override, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)),
    ]);

    expect([...reads].sort((a, b) => a.localeCompare(b))).toEqual(['countCandidatesOfSlots', 'final settled', 'final values', 'findByIds', 'period settled', 'standingOverridesOf']);
  });
});

describe('AdminOverrideOffers, a side\'s final score', () => {
  it('offers putting a replaced final score back while it differs from the score the Game holds, and only acknowledging once the Game holds it again', async () => {
    const fill = replacedFill({ ...factAt(AdminOverrideFact.GAME_SIDE_SCORE), closedValue: FINAL.toStored({ score: 21, shootoutScore: null }) });
    const differs = offersOver([fill], { final: { score: 24, shootoutScore: null } });
    const same = offersOver([fill], { final: { score: 21, shootoutScore: null } });

    const [whileDiffers, whileSame] = [
      await differs.offers.findingActionsOf([findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]),
      await same.offers.findingActionsOf([findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]),
    ];

    expect(whileDiffers.get('finding-override-1')).toEqual([ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
    expect(whileSame.get('finding-override-1')).toEqual([ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
  });
});

describe('AdminOverrideOffers, a closed championship year', () => {
  it('leaves out removing an override and putting a value back where every contest of the settled slot is in a closed year, keeping and acknowledging still offered', async () => {
    const held = record({ heldFeedValue: PERIODS.toStored(quarters(7, 4)) });
    const fill = replacedFill({ id: 'override-2', subjectId: 'side-result-2' });
    const { offers } = offersOver([held, fill], { periods: quarters(7, 4), settled: { yearClosed: true } });

    const [rows, read] = [
      await offers.findingActionsOf([findingOf(held, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE), findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]),
      await offers.offeredOf([{ override: held, value: PERIODS.toStored(quarters(7, 4)), fillReplacedOpen: false }]),
    ];

    expect([rows.get('finding-override-1'), rows.get('finding-override-2')]).toEqual([[ProviderSyncFindingAction.KEEP_OVERRIDE], [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]]);
    expect(read.get('override-1')).toEqual({ actions: [ProviderSyncFindingAction.KEEP_OVERRIDE], yearClosed: true, settledSlot: SETTLED_SLOT });
  });

  it('offers removing and putting back where the settled slot\'s year is open, and asks no year where no slot is settled', async () => {
    const held = record({ heldFeedValue: PERIODS.toStored(quarters(7, 4)) });
    const open = offersOver([held], { settled: { yearClosed: false } });
    const unsettled = offersOver([held]);

    const [whileOpen, whileUnsettled] = [
      await open.offers.offeredOf([{ override: held, value: null, fillReplacedOpen: false }]),
      await unsettled.offers.offeredOf([{ override: held, value: null, fillReplacedOpen: false }]),
    ];

    expect(whileOpen.get('override-1')).toEqual({ actions: [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE], yearClosed: false, settledSlot: SETTLED_SLOT });
    expect(whileUnsettled.get('override-1')).toEqual({ actions: [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE], yearClosed: false, settledSlot: null });
    expect(unsettled.reads).not.toContain('countCandidatesOfSlots');
  });
});
