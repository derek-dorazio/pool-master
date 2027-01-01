import { readSystemConfig, type SystemConfig } from '../../packages/core-api/src/core/config';
import { backgroundJobRunnerTuning } from '../../packages/core-api/src/composition/background-job-runner-tuning';
import { unitOfWorkLimits } from '../../packages/core-api/src/composition/unit-of-work-limits';
import { emailOutboxTuning } from '../../packages/core-api/src/composition/email-outbox-tuning';
import { cdnInvalidatorTuning } from '../../packages/core-api/src/composition/cdn-tuning';

/** The secret the suites sign their own access tokens with. */
export const TEST_JWT_SECRET = 'poolmaster-dev-secret-change-in-production';

/** Values other than the defaults, by the environment names a deployment sets them with. */
export type SystemConfigOverrides = Readonly<Record<`SYSTEM_CONFIG_${string}`, string>>;

/**
 * The system config as the app reads it, with a test's overrides under their environment names
 * (#4468). It goes through the app's one reader, so a test can only ask for a value a deployment
 * could, and never sets `process.env`.
 */
export function testSystemConfig(overrides: SystemConfigOverrides = {}): SystemConfig {
  return readSystemConfig({ JWT_SECRET: TEST_JWT_SECRET, ...overrides });
}

const DEFAULTS = testSystemConfig();

/** Every tuning value at its default. */
export const TEST_TUNING = DEFAULTS.tuning;

/** The credential every suite's app signs and verifies with. */
export const TEST_JWT_CREDENTIAL = DEFAULTS.credentials.jwtSecret;

/** The job runner's tuning, as the composition root hands it. */
export const TEST_JOB_RUNNER_TUNING = backgroundJobRunnerTuning(TEST_TUNING);

/** The CDN invalidator's tuning, as the composition root hands it. */
export const TEST_CDN_TUNING = cdnInvalidatorTuning(TEST_TUNING);

/** The email outbox's tuning, as the composition root hands it. */
export const TEST_EMAIL_TUNING = emailOutboxTuning(TEST_TUNING);

/** A write route's transaction limits and a job's, as the composition root hands them. */
export const { request: ROUTE_UNIT_OF_WORK, job: JOB_UNIT_OF_WORK } = unitOfWorkLimits(TEST_TUNING);
