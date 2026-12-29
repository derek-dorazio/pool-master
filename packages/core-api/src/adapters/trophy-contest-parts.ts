/**
 * What names a final contest's trophy, read with the contest: the setup it was made from, the
 * definitions of the Season slots it covers in play order, its one event's name, its sports league
 * and Season. One select and one assembly, shared by the reads that need them: the open years'
 * history contests and trophy runs (`ChampionshipRepository.findOpenHistoryContests`,
 * `findOpenTrophyRuns`, `findOpenSquadTrophyRuns`) and the year close's contests (`LeagueChampionshipYearRepository.readCloseContests`), so the trophy key
 * the close stores is built from the same parts the open year shows.
 * Don't use for: a closed year's trophies. Those read the ids and names the close stored.
 */

import type { Prisma } from '@prisma/client';
import { compareCoveredSlots, previousSeasonIds, soleItem, type EventNameFields, type TemplateCoverageMode } from '@poolmaster/shared/domain';
import type { TrophySlotDefinition } from '@poolmaster/shared/db';
import { eventNameIn, eventNamesOf } from './event-names';
import { TEMPLATE_COVERAGE_MODE_SELECT } from './prisma-contest-repository';
import { SLOT_PLACE_SELECT, slotPlaceOf } from './slot-place-select';
import type { RepositoryClient } from '../core/repository-client';

/** A slot definition with what puts it in play order. */
const TROPHY_DEFINITION_SELECT = { id: true, key: true, name: true, slotKind: true, weekNumber: true, awardsTrophy: true, ...SLOT_PLACE_SELECT } as const;

/** The columns and relations of a contest that `trophyContestPartsOf` reads; a caller adds its own beside them. */
export const TROPHY_CONTEST_PARTS_SELECT = {
  id: true,
  contestType: true,
  configuration: { select: { template: { select: { id: true, name: true, ...TEMPLATE_COVERAGE_MODE_SELECT } } } },
  sportLeagueSeason: { select: { id: true, name: true, championshipYear: true, sportLeagueId: true, sportLeague: { select: { name: true } } } },
  seasonSlots: {
    select: {
      seasonSlot: {
        select: {
          definition: { select: TROPHY_DEFINITION_SELECT },
          eventSlot: { select: { sportEvent: { select: { id: true, name: true } } } },
        },
      },
    },
  },
} as const;

/** A contest row read with `TROPHY_CONTEST_PARTS_SELECT`. */
type TrophyContestRow = Prisma.ContestGetPayload<{ select: typeof TROPHY_CONTEST_PARTS_SELECT }>;

/** One contest's trophy parts. */
export interface TrophyContestParts {
  /** The setup it was made from; null for a contest made from none, which earns no trophy. */
  template: { id: string; name: string; coverageMode: TemplateCoverageMode } | null;
  /** The definitions of the Season slots it covers, each once, in play order. */
  slotDefinitions: TrophySlotDefinition[];
  /** The name of the event on its covered slots when there is exactly one; else null. */
  event: EventNameFields | null;
  sportLeagueId: string;
  sportLeagueName: string;
  season: { id: string; name: string; championshipYear: number };
}

/**
 * The Season before each contest's own in its sports league, by Season id: the next lower
 * championship year, and no entry for the first. One statement for any number of contests.
 */
export async function previousSeasonsOf(prisma: RepositoryClient, rows: readonly TrophyContestRow[]): Promise<ReadonlyMap<string, string>> {
  return previousSeasonIds(rows.length === 0 ? [] : await prisma.sportLeagueSeason.findMany({
    where: { sportLeagueId: { in: [...new Set(rows.map((row) => row.sportLeagueSeason.sportLeagueId))] } },
    select: { id: true, sportLeagueId: true, championshipYear: true },
  }));
}

/** Each row's trophy parts, by contest id. One statement for any number of contests: the events' names. */
export async function trophyContestPartsOf(prisma: RepositoryClient, rows: readonly TrophyContestRow[]): Promise<Map<string, TrophyContestParts>> {
  const eventsOf = (row: TrophyContestRow) => row.seasonSlots.flatMap(({ seasonSlot }) => (seasonSlot.eventSlot ? [seasonSlot.eventSlot.sportEvent] : []));
  const names = await eventNamesOf(prisma, rows.flatMap(eventsOf));
  return new Map(rows.map((row): [string, TrophyContestParts] => {
    const definitions = [...new Map(row.seasonSlots.map(({ seasonSlot }) => [seasonSlot.definition.id, seasonSlot.definition])).values()]
      .map((definition) => ({ ...definition, ...slotPlaceOf(definition) }))
      .sort(compareCoveredSlots);
    // The contest's event, named only when it covers exactly one.
    const onlyEvent = soleItem([...new Map(eventsOf(row).map((event) => [event.id, event])).values()]);
    const season = row.sportLeagueSeason;
    return [row.id, {
      template: row.configuration?.template ?? null,
      slotDefinitions: definitions.map((definition) => ({ id: definition.id, name: definition.name, awardsTrophy: definition.awardsTrophy })),
      event: onlyEvent === undefined ? null : eventNameIn(names, onlyEvent.id),
      sportLeagueId: season.sportLeagueId,
      sportLeagueName: season.sportLeague.name,
      season: { id: season.id, name: season.name, championshipYear: season.championshipYear },
    }];
  }));
}
