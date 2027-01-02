import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, GamePicksResponse } from '@/lib/api';
import { refusalOf } from '@/features/shared/ui';
import { EntryFinishSection } from './entry-finish-section';
import { saveGameEntryDetailsWrite, submitGamePicksWrite } from './use-game-picks';

/**
 * The last section of a game pick screen, a pick'em or survivor week's or a bracket's, on the
 * caller's own entry: the entry's name while the contest still takes entries, the tiebreaker
 * guess (held with the API's reason once it can no longer change), and the one button
 * (`EntryFinishSection`), on the game picks' own submit and save.
 *
 * The screen gives the contest, the entry's slot, the picks read, and its own words: the submit
 * button's, and the tiebreaker's label (null where the screen asks for no guess).
 */
export function GamePicksFinishSection({ contest, contestSeasonSlotId, entryId, gamePicks, submitLabel, testId, tiebreakerLabel }: {
  contest: Pick<ContestDetailDto, 'id' | 'entriesOpen'>;
  contestSeasonSlotId: string;
  entryId: string;
  gamePicks: GamePicksResponse;
  /** The button's word while the picks are a draft: "Submit week", "Submit bracket". */
  submitLabel: string;
  testId: string;
  /** The tiebreaker box's label, which names what is guessed; null where the screen has no guess to ask for. */
  tiebreakerLabel: string | null;
}) {
  const path = { contestId: contest.id, entryId, contestSeasonSlotId };
  // Another team's entry has no name or guess of the caller's to give, and nothing to submit.
  if (!gamePicks.ownEntry) return null;
  return (
    <EntryFinishSection
      contestId={contest.id}
      // The guess is the API's to take or hold (`tiebreakerRefusal`, #4613): held, it is shown with the
      // API's reason and never sent (#4704). A contest with no tiebreaker has none to show.
      guess={gamePicks.tiebreaker !== null && tiebreakerLabel !== null
        ? { label: tiebreakerLabel, min: gamePicks.tiebreaker.min, max: gamePicks.tiebreaker.max, locked: refusalOf('TiebreakerGuessRefusal', gamePicks.tiebreakerRefusal)?.words }
        : null}
      name={{ label: displayString('page.contests.nameLabel'), canChange: contest.entriesOpen }}
      save={{ write: saveGameEntryDetailsWrite, request: (changed) => ({ path, body: { picks: [], ...changed } }), saved: (answer) => answer }}
      saved={gamePicks}
      status={gamePicks.status}
      submit={{
        label: submitLabel,
        refusal: refusalOf('PicksSubmitRefusal', gamePicks.submitRefusal),
        write: submitGamePicksWrite,
        request: (changed) => ({ path, body: changed }),
      }}
      testId={testId}
      title={displayString('page.contests.finishNameAndSubmit')}
    />
  );
}
