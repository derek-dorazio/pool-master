/**
 * Documents of a head-to-head league (#3290): teams meeting in games, a week's slate or a
 * bracket's matches, each game scored by its two teams. Driven by the scoring family and the
 * shape of the description alone: nothing here names a league or a sport, and every value comes
 * from the description it is given (how long a game takes, which round a match is in, a series'
 * games).
 *
 * A Season comes as one EVENTS document (its events, each round a place by its slot key, and the
 * league's teams), its roster where the description has one, then per event the FIELD document a
 * game feed states: the event's teams and every game whose two teams are known,
 * stated again each time a game's teams become known (a later round once the earlier one is
 * played). Each moment a game ends (or a called-off game was to start) brings a SCORES document stating every game settled so far, the
 * way a game feed restates a postseason, and a BOX_SCORES document with every box score so far.
 */
import { PeriodKind, ProviderGameState, type SportStat } from '@poolmaster/contract';
import { shapeVersionOf, type DocumentOf } from '../documents';
import { dayInstant, type DocumentSource, type WrittenDocument } from './source';

export type HeadToHeadTeam = {
  /** The provider's id for the team: the same in every event. */
  readonly externalId: string;
  readonly name: string;
  readonly abbreviation?: string;
  readonly nationality?: string;
  /** The provider's own code for the team's conference, where the league has conferences. */
  readonly conferenceCode?: string;
};

/**
 * A team in an event's field as a game feed states it. A seated postseason's seeds come from its
 * seats (the set's seats.json, keyed through the seat routes), never from here. An event with no
 * seats (a Slam draw, whose pairings the draw makes) takes its seeds from the field as its feed
 * states them (#3722), where the published draw names them; the writer invents none.
 */
export type HeadToHeadFieldTeam = {
  readonly externalId: string;
  readonly ranking?: number;
  /** The team's seed in an event with no seats, as the published draw states it; left out for an unseeded team. */
  readonly seed?: number;
  /** No odds: no feed of ours sends them, so a test field has none until a root admin enters them (FIELD_ROW_ODDS_TO_WIN). */
};

/** How a played game ended, as the feed states it once it is final. */
export type HeadToHeadFinal = {
  readonly homeScore: number;
  readonly awayScore: number;
  /**
   * Each regular period's points, home and away, from period 1, where the description has them:
   * every regular period, summing to the final, as a feed states them.
   */
  readonly periods?: readonly { readonly home: number; readonly away: number }[];
  /** A game level after extra time and settled by a shoot-out: each team's shoot-out score, apart from the score. */
  readonly shootout?: { readonly home: number; readonly away: number };
};

/**
 * When a game starts, as precisely as its source states it: an instant, or only the day where no
 * time is published (a feed then states the start with precision DATE).
 */
export type GameStart = { readonly at: string } | { readonly day: string };

/** The instant a start counts from: its time, or the start of its day. */
const startInstant = (start: GameStart): string => ('at' in start ? start.at : dayInstant(start.day));
/** The start as the documents state it, with its precision. */
const statedStart = (start: GameStart) => ('at' in start ? { at: start.at, precision: 'DATE_TIME' as const } : { at: dayInstant(start.day), precision: 'DATE' as const });

export type HeadToHeadGame = {
  /** The provider's id for the game. */
  readonly externalId: string;
  /** 1 for a single game and a series' first; a series' games in the order they are played. */
  readonly gameNumber: number;
  readonly start: GameStart;
  /** The teams by their ids; null while they are still to come. */
  readonly homeTeam: string | null;
  readonly awayTeam: string | null;
  /** Left out for a game not played. */
  readonly final?: HeadToHeadFinal;
  /** A game called off and never played, as the feed states it once its start has passed: it has no final. */
  readonly cancelled?: true;
};

export type HeadToHeadMatch = {
  /** The key of the slot definition of the match's round, as the league's identity mappings name it. */
  readonly slotKey: string;
  /**
   * The match's round within its slot, from 1 in play order (#3653), stated only where the slot
   * plays more than one of the event's rounds, as a tennis draw's one slot plays seven.
   */
  readonly roundInPlace?: number;
  /** Game 1 first. */
  readonly games: readonly HeadToHeadGame[];
};

export type HeadToHeadEvent = {
  readonly externalId: string;
  readonly name: string;
  /** The slot definition keys of its rounds, first to last: one for a week, and one key named once per round for a slot that plays several. */
  readonly slotKeys: readonly string[];
  /** YYYY-MM-DD, the first and last day of play. */
  readonly startDay: string;
  readonly endDay: string;
  readonly venue?: string;
  readonly location?: string;
  readonly field: readonly HeadToHeadFieldTeam[];
  readonly matches: readonly HeadToHeadMatch[];
};

