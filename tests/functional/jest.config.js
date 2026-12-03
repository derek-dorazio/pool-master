/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  rootDir: '../..',
  testMatch: ['<rootDir>/tests/functional/**/*.functional.ts'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tests/functional/tsconfig.json' }],
  },
  moduleNameMapper: {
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
    '!**/*.d.ts',
    '!**/node_modules/**',
    '!packages/shared/dist/**',
    '!packages/shared/generated/**',
    '!packages/shared/openapi-ts.config.ts',
    '!packages/shared/package.json',
    '!packages/shared/tsconfig.json',
  ],
};
