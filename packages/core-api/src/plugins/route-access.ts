/**
 * #3161 — every route declares which roles may call it, and one enforcer decides.
 *
 * `access` is a required member of Fastify's own route options (merged into Fastify's types by
 * `packages/core-api/types/route-access.d.ts`), so a `fastify.get(path, { ... })` without it does
 * not compile:
 *
 * ```ts
 * fastify.post('/:id/contests', { access: { roles: [AccessRole.COMMISSIONER], scope: leagueInPath }, ... })
 * ```
 *
 * `roles` names who may call the route; `scope` names where a league, team or account role is
 * checked (the league in the path, the contest's league, the team in the path, the account in the
 * path). A role held in a league, a team or an account needs a scope of that kind, and a role held
 * nowhere takes none: the type below refuses any other pairing. A root admin passes every league
 * and team role (access rule A10); an account route names `ROOT_ADMIN` itself where a root admin
 * may reach the account (A6).
 *
 * The auth guard is the one enforcer (`auth-guard.ts`): at boot it refuses a route that declares
 * nothing (the handler-only `fastify.get(path, handler)` form, which the type cannot reach) and a
 * `PUBLIC` route whose path parameter is not a public address or a token; per request it checks a
 * signed delivery's signature (`DeliveryVerifier`), reads the session, checks the roles in the scope, and hands the handler what it resolved (the team actor,
 * `requireSquadActor`). No route adds an access hook of its own.
 */
import type {
  FastifyReply,
  FastifyRequest,
  RouteOptions,
} from 'fastify';

/** Who may call a route. */
export enum AccessRole {
  /** Anyone, no session needed, for the `PublicReason` the route names. */
  PUBLIC = 'PUBLIC',
  /** Anyone holding an invite code: the code in the request is the whole authority, and the service checks it. */
  INVITE_HOLDER = 'INVITE_HOLDER',
  /** A provider's signed delivery: the route's `verify` refuses any delivery not signed for this environment. */
  WEBHOOK_SIGNED = 'WEBHOOK_SIGNED',
  /** Any signed-in user: what they get is their own, or a global object owned by no league (A11). */
  SIGNED_IN = 'SIGNED_IN',
  /** An active member of the scope's league, any role (root admins too, A10). */
  LEAGUE_MEMBER = 'LEAGUE_MEMBER',
  /** An active commissioner of the scope's league (root admins too, A10). */
  COMMISSIONER = 'COMMISSIONER',
  /** Whoever acts for the scope's team: an active owner, or its league's commissioner (A7; root admins too, A10). */
  SQUAD_ACTOR = 'SQUAD_ACTOR',
  /** The user whose account the scope names (A6). */
  ACCOUNT_OWNER = 'ACCOUNT_OWNER',
  /** A root admin (A10). */
  ROOT_ADMIN = 'ROOT_ADMIN',
}

/** Why a `PUBLIC` route needs no session. */
export enum PublicReason {
  /** Platform reference data or a public page, identical for every viewer and tied to no league or user. */
  REFERENCE_DATA = 'REFERENCE_DATA',
  /** What the request carries (a password, a refresh, reset or unsubscribe token) is its whole authority. */
  CREDENTIAL_IN_REQUEST = 'CREDENTIAL_IN_REQUEST',
  /** A session sent with the request is read when it is valid, never required (the browser's own logs). */
  OPTIONAL_SESSION = 'OPTIONAL_SESSION',
}

/** Where a scoped role is held. */
export enum ScopeKind {
  LEAGUE = 'LEAGUE',
  SQUAD = 'SQUAD',
  ACCOUNT = 'ACCOUNT',
}

/**
 * Where a route's league, team or account role is checked. `authorize` admits the request for
 * `roles`, or sends the refusal (401, the scope's 404, 403) and returns; a refusal is never a
 * throw. Made by the scope constructors (`leagues/permissions.ts`, `users/user-access.ts`).
 */
export interface AccessScope<Kind extends ScopeKind = ScopeKind> {
  readonly kind: Kind;
  authorize(roles: readonly AccessRole[], request: FastifyRequest, reply: FastifyReply): Promise<void>;
}

/**
 * How a `WEBHOOK_SIGNED` route checks a delivery's signature. `verify` admits the delivery, or
 * sends the refusal (each route keeps its own 403 code) and returns; a refusal is never a throw.
 * The auth guard calls it in `preValidation`: after the body is parsed, so a signature over the
 * body can be checked, and before the body's schema, so an unsigned caller learns nothing about
 * its shape.
 */
export interface DeliveryVerifier {
  verify(request: FastifyRequest, reply: FastifyReply): Promise<void>;
}

