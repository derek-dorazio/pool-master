/**
 * Who is acting on a team, as the route gate resolved them (#2410). Access rule A7: a team is
 * managed by one of its owners, a commissioner of its league, or a root admin. The gates in
 * `modules/leagues/permissions.ts` decide it once, and the team services take the result rather
 * than checking roles again; a service keeps only its business rules.
 */

import type { SquadActorRole } from '@poolmaster/shared/domain';

export type SquadActor =
  | { role: typeof SquadActorRole.ROOT_ADMIN; userId: string }
  | { role: typeof SquadActorRole.COMMISSIONER; userId: string }
  /** `squadId` is the team the owner owns: the one the gate admitted them to. */
  | { role: typeof SquadActorRole.OWNER; userId: string; squadId: string };
