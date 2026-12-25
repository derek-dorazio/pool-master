/**
 * One season run (test code): the fresh database, the fake vendor, the season server and the root
 * admin, set up as a new environment is (two boots: the first moves the provider to the fake with
 * no key, so nothing reaches a real host; the second runs the adapter), and the steps that need the
 * server stopped.
 */
import { listProviders, updateIngestionSchedule, updateProviderLeague, updateProviderSettings, type Client } from '@poolmaster/contract/sdk';
import type { FakeRoute } from '../support/balldontlie-fake-api';
import type { SmtpSinkServer } from '../support/smtp-sink';
import { FAKE_VENDOR_API_KEY, freshDatabase, makeCertificate, must, ROOT_ADMIN, signIn, startMailSink, startSeasonServer, type SeasonServer, type TestCertificate } from './harness';
import { startFakeVendor, type FakeVendor } from './fake-vendor';
import { unitDurations } from './unit-durations';

/** How long after a game ends its stats may still be corrected: the shortest the API takes. */
const STAT_CORRECTION_HOURS = 1;
/** The fake vendor's plan: the highest request rate a Provider row holds. */
const FAKE_VENDOR_REQUESTS_PER_MINUTE = 6000;

function portOf(baseUrl: string): number {
  return Number(new URL(baseUrl).port);
}

export class SeasonRun {
  private constructor(
    private readonly certificate: TestCertificate,
    readonly mail: SmtpSinkServer,
    readonly vendor: FakeVendor,
    private server: SeasonServer,
    admin: Client,
    readonly providerId: string,
    readonly providerLeagueIds: ReadonlyMap<string, string>,
  ) {
    this.adminClient = admin;
  }

  private adminClient: Client;

  /** The root admin's client on the server as it runs now. */
  get admin(): Client {
    return this.adminClient;
  }

  get baseUrl(): string {
    return this.server.baseUrl;
  }

  /**
   * A new environment playing the vendor `leagues` (their provider league codes) from `routes`,
   * with the provider's stat correction window at its shortest for each. `documents` names the
   * vendored documents the fake serves, where a league's is not named by its code (the World Cup,
   * `worldcup`, is `fifa.yml`).
   */
  static async start(leagues: readonly string[], routes: () => Readonly<Partial<Record<string, FakeRoute>>>, documents: readonly string[] = leagues): Promise<SeasonRun> {
    freshDatabase();
    const certificate = makeCertificate();
    const mail = await startMailSink();
    const vendor = await startFakeVendor({ certificate, apiKey: FAKE_VENDOR_API_KEY, leagues: documents, routes });

    // First boot, no key: the adapter is not built, so nothing calls the vendor the reference data names.
    let server = await startSeasonServer({ certPath: certificate.certPath, smtpPort: mail.port });
    let admin = (await signIn(server.baseUrl, ROOT_ADMIN.username, ROOT_ADMIN.password)).client;
    // The provider the API calls over the network: the one the fake vendor stands in for.
    const provider = (await must(listProviders({ client: admin }), 'List the providers')).providers.map((each) => each.settings).find((settings) => settings.connection !== null);
    if (!provider) throw new Error('The reference data has no provider the API calls');
    // The fake plays a plan with player stats, as production's paid plan is, and with the highest
    // request rate the API takes: the reference data's is the free plan's five a minute.
    await must(updateProviderSettings({ client: admin, path: { providerId: provider.id }, body: { connection: { baseUrl: vendor.url, requestsPerMinute: FAKE_VENDOR_REQUESTS_PER_MINUTE }, webhooksEnabled: false, hasPlayerStats: true } }), 'Point the provider at the fake vendor');
    const providerLeagueIds = new Map(provider.leagues.map((league) => [league.code, league.id] as const));
    for (const code of leagues) {
      const providerLeagueId = providerLeagueIds.get(code);
      if (providerLeagueId === undefined) throw new Error(`The provider has no ${code} league`);
      await must(updateProviderLeague({ client: admin, path: { providerId: provider.id, providerLeagueId }, body: { statCorrectionHours: STAT_CORRECTION_HOURS } }), `Shorten ${code}'s stat correction window`);
    }
    // A run's Season ends a month out with no Season after it (`addSyncedSeason`): the shortest
    // next-Season lead keeps NEXT_SEASON_MISSING (#3303) off Findings, which every row expects empty.
    await must(updateIngestionSchedule({ client: admin, body: { nextSeasonLeadDays: 1 } }), 'Ask for the next Season a day before the run\'s ends');
    await server.stop();

    // Second boot, with the key: the adapter reads the fake.
    server = await startSeasonServer({ apiKey: FAKE_VENDOR_API_KEY, certPath: certificate.certPath, smtpPort: mail.port, port: portOf(server.baseUrl) });
    admin = (await signIn(server.baseUrl, ROOT_ADMIN.username, ROOT_ADMIN.password)).client;
    return new SeasonRun(certificate, mail, vendor, server, admin, provider.id, providerLeagueIds);
  }

  /** Stops the server, runs `work` (a sweep that needs its lock free), and starts it again. */
  async whileStopped(work: () => Promise<void>): Promise<void> {
    await this.server.stop();
    await work();
    this.server = await startSeasonServer({ apiKey: FAKE_VENDOR_API_KEY, certPath: this.certificate.certPath, smtpPort: this.mail.port, port: portOf(this.server.baseUrl) });
    this.adminClient = (await signIn(this.server.baseUrl, ROOT_ADMIN.username, ROOT_ADMIN.password)).client;
  }

  async stop(): Promise<void> {
    await this.server.stop();
    await this.vendor.close();
    await this.mail.close();
    // Report only (#3071): the longest unit per job type, and the units a lock timed out.
    process.stdout.write(`\n${unitDurations.report()}\n`);
  }
}
