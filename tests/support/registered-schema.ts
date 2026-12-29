import type { BracketLeaderboardResponse, ContestEntryStandingDetailDto } from '@poolmaster/shared/dto';
import { registeredSchemas } from '@poolmaster/shared/dto/schema-registry';
import type { ZodType } from 'zod';
import { expectDefined } from './expect-defined';
import { expectMatchesSchema } from './expect-matches-schema';

/** A schema a route publishes that no module exports, by the name it is registered under. */
function registeredSchema<Body>(name: string): ZodType<Body> {
  return expectDefined(registeredSchemas().find((registered) => registered.name === name)).schema as ZodType<Body>;
}

/** A bracket contest's leaderboard (#4097) as the route publishes it. */
export const bracketLeaderboardSchema = registeredSchema<BracketLeaderboardResponse>('BracketLeaderboardResponse');

/** An opened leaderboard row (#4096) as the API answered it, checked against the schema the route publishes. */
export function expectEntryStanding(body: unknown): ContestEntryStandingDetailDto {
  return expectMatchesSchema(registeredSchema<ContestEntryStandingDetailDto>('ContestEntryStandingDetailDto'), body);
}
