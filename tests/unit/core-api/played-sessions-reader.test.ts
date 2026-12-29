import type { MappingSessionTypes } from '@poolmaster/shared/db';
import { NO_PLAYED_SESSIONS, ProviderCode } from '@poolmaster/shared/domain';
import { PlayedSessionsReader } from '../../../packages/core-api/src/modules/sport-catalog/played-sessions-reader';

function readerOver(mapping: MappingSessionTypes | null) {
  const seasons = { findSessionTypes: jest.fn(async () => mapping), findScoresSessionTypes: jest.fn(async () => mapping) };
  const providers = { findProvidersOfLeagues: jest.fn(async () => new Map([
    ['f1-at-feed', { id: 'feed', code: ProviderCode.BALLDONTLIE, name: 'Feed', namesOurKeys: false }],
    ['f1-at-ours', { id: 'ours', code: ProviderCode.POOLMASTER, name: 'Ours', namesOurKeys: true }],
  ])) };
  return { reader: new PlayedSessionsReader({ seasons, providers }), seasons, providers };
}

describe('PlayedSessionsReader', () => {
  it('plays only the session types a mapping names at a feed, and every session at a provider that names our own keys', async () => {
    const atFeed = readerOver({ providerLeagueId: 'f1-at-feed', sessionTypes: ['race', 'sprint'] });
    const atOurs = readerOver({ providerLeagueId: 'f1-at-ours', sessionTypes: ['race'] });

    await expect(atFeed.reader.ofMapping('mapping')).resolves.toEqual({ every: false, types: new Set(['race', 'sprint']) });
    await expect(atOurs.reader.ofMapping('mapping')).resolves.toEqual({ every: true });
    expect(atFeed.seasons.findSessionTypes).toHaveBeenCalledWith('mapping');
  });

  it('answers the sessions of the mapping a league\'s scores sync reads, and none for a league whose scores are not synced, without asking for a provider', async () => {
    const synced = readerOver({ providerLeagueId: 'f1-at-feed', sessionTypes: ['race'] });
    const unsynced = readerOver(null);

    await expect(synced.reader.ofScoresSync('f1')).resolves.toEqual({ every: false, types: new Set(['race']) });
    expect(synced.seasons.findScoresSessionTypes).toHaveBeenCalledWith('f1');
    await expect(unsynced.reader.ofScoresSync('f1')).resolves.toEqual(NO_PLAYED_SESSIONS);
    expect(unsynced.providers.findProvidersOfLeagues).not.toHaveBeenCalled();
  });

  it('fails, naming it, when the provider league a mapping names was not read, rather than playing no session', async () => {
    await expect(readerOver({ providerLeagueId: 'gone', sessionTypes: ['race'] }).reader.ofMapping('mapping')).rejects.toThrow('No provider league gone');
  });
});