export type HeadToHeadRosterPlayer = {
  readonly externalId: string;
  readonly name: string;
  readonly teamExternalId: string | null;
  readonly positionCode: string | null;
};

/** One player's line in one game's box score. */
export type HeadToHeadBoxScoreLine = {
  readonly gameExternalId: string;
  readonly playerExternalId: string;
  readonly playerName: string | null;
  readonly teamExternalId: string | null;
  readonly stats: readonly { readonly stat: SportStat; readonly value: number }[];
};

export type HeadToHeadSeason = {
  readonly source: DocumentSource;
  readonly providerSeasonId: string;
  /** How long after its start a game's scores stand. */
  readonly gameMinutes: number;
  readonly teams: readonly HeadToHeadTeam[];
  readonly events: readonly HeadToHeadEvent[];
  readonly roster?: readonly HeadToHeadRosterPlayer[];
  readonly boxScores?: readonly HeadToHeadBoxScoreLine[];
  /**
   * Each week's poll as it was published before the week's games (#2165), by the slot key of the
   * week it is for, its teams by their ids; left out for a league whose feed sends no poll.
   */
  readonly weekPolls?: readonly HeadToHeadWeekPoll[];
};

/** One week's poll: its ranked teams, 1 the best, as the poll published them. */
export type HeadToHeadWeekPoll = {
  readonly slotKey: string;
  readonly ranks: readonly { readonly teamExternalId: string; readonly rank: number }[];
};

type Written = WrittenDocument<DocumentOf<'EVENTS' | 'FIELD' | 'SCORES' | 'ROSTER' | 'BOX_SCORES'>>;

/** Every document of the Season, in load order: by due moment, the Season's first. */
export function headToHeadDocuments(season: HeadToHeadSeason): Written[] {
  const events = [...season.events].sort((a, b) => a.startDay.localeCompare(b.startDay) || a.externalId.localeCompare(b.externalId));
  const seasonWide: Written[] = [
    { document: eventsDocument(season, events), dueAt: null },
    ...(season.roster === undefined || season.roster.length === 0 ? [] : [{ document: rosterDocument(season), dueAt: null }]),
  ];
  const perEvent = events.flatMap((event) => [...fieldDocuments(season, event), ...playedDocuments(season, event)]);
  // At one moment, the scores (and box scores) come before a field: a feed names a round's winners
  // only once the games deciding them are final (#3715). Otherwise stable, as listed above.
  const order = (written: Written) => (written.dueAt === null ? 0 : Date.parse(written.dueAt));
  const fieldLast = (written: Written) => (written.document.kind === 'FIELD' ? 1 : 0);
  return [...seasonWide, ...perEvent.map((written, index) => ({ written, index }))
    .sort((a, b) => order(a.written) - order(b.written) || fieldLast(a.written) - fieldLast(b.written) || a.index - b.index)
    .map(({ written }) => written)];
}

const gamesOf = (event: HeadToHeadEvent) => event.matches.flatMap((match) => match.games);
const hasTeams = (game: HeadToHeadGame) => game.homeTeam !== null && game.awayTeam !== null;
/** When a played game is over: its start plus the league's typical game, or the end of its day where only the day is known. */
const endOf = (season: HeadToHeadSeason, game: HeadToHeadGame) =>
  'at' in game.start ? new Date(Date.parse(game.start.at) + season.gameMinutes * 60_000).toISOString() : new Date(Date.parse(dayInstant(game.start.day)) + 86_400_000).toISOString();

function eventOf(event: HeadToHeadEvent) {
  const games = gamesOf(event);
  return {
    idKind: 'EVENT' as const,
    externalId: event.externalId,
    name: event.name,
    startDate: dayInstant(event.startDay),
    end: { at: dayInstant(event.endDay), precision: 'DATE' as const },
    rounds: event.slotKeys.length,
    ...(event.venue !== undefined && { venue: event.venue }),
    ...(event.location !== undefined && { location: event.location }),
    providerSlots: [...new Set(event.slotKeys)].map((slotKey) => {
      const starts = event.matches.filter((match) => match.slotKey === slotKey).flatMap((match) => match.games).map((game) => statedStart(game.start)).sort((a, b) => a.at.localeCompare(b.at));
      const first = starts.at(0) ?? { at: dayInstant(event.startDay), precision: 'DATE_TIME' as const };
      const last = starts.at(-1) ?? { at: dayInstant(event.endDay), precision: 'DATE_TIME' as const };
      return { place: { matchType: 'PROVIDER_CODE' as const, code: slotKey }, startsAt: first.at, startsAtPrecision: first.precision, endsAt: last.at, endsAtPrecision: last.precision };
    }),
    teams: [...new Set(games.flatMap((game) => [game.homeTeam, game.awayTeam]).filter((team): team is string => team !== null))].sort(),
  };
}

