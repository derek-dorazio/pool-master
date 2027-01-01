/**
 * How the owners' answers become Upcoming starts' rows and a start finding's Games (#3065, #3497,
 * #3994). Each owner's read is proved against Postgres in upcoming-starts.integration.ts.
 */
import { expect } from '@jest/globals';
import type { OpenStartFinding, StartGameRow, WatchedGame, WatchedSeasonSlot, WatchedSlotEvent } from '@poolmaster/shared/db';
import { HomeAway, MatchStatus, ProviderSyncFindingKind, ProviderSyncFindingStatus, SeasonSlotStatus, SlotKind, Sport, SportEventStatus, StartPrecision } from '@poolmaster/shared/domain';
import { UpcomingStartsReader, type UpcomingStartsReaderDeps } from '../../../packages/core-api/src/modules/ingestion/upcoming-starts-reader';

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2027-09-12T17:00:00.000Z');
const WINDOW = { from: new Date(NOW.getTime() - 12 * HOUR), to: new Date(NOW.getTime() + 48 * HOUR) };
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

function slot(id: string, startsAt: Date | null): WatchedSeasonSlot {
  return { id, slotDefinitionId: `${id}-definition`, sportLeague: { id: 'nfl', name: 'NFL', sport: Sport.FOOTBALL, sportUrlSegment: 'football', timeZone: 'America/New_York' }, name: null, slotKind: SlotKind.WEEK, weekNumber: 1, startsAt, startsAtPrecision: startsAt === null ? null : StartPrecision.DATE_TIME, status: SeasonSlotStatus.SCHEDULED, lock: null };
}

function game(id: string, kickoff: Date | null, over: Partial<WatchedGame> = {}): WatchedGame {
  return { id, sportEventId: 'week', matchNumber: 1, gameNumber: 1, kickoff, kickoffPrecision: kickoff === null ? null : StartPrecision.DATE_TIME, status: MatchStatus.SCHEDULED, namedBy: [], lock: null, isNeutralSite: false, sides: [], ...over };
}

const event = (games: WatchedGame[]): WatchedSlotEvent => ({ id: 'week', name: null, status: SportEventStatus.SCHEDULED, games });

function finding(id: string, over: Partial<OpenStartFinding>): OpenStartFinding {
  return { id, kind: ProviderSyncFindingKind.START_TIME_MISSING, status: ProviderSyncFindingStatus.OPEN, sportLeagueId: 'nfl', sportEventId: null, seasonSlotId: null, providerValue: null, ...over };
}

function reader(over: { findings?: OpenStartFinding[]; slots?: WatchedSeasonSlot[]; events?: Array<[string, WatchedSlotEvent]>; named?: StartGameRow[]; placed?: StartGameRow[]; slotsOfNamed?: string[]; eventNames?: UpcomingStartsReaderDeps['eventNames'] }) {
  const deps = {
    findings: { findOpenStartFindings: async () => over.findings ?? [] },
    definitionMappings: { findEventsPlacements: async () => new Map([['by-window-definition', { byWindow: true, byConfirmedGames: false }]]) },
    sportLeagues: { findMappingsSyncing: async (ids: readonly string[]) => new Map(ids.filter((id) => id === 'nfl').map((id) => [id, { id: 'nfl-events', providerLeagueId: 'nfl-at-feed' }])) },
    seasons: { findSlotsToWatch: jest.fn(async (_window: { from: Date; to: Date }, _seasonSlotIds: readonly string[]) => over.slots ?? []) },
    games: { findSlotsOfNamedGames: async () => over.slotsOfNamed ?? [], findWatchedEvents: async () => new Map(over.events ?? []), findNamedGames: async () => over.named ?? [], findPlacedGames: async () => over.placed ?? [] },
    eventNames: over.eventNames ?? { namesOf: async () => new Map([['week', { name: 'Week 1', weekName: null }]]) },
    participants: { findNamesInOrder: async () => [{ id: 'chiefs', name: 'Chiefs' }] },
    contests: { findSlotsUnderContest: async () => new Set(['covered']) },
  } satisfies UpcomingStartsReaderDeps;
  return { read: new UpcomingStartsReader(deps), deps };
}

