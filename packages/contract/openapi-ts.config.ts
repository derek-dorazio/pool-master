import { defineConfig } from '@hey-api/openapi-ts';

export default defineConfig({
  input: './packages/contract/generated/openapi.json',
  output: {
    path: './packages/contract/generated/hey-api'
  },
  plugins: [
    { name: '@hey-api/client-fetch', throwOnError: true },
    '@hey-api/typescript',
    '@hey-api/sdk',
    // The request schemas' bounds for forms (#3162 D3): reusable definitions only, no per-operation
    // request or response schemas. The web reads them from `@poolmaster/contract/sdk/schemas`.
    { name: 'zod', definitions: true, requests: false, responses: false },
    // One TanStack query options object and one query key per read. Web only: this package's
    // build leaves the folder out, so the API never loads React's query library.
    {
      name: '@tanstack/react-query',
      mutationOptions: false,
      infiniteQueryOptions: false,
      // A POST the API declares changes nothing (`x-changes-nothing`, from the route's
      // `changesNothing`) is a read whose question is a body: it gets query options too (#3274).
      $hooks: { operations: { isQuery: (operation) => (operation['x-changes-nothing'] === true ? true : undefined) } },
    },
  ],
});
