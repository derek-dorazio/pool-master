import { expect } from '@jest/globals';
import { ContestType, ParticipantType, ScoringFamily, Sport, SportEventStatus, TierSetKind, type SportEventRoundMatchStructure, ContestCutoffKind } from '@poolmaster/shared/domain';
import { batchedCoverageReads, type CoverageCheckReads } from '../../../packages/core-api/src/modules/contest-management/coverage-check-reads';
import type { ContestCreateSportEventState } from '../../../packages/core-api/src/modules/contest-management/service';
import type { ContestSetAsk } from '../../../packages/core-api/src/modules/events/event-set-slot-reader';
import type { SeasonPoolRequest } from '../../../packages/core-api/src/modules/events/sport-event-tier-service';
import { type ContestCutoff } from '../../../packages/core-api/src/modules/contests/entry-window';
import type { EventGames } from '../../../packages/core-api/src/modules/contest-management/event-games';
import { bracketMatches } from '../../support/bracket-fixtures';
import { typeDefinitionOf } from '../../support/contest-type-definitions';

// What the batched coverage reads promise (#3960): the checks of every start Change event lists,
// run side by side, are answered from one read of each kind, each check given only what it asked
// for, whichever sets the starts pick from (#4416); the window check reads as it always does.

/** A map of each asked id to a value naming it, and the asks it was read for. */
function recordingMap<Value>(value: (id: string) => Value) {
  const calls: Array<{ ids: string[]; options: unknown }> = [];
  const read = async (ids: readonly string[], options?: unknown) => {
    calls.push({ ids: [...ids], options });
    return new Map(ids.flatMap((id): Array<[string, Value]> => (id === 'event-missing' ? [] : [[id, value(id)]])));
  };
  return { read, calls };
}

/** Each asked set's answer, naming its event and the slots it was asked by, and the asks of each read. */
function recordingSets<Value>(value: (ask: ContestSetAsk) => Value) {
  const calls: ContestSetAsk[][] = [];
  const read = async (asks: readonly ContestSetAsk[]) => {
    calls.push([...asks]);
    return asks.map(value);
  };
  return { read, calls };
}

function event(id: string): ContestCreateSportEventState {
  return {
    id, name: 'NFL Playoffs', weekName: null, status: SportEventStatus.SCHEDULED, startDate: new Date('2027-01-10T18:00:00Z'), sport: Sport.FOOTBALL, sportLeagueId: 'nfl', sportLeagueSeasonId: 'season-2026',
    championshipYear: 2026, playsMatches: true, participantCount: 14, slotDefinitionIds: [], participantType: ParticipantType.TEAM, scoringFamily: ScoringFamily.HEAD_TO_HEAD,
  };
}

function direct() {
  const events = { ids: [] as string[][] };
  const games = recordingMap((id): EventGames => ({ bySlotDefinition: new Map(), undecidedOpeningRound: id.length }));
  const knockout = recordingMap((id): string | null => `knockout of ${id}`);
  const bracket = recordingMap((id): string | null => `bracket of ${id}`);
  const prices = recordingSets((ask) => [ask.coveredSlotDefinitionIds.length, 9_000]);
  const tierSizes = recordingSets((ask) => [ask.coveredSlotDefinitionIds.length]);
  const caps = recordingSets((ask) => ask.coveredSlotDefinitionIds.length * 100);
  const polls = recordingMap((id) => id.length);
  const pools: SeasonPoolRequest[][] = [];
  const shapeReads: string[][] = [];
  // One match for event-a and one for event-c, as their shape: what each read answers.
  const shapeOf = (sportEventId: string): SportEventRoundMatchStructure[] => bracketMatches(sportEventId, [{ matchNumber: 1, round: 1, home: 'home', away: 'away' }])
    .map(({ games: _games, ...shape }) => shape);
  const shapesOf = new Map<string, SportEventRoundMatchStructure[]>([['event-a', shapeOf('event-a')], ['event-c', shapeOf('event-c')]]);
  const cutoffs: Array<[readonly ContestCreateSportEventState[], ContestCutoff]> = [];
  const reads: CoverageCheckReads = {
    events: {
      findByIds: async (ids: readonly string[]) => {
        events.ids.push([...ids]);
        return ids.filter((id) => id !== 'event-missing').map(event);
      },
      findCutoffTimings: async (sportEvents, cutoff) => {
        cutoffs.push([sportEvents, cutoff]);
        return [];
      },
      countEventGames: games.read,
      findKnockoutProblems: knockout.read,
      findBracketProblems: bracket.read,
      findActiveFieldPrices: prices.read,
      findEventShapes: async (ids) => {
        shapeReads.push([...ids]);
        return ids.flatMap((id) => shapesOf.get(id) ?? []);
      },
    },
    tiers: {
      tierSizes: tierSizes.read,
      salaryCapOfEach: caps.read,
      seasonPoolValues: async <Request extends SeasonPoolRequest>(requests: readonly Request[]) => {
        pools.push([...requests]);
        return requests.map((request) => ({ valued: request.sportEventId !== 'event-unvalued', unvaluedParticipantIds: [], outsideSeasonParticipantIds: [], request }));
      },
    },
    pollSizes: { ofLeagues: polls.read },
  };
  return { reads, events, games, knockout, bracket, prices, tierSizes, caps, polls, pools, cutoffs, shapeReads };
}

