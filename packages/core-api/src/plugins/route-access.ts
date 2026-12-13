/**
 * Who may call a route, declared on the route itself (#2825): `config: { access: RouteAccess.X }`.
 *
 * The auth guard reads it, so a route is public because its own declaration says so, never because
 * its path matches a list kept somewhere else; and `scripts/check-route-authorization.mjs` reads it,
 * so a route with a path parameter that names a level here declares who may reach it.
 *
 * A route that declares no level needs a session, and decides who may act with a `preHandler` or
 * `onRequest` gate (`rules/service-rules.md` §3 *Route Authorization*).
 */
export enum RouteAccess {
  /**
   * Anyone, signed in or not: what the request carries (an invite code, a signed token, a provider
   * signature) is its whole authority, or the answer is reference data identical for every viewer.
   */
  PUBLIC = 'PUBLIC',
  /** Anyone, as PUBLIC; a valid session sent with the request is read, never required. */
  PUBLIC_OPTIONAL_SESSION = 'PUBLIC_OPTIONAL_SESSION',
  /**
   * Any signed-in user: a global object owned by no league and identical for every viewer, such as
   * a sport event or a sport league (access rule A11). The auth guard refuses a caller with no session.
   */
  ANY_SIGNED_IN_USER = 'ANY_SIGNED_IN_USER',
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Who may call the route; absent means a session plus the route's own gate. */
    access?: RouteAccess;
  }
}

/** Whether a route's declared access lets a caller in without a session. */
export function isPublicAccess(access: RouteAccess | undefined): boolean {
  return access === RouteAccess.PUBLIC || access === RouteAccess.PUBLIC_OPTIONAL_SESSION;
}
