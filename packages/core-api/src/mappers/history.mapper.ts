import type { z } from 'zod';
import { TrophyKind, isHallOfLameRecord, scoreRankOf } from '@poolmaster/shared/domain';
import type { ContestFinishedYearsResponseSchema, ContestResultSummaryDto, FinishedContestDtoSchema, HistorySummaryDto, PerpetualTrophyDto, PerpetualTrophyPlateDto, RecordDto, RecordStandDto, RecurringSportLeagueDto, SquadHistoryDto, SquadYearDto } from '@poolmaster/shared/dto';
import type { ContestResultView, FinishedContestView, HistorySummaryView, PerpetualPlateView, PerpetualTrophyView, RecordStandView, RecordView, RecurringSportLeagueView, SquadHistoryView, SquadYearView } from '../modules/history/history-views';
import { championshipName, toChampionshipSquadDto, toChampionshipStandingRowDto } from './championship.mapper';
import { cupName, toCupPlaceDto } from './cups.mapper';

export function toFinishedContestDto(view: FinishedContestView): z.infer<typeof FinishedContestDtoSchema> {
  return {
    id: view.id,
    contestId: view.contestId,
    name: view.name,
    sportLeagueName: view.sportLeagueName,
    contestType: view.contestType,
    completedAt: view.completedAt.toISOString(),
    rankedEntryCount: view.rankedEntryCount,
  };
}

export function toContestResultSummaryDto(view: ContestResultView): ContestResultSummaryDto {
  return {
    ...toFinishedContestDto(view),
    count: view.count,
    winners: view.winners.map(toChampionshipSquadDto),
    squadFinish: view.squadFinish === null ? null : {
      place: view.squadFinish.place,
      tied: view.squadFinish.tied,
      displayPlace: scoreRankOf(view.squadFinish.place, view.squadFinish.tied).displayPosition,
      points: view.squadFinish.points,
    },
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
        cupId: cup.cup.id,
        sportLeagueId: cup.cup.sportLeagueId,
        name: cupName(cup.cup),
        status: cup.cup.status,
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
      cupId: cup.cup.id,
      sportLeagueId: cup.cup.sportLeagueId,
      name: cupName(cup.cup),
      status: cup.cup.status,
      contestsCounted: cup.contestsCounted,
      squadCount: cup.squadCount,
      standing: toCupPlaceDto(cup.standing),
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
          cupId: trophy.cup.id,
          sportLeagueId: trophy.cup.sportLeagueId,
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
      contestId: holder.contest?.contestId ?? null,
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
    sportLeagueName: view.sportLeagueName,
    contestType: view.contestType,
  };
}

function toPerpetualPlateDto(plate: PerpetualPlateView): PerpetualTrophyPlateDto {
  return {
    seasonId: plate.seasonId,
    seasonName: plate.seasonName,
    year: plate.year,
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
        finishes: season.finishes.map(({ id, contestId, place, tied, rankedEntryCount }) => ({ id, contestId, place, tied, rankedEntryCount })),
      })),
    })),
  };
}

/** The years a league has finished contests in, newest first. */
export function toContestFinishedYearsResponse(years: readonly number[]): z.infer<typeof ContestFinishedYearsResponseSchema> {
  return { years: [...years] };
}
