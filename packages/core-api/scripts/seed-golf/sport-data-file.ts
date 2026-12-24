/**
 * A test data file: what the "Load test data" workflow loads into a running PoolMaster (#1850).
 * Every file is test data: real events and fields reach the site through the provider sync
 * (docs/LIVE-SPORTS-DATA-SYNC.md), never through a file.
 *
 * The file carries its own scope in an envelope (sport, season, sport leagues, who competes in
 * them and how they are scored, which kinds of data it holds) ahead of the data. The participant
 * type and scoring family are the sport leagues' own (#2001): the loader checks them against
 * each league on the site, and makes a league it does not find with them. The loader checks the envelope and the data against it
 * before it reads the site, so a file whose data strays outside its scope writes nothing.
 * The filename is for people and is never parsed.
 *
 * Every sport in the registry loads a schedule and fields in the one event shape below: name,
 * dates, venue, location and rounds, plus par for a stroke-play sport (golf) and an optional
 * start time for a sport whose cutoff is a set moment (a race's post time). A test seed carries
 * results of the kind its sport is scored by: golf's made-up stroke rounds, a
 * played bracket's match results (entered after release round by round), or a race's real
 * finishing order (entered after release).
 *
 * A sport that plays a bracket (basketball) may also carry each event's bracket: its matches on
 * their two sides, and where each winner moves on to, as the next match and its side (#2184).
 * The file names each side by a player key from the event's field, and the loader turns that
 * into the field row. A play-in winner sits straight in the place it won.
 *
 * A test slate is the one file any sport in the registry may have: one sport league's players
 * and no events, loaded as the field of an event already on the site that the run names
 * (isTestSlate), for trying contests on an event before its real field is announced.
 *
 * A team sport's test seed may also carry box scores (BOX_SCORES, #2031): the individual players
 * a box score names (`rosterPlayers`, each on one of the league's teams) and each finished Game's
 * per-player stat lines, written after the Game's result through the test box score route, so a
 * Clutch Card on the test event has something to score.
 *
 * A player may carry the provider's feed id for it (`feedIds`): the loader binds it to the
 * player's participant, so the provider sync and the test data share one participant row and
 * never make a duplicate. A test event never carries one (#1850): it is a date-shifted copy of
 * last season, and a real event or game id would let the live-score poll write real results
 * onto it.
 */

import { z } from 'zod';
import { describeMatchPlace, getSportDefinition, isAtPlace, playsKnockoutRounds, type SlotKind, SportStat, LEAGUE_PLAY_BY_SCORING_FAMILY, MatchFormat, ProviderCode, HomeAway, MatchEnding, ParticipantType, PeriodKind, GameSideStatus, ScoringFamily, type Sport, SUPPORTED_SPORTS, URL_SEGMENT_PATTERN } from '@poolmaster/shared/domain';
import { findBracketProblems, formsNoBracket } from '../../src/modules/events/sport-event-bracket-service';
import { placesFormFinishingOrder } from '../../src/modules/scoring-families/finish-position/race-order';

/** The one envelope version this loader reads; any other is refused rather than misread. */
export const SPORT_DATA_SCHEMA_VERSION = 1;

/** What kinds of data a file holds, and so what a run of it may change. */
export const SportDataContent = {
  /** Events: name, dates, venue, location, rounds, par. */
  SCHEDULE: 'SCHEDULE',
  /** The sport league's players and their ranking in it. */
  PLAYERS: 'PLAYERS',
  /** Each event's field: who plays, their ranking and seed. */
  FIELDS: 'FIELDS',
  /** Each event's bracket: its matches, where each winner moves on to, and their times. */
  BRACKET: 'BRACKET',
  /** Made-up odds, tiers, prices and scores; test data only. */
  RESULTS: 'RESULTS',
  /**
   * Each finished Game's per-player stat lines, and the individual players they name; test data
   * only, loaded after RESULTS, since a Game takes its box score once its result is in.
   */
  BOX_SCORES: 'BOX_SCORES',
} as const;
export type SportDataContent = (typeof SportDataContent)[keyof typeof SportDataContent];

const IsoDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a YYYY-MM-DD date');

const PlayerSchema = z.object({
  /** The player's key within the file: how its field entries name it. */
  key: z.string().min(1),
  /**
   * The player's feed id at each provider, keyed by Provider code (`BALLDONTLIE`), as the
   * provider's own raw id (`17`, never `nfl-team-17`, #2040). The loader finds the participant by
   * it, or binds it to the one it finds or creates, so the sync fields that same participant
   * (#1850). Left out where no provider serves the league yet.
   */
  feedIds: z.partialRecord(z.enum(ProviderCode), z.string().min(1)).optional(),
  name: z.string().min(1),
  countryCode: z.string().length(2),
  /**
   * A team's conference code in its sport league (`AFC`, `SEC`), for a postseason whose seeds are
   * Season bracket seats (10h.2c.5): the loader sets the team's Season row in that conference, then
   * seats it by its field entry's seed in the seat of that seed whose group takes its conference.
   */
  conference: z.string().min(1).optional(),
  /** The player's ranking on the sport league, set when they join it. */
  ranking: z.number().int().positive(),
}).strict();

/**
 * An individual player of a team sport's league (BOX_SCORES), on one of the league's teams: what
 * a box score line names. The roster sync places a player with a feed id on the current Season's
 * roster, so a Clutch Card's pick list comes from the roster, never from this list.
 */
const RosterPlayerSchema = z.object({
  /** The player's key within the file: how box score lines name it. Unique among the players and the roster players. */
  key: z.string().min(1),
  /** As a player's `feedIds`: the loader finds or binds the participant by it. */
  feedIds: z.partialRecord(z.enum(ProviderCode), z.string().min(1)).optional(),
  name: z.string().min(1),
  /**
   * The player's birth country, where the file's sources state it. A ROSTER document carries none
   * (no player feed of ours sends it), so a player whose sources do not state it leaves it out (#3721).
   */
  countryCode: z.string().length(2).optional(),
  /** The `key` of the league's team (one of its `players`) the player played for in the file's games. */
  team: z.string().min(1),
  /**
   * The code of the league position the player plays (a SportLeaguePosition's code, such as QB).
   * The roster keeps only players of a position a field keeps, so a player with none is never on
   * the test roster (`testDataRoster`).
   */
  position: z.string().min(1).optional(),
}).strict();