describe('batchedCoverageReads', () => {
  it('answers each kind of read asked side by side from one read of every id, each asker with its own ids alone', async () => {
    const recorded = direct();
    const batched = batchedCoverageReads(recorded.reads);

    const asked = async (ids: string[]) => ({
      events: await batched.events.findByIds(ids),
      games: await batched.events.countEventGames(ids),
      knockout: await batched.events.findKnockoutProblems(ids),
      bracket: await batched.events.findBracketProblems(ids),
      polls: await batched.pollSizes.ofLeagues(ids),
    });
    const [first, second] = await Promise.all([asked(['event-a']), asked(['event-b', 'event-missing'])]);

    expect(first.events.map((each) => each.id)).toEqual(['event-a']);
    expect(second.events.map((each) => each.id)).toEqual(['event-b']);
    expect([...first.knockout.keys()]).toEqual(['event-a']);
    expect([...second.bracket.entries()]).toEqual([['event-b', 'bracket of event-b']]);
    expect([...second.games.keys()]).toEqual(['event-b']);
    expect([...second.polls.keys()]).toEqual(['event-b']);
    for (const read of [recorded.games, recorded.knockout, recorded.bracket, recorded.polls]) {
      expect(read.calls.map((call) => call.ids)).toEqual([['event-a', 'event-b', 'event-missing']]);
    }
    expect(recorded.events.ids).toHaveLength(1);
  });

  it('reads the events\' games as their shape once for the bracket and knockout checks of every start, handing each check what was read, and leaves the game counts to the database', async () => {
    const recorded = direct();
    const batched = batchedCoverageReads(recorded.reads);

    await Promise.all([batched.events.findBracketProblems(['event-a']), batched.events.findBracketProblems(['event-b'])]);
    await Promise.all([batched.events.findKnockoutProblems(['event-a']), batched.events.countEventGames(['event-b'])]);
    // An event no check asked about yet is read on its own, joined to what was read before.
    const both = await batched.events.findEventShapes(['event-a', 'event-c']);

    expect(recorded.shapeReads).toEqual([['event-a', 'event-b'], ['event-c']]);
    // The two reads' answers joined: event-a's match from the first read, event-c's from the second.
    expect(both.map((match) => match.sportEventId)).toEqual(['event-a', 'event-c']);
    for (const read of [recorded.bracket, recorded.knockout]) {
      expect(read.calls.every((call) => call.options !== undefined)).toBe(true);
    }
    // The games are counted by the database (#3956): no shape is handed to the count.
    expect(recorded.games.calls.map((call) => call.options)).toEqual([undefined]);
  });

  it('reads the tiers, caps and prices of every start in one read each though the starts pick from different sets, each asker given its own set\'s answer (#4416)', async () => {
    const recorded = direct();
    const batched = batchedCoverageReads(recorded.reads);
    const wholeRun = { sportEventId: 'event-a', coveredSlotDefinitionIds: ['round-1', 'round-2'], setKind: TierSetKind.FIELD };
    const lastRound = { sportEventId: 'event-a', coveredSlotDefinitionIds: ['round-2'], setKind: TierSetKind.FIELD };

    const askedBy = async (ask: ContestSetAsk) => ({
      caps: await batched.tiers.salaryCapOfEach([ask]),
      sizes: await batched.tiers.tierSizes([ask]),
      prices: await batched.events.findActiveFieldPrices([{ ...ask, rosterSize: 4 }]),
    });
    const [whole, last] = await Promise.all([askedBy(wholeRun), askedBy(lastRound)]);

    expect(whole).toEqual({ caps: [200], sizes: [[2]], prices: [[2, 9_000]] });
    expect(last).toEqual({ caps: [100], sizes: [[1]], prices: [[1, 9_000]] });
    for (const read of [recorded.caps, recorded.tierSizes]) expect(read.calls).toEqual([[wholeRun, lastRound]]);
    expect(recorded.prices.calls).toEqual([[{ ...wholeRun, rosterSize: 4 }, { ...lastRound, rosterSize: 4 }]]);
  });

  it('values every Season pool asked side by side in one read, each answer carrying the request it answers', async () => {
    const recorded = direct();
    const batched = batchedCoverageReads(recorded.reads);
    const ask = (sportEventId: string): SeasonPoolRequest => ({ sportEventId, coveredSlotDefinitionIds: ['round-1'], typeDefinition: typeDefinitionOf(ContestType.TIERED) });
    const valuedAsk = ask('event-a');
    const unvaluedAsk = ask('event-unvalued');

    const [valued, unvalued] = await Promise.all([batched.tiers.seasonPoolValues([valuedAsk]), batched.tiers.seasonPoolValues([unvaluedAsk])]);

    expect(valued.map((each) => [each.valued, each.request])).toEqual([[true, valuedAsk]]);
    expect(unvalued.map((each) => [each.valued, each.request])).toEqual([[false, unvaluedAsk]]);
    expect(recorded.pools).toEqual([[valuedAsk, unvaluedAsk]]);
  });

  it('fails a Season pool ask its read gives no answer for, naming the event', async () => {
    const recorded = direct();
    const batched = batchedCoverageReads({ ...recorded.reads, tiers: { ...recorded.reads.tiers, seasonPoolValues: async () => [] } });

    await expect(batched.tiers.seasonPoolValues([{ sportEventId: 'event-a', coveredSlotDefinitionIds: [], typeDefinition: typeDefinitionOf(ContestType.BUDGET_PICK) }]))
      .rejects.toThrow('seasonPoolValues answered nothing for event event-a.');
  });

  it('reads a window\'s cutoff timings as asked, unbatched', async () => {
    const recorded = direct();
    const batched = batchedCoverageReads(recorded.reads);
    const sportEvents = [event('event-a')];

    const cutoff: ContestCutoff = { kind: ContestCutoffKind.FIRST_COVERED_GAME, coveredSlots: [] };

    await batched.events.findCutoffTimings(sportEvents, cutoff);

    expect(recorded.cutoffs).toEqual([[sportEvents, cutoff]]);
  });
});
