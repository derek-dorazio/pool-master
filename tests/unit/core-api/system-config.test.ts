/**
 * The system config the app starts on (#4468): every tuning value with a default, one naming rule
 * for overrides, and each credential required where it says so. A process given settings it cannot run on refuses
 * to start, naming each one.
 */
import { inspect } from 'node:util';
import { readMailSettings, readSystemConfig, SystemConfigError } from '../../../packages/core-api/src/core/config';
import { backgroundJobRunnerTuning } from '../../../packages/core-api/src/composition/background-job-runner-tuning';
import { emailTemplateOf } from '../../support/email-template-definitions';

const SECRET = 'a-secret-nobody-should-ever-read-in-a-log';
/** What every start needs, wherever it is. */
const REQUIRED = { POOLMASTER_ENVIRONMENT: 'development', JWT_SECRET: SECRET, DATABASE_URL: `postgresql://app:${SECRET}@db.example:5432/app` };
const read = (env: Record<string, string> = {}) => readSystemConfig({ ...REQUIRED, ...env });

/** What the start refuses these settings with. */
function refusalOf(env: NodeJS.ProcessEnv): string {
  try {
    readSystemConfig(env);
  } catch (error) {
    if (error instanceof SystemConfigError) return error.message;
    throw error;
  }
  throw new Error('The settings were not refused');
}

