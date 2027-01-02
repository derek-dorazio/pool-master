import { unreadGameOf } from '../../support/feed-rows';
import { feedLoad, loadBracketOver } from '../../support/feed-bracket-load';
import { randomUUID } from 'node:crypto';
import { calledVia, viaJobHandler, viaAdmin } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { recordingDerivations } from '../../support/event-derivations';
import { standingOverrideOn } from '../../support/standing-overrides';
import { FED_FACTS } from '../../support/fed-facts';
import { sportEventSlots } from '../../support/sport-play';
import { expectDefined } from '../../support/expect-defined';
import { homeAwayOf, MatchSide, sideNumberOfMatchSide, withHomeAway } from '../../support/match-sides';
import { testDomainEvents } from '../../support/domain-events';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { expect, jest } from '@jest/globals';
import type { ContestRepository } from '@poolmaster/shared/db';
import { CodedError, compareMatchPlaces, EventGrouping, isAtPlace, matchIsNeutralSite, MatchStatus, SlotKind, SlotPairing, Sport, SportEventStatus, SyncRowFailureReason, SyncWriteDisposition, type SportEventStatus as Status, HomeAway, SeriesFormat, type ProviderPlace, ProviderCode } from '@poolmaster/shared/domain';
import { ProviderGameSlateService, type ProviderGameSlateDeps } from '../../../packages/core-api/src/modules/events/provider-game-slate';
import { SportEventBracketService, type BracketMatchInput } from '../../../packages/core-api/src/modules/events/sport-event-bracket-service';
import { SportEventRoundService } from '../../../packages/core-api/src/modules/events/sport-event-round-service';
import type { ProviderScheduledGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { InMemorySportEvents, NO_BRACKET_SEATS, UNCONTENDED_EVENT_ROWS, NO_HELD_MATCHES, UTC_BRACKET_LOCK_RULE, NO_PICKS_ON_EVENT } from '../../support/in-memory-sport-events';
import { fakeLogger } from '../../support/fake-logger';
import { BALLDONTLIE_TEST_PROVIDER_ID, balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { moveEventStatus } from '../../support/sport-event-status';
import { post, reg } from '../../support/provider-places';
import { dateOnly, timed } from '../../support/timed-starts';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

/** The Provider row (`providers.id`) the sync read, as its findings are raised under it (#3406). */
const PROVIDER_ROW_ID = '0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40';

// A synced league's game week takes its games from its provider (domain-model-concepts §1 *The sync owns events*, #1728), against an
// in-memory store and the real bracket service: what a draft loads and replaces, what a released
// week still takes (kickoffs only), and every event it leaves alone. The NFL and Premier League
// readers' games are proved in their own mapping tests; the field load's call into this against
// Postgres in provider-game-slate.integration.

const PROVIDER = ProviderCode.BALLDONTLIE;
/** An event none of whose slots has a bracket seat: only a one-round event loads the provider's games. */
const NO_SEATS = { seatedBracket: () => Promise.resolve({ kind: 'NONE' as const }), followLoadedBracket: () => Promise.resolve(), isSeatsFed: () => Promise.resolve(false) };
/** The seats a slate reads, as a test stands them in. */
type ProviderGameSlateDepsSeats = ProviderGameSlateDeps['seats'];
/** The provider's ids for the regular-season week and the postseason the tests sync. */
const WEEK_EVENT = 'nfl-2026-week-11';
const POSTSEASON_EVENT = 'nfl-2026-postseason';
const KICKOFF = new Date('2026-11-15T18:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const TEAMS = ['Bears', 'Lions', 'Packers', 'Vikings'] as const;

function setup({ status = SportEventStatus.DRAFT, synced = true, rounds = 1, neutralSite = false, slotKind, seriesGames, entered = [] }: {
  status?: Status; synced?: boolean; rounds?: number; neutralSite?: boolean;
  /** The Games, by provider id, whose kickoff a root admin entered (#3066). */
  entered?: readonly string[];
  /** The kind of the event's one slot; the store's test slot when not given. */
  slotKind?: SlotKind;
  /** The longest series the event's one slot plays (best of), when it plays series. */
  seriesGames?: number;
} = {}) {
  const store = new InMemorySportEvents();
  const sport = store.addSport(Sport.FOOTBALL);
  const league = store.addSportLeague(sport.id, 'NFL');
  const event = store.addEvent({
    sportLeagueId: league.id,
    sport: Sport.FOOTBALL,
    status,
    providerRef: { providerCode: PROVIDER, externalId: WEEK_EVENT },
    ...(synced && { syncProviderCode: PROVIDER }),
  });
  if (slotKind !== undefined || seriesGames !== undefined) store.eventSlotOf(event.id, { ...(slotKind !== undefined && { slotKind }), ...(seriesGames !== undefined && { seriesFormat: SeriesFormat.BEST_OF, seriesGames }) });
  // The week's slot is played at a neutral site when its definition says so (#2154).
  if (neutralSite) store.neutralSiteSlots.add(store.eventSlotOf(event.id).id);
  void store.addRounds(event.id, Array.from({ length: rounds }, (_, index) => ({ roundNumber: index + 1, scheduledDate: KICKOFF })));
  // The week's games name their place by the provider's code, which its Season slot maps (#2442).
  store.feedScopes.set(event.id, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026', eventGrouping: EventGrouping.ONE_EVENT, dateWindow: null, gameExternalIds: [], weeks: [], windows: [], seasonTypes: [], slotPlaces: [{ seasonSlotId: store.eventSlotOf(event.id).id, place: reg(11) }] });
  const field = Object.fromEntries(TEAMS.map((name) => {
    const team = store.addParticipant(sport.id, name, { participantType: 'TEAM' });
    void store.mappingRepo().bind({ participantId: team.id, sportLeagueId: team.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: `team-${name}`, participantType: 'TEAM', mappedAt: KICKOFF });
    return [name, store.addToField(event.id, team.id).id];
  })) as Record<(typeof TEAMS)[number], string>;
  let sequence = 0;
  const bracket = new SportEventBracketService({ years: OPEN_CHAMPIONSHIP_YEARS, derivations: recordingDerivations(), now: () => new Date(), ...NO_BRACKET_SEATS, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE, domainEvents: testDomainEvents(),
    sportEvents: store.sportEventRepo(),
    rounds: store.roundRepo(),
    field: store.fieldRepo(),
    matches: store.matchRepo(),
    ...store.gameReaders(),
    contests: { recheckRemindersOnEvent: jest.fn<ContestRepository['recheckRemindersOnEvent']>().mockResolvedValue(undefined) },
    ...NO_PICKS_ON_EVENT,
    newId: () => {
      sequence += 1;
      return `match-${sequence}`;
    },
  });
  const logger = fakeLogger();
  const games = store.gameRepo();
  const holds = kickoffHolds(entered, () => games.findBySportEvent(event.id, 'BALLDONTLIE'));
  const derivations = recordingDerivations();
  const service = calledVia(new ProviderGameSlateService({
    derivations,
    unitOfWork: passThroughUnitOfWork,
    sportEvents: store.sportEventRepo(),
    eventSeasons: store.eventSeasons(),
    eventGames: store.eventGames(),
    games,
    field: store.fieldRepo(),
    mappings: store.mappingRepo(),
    seats: NO_SEATS,
    bracket,
    rounds: new SportEventRoundService({ years: OPEN_CHAMPIONSHIP_YEARS, rounds: store.roundRepo() }),
    overrides: holds.overrides,
    findings: holds.findings,
    now: () => KICKOFF,
    domainEvents: testDomainEvents(),
    logger,
  }), viaJobHandler);
  const matchesNow = async () => (await store.matchRepo().findResultsBySportEvent(event.id))
    .map((match) => [match.matchNumber, homeAwayOf(match).homeSportEventParticipantId, homeAwayOf(match).awaySportEventParticipantId, match.scheduledDate?.toISOString() ?? null]);
  return { store, event, field, bracket, service, logger, matchesNow, games, derivations, released: holds.released, flagged: holds.flagged, checked: holds.checked };
}

/**
 * The kickoffs root admins entered (#3281): a standing fill on each Game the feed calls one of
 * `entered`, until a sync closes it, and what each sync told the findings list, by provider game id.
 */
function kickoffHolds(entered: readonly string[] = [], mappedGames: () => Promise<{ game: { id: string }; externalId: string | null }[]> = async () => []) {
  const released: string[][] = [];
  const flagged: [string, string][] = [];
  const checked: { kind: string; found: boolean }[] = [];
  const providerIdOf = new Map<string, string>();
  return {
    released,
    flagged,
    checked,
    overrides: {
      // The event's kickoff overrides, read under its lock (#3501): one stands on each entered Game.
      standingOverridesToWrite: async () => (await mappedGames()).flatMap(({ game, externalId }) => {
        if (externalId === null || !entered.includes(externalId) || released.flat().includes(externalId)) return [];
        const standing = standingOverrideOn(game.id);
        providerIdOf.set(standing.id, externalId);
        return [standing];
      }),
    },
    findings: {
      raiseOverrideFlags: async (input: { flags: readonly { overrideId: string; flag: string }[] }) => { flagged.push(...input.flags.map((each): [string, string] => [providerIdOf.get(each.overrideId) ?? each.overrideId, each.flag])); },
      resolveOfClosedOverrides: async (overrideIds: readonly string[]) => { released.push(overrideIds.map((id) => providerIdOf.get(id) ?? id)); return overrideIds.length; },
      checkEvent: async (check: { kind: string; found: boolean }) => { checked.push({ kind: check.kind, found: check.found }); },
    },
  };
}

function game(id: string, home: string, away: string, hoursAfterKickoff: number): ProviderScheduledGame {
  return { games: [{ providerGameId: id, gameNumber: 1 }], slotPlace: reg(11), teams: { homeExternalId: `team-${home}`, awayExternalId: `team-${away}` }, scheduledAt: timed(new Date(KICKOFF.getTime() + hoursAfterKickoff * HOUR)) };
}

const WEEK = [game('g2', 'Packers', 'Vikings', 3), game('g1', 'Bears', 'Lions', 0)];


/** Where each side of the match numbered `matchNumber` plays its Game 1, as `[side number, HOME | AWAY | NONE]`. */
function gameOneHomeAway(store: InMemorySportEvents, matchNumber: number) {
  const match = expectDefined(store.matchRows.find((row) => row.matchNumber === matchNumber));
  return expectDefined(match.games.find((each) => each.gameNumber === 1)).sides.map((side) => [side.sideNumber, side.homeAway]);
}

describe('ProviderGameSlateService', () => {
  it('loads a synced draft week\'s games as its matches in kickoff order, each side from the field', async () => {
    const { service, event, field, matchesNow } = setup();

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 2 });

    expect(await matchesNow()).toEqual([
      [1, field.Bears, field.Lions, KICKOFF.toISOString()],
      [2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() + 3 * HOUR).toISOString()],
    ]);
  });

  it('places a game the feed names no place for in the calendar-week slot whose week holds its start, and leaves out one starting outside the week (a rating window\'s week event)', async () => {
    const { service, event, field, store, matchesNow } = setup();
    const week = { weekNumber: 3, startsAt: new Date(KICKOFF.getTime() - 24 * HOUR), endsAt: new Date(KICKOFF.getTime() + 6 * 24 * HOUR) };
    store.feedScopes.set(event.id, { providerLeague: balldontlieLeague('nba'), providerSeasonId: '2026', eventGrouping: EventGrouping.EVENT_PER_SLOT, dateWindow: null, gameExternalIds: [], seasonTypes: [], slotPlaces: [], windows: [], weeks: [{ seasonSlotId: store.eventSlotOf(event.id).id, week }] });
    const unplaced = (id: string, home: string, away: string, hoursAfterKickoff: number): ProviderScheduledGame => ({ ...game(id, home, away, hoursAfterKickoff), slotPlace: undefined });

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [unplaced('g1', 'Bears', 'Lions', 0), unplaced('g2', 'Packers', 'Vikings', 7 * 24)] }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 1 });

    expect(await matchesNow()).toEqual([[1, field.Bears, field.Lions, KICKOFF.toISOString()]]);
  });

  it('loads no game the feed marks as the postseason with no round into a week event, even one starting inside its week, and still loads the week\'s own games (#3214)', async () => {
    const { service, event, field, store, matchesNow } = setup();
    const week = { weekNumber: 26, startsAt: new Date(KICKOFF.getTime() - 24 * HOUR), endsAt: new Date(KICKOFF.getTime() + 6 * 24 * HOUR) };
    store.feedScopes.set(event.id, { providerLeague: balldontlieLeague('nba'), providerSeasonId: '2026', eventGrouping: EventGrouping.EVENT_PER_SLOT, dateWindow: null, gameExternalIds: [], seasonTypes: [], slotPlaces: [], windows: [], weeks: [{ seasonSlotId: store.eventSlotOf(event.id).id, week }] });
    const regularGame = { ...game('g1', 'Bears', 'Lions', 0), slotPlace: undefined };
    const playoffSeries = { ...game('g2', 'Packers', 'Vikings', 48), slotPlace: post() };

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [regularGame, playoffSeries] }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 1 });

    expect(await matchesNow()).toEqual([[1, field.Bears, field.Lions, KICKOFF.toISOString()]]);
  });

  it('plays a week\'s games at a neutral site, neither side home, when its slot\'s definition says neutral site, and home and away when it does not', async () => {
    const neutral = setup({ neutralSite: true });
    await neutral.service.syncGames({ sportEventId: neutral.event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    const home = setup();
    await home.service.syncGames({ sportEventId: home.event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });

    expect((await neutral.store.matchRepo().findResultsBySportEvent(neutral.event.id)).map(matchIsNeutralSite)).toEqual([true, true]);
    expect(gameOneHomeAway(neutral.store, 1)).toEqual([[1, HomeAway.NONE], [2, HomeAway.NONE]]);
    expect((await home.store.matchRepo().findResultsBySportEvent(home.event.id)).map(matchIsNeutralSite)).toEqual([false, false]);
    expect(gameOneHomeAway(home.store, 1)).toEqual([[1, HomeAway.AWAY], [2, HomeAway.HOME]]);
  });

  it('keeps each game\'s number within its round when the provider adds a game kicking off later: the new game takes the next number', async () => {
    const { service, event, field, matchesNow } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [game('g1', 'Bears', 'Lions', 0)] });

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK }))
      .resolves.toMatchObject({ sportEventId: event.id });

    expect(await matchesNow()).toEqual([
      [1, field.Bears, field.Lions, KICKOFF.toISOString()],
      [2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() + 3 * HOUR).toISOString()],
    ]);
  });

  it('writes nothing when a draft already holds the provider\'s games', async () => {
    const { service, event, store } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    const idsBefore = (await store.matchRepo().findResultsBySportEvent(event.id)).map((match) => match.id);

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [...WEEK].reverse() }))
      .resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });
    expect((await store.matchRepo().findResultsBySportEvent(event.id)).map((match) => match.id)).toEqual(idsBefore);
  });

  it('writes nothing again for a neutral-site draft whose match already has its Game 2, which took Game 1\'s neutral site', async () => {
    const { service, event, store } = setup({ neutralSite: true });
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    const [first] = await store.matchRepo().findResultsBySportEvent(event.id);
    const gameOne = expectDefined(first.games.find((each) => each.gameNumber === 1));
    await store.gameRepo().applySync({ enterableFacts: FED_FACTS,
      providerCode: 'BALLDONTLIE',
      sportEventId: event.id,
      created: [{ id: 'game-two', sportEventId: event.id, sportEventRoundMatchId: first.id, sportEventSlotId: gameOne.sportEventSlotId, gameNumber: 2, isNeutralSite: gameOne.isNeutralSite, scheduledDate: null, scheduledDatePrecision: null}],
      mapped: [], moved: [], rescheduled: [], scores: [], periods: [],
    });

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK }))
      .resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });
  });

  describe('a series\' later games', () => {
    const DAY = 24 * HOUR;
    /** A best-of-three between the Bears and the Lions: Game 1 at the kickoff, the later games' starts as the feed lists them. */
    function series(gameTwoAt: Date, gameThreeAt: Date): ProviderScheduledGame {
      return {
        games: [{ providerGameId: 's1', gameNumber: 1 }, { providerGameId: 's2', gameNumber: 2, startsAt: timed(gameTwoAt) }, { providerGameId: 's3', gameNumber: 3, startsAt: timed(gameThreeAt) }],
        slotPlace: reg(11), teams: { homeExternalId: 'team-Bears', awayExternalId: 'team-Lions' }, scheduledAt: timed(KICKOFF),
      };
    }
    const kickoffs = async (store: InMemorySportEvents, sportEventId: string) => {
      const [match] = await store.matchRepo().findResultsBySportEvent(sportEventId);
      return match.games.filter((each) => each.gameNumber > 1).map((each) => [each.gameNumber, each.scheduledDate?.toISOString() ?? null]);
    };

    it('takes each later game\'s own start as its Game\'s kickoff, so its slot is dated from the first game to the last', async () => {
      const { service, event, store } = setup({ seriesGames: 3 });
      const twoAt = new Date(KICKOFF.getTime() + 2 * DAY);
      const threeAt = new Date(KICKOFF.getTime() + 4 * DAY);

      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [series(twoAt, threeAt)] });

      expect(await kickoffs(store, event.id)).toEqual([[2, twoAt.toISOString()], [3, threeAt.toISOString()]]);
    });

    it('moves a later Game to the start the feed moves its game to, and derives its event as games changed with the write so its slots are dated again', async () => {
      const { service, event, store, games, derivations } = setup({ seriesGames: 3 });
      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [series(new Date(KICKOFF.getTime() + 2 * DAY), new Date(KICKOFF.getTime() + 4 * DAY))] });
      const applySync = jest.spyOn(games, 'applySync');
      const movedTo = new Date(KICKOFF.getTime() + 5 * DAY);
      const before = derivations.calls.length;

      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [series(new Date(KICKOFF.getTime() + 2 * DAY), movedTo)] });

      expect(await kickoffs(store, event.id)).toEqual([[2, new Date(KICKOFF.getTime() + 2 * DAY).toISOString()], [3, movedTo.toISOString()]]);
      expect(applySync.mock.calls.flatMap(([, jobs]) => (jobs ?? []).map((job) => job.type))).not.toContain('REFRESH_EVENT_DERIVATIONS');
      expect(derivations.calls.slice(before)).toEqual([{ sportEventId: event.id, wrote: [EventWrite.GAMES_CHANGED] }]);
    });

    it('leaves a later Game whose play moved to another Game at its own kickoff', async () => {
      const { service, event, store } = setup({ seriesGames: 3 });
      const twoAt = new Date(KICKOFF.getTime() + 2 * DAY);
      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [series(twoAt, new Date(KICKOFF.getTime() + 4 * DAY))] });
      const [match] = await store.matchRepo().findResultsBySportEvent(event.id);
      const [gameTwo, gameThree] = match.games.filter((each) => each.gameNumber > 1).sort((left, right) => left.gameNumber - right.gameNumber);
      await store.gameRepo().applySync({ enterableFacts: null, sportEventId: event.id, providerCode: null, created: [], mapped: [], moved: [{ id: gameTwo.id, movedToGameId: gameThree.id }], rescheduled: [], scores: [], periods: [] });

      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [series(new Date(KICKOFF.getTime() + 3 * DAY), new Date(KICKOFF.getTime() + 4 * DAY))] });

      expect((await kickoffs(store, event.id))[0]).toEqual([2, twoAt.toISOString()]);
    });

    it('keeps a later Game\'s kickoff a root admin entered while the feed sends its day only, and takes the feed\'s timed start once it sends one, closing the entry and flagging the replaced fill', async () => {
      const { service, event, store, released, flagged } = setup({ seriesGames: 3, entered: ['s3'] });
      const twoAt = new Date(KICKOFF.getTime() + 2 * DAY);
      const entered = new Date(KICKOFF.getTime() + 4 * DAY + 3 * HOUR);
      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [series(twoAt, entered)] });
      const dayOnly = { ...series(twoAt, entered), games: [{ providerGameId: 's1', gameNumber: 1 }, { providerGameId: 's2', gameNumber: 2, startsAt: timed(twoAt) }, { providerGameId: 's3', gameNumber: 3, startsAt: dateOnly(new Date(KICKOFF.getTime() + 4 * DAY)) }] };

      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [dayOnly] });
      expect((await kickoffs(store, event.id))[1]).toEqual([3, entered.toISOString()]);
      expect(released).toEqual([]);

      const fedAt = new Date(KICKOFF.getTime() + 4 * DAY + 5 * HOUR);
      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [series(twoAt, fedAt)] });
      expect((await kickoffs(store, event.id))[1]).toEqual([3, fedAt.toISOString()]);
      expect(released).toEqual([['s3']]);
      expect(flagged).toEqual([['s3', 'ADMIN_FILL_REPLACED']]);
    });

    it('writes nothing again when every later Game already holds its game\'s start', async () => {
      const { service, event, games } = setup({ seriesGames: 3 });
      const listed = series(new Date(KICKOFF.getTime() + 2 * DAY), new Date(KICKOFF.getTime() + 4 * DAY));
      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [listed] });
      const applySync = jest.spyOn(games, 'applySync');

      await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [listed] });

      expect(applySync).not.toHaveBeenCalled();
    });
  });

  describe('a list with a game that could not be read (#4602)', () => {
    const DAY_TWO = new Date(KICKOFF.getTime() + 48 * HOUR);
    const DAY_FOUR = new Date(KICKOFF.getTime() + 96 * HOUR);
    const SLATE = { providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT } as const;
    /** The Bears and Lions series as its feed lists it: its games in order of start, numbered from the first listed. */
    const seriesOf = (...games: readonly [id: string, at: Date][]): ProviderScheduledGame => ({
      ...game('unused', 'Bears', 'Lions', 0),
      games: games.map(([providerGameId, at], index) => ({ providerGameId, gameNumber: index + 1, ...(index > 0 && { startsAt: timed(at) }) })),
      scheduledAt: timed(games[0][1]),
    });
    const gamesIn = async ({ store, event }: Pick<ReturnType<typeof setup>, 'store' | 'event'>) => (await store.gameRepo().findBySportEvent(event.id, PROVIDER))
      .map(({ game: each, externalId }) => [each.gameNumber, externalId, each.scheduledDate?.toISOString() ?? null] as const)
      .sort(([left], [right]) => left - right);
    const failedIds = (rows: readonly { externalId?: string; failureReason?: string }[]) => rows.map((row) => [row.externalId, row.failureReason]);

    it('keeps every stored Game of a series at its number when its Game 1 cannot be read, moves the kickoff of one the list shows by its id, and sets its new game aside', async () => {
      const context = setup({ seriesGames: 5 });
      const { service, event } = context;
      await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [], games: [seriesOf(['s1', KICKOFF], ['s2', DAY_TWO])] });
      const moved = new Date(DAY_TWO.getTime() + HOUR);

      const result = await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [unreadGameOf('s1', ['team-Bears', 'team-Lions'])], games: [seriesOf(['s2', moved], ['s3', DAY_FOUR])] });

      expect(await gamesIn(context)).toEqual([[1, 's1', KICKOFF.toISOString()], [2, 's2', moved.toISOString()]]);
      expect(failedIds(result.failedRows)).toEqual([['s3', SyncRowFailureReason.SERIES_NOT_WHOLE]]);
    });

    it('says nothing of a waiting series\' game that another event\'s Game already holds, as a list read whole does', async () => {
      const { service, event, store } = setup({ seriesGames: 5 });
      await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [], games: [seriesOf(['s1', KICKOFF])] });
      const other = store.addEvent({ sportLeagueId: event.sportLeagueId, sport: Sport.FOOTBALL });
      const [match] = store.matchRows;
      store.matchRows.push({ ...match, id: 'match-elsewhere', sportEventId: other.id, games: [{ ...match.games[0], id: 'held-elsewhere', sportEventId: other.id, sportEventRoundMatchId: 'match-elsewhere' }] });
      store.gameMappings.push({ ...store.gameMappings[0], sportEventRoundMatchGameId: 'held-elsewhere', externalId: 's2' });

      const result = await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [unreadGameOf('x9')], games: [seriesOf(['s1', KICKOFF], ['s2', DAY_TWO], ['s3', DAY_FOUR])] });

      expect(failedIds(result.failedRows)).toEqual([['s3', SyncRowFailureReason.SERIES_NOT_WHOLE]]);
    });

    it('numbers and places the whole series on the next list in which every game reads', async () => {
      const context = setup({ seriesGames: 5 });
      const { service, event, matchesNow } = context;

      const short = await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [unreadGameOf('s1', ['team-Lions', 'team-Bears'])], games: [seriesOf(['s2', DAY_TWO]), game('p1', 'Packers', 'Vikings', 1)] });
      const placedBesideIt = (await matchesNow()).length;
      await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [], games: [seriesOf(['s1', KICKOFF], ['s2', DAY_TWO]), game('p1', 'Packers', 'Vikings', 1)] });

      expect([failedIds(short.failedRows), short.gamesSetAside, placedBesideIt]).toEqual([[['s2', SyncRowFailureReason.SERIES_NOT_WHOLE]], 0, 1]);
      expect((await gamesIn(context)).map(([gameNumber, externalId]) => [gameNumber, externalId])).toEqual(expect.arrayContaining([[1, 's1'], [2, 's2'], [1, 'p1']]));
    });

    it('places no series at all when the unread game names neither its teams nor a stored id, since any of them may be short', async () => {
      const { service, event, matchesNow } = setup({ seriesGames: 5 });

      const result = await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [unreadGameOf('x9')], games: [seriesOf(['s1', KICKOFF]), game('p1', 'Packers', 'Vikings', 1)] });

      expect(await matchesNow()).toEqual([]);
      expect(failedIds(result.failedRows)).toEqual([['s1', SyncRowFailureReason.SERIES_NOT_WHOLE], ['p1', SyncRowFailureReason.SERIES_NOT_WHOLE]]);
    });

    it('reloads no stored draft week, removing no match the list leaves out, and resolves no GAMES_UNPLACED by it', async () => {
      const { service, event, matchesNow, checked } = setup();
      await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [], games: WEEK });
      const before = await matchesNow();
      checked.length = 0;

      await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [unreadGameOf()], games: [WEEK[0]] });

      expect(await matchesNow()).toEqual(before);
      expect(checked).toEqual([{ kind: 'GAMES_NOT_SYNCED', found: false }]);
    });

    it('takes a game of a new id for no stored match while a row that names no id could not be read, since the match\'s own game may be that row', async () => {
      const context = setup();
      const { service, event, matchesNow } = context;
      await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [], games: WEEK });

      await service.syncGames({ sportEventId: event.id, ...SLATE, unreadGames: [unreadGameOf()], games: [WEEK[0], game('g1-new', 'Bears', 'Lions', 0)] });

      expect(await matchesNow()).toHaveLength(2);
      expect((await gamesIn(context)).map(([, externalId]) => externalId)).toEqual(expect.arrayContaining(['g1', 'g2']));
    });
  });

  it('moves only the kickoff on a draft whose pairings are unchanged, keeping every match and the admin\'s spreads', async () => {
    const { service, event, store, matchesNow, field } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    store.matchRows = store.matchRows.map((match) => (withHomeAway(match, { homeSpread: match.matchNumber === 1 ? -3.5 : 6.5 })));
    const idsBefore = store.matchRows.map((match) => match.id);

    // The Packers game's kickoff firms up an hour earlier, so it now sorts first.
    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [game('g1', 'Bears', 'Lions', 0), game('g2', 'Packers', 'Vikings', -1)] }))
      .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 1, matchNumber: 2 }] });

    expect(store.matchRows.map((match) => match.id)).toEqual(idsBefore);
    expect(store.matchRows.map((match) => homeAwayOf(match).homeSpread)).toEqual([-3.5, 6.5]);
    expect(await matchesNow()).toEqual([
      [1, field.Bears, field.Lions, KICKOFF.toISOString()],
      [2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() - HOUR).toISOString()],
    ]);
  });

  it('carries the admin\'s spread onto the rebuilt match of an unchanged pairing when the provider\'s pairings change on a draft, turned around when home and away swap', async () => {
    const { service, event, store, matchesNow, field } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    // The Bears, at home, are favoured by 3.5; the Packers give 6.5 at home.
    store.matchRows = store.matchRows.map((match) => (withHomeAway(match, { homeSpread: match.matchNumber === 1 ? -3.5 : 6.5 })));

    // The Packers game is dropped, so the week is rebuilt, and the Bears game is now at the Lions.
    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [game('g1', 'Lions', 'Bears', 0)] }))
      .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 1 });

    expect(await matchesNow()).toEqual([[1, field.Lions, field.Bears, KICKOFF.toISOString()]]);
    // The Bears are still favoured by 3.5, now on the road: the Lions at home get +3.5.
    expect(store.matchRows.map((match) => homeAwayOf(match).homeSpread)).toEqual([3.5]);
  });

  it('gives a rebuilt draft match no spread when its pairing is new, even if one of its teams had one', async () => {
    const { service, event, store } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    store.matchRows = store.matchRows.map((match) => (withHomeAway(match, { homeSpread: match.matchNumber === 1 ? -3.5 : 6.5 })));

    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [game('g1', 'Bears', 'Packers', 0), game('g2', 'Lions', 'Vikings', 3)] });

    expect(store.matchRows.map((match) => homeAwayOf(match).homeSpread)).toEqual([null, null]);
  });

  it('keeps a draft match\'s sides and the admin\'s spread when the provider swaps home and away, changing only where each side plays Game 1', async () => {
    const { service, event, store, matchesNow, field } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    store.matchRows = store.matchRows.map((match) => (withHomeAway(match, { homeSpread: match.matchNumber === 1 ? -3.5 : null })));

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [game('g1', 'Lions', 'Bears', 0), WEEK[0]] }))
      .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 1, matchNumber: 1 }] });

    // The Bears stay on side 2 and the Lions on side 1 (#2046): the Lions now play Game 1 at home.
    expect(await matchesNow()).toEqual([
      [1, field.Bears, field.Lions, KICKOFF.toISOString()],
      [2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() + 3 * HOUR).toISOString()],
    ]);
    expect(gameOneHomeAway(store, 1)).toEqual([[1, HomeAway.HOME], [2, HomeAway.AWAY]]);
    expect(store.matchRows.map((match) => homeAwayOf(match).homeSpread)).toEqual([-3.5, null]);
  });

  it('keeps a released match\'s sides when the provider swaps home and away, moving its kickoff and where each side plays Game 1', async () => {
    const { service, event, store, matchesNow, field, logger } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [game('g1', 'Lions', 'Bears', 1), WEEK[0]] }))
      .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 1, matchNumber: 1 }] });

    expect((await matchesNow())[0]).toEqual([1, field.Bears, field.Lions, new Date(KICKOFF.getTime() + HOUR).toISOString()]);
    expect(gameOneHomeAway(store, 1)).toEqual([[1, HomeAway.HOME], [2, HomeAway.AWAY]]);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('replaces a draft\'s games, an admin\'s included, when the provider\'s pairings change', async () => {
    const { service, event, field, matchesNow } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });

    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [game('g3', 'Bears', 'Packers', 1), game('g4', 'Lions', 'Vikings', 2)] });

    expect(await matchesNow()).toEqual([
      [1, field.Bears, field.Packers, new Date(KICKOFF.getTime() + HOUR).toISOString()],
      [2, field.Lions, field.Vikings, new Date(KICKOFF.getTime() + 2 * HOUR).toISOString()],
    ]);
  });

  it('moves a released week\'s kickoff for a game not yet started, and keeps its pairings and every started game\'s time', async () => {
    const { service, event, store, matchesNow, field, checked } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
    // The week's first game kicked off.
    store.matchRows = store.matchRows.map((match) => (match.matchNumber === 1 ? { ...match, status: MatchStatus.IN_PROGRESS } : match));

    const flexed = [game('g1', 'Bears', 'Lions', 5), game('g2', 'Packers', 'Vikings', 8), game('g9', 'Bears', 'Vikings', 9)];
    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: flexed }))
      .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 1, matchNumber: 2 }] });

    expect(await matchesNow()).toEqual([
      [1, field.Bears, field.Lions, KICKOFF.toISOString()],
      [2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() + 8 * HOUR).toISOString()],
    ]);
    // The added pairing fits no match of the week, whose matches all have their teams: the event's GAMES_UNPLACED.
    expect(checked.filter((check) => check.kind === 'GAMES_UNPLACED').at(-1)).toEqual({ kind: 'GAMES_UNPLACED', found: true });
  });

  it('raises the event\'s GAMES_UNPLACED for a game the feed adds to a released week event instead of adding it, since the week\'s games are fixed once released and a week plays no knockout round', async () => {
    const { service, event, store, matchesNow, field, checked } = setup({ slotKind: SlotKind.WEEK });
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [game('g1', 'Bears', 'Lions', 0)] });
    await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK }))
      .resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });

    expect(await matchesNow()).toEqual([[1, field.Bears, field.Lions, KICKOFF.toISOString()]]);
    expect(checked.filter((check) => check.kind === 'GAMES_UNPLACED').at(-1)).toEqual({ kind: 'GAMES_UNPLACED', found: true });
  });

  it('keeps a released week\'s kickoff a root admin entered while the feed sends none or its day only, and closes the entry unflagged when the feed\'s timed kickoff is the same instant', async () => {
    const { service, event, store, matchesNow, released, flagged } = setup({ entered: ['g1'] });
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
    const gameOneKickoff = async () => (await matchesNow()).find(([matchNumber]) => matchNumber === 1)?.[3];
    const withGameOne = (scheduledAt: ProviderScheduledGame['scheduledAt']) => [WEEK[0], { ...game('g1', 'Bears', 'Lions', 0), scheduledAt }];

    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: withGameOne(null) });
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: withGameOne(dateOnly(new Date(KICKOFF.getTime() - 20 * HOUR))) });
    expect(await gameOneKickoff()).toBe(KICKOFF.toISOString());
    expect(released).toEqual([]);

    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: withGameOne(timed(KICKOFF)) });
    expect(await gameOneKickoff()).toBe(KICKOFF.toISOString());
    expect(released).toEqual([['g1']]);
    expect(flagged).toEqual([]);
  });

  it('moves a released week\'s kickoff to the feed\'s day only when no root admin entered it', async () => {
    const { service, event, store, matchesNow, released } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
    const day = new Date(KICKOFF.getTime() - 20 * HOUR);

    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [WEEK[0], { ...game('g1', 'Bears', 'Lions', 0), scheduledAt: dateOnly(day) }] });

    expect((await matchesNow()).find(([matchNumber]) => matchNumber === 1)?.[3]).toBe(day.toISOString());
    expect(released).toEqual([]);
  });

  it('moves a released week\'s postponed game to the provider\'s new kickoff, leaving it postponed', async () => {
    const { service, event, store, matchesNow, field } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
    store.matchRows = store.matchRows.map((match) => (match.matchNumber === 2 ? { ...match, status: MatchStatus.POSTPONED } : match));

    const rescheduled = [game('g1', 'Bears', 'Lions', 0), game('g2', 'Packers', 'Vikings', 26)];
    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: rescheduled }))
      .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 1, matchNumber: 2 }] });

    expect(await matchesNow()).toContainEqual([2, field.Packers, field.Vikings, new Date(KICKOFF.getTime() + 26 * HOUR).toISOString()]);
    expect(store.matchRows.find((match) => match.matchNumber === 2)?.status).toBe(MatchStatus.POSTPONED);
  });

  it('reports a released week whose kickoffs all match as unchanged', async () => {
    const { service, event, store } = setup();
    await service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK });
    await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK }))
      .resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });
  });

  it('leaves the games unloaded, and says which teams, while a team is not in the field yet', async () => {
    const { service, event, logger, matchesNow } = setup();

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: [...WEEK, game('g5', 'Bears', 'Saints', 6)] }))
      .resolves.toMatchObject({ outcome: 'SKIPPED', reason: 'TEAMS_NOT_IN_FIELD' });

    expect(await matchesNow()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ missingTeams: ['team-Saints'] }), expect.any(String));
  });

  it.each([
    ['an event that no longer exists', { sportEventId: 'an-event-not-in-the-store' }, 'NO_EVENT'],
    ['an event of a league not synced', { synced: false }, 'NOT_SYNCED'],
    ['a completed event', { status: SportEventStatus.COMPLETED }, 'FINISHED'],
    ['a cancelled event', { status: SportEventStatus.CANCELLED }, 'FINISHED'],
  ] as const)('touches nothing for %s', async (_label, options, reason) => {
    const { service, event, matchesNow } = setup('status' in options || 'synced' in options ? options : {});
    const sportEventId = 'sportEventId' in options ? options.sportEventId : event.id;

    await expect(service.syncGames({ sportEventId, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK })).resolves.toMatchObject({ outcome: 'SKIPPED', reason });
    expect(await matchesNow()).toEqual([]);
  });

  it('touches nothing for an event whose slots are all FIELD, so it plays no matches', async () => {
    const { service, event } = setup();
    event.slotDefinitions = sportEventSlots(Sport.GOLF);

    await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK }))
      .resolves.toMatchObject({ outcome: 'SKIPPED', reason: 'PLAYS_NO_GAMES' });
  });

  describe('a slate a domain rule refuses (#3061)', () => {
    it('answers REFUSED and raises the event\'s GAMES_NOT_SYNCED finding, rather than failing the field sync it runs in', async () => {
      const { service, event, bracket, checked } = setup();
      jest.spyOn(bracket, 'loadBracket').mockRejectedValueOnce(new CodedError('BRACKET_INVALID', 'The bracket cannot be loaded: a team plays itself.'));

      await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK }))
        .resolves.toMatchObject({ outcome: 'REFUSED', sportEventId: event.id, code: 'BRACKET_INVALID', message: 'The bracket cannot be loaded: a team plays itself.' });
      expect(checked).toEqual([{ kind: 'GAMES_NOT_SYNCED', found: true }]);
    });

    it('resolves the event\'s GAMES_NOT_SYNCED finding once a slate is not refused', async () => {
      const { service, event, checked } = setup();

      await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK }))
        .resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 2 });
      expect(checked.filter((check) => check.kind === 'GAMES_NOT_SYNCED')).toEqual([{ kind: 'GAMES_NOT_SYNCED', found: false }]);
    });

    it('throws any other failure, raising no finding, so the field sync rolls back and runs again', async () => {
      const { service, event, bracket, checked } = setup();
      jest.spyOn(bracket, 'loadBracket').mockRejectedValueOnce(new Error('The connection dropped'));

      await expect(service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games: WEEK })).rejects.toThrow('The connection dropped');
      expect(checked).toEqual([]);
    });
  });

  describe('a fixed-shape playoff', () => {
    // One conference of an NFL-style postseason: seeds 2 to 7 play the Wild Card, the 1 seed waits
    // in the reseeded Divisional round, whose two winners meet in the final.
    const SEEDS: readonly number[] = [1, 2, 3, 4, 5, 6, 7];
    const roundDefault = (roundNumber: number) => new Date(KICKOFF.getTime() - 2 * HOUR + (roundNumber - 1) * 24 * HOUR);
    const team = (seed: number) => `seed-${seed}`;

    function playoffSetup({ status = SportEventStatus.DRAFT, slotIndexOfRound = (roundNumber: number) => roundNumber - 1 }: { status?: Status; slotIndexOfRound?: (roundNumber: number) => number } = {}) {
      const playoffHolds = kickoffHolds();
      const store = new InMemorySportEvents();
      const sport = store.addSport(Sport.FOOTBALL);
      const league = store.addSportLeague(sport.id, 'NFL');
      const event = store.addEvent({
        sportLeagueId: league.id,
        sport: Sport.FOOTBALL,
        status,
        providerRef: { providerCode: PROVIDER, externalId: POSTSEASON_EVENT },
        syncProviderCode: PROVIDER,
      });
      // A day apart from two hours before the first kickoff, as a provider event's rounds are made.
      // Its postseason slots reseed, the last its FINAL (#2006).
      const slots = store.addRoundSlots(event.id, [SlotKind.QUARTERFINAL, SlotKind.SEMIFINAL, SlotKind.FINAL].map((slotKind) => ({ slotKind, pairing: SlotPairing.RESEEDED })));
      // Its FINAL's definition says neutral site (#2154), as the Super Bowl's does.
      store.neutralSiteSlots.add(slots[2]);
      void store.addRounds(event.id, [1, 2, 3].map((roundNumber) => ({ roundNumber, scheduledDate: roundDefault(roundNumber) })), (roundNumber) => slots[slotIndexOfRound(roundNumber)]);
      // Each round's games name it by the provider's code, which its Season slot maps (#2442).
      store.feedScopes.set(event.id, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026', eventGrouping: EventGrouping.ONE_EVENT, dateWindow: null, gameExternalIds: [], weeks: [], windows: [], seasonTypes: [], slotPlaces: slots.map((seasonSlotId, index) => ({ seasonSlotId, place: post(index + 1) })) });
      const field = new Map(SEEDS.map((seed) => {
        const participant = store.addParticipant(sport.id, `Seed ${seed}`, { participantType: 'TEAM' });
        void store.mappingRepo().bind({ participantId: participant.id, sportLeagueId: participant.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: team(seed), participantType: 'TEAM', mappedAt: KICKOFF });
        return [seed, store.addToField(event.id, participant.id, { seedNumber: seed }).id] as const;
      }));
      const rowOf = (seed: number) => field.get(seed) ?? '';
      // The bracket a root admin seated: the draft loads it, whatever games the provider sends.
      let seatedShape: readonly SeatedMatch[] = SEATED;
      const seatBracket = (shape: readonly SeatedMatch[]) => {
        seatedShape = shape;
      };
      const seats = {
        seatedBracket: () => Promise.resolve({ kind: 'SEATED' as const, bracket: seatedShape.map((match) => bracketInputOf(match, rowOf)), fieldSeats: null }),
        followLoadedBracket: () => Promise.resolve(), isSeatsFed: () => Promise.resolve(false),
      };
      let sequence = 0;
      const bracket = new SportEventBracketService({ years: OPEN_CHAMPIONSHIP_YEARS, derivations: recordingDerivations(), now: () => new Date(), ...NO_BRACKET_SEATS, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE, domainEvents: testDomainEvents(),
        sportEvents: store.sportEventRepo(),
        rounds: store.roundRepo(),
        field: store.fieldRepo(),
        matches: store.matchRepo(),
        ...store.gameReaders(),
        contests: { recheckRemindersOnEvent: jest.fn<ContestRepository['recheckRemindersOnEvent']>().mockResolvedValue(undefined) },
        ...NO_PICKS_ON_EVENT,
        newId: () => {
          sequence += 1;
          return `match-${sequence}`;
        },
      });
      const logger = fakeLogger();
      const service = calledVia(new ProviderGameSlateService({
    derivations: recordingDerivations(),
        unitOfWork: passThroughUnitOfWork,
        sportEvents: store.sportEventRepo(),
        eventSeasons: store.eventSeasons(),
        eventGames: store.eventGames(),
        games: store.gameRepo(),
        field: store.fieldRepo(),
        mappings: store.mappingRepo(),
        seats,
        bracket,
        rounds: new SportEventRoundService({ years: OPEN_CHAMPIONSHIP_YEARS, rounds: store.roundRepo() }),
        overrides: kickoffHolds().overrides,
        findings: playoffHolds.findings,
        now: () => KICKOFF,
        domainEvents: testDomainEvents(),
        logger,
      }), viaJobHandler);
      const sync = (games: readonly ProviderScheduledGame[]) =>
        service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: POSTSEASON_EVENT, unreadGames: [], games });
      const sides = () => store.matchRows
        .slice()
        .sort(compareMatchPlaces)
        .map((match) => [match.roundNumber, match.matchNumber, homeAwayOf(match).homeSportEventParticipantId, homeAwayOf(match).awaySportEventParticipantId]);
      /** Round 1 played: the 2 and 4 seeds win at home, the 6 seed wins away. */
      const playWildCard = () => {
        const winners = new Map([[1, MatchSide.HOME], [2, MatchSide.AWAY], [3, MatchSide.HOME]]);
        store.matchRows = store.matchRows.map((match) => {
          const winnerSide = match.roundNumber === 1 ? winners.get(match.matchNumber) : undefined;
          return winnerSide === undefined ? match : withHomeAway(match, { status: MatchStatus.COMPLETED, winnerSide, homeScore: 20, awayScore: 17 });
        });
      };
      const roundDates = async () => (await store.roundRepo().findBySportEvent(event.id))
        .map((round) => [round.roundNumber, round.scheduledDate.toISOString()]);
      return { store, event, slots, rowOf, bracket, service, logger, sync, seatBracket, sides, playWildCard, roundDates, checked: playoffHolds.checked };
    }

    /** A seated match: its place, its two seeds (null while not known), and where its winner goes. */
    interface SeatedMatch { roundNumber: number; matchNumber: number; home: number | null; away: number | null; scheduledDate: Date | null; advancesTo: BracketMatchInput['advancesTo'] }
    const slot = (matchNumber: number, roundNumber: number, home: number | null, away: number | null, fill: Partial<SeatedMatch> = {}): SeatedMatch => ({
      matchNumber, roundNumber, home, away, scheduledDate: null, advancesTo: null, ...fill,
    });
    const bracketInputOf = (match: SeatedMatch, rowOf: (seed: number) => string): BracketMatchInput => {
      // The final at a neutral site, as its slot says (#2154), where neither side is home or away.
      const isNeutralSite = match.roundNumber === 3;
      return {
      roundNumber: match.roundNumber,
      matchNumber: match.matchNumber,
      sides: [
        { sideNumber: sideNumberOfMatchSide(MatchSide.HOME), sportEventParticipantId: match.home === null ? null : rowOf(match.home), homeAway: isNeutralSite ? HomeAway.NONE : HomeAway.HOME },
        { sideNumber: sideNumberOfMatchSide(MatchSide.AWAY), sportEventParticipantId: match.away === null ? null : rowOf(match.away), homeAway: isNeutralSite ? HomeAway.NONE : HomeAway.AWAY },
      ],
      isNeutralSite,
      scheduledDate: match.scheduledDate,
      advancesTo: match.advancesTo,
      };
    };
    const SEATED: readonly SeatedMatch[] = [
      slot(1, 1, 2, 7, { scheduledDate: KICKOFF }),
      slot(2, 1, 3, 6, { scheduledDate: KICKOFF }),
      slot(3, 1, 4, 5, { scheduledDate: KICKOFF }),
      // Each round numbers its games from 1 (#2161).
      slot(1, 2, 1, null, { advancesTo: { roundNumber: 3, matchNumber: 1, sideNumber: sideNumberOfMatchSide(MatchSide.HOME) } }),
      slot(2, 2, null, null, { advancesTo: { roundNumber: 3, matchNumber: 1, sideNumber: sideNumberOfMatchSide(MatchSide.AWAY) } }),
      slot(1, 3, null, null),
    ];
    const playoffGame = (id: string, roundNumber: number, home: number, away: number, hoursAfterKickoff = 0): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }],
      slotPlace: post(roundNumber),
      teams: { homeExternalId: team(home), awayExternalId: team(away) },
      scheduledAt: timed(new Date(KICKOFF.getTime() + hoursAfterKickoff * HOUR)),
    });
    const WILD_CARD = [playoffGame('w1', 1, 2, 7), playoffGame('w2', 1, 3, 6), playoffGame('w3', 1, 4, 5)];

    describe('a game the feed lists before its teams are known (#3252)', () => {
      const FINAL_KICKOFF = new Date('2027-02-14T23:30:00.000Z');
      const listed = (id: string, roundNumber: number): ProviderScheduledGame => ({ games: [{ providerGameId: id, gameNumber: 1 }], slotPlace: post(roundNumber), teams: null, scheduledAt: timed(FINAL_KICKOFF) });
      const kickoffsOf = (store: InMemorySportEvents, roundNumber: number) => store.matchRows
        .filter((match) => match.roundNumber === roundNumber)
        .sort(compareMatchPlaces)
        .map((match) => match.scheduledDate?.toISOString() ?? null);

      it('gives a round\'s only match, both its sides still to be set, the kickoff of the one game the feed places in that round, at its neutral site with no side set', async () => {
        const { sync, store } = playoffSetup();
        await sync(WILD_CARD);

        await sync([...WILD_CARD, listed('final', 3)]);

        expect(kickoffsOf(store, 3)).toEqual([FINAL_KICKOFF.toISOString()]);
        const final = expectDefined(store.matchRows.find((match) => match.roundNumber === 3));
        expect([matchIsNeutralSite(final), homeAwayOf(final).homeSportEventParticipantId, homeAwayOf(final).awaySportEventParticipantId]).toEqual([true, null, null]);
      });

      it('leaves a round\'s only match its timed kickoff when the feed lists the game with a day only, and takes the feed\'s timed listing (#3063)', async () => {
        const { sync, store } = playoffSetup();
        await sync(WILD_CARD);
        const dayOnly: ProviderScheduledGame = { ...listed('final', 3), scheduledAt: dateOnly(new Date('2027-02-14T00:00:00.000Z')) };

        await sync([...WILD_CARD, listed('final', 3)]);
        await sync([...WILD_CARD, dayOnly]);
        expect(kickoffsOf(store, 3)).toEqual([FINAL_KICKOFF.toISOString()]);

        const later = new Date(FINAL_KICKOFF.getTime() + HOUR);
        await sync([...WILD_CARD, { ...listed('final', 3), scheduledAt: timed(later) }]);
        expect(kickoffsOf(store, 3)).toEqual([later.toISOString()]);
      });

      it('gives nothing to a round of several matches: the feed does not say which match the time belongs to', async () => {
        const { sync, store } = playoffSetup();
        await sync(WILD_CARD);

        await sync([...WILD_CARD, listed('divisional-1', 2), listed('divisional-2', 2)]);

        expect(kickoffsOf(store, 2)).toEqual([null, null]);
      });

      it('gives nothing when two teamless games claim a round of one match, or for a game no round of the event takes', async () => {
        const { sync, store } = playoffSetup();
        await sync(WILD_CARD);

        await sync([...WILD_CARD, listed('final', 3), listed('final-again', 3), listed('elsewhere', 9)]);

        expect(kickoffsOf(store, 3)).toEqual([null]);
      });

      it('gives nothing to a round\'s only match once one of its sides is set: the feed then lists the game with its teams', async () => {
        const { sync, store, event, rowOf } = playoffSetup();
        await sync(WILD_CARD);
        await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
        store.matchRows = store.matchRows.map((match) => (match.roundNumber === 3 ? withHomeAway(match, { homeSportEventParticipantId: rowOf(1) }) : match));

        await sync([...WILD_CARD, listed('final', 3)]);

        expect(kickoffsOf(store, 3)).toEqual([null]);
      });
    });

    it('loads a seated draft playoff\'s whole bracket from its seats, first round to final, with its links and no seed group, only the final at a neutral site as its slot says', async () => {
      const { sync, sides, rowOf, store, event } = playoffSetup();

      await expect(sync(WILD_CARD)).resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 6 });

      expect(sides()).toEqual([
        [1, 1, rowOf(2), rowOf(7)], [1, 2, rowOf(3), rowOf(6)], [1, 3, rowOf(4), rowOf(5)],
        [2, 1, rowOf(1), null], [2, 2, null, null], [3, 1, null, null],
      ]);
      const at = (roundNumber: number, matchNumber: number) => store.matchRows.find((match) => isAtPlace(match, { roundNumber, matchNumber }));
      expect(at(2, 1)?.advancesToMatchId).toBe(at(3, 1)?.id);
      expect(homeAwayOf(expectDefined(at(2, 2))).advancesToSide).toBe(MatchSide.AWAY);
      expect(at(3, 1)).toMatchObject({ seedGroupId: null });
      expect(matchIsNeutralSite(expectDefined(at(3, 1)))).toBe(true);
      expect(matchIsNeutralSite(expectDefined(at(1, 1)))).toBe(false);
      expect(at(1, 1)).toMatchObject({ seedGroupId: null, advancesToMatchId: null });
    });

    it('gives a seated draft playoff\'s first-round matches their games\' kickoffs on its first load, the seats giving none', async () => {
      const { sync, store } = playoffSetup();

      await sync([playoffGame('w1', 1, 2, 7, 3), playoffGame('w2', 1, 3, 6, 1), playoffGame('w3', 1, 4, 5, 5)]);

      const firstRound = store.matchRows.filter((match) => match.roundNumber === 1).sort((left, right) => left.matchNumber - right.matchNumber);
      expect(firstRound.map((match) => match.scheduledDate?.toISOString() ?? null)).toEqual([3, 1, 5].map((hours) => new Date(KICKOFF.getTime() + hours * HOUR).toISOString()));
    });

    it('gives a seated draft playoff\'s first-round matches their kickoffs on its first load from games the feed names no round for, found by the pair each seat holds', async () => {
      const { sync, store } = playoffSetup();
      const unplaced = (game: ProviderScheduledGame): ProviderScheduledGame => ({ games: game.games, teams: game.teams, scheduledAt: game.scheduledAt });

      await sync([playoffGame('w1', 1, 2, 7, 3), playoffGame('w2', 1, 3, 6, 1), playoffGame('w3', 1, 4, 5, 5)].map(unplaced));

      const firstRound = store.matchRows.filter((match) => match.roundNumber === 1).sort((left, right) => left.matchNumber - right.matchNumber);
      expect(firstRound.map((match) => match.scheduledDate?.toISOString() ?? null)).toEqual([3, 1, 5].map((hours) => new Date(KICKOFF.getTime() + hours * HOUR).toISOString()));
    });

    it('gives a seated draft playoff\'s first-round matches their kickoffs from games the feed marks as the postseason with no round, found by the pair each seat holds (#3214)', async () => {
      const { sync, store } = playoffSetup();
      const markedPostseason = (game: ProviderScheduledGame): ProviderScheduledGame => ({ ...game, slotPlace: post() });

      await sync([playoffGame('w1', 1, 2, 7, 3), playoffGame('w2', 1, 3, 6, 1), playoffGame('w3', 1, 4, 5, 5)].map(markedPostseason));

      const firstRound = store.matchRows.filter((match) => match.roundNumber === 1).sort((left, right) => left.matchNumber - right.matchNumber);
      expect(firstRound.map((match) => match.scheduledDate?.toISOString() ?? null)).toEqual([3, 1, 5].map((hours) => new Date(KICKOFF.getTime() + hours * HOUR).toISOString()));
    });

    it('dates each round of a loaded playoff by its earliest kickoff, and leaves a round with no kickoff yet where it is', async () => {
      const { sync, seatBracket, roundDates } = playoffSetup();
      seatBracket(SEATED.map((match) => (match.roundNumber === 1 ? { ...match, scheduledDate: new Date(KICKOFF.getTime() + match.matchNumber * HOUR) } : match)));

      await sync([playoffGame('w1', 1, 2, 7, 3), playoffGame('w2', 1, 3, 6, 1), playoffGame('w3', 1, 4, 5, 5)]);

      expect(await roundDates()).toEqual([
        [1, new Date(KICKOFF.getTime() + HOUR).toISOString()],
        [2, roundDefault(2).toISOString()],
        [3, roundDefault(3).toISOString()],
      ]);
    });

    it('keeps a seated draft bracket and only moves a Wild Card kickoff the provider moved', async () => {
      const { sync, store, event } = playoffSetup();
      await sync(WILD_CARD);
      const idsBefore = store.matchRows.map((match) => match.id);

      await expect(sync([playoffGame('w1', 1, 2, 7, 2), WILD_CARD[1], WILD_CARD[2]] as ProviderScheduledGame[]))
        .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 1, matchNumber: 1 }] });
      expect(store.matchRows.map((match) => match.id)).toEqual(idsBefore);
    });

    it('reloads a draft bracket when its seats change who plays whom', async () => {
      const { sync, seatBracket, sides, rowOf, event } = playoffSetup();
      await sync(WILD_CARD);
      seatBracket(SEATED.map((match) => (isAtPlace(match, { roundNumber: 1, matchNumber: 2 }) ? slot(2, 1, 3, 5, { scheduledDate: KICKOFF })
        : isAtPlace(match, { roundNumber: 1, matchNumber: 3 }) ? slot(3, 1, 4, 6, { scheduledDate: KICKOFF }) : match)));

      await expect(sync([])).resolves.toMatchObject({ outcome: 'LOADED', sportEventId: event.id, matchCount: 6 });
      expect(sides().slice(1, 3)).toEqual([[1, 2, rowOf(3), rowOf(5)], [1, 3, rowOf(4), rowOf(6)]]);
    });

    it('places a released playoff\'s reseeded round from the provider\'s games once the round before is played, taking their kickoffs', async () => {
      const { sync, sides, rowOf, store, event, playWildCard, roundDates } = playoffSetup();
      await sync(WILD_CARD);
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      playWildCard();

      // The 1 seed hosts the worst seed left (the 6), and the 2 hosts the 4.
      const divisional = [playoffGame('d1', 2, 1, 6, 168), playoffGame('d2', 2, 2, 4, 170)];
      await expect(sync([...WILD_CARD, ...divisional]))
        .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 2, matchNumber: 1 }, { roundNumber: 2, matchNumber: 2 }] });

      expect(sides().slice(3, 5)).toEqual([[2, 1, rowOf(1), rowOf(6)], [2, 2, rowOf(2), rowOf(4)]]);
      const kickoffs = store.matchRows
        .filter((match) => match.roundNumber === 2)
        .sort((left, right) => left.matchNumber - right.matchNumber)
        .map((match) => [match.matchNumber, match.scheduledDate?.toISOString()]);
      expect(kickoffs).toEqual([[1, new Date(KICKOFF.getTime() + 168 * HOUR).toISOString()], [2, new Date(KICKOFF.getTime() + 170 * HOUR).toISOString()]]);
      expect((await roundDates())[1]).toEqual([2, new Date(KICKOFF.getTime() + 168 * HOUR).toISOString()]);
    });

    it('links a reseeded round\'s games by the round the feed places them in and their teams, though they kick off before the placement set the sides: the stated round is their identity (#3734)', async () => {
      const { sync, store, event, playWildCard } = playoffSetup();
      await sync(WILD_CARD);
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      playWildCard();

      await sync([...WILD_CARD, playoffGame('d1', 2, 1, 6, 168), playoffGame('d2', 2, 2, 4, 170)]);

      const divisional = (await store.matchRepo().findResultsBySportEvent(event.id)).filter((match) => match.roundNumber === 2);
      const games = await store.gameRepo().findBySportEvent(event.id, PROVIDER);
      // The placement set the sides now, after the kickoffs the provider lists.
      for (const match of divisional) {
        const setAt = Math.max(...match.sides.map((side) => side.teamSetAt?.getTime() ?? 0));
        expect(match.scheduledDate?.getTime()).toBeLessThan(setAt);
      }
      expect(games.filter(({ game }) => divisional.some((match) => match.id === game.sportEventRoundMatchId)).map(({ externalId }) => externalId).sort((left, right) => String(left).localeCompare(String(right)))).toEqual(['d1', 'd2']);
    });

    it('places each coded game in the round of the slot its code maps to, never by a round the feed counts, and leaves out a game whose code maps no slot', async () => {
      const { sync, sides, rowOf, store, event, slots, playWildCard } = playoffSetup();
      store.feedScopes.set(event.id, {
        providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026', eventGrouping: EventGrouping.ONE_EVENT, dateWindow: null, gameExternalIds: [], weeks: [], windows: [], seasonTypes: [],
        slotPlaces: [{ seasonSlotId: slots[0], place: post(1) }, { seasonSlotId: slots[1], place: post(2) }, { seasonSlotId: slots[2], place: post(5) }],
      });
      // A coded game as the feed sends it: its code, and the round the feed counted, which is ignored.
      const coded = (game: ProviderScheduledGame, slotPlace: ProviderPlace): ProviderScheduledGame => ({ ...game, slotPlace });
      await sync(WILD_CARD);
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      playWildCard();

      // The feed counted the Divisional games as round 1 (their week was the first it had with both
      // teams), and sent a game under a code no slot maps; the codes alone say where each is.
      const divisional = [coded(playoffGame('d1', 1, 1, 6, 168), post(2)), coded(playoffGame('d2', 1, 2, 4, 170), post(2))];
      await expect(sync([...WILD_CARD.map((game) => coded(game, post(1))), ...divisional, coded(playoffGame('x1', 1, 3, 5, 200), post(4))]))
        .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 2, matchNumber: 1 }, { roundNumber: 2, matchNumber: 2 }] });

      expect(sides().slice(3, 5)).toEqual([[2, 1, rowOf(1), rowOf(6)], [2, 2, rowOf(2), rowOf(4)]]);
      expect(sides().filter(([roundNumber]) => roundNumber === 1)).toHaveLength(3);
    });

    it('leaves out a coded game whose code maps a Season slot that spans several rounds, never picking one of them', async () => {
      // The first slot plays rounds 1 and 2 here, so its code names no one round.
      const { sync, sides, store, event, slots, playWildCard } = playoffSetup({ slotIndexOfRound: (roundNumber) => (roundNumber === 3 ? 2 : 0) });
      store.feedScopes.set(event.id, {
        providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026', eventGrouping: EventGrouping.ONE_EVENT, dateWindow: null, gameExternalIds: [], weeks: [], windows: [], seasonTypes: [],
        slotPlaces: [{ seasonSlotId: slots[0], place: post(2) }],
      });
      const coded = (game: ProviderScheduledGame, slotPlace: ProviderPlace): ProviderScheduledGame => ({ ...game, slotPlace });
      await sync(WILD_CARD);
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      playWildCard();
      const before = sides();

      await expect(sync([...WILD_CARD, coded(playoffGame('d1', 1, 1, 6, 168), post(2)), coded(playoffGame('d2', 1, 2, 4, 170), post(2))]))
        .resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });

      expect(sides()).toEqual(before);
    });

    it('leaves a released reseeded round unplaced, and raises the event\'s GAMES_UNPLACED, when the provider pairs its teams differently from the reseed', async () => {
      const { sync, sides, store, event, playWildCard, checked } = playoffSetup();
      await sync(WILD_CARD);
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      playWildCard();

      await expect(sync([...WILD_CARD, playoffGame('d1', 2, 1, 4, 168), playoffGame('d2', 2, 2, 6, 170)]))
        .resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });

      expect(sides().slice(3, 5)).toEqual([[2, 1, expect.any(String), null], [2, 2, null, null]]);
      expect(checked.filter((check) => check.kind === 'GAMES_UNPLACED').at(-1)).toEqual({ kind: 'GAMES_UNPLACED', found: true });
    });

    it('waits to place a reseeded round until every game of the round before has its result', async () => {
      const { sync, sides, store, event, bracket } = playoffSetup();
      await sync(WILD_CARD);
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      const propose = jest.spyOn(bracket, 'proposeOpenRound');

      await expect(sync([...WILD_CARD, playoffGame('d1', 2, 1, 6, 168), playoffGame('d2', 2, 2, 4, 170)]))
        .resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });
      expect(propose).not.toHaveBeenCalled();
      expect(sides()[4]).toEqual([2, 2, null, null]);
    });
  });

  describe('a tournament with no seats, whose group matchdays the feed places by window (#2241)', () => {
    // A soccer tournament's one event: three group matchdays, each a date-window slot, then a
    // knockout round whose games the feed names by their place. No seat holds a team.
    const DAY = 24 * HOUR;
    const TOURNAMENT_EVENT = 'worldcup-2026';
    const SIDES = ['Argentina', 'Brazil', 'France', 'Japan'] as const;
    const windowOf = (matchday: number) => ({ startsAt: new Date(KICKOFF.getTime() + (matchday - 1) * 2 * DAY), endsAt: new Date(KICKOFF.getTime() + matchday * 2 * DAY) });

    type Field = Record<(typeof SIDES)[number], string>;
    function tournamentSetup({ seats = () => NO_SEATS, knockout = [SlotKind.ROUND_OF_32] }: {
      /** The event's seats, given its field rows; none unless given. */
      seats?: (field: Field) => ProviderGameSlateDepsSeats;
      /** The knockout rounds after the three group matchdays, the first named by the feed's place. */
      knockout?: readonly SlotKind[];
    } = {}) {
      const store = new InMemorySportEvents();
      const sport = store.addSport(Sport.SOCCER);
      const league = store.addSportLeague(sport.id, 'FIFA World Cup');
      const event = store.addEvent({ sportLeagueId: league.id, sport: Sport.SOCCER, status: SportEventStatus.DRAFT, providerRef: { providerCode: PROVIDER, externalId: TOURNAMENT_EVENT }, syncProviderCode: PROVIDER,
        // A synced event's id is a uuid, as the scores sync its late-placed games queue names it by (#3278).
        id: randomUUID() });
      const kinds = [SlotKind.WEEK, SlotKind.WEEK, SlotKind.WEEK, ...knockout];
      const slots = store.addRoundSlots(event.id, kinds.map((slotKind) => ({ slotKind })));
      void store.addRounds(event.id, kinds.map((_kind, index) => ({ roundNumber: index + 1, scheduledDate: KICKOFF })), (roundNumber) => slots[roundNumber - 1]);
      store.feedScopes.set(event.id, {
        providerLeague: balldontlieLeague('worldcup'), providerSeasonId: '2026', eventGrouping: EventGrouping.ONE_EVENT, seasonTypes: [], weeks: [],
        dateWindow: { span: { startsAt: windowOf(1).startsAt, endsAt: windowOf(3).endsAt } }, gameExternalIds: [],
        windows: [1, 2, 3].map((matchday) => ({ seasonSlotId: slots[matchday - 1], window: windowOf(matchday) })),
        slotPlaces: [{ seasonSlotId: slots[3], place: post(2) }],
      });
      const field = Object.fromEntries(SIDES.map((name) => {
        const side = store.addParticipant(sport.id, name, { participantType: 'TEAM' });
        void store.mappingRepo().bind({ participantId: side.id, sportLeagueId: side.sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, externalId: `team-${name}`, participantType: 'TEAM', mappedAt: KICKOFF });
        return [name, store.addToField(event.id, side.id).id];
      })) as Field;
      let sequence = 0;
      const bracket = new SportEventBracketService({ years: OPEN_CHAMPIONSHIP_YEARS, derivations: recordingDerivations(), now: () => new Date(), ...NO_BRACKET_SEATS, ...UNCONTENDED_EVENT_ROWS, ...NO_HELD_MATCHES, ...UTC_BRACKET_LOCK_RULE, domainEvents: testDomainEvents(),
        sportEvents: store.sportEventRepo(),
        rounds: store.roundRepo(),
        field: store.fieldRepo(),
        matches: store.matchRepo(),
        ...store.gameReaders(),
        contests: { recheckRemindersOnEvent: jest.fn<ContestRepository['recheckRemindersOnEvent']>().mockResolvedValue(undefined) },
        ...NO_PICKS_ON_EVENT,
        newId: () => {
          sequence += 1;
          return `match-${sequence}`;
        },
      });
      const service = calledVia(new ProviderGameSlateService({
    derivations: recordingDerivations(),
        unitOfWork: passThroughUnitOfWork,
        sportEvents: store.sportEventRepo(),
        eventSeasons: store.eventSeasons(),
        eventGames: store.eventGames(),
        games: store.gameRepo(),
        field: store.fieldRepo(),
        mappings: store.mappingRepo(),
        seats: seats(field),
        bracket,
        rounds: new SportEventRoundService({ years: OPEN_CHAMPIONSHIP_YEARS, rounds: store.roundRepo() }),
        overrides: kickoffHolds().overrides,
        findings: kickoffHolds().findings,
        now: () => KICKOFF,
        domainEvents: testDomainEvents(),
        logger: fakeLogger(),
      }), viaJobHandler);
      const sync = (games: readonly ProviderScheduledGame[]) => service.syncGames({ sportEventId: event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: TOURNAMENT_EVENT, unreadGames: [], games });
      const rows = () => store.matchRows.slice().sort(compareMatchPlaces)
        .map((match) => [match.roundNumber, match.matchNumber, homeAwayOf(match).homeSportEventParticipantId, homeAwayOf(match).awaySportEventParticipantId]);
      return { store, event, field, sync, rows };
    }

    /** A group match: no place in the feed, kicking off this many hours after the first matchday opens. */
    const groupMatch = (id: string, home: string, away: string, hoursIn: number): ProviderScheduledGame => ({
      games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: `team-${home}`, awayExternalId: `team-${away}` }, scheduledAt: timed(new Date(KICKOFF.getTime() + hoursIn * HOUR)),
    });
    const GROUP_STAGE = [
      groupMatch('m1', 'Argentina', 'Brazil', 2), groupMatch('m2', 'France', 'Japan', 5),
      groupMatch('m3', 'Argentina', 'France', 50), groupMatch('m4', 'Brazil', 'Japan', 53),
      groupMatch('m5', 'Argentina', 'Japan', 98), groupMatch('m6', 'Brazil', 'France', 98),
    ];
    const ROUND_OF_32 = [
      { ...groupMatch('k1', 'Argentina', 'Japan', 150), slotPlace: post(2) },
      { ...groupMatch('k2', 'France', 'Brazil', 151), slotPlace: post(2) },
    ];

    it('writes a draft\'s three window-placed matchdays from the feed\'s games, each game in the window holding its kickoff, a placed game in its place\'s round though it kicks off in a window, and leaves out a game in no window', async () => {
      const { sync, rows, field } = tournamentSetup();
      const placedInWindow = { ...groupMatch('k0', 'Japan', 'Brazil', 10), slotPlace: post(2) };

      await expect(sync([...GROUP_STAGE, placedInWindow, groupMatch('late', 'Japan', 'France', 400)]))
        .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', matches: [1, 1, 2, 2, 3, 3].map((roundNumber, index) => ({ roundNumber, matchNumber: (index % 2) + 1 })).concat([{ roundNumber: 4, matchNumber: 1 }]) });

      expect(rows()).toEqual([
        [1, 1, field.Argentina, field.Brazil], [1, 2, field.France, field.Japan],
        [2, 1, field.Argentina, field.France], [2, 2, field.Brazil, field.Japan],
        [3, 1, field.Argentina, field.Japan], [3, 2, field.Brazil, field.France],
        [4, 1, field.Japan, field.Brazil],
      ]);
    });

    it('appends a released tournament\'s knockout round when its games arrive, keeping every stored group match as it was', async () => {
      const { sync, rows, store, event, field } = tournamentSetup();
      await sync(GROUP_STAGE);
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      const groupIds = store.matchRows.map((match) => match.id).sort();

      await expect(sync([...GROUP_STAGE, ...ROUND_OF_32]))
        .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 4, matchNumber: 1 }, { roundNumber: 4, matchNumber: 2 }] });

      expect(store.matchRows.filter((match) => match.roundNumber < 4).map((match) => match.id).sort()).toEqual(groupIds);
      expect(rows().filter(([roundNumber]) => roundNumber === 4)).toEqual([[4, 1, field.Argentina, field.Japan], [4, 2, field.France, field.Brazil]]);
    });

    it('writes no round from the feed for an event with bracket seats, even while they cannot be read: its bracket is its seats\' alone', async () => {
      const { sync, rows } = tournamentSetup({ seats: () => ({ seatedBracket: () => Promise.resolve({ kind: 'UNREADABLE' as const }), followLoadedBracket: () => Promise.resolve(), isSeatsFed: () => Promise.resolve(false) }) });

      await expect(sync([...GROUP_STAGE, ...ROUND_OF_32])).resolves.toMatchObject({ outcome: 'UNCHANGED' });

      expect(rows()).toEqual([]);
    });

    describe('the World Cup\'s shape: knockout seats, and three group matchdays placed by window', () => {
      // The seats lay the semifinals and the final; before the group stage ends they hold no team.
      const seatedKnockout = (teams: { home: string | null; away: string | null }[]) => (): ProviderGameSlateDepsSeats => ({
        seatedBracket: () => Promise.resolve({
          kind: 'SEATED' as const,
          fieldSeats: null,
          bracket: [
            ...teams.map(({ home, away }, index): BracketMatchInput => ({
              roundNumber: 4, matchNumber: index + 1, isNeutralSite: false, scheduledDate: null,
              sides: [{ sideNumber: sideNumberOfMatchSide(MatchSide.AWAY), sportEventParticipantId: away, homeAway: HomeAway.AWAY }, { sideNumber: sideNumberOfMatchSide(MatchSide.HOME), sportEventParticipantId: home, homeAway: HomeAway.HOME }],
              advancesTo: { roundNumber: 5, matchNumber: 1, sideNumber: sideNumberOfMatchSide(index === 0 ? MatchSide.HOME : MatchSide.AWAY) },
            })),
            {
              roundNumber: 5, matchNumber: 1, isNeutralSite: false, scheduledDate: null, advancesTo: null,
              sides: [{ sideNumber: sideNumberOfMatchSide(MatchSide.AWAY), sportEventParticipantId: null, homeAway: HomeAway.AWAY }, { sideNumber: sideNumberOfMatchSide(MatchSide.HOME), sportEventParticipantId: null, homeAway: HomeAway.HOME }],
            },
          ],
        }),
        followLoadedBracket: () => Promise.resolve(), isSeatsFed: () => Promise.resolve(false),
      });
      const EMPTY_SEATS = [{ home: null, away: null }, { home: null, away: null }];

      it('loads a draft\'s group matchdays with its seats\' empty knockout bracket, and keeps them when the filled seats load the knockout again', async () => {
        let filled: { home: string | null; away: string | null }[] = EMPTY_SEATS;
        const { sync, rows, field } = tournamentSetup({ knockout: [SlotKind.SEMIFINAL, SlotKind.FINAL], seats: (rowOf) => ({
          seatedBracket: (...args) => seatedKnockout(filled === EMPTY_SEATS ? EMPTY_SEATS : [{ home: rowOf.Argentina, away: rowOf.Japan }, { home: rowOf.France, away: rowOf.Brazil }])().seatedBracket(...args),
          followLoadedBracket: () => Promise.resolve(), isSeatsFed: () => Promise.resolve(false),
        }) });

        await expect(sync(GROUP_STAGE)).resolves.toMatchObject({ outcome: 'LOADED', matchCount: 9 });
        expect(rows()).toEqual([
          [1, 1, field.Argentina, field.Brazil], [1, 2, field.France, field.Japan],
          [2, 1, field.Argentina, field.France], [2, 2, field.Brazil, field.Japan],
          [3, 1, field.Argentina, field.Japan], [3, 2, field.Brazil, field.France],
          [4, 1, null, null], [4, 2, null, null], [5, 1, null, null],
        ]);
        // The same feed and seats load nothing again.
        await expect(sync(GROUP_STAGE)).resolves.toMatchObject({ outcome: 'UNCHANGED' });

        filled = [];
        await expect(sync(GROUP_STAGE)).resolves.toMatchObject({ outcome: 'LOADED', matchCount: 9 });
        expect(rows()).toEqual([
          [1, 1, field.Argentina, field.Brazil], [1, 2, field.France, field.Japan],
          [2, 1, field.Argentina, field.France], [2, 2, field.Brazil, field.Japan],
          [3, 1, field.Argentina, field.Japan], [3, 2, field.Brazil, field.France],
          [4, 1, field.Argentina, field.Japan], [4, 2, field.France, field.Brazil], [5, 1, null, null],
        ]);
      });

      it.each([
        { setAside: 'one no stored match holds: the filled seats load the knockout', games: [...GROUP_STAGE, { ...groupMatch('m9', 'Japan', 'France', 60), roundInPlace: 9 }], seated: true },
        { setAside: 'one a stored group match holds: nothing is reloaded, and that match is kept', games: GROUP_STAGE.map((sent) => (sent.games.some(({ providerGameId }) => providerGameId === 'm3') ? { ...sent, roundInPlace: 9 } : sent)), seated: false },
      ])('while the batch sets a game aside, $setAside (#4494)', async ({ games, seated }) => {
        let teams = EMPTY_SEATS;
        const { sync, rows, field } = tournamentSetup({ knockout: [SlotKind.SEMIFINAL, SlotKind.FINAL], seats: (rowOf) => ({
          seatedBracket: (...args) => seatedKnockout(teams === EMPTY_SEATS ? EMPTY_SEATS : [{ home: rowOf.Argentina, away: rowOf.Japan }, { home: rowOf.France, away: rowOf.Brazil }])().seatedBracket(...args),
          followLoadedBracket: () => Promise.resolve(), isSeatsFed: () => Promise.resolve(false),
        }) });
        await sync(GROUP_STAGE);
        const groupStage = rows().filter(([roundNumber]) => roundNumber !== 4 && roundNumber !== 5);

        teams = [];
        await expect(sync(games)).resolves.toMatchObject({ failedRows: [expect.objectContaining({ failureReason: SyncRowFailureReason.ROUND_NOT_IN_SLOT })] });

        expect(rows().filter(([roundNumber]) => roundNumber !== 4 && roundNumber !== 5)).toEqual(groupStage);
        expect(rows().filter(([roundNumber]) => roundNumber === 4)).toEqual(seated
          ? [[4, 1, field.Argentina, field.Japan], [4, 2, field.France, field.Brazil]]
          : [[4, 1, null, null], [4, 2, null, null]]);
      });
    });

    it('adds the games the feed places later in a matchday already written, numbered after its stored games, a team already playing that matchday included, and adds no second match for a game a stored match is (#3265)', async () => {
      const { sync, rows, store, event, field } = tournamentSetup();
      // Matchday 3's second game is not in the feed yet.
      await sync(GROUP_STAGE.slice(0, 5));
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      // It arrives kicking off before the stored one, so the slate alone would number it first.
      const late = groupMatch('m6', 'Brazil', 'France', 97);
      // A second game for Argentina, who already play matchday 3: a round of games limits nothing about how often a team plays.
      const second = groupMatch('m7', 'Argentina', 'Brazil', 99);

      await expect(sync([...GROUP_STAGE.slice(0, 5), late, second]))
        .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 3, matchNumber: 2 }, { roundNumber: 3, matchNumber: 3 }] });

      expect(rows().filter(([roundNumber]) => roundNumber === 3)).toEqual([[3, 1, field.Argentina, field.Japan], [3, 2, field.Brazil, field.France], [3, 3, field.Argentina, field.Brazil]]);
      await expect(sync([...GROUP_STAGE.slice(0, 5), late, second])).resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: event.id });
    });

    it('moves the kickoff of the match in a game\'s own round when its two teams meet twice, a group game and a knockout rematch', async () => {
      const { sync, store, event } = tournamentSetup();
      await sync(GROUP_STAGE);
      await moveEventStatus(store.sportEventRepo(), event.id, SportEventStatus.SCHEDULED);
      await sync([...GROUP_STAGE, ...ROUND_OF_32]);
      // Argentina and Japan met on matchday 3 and meet again in the Round of 32; the matchday game moves an hour.
      const moved = GROUP_STAGE.map((game) => (game.games[0].providerGameId === 'm5' ? groupMatch('m5', 'Argentina', 'Japan', 99) : game));

      await expect(sync([...moved, ...ROUND_OF_32]))
        .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: event.id, matches: [{ roundNumber: 3, matchNumber: 1 }] });

      const kickoffOf = (roundNumber: number) => expectDefined(store.matchRows.find((match) => isAtPlace(match, { roundNumber, matchNumber: 1 }))).scheduledDate;
      expect([kickoffOf(3), kickoffOf(4)]).toEqual([new Date(KICKOFF.getTime() + 99 * HOUR), new Date(KICKOFF.getTime() + 150 * HOUR)]);
    });
  });

  describe('a round of games in which a team plays more than once (#3265)', () => {
    /** A week's game with no place, as a calendar week's rating games come. */
    const weekGame = (id: string, home: string, away: string, hoursAfterKickoff: number): ProviderScheduledGame => ({ ...game(id, home, away, hoursAfterKickoff), slotPlace: reg(11) });
    // The Bears play all three; the Bears and the Lions meet twice, two days apart.
    const BUSY_WEEK = [weekGame('w1', 'Bears', 'Lions', 0), weekGame('w2', 'Bears', 'Packers', 24), weekGame('w3', 'Lions', 'Bears', 48)];
    const weekSetup = (options: { status?: Status } = {}) => setup({ slotKind: SlotKind.WEEK, ...options });
    const syncOf = (context: ReturnType<typeof setup>) => (games: readonly ProviderScheduledGame[]) =>
      context.service.syncGames({ sportEventId: context.event.id, providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [], games });
    /** Each match's number and the provider id its Game 1 holds. */
    const gameOneIds = async (context: ReturnType<typeof setup>) => {
      const held = await context.games.findBySportEvent(context.event.id, 'BALLDONTLIE');
      return context.store.matchRows.filter((match) => match.sportEventId === context.event.id).sort((left, right) => left.matchNumber - right.matchNumber)
        .map((match) => [match.matchNumber, held.find((each) => each.game.sportEventRoundMatchId === match.id && each.game.gameNumber === 1)?.externalId ?? null]);
    };

    it('loads a week with a repeated pair as one match per feed game, each Game 1 holding its own provider game id', async () => {
      const context = weekSetup();
      const { field } = context;

      await expect(syncOf(context)(BUSY_WEEK)).resolves.toMatchObject({ outcome: 'LOADED', sportEventId: context.event.id, matchCount: 3 });

      expect(await context.matchesNow()).toEqual([
        [1, field.Bears, field.Lions, KICKOFF.toISOString()],
        [2, field.Bears, field.Packers, new Date(KICKOFF.getTime() + 24 * HOUR).toISOString()],
        [3, field.Lions, field.Bears, new Date(KICKOFF.getTime() + 48 * HOUR).toISOString()],
      ]);
      expect(await gameOneIds(context)).toEqual([[1, 'w1'], [2, 'w2'], [3, 'w3']]);
    });

    it('writes nothing when a draft week with a repeated pair already holds the provider\'s games', async () => {
      const context = weekSetup();
      await syncOf(context)(BUSY_WEEK);
      const ids = context.store.matchRows.map((match) => match.id).sort();

      await expect(syncOf(context)(BUSY_WEEK)).resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: context.event.id });

      expect(context.store.matchRows.map((match) => match.id).sort()).toEqual(ids);
    });

    it('moves the kickoff of the right one of two meetings of a pair, found by the provider game id its Game holds', async () => {
      const context = weekSetup();
      await syncOf(context)(BUSY_WEEK);
      await moveEventStatus(context.store.sportEventRepo(), context.event.id, SportEventStatus.SCHEDULED);

      await expect(syncOf(context)([BUSY_WEEK[0], BUSY_WEEK[1], weekGame('w3', 'Lions', 'Bears', 50)]))
        .resolves.toMatchObject({ outcome: 'MATCHES_UPDATED', sportEventId: context.event.id, matches: [{ roundNumber: 1, matchNumber: 3 }] });

      expect((await context.matchesNow()).map(([matchNumber, , , kickoff]) => [matchNumber, kickoff])).toEqual([
        [1, KICKOFF.toISOString()],
        [2, new Date(KICKOFF.getTime() + 24 * HOUR).toISOString()],
        [3, new Date(KICKOFF.getTime() + 50 * HOUR).toISOString()],
      ]);
    });

    it('reloads a draft week none of whose games is played when the feed adds a second meeting of a pair', async () => {
      const context = weekSetup();
      await syncOf(context)([BUSY_WEEK[0]]);

      await expect(syncOf(context)([BUSY_WEEK[0], BUSY_WEEK[2]])).resolves.toMatchObject({ outcome: 'LOADED', sportEventId: context.event.id, matchCount: 2 });

      expect(await gameOneIds(context)).toEqual([[1, 'w1'], [2, 'w3']]);
    });

    it('leaves out and logs a game whose two teams hold two unmapped matches of its round, never choosing one by order', async () => {
      const context = weekSetup();
      const { field } = context;
      // An admin's week, loaded through the admin routes: the Bears and the Lions twice, neither Game holding a provider id.
      const meeting = (matchNumber: number): BracketMatchInput => ({
        roundNumber: 1, matchNumber, isNeutralSite: false, scheduledDate: KICKOFF, advancesTo: null,
        sides: [{ sideNumber: 1, sportEventParticipantId: field.Lions, homeAway: HomeAway.AWAY }, { sideNumber: 2, sportEventParticipantId: field.Bears, homeAway: HomeAway.HOME }],
      });
      await viaAdmin()(() => loadBracketOver(context.bracket, context.store.eventGames(), context.event.id, feedLoad([meeting(1), meeting(2)])));
      await moveEventStatus(context.store.sportEventRepo(), context.event.id, SportEventStatus.SCHEDULED);

      await expect(syncOf(context)([weekGame('w1', 'Bears', 'Lions', 5)])).resolves.toMatchObject({ outcome: 'UNCHANGED', sportEventId: context.event.id });

      expect((await context.matchesNow()).map(([, , , kickoff]) => kickoff)).toEqual([KICKOFF.toISOString(), KICKOFF.toISOString()]);
      expect(await gameOneIds(context)).toEqual([[1, null], [2, null]]);
      expect(context.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ ambiguousGames: ['w1'] }), expect.any(String));
    });
  });
});

