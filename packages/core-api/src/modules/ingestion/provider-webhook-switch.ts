/**
 * Whether each provider's webhooks are on (#1997): its Provider row is enabled with
 * `webhooksEnabled`, and its signing secret is set in this environment (Secrets Manager, through
 * the task definition). The flag without the secret is refused on the Providers page, logged at
 * startup, and raised as an ERROR finding by the worker on each league the Provider syncs (#1999).
 */
import type { FastifyBaseLogger } from 'fastify';
import type { ProviderCode, ProviderSettings } from '@poolmaster/shared/domain';
import type { ProviderSettingsRepository } from '@poolmaster/shared/db';
import type { Credential } from '../../core/config';

/** Each provider's webhook signing secret, by its code; a provider with none set is null or left out. */
type ProviderWebhookSecrets = Readonly<Partial<Record<ProviderCode, Credential | null>>>;

/** The row fields that say whether a provider's webhooks are switched on. */
type WebhookFlags = Pick<ProviderSettings, 'code' | 'isEnabled' | 'webhooksEnabled'>;

export class ProviderWebhookSwitch {
  constructor(
    /** The Provider rows, read for each question that asks about every provider (#3383). */
    private readonly providers: Pick<ProviderSettingsRepository, 'findAll' | 'findEnabled'>,
    private readonly secrets: ProviderWebhookSecrets,
  ) {}

  /** Whether the provider's signing secret is set here. */
  isSecretSet(code: ProviderCode): boolean {
    return this.secretOf(code) !== null;
  }

  /**
   * The provider's signing secret while its webhooks are on, from its row as the caller just read
   * it; null while they are off or the provider has no row.
   */
  activeSecret(provider: WebhookFlags | null): Credential | null {
    return provider !== null && isOn(provider) ? this.secretOf(provider.code) : null;
  }

  private secretOf(code: ProviderCode): Credential | null {
    return this.secrets[code] ?? null;
  }

  /** Whether the provider's webhooks are on. */
  isOn(provider: WebhookFlags): boolean {
    return isOn(provider) && this.isSecretSet(provider.code);
  }

  /** The providers whose webhooks are on, read now. */
  async onProviders(): Promise<ProviderSettings[]> {
    return (await this.providers.findEnabled()).filter((provider) => this.isOn(provider));
  }

  /** Whether the provider's webhooks are switched on while its signing secret is not set here. */
  isFlagWithoutSecret(provider: WebhookFlags): boolean {
    return isOn(provider) && !this.isSecretSet(provider.code);
  }

  /** Logs each provider whose webhooks are switched on while its signing secret is not set. */
  async warnFlagsWithoutSecret(logger?: FastifyBaseLogger): Promise<void> {
    for (const provider of await this.providers.findAll()) {
      if (this.isFlagWithoutSecret(provider)) {
        logger?.error(
          { action: 'ingestion.providerWebhooks.secretMissing', providerCode: provider.code },
          'A provider\'s webhooks are switched on but its signing secret is not set, so its notifications are refused',
        );
      }
    }
  }
}

function isOn(provider: Omit<WebhookFlags, 'code'>): boolean {
  return provider.isEnabled && provider.webhooksEnabled;
}
