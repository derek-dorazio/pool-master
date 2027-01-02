/**
 * Writes `generated/api-routes.ts` from the built OpenAPI spec (#212). One step of this package's
 * `generate` task (`generate.mjs`), never run on its own.
 *
 * The table used to be written by hand, above a comment calling itself "the single source of
 * truth". It was not: the Fastify registrations are, and `openapi.json` is built from them.
 * The copy drifted exactly as that arrangement predicts — ten entries had lost the trailing slash
 * the spec carries, and four pointed at routes that no longer exist.
 *
 * What stays hand-written is the *manifest* below: which operation each name means. That cannot
 * go stale silently, because an operationId the spec does not contain fails the `generate` task,
 * which every build, typecheck, lint and test runs first.
 *
 * Why write a file rather than read the spec at runtime, as
 * `clients/poolmaster/src/test/msw-api.ts` does: `api-routes.ts` has a production consumer.
 * `clients/poolmaster/src/lib/logger/network-sink.ts` takes its endpoint from it, so parsing the
 * 1.8 MB spec at module load would put the whole spec in the webapp bundle.
 */

import { readFileSync, writeFileSync } from 'node:fs';


/**
 * **Adding an entry needs the repo owner's explicit approval.** The default answer is the
 * generated SDK (`@poolmaster/contract/sdk`), which has a typed function per
 * operation; a literal path is for callers that genuinely cannot use it — today the log
 * transport, which needs `keepalive`/`sendBeacon`, and integration suites building `inject()`
 * URLs. "It was easier to reference" is not a reason: every entry here is a path string that can
 * be wrong, which is exactly what the hand-written version of this table became.
 *
 * name -> operationId, or `{ literal }` for a path the spec does not describe.
 *
 * Several names share a path deliberately: `leagues.list` and `leagues.create` are the same URL
 * with different methods, and callers read better naming the intent. Any operation on a path
 * yields that path, so which one a name points at only has to be true, not unique.
 */
const MANIFEST = {
  auth: {
    $comment: 'Auth',
    login: 'loginUser',
    register: 'registerUser',
    refresh: 'refreshToken',
  },
  users: {
    $comment: [
      'Users — #202 step 3.4. One operation set. `me` resolves to the authenticated caller, so',
      'these paths serve both a user acting on themselves and a root admin acting on somebody;',
      'access rule A6 decides which is allowed. They replaced `/api/v1/auth/me`,',
      '`/api/v1/account/*` and `/api/v1/admin/users/*`.',
    ],
    detail: 'getUser',
    profile: 'updateUserProfile',
    preferences: 'updateUserPreferences',
    password: 'changeUserPassword',
    disable: 'disableUser',
    enable: 'enableUser',
    deletion: 'getUserDeletion',
  },
  leagues: {
    $comment: 'Leagues',
    list: 'listLeagues',
    create: 'createLeague',
    detail: 'getLeague',
    details: 'updateLeagueDetails',
    inactivate: 'inactivateLeague',
    activate: 'activateLeague',
    plan: 'updateLeaguePlan',
    byCode: 'getLeagueByCode',
    leave: 'leaveLeague',
    inviteLink: 'generateInviteLink',
    contests: 'listCurrentContests',
  },
  plans: {
    list: 'listLeaguePlans',
  },
  squads: {
    list: 'listLeagueSquads',
    detail: 'getLeagueSquad',
    inactivate: 'inactivateLeagueSquad',
    createOwnerInvitation: 'createSquadOwnerInvitation',
    removeMember: 'removeSquadOwner',
  },
  invitations: {
    $comment: 'Invitations',
    accept: 'acceptInvitation',
  },
  contests: {
    $comment: 'Contests',
    detail: 'getContest',
    myEntry: 'enterContest',
  },
  contestManagement: {
    detail: 'getContestConfiguration',
    configuration: 'updateContestConfiguration',
  },
  selections: {
    $comment: 'Selections',
    state: 'getSelectionState',
  },
  observability: {
    clientLogs: 'ingestClientLogs',
  },
};

/** Top-level entries, emitted after the sections. */
const TOP_LEVEL = {
  // The container health probe. It is not an API operation and is deliberately absent from the
  // spec, so it is the one path here that stays a literal.
  health: { literal: '/health' },
  version: 'getVersion',
  rootVersion: 'getRootVersion',
};

