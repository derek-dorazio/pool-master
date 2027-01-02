/**
 * The event reads contest creation and opening make, over the event repositories: contest
 * creation's reader, and the opening reader's batched form of it (#1316). `wiring.ts` builds both
 * on Prisma.
 */
import type {
  SportEventRoundRepository,
  SportEventParticipantRepository,
  SportEventSlotParticipantValuationRepository,
  SportEventSlotTierRepository,
  PlayerTierSetRepository,
  SportEventRepository,
} from '@poolmaster/shared/db';
import { setSalaryCap, TierSetKind, type SportLeagueSeasonSlot, MatchStatus, SportEventParticipantStatus, eventPlaysMatches, isSportEventStatusFinished, coversMatchRound, type ContestRoundCoverage, type SportEventRound, type SportEventRoundMatchStructure } from '@poolmaster/shared/domain';
import type { EventBracketSeats, EventBracketSeatsReads } from '../events/event-bracket-seats-reader';
import type { EventSetSlotReads } from '../events/event-set-slot-reader';
import { reseededRounds } from '../events/bracket-reseed';
import { reseedByesOf } from '../events/seeded-bracket';
import { fedSeatsOf, findBracketProblem, findKnockoutProblem, isPlayInGame, knockoutGames } from '../scoring-families/head-to-head/bracket-picks';
import { cutoffTiming, isSlotFieldDecided } from '../contests/entry-window';
import { readCutoffLocks } from '../contests/cutoff-locks';
import { knockoutSeeds } from '../scoring-families/head-to-head/score-team';
import { BatchedRead, batchedByIds, withReads } from '../../core/batched-read';
import type { ContestOpeningReader } from './contest-opening';
import type { EventGamesReads } from '../events/event-games-reader';
import type { EventGames } from './event-games';
import type { ContestCreateSportEventReader, ContestCreateSportEventState, SetPricedAsk } from './service';

/**
 * What contest creation and opening need to know about the event: its status and start time,
 * its release and field-lock timing, its sport league (for a league's own template), whether it plays matches, how much of its field has
 * loaded, and for budget rules its salary cap and its active golfers' prices (#93), both its first
 * slot's set's (#2044). Composed
 * from the slice-2 ports (#247) — it was a raw Prisma read inlined here.
 */
