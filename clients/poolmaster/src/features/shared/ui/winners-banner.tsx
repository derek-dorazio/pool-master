import { PodiumPlace } from "@poolmaster/contract";
import { displayString, enumLabel } from "@poolmaster/contract/display-strings";
import type { ContestEntryStandingSummaryDto } from "@/lib/api";
import { useId } from "react";
import { useDisplayPreferences } from "./display-preferences";
import { FactValue, type Fact } from "./fact-kinds";
import { formatAndList, formatNumber, formatOrdinal } from "./format";
import { Text } from "./text";
import { TileFrame } from "./tile";
import { TrophyMark, type TrophyMetal } from "./trophy-mark";

/** Which board is final. It chooses the winner's word and nothing else: who holds a place is the API's to say. */
export type WinnersBannerKind = "championship" | "contest" | "cup";

/** One row of a final board, as the banner reads it: who it is and the podium place the API states on it, null for a row that holds none. */
export type WinnersRow = Pick<ContestEntryStandingSummaryDto, "id" | "name" | "podiumPlace"> & {
  /** The row's score as the board words it, such as "11 pts". */
  score: Extract<Fact, { kind: "text" }>;
};

/**
 * The rows, one of two ways, so a short list never passes for the whole of a tie. `rows` is every
 * row that holds a podium place, in the API's order; other rows may be among them. Where an answer
 * sends only the first of them, they are `firstRows`, and `placeCounts` says how many hold each place.
 */
type WinnersRows =
  | { rows: readonly WinnersRow[]; firstRows?: never; placeCounts?: never }
  | { rows?: never; firstRows: readonly WinnersRow[]; placeCounts: Readonly<Record<PodiumPlace, number>> };

/** The viewer's own rows on the board, best first, and how many rows the whole board has. */
export type WinnersYourFinish = {
  /** `position` is the row's finishing place, however low; null for a row the board never placed. */
  rows: readonly { position: number | null }[];
  entryCount: number;
};

type Place = { place: PodiumPlace; rows: WinnersRow[]; count: number };

/** The names a place lists before "and N more": a layout limit, as the standings below name everyone. */
const NAMES_SHOWN = 4;

const PLACES = [PodiumPlace.FIRST, PodiumPlace.SECOND, PodiumPlace.THIRD] as const;

const METALS: Readonly<Record<PodiumPlace, TrophyMetal>> = {
  [PodiumPlace.FIRST]: "gold",
  [PodiumPlace.SECOND]: "silver",
  [PodiumPlace.THIRD]: "bronze",
};

/**
 * Four equal parts on a computer: a box takes one, a tie alone beside the winners takes two, and
 * the gold area has the rest.
 */
function columnsFor(boxes: readonly Place[]): string {
  if (boxes.length === 0) {
    return "";
  }
  if (boxes.length > 1) {
    return "sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]";
  }
  return boxes.some((box) => box.count > 1) ? "sm:grid-cols-2" : "sm:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]";
}

function labelFor(kind: WinnersBannerKind, { count, place }: Place): string {
  const ordinal = enumLabel("PodiumPlace", place);
  if (count > 1) {
    return displayString("page.shared.winnersBannerTied", { place: ordinal });
  }
  if (place !== PodiumPlace.FIRST) {
    return ordinal;
  }
  return kind === "contest" ? displayString("page.shared.winnersBannerWinner") : displayString("page.shared.winnersBannerChampion");
}

/**
 * The winners of a final contest (#1768), championship or cup, above the standings: a gold-edged
 * card with the gold trophy, the winner and their score, 2nd and 3rd beside it in small boxes
 * with silver and bronze trophies, and, when the viewer entered, one blue line with their finish.
 *
 * - Props that matter: `kind` says which board it is; `rows` is the board's rows with the podium
 *   place the API states on each (`firstRows` with `placeCounts` where the answer sends only some);
 *   `yourFinish` is the viewer's own rows.
 * - What it does: groups the rows by place and words each one, "Winner" or "Champion", "2nd", "Tied
 *   for 3rd". A place nobody holds has no box, so a tie for 1st stands beside 3rd (#4409). With
 *   nobody in 1st it draws nothing. A tie lists its names a line each, four at most, then "and N more".
 * - Names wrap and every score has its own line, so neither is cut off at any width (#4308). 2nd and
 *   3rd are one height with the score at the bottom, so their scores line up when a name wraps.
 * - Don't: work a place out from a score or from the rows ahead, or leave rows out of `rows`.
 */
