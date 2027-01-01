import { expect } from '@jest/globals';
import type { SeasonSlotStartTarget } from '../../../packages/core-api/src/modules/events/slot-start-targets-reader';
import type { EventSlotState, StartFindingGameView } from '@poolmaster/shared/db';
import {
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideStatus,
  AdminOverrideSubject,
  MatchStatus,
  PeriodKind,
  SeasonSlotStatus,
  ProviderSyncFindingAction,
  ProviderSyncFindingKind,
  ProviderSyncFindingStatus,
  SeasonScheduleState,
  SportEventParticipantStatus,
  ParticipantStatus,
  SportEventStatus,
  StartPrecision,
  type AdminOverrideRecord,
  type AdminOverrideKey,
  type StandingAdminOverride,
} from '@poolmaster/shared/domain';
import { AdminOverrideOffers, type FindingOfferInput } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-offers';
import { storedFactReads, type AdminOverrideFactReads } from '../../../packages/core-api/src/modules/admin-overrides/admin-override-actions';
import { ADMIN_OVERRIDE_FACT_POLICIES, type SideFinalScore, type SidePeriodScore, type RaceResult, type StrokePlayRound } from '../../../packages/core-api/src/modules/admin-overrides/fact-policies';
import { factAt, type OverrideFixture } from '../../support/standing-overrides';
import { FROZEN_CHAMPIONSHIP_YEARS, OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';
import { syncFindingActionDefinitions, withKindDefinition } from '../../support/sync-finding-definitions';

// Which actions an override offers now (#3349): the one rule the override's own read and the
// Findings rows share, so a finding never offers what the override's read refuses.

const PERIODS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_PERIOD_SCORES];
const KICKOFF = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_KICKOFF];
const GAME_STATUS = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_STATUS];
const FINAL = ADMIN_OVERRIDE_FACT_POLICIES[AdminOverrideFact.GAME_SIDE_SCORE];
const quarters = (...scores: number[]): SidePeriodScore[] => scores.map((score, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, score }));
const KICKOFF_AT = { at: new Date('2027-01-12T18:00:00Z'), precision: StartPrecision.DATE_TIME };
/** The moment a start finding's Game is judged at. */
const NOW = new Date('2027-01-11T12:00:00Z');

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

function findingOf(override: AdminOverrideRecord, kind: ProviderSyncFindingKind, overrides: Partial<FindingOfferInput> = {}): FindingOfferInput {
  return withKindDefinition({ ...NO_SUBJECT, id: `finding-${override.id}`, kind, reason: null, status: ProviderSyncFindingStatus.OPEN, provider: null, adminOverride: { id: override.id, fact: override.fact, subjectId: override.subjectId }, ...overrides });
}

/** What a finding names besides its override: nothing, for an override finding. */
const NO_SUBJECT = { sportLeague: { id: 'league-1' }, sportEvent: null, seasonSlot: null, providerValue: null } as const;

/** Each finding's actions, by finding id, as `findingOffersOf` answers them. */
async function actionsOf(offers: AdminOverrideOffers, findings: readonly FindingOfferInput[]): Promise<ReadonlyMap<string, ProviderSyncFindingAction[]>> {
  return new Map([...await offers.findingOffersOf(findings)].map(([id, offer]) => [id, offer.actions]));
}

/** The settled slot a change to a value leaves behind, for the closed-year cases. */
const SETTLED_SLOT: EventSlotState = {
  sportEventId: 'event-1', seasonSlotId: 'slot-1', sportLeagueSeasonId: 'season-1', seasonCompetitionId: 'competition-1', sportLeagueId: 'league-1',
  status: SeasonSlotStatus.COMPLETED, isTestData: false,
};

/**
 * The offers over stored overrides, each fact's values now, what stands on each subject, the
 * settled slot a change leaves behind and whether their year is frozen, counting every read.
 */
