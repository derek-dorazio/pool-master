import { ContestEntryStatus, assertNever } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { zSubmitContestEntryRequest } from '@poolmaster/contract/sdk/schemas';
import type { ComponentProps } from 'react';
import { useNavigate } from 'react-router';
import type { z } from 'zod';
import type { ContestDetailDto, GamePicksResponse, SubmitContestEntryRequest } from '@/lib/api';
import { FormPage, refusalOf } from '@/features/shared/ui';
import { pathTo } from '@/features/app-shell/navigation/pages/registry';
import { useContestLeagueCode } from './use-contest-league';
import { saveGameEntryDetailsWrite, submitGamePicksWrite } from './use-game-picks';

/** What the section's fields start from and are compared with: the entry's name and its tiebreaker guess, as an answer of the API has them. */
type Saved = Pick<GamePicksResponse, 'entryName' | 'tiebreakerValue'>;

// The API reads an absent name or guess as "leave it as it is". A form that draws one always has it
// filled before it sends, so it requires it: a contest with a tiebreaker takes no submit without a guess.
const guessTaken = { tiebreakerValue: zSubmitContestEntryRequest.shape.tiebreakerValue.unwrap().unwrap() };
const nameAndGuess = zSubmitContestEntryRequest.required({ entryName: true }).extend(guessTaken);
const nameOnly = zSubmitContestEntryRequest.pick({ entryName: true }).required();
const guessOnly = zSubmitContestEntryRequest.pick({ tiebreakerValue: true }).extend(guessTaken);
const neither = zSubmitContestEntryRequest.pick({});

/** The name, when the form's value is not the saved one. */
function changedName(typed: string, saved: Saved): SubmitContestEntryRequest {
  return typed === saved.entryName ? {} : { entryName: typed };
}

/** The guess, when the form's value is not the saved one. */
function changedGuess(typed: number, saved: Saved): SubmitContestEntryRequest {
  return typed === saved.tiebreakerValue ? {} : { tiebreakerValue: typed };
}

/**
 * The last section of a game pick screen, a pick'em or survivor week's or a bracket's: the entry's
 * name while the contest still takes entries, the tiebreaker guess while the picks can change, and
 * the one button. It is the shared form. While the picks are a draft the button submits them, and
 * the name and guess that changed travel in the submit's one request (#4313); the API's reason
 * the picks cannot be submitted yet holds the button and is said beside it. Once submitted the
 * button is Save and waits for a change. A refused press is said by the form.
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
  const frame = { contest, contestSeasonSlotId, entryId, gamePicks, submitLabel, testId };
  const nameLabel = contest.entriesOpen ? displayString('page.contests.nameLabel') : null;
  // The guess is asked for while the API says it can be given or changed (`tiebreakerRefusal`, #4613),
  // which is the rule the save refuses by, so the box is never one the API would refuse.
  const guess = gamePicks.tiebreaker !== null && gamePicks.tiebreakerRefusal === null && tiebreakerLabel !== null
    ? { label: tiebreakerLabel, min: gamePicks.tiebreaker.min, max: gamePicks.tiebreaker.max }
    : null;
  const guessOf = (saved: Saved) => saved.tiebreakerValue ?? '' as const;

  if (nameLabel !== null && guess !== null) {
    return (
      <FinishForm
        {...frame}
        changed={(values, saved) => ({ ...changedName(values.entryName, saved), ...changedGuess(values.tiebreakerValue, saved) })}
        fields={(field) => [field.text('entryName', { label: nameLabel }), field.number('tiebreakerValue', guess)]}
        hasFields
        key="name-and-guess"
        schema={nameAndGuess}
        values={(saved) => ({ entryName: saved.entryName, tiebreakerValue: guessOf(saved) })}
      />
    );
  }
  if (nameLabel !== null) {
    return (
      <FinishForm
        {...frame}
        changed={(values, saved) => changedName(values.entryName, saved)}
        fields={(field) => [field.text('entryName', { label: nameLabel })]}
        hasFields
        key="name"
        schema={nameOnly}
        values={(saved) => ({ entryName: saved.entryName })}
      />
    );
  }
  if (guess !== null) {
    return (
      <FinishForm
        {...frame}
        changed={(values, saved) => changedGuess(values.tiebreakerValue, saved)}
        fields={(field) => [field.number('tiebreakerValue', guess)]}
        hasFields
        key="guess"
        schema={guessOnly}
        values={(saved) => ({ tiebreakerValue: guessOf(saved) })}
      />
    );
  }
  return <FinishForm {...frame} changed={() => ({})} fields={() => []} hasFields={false} key="neither" schema={neither} values={() => ({})} />;
}

type FormPageOf<Schema extends z.ZodObject> = ComponentProps<typeof FormPage<Schema, unknown, never>>;

/** The form for one set of fields: it submits a draft, and saves a submitted entry's fields. Which is the API's status. */
function FinishForm<Schema extends z.ZodObject>({ changed, contest, contestSeasonSlotId, entryId, fields, gamePicks, hasFields, schema, submitLabel, testId, values }: {
  /** What of the checked values differs from the saved ones: only that is sent, since the API refuses a name or a guess it no longer takes even when it is the saved one. */
  changed: (values: z.output<Schema>, saved: Saved) => SubmitContestEntryRequest;
  contest: Pick<ContestDetailDto, 'id'>;
  contestSeasonSlotId: string;
  entryId: string;
  fields: FormPageOf<Schema>['fields'];
  gamePicks: GamePicksResponse;
  /** Whether the form draws any field. With none, a submitted entry has nothing left to save here. */
  hasFields: boolean;
  schema: Schema;
  submitLabel: string;
  testId: string;
  values: (saved: Saved) => FormPageOf<Schema>['values'];
}) {
  const navigate = useNavigate();
  const leagueCode = useContestLeagueCode();
  const path = { contestId: contest.id, entryId, contestSeasonSlotId };
  const shared = {
    fields,
    inSection: true,
    schema,
    testId,
    title: displayString('page.contests.finishNameAndSubmit'),
    values: values(gamePicks),
  } as const;

  switch (gamePicks.status) {
    case ContestEntryStatus.DRAFT:
      return (
        <FormPage
          {...shared}
          refusal={refusalOf('PicksSubmitRefusal', gamePicks.submitRefusal)}
          request={(checked) => ({ path, body: changed(checked, gamePicks) })}
          submits={submitLabel}
          // A submit ends on the contest's page (#1739).
          then={() => void navigate(pathTo('contest', { leagueCode, contestId: contest.id }))}
          write={submitGamePicksWrite}
        />
      );
    case ContestEntryStatus.SUBMITTED:
      return hasFields ? (
        <FormPage
          {...shared}
          request={(checked) => ({ path, body: { picks: [], ...changed(checked, gamePicks) } })}
          savedValues={values}
          write={saveGameEntryDetailsWrite}
        />
      ) : null;
    default:
      return assertNever(gamePicks.status);
  }
}
