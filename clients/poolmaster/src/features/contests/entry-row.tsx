import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import type { ContestEntrySummaryDto } from '@/lib/api';
import { ExpandableRow, MineMarker, Text, Tile, type ActionData } from '@/features/shared/ui';
import { EntryDetailsPeek } from './entry-details-peek';

/** What an opened row shows, and who holds whether it is open. */
type Opens = { content: ReactNode; isOpen: boolean; onToggle: () => void };

/**
 * One entry of a contest as a bar, the same before the lock (`EntryList`) and after it
 * (`EntryRows`): its name with the (i) saying whose it is, Yours on the viewer's own, one muted
 * line under it, and at its end a figure or the entry's own actions. A row with something to show
 * opens in place; one without is the same bar and cannot be pressed. Private to those two lists.
 */
export function EntryRow({ actions, end, entry, isMine, lead, leagueCode, leagueId, line, mark, opens, testId }: {
  /** The entry's own actions, as `actionOf` data. */
  actions?: readonly ActionData[];
  /** The figure at the row's end, such as a total. */
  end?: ReactNode;
  entry: Pick<ContestEntrySummaryDto, 'id' | 'name' | 'squad'>;
  isMine: boolean;
  /** What stands before the name, such as the entry's place. */
  lead?: ReactNode;
  leagueCode: string;
  leagueId: string;
  /** The muted line under the name; none for null. */
  line: ReactNode;
  /** A badge after the name, such as whether its picks are in. */
  mark?: ReactNode;
  /** Left out for an entry with nothing to open. */
  opens?: Opens;
  /** The list's own test id, which each part's starts with. */
  testId: string;
}) {
  const row = {
    about: entry.name,
    actions,
    look: 'bar' as const,
    rowTestId: `${testId}-entry-bar-${entry.id}`,
    summary: (
      // One line on a phone too: the name side wraps within itself, the figure stays put.
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {lead}
          <span className="flex min-w-0 items-center">
            <Text size="inherit" weight="medium">{entry.name}</Text>
            <EntryDetailsPeek entryName={entry.name} leagueCode={leagueCode} leagueId={leagueId} squadId={entry.squad.id} testId={`${testId}-entry-peek-${entry.id}`} />
          </span>
          {isMine ? <MineMarker /> : null}
          {mark}
          {line === null ? null : <div className="basis-full"><Text as="p" data-testid={`${testId}-note-${entry.id}`} variant="caption">{line}</Text></div>}
        </span>
        {end === undefined ? null : <div className="flex-none text-right">{end}</div>}
      </div>
    ),
  };
  return (
    <Tile
      data-entry-id={entry.id}
      data-mine={isMine || undefined}
      data-testid={`${testId}-entry-${entry.id}`}
      emphasis={isMine ? 'mine' : 'none'}
      padding="none"
      variant="subtle"
    >
      {opens === undefined ? <ExpandableRow {...row} /> : (
        <ExpandableRow {...row} isOpen={opens.isOpen} label={displayString('page.contests.boardPicksFor', { name: entry.name })} onToggle={opens.onToggle} toggleTestId={`${testId}-entry-toggle-${entry.id}`}>
          {/* Mounted only while open, so a closed row reads nothing. */}
          {opens.isOpen ? opens.content : null}
        </ExpandableRow>
      )}
    </Tile>
  );
}
