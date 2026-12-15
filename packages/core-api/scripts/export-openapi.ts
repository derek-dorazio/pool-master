/**
 * Export OpenAPI spec from the Fastify app.
 *
 * Sets DATABASE_URL to a dummy value so Prisma doesn't try to connect,
 * boots the app (without listening), calls app.swagger() to get the
 * generated spec, and writes it to packages/contract/generated/openapi.json.
 *
 * Usage: npx tsx packages/core-api/scripts/export-openapi.ts
 */

// Prevent Prisma from connecting to a real database
process.env.DATABASE_URL = 'postgresql://dummy:dummy@localhost:5432/dummy';
process.env.NODE_ENV = 'development';
process.env.OPENAPI_EXPORT = 'true';
// pool-master-rop.76.1 — the auth-guard bootstrap throws
// at registration time if JWT_SECRET is unset. The export script never
// signs or verifies tokens; it only walks the route schemas to emit
// OpenAPI. A placeholder is sufficient and never reaches a request path.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'openapi-export-placeholder-not-a-real-secret';
// #134 — same shape as the JWT_SECRET line above, for the same reason. buildApp()
// constructs the logger, which reads POOLMASTER_ENVIRONMENT through core/config.ts and
// the version from version-info.json (#180), and throws when either is missing. This
// script is a build tool, not a deployment: it boots the app only to walk route schemas
// and never serves a request, so it declares its own identity. `??=` keeps a real value
// when one is already set, and an existing version-info.json from a build is kept.
process.env.POOLMASTER_ENVIRONMENT ??= 'development';

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

if (!existsSync(resolve(__dirname, '..', 'version-info.json'))) {
  execFileSync(process.execPath, [resolve(__dirname, 'write-version-info.mjs')], {
    env: { ...process.env, POOLMASTER_SERVICE_VERSION: process.env.POOLMASTER_SERVICE_VERSION || '0.0.0-openapi-export' },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

import { rewriteNullableToOpenApi31 } from '@poolmaster/shared/openapi';

async function main() {
  // Dynamic import after env vars are set
  const { buildApp } = await import('../src/index');
  const app = buildApp();

  // ready() registers all plugins and routes — swagger needs this
  // Prisma will fail to connect but routes are still registered
  try {
    await app.ready();
  } catch (err) {
    console.error('OpenAPI export app.ready() failed:', err);
    // Ignore Prisma connection errors — we only need routes registered
  }

  // Get the generated OpenAPI spec
  const spec = app.swagger();

  // Resolve local $ref pointers that @fastify/swagger creates when identical
  // sub-schemas are reused.  These local refs (e.g. "#/properties/activeTenants")
  // are relative to the individual schema node, not the spec root, so
  // openapi-typescript and @hey-api cannot follow them.
  function resolveRefs(node: unknown, schemaRoot: unknown): unknown {
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((i) => resolveRefs(i, schemaRoot));
    const obj = node as Record<string, unknown> & { $ref?: unknown };
    if (typeof obj.$ref === 'string' && obj.$ref.startsWith('#/')) {
      const parts = obj.$ref.slice(2).split('/');
      let target: unknown = schemaRoot;
      for (const p of parts) {
        if (target === null || typeof target !== 'object') return obj;
        target = (target as Record<string, unknown>)[p];
      }
      return resolveRefs(target, schemaRoot);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = resolveRefs(v, schemaRoot);
    }
    return out;
  }

  // The schema-bearing parts of an operation. Everything else in the spec is walked as
  // `unknown` and left alone.
  interface MediaTypes { [mediaType: string]: { schema?: unknown } | undefined }
  interface SchemaBearingOperation {
    requestBody?: { content?: MediaTypes };
    responses?: { [status: string]: { content?: MediaTypes } | undefined };
  }
  function resolveMediaRefs(content: MediaTypes | undefined): void {
    for (const media of Object.values(content ?? {})) {
      if (media?.schema) media.schema = resolveRefs(media.schema, media.schema);
    }
  }

  // Walk every operation's schema objects and resolve local $refs
  for (const methods of Object.values(spec.paths ?? {}) as unknown[]) {
    if (!methods || typeof methods !== 'object') continue;
    for (const op of Object.values(methods as Record<string, unknown>)) {
      if (!op || typeof op !== 'object' || Array.isArray(op)) continue;
      const operation = op as SchemaBearingOperation;
      // Resolve refs in request body schemas
      resolveMediaRefs(operation.requestBody?.content);
      // Resolve refs in response schemas
      for (const resp of Object.values(operation.responses ?? {})) {
        resolveMediaRefs(resp?.content);
      }
    }
  }

  // @fastify/swagger + z.toJSONSchema (target openapi-3.0) emit 3.0-style `nullable: true`, but
  // the document declares `openapi: 3.1.0` (below / in plugins/swagger.ts). 3.1
  // removed `nullable`, so @hey-api/openapi-ts drops every `| null` union unless
  // nullability is encoded the 3.1 way. See plans/131-hey-api-nullable-generation-fix.md.
  rewriteNullableToOpenApi31(spec);

  const outPath = process.env.OPENAPI_OUTPUT_PATH
    ? resolve(process.cwd(), process.env.OPENAPI_OUTPUT_PATH)
    : resolve(__dirname, '../../../packages/contract/generated/openapi.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(spec, null, 2) + '\n');

  console.log(`OpenAPI spec exported to ${outPath}`);
  console.log(`  Paths: ${Object.keys(spec.paths ?? {}).length}`);
  console.log(`  Version: ${spec.info.version}`);

  try { await app.close(); } catch { /* ignore */ }
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error('Failed to export OpenAPI spec:', err);
  process.exit(1);
});
