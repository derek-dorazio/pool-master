import {
  autoAssignEventSlotPrices,
  autoAssignEventSlotTiers,
  getEvent,
  getEventSchedule,
  listEventParticipants,
  releaseEvent,
  updateEvent,
} from '@poolmaster/contract/sdk';
import { Sport, describeMatchPlace, isAtPlace, type MatchPlace } from '@poolmaster/shared/domain';
import { SportEventScheduleResponseSchema } from '@poolmaster/shared/dto';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { getFunctionalPrisma } from './setup';
import { expectDefined } from '../support/expect-defined';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { standardPricingFor } from './standard-pricing';
import { tierSetSlotPath } from './tier-set-slot';
import { unmappedRoundSlotsFor, type TestRoundDefinition } from '../support/sync-slots';
import { headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague } from '../support/test-data-league';

/** A game of a described knockout: its place, its teams by seed as it was played (the home team first), and the day of the calendar it is on. */
export interface DescribedMatch extends MatchPlace {
  home: number;
  away: number;
  day: number;
}

/** A game's final as a suite states it: at `place` the team seeded `seed` won, by `winnerScore` to `loserScore`. */
export interface KnockoutFinal {
  place: MatchPlace;
  seed: number;
  winnerScore: number;
  loserScore: number;
}

/**
 * A knockout of teams named `Seed <n> <label> <run>`, seeded n by its seats, loaded from test data
 * documents into a league of its own (#3290): the admin's client, the event and its field rows by
 * seed, its games by round and number, `play`, which states games' finals as the feed does (a
 * final stated again with other scores is the feed's correction), `kickOff`, which states that
 * games have started, and `pair`, which restates a later game's teams. The tournament is described whole, as it was played: the feed states a later
 * round's teams once the games before it are final. No game has a start time, only its day. The
 * event's lifecycle is held, as a suite that moves its status by hand needs; its field is tiered
 * and priced; it is released unless `release` is false.
 */
