/**
 * Unit tests — Ingestion module (ProviderRegistry, EventFeedSync)
 *
 * Tests the core ingestion classes with mocked providers.
 */

import { allReadSlate } from '../../support/feed-rows';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { readThenWritten } from '../../support/fetch-then-write';
import { EventFeedSync } from '../../../packages/core-api/src/modules/ingestion/core/event-feed-sync';
import type { IngestionCallbacks } from '../../../packages/core-api/src/modules/ingestion/core/event-feed-sync';
import { emptySyncWriteDiagnostics } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import type {
  SportDataProvider,
} from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { CodedError, ProviderCode, ProviderSyncKind } from '@poolmaster/shared/domain';
import { balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { feedScope } from '../../support/balldontlie-feed-scope';
import { thrownBy } from '../../support/narrow';
import { syncedBy, eventsMappingOf } from '../../support/selected-mapping';
import type { ProviderLiveScores } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';

// ---------------------------------------------------------------------------
// Helpers — mock provider
// ---------------------------------------------------------------------------

function createMockProvider(overrides: Partial<SportDataProvider> = {}): SportDataProvider {
  return {
    providerCode: ProviderCode.BALLDONTLIE,
    hasReaderFor: jest.fn().mockReturnValue(true),
    getUpcomingEvents: jest.fn().mockResolvedValue(allReadSlate([])),
    getEventDetails: jest.fn().mockResolvedValue(null),
    getLiveScores: jest.fn().mockResolvedValue({ category: 'GOLF', notStartedExternalIds: [], failedRows: [], externalEventId: 'evt-ext', rounds: [] } satisfies ProviderLiveScores),
    ...overrides,
  };
}

function createMockCallbacks(overrides: Partial<IngestionCallbacks> = {}): IngestionCallbacks {
  return {
    onEventDetail: jest.fn().mockResolvedValue({ writeDiagnostics: emptySyncWriteDiagnostics() }),
    onLiveScores: jest.fn().mockResolvedValue(emptyLiveScorePersistenceResult()),
    ...overrides,
  };
}

function emptyLiveScorePersistenceResult() {
  return {
    updatesReturned: 0,
    updatesPersisted: 0,
    changed: [],
    updatesSkipped: 0,
    writeDiagnostics: {
      summary: {
        total: 0,
        unchanged: 0,
        created: 0,
        updated: 0,
        deleted: 0,
      },
      rows: [],
    },
  };
}

// ---------------------------------------------------------------------------
// ProviderRegistry
// ---------------------------------------------------------------------------

/** A second Provider code, which only test code has: production has one Provider. */
const OTHER_PROVIDER = 'OTHER_FEED' as ProviderCode;

/** A sport league whose selected mapping names the provider with this code. */
function leagueSyncedFrom(name: string, providerCode: ProviderCode, providerIsEnabled = true) {
  return { name, syncProviders: syncedBy({ providerCode, providerName: `${providerCode} feed`, providerIsEnabled, providerLeagueCode: name.toLowerCase() }) };
}

describe('ProviderRegistry', () => {
  let registry: ProviderRegistry;

  beforeEach(() => {
    registry = new ProviderRegistry();
  });

  it('finds the adapter built for a Provider code, and none for a code with no adapter built', () => {
    const provider = createMockProvider({ providerCode: ProviderCode.BALLDONTLIE });
    registry.register(provider);

    expect(registry.byCode(ProviderCode.BALLDONTLIE)).toBe(provider);
    expect(registry.byCode(OTHER_PROVIDER)).toBeNull();
    expect(registry.builtCodes()).toEqual(new Set([ProviderCode.BALLDONTLIE]));
  });

  it('replaces a Provider\'s earlier adapter with the one registered after it', () => {
    const first = createMockProvider({ providerCode: ProviderCode.BALLDONTLIE });
    const second = createMockProvider({ providerCode: ProviderCode.BALLDONTLIE });
    registry.register(first);
    registry.register(second);

    expect(registry.byCode(ProviderCode.BALLDONTLIE)).toBe(second);
    expect(registry.builtCodes()).toEqual(new Set([ProviderCode.BALLDONTLIE]));
  });

  it('resolves a sport league to the provider its selected mapping names, with that mapping', () => {
    const provider = createMockProvider();
    registry.register(provider);
    const league = leagueSyncedFrom('NBA', ProviderCode.BALLDONTLIE);

    expect(registry.forLeague(league, ProviderSyncKind.EVENTS)).toEqual({ provider, mapping: eventsMappingOf(league) });
  });

  it('resolves two leagues of one sport synced from different providers to each one\'s own provider', () => {
    const balldontlie = createMockProvider({ providerCode: ProviderCode.BALLDONTLIE });
    const other = createMockProvider({ providerCode: OTHER_PROVIDER });
    registry.register(balldontlie);
    registry.register(other);

    expect(registry.forLeague(leagueSyncedFrom('NBA', ProviderCode.BALLDONTLIE), ProviderSyncKind.EVENTS).provider).toBe(balldontlie);
    expect(registry.forLeague(leagueSyncedFrom('WNBA', OTHER_PROVIDER), ProviderSyncKind.EVENTS).provider).toBe(other);
  });

  it('refuses a league with no selected mapping as not synced (422), with no fallback to a provider of its sport', () => {
    registry.register(createMockProvider());

    const refusal = (() => {
      try {
        registry.forLeague({ name: 'US Thoroughbred', syncProviders: [] }, ProviderSyncKind.EVENTS);
      } catch (error) {
        return error;
      }
      return undefined;
    })();

    expect(refusal).toBeInstanceOf(CodedError);
    expect(refusal).toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED'});
  });

  it('refuses a kind the league has no provider for (422), though another kind of it is synced', () => {
    registry.register(createMockProvider());
    const eventsOnly = { name: 'NBA', syncProviders: leagueSyncedFrom('NBA', ProviderCode.BALLDONTLIE).syncProviders.filter((row) => row.syncKind === ProviderSyncKind.EVENTS) };

    expect(registry.forLeague(eventsOnly, ProviderSyncKind.EVENTS).mapping.providerCode).toBe(ProviderCode.BALLDONTLIE);
    expect(thrownBy(() => registry.forLeague(eventsOnly, ProviderSyncKind.ROSTER))).toMatchObject({ code: 'SPORT_LEAGUE_NOT_SYNCED'});
  });

  it('refuses a league whose selected provider has no adapter built here (409 PROVIDER_NOT_RUNNING)', () => {
    registry.register(createMockProvider());

    expect(thrownBy(() => registry.forLeague(leagueSyncedFrom('EPL', OTHER_PROVIDER), ProviderSyncKind.EVENTS))).toMatchObject({ code: 'PROVIDER_NOT_RUNNING' });
  });

  it('refuses a league whose mapping read its provider as switched off, though the adapter is built (409 PROVIDER_NOT_RUNNING)', () => {
    registry.register(createMockProvider());

    expect(thrownBy(() => registry.forLeague(leagueSyncedFrom('NBA', ProviderCode.BALLDONTLIE, false), ProviderSyncKind.EVENTS))).toMatchObject({ code: 'PROVIDER_NOT_RUNNING' });
  });

  it('answers a provider as running only while the row the caller read is switched on and its adapter is built', () => {
    const provider = createMockProvider();
    registry.register(provider);

    expect(registry.running({ code: ProviderCode.BALLDONTLIE, isEnabled: true })).toBe(provider);
    expect(registry.running({ code: ProviderCode.BALLDONTLIE, isEnabled: false })).toBeNull();
    expect(registry.running({ code: OTHER_PROVIDER, isEnabled: true })).toBeNull();
  });

  it('gives an event the adapter of its feed scope\'s provider while that row is switched on, and none once it is switched off', () => {
    const provider = createMockProvider({ providerCode: ProviderCode.BALLDONTLIE });
    registry.register(provider);
    const on = { providerLeague: balldontlieLeague('nba') };
    const off = { providerLeague: { ...on.providerLeague, provider: { ...on.providerLeague.provider, isEnabled: false } } };

    expect(registry.forEvent(on)).toBe(provider);
    expect(registry.forEvent(off)).toBeNull();
  });

  it('gives an event with no feed scope no adapter, though one is built: no row says its provider is switched on', () => {
    registry.register(createMockProvider({ providerCode: ProviderCode.BALLDONTLIE }));

    expect(registry.forEvent(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// EventFeedSync
// ---------------------------------------------------------------------------

describe('EventFeedSync', () => {
  let registry: ProviderRegistry;
  let callbacks: IngestionCallbacks;

  beforeEach(() => {
    registry = new ProviderRegistry();
    callbacks = createMockCallbacks();
  });

  describe('pollLiveScores', () => {
    it('pool-master-rop.78.3 — polls live scores and forwards typed LiveScoreResult', async () => {
      const mockResult: ProviderLiveScores = {
        category: 'GOLF',
        notStartedExternalIds: [],
        failedRows: [],
        externalEventId: 'evt-1',
        rounds: [
          {
            participantExternalId: 'player-1',
            round: 1,
            strokes: 72,
            scoreToPar: 0,
            status: null,
          },
        ],
      };
      const provider = createMockProvider({
        getLiveScores: jest.fn().mockResolvedValue(mockResult),
      });
      registry.register(provider);

      const feeds = new EventFeedSync(registry, callbacks, () => new Date());
      const scope = feedScope('pga', null);
      const job = await readThenWritten(feeds.fetchEventScores('GOLF', ProviderCode.BALLDONTLIE, 'evt-1', 'sport-event-evt-1', scope));

      expect(job.status).toBe('COMPLETED');
      expect(job.recordsProcessed).toBe(1);
      expect(callbacks.onLiveScores).toHaveBeenCalledWith(mockResult, { sportEventId: 'sport-event-evt-1', providerRowId: scope.providerLeague.provider.id, providerCode: ProviderCode.BALLDONTLIE });
    });
  });
});

// publishStatEvents and the legacy stat.received bus event were retired in
// pool-master-rop.78.3 (plans/117 §10.3). The replacement
// publishLiveScoreUpdate is exercised by
// tests/unit/core-api/score-publisher.test.ts.
