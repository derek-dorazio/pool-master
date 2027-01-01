import type { ReactNode } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import type { ContestDetailDto, ContestEntryStandingSummaryDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import { EmptyState, ErrorState, ExpandableRow, Input, LinkButton, LoadingState, MineMarker, SectionCard, Text, Tile, rowCountText, useDisplayPreferences } from '@/features/shared/ui';
import type { ContestCoveredSlot } from '../contest-events';
import { EntryDetailsPeek } from '../entry-details-peek';
import { slotResultOf } from '../entry-slot-result';
import { MyEntriesToggle } from '../my-entries-toggle';
import { useContestEntryStandingQuery } from '../use-contest-leaderboard';
import { useLandOnEntry, useLinkedEntry } from '../use-linked-entry';
import { useMyEntriesFilter } from '../use-my-entries-filter';
import { useOpenEntryRows } from '../use-open-entry-rows';
import { EntryStandingBody } from './entry-standing-body';

/** An unscored total or place. */
const NO_SCORE = '—';

/**
 * What a leaderboard row shows once it is opened (#4097): the entry's picks in one slot and how
 * they are doing, read by the entry's id when the viewer opens it and by nothing before. In a
 * contest of several events or weeks, the entry's own place and total in that one lead them, since
 * the row's are the contest's.
 */
function OpenedRow({ contest, entryId, isMine, slot }: {
  contest: ContestDetailDto;
  entryId: string;
  isMine: boolean;
  slot: ContestCoveredSlot;
}) {
  const { data, error, refetch } = useContestEntryStandingQuery({ contestId: contest.id, contestSeasonSlotId: slot.contestSeasonSlotId, entryId });
  if (!data) {
    return error === null
      ? <LoadingState body={displayString('page.contests.standingLoading')} testId={`leaderboard-row-loading-${entryId}`} />
      : (
        <ErrorState
          body={extractErrorMessage(error, { fallback: displayString('page.contests.standingLoadFailed') })}
          onRetry={() => void refetch()}
          testId={`leaderboard-row-error-${entryId}`}
        />
      );
  }
  const slotResult = slotResultOf(contest, slot, data);
  return (
    <>
      {slotResult === null ? null : (
        <div className="px-4 py-2">
          <Text as="p" data-testid={`leaderboard-row-slot-${entryId}`} variant="caption">
            {displayString('page.contests.standingSlotResult', slotResult)}
          </Text>
        </div>
      )}
      <EntryStandingBody contest={contest} entry={data} isMine={isMine} />
    </>
  );
}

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
      data-entry-id={entry.id}
      data-mine={isMine || undefined}
      data-testid={`contest-leaderboard-entry-${entry.id}`}
      emphasis={isMine ? 'mine' : 'none'}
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
                  entryName={entry.name}
                  leagueCode={leagueCode}
                  leagueId={contest.leagueId}
                  squadId={entry.squad.id}
                  testId={`contest-leaderboard-entry-peek-${entry.id}`}
                />
              </span>
              {isMine ? <MineMarker /> : null}
              {note === null ? null : <div className="basis-full"><Text as="p" data-testid={`contest-leaderboard-note-${entry.id}`} variant="caption">{note}</Text></div>}
            </span>
            <div className="flex-none text-right">
              <span className="score-total" data-testid={`contest-leaderboard-total-${entry.id}`}>{entry.totalText ?? NO_SCORE}</span>
              {totalCaption === undefined ? null : <Text as="p" variant="caption">{totalCaption}</Text>}
            </div>
          </div>
        }
        toggleTestId={`contest-leaderboard-entry-toggle-${entry.id}`}
      >
        {/* Mounted only while open, so a closed row reads nothing. */}
        {isOpen ? (
          <>
            {slot ? <OpenedRow contest={contest} entryId={entry.id} isMine={isMine} slot={slot} /> : null}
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
export function EntryRows({ contest, emptyMessage, entries, isMine, leagueCode, note = () => null, onSearch, search, shownEntries, slot, totalCaption }: {
  contest: ContestDetailDto;
  emptyMessage: string;
  /** The whole board: whether there is anything to search, and any of the viewer's to narrow to. */
  entries: readonly ContestEntryStandingSummaryDto[];
  /** Whether an entry is the viewer's, by the team it belongs to. */
  isMine: (entry: ContestEntryStandingSummaryDto) => boolean;
  leagueCode: string;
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

  return (
    <SectionCard bare testId="contest-leaderboard-card" title={displayString('page.contests.lbStandings')}>
      {entries.length > 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <div className="w-full max-w-xs">
            <Input
              aria-label={displayString('page.contests.boardFindEntry')}
              data-testid="contest-leaderboard-search"
              onChange={(event) => onSearch(event.target.value)}
              placeholder={displayString('page.contests.boardFindEntry')}
              type="search"
              value={search}
            />
          </div>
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
    </SectionCard>
  );
}
