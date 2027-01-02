import { displayString, slotLabel } from '@poolmaster/contract/display-strings';
import { ContestBoard, assertNever, formatDollars } from '@poolmaster/contract';
import type { ReactNode } from 'react';
import { buildLeagueContestEntryPath } from '@/features/leagues/league-routing';
import type { ContestDetailDto, ContestEntryDetailDto, ContestEntrySummaryDto } from '@/lib/api';
import { EmptyState, EnumBadge, QueryState, SectionCard, SectionNote, actionOf } from '@/features/shared/ui';
import { currentSlot, type ContestCoveredSlot } from '../contest-events';
import { contestRosterParticipantNoun } from '../contest-sport';
import { EntryLineupPicks } from '../entry-lineup-picks';
import { EntryRow } from '../entry-row';
import { PickEmEntryPicks } from '../pick-em-entry-picks';
import { contestEntriesQueryOptions, useContestEntryQuery } from '../use-contest-entries';
import { useLandOnEntry, useLinkedEntry } from '../use-linked-entry';
import { useOpenEntryRows } from '../use-open-entry-rows';
import { useStartEntry } from './use-start-entry';
import { withdrawEntryAction } from './withdraw-entry';

/** The team that made an entry and, on the viewer's own in a contest with one pick a slot, that pick by its slot's name: "Birdie Bandits · Week 1: PHI". */
function lineOf({ currentPick, squad }: ContestEntrySummaryDto, { coveredSlots }: Pick<ContestDetailDto, 'coveredSlots'>) {
  if (currentPick === null) return squad.name;
  const pick = currentPick.teamShortName ?? currentPick.team;
  const slot = coveredSlots.find((covered) => covered.contestSeasonSlotId === currentPick.contestSeasonSlotId);
  return displayString('page.contests.entryListTeamAndPick', { team: squad.name, pick: slot === undefined ? pick : `${slotLabel(slot)}: ${pick}` });
}

/** How many picks an entry holds and, in a budget contest, what they cost in the event shown. */
function picksHeld({ picksCount, spends }: ContestEntryDetailDto, sportEventId: string) {
  const picks = displayString('page.contests.listPicks', { count: picksCount });
  const spend = spends.find((row) => row.sportEventId === sportEventId);
  if (spend === undefined) return picks;
  const spent = formatDollars(spend.spent);
  return spend.salaryCap === null
    ? displayString('page.contests.entryListPicksSpent', { picks, spent })
    : displayString('page.contests.entryListPicksSpentOfCap', { picks, spent, cap: formatDollars(spend.salaryCap) });
}

/** The viewer's own lineup, read by its entry's id when its row is opened and by nothing before. */
function OwnLineup({ contest, entryId, sportEventId }: { contest: ContestDetailDto; entryId: string; sportEventId: string }) {
  const entryQuery = useContestEntryQuery(contest.id, entryId);
  return (
    <QueryState error={displayString('page.contests.listLoadOwnEntryFailed')} loading={displayString('page.contests.listLoadingOwnEntry')} query={entryQuery} testId={`contest-board-entry-picks-${entryId}`}>
      {({ entry }) => {
        const picks = entry.participants.filter((pick) => pick.sportEventId === sportEventId);
        return (
          <>
            {picks.length === 0 ? null : <div className="px-4 pt-3"><SectionNote testId={`contest-board-entry-held-${entryId}`}>{picksHeld(entry, sportEventId)}</SectionNote></div>}
            <EntryLineupPicks entryId={entryId} lineupValue={entry.lineupValue} noun={contestRosterParticipantNoun(contest)} picks={picks} />
          </>
        );
      }}
    </QueryState>
  );
}

/**
 * What the viewer's own row opens to, by the contest's board: a lineup, or a pick'em week's games
 * with the team picked in each. Nothing where the one pick is on the row already (survivor) or the
 * picks are drawn on a page of their own (bracket), and nothing for a slot no event plays yet.
 */
function ownPicks(contest: ContestDetailDto, entryId: string, slot: ContestCoveredSlot | null): ReactNode | undefined {
  const sportEventId = slot?.sportEventId;
  if (!slot || !sportEventId) return undefined;
  switch (contest.board) {
    case ContestBoard.ROSTER:
      return <OwnLineup contest={contest} entryId={entryId} sportEventId={sportEventId} />;
    case ContestBoard.PICK_EM:
      return <PickEmEntryPicks contest={contest} entryId={entryId} slot={{ entrySlotId: slot.entrySlotId, sportEventId }} />;
    case ContestBoard.BRACKET:
    case ContestBoard.SURVIVOR:
    case ContestBoard.SQUARES:
      return undefined;
    default:
      return assertNever(contest.board);
  }
}