describe('a Season slot that plays several of the event\'s rounds (#3653)', () => {
  // A made-up league whose one slot plays two rounds of the event, as a tennis draw's one slot plays seven.
  const SLOT_SYNC = { providerCode: PROVIDER, providerRowId: PROVIDER_ROW_ID, externalId: WEEK_EVENT, unreadGames: [] } as const;
  const inRound = (scheduled: ProviderScheduledGame, roundInPlace: number | undefined): ProviderScheduledGame => ({ ...scheduled, ...(roundInPlace !== undefined && { roundInPlace }) });
  const roundsOfMatches = (store: InMemorySportEvents) => store.matchRows
    .map((match) => [match.roundNumber, match.matchNumber, homeAwayOf(match).homeSportEventParticipantId] as const)
    .sort((left, right) => left[0] - right[0] || left[1] - right[1]);

  it('places each game in the round its round within the place names', async () => {
    const { service, event, field, store } = setup({ rounds: 2 });

    await expect(service.syncGames({ sportEventId: event.id, ...SLOT_SYNC, games: [inRound(game('g1', 'Bears', 'Lions', 0), 1), inRound(game('g2', 'Packers', 'Vikings', 48), 2)] }))
      .resolves.toMatchObject({ sportEventId: event.id });

    expect(roundsOfMatches(store)).toEqual([[1, 1, field.Bears], [2, 1, field.Packers]]);
  });

  it('leaves out a game that states no round while the rest load, raises GAMES_UNPLACED, and places it and resolves the finding once a later sync states its round', async () => {
    const { service, event, field, store, checked } = setup({ rounds: 2 });

    await expect(service.syncGames({ sportEventId: event.id, ...SLOT_SYNC, games: [inRound(game('g1', 'Bears', 'Lions', 0), 1), inRound(game('g2', 'Packers', 'Vikings', 48), undefined)] }))
      .resolves.toMatchObject({ sportEventId: event.id });
    expect(roundsOfMatches(store)).toEqual([[1, 1, field.Bears]]);
    expect(checked.filter((check) => check.kind === 'GAMES_UNPLACED')).toEqual([{ kind: 'GAMES_UNPLACED', found: true }]);

    await service.syncGames({ sportEventId: event.id, ...SLOT_SYNC, games: [inRound(game('g1', 'Bears', 'Lions', 0), 1), inRound(game('g2', 'Packers', 'Vikings', 48), 2)] });
    expect(roundsOfMatches(store)).toEqual([[1, 1, field.Bears], [2, 1, field.Packers]]);
    expect(checked.filter((check) => check.kind === 'GAMES_UNPLACED').at(-1)).toEqual({ kind: 'GAMES_UNPLACED', found: false });
  });

  const notInSlot = (externalId: string) => expect.objectContaining({ disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.ROUND_NOT_IN_SLOT, externalId });

  it('sets aside a game naming a round the slot does not have as a failed row and writes the other games, calling it neither unplaced nor a slate not synced (#4494)', async () => {
    const { service, event, field, store, checked } = setup({ rounds: 2 });

    const written = await service.syncGames({ sportEventId: event.id, ...SLOT_SYNC, games: [inRound(game('g1', 'Bears', 'Lions', 0), 1), inRound(game('g2', 'Packers', 'Vikings', 48), 3)] });

    expect(written).toMatchObject({ failedRows: [notInSlot('g2')] });
    expect(roundsOfMatches(store)).toEqual([[1, 1, field.Bears]]);
    expect(checked).not.toContainEqual({ kind: 'GAMES_NOT_SYNCED', found: true });
    expect(checked.filter((check) => check.kind === 'GAMES_UNPLACED')).toEqual([]);
  });

  it('keeps the stored match of a game that now names a round the slot does not have, its provider id included, and takes the game again once its round reads', async () => {
    const { service, event, field, store } = setup({ rounds: 2 });
    const sync = (secondRound: number) => service.syncGames({ sportEventId: event.id, ...SLOT_SYNC, games: [inRound(game('g1', 'Bears', 'Lions', 0), 1), inRound(game('g2', 'Packers', 'Vikings', 48), secondRound)] });
    await sync(2);
    const stored = store.matchRows.map((match) => match.id).sort();

    await expect(sync(3)).resolves.toMatchObject({ failedRows: [notInSlot('g2')] });
    expect(roundsOfMatches(store)).toEqual([[1, 1, field.Bears], [2, 1, field.Packers]]);
    expect(store.matchRows.map((match) => match.id).sort()).toEqual(stored);

    await expect(sync(2)).resolves.toMatchObject({ failedRows: [] });
    expect(store.matchRows.map((match) => match.id).sort()).toEqual(stored);
  });

  it('takes a game on a slot that plays one round with no round stated or with 1, and sets aside one that states 2', async () => {
    const one = setup();
    await expect(one.service.syncGames({ sportEventId: one.event.id, ...SLOT_SYNC, games: [game('g1', 'Bears', 'Lions', 0), inRound(game('g2', 'Packers', 'Vikings', 3), 1)] }))
      .resolves.toMatchObject({ outcome: 'LOADED', matchCount: 2 });
    expect(one.checked.filter((check) => check.kind === 'GAMES_UNPLACED')).toEqual([{ kind: 'GAMES_UNPLACED', found: false }]);

    const two = setup();
    await expect(two.service.syncGames({ sportEventId: two.event.id, ...SLOT_SYNC, games: [inRound(game('g1', 'Bears', 'Lions', 0), 2)] }))
      .resolves.toMatchObject({ failedRows: [notInSlot('g1')] });
    expect(two.store.matchRows).toEqual([]);
  });

  it('places a game by its round within the slot whose date window holds its start', async () => {
    const { service, event, field, store } = setup({ rounds: 2 });
    const window = { startsAt: new Date(KICKOFF.getTime() - 24 * HOUR), endsAt: new Date(KICKOFF.getTime() + 6 * 24 * HOUR) };
    store.feedScopes.set(event.id, { providerLeague: balldontlieLeague('nfl'), providerSeasonId: '2026', eventGrouping: EventGrouping.ONE_EVENT, dateWindow: null, gameExternalIds: [], weeks: [], seasonTypes: [], slotPlaces: [], windows: [{ seasonSlotId: store.eventSlotOf(event.id).id, window }] });
    const windowed = (scheduled: ProviderScheduledGame, roundInPlace: number) => ({ ...inRound(scheduled, roundInPlace), slotPlace: undefined });

    await expect(service.syncGames({ sportEventId: event.id, ...SLOT_SYNC, games: [windowed(game('g1', 'Bears', 'Lions', 0), 2), windowed(game('g2', 'Packers', 'Vikings', 3), 1)] }))
      .resolves.toMatchObject({ sportEventId: event.id });

    expect(roundsOfMatches(store)).toEqual([[1, 1, field.Packers], [2, 1, field.Bears]]);
  });
});
