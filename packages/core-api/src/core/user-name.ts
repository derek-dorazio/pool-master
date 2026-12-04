import { formatPersonName } from '@poolmaster/shared/domain';

/** A new team is named after its owner, by the one person-name rule (#2413). */
export function buildDefaultSquadName(firstName?: string | null, lastName?: string | null): string {
  return formatPersonName({ firstName, lastName });
}
