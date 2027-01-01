import { readSystemConfig, type SystemConfig } from '../../packages/core-api/src/core/config';
import { finalBoxScoreWaitTuning, providerCallTuning } from '../../packages/core-api/src/composition/feed-tuning';
import { backgroundJobRunnerTuning } from '../../packages/core-api/src/composition/background-job-runner-tuning';
import { clientLogTuning, emailChangeUndoTuning, passwordResetTuning, signInRateLimitTuning } from '../../packages/core-api/src/composition/request-limit-tuning';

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

/** A write route's transaction limits and a job's, as the composition root hands them. */
export const ROUTE_UNIT_OF_WORK = TEST_TUNING.timeout.requestTransaction;
export const JOB_UNIT_OF_WORK = TEST_TUNING.timeout.jobTransaction;

/** A provider client's tuning, and the wait on a final box score, as the composition root hands them. */
export const TEST_PROVIDER_CALL_TUNING = providerCallTuning(TEST_TUNING);
export const TEST_BOX_SCORE_WAIT = finalBoxScoreWaitTuning(TEST_TUNING);

/** Each by-name limit's part, as the composition root hands it. */
export const TEST_SIGN_IN_LIMITS = signInRateLimitTuning(TEST_TUNING);
export const TEST_PASSWORD_RESET_TUNING = passwordResetTuning(TEST_TUNING);
export const TEST_EMAIL_CHANGE_UNDO_TUNING = emailChangeUndoTuning(TEST_TUNING);
export const TEST_CLIENT_LOG_TUNING = clientLogTuning(TEST_TUNING);
