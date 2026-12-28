import type { ContestConfigurationRepository, ContestEntryRepository, ContestEntryStandingRepository } from '@poolmaster/shared/db';
import { isParticipantScoringDefinition, isRosterContestType, type Contest, type ParticipantScoringDefinitionId } from '@poolmaster/shared/domain';

/** One entry's place in a settled contest, as frozen at settlement. */
export interface ContestFinalPlace {
  entryId: string;
  entryName: string;
  squadId: string;
  squadName: string;
  position: number | null;
  displayPosition: string | null;
  score: number | null;
}

/** A settled contest's final results as the email words them (`readFinalStandings`). */
export interface ContestFinalStandings {
  /** A roster contest's scoring definition, whose format writes its totals; null for a count. */
  scoringDefinitionId: ParticipantScoringDefinitionId | null;
  /** Best first. */
  entries: ContestFinalPlace[];
}

export interface FinalPlacesReadDeps {
  standings: Pick<ContestEntryStandingRepository, 'findByContest'>;
  entries: Pick<ContestEntryRepository, 'findByContestWithSquad'>;
}

export interface FinalStandingsReadDeps extends FinalPlacesReadDeps {
  configurations: Pick<ContestConfigurationRepository, 'findScoringDefinitionByContest'>;
}

/**
 * A settled contest's final places, best first, from the standings frozen at settlement: what the
 * league championship takes, and the final results email within `readFinalStandings` (#845 F1,
 * #863, #1355). Empty for a contest that ended with no scores.
 * Don't use for: writing the totals out, which needs their format (`readFinalStandings`).
 */
export async function readFinalPlaces(deps: FinalPlacesReadDeps, contestId: string): Promise<ContestFinalPlace[]> {
  const [standings, entries] = await Promise.all([
    deps.standings.findByContest(contestId),
    deps.entries.findByContestWithSquad(contestId),
  ]);
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  return standings
    .flatMap((standing) => {
      const entry = entryById.get(standing.contestEntryId);
      return entry ? [{ standing, entry }] : [];
    })
    .sort((left, right) =>
      (left.standing.position ?? Number.MAX_SAFE_INTEGER) - (right.standing.position ?? Number.MAX_SAFE_INTEGER)
      || left.entry.entryNumber - right.entry.entryNumber
      || left.entry.name.localeCompare(right.entry.name))
    .map(({ standing, entry }) => ({
      entryId: entry.id,
      entryName: entry.name,
      squadId: entry.squadId,
      squadName: entry.squadName,
      position: standing.position,
      displayPosition: standing.displayPosition,
      score: standing.totalScore,
    }));
}

/**
 * A settled contest's final results for its email: its final places, and the format its totals are
 * written in. A roster contest's is its scoring definition's; every other format's totals are
 * counts (points, weeks survived, quarters won).
 * Don't use for: the places alone (`readFinalPlaces`).
 */
export async function readFinalStandings(deps: FinalStandingsReadDeps, contest: Pick<Contest, 'id' | 'contestType'>): Promise<ContestFinalStandings> {
  const entries = await readFinalPlaces(deps, contest.id);
  const definition = isRosterContestType(contest.contestType) && entries.length > 0
    ? await deps.configurations.findScoringDefinitionByContest(contest.id)
    : null;
  return { scoringDefinitionId: definition !== null && isParticipantScoringDefinition(definition) ? definition : null, entries };
}
