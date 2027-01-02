import { formatContestTypeName, sportVocabulary } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { refusalOf } from '@/features/shared/ui';
import type { CreateContestSetUpPresetDto, CreateContestSetUpResponse, CreateContestSetUpStartDto } from '@/lib/api';
import { contestTypeRow } from '../contest-type-table';

/** Where the address keeps the format a contest is set up as: its card sets it, and the event list's pictures name it. */
export const FORMAT_PARAM = 'format';
/** Where the address keeps the preset a contest starts from: its card sets it, and an event email or a contest types page names it. */
export const PRESET_PARAM = 'template';
/** Where the address keeps the slot a contest starts at: its card sets it, and an event email's link names it. */
export const STARTING_SLOT_PARAM = 'slot';

/** A card for each contest type the API offers on the event, in its order: one that cannot be set up yet says what it waits for, and one the league already runs links to that contest. */
export function formatCards({ contestTypes, event }: CreateContestSetUpResponse, leagueCode: string) {
  const { participant } = sportVocabulary(event.sport);
  return contestTypes.map(({ contestType, existingContestId, setUpRefusal }) => {
    const { describe, icon } = contestTypeRow(contestType);
    return {
      value: contestType,
      label: formatContestTypeName(contestType),
      description: describe(participant),
      icon,
      refusal: refusalOf('ContestOpeningReason', setUpRefusal),
      link: existingContestId === null ? undefined : { label: displayString('page.contests.createSetupRunning'), to: pathTo('manageContest', { leagueCode, contestId: existingContestId }) },
    };
  });
}

/** A card for each preset of the chosen format, by the template's own name and description (#802). */
export function presetCards(presets: readonly CreateContestSetUpPresetDto[]) {
  return presets.map(({ description, name, templateId }) => ({ value: templateId, label: name, description }));
}

/** The preset Set up starts from while the address names none: the one the API calls the default. */
export function presetOpensOn(presets: readonly CreateContestSetUpPresetDto[]) {
  const named = presets.find(({ isDefault }) => isDefault);
  return named === undefined ? 'first' : { value: named.templateId };
}

/** The slots the chosen preset can start at, as the address holds them. */
export function startValues(starts: readonly CreateContestSetUpStartDto[]) {
  return starts.map(({ startingSlotId }) => ({ value: startingSlotId }));
}