/**
 * A league whose site has no roster sync of its own gets its roster and box scores from the test
 * data provider instead (#3225), so a Clutch Card can be offered and played on its test events:
 * the provider league the loader makes under that provider, with how its games run, as any
 * provider league states them.
 */
const TestDataRosterSchema = z.object({
  /** The provider league's code under the test data provider. */
  providerLeagueCode: z.string().min(1),
  /** Minutes after a game's last change before the sync takes it as quiet. */
  quietAfterMinutes: z.number().int().positive(),
  /** How long one game usually runs, in minutes. */
  typicalGameMinutes: z.number().int().positive(),
  /** Hours after a final in which a stat correction may still come. */
  statCorrectionHours: z.number().int().positive(),
}).strict();

const BoxScoreLineSchema = z.object({
  /** A `key` from the league's roster players; the line's team is that player's. */
  player: z.string().min(1),
  /** The player's total of each stat in the Game, by SportStat code; below zero where a stat can be (rushing yards). */
  stats: z.partialRecord(z.enum(SportStat), z.number().int()).refine((stats) => Object.keys(stats).length > 0, { error: 'name at least one stat' }),
}).strict();

const BoxScoreSchema = z.object({
  roundNumber: z.number().int().min(1),
  matchNumber: z.number().int().min(1),
  /** 1 for a single game; a series' games in the order they were played. */
  gameNumber: z.number().int().min(1),
  /** One per player with a stat in the Game; a player with no catch, carry or pass has none. */
  lines: z.array(BoxScoreLineSchema).min(1),
}).strict();

const FieldEntrySchema = z.object({
  /** A `key` from the same sport league's players. The field's order is its seed order. */
  player: z.string().min(1),
  ranking: z.number().int().positive().optional(),
  /**
   * The bracket seed, where it is not the entry's place in the field: 1-16 in each March
   * Madness region, 1-7 in each NFL conference. Left out, the seed is that place; null, the
   * entry is unseeded, as a tennis draw's players outside its 32 seeds are (#704).
   */
  seed: z.number().int().positive().nullable().optional(),
  /**
   * The code of the seed group whose seat the entry's seed is (REGION_1 for a March Madness
   * region), for a seated postseason whose groups are not conferences. Left out, the seat is the
   * one of the seed whose group is the team's conference, or a league-wide group.
   */
  seedGroup: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  /**
   * A play-in seat with no seed line of its own (the NCAA's First Four): the play-in slot's match
   * the entry starts in and its side, in place of `seed` and `seedGroup`. The team takes the seed
   * of the seat its match's winner is linked to (the event's `playInLinks`, or the league's own
   * links where the format fixes them), and none where that seat is unseeded (#3695).
   */
  playIn: z.object({ matchNumber: z.number().int().min(1), sideNumber: z.number().int().min(1).max(2) }).strict().optional(),
  /**
   * An unseeded seat (#3695): a place the format has on a main-round slot's match and side, which
   * each year's bracket gives a team with no seed (an NCAA soccer first-round team the committee
   * pairs), in place of `seed` and `seedGroup`. The team has no seed.
   */
  unseeded: z.object({ slotKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/), matchNumber: z.number().int().min(1), sideNumber: z.number().int().min(1).max(2) }).strict().optional(),
  /**
   * A seat whose group the Season sets (#3693): a seat the format fixes for a seed whose group
   * depends on the year (a Euro round-of-16 seat for one of the four best third-placed teams), by
   * its slot, match and side. The entry's `seed` and `seedGroup` are its seed and its group this
   * Season, which the seat takes with the team.
   */
  groupSetSeat: z.object({ slotKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/), matchNumber: z.number().int().min(1), sideNumber: z.number().int().min(1).max(2) }).strict().optional(),
  /**
   * Test data only (RESULTS): made-up odds to win, stored on the field row. A non-golf field
   * states them for every entry or for none (a set gathered from a feed, which sends no odds,
   * #3290); tiers and prices follow the field's order either way.
   */
  oddsToWin: z.number().positive().optional(),
  /** Strokes per round played. A withdrawal's last entry is the partial round. */
  rounds: z.array(z.number().int().positive()).optional(),
  /** MC: missed the cut after round 2. WD: withdrew during their last round. */
  finish: z.enum(['MC', 'WD']).optional(),
  /** Holes a withdrawn golfer finished in their last round. */
  withdrawnThru: z.number().int().min(1).max(17).optional(),
  /**
   * A race's result for this runner, entered after release as the admin's official finishing
   * order: a place for a finisher (a dead heat repeats it), none for any other status.
   */
  raceResult: z.object({
    status: z.enum(GameSideStatus),
    finishPosition: z.number().int().min(1).nullable(),
    /** Post position or grid slot. */
    startPosition: z.number().int().min(1).nullable().optional(),
  }).strict().optional(),
}).strict();

/** Both sides of a match, once each: checked here rather than as a fixed-length array, so clients read a plain list. */
const bothSides = <T extends z.ZodType<{ sideNumber: number }>>(side: T) => z.array(side)
  .refine((sides) => sides.length === 2 && new Set(sides.map((each) => each.sideNumber)).size === 2, { error: 'name side 1 and side 2 once each' });
const SideNumberSchema = z.number().int().min(1).max(2);

