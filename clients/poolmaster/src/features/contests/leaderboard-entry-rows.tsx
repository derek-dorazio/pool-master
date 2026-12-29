import type { ReactNode } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import type { ContestDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import { EmptyState, ExpandableRow, Input, LinkButton, Text, Tile, cn, rowCountText, useDisplayPreferences } from '@/features/shared/ui';
import type { ContestCoveredSlot } from './contest-events';
import { EntryDetailsPeek } from './entry-details-peek';
import { isMySquadsEntry, toBoardRow } from './leaderboard-columns';
import { LeaderboardSection } from './leaderboard-kit';
import { MineMarker } from './mine-marker';
import { MyEntriesToggle } from './my-entries-toggle';
import { OpenedLeaderboardRow } from './opened-leaderboard-row';
import { useLandOnEntry, useLinkedEntry } from './use-linked-entry';
import { useMyEntriesFilter } from './use-my-entries-filter';
import { useOpenEntryRows } from './use-open-entry-rows';

/** An unscored total or place. */
const NO_SCORE = '—';

function EntryBlock({
  contest,
  entry,
  isMine,
  isOpen,
  leagueCode,
  note,
  onToggle,
  slot,
  totalCaption,
}: {
  contest: ContestDetailDto;
  entry: ContestEntryStandingSummaryDto;
  isMine: boolean;
  isOpen: boolean;
  leagueCode: string;
  note: ReactNode;
  onToggle: () => void;
  /** The covered slot whose picks an opened row shows. */
  slot: ContestCoveredSlot | undefined;
  totalCaption: string | undefined;
}) {
  return (
    <Tile
      className={cn('overflow-clip', isMine ? 'border-primary/40' : undefined)}
      data-entry-id={entry.id}
      data-mine={isMine || undefined}
      data-testid={`contest-leaderboard-entry-${entry.id}`}
      padding="none"
      variant="subtle"
    >
      {/* #389: the grey entry bar opens and closes its own participant rows; the entry's (i) (#1564) sits above it. */}
      <ExpandableRow
        isOpen={isOpen}
        label={displayString('page.contests.boardPicksFor', { name: entry.name })}
        look="bar"
        rowTestId={`contest-leaderboard-entry-bar-${entry.id}`}
        onToggle={onToggle}
        summary={
          // One line on a phone too: the name side wraps within itself, the total stays put.
          <div className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <Text data-testid={`contest-leaderboard-position-${entry.id}`} tone="muted" weight="semibold">{entry.displayPosition ?? NO_SCORE}</Text>
              <span className="flex items-center">
                <Text size="inherit" weight="medium">{entry.name}</Text>
                <EntryDetailsPeek
                  className="-my-2"
                  entryName={entry.name}
                  leagueCode={leagueCode}
                  leagueId={contest.leagueId}
                  squadId={entry.squad.id}
                  testId={`contest-leaderboard-entry-peek-${entry.id}`}
                />
              </span>
              {isMine ? <MineMarker /> : null}
              {note === null ? null : <Text className="basis-full" data-testid={`contest-leaderboard-note-${entry.id}`} tone="muted" variant="caption">{note}</Text>}
            </span>
            <Text as="span" className="flex-none text-right" size="inherit">
              <span className="score-total" data-testid={`contest-leaderboard-total-${entry.id}`}>{entry.totalText ?? NO_SCORE}</span>
              {totalCaption === undefined ? null : <Text as="span" className="block" tone="muted" variant="caption">{totalCaption}</Text>}
            </Text>
          </div>
        }
        toggleTestId={`contest-leaderboard-entry-toggle-${entry.id}`}
      >
        {/* Mounted only while open, so a closed row reads nothing. */}
        {isOpen ? (
          <>
            {slot ? <OpenedLeaderboardRow contest={contest} entryId={entry.id} isMine={isMine} slot={slot} /> : null}
            <div className="px-4 py-2">
              <LinkButton
                aria-label={displayString('page.contests.boardOpenEntryPageFor', { entry: entry.name })}
                data-testid={`contest-leaderboard-entry-page-${entry.id}`}
                size="xs"
                to={buildLeagueContestEntryPath(leagueCode, contest.id, entry.id)}
                variant="subtle"
              >
                {displayString('page.contests.boardOpenEntryPage')}
              </LinkButton>
            </div>
          </>
        ) : null}
      </ExpandableRow>
    </Tile>
  );
}

/**
 * The Standings of a board whose entries open in place (#4097): a lineup's, a pick'em's or a survivor's. A row
 * is an entry's place and total, with a line of its own where the board gives it one (`note`), and
 * every row starts closed, the viewer's own too: opening one reads that entry's picks in the slot
 * shown, and no closed row reads anything. An opened row ends in a link to the entry's own page
 * (#4105). The search and My entries are the API's to answer, each
 * entry at its real place (#3173).
 */
export function LeaderboardEntryRows({ contest, emptyMessage, entries, leagueCode, mySquadId, note = () => null, onSearch, search, shownEntries, slot, totalCaption }: {
  contest: ContestDetailDto;
  emptyMessage: string;
  /** The whole board: whether there is anything to search, and any of the viewer's to narrow to. */
  entries: readonly ContestEntryStandingSummaryDto[];
  leagueCode: string;
  mySquadId: string | null;
  /** What a row says under the entry's name. */
  note?: (entry: ContestEntryStandingSummaryDto) => ReactNode;
  onSearch: (search: string) => void;
  search: string;
  /** The rows the search and My entries keep. */
  shownEntries: readonly ContestEntryStandingSummaryDto[];
  /** The covered slot whose picks an opened row shows. */
  slot: ContestCoveredSlot | undefined;
  /** What the totals count, under each, where the figure alone does not say. */
  totalCaption?: string;
}) {
  const { locale } = useDisplayPreferences();
  const myEntriesFilter = useMyEntriesFilter();
  const openRows = useOpenEntryRows([]);
  // #1762 — an entry a link names (`?entry=`) opens and scrolls into view.
  const linkedEntry = useLinkedEntry();
  const landOn = useLandOnEntry();
  const linkedRow = shownEntries.find((entry) => entry.id === linkedEntry.entryId);
  landOn(linkedRow?.id ?? null, () => {
    if (linkedRow) openRows.open(linkedRow.id);
  });
  const isMine = (entry: ContestEntryStandingSummaryDto) => isMySquadsEntry(mySquadId)(toBoardRow(entry));

  return (
    <LeaderboardSection>
      {entries.length > 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <Input
            aria-label={displayString('page.contests.boardFindEntry')}
            className="max-w-xs"
            data-testid="contest-leaderboard-search"
            onChange={(event) => onSearch(event.target.value)}
            placeholder={displayString('page.contests.boardFindEntry')}
            type="search"
            value={search}
          />
          {/* #1750 — the switch is offered when the whole board holds one of the viewer's entries. */}
          {entries.some(isMine) ? <MyEntriesToggle checked={myEntriesFilter.isOn} onCheckedChange={myEntriesFilter.setOn} /> : null}
        </div>
      ) : null}
      {entries.length > 0 ? (
        <Text as="p" data-testid="contest-leaderboard-entries-row-count" tone="muted">
          {rowCountText({ locale, noun: 'page.shared.gridRowEntry', shown: shownEntries.length, total: entries.length })}
        </Text>
      ) : null}
      <div className="space-y-3" data-testid="contest-leaderboard-entries">
        {entries.length === 0 ? (
          <EmptyState body={emptyMessage} />
        ) : shownEntries.length === 0 ? (
          <EmptyState body={displayString('page.contests.boardNoMatch')} testId="contest-leaderboard-no-match" />
        ) : (
          shownEntries.map((entry) => (
            <EntryBlock
              contest={contest}
              entry={entry}
              isMine={isMine(entry)}
              isOpen={openRows.isOpen(entry.id)}
              key={entry.id}
              leagueCode={leagueCode}
              note={note(entry)}
              onToggle={() => {
                // Closing the linked entry drops it from the address, so a reload doesn't open it again.
                if (entry.id === linkedEntry.entryId && openRows.isOpen(entry.id)) {
                  linkedEntry.clear();
                }
                openRows.toggle(entry.id);
              }}
              slot={slot}
              totalCaption={totalCaption}
            />
          ))
        )}
      </div>
    </LeaderboardSection>
  );
}