function loadPathsByOperationId(specPath) {
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const paths = new Map();

  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(item)) {
      if (!['delete', 'get', 'patch', 'post', 'put'].includes(method)) continue;
      const operationId = operation?.operationId;
      if (!operationId) continue;
      if (!paths.has(operationId)) paths.set(operationId, path);
    }
  }

  return paths;
}

/** `/api/v1/leagues/{id}/squads/{squadId}` -> `['id', 'squadId']`. */
function pathParams(path) {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
}

function renderEntry(name, value, pathsByOperationId, indent) {
  if (typeof value === 'object' && value.literal) {
    return `${indent}${name}: '${value.literal}',`;
  }

  const path = pathsByOperationId.get(value);
  if (!path) {
    throw new Error(
      `api-routes manifest names operation '${value}' for '${name}', which the OpenAPI spec does not contain. ` +
        'Either the route was renamed or removed — update the manifest in packages/contract/scripts/api-routes.mjs.',
    );
  }

  const params = pathParams(path);
  if (params.length === 0) {
    return `${indent}${name}: '${path}',`;
  }

  const signature = params.map((param) => `${param}: string`).join(', ');
  const template = path.replaceAll(/\{([^}]+)\}/g, '${$1}');
  const line = `${indent}${name}: (${signature}) => \`${template}\`,`;
  if (line.length <= 100) return line;

  return `${indent}${name}: (${signature}) =>\n${indent}  \`${template}\`,`;
}

function renderComment(comment, indent) {
  const lines = Array.isArray(comment) ? comment : [comment];
  return lines.map((line) => `${indent}// ${line}`).join('\n');
}

function render(specPath) {
  const pathsByOperationId = loadPathsByOperationId(specPath);
  const out = [];

  out.push(`/**
 * Canonical API route paths.
 *
 * **Built from \`packages/contract/generated/openapi.json\` — never edited by hand and never
 * committed.** \`npm run api:refresh\` builds it. The mapping from each name to its operation lives
 * in \`packages/contract/scripts/api-routes.mjs\`.
 *
 * **Do not add routes here.** Use the generated SDK — \`@poolmaster/contract/sdk\` —
 * which has a typed function for every operation in the spec. A literal path is the exception,
 * and it needs the repo owner's explicit approval before it is added. Adding one costs the thing
 * this file was regenerated to buy: the SDK cannot be called with a URL that does not exist,
 * while a path string can be, and this table's previous hand-written version drifted into ten
 * wrong paths and four routes that no longer existed.
 *
 * There are exactly two reasons an entry belongs here, and both are about not being able to use
 * the SDK rather than not wanting to:
 *
 *   1. \`clients/poolmaster/src/lib/logger/network-sink.ts\` — the log transport needs \`fetch\` with
 *      \`keepalive\` and a \`sendBeacon\` fallback on tab-hide, which the SDK client does not do.
 *   2. Integration suites building \`inject()\` URLs, which do not go over HTTP at all. These are
 *      migrating to the SDK as the functional suites already have; new suites should start there.
 *
 * A route that is merely convenient to reference is not a third reason. Entries are added to the
 * manifest in \`packages/contract/scripts/api-routes.mjs\`, not to this file — a hand edit here is
 * overwritten by the next build.
 */
`);

  out.push('export const API_ROUTES = {');

  const sectionNames = Object.keys(MANIFEST);
  sectionNames.forEach((section, index) => {
    const entries = MANIFEST[section];
    if (entries.$comment) out.push(renderComment(entries.$comment, '  '));
    out.push(`  ${section}: {`);
    for (const [name, value] of Object.entries(entries)) {
      if (name === '$comment') continue;
      out.push(renderEntry(name, value, pathsByOperationId, '    '));
    }
    out.push('  },');
    if (index < sectionNames.length - 1) out.push('');
  });

  out.push('');
  for (const [name, value] of Object.entries(TOP_LEVEL)) {
    out.push(renderEntry(name, value, pathsByOperationId, '  '));
  }

  out.push('} as const;');
  out.push('');

  return out.join('\n');
}

/** Writes the route table for the spec at `specPath` to `outputPath`. */
export function writeApiRoutes(specPath, outputPath) {
  writeFileSync(outputPath, render(specPath));
}
