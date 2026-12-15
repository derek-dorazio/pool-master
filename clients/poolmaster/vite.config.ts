import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import { PRODUCT_NAME } from '../../packages/contract/brand';

/** The browser tab reads the product name from the shared constant, like every other screen. */
const PRODUCT_NAME_TOKEN = '__PRODUCT_NAME__';
const productNameInIndexHtml: Plugin = {
  name: 'product-name-in-index-html',
  transformIndexHtml(html) {
    if (!html.includes(PRODUCT_NAME_TOKEN)) {
      throw new Error(`index.html has no ${PRODUCT_NAME_TOKEN} for the product name`);
    }
    return html.replaceAll(PRODUCT_NAME_TOKEN, PRODUCT_NAME);
  },
};

export default defineConfig(() => {
  const assetBase = process.env.APP_ASSET_BASE ?? '/';
  const packageJson = JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, './package.json'), 'utf8'),
  ) as { dependencies?: Record<string, string>; name: string; version: string };
  const contractPackageJson = JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '../../packages/contract/package.json'), 'utf8'),
  ) as { name: string; version: string };
  const rootPackageJson = JSON.parse(
    fs.readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf8'),
  ) as { devDependencies?: Record<string, string> };
  const versionInfoFallback = {
    schemaVersion: 1,
    environment: process.env.POOLMASTER_ENVIRONMENT ?? 'development',
    buildTimeUtc: process.env.POOLMASTER_BUILD_TIME_UTC ?? 'unknown',
    releasePrefix: process.env.POOLMASTER_RELEASE_PREFIX ?? null,
    assetBase,
    gitRef: process.env.POOLMASTER_GIT_REF ?? null,
    webapp: {
      name: packageJson.name,
      version: process.env.POOLMASTER_WEBAPP_VERSION ?? packageJson.version,
      gitSha: process.env.POOLMASTER_WEBAPP_GIT_SHA ?? process.env.GITHUB_SHA ?? 'local',
      buildNumber: process.env.POOLMASTER_BUILD_NUMBER ?? process.env.GITHUB_RUN_NUMBER ?? null,
    },
    clientSdk: {
      name: '@poolmaster/contract/sdk',
      packageName: contractPackageJson.name,
      packageVersion: contractPackageJson.version,
      clientFetchVersion: packageJson.dependencies?.['@hey-api/client-fetch'] ?? null,
      generator: '@hey-api/openapi-ts',
      generatorVersion: rootPackageJson.devDependencies?.['@hey-api/openapi-ts'] ?? null,
    },
    service: {
      name: '@poolmaster/core-api',
      version:
        process.env.POOLMASTER_SERVICE_VERSION
        ?? process.env.POOLMASTER_SERVICE_GIT_SHA
        ?? process.env.GITHUB_SHA
        ?? 'local',
      gitSha:
        process.env.POOLMASTER_SERVICE_GIT_SHA
        ?? process.env.POOLMASTER_SERVICE_VERSION
        ?? process.env.GITHUB_SHA
        ?? 'local',
      buildNumber: process.env.POOLMASTER_BUILD_NUMBER ?? process.env.GITHUB_RUN_NUMBER ?? null,
    },
  };

  const apiProxy = {
    '/api': {
      target: 'http://localhost:3000',
      changeOrigin: true,
    },
  };

  return {
    base: assetBase,
    define: {
      __POOLMASTER_VERSION_INFO_FALLBACK__: JSON.stringify(versionInfoFallback),
    },
    plugins: [react(), productNameInIndexHtml],
    resolve: {
      alias: [
        {
          find: '@',
          replacement: path.resolve(import.meta.dirname, './src'),
        },
        {
          find: '@poolmaster/contract/sdk/schemas',
          replacement: path.resolve(import.meta.dirname, '../../packages/contract/generated/hey-api/zod.gen.ts'),
        },
        {
          find: '@poolmaster/contract/sdk/query-options',
          replacement: path.resolve(import.meta.dirname, '../../packages/contract/generated/hey-api/@tanstack/react-query.gen.ts'),
        },
        {
          find: '@poolmaster/contract/sdk',
          replacement: path.resolve(import.meta.dirname, '../../packages/contract/sdk.ts'),
        },
        {
          find: '@poolmaster/contract/display-strings',
          replacement: path.resolve(import.meta.dirname, '../../packages/contract/display-strings/index.ts'),
        },
        {
          find: '@poolmaster/contract',
          replacement: path.resolve(import.meta.dirname, '../../packages/contract/index.ts'),
        },
        {
          find: '@poolmaster/shared/dto',
          replacement: path.resolve(import.meta.dirname, '../../packages/shared/dto/index.ts'),
        },
        {
          find: '@poolmaster/shared/api-routes',
          replacement: path.resolve(import.meta.dirname, '../../packages/shared/api-routes.ts'),
        },
        {
          find: '@poolmaster/shared/display-strings',
          replacement: path.resolve(import.meta.dirname, '../../packages/contract/display-strings/index.ts'),
        },
        {
          find: '@poolmaster/shared/domain',
          replacement: path.resolve(import.meta.dirname, '../../packages/shared/domain/index.ts'),
        },
        {
          find: '@poolmaster/shared',
          replacement: path.resolve(import.meta.dirname, '../../packages/shared'),
        },
      ],
    },
    server: {
      port: 5175,
      proxy: apiProxy,
    },
    // #278 — `vite preview` serves the production build, and the pre-merge browser e2e run
    // drives exactly that. Without its own proxy the built bundle's same-origin `/api` calls
    // would 404 against the static server.
    preview: {
      port: 4175,
      strictPort: true,
      proxy: apiProxy,
    },
  };
});