describe('readSystemConfig', () => {
  it('runs a job again 1, 5 and 30 minutes after it fails, and looks for queued work every 10 seconds, when nothing is overridden', () => {
    expect(backgroundJobRunnerTuning(read().tuning)).toEqual({
      retryDelaysMs: [60_000, 300_000, 1_800_000],
      pollMs: 10_000,
      leaseMs: 300_000,
      concurrency: 2,
      itemConcurrency: 2,
      shutdownGraceMs: 10_000,
    });
  });

  it('makes a failed call again three times, within a second when it fails fast and within four when it tries hard, and gives each try 10 seconds', () => {
    const { retry, timeout } = read().tuning;

    expect(retry).toEqual({ failFastMs: [100, 200, 400], tryHardMs: [500, 1000, 2000] });
    expect(timeout.outboundCallMs).toBe(10_000);
  });

  it('takes an override from the variable named after the value\'s place in the config, leaving every other value at its default', () => {
    const { tuning } = read({ SYSTEM_CONFIG_CHECK_EVERY_QUEUE_MS: '500', SYSTEM_CONFIG_RERUN_QUEUED_WORK_MS: '1000, 2000' });

    expect(tuning.checkEvery).toEqual({ ...read().tuning.checkEvery, queueMs: 500 });
    expect(tuning.rerun.queuedWorkMs).toEqual([1000, 2000]);
    expect(tuning.timeout).toEqual(read().tuning.timeout);
  });

  it('takes 0 for each cache lifetime and bound, so a lane that reads right after a write keeps nothing', () => {
    const { tuning } = read({ SYSTEM_CONFIG_CACHE_LIVE_MS: '0', SYSTEM_CONFIG_CACHE_BOARD_STALE_MS: '0', SYSTEM_CONFIG_CACHE_BOARD_MAX_BOARDS: '0' });

    expect(tuning.cache).toMatchObject({ liveMs: 0, board: { staleMs: 0, maxBoards: 0 } });
    expect(read().tuning.cache).toMatchObject({ liveMs: 30_000, board: { staleMs: 60_000, maxBoards: 2_000 } });
  });

  it('keeps the default for a variable set to nothing, as .env.example lists them', () => {
    expect(read({ SYSTEM_CONFIG_JOBS_CONCURRENCY: ' ' }).tuning).toEqual(read().tuning);
  });

  it.each(['0', '21', '2.5', 'two', '-1'])('refuses to start with an override of "%s" where a whole number from 1 to 20 belongs, rather than running the default', (value) => {
    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_JOBS_CONCURRENCY: value })).toContain(`SYSTEM_CONFIG_JOBS_CONCURRENCY must be a whole number from 1 to 20; got "${value}"`);
  });

  it.each(['0', '21', 'two'])('refuses to start with an item slot count of "%s" where a whole number from 1 to 20 belongs', (value) => {
    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_JOBS_ITEM_CONCURRENCY: value })).toContain(`SYSTEM_CONFIG_JOBS_ITEM_CONCURRENCY must be a whole number from 1 to 20; got "${value}"`);
  });

  it('refuses to start when the job slots and item slots together would not leave requests their connections of the pool the database address states, and starts when they just fit', () => {
    const pooled = { ...REQUIRED, DATABASE_URL: 'postgresql://app@db:5432/poolmaster?schema=public&connection_limit=8' };

    expect(refusalOf({ ...pooled, SYSTEM_CONFIG_JOBS_ITEM_CONCURRENCY: '3' }))
      .toContain('jobs.concurrency and jobs.itemConcurrency together (5) must leave database.requestConnections (4) of the 8 connections DATABASE_URL\'s connection_limit allows');
    expect(read({ ...pooled, SYSTEM_CONFIG_JOBS_ITEM_CONCURRENCY: '2' }).tuning.jobs).toMatchObject({ concurrency: 2, itemConcurrency: 2 });
    expect(read({ ...pooled, SYSTEM_CONFIG_JOBS_ITEM_CONCURRENCY: '3', SYSTEM_CONFIG_DATABASE_REQUEST_CONNECTIONS: '3' }).tuning.jobs.itemConcurrency).toBe(3);
  });

  it('refuses no slot count where the database address states no pool size, since the client then chooses it', () => {
    expect(read({ SYSTEM_CONFIG_JOBS_CONCURRENCY: '20', SYSTEM_CONFIG_JOBS_ITEM_CONCURRENCY: '20' }).tuning.jobs).toMatchObject({ concurrency: 20, itemConcurrency: 20 });
  });

  it('refuses to start when one wait in a list of waits is out of range', () => {
    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_RERUN_QUEUED_WORK_MS: '1000,,2000' })).toContain('SYSTEM_CONFIG_RERUN_QUEUED_WORK_MS must be whole numbers');
  });

  it('refuses to start on a misspelled override, which would otherwise run the default in silence', () => {
    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_JOBS_CONCURENCY: '4' })).toContain('SYSTEM_CONFIG_JOBS_CONCURENCY names no system config value');
  });

  it('refuses to start when a job\'s lease could end while its transaction is still open, so no second task runs the job too', () => {
    const lease = 'timeout.leaseMs must be longer than';

    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_TIMEOUT_LEASE_MS: '130000' })).toContain(lease);
    expect(read({ SYSTEM_CONFIG_TIMEOUT_LEASE_MS: '130001' }).tuning.timeout.leaseMs).toBe(130_001);
  });

  it('refuses to start when a stopping task would end before its jobs in flight have had their grace', () => {
    const grace = 'jobs.shutdownGraceMs must be shorter than timeout.stopMs';

    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_TIMEOUT_STOP_MS: '10000' })).toContain(grace);
    expect(read({ SYSTEM_CONFIG_TIMEOUT_STOP_MS: '10001' }).tuning.timeout.stopMs).toBe(10_001);
  });

  it('refuses a password hash cost below 12, which would make a leaked password quicker to guess', () => {
    expect(read().tuning.security.passwordHashCost).toBe(12);
    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_SECURITY_PASSWORD_HASH_COST: '11' })).toContain('SYSTEM_CONFIG_SECURITY_PASSWORD_HASH_COST must be a whole number from 12 to 16');
  });

  it('names everything wrong with the settings at once, so they are fixed in one go', () => {
    const refusal = refusalOf({ POOLMASTER_ENVIRONMENT: 'qa', SYSTEM_CONFIG_JOBS_CONCURRENCY: 'two', SYSTEM_CONFIG_NOTHING: '1' });

    for (const name of ['SYSTEM_CONFIG_JOBS_CONCURRENCY', 'SYSTEM_CONFIG_NOTHING', 'JWT_SECRET', 'DATABASE_URL', 'BALLDONTLIE_API_KEY']) expect(refusal).toContain(name);
  });

  it('names a wrong environment, role and proxy setting beside everything else that is wrong, so none of them hides the rest', () => {
    const refusal = refusalOf({ POOLMASTER_ENVIRONMENT: 'production', CORE_API_ROLE: 'Worker', TRUSTED_PROXY_HOPS: '2', SMTP_PORT: 'zero' });

    for (const name of ['POOLMASTER_ENVIRONMENT "production"', 'CORE_API_ROLE "Worker"', 'TRUSTED_PROXY_NETWORK', 'SMTP_PORT', 'JWT_SECRET']) expect(refusal).toContain(name);
  });
});