const MatchSchema = z.object({
  /** Unique within its round (#2161): the match's place in the round and its display order. */
  matchNumber: z.number().int().min(1),
  roundNumber: z.number().int().min(1),
  /**
   * Side 1 and side 2 (#2184): each a player key from the event's field, or null where an earlier
   * match's winner fills the side, and where the side plays game 1 (NONE for both at a neutral
   * site). A synced game has its away team on side 1 and its home team on side 2.
   */
  sides: bothSides(z.object({
    sideNumber: SideNumberSchema,
    player: z.string().min(1).nullable(),
    homeAway: z.enum(HomeAway),
  }).strict()),
  isNeutralSite: z.boolean(),
  /** Tip-off or kickoff, with its UTC offset, once it is announced. A time left out keeps the site's. */
  scheduledAt: z.iso.datetime({ offset: true }).optional(),
  /**
   * The day a match is played, where its source publishes the day but no time (#3290): a match
   * states its start as `scheduledAt` or as `scheduledOn`, never both. The old loader takes it as
   * no time, as before; a document states it as a start of precision DATE.
   */
  scheduledOn: z.iso.date().optional(),
  /**
   * Where the winner moves on to, as the next match and its side; null for the final. In a
   * reseeded slot, also null for each match of a round whose winners are placed by seed (the
   * NFL's Wild Card games).
   */
  advancesTo: z.object({ roundNumber: z.number().int().min(1), matchNumber: z.number().int().min(1), sideNumber: SideNumberSchema }).strict().nullable(),
  /**
   * The code of the seed group of the event's competition the match is played inside (AFC,
   * REGION_1, TOP_QUARTER: its region, conference or draw quarter); left out for none.
   */
  seedGroup: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  /**
   * Test data only (RESULTS): the match's result, entered after release in round order.
   * `winnerSideNumber` is the side as the match stands when its result goes in: in a reseeded
   * round, the side the server's reseed placed the team on, or null for a game of a week left
   * level (#787), which a week allows and a bracket match never does. Each side's `shootoutScore`
   * is a level knockout match's shoot-out (#791), in a sport that holds them, apart from the
   * score after extra time; left out for a match settled in play. `ending` says how a match that
   * stopped early ended (#704; left out is played to its end): a walkover's scores are null.
   */
  result: z.object({
    winnerSideNumber: SideNumberSchema.nullable(),
    sides: bothSides(z.object({
      sideNumber: SideNumberSchema,
      score: z.number().int().min(0).nullable(),
      shootoutScore: z.number().int().min(0).optional(),
    }).strict()),
    ending: z.enum(MatchEnding).optional(),
  }).strict().optional(),
  /**
   * Test data only (RESULTS), for a sport with periods (#772): each side's score at the end of
   * each period but the last, as the scoreboard showed it, entered before the match's result.
   * The last period's score is the result's.
   */
  periodScores: z.array(z.object({
    periodNumber: z.number().int().min(1),
    sides: bothSides(z.object({ sideNumber: SideNumberSchema, score: z.number().int().min(0) }).strict()),
  }).strict()).optional(),
  /**
   * Test data only (RESULTS): the game was postponed out of its week (a Premier League match moved
   * for a cup tie), so it is cancelled after release, as an admin cancels it, and carries no
   * result. It stays in the file because the week's field still holds both its teams, and the
   * release refuses a field member in no game. Only a week's game can be: a bracket cannot lose one.
   */
  cancelled: z.literal(true).optional(),
  /**
   * Test data only (RESULTS), for a best-of series or a two-legged tie (#2031, 27.2b): each Game of
   * the match as played, from Game 1 in order, with its start and each side's score and home or
   * away (NONE at a neutral site). Entered with the match's result, Game by Game, through the test
   * series Game route; the result stays the series' own, as the file gives it. Game 1 starts at the
   * match's `scheduledAt`. Left out for a single game, whose result is its Game 1's. A drawn game
   * of a series settled by a shoot-out (MLS round one, #3703) gives each side's `shootoutScore`.
   */
  games: z.array(z.object({
    gameNumber: z.number().int().min(1),
    scheduledAt: z.iso.datetime({ offset: true }),
    sides: bothSides(z.object({ sideNumber: SideNumberSchema, score: z.number().int().min(0), shootoutScore: z.number().int().min(0).optional(), homeAway: z.enum(HomeAway) }).strict()),
  }).strict()).optional(),
}).strict().refine((match) => match.scheduledAt === undefined || match.scheduledOn === undefined, { error: 'state the start as scheduledAt or scheduledOn, not both' });

const EventSchema = z.object({
  /** Unique in the file; a test event's test slot is labelled with it, so 64 characters at most. */
  key: z.string().min(1).max(64),
  /**
   * The key of the league's slot definition the event plays (#2004): the loader makes a test
   * event on a test slot of it. An event the league has no definition for is not loaded.
   */
  slotKey: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  /**
   * A bracket's slot definition keys, one per round, first to final (#2006): the loader makes the
   * event on a test slot of each, and plays its round n in the nth. In place of `slotKey`, and as
   * many as the event has rounds.
   */
  roundSlotKeys: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).min(2).optional(),
  /**
   * The Season's names of the competition's seed groups that take one each Season (10h.2f), by
   * group code: a March Madness region placed in its quarter by who it meets in the national
   * semifinals ({ "REGION_1": "South" }). The loader sets them through the Season seed group
   * names route, as a root admin keys them in.
   */
  seedGroupNames: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string().min(1).max(100)).optional(),
  /**
   * Where each play-in match's winner goes this Season (10h.2f.2): the main-round seat of a seed in
   * a seed group, which holds no team of its own. The loader sets them through the Season play-in
   * links route, as a root admin keys them in. One per play-in match its field entries start in.
   * Left out where the league's format fixes where each winner goes (the NCAA women's hockey first
   * round, #3695): the play-in slot's definition links them, every Season copies the links, and the
   * loader refuses a play-in match its Season links nowhere.
   */
  playInLinks: z.array(z.object({
    matchNumber: z.number().int().min(1),
    toSeedGroup: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
    toSeed: z.number().int().positive(),
  }).strict()).optional(),
  name: z.string().min(1),
  /** The event's real dates. A test seed moves them forward (shiftedEventDates). */
  startDate: IsoDaySchema,
  endDate: IsoDaySchema,
  /**
   * The exact start, with its UTC offset, when it is known: a race's post time. It is the
   * entry cutoff, so a file gives it once the track or organiser announces it. Without it the
   * event starts at noon UTC on its start date.
   */
  startsAt: z.iso.datetime({ offset: true }).optional(),
  venue: z.string().min(1).nullable(),
  location: z.string().min(1).nullable(),
  /** Seven at most: a tennis Grand Slam's 128-player draw (#704). */
  rounds: z.number().int().min(1).max(7),
  /** Par per round: a stroke-play sport's only, null for every other. */
  roundsPar: z.number().int().min(60).max(80).nullable(),
  /** Test data only: whether the made-up winner is the public one. */
  winner: z.enum(['public', 'generated']).optional(),
  field: z.array(FieldEntrySchema),
  /** A bracket sport's only: the event's bracket, every match of it. */
  matches: z.array(MatchSchema).optional(),
  /** Test data only (BOX_SCORES): each finished Game's box score, by its match and game number. */
  boxScores: z.array(BoxScoreSchema).optional(),
}).strict();

