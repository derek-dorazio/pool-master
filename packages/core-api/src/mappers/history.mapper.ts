import { TrophyKind, isHallOfLameRecord, scoreRankOf } from '@poolmaster/shared/domain';
import type { ContestResultSummaryDto, HistorySummaryDto, PerpetualTrophyDto, PerpetualTrophyPlateDto, RecordDto, RecordStandDto, RecurringSportLeagueDto, SquadHistoryDto, SquadYearDto } from '@poolmaster/shared/dto';
import type { ContestResultView, HistorySummaryView, PerpetualPlateView, PerpetualTrophyView, RecordStandView, RecordView, RecurringSportLeagueView, SquadHistoryView, SquadYearView } from '../modules/history/service';
import { championshipName, toChampionshipSquadDto, toChampionshipStandingRowDto } from './championship.mapper';
import { cupName, toCupStandingRowDto } from './cups.mapper';

export function toContestResultSummaryDto(view: ContestResultView): ContestResultSummaryDto {
  return {
    contestId: view.contestId,
    name: view.name,
    sportLeagueName: view.sportLeagueName,
    contestType: view.contestType,
    completedAt: view.completedAt.toISOString(),
    rankedEntryCount: view.rankedEntryCount,
    count: view.count,
    winners: view.winners.map(toChampionshipSquadDto),
    squadFinish: view.squadFinish === null ? null : {
      place: view.squadFinish.place,
      tied: view.squadFinish.tied,
      displayPlace: scoreRankOf(view.squadFinish.place, view.squadFinish.tied).displayPosition,
      points: view.squadFinish.points,
    },
    squadEntered: view.squadEntered,
  };
}

export function toHistorySummaryDto(view: HistorySummaryView): HistorySummaryDto {
  return {
    tiles: view.tiles.map((tile) => ({ tile: tile.tile, count: tile.count, squads: tile.squads.map(toChampionshipSquadDto) })),
    years: view.years.map((year) => ({
      year: year.year,
      isOver: year.isOver,
      champions: year.champions.map(toChampionshipSquadDto),
      cups: year.cups.map((cup) => ({
        cupId: cup.view.cup.id,
        sportLeagueId: cup.view.cup.sportLeagueId,
        name: cupName(cup.view),
        status: cup.view.cup.status,
        contestsCounted: cup.contestsCounted,
        winners: cup.winners.map(toChampionshipSquadDto),
      })),
    })),
  };
}

export function toSquadYearDto(view: SquadYearView): SquadYearDto {
  const { championship } = view;
  return {
    squadId: view.squad.id,
    year: view.year,
    isOver: view.isOver,
    championship: championship === null ? null : {
      name: championshipName(view.year, championship.cupName),
      isOver: championship.isOver,
      squadCount: championship.squadCount,
      pointsBehindLeader: championship.pointsBehindLeader,
      contestsCounted: championship.contestsCounted,
      contestsToGo: championship.contestsToGo,
      standing: toChampionshipStandingRowDto(championship.standing),
    },
    cups: view.cups.map((cup) => ({
      cupId: cup.view.cup.id,
      sportLeagueId: cup.view.cup.sportLeagueId,
      name: cupName(cup.view),
      status: cup.view.cup.status,
      contestsCounted: cup.contestsCounted,
      squadCount: cup.view.standings.length,
      standing: toCupStandingRowDto(cup.standing),
    })),
  };
}

export function toSquadHistoryDto(view: SquadHistoryView): SquadHistoryDto {
  return {
    squadId: view.squad.id,
    medals: view.medals,
    trophies: view.trophies.map((trophy) => (trophy.kind === TrophyKind.CHAMPIONSHIP
      ? { kind: trophy.kind, year: trophy.year, trophy: trophy.trophy, name: championshipName(trophy.year, trophy.cupName), cupId: null, sportLeagueId: null }
      : {
          kind: trophy.kind,
          year: trophy.year,
          trophy: trophy.trophy,
          name: cupName(trophy.cup),
          cupId: trophy.cup.cup.id,
          sportLeagueId: trophy.cup.cup.sportLeagueId,
        })),
    years: view.years.map(toSquadYearDto),
    plates: view.plates.map(({ trophy, plate }) => ({ trophy: toPerpetualTrophySummaryDto(trophy), plate: toPerpetualPlateDto(plate) })),
  };
}

export function toRecordDto(view: RecordView): RecordDto {
  return { type: view.type, isHallOfLame: isHallOfLameRecord(view.type), best: toRecordStandDto(view.best), nextBest: view.nextBest === null ? null : toRecordStandDto(view.nextBest) };
}

function toRecordStandDto(view: RecordStandView): RecordStandDto {
  return {
    value: view.value,
    holders: view.holders.map((holder) => ({
      squad: toChampionshipSquadDto(holder.squad),
      year: holder.year,
      contestId: holder.contest?.id ?? null,
      contestName: holder.contest?.name ?? null,
    })),
  };
}

export function toPerpetualTrophyDto(view: PerpetualTrophyView): PerpetualTrophyDto {
  return { ...toPerpetualTrophySummaryDto(view), plates: view.plates.map(toPerpetualPlateDto) };
}

function toPerpetualTrophySummaryDto(view: Omit<PerpetualTrophyView, 'plates'>): Omit<PerpetualTrophyDto, 'plates'> {
  return {
    templateId: view.templateId,
    slotDefinitionIds: [...view.slotDefinitionIds],
    name: view.name,
    templateName: view.templateName,
    sportLeagueName: view.sportLeagueName,
    contestType: view.contestType,
  };
}

function toPerpetualPlateDto(plate: PerpetualPlateView): PerpetualTrophyPlateDto {
  return {
    seasonId: plate.seasonId,
    seasonName: plate.seasonName,
    year: plate.year,
    contestIds: [...plate.contestIds],
    winners: plate.winners.map(toChampionshipSquadDto),
  };
}

export function toRecurringSportLeagueDto(view: RecurringSportLeagueView): RecurringSportLeagueDto {
  return {
    sportLeagueId: view.sportLeagueId,
    sportLeagueName: view.sportLeagueName,
    recurringContests: view.recurringContests.map((contest) => ({
      templateId: contest.templateId,
      slotDefinitionIds: [...contest.slotDefinitionIds],
      name: contest.name,
      contestType: contest.contestType,
      seasons: contest.seasons.map((season) => ({
        seasonId: season.seasonId,
        seasonName: season.seasonName,
        year: season.year,
        finishes: season.finishes.map(({ contestId, place, tied, rankedEntryCount }) => ({ contestId, place, tied, rankedEntryCount })),
      })),
    })),
  };
}
