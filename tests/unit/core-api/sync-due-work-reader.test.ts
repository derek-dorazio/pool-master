/**
 * What `SyncDueWorkReader` makes of each owner's rows (#3994): the slots a contest plays before one
 * with no start, a live event's Games and when it was last heard from, each Game's ids by provider,
 * a slot's play beside it, and the completed events still taking corrections. The queries are the
 * integration suite's (`sync-tick.integration.ts`).
 */
import type { GameInPlayRow, OverdueGameRow, SlotInPlayOrderRow } from '@poolmaster/shared/db';
import { LeaguePhase, MatchStatus, ProviderCode, ScoringFamily, SeasonSlotStatus, SlotKind, StartPrecision } from '@poolmaster/shared/domain';
import { SyncDueWorkReader, type SyncDueWorkReaderDeps } from '../../../packages/core-api/src/modules/ingestion/sync-due-work-reader';

const NOW = new Date('2026-10-04T20:00:00.000Z');
const at = (iso: string) => new Date(iso);
const league = (sportLeagueId: string) => ({ sportLeagueId, sportLeagueProviderMappingId: `${sportLeagueId}-mapping` });

function readerOf(reads: { [Dep in keyof SyncDueWorkReaderDeps]?: Partial<SyncDueWorkReaderDeps[Dep]> }): SyncDueWorkReader {
  const zones = new Map([['nfl', 'America/New_York'], ['npb', 'Asia/Tokyo']]);
  return new SyncDueWorkReader({
    catalog: { findTimeZones: jest.fn().mockResolvedValue(zones), findFieldSlotIds: jest.fn().mockResolvedValue(new Set()), ...reads.catalog },
    events: { ...reads.events },
    slotPlays: { findEventIdsOnSlots: jest.fn().mockResolvedValue(new Map()), ...reads.slotPlays },
    contests: { ...reads.contests },
    templates: { ...reads.templates },
    definitionMappings: { ...reads.definitionMappings },
    syncRuns: { findScoresLastChanged: jest.fn().mockResolvedValue(new Map()), ...reads.syncRuns },
    providers: { ...reads.providers },
  } as SyncDueWorkReaderDeps);
}

describe('SyncDueWorkReader.findCoveredSlotsWithoutStart', () => {
  const inPlay = (id: string, weekNumber: number, status: SeasonSlotStatus): SlotInPlayOrderRow => ({
    place: { id, startsAt: null, isTestData: false, key: `WEEK_${String(weekNumber)}`, slotKind: SlotKind.WEEK, weekNumber, competitionOrderIndex: 1, phase: LeaguePhase.REGULAR },
    status,
    startsAt: null,
    endsAt: at(`2026-10-0${String(weekNumber)}T00:00:00.000Z`),
  });

  it('gives each covering contest\'s slots played before the one with no start, in play order, and none of a contest that does not cover it', async () => {
    const waiting = (seasonSlotId: string) => ({ sportLeagueId: 'nfl', seasonSlotId, windowStartsAt: null, dayOnlyStart: null });
    const reader = readerOf({
      catalog: {
        findSlotsWithoutStart: jest.fn().mockResolvedValue([waiting('week-3'), waiting('week-1')]),
        findSlotsInPlay: jest.fn().mockResolvedValue([inPlay('week-3', 3, SeasonSlotStatus.SCHEDULED), inPlay('week-2', 2, SeasonSlotStatus.IN_PROGRESS), inPlay('week-1', 1, SeasonSlotStatus.COMPLETED)]),
      },
      contests: { findSlotsOfContestsCovering: jest.fn().mockResolvedValue([{ contestId: 'a', seasonSlotIds: ['week-3', 'week-1', 'week-2'] }, { contestId: 'b', seasonSlotIds: ['week-3'] }]) },
    });

    const slots = await reader.findCoveredSlotsWithoutStart({ leagues: [league('nfl')] });

    expect(slots).toEqual([
      { ...waiting('week-3'), coveringContests: [
        { earlierSlots: [
          { status: SeasonSlotStatus.COMPLETED, startsAt: null, endsAt: at('2026-10-01T00:00:00.000Z') },
          { status: SeasonSlotStatus.IN_PROGRESS, startsAt: null, endsAt: at('2026-10-02T00:00:00.000Z') },
        ] },
        { earlierSlots: [] },
      ] },
      { ...waiting('week-1'), coveringContests: [{ earlierSlots: [] }] },
    ]);
  });
});

