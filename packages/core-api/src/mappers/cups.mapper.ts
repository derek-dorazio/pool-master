import { cupWords } from '@poolmaster/shared/display-strings';
import { scoreRankOf } from '@poolmaster/shared/domain';
import type { CupDto, CupProjectionDto, CupSquadPointsDto, CupPlaceDto, CupStandingRowDto } from '@poolmaster/shared/dto';
import type { CupIdentityView, CupPlaceView, CupProjectionView, CupSquadPointsView, CupStandingView, SeasonCupView } from '../modules/cups/cup-views';

/** The cup's full name in the source language: its Season, its sports league and its own name, "2026 PGA TOUR Season Cup". */
export function cupName(cup: Pick<CupIdentityView, 'championshipYear' | 'sportLeagueName' | 'nameKind' | 'properName'>): string {
  return `${String(cup.championshipYear)} ${cup.sportLeagueName} ${cupWords(cup).name}`;
}

export function toCupPlaceDto(row: CupPlaceView): CupPlaceDto {
  return {
    squadId: row.squad.id,
    squadName: row.squad.name,
    squadIconKey: row.squad.iconKey,
    squadStatus: row.squad.status,
    position: row.position,
    tied: row.tied,
    displayPosition: row.displayPosition,
    points: row.points,
    wins: row.wins,
    podiums: row.podiums,
    contestsCounted: row.contestsCounted,
    movement: row.movement,
    trophy: row.trophy,
  };
}

function toCupStandingRowDto(row: CupStandingView): CupStandingRowDto {
  return { ...toCupPlaceDto(row), podiumPlace: row.podiumPlace, leadMargin: row.leadMargin, pointsAfter: row.pointsAfter };
}

export function toCupDto(view: SeasonCupView): CupDto {
  return {
    id: view.cup.id,
    leagueId: view.leagueId,
    championshipYear: view.cup.championshipYear,
    sportLeagueId: view.cup.sportLeagueId,
    sportLeagueName: view.cup.sportLeagueName,
    nameKind: view.cup.nameKind,
    properName: view.cup.properName,
    name: cupName(view.cup),
    status: view.cup.status,
    crownedAt: view.crownedAt?.toISOString() ?? null,
    isShown: view.isShown,
    isOver: view.isOver,
    expectedCrowningAt: view.expectedCrowning?.at.toISOString() ?? null,
    expectedCrowningDay: view.expectedCrowning?.lastDay ?? null,
    expectedCrowningEvent: view.expectedCrowning?.event == null ? null : { name: view.expectedCrowning.event.name, weekName: view.expectedCrowning.event.weekName },
    isRecentlyCrowned: view.isRecentlyCrowned,
    isProjectionOffered: view.isProjectionOffered,
    standings: view.standings.map(toCupStandingRowDto),
    contests: view.contests.map((row) => ({
      id: row.id,
      contestId: row.contestId,
      name: row.name,
      contestType: row.contestType,
      count: row.count,
      firstEventStartsAt: row.firstEventStartsAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
      winners: row.winners.map((squad) => ({ squadId: squad.id, squadName: squad.name })),
    })),
    nextContestToCount: view.nextContestToCount === null ? null : {
      id: view.nextContestToCount.id,
      name: view.nextContestToCount.name,
      count: view.nextContestToCount.count,
      firstEventStartsAt: view.nextContestToCount.firstEventStartsAt.toISOString(),
    },
    isSportLeagueDefault: view.isSportLeagueDefault,
  };
}

export function toCupSquadPointsDto(view: CupSquadPointsView): CupSquadPointsDto {
  return {
    cupId: view.cup.id,
    cupName: cupName(view.cup),
    squadId: view.squad.id,
    squadName: view.squad.name,
    points: view.points,
    contests: view.contests.map((row) => ({
      id: row.id,
      contestId: row.contestId,
      name: row.name,
      completedAt: row.completedAt?.toISOString() ?? null,
      place: row.finish?.place ?? null,
      displayPlace: row.finish === null ? null : scoreRankOf(row.finish.place, row.finish.tiedCount > 1).displayPosition,
      rankedEntryCount: row.finish?.rankedEntryCount ?? 0,
      points: row.points,
    })),
  };
}

export function toCupProjectionDto(view: CupProjectionView): CupProjectionDto {
  return {
    cupId: view.cup.id,
    asOf: view.asOf.toISOString(),
    contests: view.contests.map((contest) => ({ contestId: contest.id, name: contest.name })),
    standings: view.standings.map((row) => ({
      squadId: row.squad.id,
      position: row.position,
      tied: row.tied,
      displayPosition: row.displayPosition,
      points: row.points,
      movement: row.movement,
    })),
  };
}
