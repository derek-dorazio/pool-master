import type { ContestConfigurationRepository, ContestEntryRepository, ContestEntryStandingRepository, ContestEntryStandingResult, EntryName } from '@poolmaster/shared/db';
import type { EntryWithSquadReads } from '../contest-entries';
import { isParticipantScoringDefinition, isRosterContestType, type Contest, type ParticipantScoringDefinitionId } from '@poolmaster/shared/domain';

/** The place a team's entry took in a settled contest, as frozen at settlement; null for one unranked. */
export interface ContestFinalPlace {
  squadId: string;
  position: number | null;
}

/** One entry's line of a settled contest's final results: its place and total, as frozen at settlement, with its name and its team's. */
export interface ContestFinalStanding {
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
  entries: ContestFinalStanding[];
}

export interface FinalPlacesReadDeps {
  standings: Pick<ContestEntryStandingRepository, 'findByContest'>;
  entries: Pick<ContestEntryRepository, 'findNamesByContest'>;
}

export interface FinalStandingsReadDeps {
  standings: Pick<ContestEntryStandingRepository, 'findByContest'>;
  entriesWithSquads: Pick<EntryWithSquadReads, 'findNamesByContestWithSquad'>;
  configurations: Pick<ContestConfigurationRepository, 'findScoringDefinitionByContest'>;
}

/** Each frozen standing with its entry, best first; one whose entry is gone is left out. */
function bestFirst<Entry extends EntryName>(standings: readonly ContestEntryStandingResult[], entries: readonly Entry[]): { standing: ContestEntryStandingResult; entry: Entry }[] {
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  return standings
    .flatMap((standing) => {
      const entry = entryById.get(standing.contestEntryId);
      return entry ? [{ standing, entry }] : [];
    })
    .sort((left, right) =>
      (left.standing.position ?? Number.MAX_SAFE_INTEGER) - (right.standing.position ?? Number.MAX_SAFE_INTEGER)
      || left.entry.entryNumber - right.entry.entryNumber
      || left.entry.name.localeCompare(right.entry.name));
}

/**
 * The team each final place of a settled contest went to, best first, from the standings frozen at
 * settlement: what the league championship takes as the contest completes (#845 F1, #863, #1355).
 * Empty for a contest that ended with no scores.
 * Don't use for: the results as the email words them, with names and totals (`readFinalStandings`).
 */
export async function readFinalPlaces(deps: FinalPlacesReadDeps, contestId: string): Promise<ContestFinalPlace[]> {
  const [standings, entries] = await Promise.all([
    deps.standings.findByContest(contestId),
    deps.entries.findNamesByContest(contestId),
  ]);
  return bestFirst(standings, entries).map(({ standing, entry }) => ({ squadId: entry.squadId, position: standing.position }));
}

/**
 * A settled contest's final results for its email: each entry's place, total and names, best first,
 * and the format its totals are written in. A roster contest's is its scoring definition's; every
 * other format's totals are counts (points, weeks survived, quarters won).
 * Don't use for: the places alone (`readFinalPlaces`).
 */
export async function readFinalStandings(deps: FinalStandingsReadDeps, contest: Pick<Contest, 'id' | 'typeDefinition'>): Promise<ContestFinalStandings> {
  const [standings, named] = await Promise.all([
    deps.standings.findByContest(contest.id),
    deps.entriesWithSquads.findNamesByContestWithSquad(contest.id),
  ]);
  const entries = bestFirst(standings, named).map(({ standing, entry }) => ({
    entryId: entry.id,
    entryName: entry.name,
    squadId: entry.squadId,
    squadName: entry.squadName,
    position: standing.position,
    displayPosition: standing.displayPosition,
    score: standing.totalScore,
  }));
  const definition = isRosterContestType(contest.typeDefinition) && entries.length > 0
    ? await deps.configurations.findScoringDefinitionByContest(contest.id)
    : null;
  return { scoringDefinitionId: definition !== null && isParticipantScoringDefinition(definition) ? definition : null, entries };
}
