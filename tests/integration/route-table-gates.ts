/**
 * #2818, #3161 — who may call each route, read from the spec: the auth guard writes every
 * operation's roles into it (`x-roles`) from the route's own `access`, so a route's role is read
 * from what it declares and the guard enforces, not from a list kept beside it. For each role, the
 * caller one role short of it and the refusal they get, and the caller who holds it.
 *
 * Scaffolding only: no assertions here.
 */
import { AccessRole } from '../../packages/core-api/src/plugins/route-access';
import type { RouteTableWorld } from './route-table-fixture';
import type { Route } from './route-table-requests';
import type { TestUserResult } from './helpers';

/** `METHOD /path` with `{param}` placeholders and no trailing slash, as the spec and the app both spell it. */
export function routeKey(method: string, path: string): string {
  const placeholders = path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
  const trimmed = placeholders.length > 1 && placeholders.endsWith('/') ? placeholders.slice(0, -1) : placeholders;
  return `${method.toUpperCase()} ${trimmed}`;
}

/** The roles a route declares, root admin among them where a league or team role admits one. */
export function rolesOf(route: Route): readonly AccessRole[] {
  return route.operation['x-roles'];
}

/** A world's callers, and a signed-in user who belongs to no league of it. */
export interface RouteTableCallers {
  world: RouteTableWorld;
  outsider: TestUserResult;
}

/**
 * The role a route is held to: the narrowest it declares. A route naming `ROOT_ADMIN` beside a
 * league, team or account role is held to that role, which root admins pass too.
 */
export function heldRoleOf(route: Route): AccessRole {
  const roles = rolesOf(route);
  return roles.find((role) => role !== AccessRole.ROOT_ADMIN) ?? AccessRole.ROOT_ADMIN;
}

/** The roles a signed-in caller can fall one role short of. */
const ROLES_WITH_A_CALLER_SHORT: ReadonlySet<AccessRole> = new Set([
  AccessRole.ROOT_ADMIN,
  AccessRole.COMMISSIONER,
  AccessRole.LEAGUE_MEMBER,
  AccessRole.SQUAD_ACTOR,
  AccessRole.ACCOUNT_OWNER,
]);

/** Whether a signed-in caller can fall one role short of `role`. */
export function hasCallerOneRoleShort(role: AccessRole): boolean {
  return ROLES_WITH_A_CALLER_SHORT.has(role);
}

/** Who is one role short of a role, and the 403 code the guard answers them; a role no signed-in caller falls short of has none. */
export function oneRoleShort(role: AccessRole, route: Route, { world, outsider }: RouteTableCallers): { label: string; caller: TestUserResult; code: string } | undefined {
  switch (role) {
    case AccessRole.ROOT_ADMIN:
      return { label: 'a commissioner, not a root admin', caller: world.a.commissioner, code: 'ROOT_ADMIN_ACCESS_REQUIRED' };
    case AccessRole.COMMISSIONER:
      return { label: 'a member of the league', caller: world.a.member, code: 'LEAGUE_PERMISSION_DENIED' };
    case AccessRole.LEAGUE_MEMBER:
    case AccessRole.SQUAD_ACTOR:
      return { label: 'a signed-in user outside the league', caller: outsider, code: 'LEAGUE_MEMBERSHIP_REQUIRED' };
    case AccessRole.ACCOUNT_OWNER:
      // The path names the member's account; the commissioner is someone else.
      return { label: 'another user', caller: world.a.commissioner, code: route.method === 'GET' ? 'USER_READ_FORBIDDEN' : 'USER_WRITE_FORBIDDEN' };
    case AccessRole.SIGNED_IN:
    case AccessRole.PUBLIC:
    case AccessRole.INVITE_HOLDER:
    case AccessRole.WEBHOOK_SIGNED:
      return undefined;
  }
}

/** Who holds a role in league A; `null` for a role open without a session. A provider's signed delivery has no caller here. */
export function holderOf(role: AccessRole, { world, outsider }: RouteTableCallers): TestUserResult | null | undefined {
  switch (role) {
    case AccessRole.ROOT_ADMIN: return world.rootAdmin;
    case AccessRole.COMMISSIONER: return world.a.commissioner;
    case AccessRole.LEAGUE_MEMBER:
    case AccessRole.SQUAD_ACTOR:
    case AccessRole.ACCOUNT_OWNER: return world.a.member;
    case AccessRole.SIGNED_IN: return outsider;
    case AccessRole.PUBLIC:
    case AccessRole.INVITE_HOLDER: return null;
    case AccessRole.WEBHOOK_SIGNED: return undefined;
  }
}

/** The codes an access check refuses with; a business rule's own 403 is none of these. */
export const ACCESS_REFUSALS: ReadonlySet<string> = new Set([
  'AUTH_SESSION_REQUIRED',
  'AUTH_ACCESS_TOKEN_INVALID',
  'ROOT_ADMIN_ACCESS_REQUIRED',
  'LEAGUE_PERMISSION_DENIED',
  'LEAGUE_MEMBERSHIP_REQUIRED',
  'LEAGUE_MEMBERSHIP_INACTIVE',
  'SQUAD_OWNER_REQUIRED',
  'SQUAD_OWNER_SCOPE_FORBIDDEN',
  'USER_READ_FORBIDDEN',
  'USER_WRITE_FORBIDDEN',
]);