/**
 * The named request limits, loosest first: the declared order is the order of strictness, and what
 * "tighter" means (#4468). A profile's requests a minute are the system config's
 * `requestLimits.<profile>.perMinute`, which refuses to start on numbers that rise along this order.
 * A route and the API document name a profile; neither holds a number.
 */
export enum RequestLimitProfile {
  /** A provider's signed deliveries, which arrive in bursts. */
  MACHINE = 'machine',
  /** Public reads, counted per address, and a root admin's work, data loads included. */
  OPEN = 'open',
  /** A signed-in person's own use. */
  MEMBER = 'member',
  /** A caller admitted by very little: an invite code, or a browser's logs. */
  GUARDED = 'guarded',
  /** Sign-in tries from one address, which an office on a draft night shares. */
  PER_ADDRESS = 'perAddress',
  /**
   * A try at a credential or a token, and a root admin's action that queues work. Ten a minute is
   * far more than a mistyped password needs, and far fewer than a password list.
   */
  SENSITIVE = 'sensitive',
  /** A request that sends an email to an address its caller names. A resend goes to one already named, so the league's daily limit alone holds it. */
  MAIL_TRIGGER = 'mailTrigger',
}

/**
 * The limit of each role (#3227). Set from measured honest traffic (12-14): a member's busiest
 * page reads each route once or twice and polls a live board every 15 seconds; the Load test data
 * run sends about 300 a minute to its busiest root admin route, and its CLI waits out a 429. Each
 * leaves at least twice the busiest. `guarded` for an invite code's routes is a judgement, not a
 * measurement: each route counts on its own, so sixty people behind one address may open a link
 * in the same minute.
 */
export const REQUEST_LIMIT_PROFILE: { readonly [Role in AccessRole]: RequestLimitProfile } = {
  [AccessRole.PUBLIC]: RequestLimitProfile.OPEN,
  [AccessRole.INVITE_HOLDER]: RequestLimitProfile.GUARDED,
  [AccessRole.WEBHOOK_SIGNED]: RequestLimitProfile.MACHINE,
  [AccessRole.SIGNED_IN]: RequestLimitProfile.MEMBER,
  [AccessRole.LEAGUE_MEMBER]: RequestLimitProfile.MEMBER,
  [AccessRole.COMMISSIONER]: RequestLimitProfile.MEMBER,
  [AccessRole.SQUAD_ACTOR]: RequestLimitProfile.MEMBER,
  [AccessRole.ACCOUNT_OWNER]: RequestLimitProfile.MEMBER,
  [AccessRole.ROOT_ADMIN]: RequestLimitProfile.OPEN,
};

/**
 * Who may call a route: the roles, and for a league, team or account role the scope it is checked
 * in. `limit` tightens the route's request limit below its role's (#3227); it can never loosen it.
 */
export type RouteAccess = RouteRoles & { readonly limit?: RequestLimitProfile };

/**
 * A route kept on purpose although no screen calls it (#3261). The decision lives on the route as
 * data, and the auth guard writes it into the API document (`x-no-screen` and a sentence of the
 * description), so a reader of the document alone can tell a deliberate keep from a dead route.
 * Only the exception is declared: a route a screen calls says nothing.
 */
export interface NoScreen {
  /** The ticket where the owner decided the keep. */
  readonly decision: `#${number}`;
  /** Why it is kept, as one sentence that reads on its own in the API document. */
  readonly why: string;
  /** For a keep that holds only for now: the ticket that ends it. Absent for a permanent keep. */
  readonly until?: `#${number}`;
}

/** The sentence a kept route's description ends with, generated so it cannot disagree with the annotation. */
export function noScreenSentence({ decision, why, until }: NoScreen): string {
  return `No screen calls this route. Kept on purpose (${decision}): ${why}${until === undefined ? '' : ` Until ${until} decides.`}`;
}

/** The roles a route admits, with what each needs. */
type RouteRoles =
  | { readonly roles: readonly [AccessRole.PUBLIC]; readonly reason: PublicReason }
  | { readonly roles: readonly [AccessRole.INVITE_HOLDER] }
  | { readonly roles: readonly [AccessRole.WEBHOOK_SIGNED]; readonly verify: DeliveryVerifier }
  | { readonly roles: readonly [AccessRole.SIGNED_IN] }
  | { readonly roles: readonly [AccessRole.ROOT_ADMIN] }
  | { readonly roles: readonly [AccessRole.LEAGUE_MEMBER] | readonly [AccessRole.COMMISSIONER]; readonly scope: AccessScope<ScopeKind.LEAGUE> }
  | { readonly roles: readonly [AccessRole.SQUAD_ACTOR]; readonly scope: AccessScope<ScopeKind.SQUAD> }
  | {
    readonly roles: readonly [AccessRole.ACCOUNT_OWNER] | readonly [AccessRole.ACCOUNT_OWNER, AccessRole.ROOT_ADMIN];
    readonly scope: AccessScope<ScopeKind.ACCOUNT>;
  };

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The route's `access`, copied at boot for the auth guard and the rate limit to read per request. */
    access?: RouteAccess;
  }
}

