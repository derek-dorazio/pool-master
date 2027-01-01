import { expect } from '@jest/globals';
import { ProviderEventIdKind, ProviderSeasonType, ProviderSyncFindingKind, seasonPlace, type ProviderPlace, type ProviderSyncFinding, StartPrecision } from '@poolmaster/shared/domain';
import type { EventOnSlot, ProviderSyncFindingLeagueValues, SeasonSlotGameChoices } from '@poolmaster/shared/db';
import { SeasonSlotGamesService } from '../../../packages/core-api/src/modules/events/season-slot-games-service';
import { reg } from '../../support/provider-places';
import { routeUnitOfWorkOverADouble } from '../../support/unit-of-work';
import { inUnitOfWork } from '../../../packages/core-api/src/core/unit-of-work';
import { OPEN_CHAMPIONSHIP_YEARS } from '../../support/open-championship-years';

// A root admin's confirmed games on a Season slot (#2349), with the slot and the provider's feed as
// test fakes: what is refused, and what the answer shows.

const choicesOf = (overrides: Partial<SeasonSlotGameChoices> = {}): SeasonSlotGameChoices => ({
  seasonSlotId: 'titles',
  slotDefinitionId: 'title-games',
  sportLeagueId: 'league',
  sportLeagueSeasonId: 'season-2027',
  provider: { sportLeagueProviderMappingId: 'mapping', providerSeasonId: '2027' },
  window: { startsAt: new Date('2027-12-03T00:00:00Z'), endsAt: new Date('2027-12-07T00:00:00Z') },
  confirmed: new Map([['army-navy', 'bowls']]),
  ...overrides,
});

/** The league's teams the feed's ids name. */
const FEED_TEAMS = [{ externalId: 'sec-1', participantId: 'georgia', name: 'Georgia' }, { externalId: 'sec-2', participantId: 'tulane', name: 'Tulane' }];

const play = (gameId: string, startsAt: string, place: ProviderPlace | null = null) => ({ place, startsAt: new Date(startsAt), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(startsAt), endsAtPrecision: StartPrecision.DATE_TIME, teams: ['sec-1', 'sec-2'], gameIds: [gameId] });

/** What the slot's provider places and the events play around the slot: a slot placed by confirmed games, free, with no released event, unless told otherwise. */
interface Around { confirmable?: boolean; event?: EventOnSlot; releasedSlotIds?: readonly string[] }

function serviceOver(choices: SeasonSlotGameChoices | null, openFindings: ProviderSyncFinding[] = [], choicesOnRead?: SeasonSlotGameChoices, around: Around = {}) {
  const writes: unknown[] = [];
  /** Whether a unit of work was open at each feed read and each write, in order (#3005). */
  const inUnit: string[] = [];
  let reads = 0;
  const findingReads: Array<readonly ProviderSyncFindingLeagueValues[]> = [];
  const service = new SeasonSlotGamesService({
    years: OPEN_CHAMPIONSHIP_YEARS,
    // Each finding with no action: which actions a finding offers is the findings service's own test.
    findingViews: { viewsOf: async (rows) => rows.map((finding) => ({ finding, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null })) },
    findings: {
      findOpenOfLeagueValues: async (questions) => {
        findingReads.push(questions);
        return openFindings;
      },
    },
    seasons: {
      findSlotGameChoices: async () => {
        reads += 1;
        return reads > 1 && choicesOnRead !== undefined ? choicesOnRead : choices;
      },
      setSlotGames: async (input) => {
        inUnit.push(`write ${String(inUnitOfWork())}`);
        writes.push(input);
      },
    },
    placements: { isPlacedByConfirmedGames: async (_mappingId, slotDefinitionId) => slotDefinitionId === 'title-games' && (around.confirmable ?? true) },
    slotPlays: {
      findEventOnSlot: async () => around.event ?? null,
      findReleasedSlotIds: async (slotIds) => new Set((around.releasedSlotIds ?? []).filter((slotId) => slotIds.includes(slotId))),
    },
    // Georgia is a team of the Season; Tulane is the league's, and not of this Season.
    participantMappings: { findTeamsOfFeedIds: async (_at, externalIds) => FEED_TEAMS.filter((team) => externalIds.includes(team.externalId)) },
    seasonTeams: { findSeasonTeamIdsOf: async (_seasonId, participantIds) => new Map(participantIds.flatMap((id) => (id === 'georgia' ? [[id, 'season-team-georgia'] as const] : []))) },
    unitOfWork: routeUnitOfWorkOverADouble(),
    seasonSchedule: {
      listSeasonEvents: async () => {
        inUnit.push(`read ${String(inUnitOfWork())}`);
        return [{
          externalId: 'slate', idKind: ProviderEventIdKind.SEASON_SLATE, name: 'Slate', venue: null, location: null, startDate: new Date('2027-08-28T00:00:00Z'), end: null,
          providerSlots: [play('army-navy', '2027-12-11T20:00:00Z', seasonPlace(ProviderSeasonType.WHOLE_SEASON, 16)), play('sec-title', '2027-12-04T21:00:00Z'), play('week-1', '2027-08-28T16:00:00Z', reg(1))],
        }];
      },
    },
  });
  return { service, writes, findingReads, inUnit };
}

