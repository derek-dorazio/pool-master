import { describe, expect, it, jest } from '@jest/globals';
import { CompetitionFieldSource, MatchFormat, ParticipantType, ProviderCode, ProviderEventIdKind, Sport, SportEventStatus, UnplacedProviderGameReason, type SportLeagueParticipantProviderMapping, } from '@poolmaster/shared/domain';
import type { FieldSyncTarget } from '@poolmaster/shared/db';
import { buildParticipant, buildSportEvent, buildSportEventParticipant, eventSyncedBy } from '../../factories';
import { feedScope } from '../../support/balldontlie-feed-scope';
import { zSportEventUnplacedGamesResponse } from '@poolmaster/contract/sdk/schemas';
import { UnplacedGamesRead, type UnplacedGamesReadDeps } from '../../../packages/core-api/src/modules/events/unplaced-games-read';
import type { UnplacedProviderGame } from '../../../packages/core-api/src/modules/events/provider-game-slate';
import { ProviderLeagueRefusedError, type SportDataProvider, type SportEventDetail } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { toUnplacedGameDto } from '../../../packages/core-api/src/mappers/unplaced-games.mapper';
import { fakeSportDataProvider } from '../../support/fake-sport-data-provider';
import type { WholeSportEvent } from '../../support/sport-event-reads';

const EVENT_ID = '0b6f3c5e-1d2a-4c4b-8f0e-3a9d6c1e2f10';
const PROVIDER = ProviderCode.BALLDONTLIE;
/** A synced event whose field its provider reads by the event's own id there. */
const EVENT = buildSportEvent({ id: EVENT_ID, sport: Sport.FOOTBALL, syncProviderCode: PROVIDER, providerMappings: [{ providerCode: PROVIDER, providerName: 'BALLDONTLIE', externalId: 'ext-1' }] });
const SCOPE = feedScope('NFL', null);
const TARGET: FieldSyncTarget = { id: EVENT_ID, status: SportEventStatus.SCHEDULED, sportLeagueSeasonId: 'season-2026', sportLeague: { id: 'sport-league-1', participantType: ParticipantType.TEAM }, slots: [{ matchFormat: MatchFormat.HEAD_TO_HEAD, fieldSource: CompetitionFieldSource.FEED, placesByConfirmedGames: false, placedGameIds: [] }] };
const mapping = (externalId: string, participantId: string): SportLeagueParticipantProviderMapping => ({ id: `m-${externalId}`, participantId, sportLeagueId: 'sport-league-1', participantType: ParticipantType.TEAM, providerId: 'provider-1', providerName: 'BALLDONTLIE', externalId, mappedAt: new Date('2027-01-01'), createdAt: new Date('2027-01-01'), updatedAt: new Date('2027-01-01') });
const DETAIL: SportEventDetail = { providerCode: PROVIDER, externalId: 'ext-1', sport: Sport.FOOTBALL, idKind: ProviderEventIdKind.EVENT, name: 'Playoffs', startDate: new Date('2027-01-10T18:00:00Z'), providerSlots: [], participants: [], games: [] };

function read({ event = EVENT, provider = fakeSportDataProvider({ getEventDetails: () => Promise.resolve(DETAIL) }), unplaced = [] }: { event?: WholeSportEvent | null; provider?: SportDataProvider | null; unplaced?: UnplacedProviderGame[] } = {}) {
  const deps = {
    sportEvents: { findBracketSyncTarget: jest.fn(() => Promise.resolve(event)), findFeedScope: jest.fn(() => Promise.resolve(SCOPE)), findFieldSyncTarget: jest.fn(() => Promise.resolve(TARGET)) },
    registry: { forEvent: () => provider },
    providerGames: { unplacedGames: jest.fn(() => Promise.resolve(unplaced)) },
    mappings: { findByProviderExternalIds: jest.fn(() => Promise.resolve([mapping('home', 'p-home'), mapping('away', 'p-away')])) },
    field: { findBySportEvent: () => Promise.resolve([buildSportEventParticipant({ sportEventId: EVENT_ID, participantId: 'p-home' })]) },
    participants: { findByIds: () => Promise.resolve([buildParticipant({ id: 'p-home', name: 'Home Team' })]) },
  } satisfies UnplacedGamesReadDeps;
  return { deps, service: new UnplacedGamesRead(deps) };
}