export function WinnersBanner({
  firstRows,
  kind,
  placeCounts,
  rows,
  testId,
  yourFinish = null,
}: WinnersRows & {
  kind: WinnersBannerKind;
  testId: string;
  /** The viewer's own rows, or null when they have none. */
  yourFinish?: WinnersYourFinish | null;
}) {
  const { locale } = useDisplayPreferences();
  const given = rows ?? firstRows;
  const [first, ...lower] = PLACES.map((place): Place => {
    const atPlace = given.filter((row) => row.podiumPlace === place);
    return { place, rows: atPlace, count: placeCounts?.[place] ?? atPlace.length };
  });
  if (first.rows.length === 0) {
    return null;
  }
  const boxes = lower.filter((place) => place.rows.length > 0);
  const finishes = (yourFinish?.rows ?? []).flatMap((row) => (row.position === null ? [] : [formatOrdinal(row.position)]));
  return (
    <TileFrame as="section" aria-label={displayString("page.shared.winnersBannerWinners")} className="space-y-3" data-testid={testId} edge="open">
      <div className={`grid grid-cols-1 gap-3 ${columnsFor(boxes)}`}>
        <WinnersPlace kind={kind} place={first} testId={`${testId}-winner`} />
        {boxes.map((box) => (
          <WinnersPlace key={box.place} kind={kind} place={box} testId={`${testId}-${METALS[box.place]}`} />
        ))}
      </div>
      {yourFinish && finishes.length > 0 ? (
        <p
          className="rounded-lg border border-[color:var(--status-info-border)] bg-[var(--status-info-surface)] px-3 py-2 text-sm font-semibold [color:var(--status-info-text)]"
          data-testid={`${testId}-yours`}
        >
          {displayString("page.shared.winnersBannerYouFinished", { places: formatAndList(finishes, locale), n: formatNumber(yourFinish.entryCount, locale) })}
        </p>
      ) : null}
    </TileFrame>
  );
}

/** One place: the gold area for 1st, a small box for 2nd and 3rd. Read as one group under its words. */
function WinnersPlace({ kind, place, testId }: { kind: WinnersBannerKind; place: Place; testId: string }) {
  const labelId = useId();
  const isFirst = place.place === PodiumPlace.FIRST;
  const metal = METALS[place.place];
  const [lead] = place.rows;
  // Rows that tie carry one score. If they ever differ, each name shows its own rather than one be chosen.
  const isOneScore = place.rows.every((row) => row.score.text === lead.score.text);
  const label = <Text id={labelId} variant="label">{labelFor(kind, place)}</Text>;
  const names = <Names isFirst={isFirst} isOneScore={isOneScore} place={place} testId={`${testId}-names`} />;
  const score = isOneScore ? (
    <Text as="p" data-testid={`${testId}-score`} tone="muted" variant="value"><FactValue fact={lead.score} /></Text>
  ) : null;
  if (isFirst) {
    return (
      <div aria-labelledby={labelId} className="flex items-center gap-3" data-testid={testId} role="group">
        <TrophyMark metal={metal} size="lg" />
        <div className="min-w-0">
          {label}
          {names}
          {score}
        </div>
      </div>
    );
  }
  return (
    <TileFrame aria-labelledby={labelId} className="flex gap-2" data-testid={testId} padding="sm" role="group" variant="subtle">
      <span className="shrink-0 self-center"><TrophyMark metal={metal} size="sm" /></span>
      <div className="flex min-w-0 flex-col">
        {label}
        {names}
        <div className="mt-auto">{score}</div>
      </div>
    </TileFrame>
  );
}

/** Everyone at a place, a line each with a gap between, so a name that wraps never runs into the next: the first few of a big tie and then how many more. */
function Names({ isFirst, isOneScore, place, testId }: { isFirst: boolean; isOneScore: boolean; place: Place; testId: string }) {
  const { locale } = useDisplayPreferences();
  const shown = place.rows.slice(0, NAMES_SHOWN);
  const more = place.count - shown.length;
  return (
    <div className="space-y-2 break-words" data-testid={testId}>
      {shown.map((row) => (
        <div key={row.id}>
          {isFirst ? <Text as="p" size="lg" variant="display">{row.name}</Text> : <Text as="p">{row.name}</Text>}
          {isOneScore ? null : <Text as="p" tone="muted" variant="value"><FactValue fact={row.score} /></Text>}
        </div>
      ))}
      {more > 0 ? <Text as="p" tone="muted">{displayString("page.shared.winnersBannerMore", { n: formatNumber(more, locale) })}</Text> : null}
    </div>
  );
}
