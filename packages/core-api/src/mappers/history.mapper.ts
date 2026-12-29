import type { z } from 'zod';
import { TrophyKind, isHallOfLameRecord, scoreRankOf } from '@poolmaster/shared/domain';
import type { ContestFinishedYearsResponseSchema, ContestResultSummaryDto, FinishedContestDtoSchema, HistorySummaryDto, PerpetualTrophyDto, PerpetualTrophyPlateDto, RecordDto, RecordStandDto, RecurringSportLeagueDto, SquadAllTimeHistoryDto, SquadYearHistoryDto, SquadYearLineDto } from '@poolmaster/shared/dto';
import type { ContestResultView, FinishedContestView, HistorySummaryView, PerpetualPlateView, PerpetualTrophyView, RecordStandView, RecordView, RecurringSportLeagueView, SquadAllTimeHistoryView, SquadYearHistoryView, SquadYearView } from '../modules/history/history-views';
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

export function toSquadYearHistoryDto(view: SquadYearHistoryView): SquadYearHistoryDto {
  const championship = view.championship.place;
  return {
    squadId: view.squad.id,
    squadName: view.squad.name,
    year: view.year,
    isOver: view.isOver,
    championship: {
      lockedBy: view.championship.lockedBy,
      place: championship === null ? null : {
        name: championshipName(view.year, championship.cupName),
        isOver: championship.isOver,
        squadCount: squadCountShown(view, championship),
        pointsBehindLeader: championship.pointsBehindLeader,
        contestsCounted: championship.contestsCounted,
        contestsToGo: championship.contestsToGo,
        standing: toChampionshipStandingRowDto(championship.standing),
      },
    },
    cups: {
      lockedBy: view.cups.lockedBy,
      places: view.cups.places.map((cup) => ({
        cupId: cup.cup.id,
        sportLeagueId: cup.cup.sportLeagueId,
        name: cupName(cup.cup),
        status: cup.cup.status,
        contestsCounted: cup.contestsCounted,
        squadCount: squadCountShown(view, cup),
        standing: toCupPlaceDto(cup.standing),
      })),
    },
    contests: { areCounted: view.contests.areCounted, results: view.contests.results.map(toContestResultSummaryDto) },
  };
}

/** How many squads a place is out of: a closed year's, saved with it; a year still running shows its places alone (#4111). */
function squadCountShown(year: { isOver: boolean }, row: { squadCount: number }): number | null {
  return year.isOver ? row.squadCount : null;
}

export function toSquadAllTimeHistoryDto(view: SquadAllTimeHistoryView): SquadAllTimeHistoryDto {
  const { trophyCase, recurringContests, records, years } = view;
  return {
    squadId: view.squad.id,
    squadName: view.squad.name,
    trophyCase: {
      lockedBy: trophyCase.lockedBy,
      medals: trophyCase.medals,
      trophies: trophyCase.trophies.map((trophy) => (trophy.kind === TrophyKind.CHAMPIONSHIP
        ? { kind: trophy.kind, year: trophy.year, trophy: trophy.trophy, name: championshipName(trophy.year, trophy.cupName), cupId: null, sportLeagueId: null }
        : {
            kind: trophy.kind,
            year: trophy.year,
            trophy: trophy.trophy,
            name: cupName(trophy.cup),
            cupId: trophy.cup.id,
            sportLeagueId: trophy.cup.sportLeagueId,
          })),
      plates: trophyCase.plates.map(({ trophy, plate }) => ({ trophy: toPerpetualTrophySummaryDto(trophy), plate: toPerpetualPlateDto(plate) })),
    },
    recurringContests: { lockedBy: recurringContests.lockedBy, sportLeagues: recurringContests.sportLeagues.map(toRecurringSportLeagueDto) },
    records: {
      lockedBy: records.lockedBy,
      held: records.held.map((record) => ({
        type: record.type,
        value: record.value,
        holdings: record.holdings.map(({ year, contest }) => ({ year, contestName: contest?.name ?? null })),
      })),
    },
    years: { lockedBy: years.lockedBy, placed: years.placed.map(toSquadYearLineDto) },
  };
}

/** One year a squad placed in: its championship place, and each cup it placed in. */
function toSquadYearLineDto(view: SquadYearView): SquadYearLineDto {
  const { championship } = view;
  return {
    year: view.year,
    isOver: view.isOver,
    championship: championship === null || championship.standing.played === 0 ? null : {
      place: { position: championship.standing.position, tied: championship.standing.tied },
      squadCount: squadCountShown(view, championship),
    },
    cups: view.cups.filter((cup) => cup.standing.contestsCounted > 0).map((cup) => ({
      cupId: cup.cup.id,
      name: cupName(cup.cup),
      place: { position: cup.standing.position, tied: cup.standing.tied },
      trophy: cup.standing.trophy,
    })),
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

function toRecurringSportLeagueDto(view: RecurringSportLeagueView): RecurringSportLeagueDto {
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