const reseeded: UnplacedProviderGame = { providerGameId: 'g1', roundNumber: 2, teams: { homeExternalId: 'home', awayExternalId: 'away' }, reason: UnplacedProviderGameReason.RESEED_PAIRED_DIFFERENTLY };

describe('A root admin\'s read of an event\'s unplaced provider games', () => {
  it('names a team on the event\'s field and leaves one off it unnamed, keeping each game\'s round and reason, and lists a game with no teams yet with none', async () => {
    const teamless: UnplacedProviderGame = { providerGameId: 'g2', roundNumber: null, teams: null, reason: UnplacedProviderGameReason.ROUND_NOT_STATED };
    const { service } = read({ unplaced: [teamless, reseeded] });
    await expect(service.unplacedGames(EVENT_ID)).resolves.toEqual([
      { providerGameId: 'g2', roundNumber: null, home: null, away: null, reason: UnplacedProviderGameReason.ROUND_NOT_STATED },
      { providerGameId: 'g1', roundNumber: 2, home: { feedId: 'home', name: 'Home Team' }, away: { feedId: 'away', name: null }, reason: UnplacedProviderGameReason.RESEED_PAIRED_DIFFERENTLY },
    ]);
  });

  it('reads no team names when no game is unplaced', async () => {
    const { deps, service } = read();
    await expect(service.unplacedGames(EVENT_ID)).resolves.toEqual([]);
    expect(deps.mappings.findByProviderExternalIds).not.toHaveBeenCalled();
  });

  it('answers none when the provider has no detail for the event, asking nothing of the bracket', async () => {
    const { deps, service } = read({ provider: fakeSportDataProvider({ getEventDetails: () => Promise.resolve(null) }) });
    await expect(service.unplacedGames(EVENT_ID)).resolves.toEqual([]);
    expect(deps.providerGames.unplacedGames).not.toHaveBeenCalled();
  });

  it('refuses an unknown event with 404 SPORT_EVENT_NOT_FOUND', async () => {
    await expect(read({ event: null }).service.unplacedGames(EVENT_ID)).rejects.toMatchObject({ code: 'SPORT_EVENT_NOT_FOUND', statusCode: 404 });
  });

  it('refuses an event whose field no provider syncs with 422 SPORT_LEAGUE_NOT_SYNCED, reading no provider', async () => {
    const unsynced: WholeSportEvent = { ...EVENT, kindSyncProviders: eventSyncedBy(undefined) };
    const { deps, service } = read({ event: unsynced });
    await expect(service.unplacedGames(EVENT_ID)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 422 });
    expect(deps.sportEvents.findFeedScope).not.toHaveBeenCalled();
  });

  it('refuses an event its provider has no id for and its Season none either with 422 SPORT_LEAGUE_NOT_SYNCED', async () => {
    const noId: WholeSportEvent = { ...EVENT, providerMappings: [] };
    await expect(read({ event: noId }).service.unplacedGames(EVENT_ID)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED', statusCode: 422 });
  });

  it('refuses with 404 PROVIDER_NOT_FOUND when the event\'s provider does not run here', async () => {
    await expect(read({ provider: null }).service.unplacedGames(EVENT_ID)).rejects.toMatchObject({ code: 'PROVIDER_NOT_FOUND', statusCode: 404 });
  });

  it('answers 422 PROVIDER_LEAGUE_REFUSED when the provider\'s plan refuses the league, as the field sync reads it', async () => {
    const refusing = fakeSportDataProvider({ getEventDetails: () => Promise.reject(new ProviderLeagueRefusedError('BALLDONTLIE', 'NFL', 401)) });
    await expect(read({ provider: refusing }).service.unplacedGames(EVENT_ID)).rejects.toMatchObject({ code: 'PROVIDER_LEAGUE_REFUSED', statusCode: 422 });
  });

  it('maps each game to a DTO the response schema accepts', () => {
    const dto = toUnplacedGameDto({ providerGameId: 'g1', roundNumber: 2, home: { feedId: 'home', name: 'Home Team' }, away: { feedId: 'away', name: null }, reason: UnplacedProviderGameReason.FITS_NO_MATCH });
    expect(zSportEventUnplacedGamesResponse.parse({ games: [dto] }).games).toEqual([dto]);
  });
});
