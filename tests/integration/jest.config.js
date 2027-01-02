const { INTEGRATION_WORKERS } = require('./workers.cjs');

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  rootDir: '../..',
  testMatch: ['<rootDir>/tests/integration/**/*.integration.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tests/tsconfig.json' }],
    // content-disposition 3 (under @fastify/static, which the mock feed provider's API page is served with) ships
    // ESM only. Node can require() it, but Jest's CommonJS runtime cannot, so only these suites
    // need it compiled to CommonJS. Drop this, and the pattern below, once Jest's runtime supports
    // native require(esm) or these suites run as ESM.
    '/node_modules/content-disposition/.+\\.js$': [
      'ts-jest',
      { tsconfig: { allowJs: true, module: 'commonjs', target: 'es2022' } },
    ],
    // cockatiel 4 (the provider call policy, #3259) ships ESM only. Node 22 and later require() it,
    // but Jest's CommonJS runtime cannot, so it is compiled to CommonJS here, as content-disposition
    // is for the integration suites. Drop this, and the pattern below, once Jest's runtime loads
    // require(esm) or these suites run as ESM.
    '/node_modules/cockatiel/.+\\.js$': [
      'ts-jest',
      { tsconfig: { allowJs: true, module: 'commonjs', target: 'es2022' } },
    ],
  },
  transformIgnorePatterns: ['/node_modules/(?!content-disposition/|cockatiel/)'],
  moduleNameMapper: {
    '^@poolmaster/contract/sdk/schemas$': '<rootDir>/packages/contract/generated/hey-api/zod.gen.ts',
    '^@poolmaster/contract/error-details$': '<rootDir>/packages/contract/error-details.ts',
    '^@poolmaster/contract/sdk/query-options$': '<rootDir>/packages/contract/generated/hey-api/@tanstack/react-query.gen.ts',
    '^@poolmaster/contract/sdk$': '<rootDir>/packages/contract/sdk.ts',
    '^@poolmaster/contract/display-strings$': '<rootDir>/packages/contract/display-strings/index.ts',
    '^@poolmaster/contract$': '<rootDir>/packages/contract/index.ts',
    '^@poolmaster/shared/(.*)$': '<rootDir>/packages/shared/$1',
    // The generated SDK imports its siblings as `./x.js` (ESM); `API_ROUTES` comes through it.
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  globalSetup: '<rootDir>/tests/integration/global-setup.cjs',
  // Records which core-api query calls each file runs, for the repository query gate
  // (rules/testing-rules.md §9C, scripts/check-query-call-sites.mjs).
  setupFilesAfterEnv: ['<rootDir>/tests/integration/query-call-site-recorder.ts', '<rootDir>/tests/integration/refused-write-collector.ts'],
  // #2441 — `--shard` splits by recorded file duration, not by file count.
  testSequencer: '<rootDir>/tests/support/duration-sequencer.cjs',
  testTimeout: 30_000,
  // Each worker runs one file at a time on its own databases (worker-database.cjs), so files in
  // different workers share nothing. The count and its reason are in workers.cjs.
  maxWorkers: INTEGRATION_WORKERS,
  setupFiles: ['<rootDir>/tests/integration/worker-database.cjs'],
  // #302, #1483 — no coverageProvider here, so Jest's default (Babel) applies: CI's shards
  // collect Babel coverage for the per-file repository floor (scripts/coverage-floors.json).
  collectCoverageFrom: [
    'packages/core-api/src/**/*.ts',
    'packages/shared/**/*.ts',
    'packages/contract/**/*.ts',
    '!**/*.d.ts',
    '!**/node_modules/**',
    '!packages/shared/dist/**',
    '!packages/contract/dist/**',
    '!packages/contract/generated/**',
    '!packages/contract/openapi-ts.config.ts',
    '!packages/shared/package.json',
    '!packages/shared/tsconfig.json',
  ],
};
