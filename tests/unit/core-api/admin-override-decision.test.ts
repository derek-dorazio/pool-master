import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideLockScope,
  AdminOverrideStatus,
  AdminOverrideSubject,
  PeriodKind,
  ProviderSyncKind,
  SeasonScheduleState,
  StartPrecision,
  type StandingAdminOverride,
  AdminOverridePolicy,
  AutoWriteDecision,
  AutoWriteFlag,
} from '@poolmaster/shared/domain';
import { type OverrideFixture } from '../../support/standing-overrides';
import { decideAutoWrite } from '../../../packages/core-api/src/modules/admin-overrides/decide-auto-write';
import { SyncSwitchOverrideOutcome } from '@poolmaster/contract';
import {
  ADMIN_OVERRIDE_FACT_POLICIES,
  adminOverrideFactsWrittenBy,
  syncSwitchOutcomeOf,
  type AdminOverrideFactPolicy,
  type SidePeriodScore,
} from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';

// The one decision of every automatic write of a fact a root admin may also enter (#3281): the
// case table S1 to S10 of domain-model-conventions-rules §17 *A fed value and an admin's override*.

const kickoff = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];
const periods = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];

const timedAt = (iso: string) => ({ at: new Date(iso), precision: StartPrecision.DATE_TIME });
const dayOf = (iso: string) => ({ at: new Date(iso), precision: StartPrecision.DATE });
const quarters = (...scores: number[]): SidePeriodScore[] => scores.map((score, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score }));

function standing(overrides: OverrideFixture<StandingAdminOverride> = {}): StandingAdminOverride {
  return {
    id: 'override-1',
    fact: AdminOverrideFact.GAME_PERIOD_SCORES,
    kind: AdminOverrideKind.CORRECTION,
    status: AdminOverrideStatus.OPEN,
    subjectId: 'side-result-1',
    where: { subject: AdminOverrideSubject.GAME_SIDE, sportEventId: 'event-1', gameId: 'game-1', sideNumber: 1 },
    enteredByUserId: 'admin-1',
    enteredAt: new Date('2027-01-10T12:00:00Z'),
    note: 'Scoring change announced by the league',
    keptAgainstFeedValue: null,
    heldFeedValue: null,
    heldFeedValueAt: null,
    ...overrides,
  };
}

const fill = (overrides: Partial<Omit<StandingAdminOverride, 'fact' | 'where'>> = {}) => standing({ fact: AdminOverrideFact.GAME_KICKOFF, kind: AdminOverrideKind.FILL, subjectId: 'game-1', where: { subject: AdminOverrideSubject.GAME, sportEventId: 'event-1', gameId: 'game-1' }, ...overrides });

describe('decideAutoWrite with no standing override', () => {
  it('writes the incoming value whatever the fact holds, with nothing to do to an override and no flag', () => {
    const stored = timedAt('2027-01-12T01:00:00Z');
    for (const incoming of [null, stored, timedAt('2027-01-12T03:00:00Z'), dayOf('2027-01-12T00:00:00Z')]) {
      expect(decideAutoWrite(kickoff, null, stored, incoming)).toEqual({ decision: AutoWriteDecision.WRITE, effect: null, flag: null });
    }
  });

  it('writes the incoming value of a feed-only fact even if an override row is handed in, since no admin may hold it', () => {
    const feedOnly: AdminOverrideFactPolicy<number> = { policy: AdminOverridePolicy.FEED_ONLY, syncKinds: [ProviderSyncKind.SCORES], lockScope: AdminOverrideLockScope.SPORT_EVENT, isFull: () => true, equal: (a, b) => a === b, toStored: (value) => value, fromStored: Number };
    expect(decideAutoWrite(feedOnly, standing(), 24, 27)).toEqual({ decision: AutoWriteDecision.WRITE, effect: null, flag: null });
  });
});

