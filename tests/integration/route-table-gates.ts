/**
 * #2818 — the access gate each route runs, read from the running app: Fastify's route listing
 * names every hook a route runs (its own, and its module's), so a route's role is read from the
 * gates it is actually given, not from a list kept beside them.
 *
 * Scaffolding only: no assertions here.
 */
import type { FastifyInstance } from 'fastify';

/** The roles a gate holds a route to. */
export type RouteRole = 'commissioner' | 'rootAdmin';

/**
 * The gate functions that hold a route to a role, by the name the gate's factory gives it
 * (`leagues/permissions.ts`, `core/root-admin-guard.ts`). A root admin passes every one.
 */
const ROLE_GATES: Readonly<Partial<Record<string, RouteRole>>> = {
  checkCommissioner: 'commissioner',
  checkContestCommissioner: 'commissioner',
  requireRootAdmin: 'rootAdmin',
};

/** `METHOD /path` with `{param}` placeholders and no trailing slash, as the spec and the app both spell it. */
export function routeKey(method: string, path: string): string {
  const placeholders = path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
  const trimmed = placeholders.length > 1 && placeholders.endsWith('/') ? placeholders.slice(0, -1) : placeholders;
  return `${method.toUpperCase()} ${trimmed}`;
}

/** The role every route of the app is held to, by `routeKey`; a route with no role gate is absent. */
export function routeRoles(app: FastifyInstance): Map<string, RouteRole> {
  // A tree: each route line is its path segment under its parent's, with the methods it serves
  // (`│   ├── /details (PUT)`); a line with no branch mark is another method of the same node; the
  // hook lines under a route line name the hooks those methods run.
  const listing = app.printRoutes({ includeHooks: true, commonPrefix: false });
  const roles = new Map<string, RouteRole>();
  const segments: string[] = [];
  let current: string[] = [];
  for (const line of listing.split('\n')) {
    const route = /^((?:│ {3}| {4})*)(├── |└── )?(\S*) \(([A-Z, ]+)\)$/.exec(line);
    if (route !== null) {
      const [, indent, , segment, methods] = route;
      // A line with a branch mark is a new node; one without is another method of the node above.
      if (/^(?:│ {3}| {4})*[├└]── /.test(line)) {
        const depth = indent.length / 4;
        segments.length = depth;
        segments[depth] = segment;
      }
      const path = segments.join('');
      current = methods.split(',').map((method) => routeKey(method.trim(), path));
      continue;
    }
    const hooks = /• \((onRequest|preHandler)\) \[(.*)\]/.exec(line);
    if (hooks === null) continue;
    for (const name of hooks[2].split(',').map((each) => each.trim().replace(/^"|"$/g, '').replace(/\(\)$/, ''))) {
      const role = ROLE_GATES[name];
      if (role !== undefined) for (const key of current) roles.set(key, role);
    }
  }
  return roles;
}
