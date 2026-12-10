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
import { tierSetSlotOf, TierSetKind, type SportLeagueSeasonSlot, MatchStatus, SportEventParticipantStatus, eventPlaysMatches, squaresGameChoices, hasSportEventStarted, matchSpread, coversMatchRound, type ContestRoundCoverage, type SportEventParticipant, type SportEventRoundMatch } from '@poolmaster/shared/domain';
import { reseededRounds, type ReseedBye } from '../events/bracket-reseed';
import { reseedByesOf } from '../events/seeded-bracket';
import { fedSeatsOf, findBracketProblem, findKnockoutProblem, isPlayInGame, knockoutGames, type FedSeat } from '../scoring-families/head-to-head/bracket-picks';
import { ContestCutoffKind, cutoffTiming, isSlotFieldDecided } from '../contests/entry-window';
import { knockoutSeeds } from '../scoring-families/head-to-head/score-team';
import { BatchedRead, batchedByIds, batchedByKey, withReads } from '../../core/batched-read';
import type { ContestOpeningReader } from './contest-opening';
import type { ContestCreateSportEventReader, ContestCreateSportEventState } from './service';

/**
 * What contest creation and opening need to know about the event: its status and start time,
 * its release and field-lock timing, its sport league (for a league's own template), whether it plays matches, how much of its field has
 * loaded, and for budget rules its salary cap and its active golfers' prices (#93), both its first
 * slot's set's (#2044). Composed
 * from the slice-2 ports (#247) — it was a raw Prisma read inlined here.
 */
/** A game with a team still to be decided. */
function isUndecided(match: SportEventRoundMatch): boolean {
  return match.sides.some((side) => side.sportEventParticipantId === null);
}

export function createContestSportEventReader({ sportEvents, field, tiers, valuations, playerSets, matches, rounds, seats }: {
  sportEvents: SportEventRepository;
  field: SportEventParticipantRepository;
  tiers: Pick<SportEventSlotTierRepository, 'findTierSlots'>;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findBySlot'>;
  /** Which slots hold a player tier set (#2030). */
  playerSets: Pick<PlayerTierSetRepository, 'findBuiltSlotIds'>;
  matches: SportEventRoundMatchRepository;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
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
  const coveredGames = async (sportEventId: string, coverage: ContestRoundCoverage | null) =>
    (await matches.findBySportEvent(sportEventId)).filter((match) => match.status !== MatchStatus.CANCELLED && (coverage === null || coversMatchRound(coverage, match)));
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
    findActiveFieldPrices: async (sportEventId) => {
      const firstSlot = tierSetSlotOf((await tiers.findTierSlots([sportEventId])).get(sportEventId) ?? []);
      if (firstSlot === undefined) return [];
      const [entries, eventValuations] = await Promise.all([
        field.findBySportEvent(sportEventId),
        valuations.findBySlot(firstSlot.id, TierSetKind.FIELD),
      ]);
      const activeEntryIds = new Set(entries.filter((entry) => entry.status === SportEventParticipantStatus.ACTIVE).map((entry) => entry.id));
      return eventValuations.flatMap((valuation) =>
        activeEntryIds.has(valuation.sportEventParticipantId) && valuation.price !== null ? [valuation.price] : []);
    },
    countGames: async (sportEventId, coverage) => (await coveredGames(sportEventId, coverage)).length,
    countUndecidedGames: async (sportEventId, coverage) => (await coveredGames(sportEventId, coverage)).filter(isUndecided).length,
    countUndecidedOpeningRoundGames: async (sportEventId) => {
      const games = await coveredGames(sportEventId, null);
      const openingRound = Math.min(...games.map((match) => match.roundNumber));
      return games.filter((match) => match.roundNumber === openingRound && isUndecided(match)).length;
    },
    countGamesWithoutSpread: async (sportEventId, coverage) =>
      (await coveredGames(sportEventId, coverage)).filter((match) => matchSpread(match) === null).length,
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
    findKnockoutProblem: async (sportEventId) => {
      const [games, entries] = await Promise.all([matches.findBySportEvent(sportEventId), field.findBySportEvent(sportEventId)]);
      const played = games.filter((match) => match.status !== MatchStatus.CANCELLED);
      // An event with a knockout game plays a knockout round, so only one without reads its rounds
      // (#2241): whether it plays none, or its knockout games are not placed yet.
      const eventRounds = knockoutGames(played).length > 0 ? played : await rounds.findBySportEvent(sportEventId);
      const seeds = knockoutSeeds(entries);
      return withSeats(sportEventId, knockoutGames(played), entries, (byes, fedSeats) => findKnockoutProblem(played, seeds, eventRounds, byes, fedSeats));
    },
    findSquaresGameChoices: async (sportEventId, now) => squaresGameChoices(await matches.findBySportEvent(sportEventId), now),
    findCutoffTiming: async (sportEvent, cutoff, now) => cutoffTiming(cutoff, sportEvent, cutoff.kind === ContestCutoffKind.GAME_START ? await matches.findBySportEvent(sportEvent.id) : [], now),
  };
}

/** The opening reader over its repositories, with the batching described on `createContestOpeningReader`. */
export function createBatchedContestOpeningReader({ sportEvents, field, tiers, valuations, playerSets, matches: eventMatches, rounds, seats }: {
  sportEvents: SportEventRepository;
  field: SportEventParticipantRepository;
  tiers: Pick<SportEventSlotTierRepository, 'findTierSlots'>;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findBySlot'>;
  playerSets: Pick<PlayerTierSetRepository, 'findBuiltSlotIds'>;
  matches: SportEventRoundMatchRepository;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvent'>;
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
    nextSquaresKickoff: async (sportEvent, now) => {
      const games = await matches.findBySportEvent(sportEvent.id);
      const kickoffs = squaresGameChoices(games, now)
        .map(({ game }) => cutoffTiming({ kind: ContestCutoffKind.GAME_START, sportEventRoundMatchGameId: game.id }, sportEvent, games, now))
        .filter((timing) => !hasSportEventStarted(timing, now))
        .flatMap((timing) => (timing.startDate === null ? [] : [timing.startDate.getTime()]));
      return kickoffs.length === 0 ? null : new Date(Math.min(...kickoffs));
    },
  };
}