export async function loadedKnockout(options: {
  label: string;
  /** The run's tag, which names the league, the event and its teams apart from another run's. */
  run: string;
  seeds: readonly number[];
  tierSize: number;
  /** The rounds, round 1 first, the seated ones with their seats as `[seed, matchNumber, sideNumber]`: the home team on side 2. */
  rounds: readonly TestRoundDefinition[];
  matches: readonly DescribedMatch[];
  /** The teams that start in a play-in game, by seed: the game and side each starts on, and the seed whose main-round seat the game's winner takes. */
  playIn?: readonly { seed: number; matchNumber: number; sideNumber: number; toSeed: number }[];
  /** The seed group the seats are in; by default `LEAGUE`. */
  seedGroupCode?: string;
  /** Whether the event is released once tiered and priced; by default it is. */
  release?: boolean;
  /** The league's sport; by default basketball. */
  sport?: Sport;
}) {
  const db = getFunctionalPrisma();
  const admin = await buildRegisteredUser({ displayName: `${options.label} Director` });
  await promoteToRootAdmin(admin);
  const a = admin.client;
  const { run } = options;
  const seedGroupCode = options.seedGroupCode ?? 'LEAGUE';

  const league = await testDataLeague(db, { sport: options.sport ?? Sport.BASKETBALL, name: `${options.label} League ${run}` });
  const { sportLeagueId } = league;
  const keys = await unmappedRoundSlotsFor(db, { sportLeagueId, seasonIds: [league.seasonId], competitionCode: 'KNOCKOUT', rounds: options.rounds, seedGroupCode });
  const calendar = testDataCalendar();
  const team = (seed: number) => `seed-${String(seed)}`;
  const gameKey = (place: MatchPlace) => `round ${String(place.roundNumber)} game ${String(place.matchNumber)}`;
  const lastDay = Math.max(...options.matches.map((match) => match.day));
  const playIn = options.playIn ?? [];
  const knockout = {
    externalId: 'knockout',
    name: `${options.label} ${run}`,
    slotKeys: keys,
    startDay: calendar.day(0),
    endDay: calendar.day(lastDay),
    field: options.seeds.map((seed, index) => ({ externalId: team(seed), ranking: index + 1 })),
    matches: options.matches.map((match) => ({
      slotKey: expectDefined(keys[match.roundNumber - 1], `round ${String(match.roundNumber)}`),
      games: [{ externalId: gameKey(match), gameNumber: 1, start: { day: calendar.day(match.day) }, homeTeam: team(match.home), awayTeam: team(match.away) }],
    })),
  };
  const season = headToHeadSeason(league, calendar, {
    teams: options.seeds.map((seed) => ({ externalId: team(seed), name: `Seed ${seed} ${options.label} ${run}` })),
    events: [knockout],
    seats: [{
      eventExternalId: knockout.externalId,
      seats: options.seeds.map((seed) => {
        const start = playIn.find((each) => each.seed === seed);
        return start === undefined
          ? { teamExternalId: team(seed), seedGroupCode, conferenceCode: null, seed, playIn: null, unseeded: null, groupSetSeat: null }
          : { teamExternalId: team(seed), seedGroupCode: null, conferenceCode: null, seed: null, playIn: { matchNumber: start.matchNumber, sideNumber: start.sideNumber }, unseeded: null, groupSetSeat: null };
      }),
      seedGroupNames: [],
      playInLinks: [...new Map(playIn.map((each) => [each.matchNumber, { matchNumber: each.matchNumber, toSeedGroupCode: seedGroupCode, toSeed: each.toSeed }])).values()],
    }],
  });
  await season.load(a);
  const eventId = await loadedEventId(a, league, knockout.externalId);
  // The suite moves the knockout's status by hand.
  expect((await updateEvent({ throwOnError: false, client: a, path: { eventId }, body: { autoLifecycleEnabled: false } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotTiers({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: { tierSize: options.tierSize } })).response?.status).toBe(200);
  expect((await autoAssignEventSlotPrices({ throwOnError: false, client: a, path: await tierSetSlotPath(a, eventId), body: await standardPricingFor(a) })).response?.status).toBe(200);

  const field = expectDefined((await listEventParticipants({ client: a, path: { eventId } })).data).participants;
  const row = (seed: number) => expectDefined(field.find((each) => each.participant.name === `Seed ${seed} ${options.label} ${run}`), `seed ${seed}`).id;
  const seedOf = (rowId: string | null | undefined) => (rowId ? expectDefined(field.find((each) => each.id === rowId)).seedNumber ?? null : null);

  if (options.release ?? true) {
    const released = await releaseEvent({ throwOnError: false, client: a, path: { eventId } });
    expect([released.error, (await getEvent({ client: a, path: { eventId } })).data.event.status]).toEqual([undefined, 'SCHEDULED']);
  }

  const bracket = expectMatchesSchema(SportEventScheduleResponseSchema, (await getEventSchedule({ client: a, path: { eventId } })).data).matches;
  const gameId = (place: MatchPlace) => expectDefined(bracket.find((match) => isAtPlace(match, place)), describeMatchPlace(place)).id;
  /** Each game's teams as the feed pairs them now. */
  let paired: readonly DescribedMatch[] = options.matches;
  const described = (place: MatchPlace) => ({ eventExternalId: knockout.externalId, gameExternalId: gameKey(place) });
  /** The feed states games final in one document. */
  const play = async (results: readonly KnockoutFinal[]) => {
    await season.play(a, results.map(({ place, seed, winnerScore, loserScore }) => {
      const match = expectDefined(paired.find((each) => isAtPlace(each, place)), describeMatchPlace(place));
      expect([match.home, match.away]).toContain(seed);
      const [homeScore, awayScore] = match.home === seed ? [winnerScore, loserScore] : [loserScore, winnerScore];
      return { ...described(place), final: { homeScore, awayScore } };
    }));
  };
  /** The feed states that games have started: each one's start restated as just past. */
  const kickOff = async (places: readonly MatchPlace[]) => {
    await season.kickOff(a, places.map(described));
  };
  /** The feed pairs a game not yet played again, by seed, the home team first: sent with the next `play` or `kickOff`. */
  const pair = (place: MatchPlace, home: number, away: number) => {
    season.pair([{ ...described(place), homeTeam: team(home), awayTeam: team(away) }]);
    paired = paired.map((match) => (isAtPlace(match, place) ? { ...match, home, away } : match));
  };
  return { admin: a, eventId, sportLeagueId, row, seedOf, gameId, play, kickOff, pair };
}
