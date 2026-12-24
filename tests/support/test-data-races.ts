/**
 * A finish-position Season a suite describes and loads as test data documents (#3290 slice H):
 * the races of a league of the test's own (`testDataLeague`), each in a slot definition of its
 * own, with the runners on each race's field. The finish-position writer of
 * `@poolmaster/test-data-documents` turns it into the documents a race feed states, and the
 * sender loads them through the API as a root admin does. `restateField` sends a race's field
 * again with runners added, the way a feed reports a late entrant.
 *
 * Scaffolding only: no assertions and no test-specific data here.
 */
import type { PrismaClient } from '@prisma/client';
import type { Client } from '@poolmaster/contract/sdk';
import { finishPositionDocuments, playedThrough, type FinishPositionEvent, type FinishPositionRunner, type PlayStep, type SendRow } from '@poolmaster/test-data-documents';
import { unmappedSlotFor } from './sync-slots';
import { loadedEventId, sendTestData, testDataCalendar, testDataSetOf, type TestDataLeague } from './test-data-league';

/** The session a race is, as the test data provider names it: it names our own keys, so every session it sends is a Round. */
const RACE_SESSION = 'Race';

/** A runner of a described race: the provider's id for them and the name they load with. */
export type DescribedRunner = { readonly externalId: string; readonly name: string };

/**
 * A race a suite describes: its id in the documents, its name, the day after the Season's first it
 * is run on, and its field in ranking order. Its runners finish in ranking order unless `finish`
 * names them (by id) in the order they finish. It is run in a slot definition of its own unless
 * `slotKey` names one the league has, as the same race is run each year.
 */
export type DescribedRace = {
  readonly externalId: string;
  readonly name: string;
  readonly day: number;
  readonly field: readonly DescribedRunner[];
  readonly finish?: readonly string[];
  readonly slotKey?: string;
};

export type TestRaceSeason = {
  readonly league: TestDataLeague;
  /** Sends every race and its field, a few days ahead of the first race. */
  load(client: Client): Promise<SendRow[]>;
  /** The id of the race its documents name `externalId`, once loaded. */
  eventIdOf(client: Client, externalId: string): Promise<string>;
  /** When the race starts, where the sender moves it to. */
  startsAt(externalId: string): Date;
  /** The key of the slot definition the race is run in. */
  slotKeyOf(externalId: string): string;
  /** Sends the Season as it stands the day after the race: its result, and every earlier race's, loads. */
  playThrough(client: Client, externalId: string): Promise<SendRow[]>;
  /** Sends the race's field again with `runners` added at its end, the way a feed reports a late entrant. */
  restateField(client: Client, externalId: string, runners: readonly DescribedRunner[]): Promise<SendRow[]>;
};

/** Each race's own slot definition in the league's current Season, then the Season as the writer takes it. */
export async function raceSeason(database: PrismaClient, league: TestDataLeague, races: readonly DescribedRace[]): Promise<TestRaceSeason> {
  const calendar = testDataCalendar();
  const slotKeys = new Map<string, string>();
  for (const race of races) {
    slotKeys.set(race.externalId, race.slotKey ?? (await unmappedSlotFor(database, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId] })).key);
  }
  const fields = new Map(races.map((race) => [race.externalId, [...race.field]]));
  /**
   * Each race the feed has said started, in turn (`playedThrough`'s steps, #3755): a step is taken
   * at the play, after the load before it, so no race starts before that load (#3734), and a race an
   * earlier play started keeps its start.
   */
  const steps: PlayStep[] = [];
  const placeOf = (race: DescribedRace, runner: DescribedRunner, ranking: number) => {
    if (race.finish === undefined) return ranking;
    const place = race.finish.indexOf(runner.externalId);
    if (place === -1) throw new Error(`${race.externalId}: its finish names no place for "${runner.externalId}"`);
    return place + 1;
  };
  const runnerOf = (race: DescribedRace) => (runner: DescribedRunner, index: number): FinishPositionRunner => ({ externalId: runner.externalId, name: runner.name, ranking: index + 1, result: { status: 'FINISHED', position: placeOf(race, runner, index + 1) } });
  const raceOf = (externalId: string) => {
    const race = races.find((each) => each.externalId === externalId);
    if (race === undefined) throw new Error(`The Season describes no race "${externalId}"`);
    return race;
  };
  const eventOf = (race: DescribedRace): FinishPositionEvent => ({
    externalId: race.externalId,
    name: race.name,
    slotKey: slotKeys.get(race.externalId) ?? '',
    startDay: calendar.day(race.day),
    endDay: calendar.day(race.day),
    startsAt: calendar.at(race.day, 18),
    field: (fields.get(race.externalId) ?? []).map(runnerOf(race)),
  });
  const set = () => testDataSetOf(league, finishPositionDocuments({ source: league.source, providerSeasonId: league.providerSeasonId, sessionType: RACE_SESSION, events: races.map(eventOf) }));
  return {
    league,
    load: (client) => sendTestData(client, set(), calendar),
    eventIdOf: (client, externalId) => loadedEventId(client, league, externalId),
    startsAt: (externalId) => calendar.moved(calendar.at(raceOf(externalId).day, 18)),
    slotKeyOf: (externalId) => slotKeys.get(raceOf(externalId).externalId) ?? '',
    playThrough: (client, externalId) => {
      // The race has started by the feed's word: every race through it is restated as started a
      // moment ago, by the package's one function for it, and the sender's clock is the day after.
      const { day } = raceOf(externalId);
      const through = calendar.at(day, 18);
      const last = steps.at(-1);
      if (last === undefined || through > last.through) steps.push({ through, startedAt: new Date() });
      const started = playedThrough(set(), { offset: calendar.offset, steps });
      return sendTestData(client, started, calendar, calendar.at(day + 1, 12));
    },
    restateField: (client, externalId, runners) => {
      const field = fields.get(externalId);
      if (field === undefined) throw new Error(`The Season describes no race "${externalId}"`);
      field.push(...runners);
      return sendTestData(client, set(), calendar);
    },
  };
}
