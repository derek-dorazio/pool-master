/**
 * #184 — one variable says which environment the app is in: `POOLMASTER_ENVIRONMENT`.
 *
 * `NODE_ENV` belongs to Node and third-party libraries, and Terraform sets it to the
 * literal `production` in every deployment. `ENVIRONMENT` was read by provider
 * selection but set nowhere in the repo. These cases assert against the values the
 * deployment actually sets, so a comparison that is silently false shows up here.
 */

import { allowsTestData, AppEnvironment, readListenPort, readSystemConfig } from '../../../packages/core-api/src/core/config';

/** The environment a start on these settings runs as; the credentials are there, so only the name can refuse it. */
const environmentOf = (env: NodeJS.ProcessEnv): AppEnvironment =>
  readSystemConfig({ JWT_SECRET: 'a-secret-long-enough-to-sign-with', DATABASE_URL: 'postgresql://no-database.test/none', BALLDONTLIE_API_KEY: 'key', ...env }).deployment.environment;

describe('the environment a start runs as', () => {
  it.each(Object.values(AppEnvironment))('returns %s when POOLMASTER_ENVIRONMENT names it', (value) => {
    expect(environmentOf({ POOLMASTER_ENVIRONMENT: value })).toBe(value);
  });

  it('accepts surrounding whitespace and any letter case, so a hand-typed value still resolves', () => {
    expect(environmentOf({ POOLMASTER_ENVIRONMENT: ' QA ' })).toBe(AppEnvironment.QA);
  });

  it('throws when POOLMASTER_ENVIRONMENT is unset, rather than borrowing NODE_ENV', () => {
    const deployedNodeEnvOnly: NodeJS.ProcessEnv = { NODE_ENV: 'production' };
    expect(() => environmentOf(deployedNodeEnvOnly)).toThrow(/POOLMASTER_ENVIRONMENT/);
  });

  it('throws on "production", the NODE_ENV spelling, so the deployed name stays "prod"', () => {
    expect(() => environmentOf({ POOLMASTER_ENVIRONMENT: 'production' })).toThrow(
      /POOLMASTER_ENVIRONMENT "production" is not a known environment/,
    );
  });

  it('ignores the retired ENVIRONMENT variable entirely', () => {
    const env: NodeJS.ProcessEnv = { ENVIRONMENT: 'prod', POOLMASTER_ENVIRONMENT: 'development' };
    expect(environmentOf(env)).toBe(AppEnvironment.DEVELOPMENT);
  });
});

describe('allowsTestData', () => {
  it('allows made-up test data in development, test, ci and qa, and in no other environment: staging and prod refuse it', () => {
    const allowed = Object.values(AppEnvironment).filter((environment) => allowsTestData(environment));

    expect(allowed).toEqual([AppEnvironment.DEVELOPMENT, AppEnvironment.TEST, AppEnvironment.CI, AppEnvironment.QA]);
  });

  it('is never asked for a deployment that names no environment: reading the environment throws first, so nothing falls back to one that allows it', () => {
    const deployedWithoutName: NodeJS.ProcessEnv = { NODE_ENV: 'production' };

    expect(() => allowsTestData(environmentOf(deployedWithoutName))).toThrow(/POOLMASTER_ENVIRONMENT/);
  });
});

describe('readListenPort', () => {
  it('listens on PORT when it is set, and on 3000 when it is not', () => {
    expect(readListenPort({ PORT: '8080' })).toBe(8080);
    expect(readListenPort({})).toBe(3000);
  });
});
