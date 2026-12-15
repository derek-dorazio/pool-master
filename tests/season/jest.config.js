/** @type {import('jest').Config} */
// The season suite (on demand and nightly, not a PR gate): one journey file, run alone, against a
// database it empties and migrates itself. See tests/season/README.md.
module.exports = {
  testEnvironment: 'node',
  rootDir: '../..',
  testMatch: ['<rootDir>/tests/season/**/*.season.ts'],
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: '<rootDir>/tests/functional/tsconfig.json' }],
  },
  moduleNameMapper: {
    '^@poolmaster/contract/sdk/schemas$': '<rootDir>/packages/contract/generated/hey-api/zod.gen.ts',
    '^@poolmaster/contract/sdk/query-options$': '<rootDir>/packages/contract/generated/hey-api/@tanstack/react-query.gen.ts',
    '^@poolmaster/contract/sdk$': '<rootDir>/packages/contract/sdk.ts',
    '^@poolmaster/contract/display-strings$': '<rootDir>/packages/contract/display-strings/index.ts',
    '^@poolmaster/contract$': '<rootDir>/packages/contract/index.ts',
    '^@poolmaster/shared/(.*)$': '<rootDir>/packages/shared/$1',
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  globalSetup: '<rootDir>/tests/support/version-info-global-setup.cjs',
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
  // A season plays on real time: each slate's kickoff is waited out.
  testTimeout: 30 * 60 * 1000,
  maxWorkers: 1,
};
