import { useState } from 'react';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { GameResultDto } from '@/lib/api';
import {
  Button,
  DetailEditModal,
  formatDateTimeDisplay,
  QueryState,
  Text,
  useDisplayPreferences,
  type Fact,
} from '@/features/shared/ui';
import { extractErrorMessage } from '@/lib/errors';
import { type EventMatchGameRow, type EventMatchRow } from './event-match-rows';
import { useGameResultQuery } from './use-sport-event';

type GameSide = EventMatchGameRow['sides'][number];
type SideResult = GameResultDto['sideResults'][number];

/** "Duke 80 (4 shoot-out)": a side's score in a game, and its shoot-out where it had one. */
function describeScore(name: string, result: SideResult | undefined): string {
  const score = result == null || result.score === null ? 'no score' : String(result.score);
  return `${name} ${score}${result?.shootoutScore == null ? '' : ` (${String(result.shootoutScore)} shoot-out)`}`;
}

/** "Duke: Home, Period 1 20, Period 2 41": where a side plays the game and its score at each period's end. */
function describePlace({ name, homeAway }: GameSide, result: SideResult | undefined): string {
  const periods = (result?.periodScores ?? []).map((period) => `${enumLabel('PeriodKind', period.kind)} ${String(period.periodNumber)} ${String(period.score)}`);
  return [`${name}: ${enumLabel('HomeAway', homeAway)}`, ...periods].join(', ');
}

/** A game's status, shown at once, then its score read by its id, and under them where each side played and its periods. */
function GameScore({ eventId, game, testId }: { eventId: string; game: EventMatchGameRow; testId: string }) {
  const query = useGameResultQuery(eventId, game.id);
  return (
    <>
      {enumLabel('MatchStatus', game.status)}
      <QueryState error={extractErrorMessage(query.error, { fallback: 'We could not load the score right now.' })} loading="Loading the score..." query={query} size="plain" testId={testId}>
        {({ sideResults }) => {
          const resultOf = new Map(sideResults.map((result) => [result.sideNumber, result]));
          return (
            <>
              {game.sides.map((side) => ` · ${describeScore(side.name, resultOf.get(side.sideNumber))}`).join('')}
              <Text as="span" className="block" variant="meta">
                {game.sides.map((side) => describePlace(side, resultOf.get(side.sideNumber))).join(' · ')}
              </Text>
            </>
          );
        }}
      </QueryState>
    </>
  );
}

/** A series' game: its status, and a button that reads its score, so each click reads one game. */
function SeriesGameScore(props: { eventId: string; game: EventMatchGameRow; testId: string }) {
  const [opened, setOpened] = useState(false);
  if (opened) return <GameScore {...props} />;
  return (
    <>
      {enumLabel('MatchStatus', props.game.status)}{' '}
      <Button data-testid={`${props.testId}-show`} onClick={() => setOpened(true)} size="xs" variant="link">Show score</Button>
    </>
  );
}

/**
 * A match on the Event page's Matches grid (⤢, the Event page spec): its round, sides, start,
 * status, winner, each side and how it came out, and when it was settled, from the grid's own
 * read; and its game's score, read by the game's id when the dialog opens (#4177). A series shows
 * each game with a button that reads its score. Results come only from the feed
 * (#2074): nothing here enters or corrects one. A result changed after its slot settled is
 * corrected by Re-settle, from the finding it raises.
 */
export function EventMatchDialog({
  onClose,
  row,
}: {
  onClose: () => void;
  row: EventMatchRow;
}) {
  const preferences = useDisplayPreferences();
  const testId = 'root-admin-event-match-dialog';
  const eventId = row.match.sportEventId;
  const GameLine = row.games.length > 1 ? SeriesGameScore : GameScore;
  const facts: Fact[] = [
    { id: 'round', label: displayString('word.roundHeading'), value: row.roundName, testId: `${testId}-round` },
    {
      id: 'starts',
      label: 'Starts',
      value: formatDateTimeDisplay(row.scheduledDate, preferences, 'Not announced'),
      testId: `${testId}-starts`,
    },
    {
      id: 'status',
      label: 'Status',
      value: enumLabel('MatchStatus', row.status),
      testId: `${testId}-status`,
    },
    {
      id: 'winner',
      label: 'Winner',
      value: row.result ?? 'Not decided',
      testId: `${testId}-winner`,
    },
    ...row.sides.map((side) => ({
      id: `side-${String(side.sideNumber)}`,
      label: `Side ${String(side.sideNumber)}`,
      value: side.name,
      detail: enumLabel('MatchSideOutcome', side.outcome),
      testId: `${testId}-side-${String(side.sideNumber)}`,
    })),
    ...row.games.map((game) => ({
      id: `game-${String(game.gameNumber)}`,
      label: `Game ${String(game.gameNumber)}`,
      value: <GameLine eventId={eventId} game={game} testId={`${testId}-game-${String(game.gameNumber)}-score`} />,
      testId: `${testId}-game-${String(game.gameNumber)}`,
    })),
    {
      id: 'lastResult',
      label: 'Last result',
      value: formatDateTimeDisplay(row.completedAt, preferences, 'Not yet'),
      testId: `${testId}-last-result`,
    },
  ];

  return (
    <DetailEditModal
      facts={facts}
      factsTitle="Details"
      mode="view"
      onCancel={onClose}
      onOpenChange={(open) => (open ? undefined : onClose())}
      open
      testId={testId}
      title={row.pairingLabel}
    />
  );
}
