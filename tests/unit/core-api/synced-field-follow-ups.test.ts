import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { FieldOrderBasis, SportEventStatus, type SportEvent, StartPrecision } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { syncEventGamesAndTiersJob, SyncEventGamesAndTiersJobPayloadSchema, type SyncEventGamesAndTiersJobPayload } from '../../../packages/core-api/src/modules/events/synced-field-follow-up-job';
import type { ProviderScheduledGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { testJobQueue } from '../../support/domain-events';
import { SyncedFieldFollowUps } from '../../../packages/core-api/src/modules/events/synced-field-follow-ups';
import type { ProviderGameSlateService } from '../../../packages/core-api/src/modules/events/provider-game-slate';
import type { SyncedFieldValuationService } from '../../../packages/core-api/src/modules/events/synced-field-valuation';
import { mockFn } from '../../support/mock-fn';
import { timed } from '../../support/timed-starts';

/** The Provider row (`providers.id`) the sync read, as its findings are raised under it (#3406). */
const PROVIDER_ROW_ID = '0b3c1f9e-6d1a-4c55-9a5e-2f1d8e7c6b40';

// The SYNC_EVENT_GAMES_AND_TIERS job (#1952): what a field sync used to run inline after its
// write, the provider's games and then the tiers and prices, now run from the job's payload.

const KICKOFF = '2026-09-13T17:00:00.000Z';
const PAYLOAD: SyncEventGamesAndTiersJobPayload = {
  sportEventId: 'sport-event-1',
  providerId: 'balldontlie', providerRowId: PROVIDER_ROW_ID,
  externalId: 'week-2',
  games: [{ games: [{ providerGameId: 'g1', gameNumber: 1 }], teams: { homeExternalId: 'bears', awayExternalId: 'lions' }, scheduledAt: { at: KICKOFF, precision: StartPrecision.DATE_TIME } }],
};

const UNCHANGED_VALUATION = {
  outcome: 'VALUED' as const,
  sportEventId: 'sport-event-1',
  tiers: { result: 'UNCHANGED' as const, basis: FieldOrderBasis.ODDS, tierCount: 4 },
  prices: { result: 'UNCHANGED' as const, basis: FieldOrderBasis.ODDS, pricedCount: 32, platformPricingProfileId: 'pricing-profile-default' },
};

function followUps(options: {
  slate?: Awaited<ReturnType<ProviderGameSlateService['afterFieldLoad']>>;
  valuation?: Awaited<ReturnType<SyncedFieldValuationService['afterFieldLoad']>>;
} = {}) {
  const steps: string[] = [];
  const providerGames = { afterFieldLoad: mockFn<ProviderGameSlateService['afterFieldLoad']>(async () => { steps.push('games'); return options.slate ?? null; }) };
  const valuation = { afterFieldLoad: mockFn<SyncedFieldValuationService['afterFieldLoad']>(async () => { steps.push('tiers'); return options.valuation ?? UNCHANGED_VALUATION; }) };
  const sportEvents = { findById: jest.fn(async (id: string) => (id === 'sport-event-1' ? { id, sportLeagueId: 'nfl' } as SportEvent : null)) };
  const findings = { checkEventOfProvider: jest.fn(async (_check: unknown) => undefined) };
  return { steps, providerGames, valuation, findings, service: calledVia(new SyncedFieldFollowUps({ providerGames, valuation, sportEvents, findings }), viaJobHandler) };
}

describe('SyncedFieldFollowUps, a field sync\'s follow-up job', () => {
  it('syncs the provider\'s games first, with their kickoffs back as instants, and then tiers and prices the field', async () => {
    const { steps, providerGames, valuation, service } = followUps({ slate: { outcome: 'LOADED', sportEventId: 'sport-event-1', matchCount: 1 } });

    await service.run(PAYLOAD);

    expect(steps).toEqual(['games', 'tiers']);
    expect(providerGames.afterFieldLoad).toHaveBeenCalledWith({
      sportEventId: 'sport-event-1',
      providerId: 'balldontlie', providerRowId: PROVIDER_ROW_ID,
      externalId: 'week-2',
      games: [{ games: [{ providerGameId: 'g1', gameNumber: 1 }], teams: { homeExternalId: 'bears', awayExternalId: 'lions' }, scheduledAt: timed(new Date(KICKOFF)) }],
    });
    expect(valuation.afterFieldLoad).toHaveBeenCalledWith({ sportEventId: 'sport-event-1', providerId: 'balldontlie', externalId: 'week-2' });
  });

  it('carries a series\' later games\' own starts through the job\'s payload and back as instants, Game 1 with none, and a game with no kickoff yet as none', async () => {
    const series: ProviderScheduledGame = {
      games: [{ providerGameId: 's1', gameNumber: 1 }, { providerGameId: 's2', gameNumber: 2, startsAt: timed(new Date('2026-09-15T23:30:00.000Z')) }],
      teams: { homeExternalId: 'aces', awayExternalId: 'liberty' }, scheduledAt: timed(new Date(KICKOFF)),
    };
    const undated: ProviderScheduledGame = { games: [{ providerGameId: 't1', gameNumber: 1 }], teams: { homeExternalId: 'lynx', awayExternalId: 'storm' }, scheduledAt: null };
    // The field sync job queues its follow-up.
    const job = viaJobHandler(() => syncEventGamesAndTiersJob(testJobQueue(), { sportEvent: { id: 'sport-event-1', status: SportEventStatus.DRAFT }, providerId: 'balldontlie', providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: [series, undated] }));
    const { providerGames, service } = followUps();

    await service.run(SyncEventGamesAndTiersJobPayloadSchema.parse(job.payload));

    expect(providerGames.afterFieldLoad).toHaveBeenCalledWith({ sportEventId: 'sport-event-1', providerId: 'balldontlie', providerRowId: PROVIDER_ROW_ID, externalId: '2026', games: [series, undated] });
  });

  it('lists no games when the provider listed none', async () => {
    const { providerGames, service } = followUps();

    await service.run({ sportEventId: 'sport-event-1', providerId: 'balldontlie', providerRowId: PROVIDER_ROW_ID, externalId: 'postseason' });

    expect(providerGames.afterFieldLoad).toHaveBeenCalledWith({ sportEventId: 'sport-event-1', providerId: 'balldontlie', providerRowId: PROVIDER_ROW_ID, externalId: 'postseason' });
  });

  it('reports the games it loaded and the tiers and prices it made, with the run\'s stats, as the job\'s result', async () => {
    const { service } = followUps({
      slate: { outcome: 'MATCHES_UPDATED', sportEventId: 'sport-event-1', matches: [{ roundNumber: 1, matchNumber: 1 }, { roundNumber: 1, matchNumber: 2 }] },
      valuation: { ...UNCHANGED_VALUATION, tiers: { result: 'MADE', basis: FieldOrderBasis.ODDS, tierCount: 4 }, prices: { result: 'MADE', basis: FieldOrderBasis.ODDS, pricedCount: 32, platformPricingProfileId: 'pricing-profile-default' } },
    });

    expect(await service.run(PAYLOAD)).toEqual({
      changedCount: 2 + 4 + 32,
      result: {
        games: { outcome: 'MATCHES_UPDATED', sportEventId: 'sport-event-1', matches: [{ roundNumber: 1, matchNumber: 1 }, { roundNumber: 1, matchNumber: 2 }] },
        stats: { tiersMadeFromODDS: 4, pricesMadeFromODDS: 32 },
        warnings: [],
      },
    });
  });

  it('keeps a run that changed nothing but failed to tier and price, so Activity shows the warning', async () => {
    const { service } = followUps({ slate: { outcome: 'UNCHANGED', sportEventId: 'sport-event-1' }, valuation: { outcome: 'FAILED', message: 'no tier profile' } });

    expect(await service.run(PAYLOAD)).toEqual({
      changedCount: 0,
      result: {
        games: { outcome: 'UNCHANGED', sportEventId: 'sport-event-1' },
        stats: {},
        warnings: [{ code: 'TIERS_AND_PRICES_NOT_MADE', message: 'Tiers and prices were not made from the field: no tier profile' }],
      },
    });
  });

  it('raises a GAMES_NOT_SYNCED finding on the event when its listed games failed to sync, and keeps the run, rather than reading as if none were listed', async () => {
    // The slate logs a failure and answers null, as it does when no games were listed.
    const { service, findings } = followUps({ slate: null });

    expect(await service.run(PAYLOAD)).toEqual({
      changedCount: 0,
      result: {
        games: { outcome: 'FAILED' },
        stats: { tiersUnchanged: 4, pricesUnchanged: 32 },
        warnings: [],
      },
    });
    expect(findings.checkEventOfProvider).toHaveBeenCalledWith({
      kind: 'GAMES_NOT_SYNCED', sportLeagueId: 'nfl', sportEventId: 'sport-event-1', providerRowId: PROVIDER_ROW_ID, found: true,
    });
  });

  it('resolves the event\'s GAMES_NOT_SYNCED finding once its listed games sync', async () => {
    const { service, findings } = followUps({ slate: { outcome: 'UNCHANGED', sportEventId: 'sport-event-1' } });

    await service.run(PAYLOAD);

    expect(findings.checkEventOfProvider).toHaveBeenCalledWith(expect.objectContaining({ kind: 'GAMES_NOT_SYNCED', found: false }));
  });

  it('checks no games finding when the provider listed none, or the event is gone', async () => {
    const { service, findings } = followUps();

    await service.run({ sportEventId: 'sport-event-1', providerId: 'balldontlie', providerRowId: PROVIDER_ROW_ID, externalId: 'week-2' });
    await service.run({ ...PAYLOAD, sportEventId: 'deleted-event' });

    expect(findings.checkEventOfProvider).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'GAMES_NOT_SYNCED' }));
  });

  it('raises a FIELD_HAS_NO_ORDER finding on the event when no source its league\'s profiles list orders the field', async () => {
    const { service, findings } = followUps({ valuation: { outcome: 'SKIPPED', reason: 'NO_ORDER' } });

    await service.run(PAYLOAD);

    expect(findings.checkEventOfProvider).toHaveBeenCalledWith({
      kind: 'FIELD_HAS_NO_ORDER', sportLeagueId: 'nfl', sportEventId: 'sport-event-1', providerRowId: PROVIDER_ROW_ID, found: true,
    });
  });

  it('resolves the event\'s FIELD_HAS_NO_ORDER finding once a valuation orders the field', async () => {
    const { service, findings } = followUps();

    await service.run(PAYLOAD);

    expect(findings.checkEventOfProvider).toHaveBeenCalledWith(expect.objectContaining({ kind: 'FIELD_HAS_NO_ORDER', found: false }));
  });

  it('leaves the FIELD_HAS_NO_ORDER finding alone when the event is locked or the valuation failed, since neither says whether the field has an order', async () => {
    for (const valuation of [{ outcome: 'SKIPPED', reason: 'LOCKED' }, { outcome: 'FAILED', message: 'boom' }] as const) {
      const { service, findings } = followUps({ valuation });

      await service.run(PAYLOAD);

      expect(findings.checkEventOfProvider).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'FIELD_HAS_NO_ORDER' }));
    }
  });

  it('leaves no Activity row when the provider listed no games and the tiers and prices are unchanged', async () => {
    const { service } = followUps();

    expect(await service.run({ sportEventId: 'sport-event-1', providerId: 'balldontlie', providerRowId: PROVIDER_ROW_ID, externalId: 'week-2' })).toBe(DISCARD_BACKGROUND_JOB);
  });

  it('leaves no Activity row for a run that changed nothing and has nothing to report, as most repeat syncs are', async () => {
    const { service } = followUps({ slate: { outcome: 'UNCHANGED', sportEventId: 'sport-event-1' } });

    expect(await service.run(PAYLOAD)).toBe(DISCARD_BACKGROUND_JOB);
  });
});