describe('the credentials', () => {
  it.each(['JWT_SECRET', 'DATABASE_URL'])('refuses to start anywhere without %s, unset or blank, since a fallback would be a secret everyone knows', (name) => {
    for (const environment of ['development', 'qa']) {
      for (const value of [undefined, '', '   ']) {
        expect(refusalOf({ ...REQUIRED, BALLDONTLIE_API_KEY: 'key', POOLMASTER_ENVIRONMENT: environment, [name]: value })).toContain(`${name} is required and has no default`);
      }
    }
  });

  it('refuses to start anywhere on a signing secret under 32 characters, which could be guessed from one token, and never shows it', () => {
    const short = 'x'.repeat(31);
    for (const environment of ['development', 'qa']) {
      const refusal = refusalOf({ ...REQUIRED, BALLDONTLIE_API_KEY: 'key', POOLMASTER_ENVIRONMENT: environment, JWT_SECRET: ` ${short} ` });
      expect(refusal).toContain('JWT_SECRET must be at least 32 characters');
      expect(refusal).not.toContain(short);
    }

    expect(read({ JWT_SECRET: 'x'.repeat(32) }).credentials.jwtSecret.reveal()).toBe('x'.repeat(32));
    expect(refusalOf({ ...REQUIRED, JWT_SECRET: '' })).not.toContain('at least 32 characters');
  });

  it('refuses to start a deployed task without the feed\'s key, while a local one starts with the feed off', () => {
    expect(refusalOf({ ...REQUIRED, POOLMASTER_ENVIRONMENT: 'qa' })).toContain('BALLDONTLIE_API_KEY is required and has no default');

    expect(read().credentials.balldontlieApiKey).toBeNull();
    expect(read({ POOLMASTER_ENVIRONMENT: 'qa', BALLDONTLIE_API_KEY: 'key' }).credentials.balldontlieApiKey?.reveal()).toBe('key');
  });

  it('starts a deployed task without the webhook secret, which can only be made once the API is running', () => {
    const deployed = { POOLMASTER_ENVIRONMENT: 'qa', BALLDONTLIE_API_KEY: 'key' };

    expect(read(deployed).credentials.balldontlieWebhookSecret).toBeNull();
    expect(read({ ...deployed, BALLDONTLIE_WEBHOOK_SECRET: 'whsec' }).credentials.balldontlieWebhookSecret?.reveal()).toBe('whsec');
  });

  it('answers null, never an empty secret, for an optional credential set to nothing', () => {
    const { credentials } = read({ BALLDONTLIE_API_KEY: ' ', BALLDONTLIE_WEBHOOK_SECRET: '', SMTP_USERNAME: '', SMTP_PASSWORD: ' ', FIRST_ROOT_ADMIN_EMAIL: '', FIRST_ROOT_ADMIN_USERNAME: '', FIRST_ROOT_ADMIN_PASSWORD: '' });

    expect(credentials).toMatchObject({ balldontlieApiKey: null, balldontlieWebhookSecret: null, smtpLogin: null, firstRootAdmin: null });
  });

  it('takes the mail server\'s sign-in whole, and refuses to start with half of it, naming the other', () => {
    const { smtpLogin } = read({ SMTP_USERNAME: 'mailer', SMTP_PASSWORD: SECRET }).credentials;

    expect([smtpLogin?.username.reveal(), smtpLogin?.password.reveal()]).toEqual(['mailer', SECRET]);
    expect(refusalOf({ ...REQUIRED, SMTP_USERNAME: 'mailer' })).toContain('sign-in is set only in part: SMTP_PASSWORD is not set');
    expect(refusalOf({ ...REQUIRED, SMTP_PASSWORD: SECRET })).toContain('SMTP_USERNAME is not set');
  });
});

