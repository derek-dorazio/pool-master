import { defineConfig } from '@hey-api/openapi-ts';

export default defineConfig({
  input: './packages/shared/generated/openapi.json',
  output: {
    path: './packages/shared/generated/hey-api'
  },
  plugins: [{ name: '@hey-api/client-fetch', throwOnError: true }, '@hey-api/typescript', '@hey-api/sdk'],
});
