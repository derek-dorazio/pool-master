/**
 * What a league's year close writes (#3971): the closed year's own record, built once from the
 * in-season rows so that nothing reads them for that year again. Pure: every number comes from the
 * one computation that owns it (`countedChampionshipFinishes`, `tallyChampionship` and
 * `rankChampionshipTallies` for the standings, as the open year's page ranks them; `pointsOf` for
 * a finish's points; `countsInChampionship` and `contestResultCountOf` for how a contest counted;
 * `trophyKeyOf` for its recurring-contest key).
 * Don't use for: reading a closed year. Its pages read the rows this record became.
 */

import type { ClosedYearContestFinishRecord, ClosedYearContestRecord, LeagueChampionshipYearRecord, LeagueChampionshipYearStandingRecord, YearCloseContest, YearCloseSquad } from '@poolmaster/shared/db';
import {
  ClosedYearFinishOutcome,
  contestResultCountOf,
  countedChampionshipFinishes,
  countsInChampionship,
  isActiveSquad,
  pointsOf,
  rankChampionshipTallies,
  soleItem,
  tallyChampionship,
  trophyKeyOf,
  type ChampionshipYearProfiles,
} from '@poolmaster/shared/domain';

/** What the record is built from: the year as it stands at the close, under the league's profiles. */
export interface YearCloseInput {
  /** The profiles the league has at the close, which the close freezes. */
  profiles: ChampionshipYearProfiles;
  /** The league's contests one of its cups counts (`ChampionshipScoring.cupContestIds`). */
  cupContestIds: ReadonlySet<string>;
  /** The league's squads (`LeagueChampionshipYearRepository.readCloseSquads`). */
  squads: readonly YearCloseSquad[];
  /** The year's final contests (`LeagueChampionshipYearRepository.readCloseContests`). */
  contests: readonly YearCloseContest[];
}

/** The whole record of a closing year. */
export function yearCloseRecordOf({ profiles, cupContestIds, squads, contests }: YearCloseInput): LeagueChampionshipYearRecord {
  return {
    platformPointsProfileId: profiles.points.id,
    platformChampionshipProfileId: profiles.championship.id,
    standings: standingsOf(profiles, cupContestIds, squads, contests),
    contests: contests.map((contest) => contestRecordOf(profiles, cupContestIds, contest)),
  };
}

/**
 * The year's final standings: every active squad, and an inactive one that placed, ranked on the
 * finishes the year's profile counts, in the order their contests settled. Squads level on every
 * count share a place and are listed by name.
 */
function standingsOf(
  profiles: ChampionshipYearProfiles,
  cupContestIds: ReadonlySet<string>,
  squads: readonly YearCloseSquad[],
  contests: readonly YearCloseContest[],
): LeagueChampionshipYearStandingRecord[] {
  const counted = countedChampionshipFinishes(
    profiles,
    contests.flatMap((contest) => contest.finishes.map((finish) => ({ ...finish, contestId: contest.id }))),
    cupContestIds,
  );
  const placed = new Set(counted.map((finish) => finish.squadId));
  const ranked = squads
    .filter((squad) => isActiveSquad(squad) || placed.has(squad.id))
    .sort((left, right) => left.name.localeCompare(right.name));
  return rankChampionshipTallies(tallyChampionship(ranked.map((squad) => squad.id), counted)).map((row) => ({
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
    contestType: contest.contestType,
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
      contestType: contest.contestType,
      finishCount: contest.finishes.length,
      counted: countsInChampionship(profiles.championship, contest.id, cupContestIds),
    }),
    countedInCup: cupContestIds.has(contest.id),
    finishes,
  };
}