function eventsDocument(season: HeadToHeadSeason, events: readonly HeadToHeadEvent[]): DocumentOf<'EVENTS'> {
  return {
    kind: 'EVENTS',
    shapeVersion: shapeVersionOf('EVENTS'),
    ...season.source,
    providerSeasonId: season.providerSeasonId,
    events: events.map(eventOf),
    leagueParticipants: season.teams.map((team) => ({
      externalId: team.externalId,
      name: team.name,
      ...(team.abbreviation !== undefined && { abbreviation: team.abbreviation }),
      ...(team.nationality !== undefined && { nationality: team.nationality }),
      ...(team.conferenceCode !== undefined && { conference: { providerCode: team.conferenceCode } }),
    })),
    // A week's poll names its week by the place its games are in: the week's slot key.
    ...(season.weekPolls !== undefined && season.weekPolls.length > 0 && {
      weekPolls: season.weekPolls.map((poll) => ({ place: { matchType: 'PROVIDER_CODE' as const, code: poll.slotKey }, ranks: poll.ranks.map(({ teamExternalId, rank }) => ({ teamExternalId, rank })) })),
    }),
  };
}

function rosterDocument(season: HeadToHeadSeason): DocumentOf<'ROSTER'> {
  const teamName = new Map(season.teams.map((team) => [team.externalId, team.name]));
  return {
    kind: 'ROSTER',
    shapeVersion: shapeVersionOf('ROSTER'),
    ...season.source,
    providerSeasonId: season.providerSeasonId,
    players: (season.roster ?? []).map((player) => ({
      externalId: player.externalId,
      name: player.name,
      teamExternalId: player.teamExternalId,
      teamName: player.teamExternalId === null ? null : teamName.get(player.teamExternalId) ?? null,
      positionCode: player.positionCode,
    })),
  };
}

/**
 * The event's FIELD document at the start, and again at each moment a game's teams become known
 * (the end of the game that decides them): each states the field and every game known by then.
 */
function fieldDocuments(season: HeadToHeadSeason, event: HeadToHeadEvent): Written[] {
  const knownAt = new Map<string, string | null>();
  const decidedBy = (team: string, before: HeadToHeadGame) => gamesOf(event)
    .filter((game) => game.final !== undefined && Date.parse(startInstant(game.start)) < Date.parse(startInstant(before.start)) && (game.homeTeam === team || game.awayTeam === team))
    .map((game) => endOf(season, game)).sort().at(-1) ?? null;
  for (const match of event.matches) {
    const first = match.games[0];
    if (first === undefined || !hasTeams(first)) continue;
    const firstRound = match.slotKey === event.slotKeys[0];
    const at = firstRound ? null : [decidedBy(first.homeTeam ?? '', first), decidedBy(first.awayTeam ?? '', first)].filter((each): each is string => each !== null).sort().at(-1) ?? null;
    knownAt.set(first.externalId, at);
  }
  const moments = [...new Set(knownAt.values())].sort((a, b) => (a === null ? -1 : b === null ? 1 : a.localeCompare(b)));
  return moments.map((moment) => ({
    document: fieldDocument(season, event, (match) => {
      const at = knownAt.get(match.games[0]?.externalId ?? '');
      return at !== undefined && (at === null || (moment !== null && at <= moment));
    }),
    dueAt: moment,
  }));
}