describe('decideAutoWrite over a standing fill', () => {
  const entered = timedAt('2027-01-12T01:00:00Z');

  it('keeps the admin\'s kickoff untouched when the feed sends none (S1)', () => {
    expect(decideAutoWrite(kickoff, fill(), entered, null)).toEqual({ decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: null });
  });

  it('keeps the admin\'s kickoff untouched when the feed sends a day with no time, which is less than a full value (S1)', () => {
    expect(decideAutoWrite(kickoff, fill(), entered, dayOf('2027-01-12T00:00:00Z'))).toEqual({ decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: null });
  });

  it('closes the fill as stated by the feed, with nothing to write and no flag, when the feed sends the same timed kickoff (S2)', () => {
    expect(decideAutoWrite(kickoff, fill(), entered, timedAt('2027-01-12T01:00:00Z'))).toEqual({
      decision: AutoWriteDecision.CLOSE_ENTRY_AGREED,
      effect: { overrideId: 'override-1', effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: null },
      flag: null,
    });
  });

  it('writes the feed\'s different timed kickoff, closes the fill carrying the kickoff it held, and flags the replaced fill (S3)', () => {
    expect(decideAutoWrite(kickoff, fill(), entered, timedAt('2027-01-12T03:00:00Z'))).toEqual({
      decision: AutoWriteDecision.CLOSE_ENTRY_AND_WRITE,
      effect: { overrideId: 'override-1', effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_STATED, closedValue: { at: '2027-01-12T01:00:00.000Z', precision: StartPrecision.DATE_TIME } },
      flag: AutoWriteFlag.FILL_REPLACED,
    });
  });

  it('writes the feed\'s value over a fill whose own value has gone missing, closing it with no value to carry', () => {
    expect(decideAutoWrite(kickoff, fill(), null, timedAt('2027-01-12T03:00:00Z'))).toMatchObject({
      decision: AutoWriteDecision.CLOSE_ENTRY_AND_WRITE,
      effect: { reason: AdminOverrideCloseReason.FEED_STATED, closedValue: null },
    });
  });
});

describe('decideAutoWrite over a standing correction', () => {
  const admins = quarters(7, 3, 7, 10);
  const feeds = quarters(7, 3, 7, 7);

  it('keeps the admin\'s periods untouched when the feed states none this run (S4)', () => {
    expect(decideAutoWrite(periods, standing(), admins, null)).toEqual({ decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: null });
  });

  it('closes the correction as agreed, with nothing to write and no value carried, when the feed\'s whole set is the stored one (S5)', () => {
    expect(decideAutoWrite(periods, standing(), admins, quarters(7, 3, 7, 10))).toEqual({
      decision: AutoWriteDecision.CLOSE_ENTRY_AGREED,
      effect: { overrideId: 'override-1', effect: 'CLOSE', reason: AdminOverrideCloseReason.FEED_AGREED, closedValue: null },
      flag: null,
    });
  });

  it('keeps the admin\'s periods, holds the feed\'s differing set out on the override and flags the disagreement (S6)', () => {
    expect(decideAutoWrite(periods, standing(), admins, feeds)).toEqual({
      decision: AutoWriteDecision.KEEP_ENTRY,
      effect: { overrideId: 'override-1', effect: 'HOLD', heldFeedValue: periods.toStored(feeds), reopens: false },
      flag: AutoWriteFlag.FEED_DISAGREES,
    });
  });

  it('holds the feed\'s newest set when it differs again from the one held before (S7)', () => {
    const third = quarters(7, 3, 7, 3);
    expect(decideAutoWrite(periods, standing({ heldFeedValue: periods.toStored(feeds) }), admins, third)).toEqual({
      decision: AutoWriteDecision.KEEP_ENTRY,
      effect: { overrideId: 'override-1', effect: 'HOLD', heldFeedValue: periods.toStored(third), reopens: false },
      flag: AutoWriteFlag.FEED_DISAGREES,
    });
  });

  it('flags the disagreement again with nothing new to record when the feed repeats the value already held (S6 on a later run)', () => {
    expect(decideAutoWrite(periods, standing({ heldFeedValue: periods.toStored(feeds) }), admins, feeds)).toEqual({ decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: AutoWriteFlag.FEED_DISAGREES });
  });

  it('holds a partial set the feed sends while the game is played, since the whole set does not agree yet', () => {
    expect(decideAutoWrite(periods, standing(), admins, quarters(7, 3))).toMatchObject({ decision: AutoWriteDecision.KEEP_ENTRY, flag: AutoWriteFlag.FEED_DISAGREES });
  });

  it('keeps a correction entered where nothing is stored now, holding the feed\'s set out', () => {
    expect(decideAutoWrite(periods, standing(), null, feeds)).toMatchObject({ decision: AutoWriteDecision.KEEP_ENTRY, effect: { effect: 'HOLD' } });
  });

  describe('that a root admin kept over the feed', () => {
    const kept = standing({ status: AdminOverrideStatus.KEPT_OVER_FEED, keptAgainstFeedValue: periods.toStored(feeds), heldFeedValue: periods.toStored(feeds) });

    it('stays quiet and stays kept, with nothing to record, while the feed repeats the value the admin decided against (S9)', () => {
      expect(decideAutoWrite(periods, kept, admins, feeds)).toEqual({ decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: null });
    });

    it('goes back to open and is flagged again when the feed sends a new value the admin never ruled on (S10)', () => {
      const newer = quarters(7, 3, 7, 14);
      expect(decideAutoWrite(periods, kept, admins, newer)).toEqual({
        decision: AutoWriteDecision.KEEP_ENTRY,
        effect: { overrideId: 'override-1', effect: 'HOLD', heldFeedValue: periods.toStored(newer), reopens: true },
        flag: AutoWriteFlag.FEED_DISAGREES,
      });
    });

    it('closes as agreed when the feed comes to send the admin\'s value (S5 after a keep)', () => {
      expect(decideAutoWrite(periods, kept, admins, quarters(7, 3, 7, 10))).toMatchObject({ decision: AutoWriteDecision.CLOSE_ENTRY_AGREED, effect: { reason: AdminOverrideCloseReason.FEED_AGREED } });
    });
  });

  it('closes a fill of a correctable fact as stated when the feed sends the same set, and replaces it with a flag when it differs', () => {
    const filled = standing({ kind: AdminOverrideKind.FILL });
    expect(decideAutoWrite(periods, filled, admins, quarters(7, 3, 7, 10))).toMatchObject({ decision: AutoWriteDecision.CLOSE_ENTRY_AGREED, effect: { reason: AdminOverrideCloseReason.FEED_STATED } });
    expect(decideAutoWrite(periods, filled, admins, feeds)).toMatchObject({ decision: AutoWriteDecision.CLOSE_ENTRY_AND_WRITE, effect: { closedValue: periods.toStored(admins) }, flag: AutoWriteFlag.FILL_REPLACED });
  });
});

