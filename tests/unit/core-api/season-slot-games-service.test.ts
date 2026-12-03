import { expect } from '@jest/globals';
import type { SeasonSlotGameChoices } from '@poolmaster/shared/db';
import { ProviderEventIdKind, type ProviderPlace } from '@poolmaster/shared/domain';
import { SeasonSlotGamesService } from '../../../packages/core-api/src/modules/events/season-slot-games-service';
import { reg } from '../../support/provider-places';

// A root admin's confirmed games on a Season slot (#2349), with the slot and the provider's feed as
// test fakes: what is refused, and what the answer shows.

const choicesOf = (overrides: Partial<SeasonSlotGameChoices> = {}): SeasonSlotGameChoices => ({
  seasonSlotId: 'titles',
  sportLeagueId: 'league',
  provider: { sportLeagueProviderMappingId: 'mapping', providerSeasonId: '2027' },
  confirmable: true,
  window: { startsAt: new Date('2027-12-03T00:00:00Z'), endsAt: new Date('2027-12-07T00:00:00Z') },
  event: null,
  confirmed: new Map([['army-navy', 'bowls']]),
  lockedSlotIds: new Set(),
  teamNames: new Map([['sec-1', 'Georgia']]),
  ...overrides,
});

const play = (gameId: string, startsAt: string, place: ProviderPlace | null = null) => ({ place, startsAt: new Date(startsAt), endsAt: new Date(startsAt), teams: ['sec-1', 'sec-2'], gameIds: [gameId] });

function serviceOver(choices: SeasonSlotGameChoices | null) {
  const writes: unknown[] = [];
  const service = new SeasonSlotGamesService({
    seasons: {
      findSlotGameChoices: async () => choices,
      setSlotGames: async (input) => {
        writes.push(input);
      },
    },
    seasonSchedule: {
      listSeasonEvents: async () => [{
        externalId: 'slate', idKind: ProviderEventIdKind.SEASON_SLATE, name: 'Slate', venue: null, startDate: new Date('2027-08-28T00:00:00Z'), endDate: null,
        providerSlots: [play('army-navy', '2027-12-11T20:00:00Z'), play('sec-title', '2027-12-04T21:00:00Z'), play('week-1', '2027-08-28T16:00:00Z', reg(1))],
      }],
    },
  });
  return { service, writes };
}

describe('SeasonSlotGamesService', () => {
  it('lists the Season\'s feed games with no code by start, naming the Season\'s teams, the slot each is confirmed on and whether the window proposes it', async () => {
    const { service } = serviceOver(choicesOf());

    const view = await service.slotGames('titles');

    expect(view.games.map((game) => [game.gameId, game.seasonSlotId, game.proposed])).toEqual([['sec-title', null, true], ['army-navy', 'bowls', false]]);
    expect(view.games[0].teams).toEqual([{ feedId: 'sec-1', name: 'Georgia' }, { feedId: 'sec-2', name: null }]);
    expect(view.editable).toBe(true);
  });

  it('lists no games, and reads no feed, for a slot its provider places by code or seat', async () => {
    const { service } = serviceOver(choicesOf({ confirmable: false, provider: { sportLeagueProviderMappingId: 'mapping', providerSeasonId: null } }));

    expect(await service.slotGames('titles')).toMatchObject({ confirmable: false, editable: false, games: [] });
  });

  it('answers 404 SEASON_SLOT_NOT_FOUND for a slot that does not exist', async () => {
    await expect(serviceOver(null).service.slotGames('gone')).rejects.toMatchObject({ code: 'SEASON_SLOT_NOT_FOUND', statusCode: 404 });
  });

  it('answers 422 SPORT_LEAGUE_SEASON_NOT_MAPPED when the provider has no id for the Season', async () => {
    const { service } = serviceOver(choicesOf({ provider: { sportLeagueProviderMappingId: 'mapping', providerSeasonId: null } }));

    await expect(service.slotGames('titles')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_SEASON_NOT_MAPPED', statusCode: 422 });
  });

  it('confirms the listed games once each, moving one confirmed elsewhere here and taking the slot\'s others off', async () => {
    const { service, writes } = serviceOver(choicesOf({ confirmed: new Map([['army-navy', 'bowls'], ['old-pick', 'titles']]) }));

    const view = await service.setSlotGames('titles', ['sec-title', 'army-navy', 'sec-title'], 'admin');

    expect(writes).toEqual([{ sportLeagueId: 'league', sportLeagueProviderMappingId: 'mapping', seasonSlotId: 'titles', externalIds: ['sec-title', 'army-navy'] }]);
    expect(view.games.map((game) => [game.gameId, game.seasonSlotId])).toEqual([['sec-title', 'titles'], ['army-navy', 'titles']]);
  });

  it('refuses with 409 SPORT_EVENT_GAMES_LOCKED, writing nothing, once the event playing the slot is released', async () => {
    const { service, writes } = serviceOver(choicesOf({ event: { id: 'event', isDraft: false } }));

    await expect(service.setSlotGames('titles', ['sec-title'], 'admin')).rejects.toMatchObject({ code: 'SPORT_EVENT_GAMES_LOCKED', statusCode: 409 });
    expect(writes).toEqual([]);
  });

  it('refuses with 409 SPORT_EVENT_GAMES_LOCKED, writing nothing, a listed game confirmed on another slot whose event is released', async () => {
    const { service, writes } = serviceOver(choicesOf({ lockedSlotIds: new Set(['bowls']) }));

    await expect(service.setSlotGames('titles', ['sec-title', 'army-navy'], 'admin')).rejects.toMatchObject({ code: 'SPORT_EVENT_GAMES_LOCKED', statusCode: 409 });
    expect(writes).toEqual([]);
  });

  it('keeps the slot\'s own games and confirms a game on no slot when another slot\'s event is released', async () => {
    const { service, writes } = serviceOver(choicesOf({ lockedSlotIds: new Set(['bowls']) }));

    await service.setSlotGames('titles', ['sec-title'], 'admin');

    expect(writes).toHaveLength(1);
  });

  it('refuses with 409 SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES a slot with no provider mapping', async () => {
    const { service } = serviceOver(choicesOf({ provider: null }));

    await expect(service.setSlotGames('titles', [], 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES', statusCode: 409 });
  });

  it('refuses with 422 SEASON_SLOT_GAME_NOT_IN_FEED a coded game or an unknown id, writing nothing', async () => {
    const { service, writes } = serviceOver(choicesOf());

    await expect(service.setSlotGames('titles', ['week-1'], 'admin')).rejects.toMatchObject({ code: 'SEASON_SLOT_GAME_NOT_IN_FEED', statusCode: 422 });
    expect(writes).toEqual([]);
  });
});