function fieldDocument(season: HeadToHeadSeason, event: HeadToHeadEvent, listed: (match: HeadToHeadMatch) => boolean): DocumentOf<'FIELD'> {
  const teams = new Map(season.teams.map((team) => [team.externalId, team]));
  const teamOf = (externalId: string) => {
    const team = teams.get(externalId);
    if (team === undefined) throw new Error(`${event.name}: ${externalId} is in the field and not among the Season's teams`);
    return team;
  };
  return {
    kind: 'FIELD',
    shapeVersion: shapeVersionOf('FIELD'),
    ...season.source,
    eventReadId: event.externalId,
    event: {
      ...eventOf(event),
      participants: event.field.map((team) => ({
        externalId: team.externalId,
        name: teamOf(team.externalId).name,
        ...(teamOf(team.externalId).abbreviation !== undefined && { abbreviation: teamOf(team.externalId).abbreviation }),
        ...(team.ranking !== undefined && { ranking: team.ranking }),
        ...(team.seed !== undefined && { seed: team.seed }),
      })),
      games: event.matches.filter(listed).map((match) => {
        const [first] = match.games as [HeadToHeadGame, ...HeadToHeadGame[]];
        return {
          games: match.games.map((game) => ({
            providerGameId: game.externalId,
            gameNumber: game.gameNumber,
            ...(game.gameNumber > 1 && { startsAt: statedStart(game.start) }),
          })),
          slotPlace: { matchType: 'PROVIDER_CODE' as const, code: match.slotKey },
          ...(match.roundInPlace !== undefined && { roundInPlace: match.roundInPlace }),
          teams: { homeExternalId: first.homeTeam ?? '', awayExternalId: first.awayTeam ?? '' },
          scheduledAt: statedStart(first.start),
        };
      }),
    },
  };
}

/** At each moment one of the event's games ends: its scores so far, and its box scores so far where it has any. */
function playedDocuments(season: HeadToHeadSeason, event: HeadToHeadEvent): Written[] {
  // A game called off is stated from its start on, the way a feed states a game it will not play.
  const settledAt = (game: HeadToHeadGame) => (game.cancelled === true ? startInstant(game.start) : endOf(season, game));
  const played = gamesOf(event).filter((game) => (game.final !== undefined || game.cancelled === true) && hasTeams(game));
  const moments = [...new Set(played.map(settledAt))].sort();
  const boxScores = season.boxScores ?? [];
  return moments.flatMap((moment) => {
    const done = played.filter((game) => settledAt(game) <= moment);
    const doneIds = new Set(done.map((game) => game.externalId));
    const lines = boxScores.filter((line) => doneIds.has(line.gameExternalId));
    const endsNow = new Set(done.filter((game) => settledAt(game) === moment).map((game) => game.externalId));
    return [
      { document: scoresDocument(season.source, event, done), dueAt: moment },
      ...(lines.some((line) => endsNow.has(line.gameExternalId)) ? [{ document: boxScoresDocument(season.source, event, lines), dueAt: moment }] : []),
    ];
  });
}

function scoresDocument(source: DocumentSource, event: HeadToHeadEvent, games: readonly HeadToHeadGame[]): DocumentOf<'SCORES'> {
  return {
    kind: 'SCORES',
    shapeVersion: shapeVersionOf('SCORES'),
    ...source,
    eventReadId: event.externalId,
    scores: {
      category: 'GAME',
      games: games.map((game) => {
        const teams = { homeTeamExternalId: game.homeTeam ?? '', awayTeamExternalId: game.awayTeam ?? '', scheduledAt: startInstant(game.start) };
        if (game.cancelled === true) {
          return { providerGameId: game.externalId, ...(game.gameNumber > 1 && { gameNumber: game.gameNumber }), ...teams, state: ProviderGameState.CANCELLED, homeScore: null, awayScore: null };
        }
        const final = game.final as HeadToHeadFinal;
        return {
          providerGameId: game.externalId,
          ...(game.gameNumber > 1 && { gameNumber: game.gameNumber }),
          ...teams,
          state: ProviderGameState.FINAL,
          homeScore: final.homeScore,
          awayScore: final.awayScore,
          ...(final.shootout !== undefined && { homeShootoutScore: final.shootout.home, awayShootoutScore: final.shootout.away }),
          ...(final.periods !== undefined && {
            periodScores: final.periods.map((period, index) => ({ kind: PeriodKind.REGULAR, periodNumber: index + 1, home: period.home, away: period.away })),
          }),
        };
      }),
    },
  };
}

function boxScoresDocument(source: DocumentSource, event: HeadToHeadEvent, lines: readonly HeadToHeadBoxScoreLine[]): DocumentOf<'BOX_SCORES'> {
  return {
    kind: 'BOX_SCORES',
    shapeVersion: shapeVersionOf('BOX_SCORES'),
    ...source,
    eventReadId: event.externalId,
    lines: lines.map((line) => ({
      providerGameId: line.gameExternalId,
      playerExternalId: line.playerExternalId,
      playerName: line.playerName,
      teamExternalId: line.teamExternalId,
      stats: line.stats.map(({ stat, value }) => ({ stat, value })),
    })),
  };
}
