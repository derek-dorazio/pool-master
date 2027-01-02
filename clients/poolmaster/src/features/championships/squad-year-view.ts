import { type CupTrophy, TrophyKind } from '@poolmaster/contract';
import { displayString, enumLabel, type DisplayStringKey } from '@poolmaster/contract/display-strings';
import type { ChampionshipPlaceDto, SquadChampionshipDto, SquadCupDto, SquadYearLineDto } from '@/lib/api';
import { historyYearTitle } from './championship-view';
import { formatCupPoints, formatCupPointsCount, formatPlace } from '@/features/shared/ui';

/** The squad's own counts, as the Championship tab's tiles count them for every squad. */
export const SQUAD_MEDAL_TILES: { key: string; label: () => string; count: (row: ChampionshipPlaceDto) => number }[] = [
  { key: 'firsts', label: () => displayString('page.championships.tileFirsts'), count: (row) => row.finishes[0] },
  { key: 'seconds', label: () => displayString('page.championships.tileSeconds'), count: (row) => row.finishes[1] },
  { key: 'thirds', label: () => displayString('page.championships.tileThirds'), count: (row) => row.finishes[2] },
  { key: 'podiums', label: () => displayString('page.championships.tilePodiums'), count: (row) => row.podiums },
  { key: 'top-tens', label: () => displayString('page.championships.tileTopTens'), count: (row) => row.topTens },
  { key: 'played', label: () => displayString('page.championships.tilePlayed'), count: (row) => row.played },
];

/** A place, "3rd of 14" where the API says how many teams it is out of (a closed year), "3rd" while the year is open. */
function placeOutOf(place: { position: number; tied: boolean }, squadCount: number | null): string {
  return squadCount === null ? formatPlace(place) : displayString('page.championships.placeOf', { place: formatPlace(place), n: squadCount });
}

/** The squad's championship line: its place and how far it is from 1st, or that nothing has counted. */
export function describeSquadChampionship(championship: SquadChampionshipDto, locale: string): string {
  if (championship.contestsCounted === 0) {
    return displayString('page.championships.squadNothingCounted');
  }
  const { standing } = championship;
  const place = displayString('page.championships.squadPlacePoints', { place: placeOutOf(standing, championship.squadCount), points: formatCupPointsCount(standing.points, locale) });
  if (championship.pointsBehindLeader > 0) {
    return displayString('page.championships.squadBehind', { line: place, points: formatCupPoints(championship.pointsBehindLeader, locale) });
  }
  const isShared = standing.tied;
  if (championship.isOver) {
    return isShared ? displayString('page.championships.squadCoChampion', { line: place }) : displayString('page.championships.squadChampion', { line: place });
  }
  return isShared ? displayString('page.championships.squadSharesLead', { line: place }) : displayString('page.championships.squadLeads', { line: place });
}

/** A squad's cup line: its place and points, and its trophy once crowned. */
export function describeSquadCup(cup: SquadCupDto, locale: string): string {
  const line = displayString('page.championships.squadPlacePoints', { place: placeOutOf(cup.standing, cup.squadCount), points: formatCupPointsCount(cup.standing.points, locale) });
  return cup.standing.trophy === null ? line : `${line} · ${enumLabel('CupTrophy', cup.standing.trophy)}`;
}

/** A trophy's icon tone: a league championship's stands out from a cup's. */
export const TROPHY_TONE: Readonly<Record<TrophyKind, 'muted' | 'primary'>> = {
  [TrophyKind.CHAMPIONSHIP]: 'primary',
  [TrophyKind.CUP]: 'muted',
};

/** The place the address narrows a team's year to (`?place=`), only one its finish matrix row has; else null. */
export function parseTeamPlace(search: URLSearchParams, championship: SquadChampionshipDto | null): number | null {
  const place = Number(search.get('place'));
  // The API sends one count per place of the finish matrix.
  return Number.isInteger(place) && place >= 1 && place <= (championship?.standing.finishes.length ?? 0) ? place : null;
}

/** A cup won with a trophy, as the year line says it: one sentence per trophy, so no label's case is changed (#1993). */
const CUP_TROPHY_LINE = {
  CHAMPION: 'word.cupTrophyLineCHAMPION',
  RUNNER_UP: 'word.cupTrophyLineRUNNER_UP',
  THIRD: 'word.cupTrophyLineTHIRD',
} as const satisfies Record<CupTrophy, DisplayStringKey>;

/** A year's line on a team's All time page: its championship place, then each cup it placed in, with its trophy or place. */
export function describeSquadYearLine(year: SquadYearLineDto): { title: string; detail: string } {
  const parts = [
    ...(year.championship === null
      ? []
      : [displayString('page.championships.squadYearChampionship', { place: placeOutOf(year.championship.place, year.championship.squadCount) })]),
    ...year.cups.map((cup) => (cup.trophy === null
      ? `${cup.name} ${formatPlace(cup.place)}`
      : displayString(CUP_TROPHY_LINE[cup.trophy], { cup: cup.name }))),
  ];
  return { title: historyYearTitle(year), detail: parts.join(' · ') };
}
