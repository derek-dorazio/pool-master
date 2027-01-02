import { zCorrectPickSettings, zFinishPositionPointsSettings, zKnockoutRoundPointsSettings } from '@poolmaster/contract/sdk/schemas';
import { displayString } from '@poolmaster/contract/display-strings';
import { ContestFormat, ScoringDefinition, assertNever, describeKnockoutRoundPoints, type SportVocabulary } from '@poolmaster/contract';
import { z } from 'zod';
import type { ContestScoringDto, ContestScoringRequest } from '@/lib/api';
import { contestFormPart, type ContestFormPart } from './contest-form-part';

/** What the scoring fields' words are written with. */
export type ScoringFacts = {
  /** What an entry of the contest is made of, the API's. */
  contestFormat: ContestFormat;
  vocabulary: SportVocabulary;
};

/**
 * The settings to send (null: none, so the contest takes its setup's), and the scoring the contest
 * will have (`draft`: the form's settings, or the setup's where it takes none).
 */
export type ScoringSaid = { scoring: ContestScoringRequest | null; draft: ContestScoringDto };

type ScoringOf<Definition extends ScoringDefinition> = Extract<ContestScoringDto, { scoringDefinition: Definition }>;
type PickEmScoring = Extract<ContestScoringDto, { settings: { pickBasis: unknown } }>;

/**
 * Whether a scoring is a pick'em's, which carries its settings: the API sends a survivor's correct
 * picks with no `settings` member at all (#3379), so the member says which one it is.
 */
export function isPickEmScoring(scoring: ContestScoringDto): scoring is PickEmScoring {
  switch (scoring.scoringDefinition) {
    case ScoringDefinition.CORRECT_PICK:
      return 'settings' in scoring;
    case ScoringDefinition.FINISH_POSITION_POINTS:
    case ScoringDefinition.KNOCKOUT_ROUND_POINTS:
    case ScoringDefinition.STROKES_TO_PAR_TOTAL:
    case ScoringDefinition.COMPOSITE_TOTAL:
    case ScoringDefinition.SQUARES_PERIOD_WIN:
      return false;
    default:
      return assertNever(scoring);
  }
}

const { didNotFinishPoints, places } = zFinishPositionPointsSettings.shape;

/** The points typed for the places, winner first, as the request's list. */
function placesOf(points: readonly number[]) {
  return points.map((each, index) => ({ place: index + 1, points: each }));
}

/** The points by place as they are typed, a number each, under the request's own checks: each place's points, and how many places. */
const placePoints = z.array(places.element.shape.points).superRefine((points, context) => {
  for (const issue of places.safeParse(placesOf(points)).error?.issues ?? []) context.addIssue({ ...issue, path: [] });
});

/** A finish-position contest's points for each place and its "did not finish" value (#622, #2018). */
function finishPositionPointsPart({ settings }: ScoringOf<typeof ScoringDefinition.FINISH_POSITION_POINTS>, { vocabulary }: ScoringFacts) {
  return contestFormPart({
    shape: { placePoints, didNotFinishPoints },
    values: { placePoints: settings.places.map(({ points }) => points), didNotFinishPoints: settings.didNotFinishPoints },
    fields: (field) => [
      field.numbers('placePoints', {
        label: displayString('page.contests.scoringPlacePoints'),
        help: vocabulary.topPlaces === undefined
          ? displayString('page.contests.scoringPlacePointsHelp')
          : displayString('page.contests.scoringPlacePointsHelpExample', { topPlaces: vocabulary.topPlaces }),
      }),
      field.number('didNotFinishPoints', {
        label: displayString('page.contests.scoringDidNotFinish'),
        help: displayString('page.contests.scoringDidNotFinishHelp', { participant: vocabulary.participant.one }),
      }),
    ],
    said: (checked): ScoringSaid => {
      const scoring = { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: { places: placesOf(checked.placePoints), didNotFinishPoints: checked.didNotFinishPoints } };
      return { scoring, draft: scoring };
    },
  });
}

/** The knockout fields' words: an entry that holds teams scores their wins, and one made of picks scores the correct ones. */
const TEAMS_WIN = { pointsPerWin: 'page.contests.scoringPointsWin', firstRound: 'page.contests.scoringWinFirstRound', upset: 'page.contests.scoringUpsetWinHelp' } as const;
const PICKS_WIN = { pointsPerWin: 'page.contests.scoringPointsCorrectPick', firstRound: 'page.contests.scoringCorrectPickFirstRound', upset: 'page.contests.scoringUpsetPickHelp' } as const;
const KNOCKOUT_WORDS: Record<ContestFormat, typeof TEAMS_WIN | typeof PICKS_WIN> = {
  [ContestFormat.ROSTER]: TEAMS_WIN,
  [ContestFormat.SQUARES]: TEAMS_WIN,
  [ContestFormat.PREDICTION]: PICKS_WIN,
};

const { pointsPerWin, roundMultiplier, upsetBonusPerSeed } = zKnockoutRoundPointsSettings.shape;

