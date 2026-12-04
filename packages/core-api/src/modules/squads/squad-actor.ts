/**
 * Who is acting on a team, as the route gate resolved them (#2410). Access rule A7: a team is
 * managed by one of its owners, a commissioner of its league, or a root admin. The gates in
 * `modules/leagues/permissions.ts` decide it once, and the team services take the result rather
 * than checking roles again; a service keeps only its business rules.
 */

/** How the actor came to manage the team. */
export const SquadActorRole = {
  /** A root admin (access rule A10). */
  ROOT_ADMIN: 'ROOT_ADMIN',
  /** An active commissioner of the team's league, acting for a member (A7). */
  COMMISSIONER: 'COMMISSIONER',
  /** An active owner of the team, an active member of its league. */
  OWNER: 'OWNER',
} as const;
export type SquadActorRole = (typeof SquadActorRole)[keyof typeof SquadActorRole];

export type SquadActor =
  | { role: typeof SquadActorRole.ROOT_ADMIN; userId: string }
  | { role: typeof SquadActorRole.COMMISSIONER; userId: string }
  /** `squadId` is the team the owner owns: the one the gate admitted them to. */
  | { role: typeof SquadActorRole.OWNER; userId: string; squadId: string };

/** A root admin or a commissioner: someone who runs the league, not only their own team. */
export function actorRunsLeague(actor: SquadActor): boolean {
  return actor.role !== SquadActorRole.OWNER;
}