function offersOver(overrides: AdminOverrideRecord[], state: {
  periods?: SidePeriodScore[] | null;
  final?: SideFinalScore | null;
  standing?: StandingAdminOverride[];
  /** Whether a change of a settling fact is in a COMPLETED slot. */
  settled?: boolean;
  /** Whether the overrides' and findings' championship year takes no change any more (#4017). */
  yearFrozen?: boolean;
  /** The Games each start finding names, by finding id (#3497). */
  startGames?: ReadonlyMap<string, StartFindingGameView[]>;
  /** The Games holding a root admin's standing kickoff. */
  enteredKickoffs?: readonly string[];
  /** Each Season slot as a start entry reads it (#3498). */
  slotTargets?: readonly SeasonSlotStartTarget[];
  /** The Season slots holding a root admin's standing start. */
  enteredStarts?: readonly string[];
} = {}) {
  const reads: string[] = [];
  /** A fact's reads; `endsRemoval` for a fact whose removal is not offered once its slot settled (a game's cancellation). */
  const reading = <Value, Fact extends AdminOverrideFact>(name: string, value: Value | null, settles: boolean, endsRemoval = false): AdminOverrideFactReads<Value, Fact> => ({
    readValues: (asked) => { reads.push(`${name} values`); return Promise.resolve(new Map(asked.map(({ id }) => [id, value] as const))); },
    settledSlotsOf: (asked) => { reads.push(`${name} settled`); return Promise.resolve(new Map(asked.map(({ id }) => [id, settles && state.settled === true ? SETTLED_SLOT : null] as const))); },
    removalsEndedOf: (asked, settled) => {
      if (!endsRemoval) return Promise.resolve(new Set<string>());
      reads.push(`${name} removals ended`);
      return Promise.resolve(new Set(asked.filter(({ id }) => (settled.get(id) ?? null) !== null).map(({ id }) => id)));
    },
  });
  const offers = new AdminOverrideOffers({
    actionDefinitions: syncFindingActionDefinitions,
    overrides: {
      findByIds: (ids) => { reads.push('findByIds'); return Promise.resolve(overrides.filter((override) => ids.includes(override.id))); },
      standingOverridesOf: (subjects: readonly AdminOverrideKey[]) => {
        reads.push('standingOverridesOf');
        return Promise.resolve((state.standing ?? []).filter((each) => subjects.some((subject) => subject.fact === each.fact && subject.subjectId === each.subjectId)));
      },
      standingOverridesForGames: (gameIds) => {
        reads.push('standingOverridesForGames');
        return Promise.resolve((state.enteredKickoffs ?? []).filter((gameId) => gameIds.includes(gameId)).map((gameId): StandingAdminOverride => ({
          ...record({ id: `kickoff-${gameId}`, ...factAt(AdminOverrideFact.GAME_KICKOFF, { gameId }), kind: AdminOverrideKind.FILL, subjectId: gameId }),
          status: AdminOverrideStatus.OPEN,
        })));
      },
      standingOverridesOn: (_subject, seasonSlotIds) => {
        reads.push('standingOverridesOn');
        return Promise.resolve((state.enteredStarts ?? []).filter((seasonSlotId) => seasonSlotIds.includes(seasonSlotId)).map((seasonSlotId): StandingAdminOverride => ({
          ...record({ id: `start-${seasonSlotId}`, ...factAt(AdminOverrideFact.SEASON_SLOT_START, { seasonSlotId }), kind: AdminOverrideKind.FILL, subjectId: seasonSlotId }),
          status: AdminOverrideStatus.OPEN,
        })));
      },
    },
    slotTargets: {
      findTargets: (seasonSlotIds) => {
        reads.push('slotStartTargets');
        return Promise.resolve((state.slotTargets ?? []).filter((target) => seasonSlotIds.includes(target.seasonSlotId)));
      },
    },
    startGames: {
      findStartFindingGames: (findings) => {
        reads.push('findStartFindingGames');
        return Promise.resolve(new Map(findings.flatMap((finding) => {
          const games = state.startGames?.get(finding.id);
          return games === undefined ? [] : [[finding.id, games] as const];
        })));
      },
    },
    now: () => NOW,
    facts: storedFactReads({
      [AdminOverrideFact.GAME_KICKOFF]: reading('kickoff', KICKOFF_AT, false),
      [AdminOverrideFact.GAME_PERIOD_SCORES]: reading('period', state.periods ?? null, true),
      [AdminOverrideFact.GAME_SIDE_SCORE]: reading('final', state.final ?? null, true),
      [AdminOverrideFact.STROKE_PLAY_ROUND]: reading<StrokePlayRound, typeof AdminOverrideFact.STROKE_PLAY_ROUND>('round', null, false),
      [AdminOverrideFact.RACE_RESULT]: reading<RaceResult, typeof AdminOverrideFact.RACE_RESULT>('race result', null, false),
      [AdminOverrideFact.GAME_PLAYER_STAT]: reading<number, typeof AdminOverrideFact.GAME_PLAYER_STAT>('stat', null, false),
      // A field row's facts settle nothing: contests settle on results.
      [AdminOverrideFact.FIELD_ROW_RANKING]: reading('ranking', 3, false),
      [AdminOverrideFact.FIELD_ROW_SEED]: reading('seed', 2, false),
      [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: reading('odds', 12.5, false),
      [AdminOverrideFact.FIELD_ROW_STATUS]: reading('status', SportEventParticipantStatus.ACTIVE, false),
      [AdminOverrideFact.FIELD_ROW_PLACE]: reading('place', { position: 3, displayPosition: 'T3' }, false),
      // A Season's stated schedule settles nothing either.
      [AdminOverrideFact.SEASON_SCHEDULE_STATE]: reading('schedule', SeasonScheduleState.COMPLETE, false),
      [AdminOverrideFact.SEASON_SLOT_START]: reading('slotStart', KICKOFF_AT, false),
      [AdminOverrideFact.WEEK_POLL]: reading('weekPoll', [{ participantId: 'team-1', rank: 1 }], false),
      // Nor does a participant's own fact.
      [AdminOverrideFact.PARTICIPANT_NAME]: reading('name', { name: 'Pat Doe', firstName: 'Pat', lastName: 'Doe' }, false),
      [AdminOverrideFact.PARTICIPANT_NATIONALITY]: reading('nationality', 'USA', false),
      [AdminOverrideFact.PARTICIPANT_STATUS]: reading('participant status', ParticipantStatus.ACTIVE, false),
      // A tier and a price settle nothing either: a released event's are locked.
      [AdminOverrideFact.SLOT_VALUATION_TIER]: reading('tier', 'TIER_1', false),
      [AdminOverrideFact.SLOT_VALUATION_PRICE]: reading('price', 900, false),
      // Nor an event's own name or venue.
      [AdminOverrideFact.EVENT_NAME]: reading('event name', 'The Open', false),
      [AdminOverrideFact.EVENT_VENUE]: reading('venue', 'Royal Troon', false),
      [AdminOverrideFact.EVENT_LOCATION]: reading('location', 'Troon, Scotland', false),
      // A game's status settles its slot's contests, as a final does.
      [AdminOverrideFact.GAME_STATUS]: reading('game status', MatchStatus.CANCELLED, true, true),
    }),
    years: {
      findFrozenPlaces: (places) => {
        reads.push('findFrozenPlaces');
        return (state.yearFrozen === true ? FROZEN_CHAMPIONSHIP_YEARS : OPEN_CHAMPIONSHIP_YEARS).findFrozenPlaces(places);
      },
    },
  });
  return { offers, reads };
}

describe('AdminOverrideOffers.findingOffersOf', () => {
  it('offers putting a replaced fill\'s value back and acknowledging it while nothing stands on the value and the value differs', async () => {
    const fill = replacedFill();
    const { offers } = offersOver([fill], { periods: quarters(7, 4) });

    const actions = await actionsOf(offers, [findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]);

    expect(actions.get('finding-override-1')).toEqual([ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
  });

  it('offers only acknowledging a replaced fill once a new entry stands on its value, as the override\'s own read does', async () => {
    const fill = replacedFill();
    const later: StandingAdminOverride = { ...record({ id: 'override-2', enteredAt: new Date('2027-01-11T12:00:00Z') }), status: AdminOverrideStatus.OPEN };
    const { offers } = offersOver([fill], { periods: quarters(7, 4), standing: [later] });

    const actions = await actionsOf(offers, [findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]);

    expect(actions.get('finding-override-1')).toEqual([ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
  });

  it('offers only acknowledging a replaced fill whose value the fact already holds again, or of a fact an admin may only fill in', async () => {
    const same = replacedFill();
    const kickoff = replacedFill({ id: 'override-2', ...factAt(AdminOverrideFact.GAME_KICKOFF), closedValue: KICKOFF.toStored({ ...KICKOFF_AT, at: new Date('2027-01-12T20:00:00Z') }) });
    const { offers } = offersOver([same, kickoff], { periods: quarters(7, 3) });

    const actions = await actionsOf(offers, [findingOf(same, ProviderSyncFindingKind.ADMIN_FILL_REPLACED), findingOf(kickoff, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]);

    expect([actions.get('finding-override-1'), actions.get('finding-override-2')]).toEqual([[ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL], [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]]);
  });

  it('offers removing and keeping an open correction the feed disagrees with, and only removing once it is kept over the feed', async () => {
    const held = record({ heldFeedValue: PERIODS.toStored(quarters(7, 4)) });
    const kept = record({ id: 'override-2', status: AdminOverrideStatus.KEPT_OVER_FEED, heldFeedValue: PERIODS.toStored(quarters(7, 4)) });
    const { offers } = offersOver([held, kept]);

    const actions = await actionsOf(offers, [findingOf(held, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE), findingOf(kept, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE)]);

    expect([actions.get('finding-override-1'), actions.get('finding-override-2')]).toEqual([
      [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE],
      [ProviderSyncFindingAction.REMOVE_OVERRIDE],
    ]);
  });

  it('gives every other finding its kind\'s actions, and a closed override finding none, reading no override for a page with none open', async () => {
    const fill = replacedFill();
    const { offers, reads } = offersOver([fill]);
    const other = withKindDefinition({ ...NO_SUBJECT, id: 'season', kind: ProviderSyncFindingKind.SEASON_MISSING, reason: null, status: ProviderSyncFindingStatus.OPEN, provider: null, adminOverride: null });

    const actions = await actionsOf(offers, [other, findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED, { status: ProviderSyncFindingStatus.RESOLVED })]);

    expect([actions.get('season'), actions.get('finding-override-1')]).toEqual([[ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE], []]);
    expect(reads).toEqual([]);
  });

  it('answers a whole page in one read of the overrides, one value read per fact asked, one read of what stands and one of the championship years, however many rows', async () => {
    const fills = Array.from({ length: 6 }, (_, index) => replacedFill({ id: `fill-${index}`, subjectId: `side-result-${index}` }));
    const kickoffs = Array.from({ length: 3 }, (_, index) => replacedFill({ id: `kickoff-${index}`, ...factAt(AdminOverrideFact.GAME_KICKOFF), subjectId: `game-${index}`, closedValue: KICKOFF.toStored({ ...KICKOFF_AT, at: new Date('2027-01-12T20:00:00Z') }) }));
    const { offers, reads } = offersOver([...fills, ...kickoffs], { periods: quarters(7, 4) });

    await actionsOf(offers, [...fills, ...kickoffs].map((override) => findingOf(override, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)));

    // A kickoff is a fact an admin may only fill in: Put back never asks its value. 
    expect(reads).toEqual(['findByIds', 'period values', 'standingOverridesOf', 'period settled', 'findFrozenPlaces']);
  });

  it('answers a page of every fact in one value read and one settled-slot read per fact asked, and one read of the championship years, however many rows', async () => {
    const periods = Array.from({ length: 4 }, (_, index) => record({ id: `periods-${index}`, subjectId: `side-result-${index}` }));
    const finals = Array.from({ length: 4 }, (_, index) => replacedFill({ id: `final-${index}`, ...factAt(AdminOverrideFact.GAME_SIDE_SCORE), subjectId: `final-result-${index}`, closedValue: FINAL.toStored({ score: 21, shootoutScore: null }) }));
    const { offers, reads } = offersOver([...periods, ...finals], { final: { score: 24, shootoutScore: null }, settled: true });

    await actionsOf(offers, [
      ...periods.map((override) => findingOf(override, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE)),
      ...finals.map((override) => findingOf(override, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)),
    ]);

    expect([...reads].sort((a, b) => a.localeCompare(b))).toEqual(['final settled', 'final values', 'findByIds', 'findFrozenPlaces', 'period settled', 'standingOverridesOf']);
  });
});

describe('AdminOverrideOffers, a side\'s final score', () => {
  it('offers putting a replaced final score back while it differs from the score the Game holds, and only acknowledging once the Game holds it again', async () => {
    const fill = replacedFill({ ...factAt(AdminOverrideFact.GAME_SIDE_SCORE), closedValue: FINAL.toStored({ score: 21, shootoutScore: null }) });
    const differs = offersOver([fill], { final: { score: 24, shootoutScore: null } });
    const same = offersOver([fill], { final: { score: 21, shootoutScore: null } });

    const [whileDiffers, whileSame] = [
      await actionsOf(differs.offers, [findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]),
      await actionsOf(same.offers, [findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]),
    ];

    expect(whileDiffers.get('finding-override-1')).toEqual([ProviderSyncFindingAction.PUT_VALUE_BACK, ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
    expect(whileSame.get('finding-override-1')).toEqual([ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]);
  });
});

describe('AdminOverrideOffers, a closed championship year', () => {
  it('leaves out removing an override and putting a value back once the event\'s championship year has begun to close, keeping and acknowledging still offered', async () => {
    const held = record({ heldFeedValue: PERIODS.toStored(quarters(7, 4)) });
    const fill = replacedFill({ id: 'override-2', subjectId: 'side-result-2' });
    const { offers } = offersOver([held, fill], { periods: quarters(7, 4), settled: true, yearFrozen: true });

    const [rows, read] = [
      await actionsOf(offers, [findingOf(held, ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE), findingOf(fill, ProviderSyncFindingKind.ADMIN_FILL_REPLACED)]),
      await offers.offeredOf([{ override: held, value: PERIODS.toStored(quarters(7, 4)), fillReplacedOpen: false }]),
    ];

    expect([rows.get('finding-override-1'), rows.get('finding-override-2')]).toEqual([[ProviderSyncFindingAction.KEEP_OVERRIDE], [ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL]]);
    expect(read.get('override-1')).toEqual({ actions: [ProviderSyncFindingAction.KEEP_OVERRIDE], yearClosed: true, settledSlot: SETTLED_SLOT });
  });

  it('offers removing and putting back while the year is open, naming the settled slot the change is in and none where none is settled', async () => {
    const held = record({ heldFeedValue: PERIODS.toStored(quarters(7, 4)) });
    const open = offersOver([held], { settled: true });
    const unsettled = offersOver([held]);

    const [whileOpen, whileUnsettled] = [
      await open.offers.offeredOf([{ override: held, value: null, fillReplacedOpen: false }]),
      await unsettled.offers.offeredOf([{ override: held, value: null, fillReplacedOpen: false }]),
    ];

    expect(whileOpen.get('override-1')).toEqual({ actions: [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE], yearClosed: false, settledSlot: SETTLED_SLOT });
    expect(whileUnsettled.get('override-1')).toEqual({ actions: [ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE], yearClosed: false, settledSlot: null });
  });

  it('offers no Remove where the fact says removing can no longer undo the entry (a cancellation once its slot settled), in an open year too, keeping Keep; Remove stands while it can (#3284)', async () => {
    const cancelled = record({ fact: AdminOverrideFact.GAME_STATUS, subjectId: 'game-1', where: { subject: AdminOverrideSubject.GAME, sportEventId: 'event-1', gameId: 'game-1' }, heldFeedValue: GAME_STATUS.toStored(MatchStatus.COMPLETED) });
    const settled = offersOver([cancelled], { settled: true });
    const unsettled = offersOver([cancelled]);

    const [afterSettling, beforeSettling] = [
      await settled.offers.offeredOf([{ override: cancelled, value: null, fillReplacedOpen: false }]),
      await unsettled.offers.offeredOf([{ override: cancelled, value: null, fillReplacedOpen: false }]),
    ];

    expect(afterSettling.get('override-1')?.actions).toEqual([ProviderSyncFindingAction.KEEP_OVERRIDE]);
    expect(beforeSettling.get('override-1')?.actions).toEqual([ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE]);
  });
});

describe('AdminOverrideOffers.findingOffersOf, a start finding\'s kickoff entry (#3497)', () => {
  /** A placed Game the feed still calls scheduled, with its day only. */
  function startGame(overrides: Partial<StartFindingGameView> = {}): StartFindingGameView {
    return {
      id: 'game-1', matchNumber: 1, gameNumber: 1, sportEventId: 'event-1',
      kickoff: new Date('2027-01-12T00:00:00Z'), kickoffPrecision: StartPrecision.DATE,
      status: MatchStatus.SCHEDULED, eventStatus: SportEventStatus.SCHEDULED, ...overrides,
    };
  }
  function startFinding(id: string, kind: ProviderSyncFindingKind, overrides: Partial<FindingOfferInput> = {}): FindingOfferInput {
    return withKindDefinition({
      id, kind, reason: null, status: ProviderSyncFindingStatus.OPEN, provider: null, adminOverride: null, sportLeague: { id: 'league-1' },
      sportEvent: { id: 'event-1' }, seasonSlot: kind === ProviderSyncFindingKind.START_TIME_MISSING ? { id: 'slot-1' } : null,
      providerValue: kind === ProviderSyncFindingKind.GAME_KICKOFF_MISSING ? 'feed-game-1' : null, ...overrides,
    });
  }

  it('offers a missing kickoff\'s entry on its own scheduled Game with its day only, naming the Game', async () => {
    const { offers } = offersOver([], { startGames: new Map([['missing', [startGame()]]]) });

    const offer = (await offers.findingOffersOf([startFinding('missing', ProviderSyncFindingKind.GAME_KICKOFF_MISSING)])).get('missing');

    expect(offer).toEqual({
      actions: [ProviderSyncFindingAction.ENTER_KICKOFF, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE],
      kickoffGame: { id: 'game-1', sportEventId: 'event-1', kickoff: new Date('2027-01-12T00:00:00Z'), kickoffPrecision: StartPrecision.DATE, kickoffOverrideId: null },
      slotStart: null,
    });
  });

  it('offers no kickoff entry, and names no Game, once the finding\'s Game is under way', async () => {
    const { offers } = offersOver([], { startGames: new Map([['missing', [startGame({ status: MatchStatus.IN_PROGRESS })]]]) });

    const offer = (await offers.findingOffersOf([startFinding('missing', ProviderSyncFindingKind.GAME_KICKOFF_MISSING)])).get('missing');

    expect(offer).toEqual({ actions: [ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE], kickoffGame: null, slotStart: null });
  });

  it('offers a slot\'s missing start entry on its earliest placed Game, by kickoff with an undated Game last', async () => {
    const games = [
      startGame({ id: 'game-undated', matchNumber: 1, kickoff: null, kickoffPrecision: null }),
      startGame({ id: 'game-late', matchNumber: 2, kickoff: new Date('2027-01-13T00:00:00Z') }),
      startGame({ id: 'game-early', matchNumber: 3 }),
    ];
    const { offers } = offersOver([], { startGames: new Map([['slot', games]]) });

    const offer = (await offers.findingOffersOf([startFinding('slot', ProviderSyncFindingKind.START_TIME_MISSING)])).get('slot');

    expect([offer?.actions, offer?.kickoffGame?.id]).toEqual([[ProviderSyncFindingAction.ENTER_KICKOFF, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE], 'game-early']);
  });

  it('takes a timed kickoff over a day-only one at the same stored moment as the slot\'s start Game, as a slot\'s start is taken, before Match number', async () => {
    const sameMoment = new Date('2027-01-12T00:00:00Z');
    const games = [
      startGame({ id: 'game-day', matchNumber: 1, kickoff: sameMoment, kickoffPrecision: StartPrecision.DATE }),
      startGame({ id: 'game-timed', matchNumber: 2, kickoff: sameMoment, kickoffPrecision: StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED }),
    ];
    const { offers } = offersOver([], { startGames: new Map([['slot', games]]), enteredKickoffs: ['game-timed'] });

    const offer = (await offers.findingOffersOf([startFinding('slot', ProviderSyncFindingKind.START_TIME_MISSING)])).get('slot');

    expect(offer?.kickoffGame?.id).toBe('game-timed');
  });

  it('offers no entry on a slot with no placed Game, which the slot start override answers instead', async () => {
    const { offers } = offersOver([], { startGames: new Map([['slot', []]]) });

    const offer = (await offers.findingOffersOf([startFinding('slot', ProviderSyncFindingKind.START_TIME_MISSING)])).get('slot');

    expect(offer).toEqual({ actions: [ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE], kickoffGame: null, slotStart: null });
  });

  it('offers correcting a kickoff the admin entered while its Game is not under way, naming the standing entry, as Starting soon does', async () => {
    const timed = startGame({ kickoff: new Date('2027-01-12T18:00:00Z'), kickoffPrecision: StartPrecision.DATE_TIME });
    const entered = offersOver([], { startGames: new Map([['missing', [timed]]]), enteredKickoffs: ['game-1'] });
    const fed = offersOver([], { startGames: new Map([['missing', [timed]]]) });

    const [whileEntered, whileFed] = [
      (await entered.offers.findingOffersOf([startFinding('missing', ProviderSyncFindingKind.GAME_KICKOFF_MISSING)])).get('missing'),
      (await fed.offers.findingOffersOf([startFinding('missing', ProviderSyncFindingKind.GAME_KICKOFF_MISSING)])).get('missing'),
    ];

    expect(whileEntered?.kickoffGame?.kickoffOverrideId).toBe('kickoff-game-1');
    expect(whileFed).toEqual({ actions: [ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE], kickoffGame: null, slotStart: null });
  });

  it('asks a page\'s start findings\' Games in one read and their standing kickoffs and championship years in one more each, however many, and nothing for a page with none', async () => {
    const findings = Array.from({ length: 5 }, (_, index) => startFinding(`missing-${index}`, ProviderSyncFindingKind.GAME_KICKOFF_MISSING));
    const { offers, reads } = offersOver([], { startGames: new Map(findings.map((finding, index) => [finding.id, [startGame({ id: `game-${index}` })]])) });
    const empty = offersOver([]);

    await offers.findingOffersOf(findings);
    await empty.offers.findingOffersOf([startFinding('season', ProviderSyncFindingKind.SEASON_MISSING)]);

    expect([reads, empty.reads]).toEqual([['findStartFindingGames', 'standingOverridesForGames', 'findFrozenPlaces'], []]);
  });

  it('offers nothing but Reopen on a resolved start finding, asking after no Game', async () => {
    const { offers, reads } = offersOver([], { startGames: new Map([['missing', [startGame()]]]) });

    const offer = (await offers.findingOffersOf([startFinding('missing', ProviderSyncFindingKind.GAME_KICKOFF_MISSING, { status: ProviderSyncFindingStatus.RESOLVED })])).get('missing');

    expect([offer, reads]).toEqual([{ actions: [ProviderSyncFindingAction.REOPEN], kickoffGame: null, slotStart: null }, []]);
  });

  describe('a Season slot\'s start entry (#3498)', () => {
    const DAY_ONLY = { at: new Date('2027-01-12T00:00:00Z'), precision: StartPrecision.DATE };
    function slotTarget(overrides: Partial<SeasonSlotStartTarget> = {}): SeasonSlotStartTarget {
      return {
        seasonSlotId: 'slot-1', sportLeagueId: 'league-1', sportLeagueSeasonId: 'season-1', datedByHand: false, status: SeasonSlotStatus.SCHEDULED,
        start: DAY_ONLY, end: DAY_ONLY, sportEventId: 'event-1', hasPlacedGames: false, ...overrides,
      };
    }

    it('offers entering the start of a start finding\'s slot with no Game placed and a day-only start, naming the slot and its start', async () => {
      const { offers } = offersOver([], { startGames: new Map([['slot', []]]), slotTargets: [slotTarget()] });

      const offer = (await offers.findingOffersOf([startFinding('slot', ProviderSyncFindingKind.START_TIME_MISSING)])).get('slot');

      expect(offer).toEqual({
        actions: [ProviderSyncFindingAction.ENTER_SLOT_START, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE],
        kickoffGame: null,
        slotStart: { seasonSlotId: 'slot-1', start: DAY_ONLY, startOverrideId: null },
      });
    });

    it('offers the Game\'s kickoff and not the slot\'s start once a Game is placed in the slot, so the two never date one slot differently', async () => {
      const { offers } = offersOver([], { startGames: new Map([['slot', [startGame()]]]), slotTargets: [slotTarget({ hasPlacedGames: true })] });

      const offer = (await offers.findingOffersOf([startFinding('slot', ProviderSyncFindingKind.START_TIME_MISSING)])).get('slot');

      expect([offer?.actions, offer?.slotStart]).toEqual([[ProviderSyncFindingAction.ENTER_KICKOFF, ProviderSyncFindingAction.RESOLVE, ProviderSyncFindingAction.WAIVE], null]);
    });

    it('offers no start entry for a slot its feed timed, a test slot, or one under way, and offers correcting a start the admin entered, naming the standing entry', async () => {
      const timed = { at: new Date('2027-01-12T13:00:00Z'), precision: StartPrecision.DATE_TIME };
      const cases = [
        offersOver([], { slotTargets: [slotTarget({ start: timed })] }),
        offersOver([], { slotTargets: [slotTarget({ datedByHand: true })] }),
        offersOver([], { slotTargets: [slotTarget({ status: SeasonSlotStatus.IN_PROGRESS })] }),
        offersOver([], { slotTargets: [slotTarget({ start: timed })], enteredStarts: ['slot-1'] }),
      ];

      const offered = await Promise.all(cases.map(async ({ offers }) => (await offers.findingOffersOf([startFinding('slot', ProviderSyncFindingKind.START_TIME_MISSING)])).get('slot')?.slotStart ?? null));

      expect(offered).toEqual([null, null, null, { seasonSlotId: 'slot-1', start: timed, startOverrideId: 'start-slot-1' }]);
    });

    it('asks a page\'s start findings\' slots in one read and their standing starts in one more, however many', async () => {
      const findings = Array.from({ length: 5 }, (_, index) => startFinding(`slot-${index}`, ProviderSyncFindingKind.START_TIME_MISSING, { seasonSlot: { id: `slot-${index}` } }));
      const { offers, reads } = offersOver([], { slotTargets: findings.map((_, index) => slotTarget({ seasonSlotId: `slot-${index}` })) });

      await offers.findingOffersOf(findings);

      expect(reads.filter((read) => read === 'slotStartTargets' || read === 'standingOverridesOn')).toEqual(['slotStartTargets', 'standingOverridesOn']);
    });
  });
});
