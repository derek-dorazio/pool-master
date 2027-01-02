import { formatContestTypeName, LeagueOfferRefusal, SlotKind, type ContestType } from '@poolmaster/contract';
import { displayString, testSlotName } from '@poolmaster/contract/display-strings';
import { contestsRunningOnSlots, type RunningContestShape } from './contest-already-running';
import type { ContestConfigTemplate } from './contest-management-types';
import { gameScheduleNaming } from './match-games';
import type { SquaresGameChoice } from './squares';
import { resolveCoveredSeasonSlots, type CoverableSeasonSlot } from './template-coverage';
import { NAME_MAX_LENGTH } from './text-lengths';

/** A Game a contest of a preset can be played on, and the league's contest of the preset already on it. */
export interface ChosenGameChoice extends SquaresGameChoice {
  /** The contest createContest would refuse a second of on this Game; null while the Game is free. */
  existingContestId: string | null;
  /** The contest name Create contest starts from on this Game (`chosenGameSuggestedName`). */
  suggestedName: string;
}

/** The Games a contest played on one chosen Game can be set up on, for one league, event and preset (#4655). */
export interface ChosenGameChoices {
  games: ChosenGameChoice[];
  /** The first Game the league has not used, in choice order; null when none is left. */
  defaultGameId: string | null;
  /** Why no listed Game can be chosen; null while one can, or none is listed. */
  setUpRefusal: LeagueOfferRefusal | null;
}

/** The contest name Create contest suggests: what the contest is on, then its contest type. */
export function suggestedContestName(on: string, contestType: ContestType): string {
  return displayString('word.offeringName', { slots: on, contestType: formatContestTypeName(contestType) });
}

/**
 * The suggested name of a contest played on one chosen Game (#4681), so two contests on Games of
 * one round differ: its two teams, in the order a schedule names them. The final is its slot's
 * only match and everyone knows it by the slot's name, so it keeps that (`SlotKind.FINAL`, in any
 * sport's bracket), as does a Game with a team still to be decided. A series' Games after the first
 * add their number. A name longer than a contest's may be is the slot's instead.
 * Don't use for: a start's suggested name, which is on no Game (`ContestOffering.suggestedName`).
 */
function chosenGameSuggestedName(
  { game, match }: SquaresGameChoice,
  { contestType, slotName, teamNames }: { contestType: ContestType; slotName: string; /** By field row id. */ teamNames: ReadonlyMap<string, string> },
): string {
  const { isNeutralSite, sides } = gameScheduleNaming(game, match.sides);
  const [first, second] = sides.map((side) => teamNames.get(side.sportEventParticipantId ?? ''));
  const played = match.slot.slotKind === SlotKind.FINAL || first === undefined || second === undefined
    ? slotName
    : displayString(isNeutralSite ? 'word.gameNameVs' : 'word.gameNameAt', { first, second });
  const name = suggestedContestName(game.gameNumber === 1 ? played : displayString('word.seriesGameName', { name: played, n: game.gameNumber }), contestType);
  return name.length > NAME_MAX_LENGTH ? suggestedContestName(slotName, contestType) : name;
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
  { template, sportEventId, coverable, contests, games, teamNames }: {
    template: Pick<ContestConfigTemplate, 'id' | 'contestType' | 'coverageMode' | 'slots'>;
    sportEventId: string;
    /** The Season's slots playing the preset's listed definitions. */
    coverable: readonly (CoverableSeasonSlot & Parameters<typeof testSlotName>[0])[];
    /** The league's current contests. */
    contests: readonly RunningContestShape[];
    games: readonly SquaresGameChoice[];
    /** The event's teams by field row id, for each Game's suggested name. */
    teamNames: ReadonlyMap<string, string>;
  },
): ChosenGameChoices {
  const coverage = { coverageMode: template.coverageMode, slotDefinitionIds: template.slots.map((slot) => slot.id) };
  const choices = games.flatMap((choice): ChosenGameChoice[] => {
    const covered = resolveCoveredSeasonSlots(coverage, { sportEventIds: [sportEventId], seasonSlots: coverable, startingSlotId: choice.match.slot.seasonSlotId });
    const slot = coverable.find((each) => each.id === choice.match.slot.seasonSlotId);
    if ('problem' in covered || slot === undefined) return [];
    const { samePreset } = contestsRunningOnSlots(contests, {
      contestType: template.contestType,
      templateId: template.id,
      seasonSlotIds: covered.seasonSlotIds,
      sportEventRoundMatchGameId: choice.game.id,
    });
    return [{ ...choice, existingContestId: samePreset?.id ?? null, suggestedName: chosenGameSuggestedName(choice, { contestType: template.contestType, slotName: testSlotName(slot), teamNames }) }];
  });
  const free = choices.find((choice) => choice.existingContestId === null);
  return {
    games: choices,
    defaultGameId: free?.game.id ?? null,
    setUpRefusal: choices.length > 0 && free === undefined ? LeagueOfferRefusal.ALREADY_RUNNING : null,
  };
}
