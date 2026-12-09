/**
 * One PENDING invitation per address in a league (#2870). Postgres holds the rule with a partial
 * unique index on each invitation table (`league_invitations_one_pending_per_email`,
 * `squad_owner_invitations_one_pending_per_email`); a write the index refuses throws the
 * `UniqueKey.PENDING_INVITATION` refusal from its repository (`refusingTakenKeys`).
 *
 * The same request sent twice at once reads "no pending invitation" in both, and both write. The
 * second write waits on the first and is refused once it commits, which rolls back everything the
 * losing request wrote with it (its email too). `answeringAsRepeat` then runs the request once
 * more: it now reads the winner's invitation and answers exactly what the request answers when
 * sent again afterwards (a skipped duplicate, a duplicate refusal, an owner already replaced).
 */
import { takenKeyOf, UniqueKey } from './unique-key-taken';

/**
 * Each run that loses follows another request's committed invitation, so a third run could lose
 * only to a third request sent at the same moment; past that the refusal is raised.
 */
const MOST_RUNS = 3;

/** Runs `request`, and again while it loses the race for a pending invitation, up to `MOST_RUNS` times. */
export async function answeringAsRepeat<T>(request: () => Promise<T>): Promise<T> {
  for (let run = 1; ; run += 1) {
    try {
      return await request();
    } catch (error) {
      if (takenKeyOf(error) !== UniqueKey.PENDING_INVITATION || run >= MOST_RUNS) throw error;
    }
  }
}