const SportLeagueSchema = z.object({
  name: z.string().min(1),
  /**
   * The league's stored URL segment (#2042): the loader finds the league by it when given, and a
   * league not on the site yet is created with it, so a file that adds a league must name one.
   */
  urlSegment: z.string().regex(URL_SEGMENT_PATTERN).optional(),
  players: z.array(PlayerSchema),
  /** Test data only (BOX_SCORES): the individual players the events' box scores name. */
  rosterPlayers: z.array(RosterPlayerSchema).optional(),
  /** Test data only (BOX_SCORES): the test data provider's league, for a site with no roster sync of the league's own. */
  testDataRoster: TestDataRosterSchema.optional(),
  events: z.array(EventSchema),
}).strict();

const SportDataFileSchema = z.object({
  schemaVersion: z.number().int(),
  scope: z.object({
    sport: z.string(),
    season: z.number().int().min(2000).max(2100),
    sportLeagues: z.array(z.string().min(1)).min(1),
    participantType: z.enum(ParticipantType),
    scoringFamily: z.enum(ScoringFamily),
    contents: z.array(z.enum(SportDataContent)).min(1),
  }).strict(),
  /** Every file is test data (#1850): its made-up parts load only into a local or QA site. */
  testData: z.literal(true),
  provenance: z.object({
    gatheredAt: IsoDaySchema,
    gatheredBy: z.string().min(1),
    sources: z.array(z.object({ name: z.string().min(1), url: z.string().min(1) }).strict()).min(1),
  }).strict(),
  sportLeagues: z.array(SportLeagueSchema).min(1),
}).strict();

type ParsedSportDataFile = z.infer<typeof SportDataFileSchema>;

export type SportDataPlayer = z.infer<typeof PlayerSchema>;
export type SportDataRosterPlayer = z.infer<typeof RosterPlayerSchema>;
export type SportDataBoxScore = z.infer<typeof BoxScoreSchema>;
export type SportDataFieldEntry = z.infer<typeof FieldEntrySchema>;
export type SportDataMatch = z.infer<typeof MatchSchema>;
export type SportDataEvent = z.infer<typeof EventSchema>;
export type SportDataLeague = z.infer<typeof SportLeagueSchema>;
export type SportDataFile = Omit<ParsedSportDataFile, 'scope'> & {
  scope: Omit<ParsedSportDataFile['scope'], 'sport'> & { sport: Sport };
};

/** A file that cannot be loaded, with every reason found, so one fix round covers them all. */
export class SportDataFileError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`The sport data file cannot be loaded:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    this.name = 'SportDataFileError';
  }
}

const GOLF_ONLY_FIELD_KEYS = ['rounds', 'finish', 'withdrawnThru'] as const;

const TEST_SLATE_CONTENTS: readonly SportDataContent[] = [SportDataContent.PLAYERS, SportDataContent.FIELDS];

/**
 * What every test seed holds. A golf seed's results are made-up stroke rounds; a bracket sport's
 * seed adds BRACKET, and its results are each match's; a race's results are its finishing order.
 */
export const TEST_SEED_CONTENTS: readonly SportDataContent[] = [
  SportDataContent.SCHEDULE,
  SportDataContent.PLAYERS,
  SportDataContent.FIELDS,
  SportDataContent.RESULTS,
];

/**
 * What every event a test seed creates is named with: "Test- Super Bowl LX". Test events then
 * stand apart from the real ones the provider sync creates on a site holding both, and the
 * loader never matches one with the other (#1524).
 */
export const TEST_EVENT_NAME_PREFIX = 'Test- ';

/** Whether a stored or file event's name marks it as a test seed's. */
/**
 * Each side's own points in each period the file gives (#3284): its scores at the end of each
 * period taken apart, what a root admin's side's line sends for that side's Game 1. The last
 * period, which the file leaves to the result, is not among them.
 */
export function sidePeriodLines(match: SportDataMatch): { sideNumber: number; periodScores: { kind: typeof PeriodKind.REGULAR; periodNumber: number; score: number }[] }[] {
  const ends = match.periodScores ?? [];
  if (ends.length === 0) return [];
  return match.sides.map(({ sideNumber }) => ({
    sideNumber,
    periodScores: ends.map((end, index) => {
      const at = (each: typeof end | undefined) => each?.sides.find((side) => side.sideNumber === sideNumber)?.score ?? 0;
      return { kind: PeriodKind.REGULAR, periodNumber: end.periodNumber, score: at(end) - (index === 0 ? 0 : at(ends[index - 1])) };
    }),
  }));
}

export function isTestEventName(name: string): boolean {
  return name.startsWith(TEST_EVENT_NAME_PREFIX);
}

/**
 * A test slate: test data that holds only PLAYERS and FIELDS. Its one sport league's players,
 * in file order, become the field of the event a run names (`--event`).
 */
export function isTestSlate(file: { scope: { contents: readonly SportDataContent[] } }): boolean {
  return file.scope.contents.length === TEST_SLATE_CONTENTS.length
    && TEST_SLATE_CONTENTS.every((content) => file.scope.contents.includes(content));
}

function isSport(value: string): value is Sport {
  return (SUPPORTED_SPORTS as readonly string[]).includes(value);
}

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return [...repeated];
}

/**
 * The bracket's shape problems, by the same check the bracket endpoint applies, with each side
 * named by a player key; empty when the event's field is the file's to say. `nonKnockoutRounds`
 * are the rounds whose slot plays no knockout round (a group matchday), as the endpoint reads them.
 */
function bracketProblems(event: SportDataEvent, matches: readonly SportDataMatch[], nonKnockoutRounds: ReadonlySet<number>): string[] {
  return findBracketProblems(
    matches.map((match) => ({
      matchNumber: match.matchNumber,
      roundNumber: match.roundNumber,
      sides: match.sides.map(({ sideNumber, player, homeAway }) => ({ sideNumber, sportEventParticipantId: player, homeAway })),
      isNeutralSite: match.isNeutralSite,
      scheduledDate: null,
      advancesTo: match.advancesTo,
    })),
    {
      roundNumbers: new Set(Array.from({ length: event.rounds }, (_, index) => index + 1)),
      fieldIds: new Set(event.field.map((entry) => entry.player)),
      // The final and a reseed are the event's slots' (#2006), which the file does not carry: the
      // bracket load checks them.
      finalRoundNumbers: null,
      nonKnockoutRounds,
    },
  );
}

/**
 * The play-in seats' problems: an entry on a play-in seat has no seed line; each play-in match
 * seats two teams, on sides 1 and 2, and, where the event states its links, links its winner to
 * one main-round seat that no field entry holds; and each link is for a play-in match the field
 * seats. An event that states no links leaves them to the league's definition (#3695).
 */
function playInProblems(event: Pick<SportDataEvent, 'field' | 'playInLinks'>): string[] {
  const problems: string[] = [];
  const seated = event.field.flatMap((entry) => (entry.playIn === undefined ? [] : [{ player: entry.player, ...entry.playIn, lined: entry.seed !== undefined || entry.seedGroup !== undefined }]));
  for (const entry of seated.filter((each) => each.lined)) problems.push(`${entry.player} starts in play-in match ${String(entry.matchNumber)}, so it has no seed or seedGroup of its own`);
  const links = event.playInLinks ?? [];
  const matchNumbers = [...new Set(seated.map((entry) => entry.matchNumber))].sort((left, right) => left - right);
  for (const matchNumber of matchNumbers) {
    const sides = seated.filter((entry) => entry.matchNumber === matchNumber).map((entry) => entry.sideNumber).sort((left, right) => left - right);
    if (!(sides.length === 2 && sides.includes(1) && sides.includes(2))) problems.push(`play-in match ${String(matchNumber)} seats ${String(sides.length)} teams on sides ${sides.join(', ') || 'none'}, not one on each of sides 1 and 2`);
    const targets = links.filter((link) => link.matchNumber === matchNumber);
    if (event.playInLinks !== undefined && targets.length !== 1) problems.push(`play-in match ${String(matchNumber)} has ${String(targets.length)} winner links, not one`);
  }
  for (const link of links) {
    if (!matchNumbers.includes(link.matchNumber)) problems.push(`a play-in link is for match ${String(link.matchNumber)}, which no field entry starts in`);
  }
  for (const key of duplicates(links.map((link) => `${link.toSeedGroup} ${String(link.toSeed)}`))) problems.push(`two play-in winners go to the seat of ${key}`);
  for (const link of links) {
    const holder = event.field.find((entry) => entry.seedGroup === link.toSeedGroup && entry.seed === link.toSeed);
    if (holder !== undefined) problems.push(`play-in match ${String(link.matchNumber)}'s winner goes to the seat of ${link.toSeedGroup} ${String(link.toSeed)}, which ${holder.player} holds`);
  }
  return problems;
}

