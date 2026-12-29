/**
 * The Providers page's edits (#1997): a provider's settings and its leagues'. Nothing holds the
 * rows (#3383): every task reads them for each sync, so a save takes effect at the next one.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { ErrorDetailsArgs } from '@poolmaster/contract';
import type { ProviderSettingsRepository, SportRepository } from '@poolmaster/shared/db';
import type { ClutchCardOfferingReader } from '../sport-catalog/clutch-card-offering-reader';
import {
  changeTakesClutchCardAway,
  CLUTCH_CARD_STATS_SYNC,
  syncProviderOf,
  isConnectedProvider,
  TEST_DATA_PROVIDER,
  type ProviderLeagueSettings,
  type ProviderLeagueSettingsCreate,
  type ProviderLeagueSettingsUpdate,
  type ProviderSettings,
  type ProviderSettingsEdit,
} from '@poolmaster/shared/domain';
import type { ProviderWebhookSwitch } from './provider-webhook-switch';
import { requireSport } from '../sport-catalog/sport-row';
import { toStrandedClutchCards } from '../../mappers/sport-catalog.mapper';

export type ProviderSettingsErrorCode =
  | 'PROVIDER_NOT_FOUND'
  | 'PROVIDER_LEAGUE_NOT_FOUND'
  | 'PROVIDER_LEAGUES_NOT_ADDABLE'
  | 'PROVIDER_LEAGUE_CODE_TAKEN'
  | 'PROVIDER_CLUTCH_CARD_RUNNING'
  | 'PROVIDER_NOT_CALLED'
  | 'PROVIDER_TAKES_NO_DOCUMENTS'
  | 'PROVIDER_WEBHOOK_SECRET_MISSING'
  | 'TEST_DATA_NOT_ALLOWED';

const STATUS_BY_CODE: Record<ProviderSettingsErrorCode, number> = {
  PROVIDER_NOT_FOUND: 404,
  PROVIDER_LEAGUE_NOT_FOUND: 404,
  PROVIDER_LEAGUES_NOT_ADDABLE: 422,
  PROVIDER_LEAGUE_CODE_TAKEN: 409,
  PROVIDER_CLUTCH_CARD_RUNNING: 409,
  PROVIDER_NOT_CALLED: 422,
  PROVIDER_TAKES_NO_DOCUMENTS: 422,
  PROVIDER_WEBHOOK_SECRET_MISSING: 422,
  TEST_DATA_NOT_ALLOWED: 403,
};

/** A refusal of a provider's settings, with its code's typed details where it carries them (#3557). */
class ProviderSettingsError<C extends ProviderSettingsErrorCode = ProviderSettingsErrorCode> extends Error {
  readonly statusCode: number;
  readonly details: ErrorDetailsArgs<C>[0];

  constructor(message: string, readonly code: C, ...details: ErrorDetailsArgs<C>) {
    super(message);
    this.name = 'ProviderSettingsError';
    this.statusCode = STATUS_BY_CODE[code];
    this.details = details[0];
  }
}

export interface ProviderSettingsServiceDeps {
  repository: Pick<ProviderSettingsRepository, 'findById' | 'edit' | 'updateLeague' | 'createLeague' | 'createIfMissing'>;
  /** The sport a league added to a provider plays. */
  sports: Pick<SportRepository, 'findBySport'>;
  /** Whether this environment allows made-up test data (`allowsTestData`). */
  allowsTestData: boolean;
  webhooks: Pick<ProviderWebhookSwitch, 'isSecretSet'>;
  /** The sport leagues whose box scores read a provider, held while its player stats are turned off (#3536). */
  clutchCards: Pick<ClutchCardOfferingReader, 'holdLeaguesReadingStatsFrom' | 'findUnfinishedPlayerPickContests'>;
  logger?: FastifyBaseLogger;
}

/** Owns the Providers page's edits to a provider's and its leagues' settings. */
export class ProviderSettingsService {
  constructor(private readonly deps: ProviderSettingsServiceDeps) {}