describe('the deployment', () => {
  it('runs every role, logs from info up, mails through localhost:1025, links to the local web app and has no CDN, topic or trusted proxy, when only its environment is named', () => {
    expect(read().deployment).toEqual({
      environment: 'development',
      logLevel: 'info',
      role: 'all',
      appBaseUrl: 'http://localhost:5173',
      trustProxy: false,
      mail: { provider: 'smtp', fromEmail: 'noreply@poolmaster.local', host: 'localhost', port: 1025, secure: false },
      sesEventsTopicArn: null,
      cloudFrontDistributionId: null,
    });
  });

  it('takes what the environment sets, trimmed, and keeps the default for a setting left blank', () => {
    const topic = 'arn:aws:sns:us-east-1:123456789012:ses-events';
    const { deployment } = read({ LOG_LEVEL: 'warn', CORE_API_ROLE: 'worker', SES_EVENTS_TOPIC_ARN: ` ${topic} `, CLOUDFRONT_DISTRIBUTION_ID: 'E2EXAMPLE' });

    expect(deployment).toMatchObject({ logLevel: 'warn', role: 'worker', sesEventsTopicArn: topic, cloudFrontDistributionId: 'E2EXAMPLE' });
    expect(read({ LOG_LEVEL: ' ', APP_BASE_URL: '', SES_EVENTS_TOPIC_ARN: '  ', CLOUDFRONT_DISTRIBUTION_ID: ' ' }).deployment).toEqual(read().deployment);
  });

  it('drops the slashes at the end of the web app\'s address, so a link built on it never holds two', () => {
    expect(read({ APP_BASE_URL: 'https://qa.example.com///' }).deployment.appBaseUrl).toBe('https://qa.example.com');
  });

  it('mails through SES with its region, endpoint and configuration set when SES is the provider, in any letter case', () => {
    const { mail } = read({ EMAIL_PROVIDER: 'SES', AWS_REGION: 'us-east-2', AWS_ENDPOINT: 'http://localhost:4566', SES_FROM_EMAIL: 'noreply@example.com', SES_CONFIGURATION_SET: 'poolmaster-qa' }).deployment;

    expect(mail).toEqual({ provider: 'ses', fromEmail: 'noreply@example.com', region: 'us-east-2', endpoint: 'http://localhost:4566', configurationSetName: 'poolmaster-qa' });
    expect(read({ EMAIL_PROVIDER: 'ses' }).deployment.mail).toMatchObject({ fromEmail: 'noreply@poolmaster.local', region: 'us-east-1' });
  });

  it('mails through the SMTP server it names, and takes the other provider\'s sender when its own is unset', () => {
    expect(read({ SMTP_HOST: 'mailpit', SMTP_PORT: '2525', SMTP_SECURE: ' TRUE ', SMTP_FROM: 'noreply@example.com' }).deployment.mail)
      .toEqual({ provider: 'smtp', fromEmail: 'noreply@example.com', host: 'mailpit', port: 2525, secure: true });
    expect(read({ SES_FROM_EMAIL: 'ses@example.com' }).deployment.mail.fromEmail).toBe('ses@example.com');
    expect(read({ EMAIL_PROVIDER: 'ses', SMTP_FROM: 'smtp@example.com' }).deployment.mail.fromEmail).toBe('smtp@example.com');
  });

  it.each([['EMAIL_PROVIDER', 'disabled'], ['SMTP_PORT', 'zero'], ['SMTP_PORT', '-25'], ['SMTP_PORT', '70000']])('refuses to start with %s set to %s, naming it', (name, value) => {
    expect(refusalOf({ ...REQUIRED, [name]: value })).toContain(name);
    expect(() => readMailSettings({ [name]: value })).toThrow(name);
  });

  it('hands a script that only sends mail the same transport and sign-in, without the app\'s other credentials', () => {
    const { transport, smtpLogin } = readMailSettings({ SMTP_HOST: 'mailpit', SMTP_USERNAME: 'mailer', SMTP_PASSWORD: SECRET });

    expect(transport).toMatchObject({ provider: 'smtp', host: 'mailpit' });
    expect(smtpLogin?.username.reveal()).toBe('mailer');
  });
});