/** How a test seed's results are carried, by what the sport is scored on. */
const SeedResults = {
  /** Golf: made-up strokes per round on each field entry. */
  STROKE_ROUNDS: 'STROKE_ROUNDS',
  /** A bracket: each match's result. */
  MATCH_RESULTS: 'MATCH_RESULTS',
  /** A race: each field entry's raceResult. */
  FINISHING_ORDER: 'FINISHING_ORDER',
} as const;
type SeedResults = (typeof SeedResults)[keyof typeof SeedResults];

const SEED_RESULTS: Readonly<Record<ScoringFamily, SeedResults>> = {
  [ScoringFamily.STROKE_PLAY]: SeedResults.STROKE_ROUNDS,
  [ScoringFamily.HEAD_TO_HEAD]: SeedResults.MATCH_RESULTS,
  [ScoringFamily.FINISH_POSITION]: SeedResults.FINISHING_ORDER,
};

function checkLeague(league: SportDataLeague, file: ParsedSportDataFile, hasPar: boolean, playsBracket: boolean, results: SeedResults, problems: string[]): void {
  const contents = new Set(file.scope.contents);
  const rosterPlayers = league.rosterPlayers ?? [];
  for (const key of duplicates([...league.players, ...rosterPlayers].map((player) => player.key))) {
    problems.push(`${league.name}: player key ${key} appears more than once.`);
  }
  // One feed id is one participant of its kind to the sync: two players carrying it would be
  // merged into one. A team and a roster player are two kinds, and a provider numbers each kind
  // on its own, so the same id on a team and on a roster player is two participants.
  const feedIdsOf = (players: ReadonlyArray<{ feedIds?: Partial<Record<string, string>> }>) => players.flatMap((player) => Object.entries(player.feedIds ?? {}).map(([provider, externalId]) => `${provider} ${String(externalId)}`));
  for (const id of [...duplicates(feedIdsOf(league.players)), ...duplicates(feedIdsOf(rosterPlayers))]) {
    problems.push(`${league.name}: feed id ${id} is on more than one player.`);
  }
  for (const name of duplicates(league.events.map((event) => event.name.toLowerCase()))) {
    problems.push(`${league.name}: event ${name} appears more than once.`);
  }
  const playerKeys = new Set(league.players.map((player) => player.key));
  if (rosterPlayers.length > 0 && !contents.has(SportDataContent.BOX_SCORES)) {
    problems.push(`${league.name}: has roster players, but the scope's contents leave out BOX_SCORES.`);
  }
  for (const player of rosterPlayers) {
    if (!playerKeys.has(player.team)) problems.push(`${league.name}: roster player ${player.key}'s team ${player.team} is not in ${league.name}'s players.`);
  }
  if (league.testDataRoster !== undefined) {
    const unplaced = rosterPlayers.filter((player) => player.position === undefined).map((player) => player.key);
    if (rosterPlayers.length === 0) problems.push(`${league.name}: has a test data roster, but no roster players.`);
    if (unplaced.length > 0) problems.push(`${league.name}: has a test data roster, but roster players ${unplaced.join(', ')} have no position.`);
  }
  for (const event of league.events) {
    const where = `${league.name}, ${event.name}`;
    if (event.roundSlotKeys !== undefined && event.slotKey !== undefined) {
      problems.push(`${where}: names both a slotKey and roundSlotKeys; a bracket over several slots names only its rounds' keys.`);
    }
    if (event.roundSlotKeys !== undefined && event.roundSlotKeys.length !== event.rounds) {
      problems.push(`${where}: names ${event.roundSlotKeys.length} round slot keys for ${event.rounds} rounds.`);
    }
    if (Number(event.startDate.slice(0, 4)) !== file.scope.season) {
      problems.push(`${where}: starts ${event.startDate}, outside the ${file.scope.season} season.`);
    }
    if (event.endDate < event.startDate) problems.push(`${where}: ends ${event.endDate}, before it starts.`);
    if (event.startsAt !== undefined && event.startsAt.slice(0, 10) !== event.startDate) {
      problems.push(`${where}: startsAt ${event.startsAt} is not on its start date ${event.startDate}.`);
    }
    if (!hasPar && event.roundsPar !== null) problems.push(`${where}: has a par, which only a stroke-play sport has.`);
    if (event.field.length > 0 && !contents.has(SportDataContent.FIELDS)) {
      problems.push(`${where}: has a field, but the scope's contents leave out FIELDS.`);
    }
    for (const key of duplicates(event.field.map((entry) => entry.player))) {
      problems.push(`${where}: ${key} is in the field more than once.`);
    }
    const matches = event.matches ?? [];
    if (matches.length > 0) {
      if (!playsBracket) problems.push(`${where}: has a bracket, which only a sport played as a bracket has.`);
      else if (!contents.has(SportDataContent.BRACKET)) problems.push(`${where}: has a bracket, but the scope's contents leave out BRACKET.`);
    }
    if (!playsBracket && event.field.some((entry) => entry.seed !== undefined)) {
      problems.push(`${where}: marks a seed, which only a sport played as a bracket has.`);
    }
    for (const problem of playInProblems(event)) problems.push(`${where}: ${problem}.`);
    for (const entry of event.field.filter((each) => each.unseeded !== undefined && (each.seed != null || each.seedGroup !== undefined || each.playIn !== undefined))) {
      problems.push(`${where}: ${entry.player} holds an unseeded place, so it has no seed, seedGroup or playIn of its own.`);
    }
    for (const entry of event.field.filter((each) => each.groupSetSeat !== undefined && (each.seed == null || each.seedGroup === undefined || each.playIn !== undefined || each.unseeded !== undefined))) {
      problems.push(`${where}: ${entry.player} holds a seat whose group the Season sets, so it states its seed and seedGroup, and no playIn or unseeded place.`);
    }
    for (const entry of event.field) {
      if (!playerKeys.has(entry.player)) problems.push(`${where}: ${entry.player} is not in ${league.name}'s players.`);
      if (results === SeedResults.STROKE_ROUNDS) {
        if (entry.oddsToWin === undefined || entry.rounds === undefined) {
          problems.push(`${where}: ${entry.player} needs oddsToWin and rounds in test data.`);
        }
        if (entry.raceResult !== undefined) problems.push(`${where}: ${entry.player} carries raceResult, which only a race's test seed has.`);
      } else {
        if (entry.oddsToWin === undefined && event.field.some((other) => other.oddsToWin !== undefined)) {
          problems.push(`${where}: ${entry.player} needs oddsToWin in test data, as the rest of its field has them.`);
        }
        const golfOnly = GOLF_ONLY_FIELD_KEYS.filter((key) => entry[key] !== undefined);
        if (golfOnly.length > 0) problems.push(`${where}: ${entry.player} carries ${golfOnly.join(', ')}, which only a golf test seed has.`);
        if (results === SeedResults.FINISHING_ORDER && entry.raceResult === undefined) problems.push(`${where}: ${entry.player} needs raceResult in test data.`);
        if (results !== SeedResults.FINISHING_ORDER && entry.raceResult !== undefined) problems.push(`${where}: ${entry.player} carries raceResult, which only a race's test seed has.`);
        const result = entry.raceResult;
        if (result !== undefined && (result.status === GameSideStatus.FINISHED) !== (result.finishPosition !== null)) {
          problems.push(`${where}: ${entry.player} has a finishing place only if it finished, and needs one if it did.`);
        }
      }
    }
    if (results === SeedResults.STROKE_ROUNDS && event.roundsPar === null) problems.push(`${where}: needs roundsPar in test data, to score its rounds.`);
    if (results === SeedResults.FINISHING_ORDER) {
      const places = event.field.flatMap((entry) => {
        const place = entry.raceResult?.finishPosition;
        return place === undefined || place === null ? [] : [place];
      });
      if (!placesFormFinishingOrder(places)) problems.push(`${where}: the finishing places do not run 1, 2, 3 ... (a dead heat repeats a place and skips the next).`);
    }
    for (const problem of cancelledGameProblems(matches)) problems.push(`${where}: ${problem}.`);
    for (const key of unplacedFieldMembers(event, matches)) {
      problems.push(`${where}: ${key} is in the field but in no match, and the release refuses a field member left out of the games.`);
    }
    for (const problem of periodScoreProblems(matches)) problems.push(`${where}: ${problem}.`);
    for (const problem of seriesGameProblems(matches)) problems.push(`${where}: ${problem}.`);
    if ((event.boxScores ?? []).length > 0 && !contents.has(SportDataContent.BOX_SCORES)) {
      problems.push(`${where}: has box scores, but the scope's contents leave out BOX_SCORES.`);
    }
    for (const problem of boxScoreProblems(event, matches, rosterPlayers)) problems.push(`${where}: ${problem}.`);
  }
}

