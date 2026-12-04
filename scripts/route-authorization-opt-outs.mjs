/**
 * #193, #292 — the routes with a path parameter, by-id or nested, that declare no `preHandler`
 * or `onRequest` hook, and where each one authorizes instead. Read by
 * `scripts/check-route-authorization.mjs`; the rule and its reasoning are in that file's header.
 *
 * A hook is the default. Authorizing in the handler or service is the declared exception, taken
 * when the check needs what a hook cannot see — the request body, or which sub-resource is being
 * acted on — or when the service already takes the actor and enforces the rule itself. Each
 * entry says which, in one line, naming the function that does the work.
 *
 * An entry is also how a known gap stays visible until it is fixed: a route that authorizes
 * NOWHERE is listed as such with the issue that owes it a gate, rather than passing silently.
 * Fixing one means adding the hook and deleting the entry; the scanner fails if a route declares
 * a hook and still has an entry here, or if an entry names no route.
 *
 * Keys are `METHOD /full/path`, exactly as the scanner prints them.
 */
export const ROUTE_AUTHORIZATION_OPT_OUTS = [
  // --- Contests: the entry id is the sub-resource, resolved in ContestService.getEntryContext ---
  {
    route: 'PATCH /api/v1/contests/:contestId/entries/:entryId',
    reason: 'Needs the entry id: ContestService.getEntryContext(\'act\') requires ACTIVE league and squad memberships, then updateEntry scopes the lookup to that squad (findEntriesBySquad) before matching entryId.',
  },

  // --- Selections ---
  {
    route: 'PUT /api/v1/selections/:contestId/entries/:entryId/picks/:sportEventParticipantId',
    reason: 'Authorizes on the entry: SelectionService.selectPick requires an ACTIVE squad membership on the squad that owns that entry of this contest (ENTRY_ACCESS_DENIED).',
  },
  {
    route: 'DELETE /api/v1/selections/:contestId/entries/:entryId/picks/:sportEventParticipantId',
    reason: 'Authorizes on the entry: SelectionService.unselectPick requires an ACTIVE squad membership on the squad that owns that entry of this contest (ENTRY_ACCESS_DENIED).',
  },
  {
    route: 'POST /api/v1/selections/:contestId/entries/:entryId/slots/:contestSeasonSlotId/submit',
    reason: 'Authorizes on the entry, as the pick routes do: SelectionService.submitEntry requires an ACTIVE squad membership on the squad that owns that entry of this contest (ENTRY_ACCESS_DENIED).',
  },
  {
    route: 'PUT /api/v1/selections/:contestId/entries/:entryId/slots/:contestSeasonSlotId/game-picks',
    reason: 'Authorizes on the entry: PredictionService.saveGamePicks requires an ACTIVE squad membership on the squad that owns that entry of this contest (ENTRY_ACCESS_DENIED).',
  },
  {
    route: 'DELETE /api/v1/selections/:contestId/entries/:entryId/slots/:contestSeasonSlotId/game-picks/:sportEventRoundMatchId',
    reason: 'Authorizes on the entry: PredictionService.clearGamePick requires an ACTIVE squad membership on the squad that owns that entry of this contest (ENTRY_ACCESS_DENIED).',
  },
  {
    route: 'POST /api/v1/selections/:contestId/entries/:entryId/slots/:contestSeasonSlotId/game-picks/submit',
    reason: 'Authorizes on the entry: PredictionService.submitGamePicks requires an ACTIVE squad membership on the squad that owns that entry of this contest (ENTRY_ACCESS_DENIED).',
  },

  // --- Leagues ---
  {
    route: 'GET /api/v1/leagues/code/:leagueCode',
    reason: 'Addressed by code, not id: the handler (sendLeagueContext) resolves the league, then requires an ACTIVE league membership or root admin.',
  },
  {
    route: 'DELETE /api/v1/leagues/:id/members/me',
    reason: 'Self-service: acts only on the caller\'s own membership (LeagueMemberService.removeMember with the session user), which must exist and be ACTIVE.',
  },

  // --- Invitations: possession of the code is the permission ---
  {
    route: 'GET /api/v1/invitations/:inviteCode',
    reason: 'Public by design (auth-guard skips it): holding the invite code is the permission; it previews the league an invite joins.',
  },
  {
    route: 'GET /api/v1/team-invitations/:inviteCode',
    reason: 'Public by design (auth-guard skips it): holding the invite code is the permission; it previews the squad an owner invite joins.',
  },

  // --- Event pages: public reference data ---
  {
    route: 'GET /api/v1/event-pages/:sportUrlSegment/:urlSegment',
    reason: 'Public by design (auth-guard skips it, #1007): a migration-seeded event page with the next editions of public sport events, identical for every viewer and tied to no league or user.',
  },
  {
    route: 'GET /api/v1/event-pages/:sportUrlSegment/:sportLeagueUrlSegment/:urlSegment',
    reason: 'Public by design, as the two-segment address (#2466): the same event page read at its full address, which also names the sport league.',
  },

  // --- Users: UserService takes the actor and enforces self-or-root-admin itself ---
  ...[
    'GET /api/v1/users/:userId',
    'PUT /api/v1/users/:userId/profile',
    'PUT /api/v1/users/:userId/username',
    'PUT /api/v1/users/:userId/preferences',
    'GET /api/v1/users/:userId/email-preferences',
    'PUT /api/v1/users/:userId/email-preferences',
    'GET /api/v1/users/:userId/payments',
    'POST /api/v1/users/:userId/password',
    'POST /api/v1/users/:userId/revoke-sessions',
    'DELETE /api/v1/users/:userId',
  ].map((route) => ({
    route,
    reason: 'Actor in the signature: UserService receives the session actor and requires self or root admin (requireReadableUser / requireWritableUser).',
  })),
  {
    route: 'POST /api/v1/users/:userId/reset-password',
    reason: 'Actor in the signature: UserService.resetPassword requires root admin (requireRootAdmin).',
  },
  {
    route: 'POST /api/v1/users/:userId/root-admin',
    reason: 'Actor in the signature: UserService.setRootAdmin requires root admin (requireRootAdmin).',
  },
  ...[
    'POST /api/v1/users/:userId/disable',
    'POST /api/v1/users/:userId/enable',
  ].map((route) => ({
    route,
    reason: 'Actor in the signature: UserService receives the session actor and requires the caller\'s own account (requireOwnAccount, #2415).',
  })),
  {
    route: 'PUT /api/v1/users/:userId/status',
    reason: 'Actor in the signature: UserService.setStatus requires root admin (requireRootAdmin, #2415).',
  },

  // --- Global objects (docs/DOMAIN-OPERATIONS.md A11): reads are `authenticated` ---
  // The writes beside them are root-admin and declare `onRequest: requireRootAdmin`.
  ...[
    'GET /api/v1/events/:eventId',
    'GET /api/v1/events/:eventId/rounds',
    'GET /api/v1/events/:eventId/participants',
    'GET /api/v1/events/:eventId/slots/:seasonSlotId/participants',
    'GET /api/v1/events/:eventId/slots/:seasonSlotId/tiers',
    'GET /api/v1/events/:eventId/bracket',
    'GET /api/v1/events/:eventId/squares-games',
    'GET /api/v1/sport-leagues/:sportLeagueId',
    'GET /api/v1/sport-leagues/:sportLeagueId/participants',
    'GET /api/v1/sport-leagues/:sportLeagueId/seasons',
    'GET /api/v1/participants/:id',
  ].map((route) => ({
    route,
    reason: 'Global object read (access rule A11): owned by no league, identical for every viewer, so readable by any signed-in user.',
  })),
];
