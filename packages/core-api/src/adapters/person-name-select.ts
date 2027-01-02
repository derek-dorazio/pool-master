import type { Prisma } from '@prisma/client';
import type { NamedPerson } from '@poolmaster/shared/db';

/**
 * What a row of a person's (a league membership, an invitation by its sender) may join up to for the
 * person's name (#4390): the account's id and what `formatPersonName` names them from. The users owner owns this select and
 * `namedPersonOf`, which reads its row. The email is the last name a person can go by, so it is
 * read here and never sent on its own.
 * Don't use for: a person's email address, settings or status (`UserRepository.findByIds`).
 */
export const PERSON_NAME_SELECT = {
  select: { id: true, firstName: true, lastName: true, username: true, email: true },
} as const satisfies Prisma.UserDefaultArgs;

/** A person's id and what they are named from, from a row selected with `PERSON_NAME_SELECT`. */
export function namedPersonOf({ id, firstName, lastName, username, email }: Prisma.UserGetPayload<typeof PERSON_NAME_SELECT>): NamedPerson {
  return { id, firstName, lastName, username, email };
}
