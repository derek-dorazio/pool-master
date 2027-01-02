import { displayString } from '@poolmaster/contract/display-strings';
import type { ContestDetailDto, GamePicksResponse } from '@/lib/api';
import { refusalOf } from '@/features/shared/ui';
import { EntryFinishSection } from './entry-finish-section';
import { saveGameEntryDetailsWrite, submitGamePicksWrite } from './use-game-picks';

/**
 * The last section of a game pick screen, a pick'em or survivor week's or a bracket's: the entry's
 * name while the contest still takes entries, the tiebreaker guess while the API says one is
 * taken, and the one button (`EntryFinishSection`), on the game picks' own submit and save.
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
  return (
    <EntryFinishSection
      contestId={contest.id}
      // The guess is asked for while the API says it can be given or changed (`tiebreakerRefusal`, #4613),
      // which is the rule the save refuses by, so the box is never one the API would refuse.
      guess={gamePicks.tiebreaker !== null && gamePicks.tiebreakerRefusal === null && tiebreakerLabel !== null
        ? { label: tiebreakerLabel, min: gamePicks.tiebreaker.min, max: gamePicks.tiebreaker.max }
        : null}
      nameLabel={contest.entriesOpen ? displayString('page.contests.nameLabel') : null}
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