export function createContestSportEventReader({ sportEvents, field, tiers, setSlots, valuations, playerSets, rounds, seats, eventGames }: {
  sportEvents: Pick<SportEventRepository, 'countParticipants' | 'findContestEvents' | 'findSlots'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvents' | 'findFieldTeams'>;
  tiers: Pick<SportEventSlotTierRepository, 'findSlotId'>;
  /** Which of an event's slots hold a set, and whose set a contest picks from (#3993). */
  setSlots: Pick<EventSetSlotReads, 'findContestSetSlots' | 'findSetSlotOfEach'>;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findSlotPrices'>;
  /** Which slots hold a player tier set (#2030). */
  playerSets: Pick<PlayerTierSetRepository, 'findBuiltSlotIds'>;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvents'>;
  /** The event's bracket seats, for the byes a reseeded bracket seats on no match (#2749) and the seats a play-in feeds (#2778). */
  seats: Pick<EventBracketSeatsReads, 'findForEvents'>;
  /** The events' matches as their shape, for the bracket and knockout checks (#3955), and the two narrow asks beside them: whether a slot's teams are known and a squares contest's Game (#4064). */
  eventGames: Pick<EventGamesReads, 'eventShapes' | 'slotShapes' | 'gameLocks' | 'squaresGameChoices' | 'squaresGameSlot' | 'squaresGameIdsInSlot' | 'weekGameCounts'>;
}): ContestCreateSportEventReader {
  /**
   * Each event's bracket check (`findBracketProblem`) that, failing on games of a reseeded round or
   * after a play-in, is asked again with what the event's seats say: the teams seated to enter a
   * reseeded round on no match of it (#2749), and the first-round seats a play-in feeds (#2778).
   * The seats are read only for those events, all at once (#3836), so brackets whose games alone
   * pass, or that neither reseed nor play a play-in, cost no read.
   */
  const bracketProblemsOf = async (sportEventIds: readonly string[], shapes?: readonly SportEventRoundMatchStructure[]): Promise<Map<string, string | null>> => {
    const [gamesOf, entries] = await Promise.all([shapesOfEvents(sportEventIds, shapes), field.findBySportEvents(sportEventIds)]);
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
  /**
   * Each event's games as their shape, from `shapes` when the caller has read them (the offerings,
   * #3953), else from one read of every event's matches (`eventShapes`), with no Game, no score and
   * no slot team (#3738, #3955); an event with none maps to an empty list.
   */
  const shapesOfEvents = async (sportEventIds: readonly string[], shapes?: readonly SportEventRoundMatchStructure[]): Promise<Map<string, SportEventRoundMatchStructure[]>> => {
    const byEvent = new Map<string, SportEventRoundMatchStructure[]>(sportEventIds.map((sportEventId) => [sportEventId, []]));
    if (sportEventIds.length === 0) return byEvent;
    for (const game of shapes ?? await eventGames.eventShapes([...new Set(sportEventIds)])) byEvent.get(game.sportEventId)?.push(game);
    return byEvent;
  };
  /**
   * The events' states from one read each of the events and their loaded field
   * counts, however many events (#1355): a contest's events are all asked about at once.
   */
  const findByIds = async (sportEventIds: readonly string[]): Promise<ContestCreateSportEventState[]> => {
    const events = await sportEvents.findContestEvents(sportEventIds);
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
    findActiveFieldPrices: async (asks) => {
      // The slot whose set each picks from (#2044, #4416), the events' fields and those sets' prices: one read of each, however many asks (#3738).
      const [slots, entries] = await Promise.all([setSlots.findSetSlotOfEach(asks), field.findBySportEvents([...new Set(asks.map((ask) => ask.sportEventId))])]);
      const slotIds = [...new Set(slots.flatMap((slot) => (slot === undefined ? [] : [slot.id])))];
      const sizesBySlot = new Map(slotIds.map((slotId) => [slotId, new Set(asks.flatMap((ask, index) => (slots[index]?.id === slotId ? [ask.rosterSize] : [])))]));
      const prices = await valuations.findSlotPrices([...sizesBySlot].flatMap(([sportEventSlotId, sizes]) => [...sizes].map((rosterSize) => ({ sportEventSlotId, rosterSize }))));
      const activeEntryIds = new Set(entries.filter((entry) => entry.status === SportEventParticipantStatus.ACTIVE).map((entry) => entry.id));
      const active = prices.filter((price) => activeEntryIds.has(price.sportEventParticipantId));
      return asks.map(({ rosterSize }, index) => active.flatMap((price) => (price.sportEventSlotId === slots[index]?.id && price.rosterSize === rosterSize ? [price.price] : [])));
    },
    findEventShapes: (sportEventIds) => eventGames.eventShapes(sportEventIds),
    countEventGames: (sportEventIds) => eventGames.weekGameCounts(sportEventIds),
    findBracketProblems: bracketProblemsOf,
    isSlotFieldDecided: async (sportEventId, seasonSlotId) => isSlotFieldDecided(await eventGames.slotShapes([sportEventId], [seasonSlotId]), seasonSlotId),
    isPlayerSetBuilt: async (sportEventId, seasonSlotId) => {
      const slotId = await tiers.findSlotId(sportEventId, seasonSlotId);
      return slotId !== null && (await playerSets.findBuiltSlotIds([slotId])).has(slotId);
    },
    areSetsPriced: async (asks) => {
      if (asks.length === 0) return [];
      const slots = await setSlots.findSetSlotOfEach(asks.map((ask) => ({ ...ask, setKind: TierSetKind.FIELD })));
      return asks.map((_ask, index) => setSalaryCap(slots.at(index)) !== null);
    },
    findKnockoutProblems: async (sportEventIds, shapes) => {
      // Knockout round points read each win's round, never a link between games (#3722). An event
      // with a knockout game plays a knockout round, so only one without reads its rounds (#2241):
      // whether it plays none, or its knockout games are not placed yet. One read of every event's
      // games, and one of the rounds of those with none, however many events (#3745).
      const gamesOf = await shapesOfEvents(sportEventIds, shapes);
      const playedOf = new Map(sportEventIds.map((sportEventId) => [sportEventId, coveredGames(gamesOf.get(sportEventId) ?? [], null)] as const));
      const unplaced = sportEventIds.filter((sportEventId) => knockoutGames(playedOf.get(sportEventId) ?? []).length === 0);
      const knockoutRoundsOf = new Map<string, SportEventRound[]>(unplaced.map((sportEventId) => [sportEventId, []]));
      if (unplaced.length > 0) for (const round of await rounds.findBySportEvents(unplaced)) knockoutRoundsOf.get(round.sportEventId)?.push(round);
      return new Map(sportEventIds.map((sportEventId) => [sportEventId, findKnockoutProblem(knockoutRoundsOf.get(sportEventId) ?? playedOf.get(sportEventId) ?? [])] as const));
    },
    findSquaresGameSlot: (sportEventIds, gameId, now) => eventGames.squaresGameSlot(sportEventIds, gameId, now),
    findSquaresGameChoices: (sportEventId, now) => eventGames.squaresGameChoices(sportEventId, now),
    findFieldTeamNames: async (sportEventId) => new Map((await field.findFieldTeams(sportEventId) ?? []).map((team) => [team.id, team.participant.name])),
    findSquaresGameIdsInSlot: (sportEventId, seasonSlotId, now) => eventGames.squaresGameIdsInSlot(sportEventId, seasonSlotId, now),
    findCutoffTimings: async (sportEvents, cutoff) => {
      // Only a contest closing at a Game's lock reads one, that Game's; it times the event it is a Game of.
      const locks = await readCutoffLocks(eventGames, [cutoff]);
      return sportEvents.map((sportEvent) => cutoffTiming(cutoff, sportEvent, locks));
    },
  };
}

/** The opening reader over its repositories, with the batching described on `createContestOpeningReader`. */
export function createBatchedContestOpeningReader({ sportEvents, field, tiers, setSlots, valuations, playerSets, rounds, seats, eventGames }: {
  sportEvents: Pick<SportEventRepository, 'countParticipants' | 'findContestEvents' | 'findSlots'>;
  field: Pick<SportEventParticipantRepository, 'findBySportEvents' | 'findFieldTeams'>;
  tiers: Pick<SportEventSlotTierRepository, 'findSlotId'>;
  /** Which of an event's slots hold a set, and whose set a contest picks from (#3993). */
  setSlots: Pick<EventSetSlotReads, 'findContestSetSlots' | 'findSetSlotOfEach'>;
  valuations: Pick<SportEventSlotParticipantValuationRepository, 'findSlotPrices'>;
  playerSets: Pick<PlayerTierSetRepository, 'findBuiltSlotIds'>;
  rounds: Pick<SportEventRoundRepository, 'findBySportEvents'>;
  seats: Pick<EventBracketSeatsReads, 'findForEvents'>;
  eventGames: Pick<EventGamesReads, 'eventShapes' | 'slotShapes' | 'gameLocks' | 'squaresGameChoices' | 'squaresGameSlot' | 'squaresGameIdsInSlot' | 'weekGameCounts' | 'nextSquaresLocks'>;
}): ContestOpeningReader {
  const eventsById = batchedByIds((ids) => sportEvents.findContestEvents(ids), (event) => event.id);
  const participantCounts = new BatchedRead<string, number>(async (sportEventIds) => {
    const counts = await sportEvents.countParticipants([...new Set(sportEventIds)]);
    return sportEventIds.map((sportEventId) => counts.get(sportEventId) ?? 0);
  });
  // Each event's Season slots, for the window of the slot a setup starts at (#2639): one read for every event asked about together.
  const slotsOf = new BatchedRead<string, SportLeagueSeasonSlot[]>(async (sportEventIds) => {
    const slots = await sportEvents.findSlots([...new Set(sportEventIds)]);
    return sportEventIds.map((sportEventId) => slots.get(sportEventId) ?? []);
  });
  const reader = createContestSportEventReader({
    sportEvents: withReads(sportEvents, {
      findContestEvents: (ids) => eventsById.load(ids),
      countParticipants: async (sportEventIds) => new Map(await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await participantCounts.load(sportEventId)] as const))),
      findSlots: async (sportEventIds) => new Map(await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await slotsOf.load(sportEventId)] as const))),
    }),
    field,
    tiers,
    setSlots,
    valuations,
    playerSets,
    rounds,
    seats,
    eventGames,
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
  const gameCounts = new BatchedRead<string, EventGames | null>(async (sportEventIds) => {
    const counted = await reader.countEventGames([...new Set(sportEventIds)]);
    return sportEventIds.map((sportEventId) => counted.get(sportEventId) ?? null);
  });
  // The setups' other two questions of an event's games, each asked one event at a time and read together (#4064).
  const slotFields = new BatchedRead<{ sportEventId: string; seasonSlotId: string }, boolean>(async (asks) => {
    const shapes = await eventGames.slotShapes([...new Set(asks.map((ask) => ask.sportEventId))], [...new Set(asks.map((ask) => ask.seasonSlotId))]);
    return asks.map(({ sportEventId, seasonSlotId }) => isSlotFieldDecided(shapes.filter((match) => match.sportEventId === sportEventId), seasonSlotId));
  });
  // Whether each budget setup's set is priced, asked one setup at a time and read together (#4378).
  const pricedSets = new BatchedRead<SetPricedAsk, boolean>((asks) => reader.areSetsPriced(asks));
  // Every setup on a page is asked at the page's one `now`, so each `now` is one read.
  const squaresLocks = new BatchedRead<{ sportEventId: string; now: Date }, Date | null>(async (asks) => {
    const locksAt = new Map(await Promise.all([...new Set(asks.map((ask) => ask.now.getTime()))].map(async (time) => (
      [time, await eventGames.nextSquaresLocks([...new Set(asks.filter((ask) => ask.now.getTime() === time).map((ask) => ask.sportEventId))], new Date(time))] as const
    ))));
    return asks.map(({ sportEventId, now }) => locksAt.get(now.getTime())?.get(sportEventId) ?? null);
  });
  return {
    ...reader,
    areSetsPriced: (asks) => Promise.all(asks.map((ask) => pricedSets.load(ask))),
    isSlotFieldDecided: (sportEventId, seasonSlotId) => slotFields.load({ sportEventId, seasonSlotId }),
    // Shapes already read are answered from as they are; only a check asked one event at a time is batched.
    // The games counts are the database's, batched likewise.
    countEventGames: async (sportEventIds) => new Map((await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await gameCounts.load(sportEventId)] as const)))
      .flatMap(([sportEventId, games]) => (games === null ? [] : [[sportEventId, games] as const]))),
    findBracketProblems: async (sportEventIds, shapes) => shapes !== undefined ? reader.findBracketProblems(sportEventIds, shapes) : new Map(await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await bracketProblems.load(sportEventId)] as const))),
    findKnockoutProblems: async (sportEventIds, shapes) => shapes !== undefined ? reader.findKnockoutProblems(sportEventIds, shapes) : new Map(await Promise.all(sportEventIds.map(async (sportEventId) => [sportEventId, await knockoutProblems.load(sportEventId)] as const))),
    nextSquaresLock: async (sportEvent, now) => {
      // A finished event is finished for every contest on it, whatever a Game's lock says.
      return isSportEventStatusFinished(sportEvent.status) ? null : squaresLocks.load({ sportEventId: sportEvent.id, now });
    },
  };
}