/**
 * A knockout contest's points for a win, how each later round multiplies them, and its upset
 * bonus per seed (#699, #2018). In a bracket (#721) the same settings score the entry's correct
 * picks rather than the teams it holds. What a win before the knockout rounds scores has no field,
 * so it is sent back as the setup has it.
 */
function knockoutRoundPointsPart({ settings }: ScoringOf<typeof ScoringDefinition.KNOCKOUT_ROUND_POINTS>, { contestFormat, vocabulary }: ScoringFacts) {
  const team = vocabulary.participant.one;
  const round = vocabulary.round.one;
  const words = KNOCKOUT_WORDS[contestFormat];
  return contestFormPart({
    shape: { pointsPerWin, roundMultiplier, upsetBonusPerSeed },
    values: { pointsPerWin: settings.pointsPerWin, roundMultiplier: settings.roundMultiplier, upsetBonusPerSeed: settings.upsetBonusPerSeed },
    fields: (field) => [
      field.number('pointsPerWin', {
        label: displayString(words.pointsPerWin),
        help: displayString(words.firstRound, { team, round }),
      }),
      field.number('roundMultiplier', {
        label: displayString('page.contests.scoringRoundMultiplier'),
        help: displayString('page.contests.scoringRoundMultiplierHelp', { round }),
      }),
      field.number('upsetBonusPerSeed', {
        label: displayString('page.contests.scoringUpsetBonus'),
        help: displayString(words.upset, { team }),
      }),
    ],
    said: (checked): ScoringSaid => {
      const scoring = { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: { ...settings, ...checked } };
      return { scoring, draft: scoring };
    },
  });
}

/**
 * A pick'em's points for a correct pick (#2452), with the pick basis its setup scores by: the
 * basis is the setup's, never the form's, so a pool is sent against the spread only where its
 * template is (#2378).
 */
function correctPickPart({ settings: { pickBasis, pointsPerWin: points } }: PickEmScoring) {
  return contestFormPart({
    shape: { pointsPerWin: zCorrectPickSettings.shape.pointsPerWin },
    values: { pointsPerWin: points },
    fields: (field) => [
      field.number('pointsPerWin', {
        label: displayString('page.contests.scoringPointsCorrectPick'),
        help: displayString('page.contests.scoringCorrectPickHelp'),
      }),
    ],
    said: (checked): ScoringSaid => {
      const scoring = { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: { pointsPerWin: checked.pointsPerWin, pickBasis } };
      return { scoring, draft: scoring };
    },
  });
}

/**
 * No settings to show or send: golf's total against par takes its unplayed-round score from the
 * template, a composite total's weights are the contest's scoring profile, and a survivor's correct
 * picks and a squares box have none.
 */
function noSettingsPart(setup: ContestScoringDto) {
  return contestFormPart({ shape: {}, values: {}, fields: () => [], said: (): ScoringSaid => ({ scoring: null, draft: setup }) });
}

/**
 * The scoring settings Create and Edit contest offer for a setup's scoring (the chosen template's
 * or the contest's, from the API). A pick'em offers its points for a correct pick; survivor and
 * squares score by a definition with no settings, so they offer none. Exhaustive over the
 * definitions, so a new one fails the web build until the form knows whether it takes settings.
 */
export function contestScoringPart(scoring: ContestScoringDto, facts: ScoringFacts): ContestFormPart<ScoringSaid> {
  switch (scoring.scoringDefinition) {
    case ScoringDefinition.FINISH_POSITION_POINTS:
      return finishPositionPointsPart(scoring, facts);
    case ScoringDefinition.KNOCKOUT_ROUND_POINTS:
      return knockoutRoundPointsPart(scoring, facts);
    case ScoringDefinition.CORRECT_PICK:
      return isPickEmScoring(scoring) ? correctPickPart(scoring) : noSettingsPart(scoring);
    case ScoringDefinition.STROKES_TO_PAR_TOTAL:
    case ScoringDefinition.COMPOSITE_TOTAL:
    case ScoringDefinition.SQUARES_PERIOD_WIN:
      return noSettingsPart(scoring);
    default:
      return scoring satisfies never;
  }
}

/**
 * The sentence members read about how picks score, or null when the rules sentence says it all.
 * `byeCountsAsWin` is the API's word on whether a bye scores as a win (#2170).
 */
export function describeScoring(scoring: ContestScoringRequest, byeCountsAsWin: boolean): string | null {
  switch (scoring.scoringDefinition) {
    case ScoringDefinition.FINISH_POSITION_POINTS:
      return displayString('page.contests.scoringByPlace', { points: scoring.settings.places.map(({ points }) => points).join(', ') });
    case ScoringDefinition.KNOCKOUT_ROUND_POINTS:
      return describeKnockoutRoundPoints(scoring.settings, byeCountsAsWin);
    case ScoringDefinition.CORRECT_PICK:
    case ScoringDefinition.STROKES_TO_PAR_TOTAL:
    case ScoringDefinition.COMPOSITE_TOTAL:
      return null;
  }
}