  /**
   * Saves a provider's settings, with whether its secret is set. 404 PROVIDER_NOT_FOUND; 422
   * PROVIDER_WEBHOOK_SECRET_MISSING when its webhooks would be
   * switched on while its signing secret is not set here; 422 PROVIDER_NOT_CALLED when a provider
   * with no connection would have one changed or its webhooks switched on; 409
   * PROVIDER_CLUTCH_CARD_RUNNING when its player stats would be turned off while a sport league
   * whose box scores sync reads it has a Clutch Card not yet finished, which would then score,
   * rate and tier nothing (#3536). That check holds the provider and those leagues first.
   */
  async updateProvider(providerId: string, updates: ProviderSettingsEdit): Promise<{ provider: ProviderSettings; webhookSecretSet: boolean }> {
    // Only turning player stats off can take the Clutch Card away; turning them on can only add it,
    // so it holds nothing (#3536). Do not add a hold for symmetry.
    if (updates.hasPlayerStats === false) await this.assertNoClutchCardStranded(providerId);
    if (updates.webhooksEnabled === true || updates.connection !== undefined) {
      const current = await this.deps.repository.findById(providerId);
      if (current === null) throw notFound(providerId);
      if (!isConnectedProvider(current)) {
        throw new ProviderSettingsError(
          `${current.name} is not called over the network, so it has no connection to change and takes no webhooks.`,
          'PROVIDER_NOT_CALLED',
        );
      }
      if (updates.webhooksEnabled === true && !this.deps.webhooks.isSecretSet(current.code)) {
        this.deps.logger?.warn(
          { action: 'ingestion.providerSettings.webhookSecretMissing', providerId, providerCode: current.code },
          'Refused to switch a provider\'s webhooks on while its signing secret is not set',
        );
        throw new ProviderSettingsError(
          `${current.name}'s webhook signing secret is not set in this environment, so its webhooks cannot be switched on.`,
          'PROVIDER_WEBHOOK_SECRET_MISSING',
        );
      }
    }
    const saved = await this.deps.repository.edit(providerId, updates);
    if (saved === 'NOT_FOUND') throw notFound(providerId);
    this.deps.logger?.info(
      { action: 'ingestion.providerSettings.updated', providerId, providerCode: saved.code, fields: Object.keys(updates) },
      'Updated a provider\'s settings',
    );
    return { provider: saved, webhookSecretSet: this.deps.webhooks.isSecretSet(saved.code) };
  }

  /**
   * Refuses turning a provider's player stats off while it would take the Clutch Card away from a
   * sport league with one not yet finished (`changeTakesClutchCardAway`, the rule a profile edit
   * and a sync change are refused by).
   */
  private async assertNoClutchCardStranded(providerId: string): Promise<void> {
    const leagues = await this.deps.clutchCards.holdLeaguesReadingStatsFrom(providerId);
    const stranded = leagues.filter((league) => {
      const stats = syncProviderOf(league, CLUTCH_CARD_STATS_SYNC);
      // Every league held reads its box scores from this provider, whose stats would be off after.
      const syncs = stats === null ? [] : [{ syncKind: CLUTCH_CARD_STATS_SYNC, mapping: { ...stats, providerHasPlayerStats: false } }];
      return league.unfinishedCount > 0 && changeTakesClutchCardAway(league, { syncs });
    });
    if (stranded.length === 0) return;
    // Read once the leagues are held, so the refusal names the contests that held it back.
    const contests = await this.deps.clutchCards.findUnfinishedPlayerPickContests(stranded.map((league) => league.id));
    this.deps.logger?.warn(
      { action: 'ingestion.providerSettings.clutchCardRunning', providerId, sportLeagueIds: stranded.map((league) => league.id), unfinishedTotal: contests.total },
      'Refused to turn a provider\'s player stats off while a Clutch Card reading them runs',
    );
    const more = contests.total - contests.contests.length;
    throw new ProviderSettingsError(
      `The provider's player stats cannot be turned off while these Clutch Cards need them: ${contests.contests.map((contest) => `${contest.name} (${contest.sportLeagueName})`).join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}.`,
      'PROVIDER_CLUTCH_CARD_RUNNING',
      toStrandedClutchCards(contests),
    );
  }