describe('UpcomingStartsReader.findUpcomingStarts', () => {
  it('lists slots by posted start with an undated one last, each with how it is placed and whether a contest covers it, and leaves out one under way with nothing in the window', async () => {
    const { read } = reader({
      findings: [finding('no-start', { seasonSlotId: 'undated' })],
      slots: [slot('undated', null), slot('covered', at(5)), slot('under-way', at(-30)), slot('by-window', at(2))],
    });

    const rows = await read.findUpcomingStarts(WINDOW);

    expect(rows.map((row) => [row.seasonSlotId, row.placedByWindow, row.placedByConfirmedGames, row.covered, row.openFindings.map((each) => each.id)])).toEqual([
      ['by-window', true, false, false, []],
      ['covered', false, false, true, []],
      ['undated', false, false, false, ['no-start']],
    ]);
    expect(rows.every((row) => row.event === null && row.games.length === 0)).toBe(true);
  });

  it("shows a slot under way for its Games in the window, by kickoff, each naming its visitor first, a neutral site's side 1, and the finding that names it on its event", async () => {
    const missing = finding('no-kickoff', { kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, sportEventId: 'week', providerValue: 'feed-2' });
    const { read, deps } = reader({
      findings: [missing],
      slotsOfNamed: ['under-way'],
      slots: [slot('under-way', at(-30))],
      events: [['under-way', event([
        game('undated', null, { isNeutralSite: true, sides: [{ sideNumber: 1, participantId: 'chiefs', homeAway: HomeAway.NONE }, { sideNumber: 2, participantId: null, homeAway: HomeAway.NONE }], namedBy: [{ sportLeagueProviderMappingId: 'nfl-events', externalId: 'feed-2' }] }),
        game('later', at(4), { sides: [{ sideNumber: 1, participantId: 'chiefs', homeAway: HomeAway.HOME }, { sideNumber: 2, participantId: 'gone', homeAway: HomeAway.AWAY }] }),
        // Another provider's id, spelled the same, names another Game.
        game('sooner', at(1), { namedBy: [{ sportLeagueProviderMappingId: 'other-feed', externalId: 'feed-2' }] }),
      ])]],
    });

    const rows = await read.findUpcomingStarts(WINDOW);

    expect(deps.seasons.findSlotsToWatch).toHaveBeenCalledWith(WINDOW, ['under-way']);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.event).toEqual({ id: 'week', name: { name: 'Week 1', weekName: null }, status: SportEventStatus.SCHEDULED });
    expect(rows[0]?.games.map((each) => [each.id, each.openFindings.map(({ id }) => id)])).toEqual([['sooner', []], ['later', []], ['undated', ['no-kickoff']]]);
    // The visitor's participant is one no answer names.
    expect(rows[0]?.games.slice(1).map(({ isNeutralSite, sides }) => [isNeutralSite, sides])).toEqual([
      [false, [{ sideNumber: 2, participantName: null }, { sideNumber: 1, participantName: 'Chiefs' }]],
      [true, [{ sideNumber: 1, participantName: 'Chiefs' }, { sideNumber: 2, participantName: null }]],
    ]);
  });

  it('refuses to list an event whose name was not answered rather than showing it unnamed', async () => {
    const { read } = reader({ slots: [slot('covered', at(1))], events: [['covered', event([])]], eventNames: { namesOf: async () => new Map() } });

    await expect(read.findUpcomingStarts(WINDOW)).rejects.toThrow('Sport event week has no shown name');
  });
});

describe('UpcomingStartsReader.findStartFindingGames', () => {
  const placedOf = ({ lock: _lock, sides: _sides, isNeutralSite: _isNeutralSite, ...rest }: ReturnType<typeof game>, seasonSlotId: string): StartGameRow => ({ ...rest, seasonSlotId, eventStatus: SportEventStatus.SCHEDULED });
  const placed = (id: string, seasonSlotId: string, externalId: string) => placedOf(game(id, null, { namedBy: [{ sportLeagueProviderMappingId: 'nfl-events', externalId }] }), seasonSlotId);

  it("answers a missing kickoff with the Game its provider id names, a slot's missing start with the Games placed there, and nothing for a league with no events sync or a finding of another kind", async () => {
    const { read } = reader({ named: [placed('one', 'week-1', 'feed-1')], placed: [placed('one', 'week-1', 'feed-1'), placed('two', 'week-2', 'feed-2')] });

    const games = await read.findStartFindingGames([
      finding('kickoff', { kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, sportEventId: 'week', providerValue: 'feed-1' }),
      finding('unknown-game', { kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, sportEventId: 'week', providerValue: 'feed-9' }),
      finding('no-sync', { kind: ProviderSyncFindingKind.GAME_KICKOFF_MISSING, sportLeagueId: 'by-hand', sportEventId: 'week', providerValue: 'feed-1' }),
      finding('start', { seasonSlotId: 'week-2' }),
      finding('other', { kind: ProviderSyncFindingKind.SLOT_GAMES_NOT_PLACED_AT_START, seasonSlotId: 'week-2' }),
    ]);

    expect([...games].map(([id, rows]) => [id, rows.map((row) => row.id)])).toEqual([['kickoff', ['one']], ['unknown-game', []], ['start', ['two']]]);
    expect(games.get('kickoff')?.[0]).toEqual({ id: 'one', sportEventId: 'week', matchNumber: 1, gameNumber: 1, kickoff: null, kickoffPrecision: null, status: MatchStatus.SCHEDULED, eventStatus: SportEventStatus.SCHEDULED });
  });
});