describe('the first sync from a new provider after a switch (#3288)', () => {
  // An override names no provider: the new provider's first run is decided like any other run,
  // which is what the switch preview tells the root admin (syncSwitchOutcomeOf).
  const admins = quarters(7, 3, 7, 10);
  const oldProviders = quarters(7, 3, 7, 7);
  const newProviders = quarters(7, 3, 7, 6);

  it('replaces the value a correction held out from the old provider with the new provider\'s differing one, flagged, and records nothing when it sends the same', () => {
    const holding = standing({ heldFeedValue: periods.toStored(oldProviders) });
    expect(decideAutoWrite(periods, holding, admins, newProviders)).toEqual({
      decision: AutoWriteDecision.KEEP_ENTRY,
      effect: { overrideId: 'override-1', effect: 'HOLD', heldFeedValue: periods.toStored(newProviders), reopens: false },
      flag: AutoWriteFlag.FEED_DISAGREES,
    });
    expect(decideAutoWrite(periods, holding, admins, oldProviders)).toEqual({ decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: AutoWriteFlag.FEED_DISAGREES });
    expect(syncSwitchOutcomeOf(holding.kind, AdminOverrideFact.GAME_PERIOD_SCORES)).toBe(SyncSwitchOverrideOutcome.CORRECTION_HOLDS_OUT_DIFFERING_FEED_VALUE);
  });

  it('puts a correction kept over the old provider\'s value back to open, flagged, when the new provider sends a value the admin never ruled on, and leaves it kept when it sends the same', () => {
    const kept = standing({ status: AdminOverrideStatus.KEPT_OVER_FEED, keptAgainstFeedValue: periods.toStored(oldProviders), heldFeedValue: periods.toStored(oldProviders) });
    expect(decideAutoWrite(periods, kept, admins, newProviders)).toEqual({
      decision: AutoWriteDecision.KEEP_ENTRY,
      effect: { overrideId: 'override-1', effect: 'HOLD', heldFeedValue: periods.toStored(newProviders), reopens: true },
      flag: AutoWriteFlag.FEED_DISAGREES,
    });
    expect(decideAutoWrite(periods, kept, admins, oldProviders)).toEqual({ decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: null });
  });

  it('tells a fill of a fact not held once filled that it gives way to the new provider\'s first full value, as the run then does', () => {
    expect(syncSwitchOutcomeOf(AdminOverrideKind.FILL, AdminOverrideFact.GAME_PERIOD_SCORES)).toBe(SyncSwitchOverrideOutcome.FILL_GIVES_WAY_TO_FULL_FEED_VALUE);
    expect(decideAutoWrite(periods, standing({ kind: AdminOverrideKind.FILL }), admins, newProviders)).toMatchObject({ decision: AutoWriteDecision.CLOSE_ENTRY_AND_WRITE, flag: AutoWriteFlag.FILL_REPLACED });
  });

  it('tells a fill of a week\'s poll, held once filled (#3898), that it stands over a differing value from the new provider, which is raised and never written, as the run then does', () => {
    const poll = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.WEEK_POLL];
    const filled = [{ participantId: 'team-a', rank: 1 }];
    const feeds = [{ participantId: 'team-b', rank: 1 }];
    expect(syncSwitchOutcomeOf(AdminOverrideKind.FILL, AdminOverrideFact.WEEK_POLL)).toBe(SyncSwitchOverrideOutcome.FILL_HELD_OVER_DIFFERING_FEED_VALUE);
    expect(decideAutoWrite(poll, standing({ kind: AdminOverrideKind.FILL }), filled, feeds)).toEqual({ decision: AutoWriteDecision.KEEP_ENTRY, effect: null, flag: AutoWriteFlag.FEED_DISAGREES });
  });

  it('names the facts each sync kind writes: kickoffs, a Season\'s stated schedule, a Season slot\'s start, an event\'s own name and venue and a week\'s poll by the events sync, a side\'s period scores, final score and golf round, race result, a field row\'s stated place and a Game\'s status by the scores sync, a field row\'s ranking, seed, odds and status by the field sync with the tier and price its valuation run writes, a participant\'s name, nationality and status by the events, field and roster syncs, a player\'s box score stat by the box scores sync', () => {
    const participantFacts = [AdminOverrideFact.PARTICIPANT_NAME, AdminOverrideFact.PARTICIPANT_NATIONALITY, AdminOverrideFact.PARTICIPANT_STATUS];
    expect(adminOverrideFactsWrittenBy([ProviderSyncKind.EVENTS])).toEqual([AdminOverrideFact.GAME_KICKOFF, AdminOverrideFact.SEASON_SCHEDULE_STATE, AdminOverrideFact.SEASON_SLOT_START, ...participantFacts, AdminOverrideFact.EVENT_NAME, AdminOverrideFact.EVENT_VENUE, AdminOverrideFact.EVENT_LOCATION, AdminOverrideFact.WEEK_POLL]);
    expect(adminOverrideFactsWrittenBy([ProviderSyncKind.SCORES])).toEqual([AdminOverrideFact.GAME_PERIOD_SCORES, AdminOverrideFact.GAME_SIDE_SCORE, AdminOverrideFact.STROKE_PLAY_ROUND, AdminOverrideFact.RACE_RESULT, AdminOverrideFact.FIELD_ROW_PLACE, AdminOverrideFact.GAME_STATUS]);
    expect(adminOverrideFactsWrittenBy([ProviderSyncKind.FIELD])).toEqual([
      AdminOverrideFact.FIELD_ROW_RANKING, AdminOverrideFact.FIELD_ROW_SEED, AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN, AdminOverrideFact.FIELD_ROW_STATUS, ...participantFacts,
      AdminOverrideFact.SLOT_VALUATION_TIER, AdminOverrideFact.SLOT_VALUATION_PRICE,
    ]);
    expect(adminOverrideFactsWrittenBy([ProviderSyncKind.ROSTER])).toEqual(participantFacts);
    expect(adminOverrideFactsWrittenBy([ProviderSyncKind.BOX_SCORES])).toEqual([AdminOverrideFact.GAME_PLAYER_STAT]);
  });
});