  /**
   * Makes the test data provider's row where there is none and answers its id (#3282); calling it
   * again answers the same row and changes nothing. This task serves the provider at once, every
   * other task from its next read of the rows. 403 TEST_DATA_NOT_ALLOWED in an environment that
   * allows no test data, where nothing is written.
   */
  async createTestDataProvider(): Promise<{ providerId: string }> {
    if (!this.deps.allowsTestData) {
      this.deps.logger?.warn({ action: 'ingestion.providerSettings.testDataRefused', providerCode: TEST_DATA_PROVIDER.code }, 'Refused to make the test data provider where test data is not allowed');
      throw new ProviderSettingsError('This environment allows no test data, so it has no test data provider.', 'TEST_DATA_NOT_ALLOWED');
    }
    const provider = await this.deps.repository.createIfMissing(TEST_DATA_PROVIDER);
    this.deps.logger?.info({ action: 'ingestion.providerSettings.testDataProviderMade', providerId: provider.id, providerCode: provider.code }, 'The test data provider has its row');
    return { providerId: provider.id };
  }

  /**
   * Adds a league to a provider whose reads return loaded documents (#3282), which this task
   * serves from its next read of the rows on. 404 PROVIDER_NOT_FOUND; 422
   * PROVIDER_LEAGUES_NOT_ADDABLE for a provider the API calls over the network, whose leagues are
   * the ones its adapter reads; 409 PROVIDER_LEAGUE_CODE_TAKEN.
   */
  async createLeague(providerId: string, league: ProviderLeagueSettingsCreate): Promise<ProviderLeagueSettings> {
    const provider = await this.deps.repository.findById(providerId);
    if (provider === null) throw notFound(providerId);
    if (isConnectedProvider(provider)) {
      throw new ProviderSettingsError(`${provider.name}'s leagues are the ones its feed reads, so none can be added.`, 'PROVIDER_LEAGUES_NOT_ADDABLE');
    }
    const { sport, ...settings } = league;
    const { id: sportId } = await requireSport(this.deps.sports, sport);
    const saved = await this.deps.repository.createLeague(providerId, { ...settings, sportId });
    if (saved === 'CODE_TAKEN') {
      throw new ProviderSettingsError(`${provider.name} already has a league with the code "${league.code}".`, 'PROVIDER_LEAGUE_CODE_TAKEN');
    }
    this.deps.logger?.info(
      { action: 'ingestion.providerSettings.leagueCreated', providerId, providerLeagueId: saved.id, providerLeagueCode: saved.code },
      'Added a league to a provider',
    );
    return saved;
  }

  /**
   * Saves one of a provider's leagues. 404 PROVIDER_LEAGUE_NOT_FOUND when the provider has no such
   * league; 422 PROVIDER_TAKES_NO_DOCUMENTS for expected gaps between loads given to a league of a
   * provider the API calls over the network, which nothing is loaded for. A refusal saves nothing.
   */
  async updateLeague(providerId: string, leagueId: string, updates: ProviderLeagueSettingsUpdate): Promise<ProviderLeagueSettings> {
    if (updates.loadExpectations !== undefined && updates.loadExpectations.length > 0) {
      const provider = await this.deps.repository.findById(providerId);
      if (provider !== null && isConnectedProvider(provider)) {
        throw new ProviderSettingsError(`${provider.name} is read over the network, so nothing is loaded for its leagues and they take no expected gap between loads.`, 'PROVIDER_TAKES_NO_DOCUMENTS');
      }
    }
    const saved = await this.deps.repository.updateLeague(providerId, leagueId, updates);
    if (saved === null) {
      throw new ProviderSettingsError(`Provider ${providerId} has no league ${leagueId}.`, 'PROVIDER_LEAGUE_NOT_FOUND');
    }
    this.deps.logger?.info(
      { action: 'ingestion.providerSettings.leagueUpdated', providerId, providerLeagueId: leagueId, providerLeagueCode: saved.code, fields: Object.keys(updates) },
      'Updated a provider league\'s settings',
    );
    return saved;
  }
}

function notFound(providerId: string): ProviderSettingsError {
  return new ProviderSettingsError(`Provider ${providerId} was not found.`, 'PROVIDER_NOT_FOUND');
}