/** The roles that let a caller in without a session. */
const SESSIONLESS_ROLES: ReadonlySet<AccessRole> = new Set([AccessRole.PUBLIC, AccessRole.INVITE_HOLDER, AccessRole.WEBHOOK_SIGNED]);

/** The roles a root admin passes without the route naming `ROOT_ADMIN` (A10). */
const ROOT_ADMIN_PASSES: ReadonlySet<AccessRole> = new Set([AccessRole.LEAGUE_MEMBER, AccessRole.COMMISSIONER, AccessRole.SQUAD_ACTOR]);

/**
 * The reasons a `PUBLIC` route whose path has a parameter may give: its parameter is a public
 * page's address or a token its holder is admitted by, not the id of something someone owns.
 */
const PATH_PARAMETER_REASONS: ReadonlySet<PublicReason> = new Set([PublicReason.REFERENCE_DATA, PublicReason.CREDENTIAL_IN_REQUEST]);

/** Whether `access` lets a caller in without a session. */
export function admitsWithoutSession(access: RouteAccess): boolean {
  return access.roles.every((role) => SESSIONLESS_ROLES.has(role));
}

/** Whether `access` reads a session when one is sent, without requiring it. */
export function readsOptionalSession(access: RouteAccess): boolean {
  return 'reason' in access && access.reason === PublicReason.OPTIONAL_SESSION;
}

/** Whether only a root admin may call the route. */
export function isRootAdminOnly(access: RouteAccess | undefined): boolean {
  return access !== undefined && access.roles.every((role) => role === AccessRole.ROOT_ADMIN);
}

/** Every role that may call the route: its own, and `ROOT_ADMIN` where a league or team role admits one (A10). */
export function effectiveRoles(access: RouteAccess): readonly AccessRole[] {
  const roles: readonly AccessRole[] = access.roles;
  const rootAdminPasses = roles.some((role) => ROOT_ADMIN_PASSES.has(role)) && !roles.includes(AccessRole.ROOT_ADMIN);
  return rootAdminPasses ? [...roles, AccessRole.ROOT_ADMIN] : roles;
}

function hasPathParameter(url: string): boolean {
  return /(^|\/):[^/]+/.test(url);
}

/**
 * The route's `access`, checked as it is added. Throws, so the app does not start, on a route that
 * declares none or no roles, on a `PUBLIC` route with no reason, or with a reason its path
 * parameter rules out, and on a `WEBHOOK_SIGNED` route with no verifier.
 */
export function declaredAccess(routeOptions: RouteOptions): RouteAccess {
  const label = `${String(routeOptions.method)} ${routeOptions.url}`;
  // `access` is required by type (`types/route-access.d.ts`); the handler-only route form escapes
  // the type, so check it.
  const access = (routeOptions as { access?: RouteAccess }).access;
  if (access === undefined) {
    throw new Error(`${label} declares no access: say which roles may call it (#3161).`);
  }
  // The type allows no empty list and no PUBLIC without a reason; a cast or a plain JS caller can.
  const roles: readonly AccessRole[] = access.roles;
  if (roles.length === 0) {
    throw new Error(`${label} declares no roles (#3161).`);
  }
  if (roles.includes(AccessRole.PUBLIC)) {
    const reason = 'reason' in access ? (access.reason as PublicReason | undefined) : undefined;
    if (reason === undefined) {
      throw new Error(`${label} is PUBLIC without a reason (#3161).`);
    }
    if (hasPathParameter(routeOptions.url) && !PATH_PARAMETER_REASONS.has(reason)) {
      throw new Error(`${label} has a path parameter, which addresses something someone owns: it needs a role, not PUBLIC for ${reason} (#3161).`);
    }
  }
  if (roles.includes(AccessRole.WEBHOOK_SIGNED) && !('verify' in access)) {
    throw new Error(`${label} is WEBHOOK_SIGNED without a verifier: name the DeliveryVerifier that checks its signature (#3161).`);
  }
  return access;
}

/** Checks a signed delivery's signature before its body is validated; any other route has none. */
export async function verifyDelivery(access: RouteAccess, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!('verify' in access)) return;
  await access.verify.verify(request, reply);
}

/**
 * Checks a request against the route's scoped roles once the guard has read its session. A route
 * open to every signed-in user has nothing more to check; root-admin-only routes are decided
 * earlier, before validation (`auth-guard.ts`).
 */
export async function enforceScopedAccess(access: RouteAccess, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!('scope' in access)) return;
  await access.scope.authorize(access.roles, request, reply);
}