/** The viewer's own entry's actions while the API says it takes changes (`canWithdraw`): its pick screen, and Withdraw. */
function ownActions(contest: ContestDetailDto, entry: ContestEntrySummaryDto, leagueCode: string) {
  const withdraw = withdrawEntryAction(contest, entry);
  if (withdraw === null) return [];
  return [
    actionOf.edit({ apiAction: 'edit-picks', testId: `contest-board-edit-entry-${entry.id}`, to: buildLeagueContestEntryPath(leagueCode, contest.id, entry.id) }),
    withdraw,
  ];
}

function Rows({ contest, entries, leagueCode }: { contest: ContestDetailDto; entries: readonly ContestEntrySummaryDto[]; leagueCode: string }) {
  const openRows = useOpenEntryRows();
  // #1762 — one of the viewer's own entries a link names (`?entry=`) opens and scrolls into view.
  // Another team's does nothing: its picks are hidden until the contest locks.
  const linkedEntry = useLinkedEntry();
  const landOn = useLandOnEntry();
  const linkedMineId = contest.myEntryIds.find((entryId) => entryId === linkedEntry.entryId) ?? null;
  landOn(linkedMineId, () => {
    if (linkedMineId !== null) openRows.open(linkedMineId);
  });
  const slot = currentSlot(contest);

  return entries.map((entry) => {
    const isMine = contest.myEntryIds.includes(entry.id);
    const content = isMine ? ownPicks(contest, entry.id, slot) : undefined;
    const isOpen = openRows.isOpen(entry.id);
    return (
      <EntryRow
        actions={isMine ? ownActions(contest, entry, leagueCode) : []}
        entry={entry}
        isMine={isMine}
        key={entry.id}
        leagueCode={leagueCode}
        leagueId={contest.leagueId}
        line={lineOf(entry, contest)}
        // In a random draw (`membersPick` false) the draw deals the picks: joining is all a member does, so there is nothing to submit.
        mark={entry.currentSlotStatus === null || !contest.membersPick ? null : <EnumBadge enum="ContestEntryStatus" testId={`contest-board-entry-status-${entry.id}`} value={entry.currentSlotStatus} />}
        opens={content === undefined ? undefined : {
          content,
          isOpen,
          onToggle: () => {
            // Closing the linked entry drops it from the address, so a reload doesn't open it again.
            if (entry.id === linkedMineId && isOpen) linkedEntry.clear();
            openRows.toggle(entry.id);
          },
        }}
        testId="contest-board"
      />
    );
  });
}

/**
 * Who has entered a contest, before its lock (#1739): each entry's name and team, the viewer's own
 * first. Another team's picks stay hidden, so only the viewer's own rows say more: whether the
 * picks are in (where members pick their own), Edit and Withdraw while the API allows them, and, pressed, the picks themselves,
 * read by that entry's id and by nothing before. Every row starts closed, as on the board after the
 * lock. With nobody in yet it offers the first entry. It reads the entries itself.
 *
 * Use it for: the contest page while entries are open.
 *
 * Do not use it for: the board after the lock (`EntryRows`, which `Leaderboard` draws); a squares
 * contest, whose entries are the boxes on its board (`SquaresBoard`).
 */
export function EntryList({ contest, leagueCode }: { contest: ContestDetailDto; leagueCode: string }) {
  const start = useStartEntry(contest, { leagueCode, testId: 'contest-board-empty-start-entry' });
  return (
    <SectionCard
      bare
      failed={displayString('page.contests.listLoadEntriesFailed')}
      loading={displayString('page.contests.listLoadingEntries')}
      reads={contestEntriesQueryOptions(contest.id)}
      testId="contest-board-entries-section"
      title={displayString('page.contests.listEntries')}
    >
      {({ entries }) => (entries.length === 0
        ? <EmptyState action={start} testId="contest-board-no-entries" title={displayString('page.contests.listNoEntriesYet')} />
        : <div className="space-y-3" data-testid="contest-board-entries"><Rows contest={contest} entries={entries} leagueCode={leagueCode} /></div>)}
    </SectionCard>
  );
}
