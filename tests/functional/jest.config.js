/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  rootDir: '../..',
  testMatch: ['<rootDir>/tests/functional/**/*.functional.ts'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tests/functional/tsconfig.json' }],
    // cockatiel 4 (the provider call policy, #3259) ships ESM only. Node 22 and later require() it,
    // but Jest's CommonJS runtime cannot, so it is compiled to CommonJS here, as content-disposition
    // is for the integration suites. Drop this, and the pattern below, once Jest's runtime loads
    // require(esm) or these suites run as ESM.
    '/node_modules/cockatiel/.+\\.js$': [
      'ts-jest',
      { tsconfig: { allowJs: true, module: 'commonjs', target: 'es2022' } },
    ],
  },
  transformIgnorePatterns: ['/node_modules/(?!cockatiel/)'],
  moduleNameMapper: {
    '^@poolmaster/contract/sdk/schemas$': '<rootDir>/packages/contract/generated/hey-api/zod.gen.ts',
    '^@poolmaster/contract/error-details$': '<rootDir>/packages/contract/error-details.ts',
    '^@poolmaster/contract/sdk/query-options$': '<rootDir>/packages/contract/generated/hey-api/@tanstack/react-query.gen.ts',
    '^@poolmaster/contract/sdk$': '<rootDir>/packages/contract/sdk.ts',
    '^@poolmaster/contract/display-strings$': '<rootDir>/packages/contract/display-strings/index.ts',
    '^@poolmaster/contract$': '<rootDir>/packages/contract/index.ts',
    '^@poolmaster/shared/(.*)$': '<rootDir>/packages/shared/$1',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  globalSetup: '<rootDir>/tests/functional/global-setup.cjs',
  globalTeardown: '<rootDir>/tests/functional/global-teardown.cjs',
  // #1244 — the query budget check runs after every functional test.
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts', '<rootDir>/tests/functional/query-budget-check.ts'],
  // #2441 — `--shard` splits by recorded file duration, not by file count.
  testSequencer: '<rootDir>/tests/support/duration-sequencer.cjs',
  testTimeout: 30000,
  maxWorkers: 1,
  coverageDirectory: '<rootDir>/coverage/service-functional-api',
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