describe('the kickoff fact', () => {
  it('is a fill-only fact whose full value is a time of day', () => {
    expect(kickoff.policy).toBe(AdminOverridePolicy.FILL);
    expect([kickoff.isFull(timedAt('2027-01-12T01:00:00Z')), kickoff.isFull(dayOf('2027-01-12T00:00:00Z'))]).toEqual([true, false]);
  });

  it('reads back the kickoff it stored, instant and precision', () => {
    const value = timedAt('2027-01-12T01:00:00Z');
    expect(kickoff.fromStored(kickoff.toStored(value), 'override-1')).toEqual(value);
  });

  it('treats the same instant at a different precision as a different kickoff', () => {
    expect(kickoff.equal(timedAt('2027-01-12T00:00:00Z'), dayOf('2027-01-12T00:00:00Z'))).toBe(false);
    expect(kickoff.equal(timedAt('2027-01-12T00:00:00Z'), timedAt('2027-01-12T00:00:00.000Z'))).toBe(true);
  });

  it('refuses a stored form it never writes with an error naming the override that holds it, never reading it as no value', () => {
    expect(() => kickoff.fromStored({ at: 'not a time', precision: StartPrecision.DATE }, 'override-7')).toThrow(/^Admin override override-7 holds a GAME_KICKOFF value its codec cannot read/);
    expect(() => kickoff.fromStored(['2027-01-12T01:00:00Z'], 'override-7')).toThrow(/override-7/);
  });
});

