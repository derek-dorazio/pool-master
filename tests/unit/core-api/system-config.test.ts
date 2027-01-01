/**
 * The system config the app starts on (#4468): every tuning value with a default, one naming rule
 * for overrides, and every credential required. A process given settings it cannot run on refuses
 * to start, naming each one.
 */
import { inspect } from 'node:util';
import { readSystemConfig, SystemConfigError } from '../../../packages/core-api/src/core/config';
import { backgroundJobRunnerTuning } from '../../../packages/core-api/src/composition/background-job-runner-tuning';

const SECRET = 'a-secret-nobody-should-read';
const read = (env: Record<string, string> = {}) => readSystemConfig({ JWT_SECRET: SECRET, ...env });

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
      shutdownGraceMs: 10_000,
    });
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
    expect(refusalOf({ JWT_SECRET: SECRET, SYSTEM_CONFIG_JOBS_CONCURRENCY: value })).toContain(`SYSTEM_CONFIG_JOBS_CONCURRENCY must be a whole number from 1 to 20; got "${value}"`);
  });

  it('refuses to start when one wait in a list of waits is out of range', () => {
    expect(refusalOf({ JWT_SECRET: SECRET, SYSTEM_CONFIG_RERUN_QUEUED_WORK_MS: '1000,,2000' })).toContain('SYSTEM_CONFIG_RERUN_QUEUED_WORK_MS must be whole numbers');
  });

  it('refuses to start on a misspelled override, which would otherwise run the default in silence', () => {
    expect(refusalOf({ JWT_SECRET: SECRET, SYSTEM_CONFIG_JOBS_CONCURENCY: '4' })).toContain('SYSTEM_CONFIG_JOBS_CONCURENCY names no system config value');
  });

  it('refuses to start when a job\'s lease could end while its transaction is still open, so no second task runs the job too', () => {
    const lease = 'timeout.leaseMs must be longer than';

    expect(refusalOf({ JWT_SECRET: SECRET, SYSTEM_CONFIG_TIMEOUT_LEASE_MS: '130000' })).toContain(lease);
    expect(read({ SYSTEM_CONFIG_TIMEOUT_LEASE_MS: '130001' }).tuning.timeout.leaseMs).toBe(130_001);
  });

  it.each([undefined, '', '   '])('refuses to start with the token signing secret set to %p, as a known fallback would sign tokens anyone can forge', (secret) => {
    expect(refusalOf({ JWT_SECRET: secret })).toContain('JWT_SECRET is required and has no default');
  });

  it('names everything wrong with the settings at once, so they are fixed in one go', () => {
    const refusal = refusalOf({ SYSTEM_CONFIG_JOBS_CONCURRENCY: 'two', SYSTEM_CONFIG_NOTHING: '1' });

    expect(refusal).toContain('SYSTEM_CONFIG_JOBS_CONCURRENCY');
    expect(refusal).toContain('SYSTEM_CONFIG_NOTHING');
    expect(refusal).toContain('JWT_SECRET');
  });
});

describe('Credential', () => {
  it('answers its secret only when asked to reveal it, prints as redacted in a string and when inspected, and is empty in JSON, as the start-up log writes it', () => {
    const { credentials } = read();

    expect(credentials.jwtSecret.reveal()).toBe(SECRET);
    for (const printed of [String(credentials.jwtSecret), inspect(credentials, { depth: null, showHidden: true })]) {
      expect(printed).toContain('[REDACTED]');
      expect(printed).not.toContain(SECRET);
    }
    expect(JSON.stringify(credentials)).toBe('{"jwtSecret":{}}');
  });
});
