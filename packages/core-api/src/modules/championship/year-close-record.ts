/**
 * What a league's year close writes (#3971): the closed year's own record, built once from the
 * in-season rows so that nothing reads them for that year again. Pure: every number comes from the
 * one computation that owns it (`countedChampionshipFinishes` and `rankChampionshipYear` for the
 * standings, the same two the open year's page calls; `pointsOf` for
 * a finish's points; `countsInChampionship` and `contestResultCountOf` for how a contest counted;
 * `trophyKeyOf` for its recurring-contest key).
 * Don't use for: reading a closed year. Its pages read the rows this record became.
 */

import type { ClosedYearContestFinishRecord, ClosedYearContestRecord, LeagueChampionshipYearRecord, LeagueChampionshipYearStandingRecord, YearCloseContest } from '@poolmaster/shared/db';
import {
  ClosedYearFinishOutcome,
  contestResultCountOf,
  countedChampionshipFinishes,
  countsInChampionship,
  pointsOf,
  rankChampionshipYear,
  soleItem,
  type Squad,
  trophyKeyOf,
  type ChampionshipYearProfiles,
} from '@poolmaster/shared/domain';

/** What the year's ranking reads of a squad: an inactive one with nothing counted has no row, and level ones go by name. */
type RankedSquad = Pick<Squad, 'id' | 'name' | 'status'>;

/** What the record is built from: the year as it stands at the close, under the league's profiles. */
export interface YearCloseInput {
  /** The profiles the league has at the close, which the close freezes. */
  profiles: ChampionshipYearProfiles;
  /** What the league calls its championship. */
  cupName: string;
  /** The league's contests one of its cups counts (`ChampionshipScoring.cupContestIds`). */
  cupContestIds: ReadonlySet<string>;
  /** The league's squads, inactive ones too. */
  squads: readonly RankedSquad[];
  /** The year's final contests (`TrophyContests.readCloseContests`). */
  contests: readonly YearCloseContest[];
}

/** The whole record of a closing year. */
export function yearCloseRecordOf({ profiles, cupName, cupContestIds, squads, contests }: YearCloseInput): LeagueChampionshipYearRecord {
  return {
    platformPointsProfileId: profiles.points.id,
    platformChampionshipProfileId: profiles.championship.id,
    cupName,
    standings: standingsOf(profiles, cupContestIds, squads, contests),
    contests: contests.map((contest) => contestRecordOf(profiles, cupContestIds, contest)),
  };
}

/** The year's final standings as `rankChampionshipYear` ranks them, on the finishes the year's profile counts. */
function standingsOf(
  profiles: ChampionshipYearProfiles,
  cupContestIds: ReadonlySet<string>,
  squads: readonly RankedSquad[],
  contests: readonly YearCloseContest[],
): LeagueChampionshipYearStandingRecord[] {
  const counted = countedChampionshipFinishes(
    profiles,
    contests.flatMap((contest) => contest.finishes.map((finish) => ({ ...finish, contestId: contest.id }))),
    cupContestIds,
  );
  return rankChampionshipYear(squads, counted).map((row) => ({
    squadId: row.squadId,
    position: row.position,
    displayPosition: row.displayPosition,
    points: row.points,
    placeCounts: [...row.finishes],
    played: row.played,
  }));
}

/** One final contest as the closed year keeps it: its names as they stand, how it counted, its key and its squads. */
function contestRecordOf(profiles: ChampionshipYearProfiles, cupContestIds: ReadonlySet<string>, contest: YearCloseContest): ClosedYearContestRecord {
  const { template } = contest;
  const trophyKey = template === null ? null : trophyKeyOf({
    templateId: template.id,
    coverageMode: template.coverageMode,
    typeDefinition: contest.typeDefinition,
    slotDefinitions: contest.slotDefinitions,
  });
  const placed = new Set(contest.finishes.map((finish) => finish.squadId));
  const finishes: ClosedYearContestFinishRecord[] = [
    ...contest.finishes.map((finish) => ({
      squadId: finish.squadId,
      outcome: ClosedYearFinishOutcome.PLACED,
      place: finish.place,
      tiedCount: finish.tiedCount,
      points: pointsOf(profiles.points, finish),
    })),
    ...contest.enteredSquadIds
      .filter((squadId) => !placed.has(squadId))
      .map((squadId) => ({ squadId, outcome: ClosedYearFinishOutcome.ENTERED_NOT_PLACED })),
  ];
  return {
    contestId: contest.id,
    contestName: contest.name,
    contestType: contest.contestType,
    setupName: template?.name ?? null,
    trophyTemplateId: trophyKey?.templateId ?? null,
    trophySlotDefinitionIds: trophyKey?.slotDefinitionIds ?? [],
    sportLeagueId: contest.sportLeagueId,
    sportLeagueName: contest.sportLeagueName,
    sportLeagueSeasonId: contest.season.id,
    seasonName: contest.season.name,
    previousSeasonId: contest.previousSeasonId,
    eventName: contest.event?.name ?? null,
    eventWeekNumber: contest.event?.weekName?.weekNumber ?? null,
    soleSlotName: soleItem(contest.slotDefinitions)?.name ?? null,
    endedAt: contest.endedAt,
    settledAt: contest.settledAt,
    entryCount: contest.entryCount,
    // Every finish of a contest carries its ranked field; none means nobody placed.
    rankedEntryCount: contest.finishes.at(0)?.rankedEntryCount ?? 0,
    championshipCount: contestResultCountOf({
      typeDefinition: contest.typeDefinition,
      finishCount: contest.finishes.length,
      counted: countsInChampionship(profiles.championship, contest.id, cupContestIds),
    }),
    countedInCup: cupContestIds.has(contest.id),
    finishes,
  };
}
