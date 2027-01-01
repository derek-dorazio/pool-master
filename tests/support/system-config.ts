import { readSystemConfig, type SystemConfig } from '../../packages/core-api/src/core/config';
import { finalBoxScoreWaitTuning, providerCallTuning } from '../../packages/core-api/src/composition/feed-tuning';
import { TEST_BALLDONTLIE_WEBHOOK_SECRET } from './balldontlie-webhooks';
import { backgroundJobRunnerTuning } from '../../packages/core-api/src/composition/background-job-runner-tuning';
import { clientLogTuning, emailChangeUndoTuning, passwordResetTuning, signInRateLimitTuning } from '../../packages/core-api/src/composition/request-limit-tuning';
import { unitOfWorkLimits } from '../../packages/core-api/src/composition/unit-of-work-limits';
import { emailOutboxTuning } from '../../packages/core-api/src/composition/email-outbox-tuning';
import { cdnInvalidatorTuning } from '../../packages/core-api/src/composition/cdn-tuning';

/** The secret the suites sign their own access tokens with. */
export const TEST_JWT_SECRET = 'poolmaster-dev-secret-change-in-production';

/** What every suite's config starts from besides its overrides: the credentials, and the environment that says which are required. */
const TEST_ENV = {
  POOLMASTER_ENVIRONMENT: 'test',
  LOG_LEVEL: 'warn',
  JWT_SECRET: TEST_JWT_SECRET,
  // The integration suite's own database, which its app and job locks open; no unit test connects.
  DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://no-database.test/none',
  BALLDONTLIE_WEBHOOK_SECRET: TEST_BALLDONTLIE_WEBHOOK_SECRET,
} as const;

/** Values other than the defaults, by the environment names a deployment sets them with. */
export type SystemConfigOverrides = Readonly<Record<`SYSTEM_CONFIG_${string}`, string>>;

/** The mail server a suite's app sends to. */
export type TestMailServer = Readonly<Record<'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_FROM', string>>;

/**
 * The system config as the app reads it, with a test's overrides under their environment names
 * (#4468). It goes through the app's one reader, so a test can only ask for a value a deployment
 * could, and never sets `process.env`.
 */
export function testSystemConfig(overrides: SystemConfigOverrides = {}, mailServer?: TestMailServer): SystemConfig {
  return readSystemConfig({ ...TEST_ENV, ...overrides, ...mailServer });
}

const DEFAULTS = testSystemConfig();

/** Every tuning value at its default. */
export const TEST_TUNING = DEFAULTS.tuning;

/** Where the suites' app runs, and what it is wired to. */
export const TEST_DEPLOYMENT = DEFAULTS.deployment;

/** The credential every suite's app signs and verifies with. */
export const TEST_JWT_CREDENTIAL = DEFAULTS.credentials.jwtSecret;

/** The database the suite runs on, as the app is handed it. */
export const TEST_DATABASE_CREDENTIAL = DEFAULTS.credentials.databaseUrl;

/** The cost the suites' services hash passwords at. */
export const TEST_PASSWORD_HASH_COST = TEST_TUNING.security.passwordHashCost;

/** The job runner's tuning, as the composition root hands it. */
export const TEST_JOB_RUNNER_TUNING = backgroundJobRunnerTuning(TEST_TUNING);

/** The CDN invalidator's tuning, as the composition root hands it. */
export const TEST_CDN_TUNING = cdnInvalidatorTuning(TEST_TUNING);

/** The email outbox's tuning, as the composition root hands it. */
export const TEST_EMAIL_TUNING = emailOutboxTuning(TEST_TUNING);

/** A write route's transaction limits and a job's, as the composition root hands them. */
export const { request: ROUTE_UNIT_OF_WORK, job: JOB_UNIT_OF_WORK } = unitOfWorkLimits(TEST_TUNING);

/** A provider client's tuning, and the wait on a final box score, as the composition root hands them. */
export const TEST_PROVIDER_CALL_TUNING = providerCallTuning(TEST_TUNING);
export const TEST_BOX_SCORE_WAIT = finalBoxScoreWaitTuning(TEST_TUNING);

/** Each by-name limit's part, as the composition root hands it. */
export const TEST_SIGN_IN_LIMITS = signInRateLimitTuning(TEST_TUNING);
export const TEST_PASSWORD_RESET_TUNING = passwordResetTuning(TEST_TUNING);
export const TEST_EMAIL_CHANGE_UNDO_TUNING = emailChangeUndoTuning(TEST_TUNING);
export const TEST_CLIENT_LOG_TUNING = clientLogTuning(TEST_TUNING);