describe('the first root admin\'s settings (#3293)', () => {
  const SIGN_IN = { FIRST_ROOT_ADMIN_EMAIL: ' Admin@B.Test ', FIRST_ROOT_ADMIN_USERNAME: 'admin', FIRST_ROOT_ADMIN_PASSWORD: 'secret value' };

  it('read as sign-up would store them: the email trimmed and lower-cased, the password as typed', () => {
    const admin = read(SIGN_IN).credentials.firstRootAdmin;

    expect(admin).toMatchObject({ email: 'admin@b.test', username: 'admin' });
    expect(admin?.password.reveal()).toBe('secret value');
  });

  it.each(['development', 'qa'])('refuse the start in %s when set in part, naming the missing setting and no value', (environment) => {
    const refusal = refusalOf({ ...REQUIRED, ...SIGN_IN, POOLMASTER_ENVIRONMENT: environment, FIRST_ROOT_ADMIN_USERNAME: '' });

    expect(refusal).toContain('The first root admin is set only in part: FIRST_ROOT_ADMIN_USERNAME is not set');
    expect(refusal).not.toContain('secret value');
  });

  it.each([
    ['a password shorter than sign-up allows', 'FIRST_ROOT_ADMIN_PASSWORD', 'short7!'],
    ['a username with a space', 'FIRST_ROOT_ADMIN_USERNAME', 'qzx vwj'],
    ['a username shorter than sign-up allows', 'FIRST_ROOT_ADMIN_USERNAME', 'qz'],
    ['an email that is not an email', 'FIRST_ROOT_ADMIN_EMAIL', 'not-an-email'],
  ])('refuse %s, as sign-up does, naming the setting and never its value', (_case, setting, value) => {
    const refusal = refusalOf({ ...REQUIRED, ...SIGN_IN, [setting]: value });

    expect(refusal).toContain(`${setting} breaks the rules every account's sign-in does`);
    expect(refusal).not.toContain(value);
  });
});

describe('Credential', () => {
  it('answers its secret only when asked to reveal it, prints as redacted in a string and when inspected, and is empty in JSON, as the start-up log writes it', () => {
    const { credentials } = read({
      BALLDONTLIE_API_KEY: SECRET, BALLDONTLIE_WEBHOOK_SECRET: SECRET, SMTP_USERNAME: SECRET, SMTP_PASSWORD: SECRET,
      FIRST_ROOT_ADMIN_EMAIL: 'admin@b.test', FIRST_ROOT_ADMIN_USERNAME: 'admin', FIRST_ROOT_ADMIN_PASSWORD: SECRET,
    });

    expect(credentials.jwtSecret.reveal()).toBe(SECRET);
    for (const printed of [String(credentials.jwtSecret), inspect(credentials, { depth: null, showHidden: true })]) {
      expect(printed).toContain('[REDACTED]');
      expect(printed).not.toContain(SECRET);
    }
    expect(JSON.stringify(credentials)).not.toContain(SECRET);
  });
});

describe('readSystemConfig: request limits, body sizes and sessions', () => {
  it('keeps each request limit profile, body size and session lifetime at its value when nothing is overridden', () => {
    const { tuning } = read();

    expect(Object.fromEntries(Object.entries(tuning.requestLimits).map(([profile, limit]) => [profile, limit.perMinute]))).toEqual({
      machine: 1200, open: 600, member: 300, guarded: 60, perAddress: 30, sensitive: 10, mailTrigger: 5,
    });
    expect(tuning.bodyBytes).toEqual({ small: 65_536, document: 5_242_880 });
    expect(tuning.session).toEqual({ accessTokenSeconds: 900, refreshTokenDays: 7, rotatedTokenGraceMs: 10_000 });
  });

  it('refuses to start when a tighter request limit profile allows more than the looser one before it, so a route naming it never loosens its limit', () => {
    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_REQUEST_LIMITS_SENSITIVE_PER_MINUTE: '31' }))
      .toContain('requestLimits must not rise from one profile to the next');
  });

  it('accepts two neighbouring profiles at the same number', () => {
    expect(read({ SYSTEM_CONFIG_REQUEST_LIMITS_SENSITIVE_PER_MINUTE: '30' }).tuning.requestLimits.sensitive.perMinute).toBe(30);
  });

  it('refuses to start with a request limit of nothing', () => {
    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_REQUEST_LIMITS_MAIL_TRIGGER_PER_MINUTE: '0' }))
      .toContain('SYSTEM_CONFIG_REQUEST_LIMITS_MAIL_TRIGGER_PER_MINUTE must be a whole number from 1 to 10000');
  });

  it('refuses to start when rows are kept for fewer days than an email change\'s undo link works, so the link\'s row outlasts it', () => {
    expect(refusalOf({ ...REQUIRED, SYSTEM_CONFIG_KEPT_OPERATOR_ROWS_DAYS: String(emailTemplateOf('EMAIL_CHANGED').undoLinkDays - 1) }))
      .toContain('SYSTEM_CONFIG_KEPT_OPERATOR_ROWS_DAYS must be a whole number from ');
    expect(read().tuning.kept.operatorRowsDays).toBeGreaterThanOrEqual(emailTemplateOf('EMAIL_CHANGED').undoLinkDays);
  });
});