/**
 * What is wrong with the event's box scores, before any write: one for a match the event does not
 * have or that has no result, the same Game twice, a player twice in one Game, a line naming no
 * roster player, or a line whose player's team plays neither side of a match whose sides the file
 * names (a side an earlier round fills is checked against the site's Game as the box score loads).
 */
export function boxScoreProblems(event: Pick<SportDataEvent, 'boxScores'>, matches: readonly SportDataMatch[], rosterPlayers: readonly SportDataRosterPlayer[]): string[] {
  const boxScores = event.boxScores ?? [];
  const teamOf = new Map(rosterPlayers.map((player) => [player.key, player.team]));
  const problems: string[] = [];
  for (const place of duplicates(boxScores.map((box) => `${describeMatchPlace(box)}, game ${box.gameNumber}`))) {
    problems.push(`${place} has more than one box score`);
  }
  for (const box of boxScores) {
    const where = `the box score of ${describeMatchPlace(box)}, game ${box.gameNumber}`;
    const match = matches.find((candidate) => isAtPlace(candidate, box));
    if (match === undefined) {
      problems.push(`${where} is for a match the event does not have`);
      continue;
    }
    if (match.result === undefined) problems.push(`${where} is for a match with no result, and a Game takes its box score after its result`);
    for (const key of duplicates(box.lines.map((line) => line.player))) problems.push(`${where} names ${key} more than once`);
    const sides = match.sides.map((side) => side.player);
    const sidesNamed = sides.every((side) => side !== null);
    for (const line of box.lines) {
      const team = teamOf.get(line.player);
      if (team === undefined) problems.push(`${where} names ${line.player}, who is not one of the league's roster players`);
      else if (sidesNamed && !sides.includes(team)) problems.push(`${where} names ${line.player}, whose team ${team} plays neither side of the match`);
    }
  }
  return problems;
}


