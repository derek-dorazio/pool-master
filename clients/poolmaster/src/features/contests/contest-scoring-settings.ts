import { displayString } from '@poolmaster/shared/display-strings';
import {
  CorrectPickSettingsSchema,
  FinishPositionPointsSettingsSchema,
  KnockoutRoundPointsSettingsSchema,
  ScoringDefinition,
  describeKnockoutRoundPoints,
  type ContestScoring,
  type ContestScoringRequest,
  type ContestType,
  type GamePickBasis,
  type ParticipantScoringDefinitionId,
  type SportVocabulary,
} from '@poolmaster/shared/domain';
import type { ContestScoringBoundsDto } from '@poolmaster/shared/dto';
import type { ReactElement } from 'react';
import { z } from 'zod';
import { CorrectPickPointsFields, FinishPositionPointsFields, KnockoutRoundPointsFields } from './contest-scoring-settings-fields';

/**
 * A contest's scoring settings as Create contest holds them: text from the inputs. Only the
 * fields of the contest's scoring definition are read; a definition that takes no settings reads
 * none of them.
 */
// poolmaster-allow-dto-shape: the inputs' text for each setting, not the {min, max} bounds the DTO of the same names carries
export type ScoringSettingsValues = {
  /** A finish-position contest's points by place, winner first: "5, 3, 1". */
  placePoints: string;
  /** What a finish-position runner that does not finish scores. */
  didNotFinishPoints: string;
  /** What a win in a knockout contest's first covered round scores, or a pick'em's correct pick. */
  pointsPerWin: string;
  /** What each later round multiplies a win's points by: 1 keeps them, 2 doubles them. */
  roundMultiplier: string;
  /** What each seed of difference adds to a win by the worse seed: 0 is no upset bonus. */
  upsetBonusPerSeed: string;
};

/** The scoring settings' form fields, as Create and Edit contest hold them. */
export const SCORING_SETTINGS_FORM_SHAPE = {
  placePoints: z.string(),
  didNotFinishPoints: z.string(),
  pointsPerWin: z.string(),
  roundMultiplier: z.string(),
  upsetBonusPerSeed: z.string(),
} satisfies Record<keyof ScoringSettingsValues, z.ZodString>;

/** Before a preset fills them: blank, so nothing is sent that the commissioner did not see. */
export const EMPTY_SCORING_SETTINGS_VALUES: ScoringSettingsValues = {
  placePoints: '',
  didNotFinishPoints: '',
  pointsPerWin: '',
  roundMultiplier: '',
  upsetBonusPerSeed: '',
};

type ScoringSettingsResult =
  | { scoring: ContestScoringRequest | null; error: null }
  | { scoring: null; error: string };

export type ScoringSettingsFieldsProps = {
  /** The range of each setting, as the API checks it (`scoringBounds` on the chosen template). */
  bounds: ContestScoringBoundsDto | null;
  onChange: (next: Partial<ScoringSettingsValues>) => void;
  /**
   * Whether the contest type scores an entry's picks rather than the teams it holds (a bracket's
   * correct picks), from the API's `contestFormat` on the contest type's templates.
   */
  scoresPicks: boolean;
  vocabulary: SportVocabulary;
  values: ScoringSettingsValues;
};

/** What Create contest does with one scoring definition's settings. */
interface ScoringSettingsUi {
  /** The definition's inputs, or null when it takes no settings and so shows none. */
  Fields: ((props: ScoringSettingsFieldsProps) => ReactElement) | null;
  /** The form's values for a preset's settings; the other definitions' values are kept. */
  toValues: (scoring: ContestScoring, current: ScoringSettingsValues) => ScoringSettingsValues;
  /**
   * The settings to send, or the first thing wrong with them. Null `scoring` sends none, and the
   * contest takes its template's settings.
   */
  parse: (values: ScoringSettingsValues) => ScoringSettingsResult;
  /**
   * The sentence members read about how picks score, or null when the rules sentence says it all.
   * The contest's type says whether its scoring scores teams or an entry's predictions.
   */
  describe: (scoring: ContestScoringRequest | null, contestType: ContestType) => string | null;
}

/** "5, 3, 1" as numbers. A blank, a non-whole number or a negative one reads as not a list. */
function parsePointsList(text: string): number[] | null {
  const cells = text.split(/[\s,]+/).filter((cell) => cell !== '');
  if (cells.length === 0) {
    return null;
  }
  const points = cells.map(Number);
  return points.every((value) => Number.isInteger(value) && value >= 0) ? points : null;
}

/** A number typed in an input, or NaN for a blank, which the shared schema refuses. */
function parseNumber(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? Number.NaN : Number(trimmed);
}

const finishPositionPointsUi: ScoringSettingsUi = {
  Fields: FinishPositionPointsFields,
  toValues: (scoring, current) => (scoring.scoringDefinition === ScoringDefinition.FINISH_POSITION_POINTS
    ? {
      ...current,
      placePoints: scoring.settings.places.map(({ points }) => points).join(', '),
      didNotFinishPoints: String(scoring.settings.didNotFinishPoints),
    }
    : current),
  parse: (values) => {
    const points = parsePointsList(values.placePoints);
    if (points === null) {
      return { scoring: null, error: displayString('page.contests.scoringPlacesFormat') };
    }
    // The shared schema is the server's own check: its message is the one the form shows.
    const parsed = FinishPositionPointsSettingsSchema.safeParse({
      places: points.map((each, index) => ({ place: index + 1, points: each })),
      didNotFinishPoints: parseNumber(values.didNotFinishPoints),
    });
    if (!parsed.success) {
      const issue = parsed.error.issues.at(0);
      return {
        scoring: null,
        error: issue?.path.at(0) === 'didNotFinishPoints'
          ? displayString('page.contests.scoringDnfRange')
          : issue?.message ?? displayString('page.contests.scoringPlacesInvalid'),
      };
    }
    return {
      scoring: { scoringDefinition: ScoringDefinition.FINISH_POSITION_POINTS, settings: parsed.data },
      error: null,
    };
  },
  describe: (scoring) => (scoring?.scoringDefinition === ScoringDefinition.FINISH_POSITION_POINTS
    ? displayString('page.contests.scoringByPlace', { points: scoring.settings.places.map(({ points }) => points).join(', ') })
    : null),
};

