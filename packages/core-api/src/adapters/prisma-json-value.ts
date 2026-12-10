import type { Prisma } from '@prisma/client';

/**
 * A value as a JSON column stores it: an object key whose value is undefined is left out, as
 * JSON leaves it out. Prisma's strict undefined checks (#3012) refuse an undefined anywhere in a
 * write, a JSON column's nested keys included, so every JSON column write goes through here.
 */
export function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
