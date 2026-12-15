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
    // One TanStack query options object and one query key per read. Web only: this package's
    // build leaves the folder out, so the API never loads React's query library.
    { name: '@tanstack/react-query', mutationOptions: false, infiniteQueryOptions: false },
  ],
});