/** What the form says of a knockout setting the shared schema refused. */
const KNOCKOUT_SETTING_ERRORS: Readonly<Record<string, () => string>> = {
  pointsPerWin: () => displayString('page.contests.scoringWinRange'),
  roundMultiplier: () => displayString('page.contests.scoringMultiplierRange'),
  upsetBonusPerSeed: () => displayString('page.contests.scoringUpsetRange'),
};

const knockoutRoundPointsUi: ScoringSettingsUi = {
  Fields: KnockoutRoundPointsFields,
  toValues: (scoring, current) => (scoring.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS
    ? {
      ...current,
      pointsPerWin: String(scoring.settings.pointsPerWin),
      roundMultiplier: String(scoring.settings.roundMultiplier),
      upsetBonusPerSeed: String(scoring.settings.upsetBonusPerSeed),
    }
    : current),
  parse: (values) => {
    // The shared schema is the server's own check, with the API's bounds.
    const parsed = KnockoutRoundPointsSettingsSchema.safeParse({
      pointsPerWin: parseNumber(values.pointsPerWin),
      roundMultiplier: parseNumber(values.roundMultiplier),
      upsetBonusPerSeed: parseNumber(values.upsetBonusPerSeed),
    });
    if (!parsed.success) {
      const field = parsed.error.issues.at(0)?.path.at(0);
      return {
        scoring: null,
        error: typeof field === 'string' && field in KNOCKOUT_SETTING_ERRORS ? KNOCKOUT_SETTING_ERRORS[field]() : displayString('page.contests.scoringRoundsInvalid'),
      };
    }
    return {
      scoring: { scoringDefinition: ScoringDefinition.KNOCKOUT_ROUND_POINTS, settings: parsed.data },
      error: null,
    };
  },
  describe: (scoring, contestType) => (scoring?.scoringDefinition === ScoringDefinition.KNOCKOUT_ROUND_POINTS
    ? describeKnockoutRoundPoints(scoring.settings, contestType)
    : null),
};

/**
 * A pick'em's points for a correct pick (#2452), with the pick basis its setup scores by: the
 * basis is the setup's, never the form's, so a pool is sent against the spread only where its
 * template is (#2378). The rules sentence says the points, so `describe` adds none.
 */
function correctPickUi(pickBasis: GamePickBasis): ScoringSettingsUi {
  return {
    Fields: CorrectPickPointsFields,
    toValues: (scoring, current) => (scoring.scoringDefinition === ScoringDefinition.CORRECT_PICK && scoring.settings !== null
      ? { ...current, pointsPerWin: String(scoring.settings.pointsPerWin) }
      : current),
    parse: (values) => {
      // The shared schema is the server's own check, with the API's bounds.
      const parsed = CorrectPickSettingsSchema.safeParse({ pointsPerWin: parseNumber(values.pointsPerWin), pickBasis });
      if (!parsed.success) {
        return { scoring: null, error: displayString('page.contests.scoringCorrectPickRange') };
      }
      return {
        scoring: { scoringDefinition: ScoringDefinition.CORRECT_PICK, settings: parsed.data },
        error: null,
      };
    },
    describe: () => null,
  };
}

/**
 * No settings to show or send: golf's total against par takes its unplayed-round score from the
 * template, a composite total's weights are the contest's scoring profile, and a survivor's correct
 * picks and a squares box have none.
 */
const noSettingsUi: ScoringSettingsUi = {
  Fields: null,
  toValues: (_scoring, current) => current,
  parse: () => ({ scoring: null, error: null }),
  describe: () => null,
};

/**
 * Create contest's scoring settings, keyed by the contest's participant scoring definition.
 * Exhaustive over the definition ids, so a definition added to the shared registry fails the web
 * build until Create contest knows whether it takes settings.
 */
const SCORING_SETTINGS_UI: Readonly<Record<ParticipantScoringDefinitionId, ScoringSettingsUi>> = {
  STROKES_TO_PAR_TOTAL: noSettingsUi,
  FINISH_POSITION_POINTS: finishPositionPointsUi,
  KNOCKOUT_ROUND_POINTS: knockoutRoundPointsUi,
  COMPOSITE_TOTAL: noSettingsUi,
};

function isParticipantScoringDefinition(definition: ScoringDefinition): definition is ParticipantScoringDefinitionId {
  return definition in SCORING_SETTINGS_UI;
}

/**
 * The scoring settings Create and Edit contest offer for a setup's scoring (the chosen
 * template's or the contest's, from the API), or none before a template is chosen. A pick'em
 * offers its points for a correct pick; survivor and squares score by a definition with no
 * settings, so they offer none.
 */
export function scoringSettingsUiFor(scoring: ContestScoring | null): ScoringSettingsUi {
  if (scoring === null) {
    return noSettingsUi;
  }
  // A pick'em's correct picks carry settings; a survivor's carry none (the API's `scoring`).
  if (scoring.scoringDefinition === ScoringDefinition.CORRECT_PICK && scoring.settings !== null) {
    return correctPickUi(scoring.settings.pickBasis);
  }
  return isParticipantScoringDefinition(scoring.scoringDefinition)
    ? SCORING_SETTINGS_UI[scoring.scoringDefinition]
    : noSettingsUi;
}