/**
 * What is wrong with the cancelled games: one with a result or period scores, or one in a
 * bracket, which the server refuses to cancel (`enterGameStatus`).
 */
function cancelledGameProblems(matches: readonly SportDataMatch[]): string[] {
  const cancelled = matches.filter((match) => match.cancelled === true);
  if (cancelled.length === 0) return [];
  const isWeek = formsNoBracket(matches, (match) => match.advancesTo !== null);
  return cancelled.flatMap((match) => {
    if (!isWeek) return [`${describeMatchPlace(match)} is cancelled, but only a week's game can be: a bracket cannot lose a game`];
    if (match.result !== undefined || match.periodScores !== undefined) return [`${describeMatchPlace(match)} is cancelled, so it has no result and no period scores`];
    return [];
  });
}

/**
 * The field members a loaded bracket or week names in no match, which the release refuses
 * (`releaseBlockers`): a team on a bye is named on its later match, and a week's field is the
 * teams that play it, a postponed game kept as cancelled. Empty for an event with no matches.
 */
function unplacedFieldMembers(event: SportDataEvent, matches: readonly SportDataMatch[]): string[] {
  if (matches.length === 0) return [];
  const named = new Set(matches.flatMap((match) => match.sides.map((side) => side.player)));
  return event.field.filter((entry) => !named.has(entry.player)).map((entry) => entry.player);
}

/**
 * What is wrong with the matches left level (#787): only a week's game (an event of one round
 * whose games form no bracket) or a group matchday's (a round in `nonKnockoutRounds`, #2241),
 * played to its end at level scores with no shoot-out, has no winner.
 */
function tieProblems(event: SportDataEvent, matches: readonly SportDataMatch[], nonKnockoutRounds: ReadonlySet<number>): string[] {
  return matches.flatMap((match) => {
    const result = match.result;
    if (result?.winnerSideNumber !== null) return [];
    const roundOfGames = event.rounds === 1 || nonKnockoutRounds.has(match.roundNumber);
    if (!roundOfGames || match.advancesTo !== null) return [`${describeMatchPlace(match)} has no winner, but a bracket match always has one`];
    const scores = result.sides.map((side) => side.score);
    const level = scores.every((score) => score !== null && score === scores[0]);
    const shootout = result.sides.some((side) => side.shootoutScore !== undefined);
    if (!level || shootout || result.ending !== undefined) return [`${describeMatchPlace(match)} has no winner, so it needs level scores, played to its end with no shoot-out`];
    return [];
  });
}

/**
 * The problems with a parsed file's matches that hang on its rounds' slot kinds (#2562): the
 * bracket's shape, by the same check the bracket endpoint applies, and the games left level. A round
 * whose slot plays no knockout round (`playsKnockoutRounds`: a tournament's group matchday) names
 * each team once of its own and may end level; whether it does is its slot definition's kind, which
 * the file names only by key, so the caller says it: the loader reads each league's definitions
 * before it writes anything. A key `slotKindOf` does not know is read as a knockout round, so with
 * no kinds a group round is refused. Every problem is phrased as `parseSportDataFile`'s.
 */
export function roundKindProblems(file: SportDataFile, slotKindOf: (sportLeague: string, slotKey: string) => SlotKind | undefined): string[] {
  const contents = new Set(file.scope.contents);
  return file.sportLeagues.flatMap((league) => league.events.flatMap((event) => {
    const where = `${league.name}, ${event.name}`;
    // One slot plays every round of a one-slot event (a tennis draw), so each round reads its kind.
    const { slotKey } = event;
    const slotKeys = event.roundSlotKeys ?? (slotKey === undefined ? [] : Array.from({ length: event.rounds }, () => slotKey));
    const nonKnockoutRounds = new Set(slotKeys.flatMap((slotKey, index) => {
      const kind = slotKindOf(league.name, slotKey);
      return kind !== undefined && !playsKnockoutRounds(kind) ? [index + 1] : [];
    }));
    const matches = event.matches ?? [];
    return [
      ...(matches.length > 0 && contents.has(SportDataContent.BRACKET) ? bracketProblems(event, matches, nonKnockoutRounds).map((problem) => `${where}: bracket: ${problem}.`) : []),
      ...tieProblems(event, matches, nonKnockoutRounds).map((problem) => `${where}: ${problem}.`),
    ];
  }));
}

/**
 * What is wrong with the matches' period scores: no result, or a period twice or out of order.
 * Whether the game's slot keeps a score by period, and how many it has, is the server's to check
 * as the scores go in: a game's periods are its slot's (#2047).
 */
function periodScoreProblems(matches: readonly SportDataMatch[]): string[] {
  return matches.flatMap((match) => {
    const scores = match.periodScores ?? [];
    if (scores.length === 0) return [];
    const problems: string[] = [];
    if (match.result === undefined) problems.push(`${describeMatchPlace(match)} carries period scores but no result, and they are entered with its result`);
    if (scores.some((score, index) => index > 0 && score.periodNumber <= scores[index - 1].periodNumber)) {
      problems.push(`${describeMatchPlace(match)}'s period scores are not in period order, once each`);
    }
    return problems;
  });
}

