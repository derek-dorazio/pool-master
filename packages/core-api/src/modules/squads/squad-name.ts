/**
 * Squad-name uniqueness within a league (#202, §12).
 *
 * `@@unique([leagueId, name])` means a create or rename can now violate a database
 * constraint where previously it silently produced a duplicate. Without handling, that
 * surfaces as an unhandled Prisma P2002 and a 500.
 *
 * Two collisions exist and they need opposite treatment:
 *
 *   - A name the USER chose collides → their problem to resolve, so it is a typed error
 *     they can act on: the repository's create and rename answer the taken key (#3151), and the
 *     squad service answers SQUAD_NAME_TAKEN, a join LEAGUE_INVITATION_TEAM_NAME_TAKEN.
 *   - The DEFAULT name collides → not their problem. `buildDefaultSquadName` produces
 *     "{First} {Last}" (#738), so two members of one league who share a name collide, and
 *     so do two members with no name at all, since `formatUserFullName` falls back to
 *     "Unknown User". Failing league-join because someone shares your surname would be a
 *     regression introduced by the constraint, so the default name is disambiguated.
 *
 * The constraint spans inactive squads, so a name an inactive team holds is taken too.
 */
import { randomUUID } from 'node:crypto';
import type { SquadRepository } from '@poolmaster/shared/db';
import { formatPersonName, type TeamIconKey, type User } from '@poolmaster/shared/domain';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';
import { SquadOperationError } from './errors';

/** Upper bound on default-name disambiguation attempts before giving up. */
const MAX_DEFAULT_NAME_ATTEMPTS = 50;

/**
 * A team name the member typed, trimmed; left out, it stays left out. The DTO's min(1) admits a
 * name of only spaces, which trims to nothing, so that is refused with SQUAD_NAME_REQUIRED.
 */
export function chosenSquadName(name: string | undefined): string | undefined {
  const trimmed = name?.trim();
  if (trimmed === '') throw new SquadOperationError('Name cannot be blank', 'SQUAD_NAME_REQUIRED');
  return trimmed;
}

/** Makes the refusal of a chosen team name another team holds, for the request that sent it. */
export type SquadNameRefusal = (name: string) => Error;

/**
 * Runs a write that gives a team the chosen `name`. When another team holds the name, or took it at
 * the same moment, the league's team name key refuses it: that throws `nameTaken`'s refusal, never a
 * server error (#3131, #3151). The caller says which, because a refusal names the request's own
 * field (#4312) and a join spells it differently from a team save.
 */
export async function namingSquad<T>(name: string | undefined, nameTaken: SquadNameRefusal, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (name !== undefined && takenKeyOf(error) === UniqueKey.SQUAD_NAME) throw nameTaken(name);
    throw error;
  }
}

/**
 * Edits a team's name and icon: the one edit a team page save and a join that reuses the
 * member's old team both make (#3131). A name another team in the league holds is refused at the
 * league's team name key (#3151), the team's own name is not a collision, and only the fields sent
 * are written.
 */
export async function editSquadDetails(
  squadRepo: Pick<SquadRepository, 'editDetails'>,
  squadId: string,
  edit: { name?: string; iconKey?: TeamIconKey },
  nameTaken: SquadNameRefusal,
): Promise<void> {
  await namingSquad(edit.name, nameTaken, () => squadRepo.editDetails(squadId, {
    ...(edit.name !== undefined ? { name: edit.name } : {}),
    ...(edit.iconKey !== undefined ? { iconKey: edit.iconKey } : {}),
  }));
}

/** A new team is named after its owner, by the one person-name rule (#2413). */
function buildDefaultSquadName(firstName?: string | null, lastName?: string | null): string {
  return formatPersonName({ firstName, lastName });
}

/**
 * Creates a team under its owner's default name, made unique within the league by a counter:
 * "Dee Dorazio", then "Dee Dorazio 2", and so on. `create` writes the team under the name it is
 * given; when the league's team name key refuses it (a team holds that name already, an inactive one
 * too, or one written at the same moment), the next name is tried. The refused write undoes only
 * itself (the repository runs it in a savepoint), so the caller's transaction goes on (#3158).
 *
 * Never fails for a taken name: a default name the user did not choose must not be able to block
 * them joining a league.
 */
export async function createUnderDefaultSquadName<T>(
  owner: Pick<User, 'firstName' | 'lastName'>,
  create: (name: string) => Promise<T>,
): Promise<T> {
  const base = buildDefaultSquadName(owner.firstName, owner.lastName);
  // One insert per try, at most MAX_DEFAULT_NAME_ATTEMPTS; normally one.
  for (let attempt = 1; attempt <= MAX_DEFAULT_NAME_ATTEMPTS; attempt += 1) {
    const created = await create(attempt === 1 ? base : `${base} ${attempt}`).then(
      (team) => ({ team }),
      (error: unknown) => {
        if (takenKeyOf(error) === UniqueKey.SQUAD_NAME) return null;
        throw error;
      },
    );
    if (created) return created.team;
  }
  // Exhausting 50 identically-named members in one league is not a case worth a deterministic
  // name for; fall back to a name no other team holds.
  return create(`${base} ${randomUUID().slice(0, 8)}`);
}