describe('the Season schedule state fact (#2644)', () => {
  const schedule = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.SEASON_SCHEDULE_STATE];

  it('is a fill-only fact of the events sync, locked by its Season, whose every stated value is full', () => {
    expect([schedule.policy, schedule.syncKinds, schedule.lockScope]).toEqual([AdminOverridePolicy.FILL, [ProviderSyncKind.EVENTS], AdminOverrideLockScope.SEASON]);
    expect([schedule.isFull(SeasonScheduleState.COMPLETE), schedule.isFull(SeasonScheduleState.INCOMPLETE)]).toEqual([true, true]);
  });

  it('reads back each state it stored, and refuses a stored form it never writes with an error naming the override that holds it', () => {
    expect(Object.values(SeasonScheduleState).map((state) => schedule.fromStored(schedule.toStored(state), 'override-1'))).toEqual(Object.values(SeasonScheduleState));
    expect(() => schedule.fromStored('NEARLY', 'override-7')).toThrow(/^Admin override override-7 holds a SEASON_SCHEDULE_STATE value its codec cannot read/);
  });
});

describe('the period scores fact', () => {
  it('is a correctable fact whose full value has at least one period', () => {
    expect(periods.policy).toBe(AdminOverridePolicy.CORRECT);
    expect([periods.isFull(quarters(7)), periods.isFull([])]).toEqual([true, false]);
  });

  it('stores a side\'s periods keyed by kind and number in one order, however the caller listed them, and reads them back', () => {
    const overtime = { kind: PeriodKind.OVERTIME, periodNumber: 1, score: 3 };
    const listedBackwards = [overtime, ...quarters(7, 3).reverse()];
    expect(periods.toStored(listedBackwards)).toEqual([...quarters(7, 3), overtime]);
    expect(periods.fromStored(periods.toStored(listedBackwards), 'override-1')).toEqual([...quarters(7, 3), overtime]);
  });

  it('treats the same periods in another order as equal, and one differing period as a different set', () => {
    expect(periods.equal(quarters(7, 3), [...quarters(7, 3)].reverse())).toBe(true);
    expect(periods.equal(quarters(7, 3), quarters(7, 4))).toBe(false);
    expect(periods.equal(quarters(7, 3), quarters(7, 3, 0))).toBe(false);
  });

  it('reads a score stored as the text "27" as the number 27, so it equals a fed 27', () => {
    const read = periods.fromStored([{ kind: PeriodKind.REGULAR, periodNumber: '1', score: '27' }], 'override-1');
    expect(periods.equal(read, quarters(27))).toBe(true);
  });

  it('refuses a stored form it never writes with an error naming the override that holds it, never reading it as no periods', () => {
    expect(() => periods.fromStored({ kind: PeriodKind.REGULAR }, 'override-7')).toThrow(/^Admin override override-7 holds a GAME_PERIOD_SCORES value its codec cannot read/);
    expect(() => periods.fromStored([{ kind: 'HALF', periodNumber: 1, score: 3 }], 'override-7')).toThrow(/override-7/);
  });
});

describe('a week\'s poll, a fill held once filled (#3898)', () => {
  const poll = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.WEEK_POLL];
  const pollFill = () => standing({ fact: AdminOverrideFact.WEEK_POLL, kind: AdminOverrideKind.FILL, subjectId: 'week-6', where: { subject: AdminOverrideSubject.SEASON_SLOT, sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', seasonSlotId: 'week-6' } });
  const entered = [{ participantId: 'team-a', rank: 1 }, { participantId: 'team-b', rank: 2 }];

  it('closes the fill when the feed\'s poll agrees, in any order the feed lists it', () => {
    const outcome = decideAutoWrite(poll, pollFill(), entered, [entered[1], entered[0]]);

    expect(outcome.decision).toBe(AutoWriteDecision.CLOSE_ENTRY_AGREED);
    expect(outcome.flag).toBeNull();
  });

  it('keeps the fill against a feed poll that differs and flags it, recording nothing on the fill (a fill holds no feed value), where another fill would give way', () => {
    const fed = [{ participantId: 'team-b', rank: 1 }, { participantId: 'team-a', rank: 2 }];

    const outcome = decideAutoWrite(poll, pollFill(), entered, fed);

    expect(outcome.decision).toBe(AutoWriteDecision.KEEP_ENTRY);
    expect(outcome.effect).toBeNull();
    expect(outcome.flag).toBe(AutoWriteFlag.FEED_DISAGREES);
  });

  it('reads back the poll it stored, best rank first', () => {
    expect(poll.fromStored(poll.toStored([entered[1], entered[0]]), 'override-1')).toEqual(entered);
  });
});
