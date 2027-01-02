import type { ReactNode } from 'react';
import type { SlotPicksRefusal } from '@poolmaster/contract';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, ContestEntryDetailDto } from '@/lib/api';
import { MineMarker, Notice } from '@/features/shared/ui';
import type { ContestCoveredSlot } from './contest-events';
import { ContestPageFrame } from './contest-header';
import { pickValue } from './pick-value';
import { EntryResultStandingSection } from './entry-result-standing-section';
import { LockedPickRow, PickList } from './pick-row';

/**
 * An entry's page for a slot whose picks its viewer can no longer change (#4105), live and
 * settled, whatever the contest type: whose entry it is, then where it stands and its picks in
 * that slot, from the one read that opens any leaderboard row. Until the slot has results for this
 * viewer (`resultSlotIds`), it says why there is nothing to pick or read there, with nothing read;
 * their own lineup shows the picks saved.
 */
export function EntryResultPage({ contest, editRefusal, entry, slot, switcher }: {
  contest: ContestDetailDto;
  /** Why the viewer cannot pick in the slot, said while it has no results; null where the API gives no slot to answer for. */
  editRefusal: SlotPicksRefusal | null;
  entry: ContestEntryDetailDto;
  /** The slot shown; null only for a contest that covers none. */
  slot: ContestCoveredSlot | null;
  /** What turns the page to another of the contest's weeks or events. */
  switcher: ReactNode;
}) {
  const isMine = contest.myEntryIds.includes(entry.id);
  // Which slots have results to read is the API's answer (#4153).
  const standingSlot = slot !== null && entry.resultSlotIds.includes(slot.contestSeasonSlotId) ? slot : null;
  // Until then the viewer's own lineup is the picks their entry read holds in the slot's event.
  const savedPicks = isMine && standingSlot === null ? entry.lineups.find((lineup) => lineup.sportEventId === slot?.sportEventId)?.picks ?? [] : [];
  // What each pick shows beside its name, a tier or a price, is the API's answer; a random draw shows neither.
  const valueHeading = entry.lineupValue === null ? null : enumLabel('LineupValue', entry.lineupValue);
  return (
    <ContestPageFrame
      contest={contest}
      header={{
        facts: [{ kind: 'text', text: entry.squad.name }],
        title: entry.name,
        titleAside: isMine ? <MineMarker /> : undefined,
      }}
      testId="entry-result-page"
    >
      {switcher}
      {standingSlot === null && savedPicks.length === 0 ? (
        <Notice data-testid="entry-result-no-results">
          {editRefusal === null ? displayString('page.contests.standingNoPicksShown') : enumLabel('SlotPicksRefusal', editRefusal)}
        </Notice>
      ) : null}
      {savedPicks.length > 0 ? (
        <PickList columns={valueHeading === null ? [] : [valueHeading]} locked testId="entry-result-picks" title={displayString('page.contests.pickEmPicks')}>
          {savedPicks.map((pick) => {
            const value = pickValue(pick);
            return (
              <LockedPickRow
                facts={valueHeading === null || value === null ? [] : [{ label: valueHeading, fact: { kind: 'figure', text: value } }]}
                key={pick.pickId}
                name={pick.participantName}
                testId={`contest-entry-pick-${entry.id}-${pick.participantId}`}
              />
            );
          })}
        </PickList>
      ) : null}
      {standingSlot ? <EntryResultStandingSection contest={contest} entry={entry} isMine={isMine} slot={standingSlot} /> : null}
    </ContestPageFrame>
  );
}