describe('SyncDueWorkReader.findLiveEvents', () => {
  const game = (overrides: Partial<GameInPlayRow>): GameInPlayRow => ({
    sportEventId: 'e-1', sportLeagueId: 'nfl', seasonSlotId: 'week-1', status: MatchStatus.IN_PROGRESS, kickoff: null, playStartedAt: null, lastProviderNotificationAt: null, ...overrides,
  });

  it('puts each event\'s Games together, with the latest time any was heard about, its scores\' last change, its league\'s zone and whether each is a field\'s', async () => {
    const reader = readerOf({
      catalog: { findFieldSlotIds: jest.fn().mockResolvedValue(new Set(['round-1'])) },
      events: { findGamesInPlay: jest.fn().mockResolvedValue([
        game({ lastProviderNotificationAt: at('2026-10-04T19:10:00.000Z') }),
        game({ lastProviderNotificationAt: at('2026-10-04T19:40:00.000Z') }),
        game({ sportEventId: 'e-2', sportLeagueId: 'npb', seasonSlotId: 'round-1' }),
      ]) },
      syncRuns: { findScoresLastChanged: jest.fn().mockResolvedValue(new Map([['e-1', at('2026-10-04T19:50:00.000Z')]])) },
    });

    const events = await reader.findLiveEvents({ leagues: [league('nfl'), league('npb')], now: NOW });

    expect(events).toEqual([
      expect.objectContaining({ sportEventId: 'e-1', timeZone: 'America/New_York', lastHeardAt: at('2026-10-04T19:40:00.000Z'), lastScoresChangedAt: at('2026-10-04T19:50:00.000Z'), games: [expect.objectContaining({ playedAsField: false }), expect.objectContaining({ playedAsField: false })] }),
      expect.objectContaining({ sportEventId: 'e-2', timeZone: 'Asia/Tokyo', lastHeardAt: null, lastScoresChangedAt: null, games: [expect.objectContaining({ playedAsField: true })] }),
    ]);
  });

  it('asks nothing more when no Game is in play', async () => {
    const findTimeZones = jest.fn();

    await expect(readerOf({ catalog: { findTimeZones }, events: { findGamesInPlay: jest.fn().mockResolvedValue([]) } }).findLiveEvents({ leagues: [league('nfl')], now: NOW })).resolves.toEqual([]);
    expect(findTimeZones).not.toHaveBeenCalled();
  });
});

describe('SyncDueWorkReader.findOverdueGames', () => {
  const late: OverdueGameRow = { sportEventId: 'e-1', sportLeagueId: 'nfl', status: MatchStatus.SCHEDULED, kickoff: { at: at('2026-10-03T00:00:00.000Z'), precision: StartPrecision.DATE }, placedAt: NOW, idsAtMappings: [{ sportLeagueProviderMappingId: 'm-1', externalId: '77' }] };
  const providerLeagues = (known: ReadonlyMap<string, string>) => ({ findProviderLeagueIds: jest.fn().mockResolvedValue(known) });
  const providers = { findProvidersOfLeagues: jest.fn().mockResolvedValue(new Map([['pl-1', { id: 'p-1', code: ProviderCode.BALLDONTLIE, namesOurKeys: false }]])) };

  it('names each Game by its provider\'s code and says the latest a day-only kickoff can start in its league\'s zone', async () => {
    const reader = readerOf({ catalog: providerLeagues(new Map([['m-1', 'pl-1']])), events: { findOverdueGames: jest.fn().mockResolvedValue([late, { ...late, kickoff: null, idsAtMappings: [] }]) }, providers });

    await expect(reader.findOverdueGames({ leagues: [league('nfl')], now: NOW })).resolves.toEqual([
      { sportEventId: 'e-1', sportLeagueId: 'nfl', status: MatchStatus.SCHEDULED, latestStart: at('2026-10-04T04:00:00.000Z'), placedAt: NOW, providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: '77' }] },
      { sportEventId: 'e-1', sportLeagueId: 'nfl', status: MatchStatus.SCHEDULED, latestStart: null, placedAt: NOW, providerGameIds: [] },
    ]);
  });

  it('fails when a Game\'s id is under a mapping that names no provider, or its league has no zone', async () => {
    const unknown = readerOf({ catalog: providerLeagues(new Map()), events: { findOverdueGames: jest.fn().mockResolvedValue([late]) }, providers });
    const zoneless = readerOf({ catalog: { ...providerLeagues(new Map()), findTimeZones: jest.fn().mockResolvedValue(new Map()) }, events: { findOverdueGames: jest.fn().mockResolvedValue([{ ...late, idsAtMappings: [] }]) }, providers });

    await expect(unknown.findOverdueGames({ leagues: [league('nfl')], now: NOW })).rejects.toThrow('League mapping m-1 names no provider');
    await expect(zoneless.findOverdueGames({ leagues: [league('nfl')], now: NOW })).rejects.toThrow('Sport league nfl was not among the leagues');
  });
});

