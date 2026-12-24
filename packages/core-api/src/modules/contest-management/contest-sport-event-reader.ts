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
} from '@poolmaster/shared/db';
import { tierSetSlotOf, TierSetKind, type SportLeagueSeasonSlot, MatchStatus, SportEventParticipantStatus, eventPlaysMatches, squaresGameChoices, hasSportEventStarted, matchSpread, coversMatchRound, openingRoundNumber, type ContestRoundCoverage, type SportEventParticipant, type SportEventRound, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import { reseededRounds, type ReseedBye } from '../events/bracket-reseed';
import { reseedByesOf } from '../events/seeded-bracket';
import { fedSeatsOf, findBracketProblem, findKnockoutProblem, isPlayInGame, knockoutGames, type FedSeat } from '../scoring-families/head-to-head/bracket-picks';
import { ContestCutoffKind, cutoffTiming, isSlotFieldDecided } from '../contests/entry-window';
import { knockoutSeeds } from '../scoring-families/head-to-head/score-team';
import { BatchedRead, batchedByIds, batchedByKey, withReads } from '../../core/batched-read';
import type { ContestOpeningReader } from './contest-opening';
import type { ContestCreateSportEventReader, ContestCreateSportEventState } from './service';

/** A game with a team still to be decided. */
function isUndecided(match: SportEventRoundMatch): boolean {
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
  seats: Pick<BracketSeatRepository, 'findSeatsForEvent' | 'findForEvent'>;
}): ContestCreateSportEventReader {
  /**
   * A bracket check that, failing on games of a reseeded round or after a play-in, is asked again
   * with what the event's seats say: the teams seated to enter a reseeded round on no match of it
   * (#2749), and the first-round seats a play-in feeds (#2778). The seats are read only then, so a
   * bracket whose games alone pass, or that neither reseeds nor plays a play-in, costs no read.
   */
  const withSeats = async (
    sportEventId: string,
    games: readonly SportEventRoundMatch[],
    entries: readonly SportEventParticipant[],
    check: (byes: readonly ReseedBye[], fedSeats: readonly FedSeat[]) => string | null,
  ): Promise<string | null> => {
    const problem = check([], []);
    if (problem === null || (reseededRounds(games).size === 0 && !games.some(isPlayInGame))) return problem;
    // Only a bracket after a play-in needs the links; any other reads its seats alone.
    if (!games.some(isPlayInGame)) return check(reseedByesOf(await seats.findSeatsForEvent(sportEventId), entries), []);
    const eventSeats = await seats.findForEvent(sportEventId);
    return check(reseedByesOf(eventSeats, entries), fedSeatsOf(eventSeats, games));
  };
  /**
   * The event's games a contest covers (#2241), cancelled ones left out: those of its covered slots'
   * rounds (`coversMatchRound`), so a matchday pick'em on a tournament's event asks about that
   * matchday's games, never the knockout's still to be decided; every game for a null coverage.
   */
  const coveredGames = (games: readonly SportEventRoundMatch[], coverage: ContestRoundCoverage | null) =>
    games.filter((match) => match.status !== MatchStatus.CANCELLED && (coverage === null || coversMatchRound(coverage, match)));
  /** Each event's games, from one read of every event's (#3738); an event with none maps to an empty list. */
  const gamesOfEvents = async (sportEventIds: readonly string[]): Promise<Map<string, SportEventRoundMatch[]>> => {
    const byEvent = new Map<string, SportEventRoundMatch[]>(sportEventIds.map((sportEventId) => [sportEventId, []]));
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
    countEventGames: async (sportEventIds, coverage) => {
      const gamesOf = await gamesOfEvents(sportEventIds);
      return new Map(sportEventIds.map((sportEventId) => {
        const played = coveredGames(gamesOf.get(sportEventId) ?? [], null);
        const covered = coverage === null ? played : coveredGames(played, coverage);
        const openingRound = openingRoundNumber(played);
        return [sportEventId, {
          games: covered.length,
          undecided: covered.filter(isUndecided).length,
          undecidedOpeningRound: played.filter((match) => match.roundNumber === openingRound && isUndecided(match)).length,
          withoutSpread: covered.filter((match) => matchSpread(match) === null).length,
        }] as const;
      }));
    },
    findBracketProblem: async (sportEventId) => {
      const [games, entries] = await Promise.all([matches.findBySportEvent(sportEventId), field.findBySportEvent(sportEventId)]);
      // The event's own bracket, every knockout round of it: whether its games form one is the
      // event's fact, whichever rounds a contest on it covers. Its group matchdays and third-place
      // play-off are no round of it (#2241).
      const knockout = knockoutGames(games.filter((match) => match.status !== MatchStatus.CANCELLED));
      const seeds = knockoutSeeds(entries);
      return withSeats(sportEventId, knockout, entries, (byes, fedSeats) => findBracketProblem(knockout, seeds, byes, fedSeats));
    },
    isSlotFieldDecided: async (sportEventId, seasonSlotId) => isSlotFieldDecided(await matches.findBySportEvent(sportEventId), seasonSlotId),
    isPlayerSetBuilt: async (sportEventId, seasonSlotId) => {
      const slot = (await tiers.findTierSlots([sportEventId])).get(sportEventId)?.find((each) => each.seasonSlotId === seasonSlotId);
      return slot !== undefined && (await playerSets.findBuiltSlotIds([slot.id])).has(slot.id);
    },
    findKnockoutProblems: async (sportEventIds) => {
      // Knockout round points read each win's round, never a link between games (#3722). An event
      // with a knockout game plays a knockout round, so only one without reads its rounds (#2241):
      // whether it plays none, or its knockout games are not placed yet. One read of every event's
      // games, and one of the rounds of those with none, however many events (#3745).
      const gamesOf = await gamesOfEvents(sportEventIds);
      const playedOf = new Map(sportEventIds.map((sportEventId) => [sportEventId, coveredGames(gamesOf.get(sportEventId) ?? [], null)] as const));
      const unplaced = sportEventIds.filter((sportEventId) => knockoutGames(playedOf.get(sportEventId) ?? []).length === 0);
      const knockoutRoundsOf = new Map<string, SportEventRound[]>(unplaced.map((sportEventId) => [sportEventId, []]));
      if (unplaced.length > 0) for (const round of await rounds.findBySportEvents(unplaced)) knockoutRoundsOf.get(round.sportEventId)?.push(round);
      return new Map(sportEventIds.map((sportEventId) => [sportEventId, findKnockoutProblem(knockoutRoundsOf.get(sportEventId) ?? playedOf.get(sportEventId) ?? [])] as const));
    },
    findSquaresGameChoices: async (sportEventId, now) => squaresGameChoices(await matches.findBySportEvent(sportEventId), now),
    findCutoffTimings: async (sportEvents, cutoff) => {
      // Only a game's kickoff needs the games, and then every event's are read at once (#3738).
      const gamesOf = cutoff.kind === ContestCutoffKind.GAME_START ? await gamesOfEvents(sportEvents.map((sportEvent) => sportEvent.id)) : new Map<string, SportEventRoundMatch[]>();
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
  seats: Pick<BracketSeatRepository, 'findSeatsForEvent' | 'findForEvent'>;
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
  return {
    ...reader,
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
