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
 *     they can act on.
 *   - The DEFAULT name collides → not their problem. `buildDefaultSquadName` produces
 *     "{First} {Last}" (#738), so two members of one league who share a name collide, and
 *     so do two members with no name at all, since `formatUserFullName` falls back to
 *     "Unknown User". Failing league-join because someone shares your surname would be a
 *     regression introduced by the constraint, so the default name is disambiguated.
 *
 * The constraint spans inactive squads, so both checks do too.
 */
import { randomUUID } from 'node:crypto';
import type { SquadRepository } from '@poolmaster/shared/db';
import { formatPersonName, type TeamIconKey } from '@poolmaster/shared/domain';
import { takenKeyOf, UniqueKey } from '../../core/unique-key-taken';
import { SquadOperationError, squadNameTakenError } from './errors';

/** Upper bound on default-name disambiguation attempts before giving up. */
const MAX_DEFAULT_NAME_ATTEMPTS = 50;

/**
 * Rejects a user-chosen squad name that another squad in the league already holds.
 *
 * `excludeSquadId` lets a rename keep its own name — otherwise updating a squad without
 * changing its name would collide with itself.
 *
 * Raises `SQUAD_NAME_TAKEN`, which the squad route maps to a 400. A conflict is arguably
 * a 409, but no squad route declares one, and widening the published contract is not
 * this step's job — the error code carries the meaning.
 */
export async function assertSquadNameAvailable(
  squadRepo: SquadRepository,
  leagueId: string,
  name: string,
  options: { excludeSquadId?: string } = {},
): Promise<void> {
  const existing = await squadRepo.findByLeagueAndName(leagueId, name);
  if (!existing || existing.id === options.excludeSquadId) {
    return;
  }
  throw squadNameTakenError(name);
}

/**
 * A team name the member typed, trimmed; left out, it stays left out. The DTO's min(1) admits a
 * name of only spaces, which trims to nothing, so that is refused with SQUAD_NAME_REQUIRED.
 */
export function chosenSquadName(name: string | undefined): string | undefined {
  const trimmed = name?.trim();
  if (trimmed === '') throw new SquadOperationError('Name cannot be blank', 'SQUAD_NAME_REQUIRED');
  return trimmed;
}

/**
 * Runs a write that gives a team the chosen `name`. When another write took the name at the same
 * moment, after this one's check passed, the database refuses it: that answers SQUAD_NAME_TAKEN as
 * the check does, never a server error (#3131).
 */
export async function namingSquad<T>(name: string | undefined, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (name !== undefined && takenKeyOf(error) === UniqueKey.SQUAD_NAME) throw squadNameTakenError(name);
    throw error;
  }
}

/**
 * Edits a team's name and icon: the one edit a team page save and a join that reuses the
 * member's old team both make (#3131). A name another team in the league holds is refused,
 * the team's own name is not a collision, and only the fields sent are written.
 */
export async function editSquadDetails(
  squadRepo: SquadRepository,
  leagueId: string,
  squadId: string,
  edit: { name?: string; iconKey?: TeamIconKey },
): Promise<void> {
  if (edit.name !== undefined) {
    await assertSquadNameAvailable(squadRepo, leagueId, edit.name, { excludeSquadId: squadId });
  }
  await namingSquad(edit.name, () => squadRepo.editDetails(squadId, {
    ...(edit.name !== undefined ? { name: edit.name } : {}),
    ...(edit.iconKey !== undefined ? { iconKey: edit.iconKey } : {}),
  }));
}

/** A new team is named after its owner, by the one person-name rule (#2413). */
function buildDefaultSquadName(firstName?: string | null, lastName?: string | null): string {
  return formatPersonName({ firstName, lastName });
}

/**
 * Builds the default squad name for a user and makes it unique within the league by
 * appending a counter — "Dee Dorazio", then "Dee Dorazio 2", and so on.
 *
 * Never throws for a collision: a default name the user did not choose must not be able
 * to block them joining a league.
 */
export async function resolveAvailableDefaultSquadName(
  squadRepo: SquadRepository,
  leagueId: string,
  firstName?: string | null,
  lastName?: string | null,
): Promise<string> {
  const base = buildDefaultSquadName(firstName, lastName);

  for (let attempt = 1; attempt <= MAX_DEFAULT_NAME_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 1 ? base : `${base} ${attempt}`;
    // poolmaster-allow-query-in-loop: bounded by MAX_DEFAULT_NAME_ATTEMPTS
    const existing = await squadRepo.findByLeagueAndName(leagueId, candidate);
    if (!existing) {
      return candidate;
    }
  }

  // Exhausting 50 identically-named members in one league is not a case worth a
  // deterministic name for; fall back to something guaranteed free.
  return `${base} ${randomUUID().slice(0, 8)}`;
}
