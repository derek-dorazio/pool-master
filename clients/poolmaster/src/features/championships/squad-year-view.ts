import { type CupTrophy, TrophyKind } from '@poolmaster/shared/domain';
import { displayString, enumLabel, type DisplayStringKey } from '@poolmaster/shared/display-strings';
import type { ChampionshipStandingRowDto, SquadChampionshipDto, SquadCupDto, SquadTrophyDto, SquadYearDto } from '@/lib/api';
import { historyYearTitle } from './championship-view';
import { formatCupPoints, formatCupPointsCount, formatPlace } from '@/features/shared/ui';

/** The squad's own counts, as the Championship tab's tiles count them for every squad. */
export const SQUAD_MEDAL_TILES: { key: string; label: () => string; count: (row: ChampionshipStandingRowDto) => number }[] = [
  { key: 'firsts', label: () => displayString('page.championships.tileFirsts'), count: (row) => row.finishes[0] },
  { key: 'seconds', label: () => displayString('page.championships.tileSeconds'), count: (row) => row.finishes[1] },
  { key: 'thirds', label: () => displayString('page.championships.tileThirds'), count: (row) => row.finishes[2] },
  { key: 'podiums', label: () => displayString('page.championships.tilePodiums'), count: (row) => row.podiums },
  { key: 'top-tens', label: () => displayString('page.championships.tileTopTens'), count: (row) => row.topTens },
  { key: 'played', label: () => displayString('page.championships.tilePlayed'), count: (row) => row.played },
];

/** The squad's championship line: its place of N and how far it is from 1st, or that nothing has counted. */
export function describeSquadChampionship(championship: SquadChampionshipDto, locale: string): string {
  if (championship.contestsCounted === 0) {
    return displayString('page.championships.squadNothingCounted');
  }
  const { standing } = championship;
  const place = displayString('page.championships.squadPlaceOf', { place: formatPlace(standing), n: championship.squadCount, points: formatCupPointsCount(standing.points, locale) });
  if (championship.pointsBehindLeader > 0) {
    return displayString('page.championships.squadBehind', { line: place, points: formatCupPoints(championship.pointsBehindLeader, locale) });
  }
  const isShared = standing.tied;
  if (championship.isOver) {
    return isShared ? displayString('page.championships.squadCoChampion', { line: place }) : displayString('page.championships.squadChampion', { line: place });
  }
  return isShared ? displayString('page.championships.squadSharesLead', { line: place }) : displayString('page.championships.squadLeads', { line: place });
}

/** A squad's cup line: its place of N and points, and its trophy once crowned. */
export function describeSquadCup(cup: SquadCupDto, locale: string): string {
  const line = displayString('page.championships.squadPlaceOf', { place: formatPlace(cup.standing), n: cup.squadCount, points: formatCupPointsCount(cup.standing.points, locale) });
  return cup.standing.trophy === null ? line : `${line} · ${enumLabel('CupTrophy', cup.standing.trophy)}`;
}

/** A trophy on the squad's shelf: "2025 NFL Cup · Champion". */
export function describeSquadTrophy(trophy: SquadTrophyDto): string {
  return `${trophy.name} · ${enumLabel('CupTrophy', trophy.trophy)}`;
}

/** Whether a trophy is a league championship's, for its icon and link. */
export function isChampionshipTrophy(trophy: SquadTrophyDto): boolean {
  return trophy.kind === TrophyKind.CHAMPIONSHIP;
}

/** The cups the squad placed in, of those the API shows: every active squad has a 0-point row, which the strip leaves out. */
function cupsPlacedOnShow(cups: SquadCupDto[]): SquadCupDto[] {
  return cups.filter((cup) => cup.standing.contestsCounted > 0);
}

/** The years the squad's All years strip lists: each one it placed in the championship or in a cup on show. */
export function squadYearsPlaced(years: SquadYearDto[]): SquadYearDto[] {
  return years.filter((year) => (year.championship?.standing.played ?? 0) > 0 || cupsPlacedOnShow(year.cups).length > 0);
}

/** A cup won with a trophy, as the year line says it: one sentence per trophy, so no label's case is changed (#1993). */
const CUP_TROPHY_LINE = {
  CHAMPION: 'word.cupTrophyLineCHAMPION',
  RUNNER_UP: 'word.cupTrophyLineRUNNER_UP',
  THIRD: 'word.cupTrophyLineTHIRD',
} as const satisfies Record<CupTrophy, DisplayStringKey>;

/** A year's line in the strip: its championship place, then each cup on show it placed in, with its trophy or place. */
export function describeSquadYearLine(year: SquadYearDto): { title: string; detail: string } {
  const parts = [
    ...(year.championship && year.championship.standing.played > 0
      ? [displayString('page.championships.squadYearChampionship', { place: formatPlace(year.championship.standing), n: year.championship.squadCount })]
      : []),
    ...cupsPlacedOnShow(year.cups).map((cup) => (cup.standing.trophy === null
      ? `${cup.name} ${formatPlace(cup.standing)}`
      : displayString(CUP_TROPHY_LINE[cup.standing.trophy], { cup: cup.name }))),
  ];
  return { title: historyYearTitle(year), detail: parts.join(' · ') };
}
