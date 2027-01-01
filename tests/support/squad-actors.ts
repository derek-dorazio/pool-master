/**
 * The team actors a route gate hands the team services (#2410), for service tests that start
 * after the gate: the role checks themselves are the gates' tests.
 */
import { SquadActorRole } from '@poolmaster/shared/domain';
import type { SquadActor } from '../../packages/core-api/src/modules/squads/squad-actor';

export const ownerActor = (userId: string, squadId: string): SquadActor => ({ role: SquadActorRole.OWNER, userId, squadId });
export const commissionerActor = (userId: string): SquadActor => ({ role: SquadActorRole.COMMISSIONER, userId });
export const rootAdminActor = (userId: string): SquadActor => ({ role: SquadActorRole.ROOT_ADMIN, userId });
