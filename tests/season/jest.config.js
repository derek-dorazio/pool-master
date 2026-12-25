/** @type {import('jest').Config} */
// The season suite: journey files run one after another, each against a database it empties and
// migrates itself. CI splits the files across shards by measured time (the duration sequencer,
// as the integration and functional suites do). See tests/season/README.md.
module.exports = {
  testEnvironment: 'node',
  rootDir: '../..',
  testMatch: ['<rootDir>/tests/season/**/*.season.ts'],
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
  globalSetup: '<rootDir>/tests/support/version-info-global-setup.cjs',
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts', '<rootDir>/tests/season/declared-setups-check.ts'],
  // A season plays on real time: each slate's kickoff is waited out.
  testTimeout: 30 * 60 * 1000,
  maxWorkers: 1,
  testSequencer: '<rootDir>/tests/support/duration-sequencer.cjs',
};
