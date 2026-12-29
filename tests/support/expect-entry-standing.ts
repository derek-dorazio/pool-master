import { registeredSchemas } from '@poolmaster/shared/dto/schema-registry';
import type { ContestEntryStandingDetailDto } from '@poolmaster/shared/dto';
import type { ZodType } from 'zod';
import { expectDefined } from './expect-defined';
import { expectMatchesSchema } from './expect-matches-schema';

/**
 * An opened leaderboard row (#4096) as the API answered it, checked against the schema the route
 * publishes: the one registered under its name, since no module exports it.
 */
export function expectEntryStanding(body: unknown): ContestEntryStandingDetailDto {
  const { schema } = expectDefined(registeredSchemas().find(({ name }) => name === 'ContestEntryStandingDetailDto'));
  return expectMatchesSchema(schema as ZodType<ContestEntryStandingDetailDto>, body);
}
