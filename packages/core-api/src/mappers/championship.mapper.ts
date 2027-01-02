import type { z } from 'zod';
import type { ChampionshipCalendarResponse, CurrentChampionshipYearResponseSchema, ChampionshipDto, ChampionshipYearAdminDto, ChampionshipProfilesResponse, PointsProfileOptionDto, ChampionshipPlaceDto, ChampionshipSquadDto, ChampionshipStandingRowDto } from '@poolmaster/shared/dto';
import { testSlotName } from '@poolmaster/shared/display-strings';
import {
  CHAMPIONSHIP_MATRIX_PLACES,
  CUSTOM_POINTS_MAX,
  CUSTOM_POINTS_MAX_PLACES,
  POINTS_PREVIEW_ENTRY_COUNT,
  pointsProfilePreview,
  type PlatformPointsProfile,
  type Squad,
} from '@poolmaster/shared/domain';
import type { ChampionshipCalendarView } from '../modules/championship/calendar-service';
import type { ChampionshipYearAdminView } from '../modules/championship/year-admin-service';
import type { ChampionshipRankedView, ChampionshipStandingView, ChampionshipYearView } from '../modules/championship/championship-views';
import type { ChampionshipProfilesView } from '../modules/championship/service';

/** The championship's name: the year and the league's cup name, "2026 Derek's Pool Cup". */
export function championshipName(year: number, cupName: string): string {
  return `${year} ${cupName}`;
}

export function toChampionshipSquadDto(squad: Squad): ChampionshipSquadDto {
  return { squadId: squad.id, squadName: squad.name, squadIconKey: squad.iconKey };
}

export function toChampionshipPlaceDto(row: ChampionshipStandingView): ChampionshipPlaceDto {
  return {
    squadId: row.squad.id,
    squadName: row.squad.name,
    squadIconKey: row.squad.iconKey,
    squadStatus: row.squad.status,
    position: row.position,
    tied: row.tied,
    displayPosition: row.displayPosition,
    points: row.points,
    finishes: row.finishes,
    podiums: row.podiums,
    topTens: row.medals.topTens,
    played: row.played,
    movement: row.movement,
  };
}

function toChampionshipStandingRowDto(row: ChampionshipRankedView): ChampionshipStandingRowDto {
  return { ...toChampionshipPlaceDto(row), podiumPlace: row.podiumPlace, leadMargin: row.leadMargin };
}

export function toChampionshipDto(view: ChampionshipYearView): ChampionshipDto {
  return {
    leagueId: view.leagueId,
    year: view.year,
    cupName: view.cupName,
    name: championshipName(view.year, view.cupName),
    isOver: view.isOver,
    contestsCounted: view.contestsCounted,
    contestsToGo: view.contestsToGo,
    matrixPlaces: CHAMPIONSHIP_MATRIX_PLACES,
    standings: view.standings.map(toChampionshipStandingRowDto),
    tiles: view.tiles.map((tile) => ({
      tile: tile.tile,
      count: tile.count,
      squads: tile.squads.map(toChampionshipSquadDto),
    })),
  };
}

/** A global championship year for the root admin's Championship years page (#2666). */
export function toChampionshipYearAdminDto(view: ChampionshipYearAdminView): ChampionshipYearAdminDto {
  return {
    year: view.year,
    status: view.status,
    settlesAt: view.settlesAt?.toISOString() ?? null,
    settledAt: view.settledAt?.toISOString() ?? null,
    waitingOn: view.waitingOn.map((contest) => ({ contestId: contest.id, name: contest.name, status: contest.status, leagueId: contest.leagueId, leagueName: contest.leagueName })),
  };
}

export function toCurrentChampionshipYearResponse(currentYear: number | null): z.infer<typeof CurrentChampionshipYearResponseSchema> {
  return { currentYear };
}

export function toChampionshipCalendarResponse(calendar: ChampionshipCalendarView): ChampionshipCalendarResponse {
  return {
    currentYear: calendar.currentYear,
    years: calendar.years.map((year) => ({
      championshipYear: year.championshipYear,
      isClosed: year.isClosed,
      settlesAt: year.settlesAt?.toISOString() ?? null,
      closesAfter: year.closesAfter.map((slot) => ({
        sportLeagueId: slot.sportLeagueId,
        sportLeagueName: slot.sportLeagueName,
        key: slot.key,
        // A test slot adds its label to its name, as every slot DTO names it.
        name: slot.label === null ? slot.name : testSlotName(slot),
        slotKind: slot.slotKind,
        weekNumber: slot.weekNumber,
        startsAt: slot.startsAt?.toISOString() ?? null,
        endsAt: slot.endsAt?.toISOString() ?? null,
        lastDay: slot.lastDay,
      })),
      unfinishedContests: year.unfinishedContests.map((contest) => ({ contestId: contest.id, name: contest.name })),
    })),
  };
}

/** A platform points profile with its settings preview (#2035). */
function toPointsProfileOptionDto(profile: PlatformPointsProfile): PointsProfileOptionDto {
  return {
    id: profile.id,
    code: profile.code,
    kind: profile.kind,
    pointsAfterTable: profile.pointsAfterTable,
    places: profile.places.map((row) => ({ place: row.place, points: row.points })),
    preview: pointsProfilePreview(profile),
  };
}

/** What the championship settings pick from, with the bounds the custom points form reads (#2035). */
export function toChampionshipProfilesResponse(view: ChampionshipProfilesView): ChampionshipProfilesResponse {
  return {
    pointsProfiles: view.pointsProfiles.map(toPointsProfileOptionDto),
    currentPoints: view.currentPoints,
    championshipProfiles: view.championshipProfiles.map(({ profile, countedContestCount }) => ({
      id: profile.id,
      code: profile.code,
      counting: profile.counting,
      countedContestCount,
    })),
    finalContestCount: view.finalContestCount,
    previewEntryCount: POINTS_PREVIEW_ENTRY_COUNT,
    customPointsMaxPlaces: CUSTOM_POINTS_MAX_PLACES,
    customPointsMax: CUSTOM_POINTS_MAX,
  };
}