describe('SyncDueWorkReader slot and event reads', () => {
  it('answers each slot awaiting its settle with what its event played, and leaves out one no event plays any more', async () => {
    const slot = (seasonSlotId: string) => ({ sportLeagueId: 'nfl', seasonSlotId, scoringFamily: ScoringFamily.HEAD_TO_HEAD, status: SeasonSlotStatus.IN_PROGRESS, endsAt: NOW });
    const kickoff = at('2026-10-04T17:00:00.000Z');
    const reader = readerOf({
      catalog: { findSlotsAwaitingSettle: jest.fn().mockResolvedValue([slot('week-1'), slot('week-2')]) },
      events: { findMatchesPlayed: jest.fn().mockResolvedValue(new Map([['week-1', { sportEventId: 'e-1', feedFinalAt: null, matches: [{ status: MatchStatus.COMPLETED, scheduledDate: kickoff }, { status: MatchStatus.CANCELLED, scheduledDate: null }] }]])) },
    });

    await expect(reader.findCoveredSlotsAwaitingSettle({ leagues: [league('nfl')] })).resolves.toEqual([
      { ...slot('week-1'), sportEventId: 'e-1', feedFinalAt: null, matchStatuses: [MatchStatus.COMPLETED, MatchStatus.CANCELLED], matchKickoffs: [kickoff, null] },
    ]);
  });

  it('names the event of each league\'s next slot, and leaves out a slot no event plays any more', async () => {
    const reader = readerOf({
      catalog: { findNextSlots: jest.fn().mockResolvedValue([{ sportLeagueId: 'nfl', seasonSlotId: 'week-5', startsAt: NOW }, { sportLeagueId: 'npb', seasonSlotId: 'day-9', startsAt: NOW }]) },
      slotPlays: { findEventIdsOnSlots: jest.fn().mockResolvedValue(new Map([['week-5', 'e-5']])) },
    });

    await expect(reader.findNextSlots({ leagues: [league('nfl'), league('npb')], now: NOW })).resolves.toEqual([{ sportLeagueId: 'nfl', sportEventId: 'e-5', startsAt: NOW }]);
  });

  it('keeps a completed field event whose day-only end, in its league\'s zone, is inside the correction window, and leaves out one that ended before it or has no end', async () => {
    const event = (sportEventId: string, sportLeagueId: string, endDate: Date | null) => ({ sportLeagueId, sportEventId, endDate, endDatePrecision: endDate === null ? null : StartPrecision.DATE, undecidedRounds: [] });
    const day = at('2026-10-03T00:00:00.000Z');
    const reader = readerOf({ events: { findCompletedFieldEvents: jest.fn().mockResolvedValue([event('new-york', 'nfl', day), event('tokyo', 'npb', day), event('undated', 'nfl', null)]) } });
    // The day ends 04:00 UTC on the 4th in New York and 15:00 UTC on the 3rd in Tokyo.
    const endedSince = at('2026-10-03T20:00:00.000Z');

    await expect(reader.findCompletedFieldEvents({ leagues: [{ ...league('nfl'), endedSince }, { ...league('npb'), endedSince }] })).resolves.toEqual([{ sportLeagueId: 'nfl', sportEventId: 'new-york', undecidedRounds: [] }]);
  });

  it('asks which leagues\' own mappings name positions, and passes the other questions to the owner of the rows', async () => {
    const leagues = [league('nfl')];
    const spans = [{ sportLeagueId: 'nfl', startsAt: NOW, endsAt: NOW }];
    const findLeaguesNamingPositions = jest.fn().mockResolvedValue(new Set(['nfl']));
    const reader = readerOf({
      definitionMappings: { findLeaguesNamingPositions },
      templates: { findPlayerPickLeagueIdsOf: jest.fn().mockResolvedValue(new Set(['nfl'])) },
      catalog: {
        findSeasonSpans: jest.fn().mockResolvedValue(spans),
        findLeaguesWithSlotInProgress: jest.fn().mockResolvedValue([]),
        findCoveredSlotsWithoutGames: jest.fn().mockResolvedValue([]),
        findSeasonsWithNoSlotToStart: jest.fn().mockResolvedValue([]),
        findSlotsNoEventPlays: jest.fn().mockResolvedValue([]),
        findProviderLeagueIds: jest.fn().mockResolvedValue(new Map()),
      },
      events: { findBoxScoreGames: jest.fn().mockResolvedValue([]), findGamesPastKickoff: jest.fn().mockResolvedValue([]), findUndatedCoveredGames: jest.fn().mockResolvedValue([]) },
      providers: { findProvidersOfLeagues: jest.fn().mockResolvedValue(new Map()) },
    });

    await expect(reader.findRosteredLeagueIds({ leagues })).resolves.toEqual(new Set(['nfl']));
    expect(findLeaguesNamingPositions).toHaveBeenCalledWith(['nfl-mapping']);
    await expect(reader.findPlayerPickLeagueIds({ leagues })).resolves.toEqual(new Set(['nfl']));
    await expect(reader.findSeasonSpans({ leagues, now: NOW })).resolves.toEqual(spans);
    const empty = await Promise.all([
      reader.findLeaguesWithSlotInProgress({ leagues, now: NOW }),
      reader.findCoveredSlotsWithoutGames({ leagues, now: NOW }),
      reader.findSeasonsWithNoSlotToStart({ leagues }),
      reader.findSlotsNoEventPlays({ leagues, now: NOW }),
      reader.findBoxScoreGames({ leagues: [{ ...league('nfl'), correctionsSince: NOW }], now: NOW }),
      reader.findGamesPastKickoff({ leagues, from: NOW, to: NOW }),
      reader.findUndatedCoveredGames({ leagues, horizonEnd: NOW }),
    ]);
    expect(empty.flat()).toEqual([]);
  });
});