/**
 * What is wrong with the matches' series Games: no result to enter them with, Games not numbered
 * 1, 2, 3 in order, Game 1 not at the match's start, or a Game starting before the one before it.
 * Whether the match's slot is a series, and how long, is the server's to check as they go in.
 */
function seriesGameProblems(matches: readonly SportDataMatch[]): string[] {
  return matches.flatMap((match) => {
    const games = match.games ?? [];
    if (games.length === 0) return [];
    const problems: string[] = [];
    if (match.result === undefined) problems.push(`${describeMatchPlace(match)} carries its Games but no result, and they are entered with its result`);
    if (games.some((game, index) => game.gameNumber !== index + 1)) problems.push(`${describeMatchPlace(match)}'s Games are not numbered 1, 2, 3 in order`);
    const gameOne = games.find((game) => game.gameNumber === 1);
    if (gameOne !== undefined && (match.scheduledAt === undefined || Date.parse(gameOne.scheduledAt) !== Date.parse(match.scheduledAt))) {
      problems.push(`${describeMatchPlace(match)}'s Game 1 does not start at the match's scheduledAt`);
    }
    if (games.some((game, index) => index > 0 && Date.parse(game.scheduledAt) <= Date.parse(games[index - 1].scheduledAt))) {
      problems.push(`${describeMatchPlace(match)}'s Games do not start one after another`);
    }
    return problems;
  });
}

/**
 * Reads a parsed JSON file as sport data, or throws SportDataFileError listing every problem:
 * an unknown schema version, a sport outside the registry, a file that is not test data, or
 * data outside the envelope's scope.
 */
export function parseSportDataFile(json: unknown): SportDataFile {
  const version = (json as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (version !== SPORT_DATA_SCHEMA_VERSION) {
    throw new SportDataFileError([`schemaVersion is ${JSON.stringify(version)}; this loader reads version ${SPORT_DATA_SCHEMA_VERSION}.`]);
  }
  const parsed = SportDataFileSchema.safeParse(json);
  if (!parsed.success) {
    throw new SportDataFileError(parsed.error.issues.map((issue) => `${issue.path.join('.') || '(file)'}: ${issue.message}`));
  }
  const file = parsed.data;
  const problems: string[] = [];
  const { sport } = file.scope;
  const slate = isTestSlate(file);
  if (!isSport(sport)) {
    problems.push(`scope.sport ${sport} is not a sport in the sport registry.`);
  }
  const contents = new Set(file.scope.contents);
  const strokePlay = file.scope.scoringFamily === ScoringFamily.STROKE_PLAY;
  // A file's league plays matches when its scoring family plays HEAD_TO_HEAD slots (#2008), read
  // from the one table of each family's match formats.
  const playsBracket = isSport(sport) && (LEAGUE_PLAY_BY_SCORING_FAMILY[file.scope.scoringFamily].matchFormats as readonly MatchFormat[]).includes(MatchFormat.HEAD_TO_HEAD);
  if (contents.has(SportDataContent.FIELDS) && !contents.has(SportDataContent.PLAYERS)) {
    problems.push('scope.contents has FIELDS without PLAYERS: a field names its players, so the file carries them.');
  }
  if (contents.has(SportDataContent.BRACKET) && !contents.has(SportDataContent.FIELDS)) {
    problems.push('scope.contents has BRACKET without FIELDS: a bracket names field places, so the file carries the field.');
  }
  if (contents.has(SportDataContent.BOX_SCORES) && !contents.has(SportDataContent.RESULTS)) {
    problems.push('scope.contents has BOX_SCORES without RESULTS: box scores are test data, and a Game takes its box score after its result.');
  }
  if (isSport(sport) && contents.has(SportDataContent.BRACKET) && !playsBracket) {
    problems.push(`scope.contents has BRACKET, but a ${getSportDefinition(sport).name.toLowerCase()} event is not played as a bracket.`);
  }
  if (slate) {
    if (file.sportLeagues.length !== 1) problems.push(`A test slate holds one sport league; this one has ${file.sportLeagues.length}.`);
    for (const league of file.sportLeagues) {
      if (league.events.length > 0) problems.push(`${league.name}: a test slate has no events; the run names the event it fills.`);
      if (league.players.length === 0) problems.push(`${league.name}: a test slate needs players.`);
    }
  }
  const missing = TEST_SEED_CONTENTS.filter((content) => !contents.has(content));
  if (!slate && missing.length > 0) {
    problems.push(`testData needs ${TEST_SEED_CONTENTS.join(', ')} (a test seed), or just PLAYERS and FIELDS (a test slate); missing ${missing.join(', ')}.`);
  }
  if (!slate && playsBracket && !contents.has(SportDataContent.BRACKET)) {
    problems.push('A bracket sport\'s test seed needs BRACKET: its results are the bracket\'s match results.');
  }

  const scopeLeagues = new Set(file.scope.sportLeagues);
  const fileLeagues = new Set(file.sportLeagues.map((league) => league.name));
  for (const name of fileLeagues) {
    if (!scopeLeagues.has(name)) problems.push(`Sport league ${name} is not named in scope.sportLeagues.`);
  }
  for (const name of scopeLeagues) {
    if (!fileLeagues.has(name)) problems.push(`scope.sportLeagues names ${name}, which the file has no data for.`);
  }
  for (const name of duplicates(file.sportLeagues.map((league) => league.name))) {
    problems.push(`Sport league ${name} appears more than once.`);
  }
  // An unknown sport is already refused; its par is not worth a second problem.
  // An unknown sport's entries are read as a bracket's, which asks least of them.
  const results = isSport(sport) ? SEED_RESULTS[file.scope.scoringFamily] : SeedResults.MATCH_RESULTS;
  for (const league of file.sportLeagues) checkLeague(league, file, strokePlay || !isSport(sport), playsBracket || !isSport(sport), results, problems);

  if (problems.length > 0 || !isSport(sport)) throw new SportDataFileError(problems);
  return { ...file, scope: { ...file.scope, sport } };
}
