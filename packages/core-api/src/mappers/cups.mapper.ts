import { cupWords } from '@poolmaster/shared/display-strings';
import { scoreRankOf } from '@poolmaster/shared/domain';
import type { CupDto, CupProjectionDto, CupSquadPointsDto, CupStandingRowDto } from '@poolmaster/shared/dto';
import type { CupProjectionView, CupSquadPointsView, CupStandingView, CupView } from '../modules/cups/service';

/** The cup's full name in the source language: its Season, its sports league and its definition's name, "2026 PGA TOUR Season Cup". */
export function cupName({ cup, definition, sportLeagueName }: Pick<CupView, 'cup' | 'definition' | 'sportLeagueName'>): string {
  return `${String(cup.championshipYear)} ${sportLeagueName} ${cupWords(definition).name}`;
}

export function toCupStandingRowDto(row: CupStandingView): CupStandingRowDto {
  return {
    squadId: row.squad.id,
    squadName: row.squad.name,
    squadIconKey: row.squad.iconKey,
    squadIsActive: row.squad.isActive,
    position: row.position,
    tied: row.tied,
    displayPosition: row.displayPosition,
    points: row.points,
    wins: row.wins,
    podiums: row.podiums,
    contestsCounted: row.contestsCounted,
    movement: row.movement,
    pointsAfter: row.pointsAfter,
    trophy: row.trophy,
  };
}

export function toCupDto(view: CupView): CupDto {
  return {
    id: view.cup.id,
    leagueId: view.cup.leagueId,
    championshipYear: view.cup.championshipYear,
    sportLeagueId: view.cup.sportLeagueId,
    sportLeagueName: view.sportLeagueName,
    cupDefinitionId: view.cup.cupDefinitionId,
    nameKind: view.definition.nameKind,
    properName: view.definition.properName,
    name: cupName(view),
    status: view.cup.status,
    crownedAt: view.cup.crownedAt?.toISOString() ?? null,
    isShown: view.isShown,
    isOver: view.isOver,
    expectedCrowningAt: view.expectedCrowning?.at.toISOString() ?? null,
    expectedCrowningEvent: view.expectedCrowning?.event == null ? null : { name: view.expectedCrowning.event.name, weekName: view.expectedCrowning.event.weekName },
    isRecentlyCrowned: view.isRecentlyCrowned,
    standings: view.standings.map(toCupStandingRowDto),
    contests: view.contests.map((row) => ({
      contestId: row.contest.id,
      name: row.contest.name,
      status: row.contest.status,
      contestType: row.contest.contestType,
      count: row.count,
      firstEventStartsAt: row.contest.firstEventStartsAt.toISOString(),
      completedAt: row.contest.completedAt?.toISOString() ?? null,
      winners: row.winners.map((squad) => ({ squadId: squad.id, squadName: squad.name })),
    })),
  };
}

export function toCupSquadPointsDto(view: CupSquadPointsView): CupSquadPointsDto {
  return {
    cupId: view.cup.id,
    cupName: cupName(view),
    squadId: view.squad.id,
    squadName: view.squad.name,
    points: view.points,
    contests: view.contests.map((row) => ({
      contestId: row.contest.id,
      name: row.contest.name,
      completedAt: row.contest.completedAt?.toISOString() ?? null,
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
    contests: view.contests.map((contest) => ({ contestId: contest.id, name: contest.name })),
    standings: view.standings.map((row) => ({
      squadId: row.squad.id,
      position: row.position,
      tied: row.tied,
      displayPosition: row.displayPosition,
      points: row.points,
      gained: row.gained,
      movement: row.movement,
    })),
  };
}
