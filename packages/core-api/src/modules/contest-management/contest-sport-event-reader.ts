/**
 * The event reads contest creation and opening make, over the event repositories: contest
 * creation's reader, and the opening reader's batched form of it (#1316). `wiring.ts` builds both
 * on Prisma.
 */
import type {
  SportEventRoundMatchRepository,
  SportEventRoundRepository,
  SportEventParticipantRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventSlotTierRepository,
  PlayerTierSetRepository,
  SportEventRepository,
  BracketSeatRepository,
  EventBracketSeats,
  EventMatchStructures,
} from '@poolmaster/shared/db';
import { tierSetSlotOf, TierSetKind, type SportLeagueSeasonSlot, MatchStatus, SportEventParticipantStatus, eventPlaysMatches, squaresGameChoices, hasSportEventStarted, matchSpread, coversMatchRound, openingRoundNumber, type ContestRoundCoverage, type SportEventRound, type SportEventRoundMatchResults, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import { reseededRounds } from '../events/bracket-reseed';
import { reseedByesOf } from '../events/seeded-bracket';
import { fedSeatsOf, findBracketProblem, findKnockoutProblem, isPlayInGame, knockoutGames } from '../scoring-families/head-to-head/bracket-picks';
import { ContestCutoffKind, cutoffTiming, isSlotFieldDecided } from '../contests/entry-window';
import { knockoutSeeds } from '../scoring-families/head-to-head/score-team';
import { BatchedRead, batchedByIds, batchedByKey, withReads } from '../../core/batched-read';
import type { ContestOpeningReader } from './contest-opening';
import type { EventGames, SlotGameCounts } from './event-games';
import type { ContestCreateSportEventReader, ContestCreateSportEventState } from './service';

/** A game with a team still to be decided. */
function isUndecided(match: SportEventRoundMatchStructure): boolean {
  return match.sides.some((side) => side.sportEventParticipantId === null);
}

/**
 * What contest creation and opening need to know about the event: its status and start time,
 * its release and field-lock timing, its sport league (for a league's own template), whether it plays matches, how much of its field has
 * loaded, and for budget rules its salary cap and its active golfers' prices (#93), both its first
 * slot's set's (#2044). Composed
 * from the slice-2 ports (#247) — it was a raw Prisma read inlined here.
 */
export function createContestSportEventReader({ sportEvents, field, tiers, valuations, playerSets, matches, rounds, seats }: {
  sportEvents: SportEventRepository;
  field: SportEventParticipantRepository;
  tiers: Pick<SportEventSlotTierRepository, 'findTierSlots'>;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findBySlots'>;
  /** Which slots hold a player tier set (#2030). */
  playerSets: Pick<PlayerTierSetRepository, 'findBuiltSlotIds'>;
  matches: SportEventRoundMatchRepository;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvents'>;
  /** The event's bracket seats, for the byes a reseeded bracket seats on no match (#2749) and the seats a play-in feeds (#2778). */
  seats: Pick<BracketSeatRepository, 'findForEvents'>;
}): ContestCreateSportEventReader {
  /**
   * Each event's bracket check (`findBracketProblem`) that, failing on games of a reseeded round or
   * after a play-in, is asked again with what the event's seats say: the teams seated to enter a
   * reseeded round on no match of it (#2749), and the first-round seats a play-in feeds (#2778).
   * The seats are read only for those events, all at once (#3836), so brackets whose games alone
   * pass, or that neither reseed nor play a play-in, cost no read.
   */
  const bracketProblemsOf = async (sportEventIds: readonly string[], structures?: EventMatchStructures): Promise<Map<string, string | null>> => {
    const [gamesOf, entries] = await Promise.all([structuresOfEvents(sportEventIds, structures), field.findBySportEvents(sportEventIds)]);
    const facts = sportEventIds.map((sportEventId) => {
      // The event's own bracket, every knockout round of it: whether its games form one is the
      // event's fact, whichever rounds a contest on it covers. Its group matchdays and third-place
      // play-off are no round of it (#2241).
      const knockout = knockoutGames((gamesOf.get(sportEventId) ?? []).filter((match) => match.status !== MatchStatus.CANCELLED));
      const field = entries.filter((entry) => entry.sportEventId === sportEventId);
      const seeds = knockoutSeeds(field);
      const problem = findBracketProblem(knockout, seeds);
      const asksSeats = problem !== null && (reseededRounds(knockout).size > 0 || knockout.some(isPlayInGame));
      return { sportEventId, knockout, field, seeds, problem, asksSeats };
    });
    const asking = facts.filter((each) => each.asksSeats).map((each) => each.sportEventId);
    const seatsOf = asking.length === 0 ? new Map<string, EventBracketSeats>() : await seats.findForEvents(asking);
    return new Map(facts.map(({ sportEventId, knockout, field, seeds, problem, asksSeats }) => {
      if (!asksSeats) return [sportEventId, problem] as const;
      const eventSeats = seatsOf.get(sportEventId) ?? null;
      // Only a bracket after a play-in reads the links; any other its seats alone.
      const fedSeats = knockout.some(isPlayInGame) ? fedSeatsOf(eventSeats, knockout) : [];
      return [sportEventId, findBracketProblem(knockout, seeds, reseedByesOf(eventSeats, field), fedSeats)] as const;
    }));
  };
  /**
   * The event's games a contest covers (#2241), cancelled ones left out: those of its covered slots'
   * rounds (`coversMatchRound`), so a matchday pick'em on a tournament's event asks about that
   * matchday's games, never the knockout's still to be decided; every game for a null coverage.
   */
  const coveredGames = <Match extends SportEventRoundMatchStructure>(games: readonly Match[], coverage: ContestRoundCoverage | null) =>
    games.filter((match) => match.status !== MatchStatus.CANCELLED && (coverage === null || coversMatchRound(coverage, match)));
  /** An event's played games as the week-by-week checks count them (`EventGames`): by slot definition, and its opening round's undecided ones. */
  const eventGamesOf = (played: readonly SportEventRoundMatchStructure[]): EventGames => {
    const openingRound = openingRoundNumber(played);
    const bySlotDefinition = new Map<string, SlotGameCounts>();
    for (const match of played) {
      const counts = bySlotDefinition.get(match.slot.slotDefinitionId) ?? { games: 0, withoutSpread: 0 };
      bySlotDefinition.set(match.slot.slotDefinitionId, { games: counts.games + 1, withoutSpread: counts.withoutSpread + (matchSpread(match) === null ? 1 : 0) });
    }
    return { bySlotDefinition, undecidedOpeningRound: played.filter((match) => match.roundNumber === openingRound && isUndecided(match)).length };
  };
  /**
   * Each event's games as their shape, from `structures` when the caller has read them (the
   * offerings, #3953), else from one read of every event's, with no Game and no score (#3738); an
   * event with none maps to an empty list.
   */
  const structuresOfEvents = async (sportEventIds: readonly string[], structures?: EventMatchStructures): Promise<Map<string, SportEventRoundMatchStructure[]>> => {
    const byEvent = new Map<string, SportEventRoundMatchStructure[]>(sportEventIds.map((sportEventId) => [sportEventId, []]));
    if (sportEventIds.length === 0) return byEvent;
    for (const game of (structures ?? await matches.findStructuresBySportEvents([...new Set(sportEventIds)])).matches) byEvent.get(game.sportEventId)?.push(game);
    return byEvent;
  };
  /** Each event's games, from one read of every event's (#3738); an event with none maps to an empty list. */
  const gamesOfEvents = async (sportEventIds: readonly string[]): Promise<Map<string, SportEventRoundMatchResults[]>> => {
    const byEvent = new Map<string, SportEventRoundMatchResults[]>(sportEventIds.map((sportEventId) => [sportEventId, []]));
    if (sportEventIds.length === 0) return byEvent;
    for (const game of await matches.findBySportEvents([...new Set(sportEventIds)])) byEvent.get(game.sportEventId)?.push(game);
    return byEvent;
  };
  /**
   * The events' states from one read each of the events and their loaded field
   * counts, however many events (#1355): a contest's events are all asked about at once.
   */
  const findByIds = async (sportEventIds: readonly string[]): Promise<ContestCreateSportEventState[]> => {
    const events = await sportEvents.findByIds(sportEventIds);
    if (events.length === 0) {
      return [];
    }
    const loaded = await sportEvents.countParticipants(events.map((event) => event.id));
    return events.map((event) => ({
      id: event.id,
      name: event.name,
      weekName: event.weekName,
      status: event.status,
      startDate: event.startDate,
      sport: event.sport,
      sportLeagueId: event.sportLeagueId,
      sportLeagueSeasonId: event.sportLeagueSeasonId,
      championshipYear: event.championshipYear,
      playsMatches: eventPlaysMatches(event),
      participantCount: loaded.get(event.id) ?? 0,
      slotDefinitionIds: event.slotDefinitions.map((definition) => definition.id),
      participantType: event.participantType,
      scoringFamily: event.scoringFamily,
    }));
  };
  return {
    findById: async (sportEventId) => (await findByIds([sportEventId])).at(0) ?? null,
    findByIds,
    findSlots: (sportEventIds) => sportEvents.findSlots(sportEventIds),
    findActiveFieldPrices: async (sportEventIds) => {
      // Each event's first slot's set (#2044), its field and that set's prices: one read of each, however many events (#3738).
      const [tierSlots, entries] = await Promise.all([tiers.findTierSlots(sportEventIds), field.findBySportEvents(sportEventIds)]);
      const eventOfSlot = new Map(sportEventIds.flatMap((sportEventId) => {
        const firstSlot = tierSetSlotOf(tierSlots.get(sportEventId) ?? []);
        return firstSlot === undefined ? [] : [[firstSlot.id, sportEventId] as const];
      }));
      const eventValuations = eventOfSlot.size === 0 ? [] : await valuations.findBySlots([...eventOfSlot.keys()], TierSetKind.FIELD);
      const activeEntryIds = new Set(entries.filter((entry) => entry.status === SportEventParticipantStatus.ACTIVE).map((entry) => entry.id));
      const prices = new Map<string, number[]>(sportEventIds.map((sportEventId) => [sportEventId, []]));
      for (const valuation of eventValuations) {
        const sportEventId = eventOfSlot.get(valuation.sportEventSlotId);
        if (sportEventId !== undefined && activeEntryIds.has(valuation.sportEventParticipantId) && valuation.price !== null) prices.get(sportEventId)?.push(valuation.price);
      }
      return prices;
    },
    findMatchStructures: (sportEventIds) => matches.findStructuresBySportEvents(sportEventIds),
    countEventGames: async (sportEventIds, structures) => {
      const gamesOf = await structuresOfEvents(sportEventIds, structures);
      return new Map(sportEventIds.map((sportEventId) => [sportEventId, eventGamesOf(coveredGames(gamesOf.get(sportEventId) ?? [], null))] as const));
    },
    findBracketProblems: bracketProblemsOf,
    isSlotFieldDecided: async (sportEventId, seasonSlotId) => isSlotFieldDecided(await matches.findBySportEvent(sportEventId), seasonSlotId),
    isPlayerSetBuilt: async (sportEventId, seasonSlotId) => {
      const slot = (await tiers.findTierSlots([sportEventId])).get(sportEventId)?.find((each) => each.seasonSlotId === seasonSlotId);
      return slot !== undefined && (await playerSets.findBuiltSlotIds([slot.id])).has(slot.id);
    },
    findKnockoutProblems: async (sportEventIds, structures) => {
      // Knockout round points read each win's round, never a link between games (#3722). An event
      // with a knockout game plays a knockout round, so only one without reads its rounds (#2241):
      // whether it plays none, or its knockout games are not placed yet. One read of every event's
      // games, and one of the rounds of those with none, however many events (#3745).
      const gamesOf = await structuresOfEvents(sportEventIds, structures);
      const playedOf = new Map(sportEventIds.map((sportEventId) => [sportEventId, coveredGames(gamesOf.get(sportEventId) ?? [], null)] as const));
      const unplaced = sportEventIds.filter((sportEventId) => knockoutGames(playedOf.get(sportEventId) ?? []).length === 0);
      const knockoutRoundsOf = new Map<string, SportEventRound[]>(unplaced.map((sportEventId) => [sportEventId, []]));
      if (unplaced.length > 0) for (const round of await rounds.findBySportEvents(unplaced)) knockoutRoundsOf.get(round.sportEventId)?.push(round);
      return new Map(sportEventIds.map((sportEventId) => [sportEventId, findKnockoutProblem(knockoutRoundsOf.get(sportEventId) ?? playedOf.get(sportEventId) ?? [])] as const));
    },
    findSquaresGameChoices: async (sportEventId, now) => squaresGameChoices(await matches.findBySportEvent(sportEventId), now),
    findCutoffTimings: async (sportEvents, cutoff) => {
      // Only a game's kickoff needs the games, and then every event's are read at once (#3738).
      const gamesOf = cutoff.kind === ContestCutoffKind.GAME_START ? await gamesOfEvents(sportEvents.map((sportEvent) => sportEvent.id)) : new Map<string, SportEventRoundMatchResults[]>();
      return sportEvents.map((sportEvent) => cutoffTiming(cutoff, sportEvent, gamesOf.get(sportEvent.id) ?? []));
    },
  };
}

/** The opening reader over its repositories, with the batching described on `createContestOpeningReader`. */
export function createBatchedContestOpeningReader({ sportEvents, field, tiers, valuations, playerSets, matches: eventMatches, rounds, seats }: {
  sportEvents: SportEventRepository;
  field: SportEventParticipantRepository;
  tiers: Pick<SportEventSlotTierRepository, 'findTierSlots'>;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findBySlots'>;
  playerSets: Pick<PlayerTierSetRepository, 'findBuiltSlotIds'>;
  matches: SportEventRoundMatchRepository;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvents'>;
  seats: Pick<BracketSeatRepository, 'findForEvents'>;
}): ContestOpeningReader {
  const eventsById = batchedByIds((ids) => sportEvents.findByIds(ids), (event) => event.id);
  const participantCounts = new BatchedRead<string, number>(async (sportEventIds) => {
    const counts = await sportEvents.countParticipants([...new Set(sportEventIds)]);
    return sportEventIds.map((sportEventId) => counts.get(sportEventId) ?? 0);
  });
  // Each event's Season slots, for the window of the slot a setup starts at (#2639): one read for every event asked about together.
  const slotsOf = new BatchedRead<string, SportLeagueSeasonSlot[]>(async (sportEventIds) => {
    const slots = await sportEvents.findSlots([...new Set(sportEventIds)]);
    return sportEventIds.map((sportEventId) => slots.get(sportEventId) ?? []);
  });
  const gamesOf = batchedByKey((sportEventIds) => eventMatches.findBySportEvents(sportEventIds), (game) => game.sportEventId);
  const fieldOf = batchedByKey((sportEventIds) => field.findBySportEvents(sportEventIds), (row) => row.sportEventId);
  const matches = withReads(eventMatches, { findBySportEvent: (sportEventId) => gamesOf.load(sportEventId) });
  const reader = createContestSportEventReader({
    sportEvents: withReads(sportEvents, {
      findByIds: (ids) => eventsById.load(ids),
      countParticipants: async (sportEventIds) => new Map(await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await participantCounts.load(sportEventId)] as const))),
      findSlots: async (sportEventIds) => new Map(await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await slotsOf.load(sportEventId)] as const))),
    }),
    field: withReads(field, { findBySportEvent: (sportEventId) => fieldOf.load(sportEventId) }),
    tiers,
    valuations,
    playerSets,
    matches,
    rounds,
    seats,
  });
  // Each page's bracket and knockout checks, asked one event at a time side by side, each answered from one check of them all (#3836).
  const bracketProblems = new BatchedRead<string, string | null>(async (sportEventIds) => {
    const problems = await reader.findBracketProblems([...new Set(sportEventIds)]);
    return sportEventIds.map((sportEventId) => problems.get(sportEventId) ?? null);
  });
  const knockoutProblems = new BatchedRead<string, string | null>(async (sportEventIds) => {
    const problems = await reader.findKnockoutProblems([...new Set(sportEventIds)]);
    return sportEventIds.map((sportEventId) => problems.get(sportEventId) ?? null);
  });
  // The week-by-week setups' game counts, likewise asked one event at a time and read together (#3851).
  const eventGames = new BatchedRead<string, EventGames | null>(async (sportEventIds) => {
    const counted = await reader.countEventGames([...new Set(sportEventIds)]);
    return sportEventIds.map((sportEventId) => counted.get(sportEventId) ?? null);
  });
  return {
    ...reader,
    // Structures already read are answered from as they are; only a check asked one event at a time is batched.
    countEventGames: async (sportEventIds, structures) => structures !== undefined ? reader.countEventGames(sportEventIds, structures) : new Map((await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await eventGames.load(sportEventId)] as const)))
      .flatMap(([sportEventId, games]) => (games === null ? [] : [[sportEventId, games] as const]))),
    findBracketProblems: async (sportEventIds, structures) => structures !== undefined ? reader.findBracketProblems(sportEventIds, structures) : new Map(await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await bracketProblems.load(sportEventId)] as const))),
    findKnockoutProblems: async (sportEventIds, structures) => structures !== undefined ? reader.findKnockoutProblems(sportEventIds, structures) : new Map(await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await knockoutProblems.load(sportEventId)] as const))),
    nextSquaresLock: async (sportEvent, now) => {
      const games = await matches.findBySportEvent(sportEvent.id);
      const locks = squaresGameChoices(games, now)
        .map(({ game }) => cutoffTiming({ kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: game.id }, sportEvent, games))
        .filter((timing) => !hasSportEventStarted(timing, now))
        .flatMap((timing) => (timing.startDate === null ? [] : [timing.startDate.getTime()]));
      return locks.length === 0 ? null : new Date(Math.min(...locks));
    },
  };
}