describe('SeasonSlotGamesService', () => {
  it('lists the Season\'s feed games with no code, or only a week of a feed naming no season type (#2165), by start, naming the Season\'s teams, the slot each is confirmed on and whether the window proposes it', async () => {
    const { service } = serviceOver(choicesOf());

    const view = await service.slotGames('titles');

    expect(view.games.map((game) => [game.gameId, game.seasonSlotId, game.proposed])).toEqual([['sec-title', null, true], ['army-navy', 'bowls', false]]);
    expect(view.games[0].teams).toEqual([{ feedId: 'sec-1', name: 'Georgia' }, { feedId: 'sec-2', name: null }]);
    expect(view.editable).toBe(true);
  });

  it('lists the slot\'s open findings in one read: its Season\'s unplaced games, and a placement conflict on any game it lists', async () => {
    const unplaced = { id: 'finding-1', kind: ProviderSyncFindingKind.GAMES_UNPLACED } as ProviderSyncFinding;
    const { service, findingReads } = serviceOver(choicesOf(), [unplaced]);

    const view = await service.slotGames('titles');

    expect(view.findings).toEqual([{ finding: unplaced, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null }]);
    expect(findingReads).toEqual([[
      { kind: ProviderSyncFindingKind.GAMES_UNPLACED, sportLeagueId: 'league', providerValues: ['2027'] },
      { kind: ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT, sportLeagueId: 'league', providerValues: ['sec-title', 'army-navy'] },
    ]]);
  });

  it('answers a save with the slot\'s open findings too, so the screen shows what the next sync still has to settle', async () => {
    const conflict = { id: 'finding-2', kind: ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT } as ProviderSyncFinding;
    const { service } = serviceOver(choicesOf(), [conflict]);

    expect((await service.setSlotGames('titles', ['sec-title'], 'root')).findings).toEqual([{ finding: conflict, actions: [], kickoffGame: null, slotStart: null, resettleQueuedAt: null }]);
  });

  it('lists no games or findings, and reads no feed or findings, for a slot its provider places by code or seat', async () => {
    const { service, findingReads } = serviceOver(choicesOf({ provider: { sportLeagueProviderMappingId: 'mapping', providerSeasonId: null } }), [], undefined, { confirmable: false });

    expect(await service.slotGames('titles')).toMatchObject({ confirmable: false, editable: false, games: [], findings: [] });
    expect(findingReads).toEqual([]);
  });

  it('answers 404 SEASON_SLOT_NOT_FOUND for a slot that does not exist', async () => {
    await expect(serviceOver(null).service.slotGames('gone')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
  });

  it('answers 409 SPORT_LEAGUE_SEASON_NOT_MAPPED when the provider has no id for the Season', async () => {
    const { service } = serviceOver(choicesOf({ provider: { sportLeagueProviderMappingId: 'mapping', providerSeasonId: null } }));

    await expect(service.slotGames('titles')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_SEASON_NOT_MAPPED', statusCode: 422 });
  });

  it('confirms the listed games once each, moving one confirmed elsewhere here and taking the slot\'s others off', async () => {
    const { service, writes } = serviceOver(choicesOf({ confirmed: new Map([['army-navy', 'bowls'], ['old-pick', 'titles']]) }));

    const view = await service.setSlotGames('titles', ['sec-title', 'army-navy', 'sec-title'], 'admin');

    expect(writes).toEqual([{ sportLeagueId: 'league', sportLeagueProviderMappingId: 'mapping', seasonSlotId: 'titles', externalIds: ['sec-title', 'army-navy'] }]);
    expect(view.games.map((game) => [game.gameId, game.seasonSlotId])).toEqual([['sec-title', 'titles'], ['army-navy', 'titles']]);
  });

  it('reads the Season\'s feed with no unit of work open, then writes the confirmation inside one (#3005)', async () => {
    const { service, inUnit } = serviceOver(choicesOf());

    await service.setSlotGames('titles', ['sec-title'], 'admin');

    expect(inUnit).toEqual(['read false', 'write true']);
  });

  it('answers 503 BUSY_TRY_AGAIN, writing nothing, when the slot\'s provider Season changed while its feed was read', async () => {
    const { service, writes } = serviceOver(choicesOf(), [], choicesOf({ provider: { sportLeagueProviderMappingId: 'mapping', providerSeasonId: '2028' } }));

    await expect(service.setSlotGames('titles', ['sec-title'], 'admin')).rejects.toMatchObject({ code: 'BUSY_TRY_AGAIN', statusCode: 503 });
    expect(writes).toEqual([]);
  });

  it('refuses with 409 SPORT_EVENT_GAMES_LOCKED, writing nothing, once the event playing the slot is released', async () => {
    const { service, writes } = serviceOver(choicesOf(), [], undefined, { event: { id: 'event', sportLeagueSeasonId: 'season', isDraft: false } });

    await expect(service.setSlotGames('titles', ['sec-title'], 'admin')).rejects.toMatchObject({ code: 'SPORT_EVENT_GAMES_LOCKED', statusCode: 409 });
    expect(writes).toEqual([]);
  });

  it('refuses with 409 SPORT_EVENT_GAMES_LOCKED, writing nothing, a listed game confirmed on another slot whose event is released', async () => {
    const { service, writes } = serviceOver(choicesOf(), [], undefined, { releasedSlotIds: ['bowls'] });

    await expect(service.setSlotGames('titles', ['sec-title', 'army-navy'], 'admin')).rejects.toMatchObject({ code: 'SPORT_EVENT_GAMES_LOCKED', statusCode: 409 });
    expect(writes).toEqual([]);
  });

  it('keeps the slot\'s own games and confirms a game on no slot when another slot\'s event is released', async () => {
    const { service, writes } = serviceOver(choicesOf(), [], undefined, { releasedSlotIds: ['bowls'] });

    await service.setSlotGames('titles', ['sec-title'], 'admin');

    expect(writes).toHaveLength(1);
  });

  it('refuses with 422 SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES a slot with no provider mapping', async () => {
    const { service } = serviceOver(choicesOf({ provider: null }));

    await expect(service.setSlotGames('titles', [], 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES', statusCode: 409 });
  });

  it('refuses with 422 SEASON_SLOT_GAME_NOT_IN_FEED a coded game or an unknown id, writing nothing', async () => {
    const { service, writes } = serviceOver(choicesOf());

    await expect(service.setSlotGames('titles', ['week-1'], 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_GAME_NOT_IN_FEED', statusCode: 422 });
    expect(writes).toEqual([]);
  });
});
