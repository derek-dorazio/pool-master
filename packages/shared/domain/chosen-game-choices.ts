import { LeagueOfferRefusal } from '@poolmaster/contract';
import { contestsRunningOnSlots, type RunningContestShape } from './contest-already-running';
import type { ContestConfigTemplate } from './contest-management-types';
import type { SquaresGameChoice } from './squares';
import { resolveCoveredSeasonSlots, type CoverableSeasonSlot } from './template-coverage';

/** A Game a contest of a preset can be played on, and the league's contest of the preset already on it. */
export interface ChosenGameChoice extends SquaresGameChoice {
  /** The contest createContest would refuse a second of on this Game; null while the Game is free. */
  existingContestId: string | null;
}

/** The Games a contest played on one chosen Game can be set up on, for one league, event and preset (#4655). */
export interface ChosenGameChoices {
  games: ChosenGameChoice[];
  /** The first Game the league has not used, in choice order; null when none is left. */
  defaultGameId: string | null;
  /** Why no listed Game can be chosen; null while one can, or none is listed. */
  setUpRefusal: LeagueOfferRefusal | null;
}

/**
 * Marks each Game a preset's contest can be played on with the league's contest already on it, and
 * picks the one Create contest starts on (#4655): the one owner of that default. A Game is covered
 * as createContest covers it (from its own slot, `resolveCoveredSeasonSlots`), and is used by the
 * rule it refuses by (`contestsRunningOnSlots`: the same preset, slots and Game), so every Game
 * marked used is refused there and the default is not. A Game in a slot the preset does not cover
 * is left out. `games` come in choice order (`inSquaresChoiceOrder`) and keep it.
 * Don't use for: whether an event page's offer on a slot is taken (use `isOfferingTaken`).
 */
export function chosenGameChoicesOf(
  { template, sportEventId, coverable, contests, games }: {
    template: Pick<ContestConfigTemplate, 'id' | 'contestType' | 'coverageMode' | 'slots'>;
    sportEventId: string;
    /** The Season's slots playing the preset's listed definitions. */
    coverable: readonly CoverableSeasonSlot[];
    /** The league's current contests. */
    contests: readonly RunningContestShape[];
    games: readonly SquaresGameChoice[];
  },
): ChosenGameChoices {
  const coverage = { coverageMode: template.coverageMode, slotDefinitionIds: template.slots.map((slot) => slot.id) };
  const choices = games.flatMap((choice): ChosenGameChoice[] => {
    const covered = resolveCoveredSeasonSlots(coverage, { sportEventIds: [sportEventId], seasonSlots: coverable, startingSlotId: choice.match.slot.seasonSlotId });
    if ('problem' in covered) return [];
    const { samePreset } = contestsRunningOnSlots(contests, {
      contestType: template.contestType,
      templateId: template.id,
      seasonSlotIds: covered.seasonSlotIds,
      sportEventRoundMatchGameId: choice.game.id,
    });
    return [{ ...choice, existingContestId: samePreset?.id ?? null }];
  });
  const free = choices.find((choice) => choice.existingContestId === null);
  return {
    games: choices,
    defaultGameId: free?.game.id ?? null,
    setUpRefusal: choices.length > 0 && free === undefined ? LeagueOfferRefusal.ALREADY_RUNNING : null,
  };
}
