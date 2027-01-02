// The contract's schemas register as its barrel loads, which a type import alone does not do.
import '@poolmaster/shared/dto';
import type { BracketLeaderboardResponse, ContestEntryStandingDetailDto, ContestLeaderboardResponse, ContestTopStandingsResponse, LeagueHomeContestsResponse, PickEmLeaderboardResponse, SurvivorLeaderboardResponse } from '@poolmaster/shared/dto';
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

/** The leaderboard of a contest that picks a lineup (#4097) as the route publishes it. */
export const lineupLeaderboardSchema = registeredSchema<ContestLeaderboardResponse>('ContestLeaderboardResponse');

/** A pick'em contest's leaderboard (#4097) as the route publishes it. */
export const pickEmLeaderboardSchema = registeredSchema<PickEmLeaderboardResponse>('PickEmLeaderboardResponse');

/** A league's contests as League Home shows them (#4267) as the route publishes it. */
export const leagueHomeContestsSchema = registeredSchema<LeagueHomeContestsResponse>('LeagueHomeContestsResponse');

/** The top of a contest's leaderboard with the viewer's own entries (#4267) as the route publishes it. */
export const topStandingsSchema = registeredSchema<ContestTopStandingsResponse>('ContestTopStandingsResponse');

/** A survivor contest's leaderboard (#4097) as the route publishes it. */
export const survivorLeaderboardSchema = registeredSchema<SurvivorLeaderboardResponse>('SurvivorLeaderboardResponse');

/** An opened leaderboard row (#4096) as the API answered it, checked against the schema the route publishes. */
export function expectEntryStanding(body: unknown): ContestEntryStandingDetailDto {
  return expectMatchesSchema(registeredSchema<ContestEntryStandingDetailDto>('ContestEntryStandingDetailDto'), body);
}
