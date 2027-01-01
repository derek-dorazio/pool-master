/**
 * A ranked pick'em's slate (#2165): the games of a week a contest with a `rankedTopN` picks,
 * scores and gives confidence values to. A week's poll is stored once, when it first arrives
 * (`SportLeagueSeasonCompetitionSlotPollRank`), so a slate never moves once set. This is the one
 * computation of the slate, which the pick screen, the pick save, scoring, standings, settlement
 * and the receipt email all read.
 */
import { HOUR_MS } from './durations';

/** A week's poll as a game reads it: the rank of each team in the week's field it ranks. */
export interface SeasonSlotPoll {
  /** The week Season slot the poll is for. */
  seasonSlotId: string;
  /** When the poll was read and stored: the slate is set from then. */
  setAt: Date;
  /** Each ranked team in the week's event's field, by field row, with its rank (1 best). */
  ranks: ReadonlyMap<string, number>;
}

/** What the slate reads of a game: its slot and its sides' teams. */
export interface SlateGame {
  id: string;
  slot: { seasonSlotId: string };
  sides: readonly { sportEventParticipantId: string | null }[];
}

/** The week's slate: the games in it, and whether the poll it is set from has arrived. */
export interface RankedSlate<Game extends SlateGame> {
  /** The games picked, in the order given: every game with no top N; none while waiting. */
  games: Game[];
  /** A top N is set and a game's week has no poll yet: no game can be picked. */
  waiting: boolean;
  /** When the slate was set: the poll's arrival; null with no top N, or while waiting. */
  setAt: Date | null;
}

/**
 * How long before a polled week's first game its poll counts as missing (#2165, plan L3): the
 * sync raises POLL_MISSING from then, and the week's tiebreaker game stops waiting for the poll.
 * One value, read by both through `isPollOverdue`.
 */
const POLL_MISSING_LEAD_HOURS = 24;

/** Whether a week whose first game starts at `firstGameStart` is within the poll-missing lead of `now`, or past it; never for a week with no start yet. */
export function isPollOverdue(firstGameStart: Date | null, now: Date): boolean {
  return firstGameStart !== null && firstGameStart.getTime() - now.getTime() <= POLL_MISSING_LEAD_HOURS * HOUR_MS;
}

/** The polls by the week Season slot they are for. */
export function pollsBySeasonSlot(polls: readonly SeasonSlotPoll[]): Map<string, SeasonSlotPoll> {
  return new Map(polls.map((poll) => [poll.seasonSlotId, poll]));
}

/** A side's team's rank in its game's week's poll; null when unranked, or the week has no poll. */
export function pollRankOf(
  polls: ReadonlyMap<string, SeasonSlotPoll>,
  game: Pick<SlateGame, 'slot'>,
  sportEventParticipantId: string | null,
): number | null {
  if (sportEventParticipantId === null) return null;
  return polls.get(game.slot.seasonSlotId)?.ranks.get(sportEventParticipantId) ?? null;
}

/**
 * The slate of `games` under `rankedTopN`: with none, every game; with one, nothing while any
 * game's week has no poll, and otherwise the games where either side's team is ranked `rankedTopN`
 * or better in its week's poll.
 */
export function rankedSlate<Game extends SlateGame>(
  games: readonly Game[],
  polls: ReadonlyMap<string, SeasonSlotPoll>,
  rankedTopN: number | null,
): RankedSlate<Game> {
  if (rankedTopN === null) return { games: [...games], waiting: false, setAt: null };
  const weekPolls = games.map((game) => polls.get(game.slot.seasonSlotId));
  if (weekPolls.some((poll) => poll === undefined)) return { games: [], waiting: true, setAt: null };
  const setAt = weekPolls.reduce<Date | null>((latest, poll) => (poll !== undefined && (latest === null || poll.setAt > latest) ? poll.setAt : latest), null);
  return {
    games: games.filter((game) => game.sides.some((side) => {
      const rank = pollRankOf(polls, game, side.sportEventParticipantId);
      return rank !== null && rank <= rankedTopN;
    })),
    waiting: false,
    setAt,
  };
}
