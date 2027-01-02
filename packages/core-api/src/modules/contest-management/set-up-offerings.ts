/**
 * What Create contest's Set up shows of each offering on its event (#4378), from the offerings as
 * read and the sets they pick from: which is its contest type's default, whether it needs a game
 * chosen, the tiers it picks from, and whether its picks can be previewed. Pure: the offerings
 * reader (`ContestOfferingsReader.ofEvent`) makes the one read of the sets.
 */
import {
  ContestOpening,
  contestSetChoice,
  LineupValue,
  pickPreviewRefusal,
  previewsFromTeamSet,
  tieredRosterChoices,
  type ContestConfigTemplate,
  type ContestOpeningReason,
  type ContestType,
  type ContestTypeDefinition,
  type PickPreviewRefusal,
} from '@poolmaster/shared/domain';
import { OWN_TEAM_SET, type ContestSetAsk } from '../events/event-set-slot-reader';
import type { ContestSet } from '../events/sport-event-tier-service';
import type { ContestOffering, CountedOffering, LeagueContestOffering, SetUpOffering } from './offerings';
import type { ContestCreateSportEventState } from './service';

/** A preset of a contest type Create contest's Set up can start from now: an active template, with each start a contest of it can have. */
export interface SetUpPreset extends Pick<ContestConfigTemplate, 'templateKey' | 'name' | 'description'> {
  templateId: string;
  /** Whether Set up starts from it when its contest type is chosen: one of each type's presets. */
  isDefault: boolean;
  /** Its offerings that can open now, soonest first. Never empty. */
  starts: LeagueContestOffering[];
}

/** A contest type offered on an event, as Create contest's Set up asks about it (#4569). */
export interface SetUpContestType {
  contestType: ContestType;
  /** Why no contest of it can be set up now: what its soonest offering waits for. Null when one can. */
  setUpRefusal: ContestOpeningReason | null;
  /** The league's contest already running one of its offerings on the event; null when it runs none. */
  existingContestId: string | null;
  needsGame: boolean;
  previewRefusal: PickPreviewRefusal | null;
  /** What can be set up now, in the templates' own order: empty exactly when the type is refused. */
  presets: SetUpPreset[];
}

/** A set Set up asks for: the one an offering that picks by tier picks from, or for a null offering the event's own team set, which a preview picks from. */
interface SetUpSetAsk extends ContestSetAsk {
  offering: Pick<ContestOffering, 'templateId' | 'startingSlotId'> | null;
}

/** The answer to an ask of Set up's (`SportEventTierService.contestSets`). */
export type SetUpSet = ContestSet & { ask: SetUpSetAsk };

/** What stands for a set nobody asked for, since nothing asked picks from it. */
const NO_SET: ContestSet = { tierSizes: [], isPriced: false };

/**
 * The sets to ask for, for one event's offerings: each offering's that picks by tier, by the slots
 * it covers, and the event's own team set when a preview would pick from it. None when no offering
 * reads a set.
 */
export function setUpSetAsks(sportEventId: string, offerings: readonly ContestOffering[]): SetUpSetAsk[] {
  const covered = offerings.flatMap((offering) => {
    const choice = offering.typeDefinition.picksBy === LineupValue.TIER
      ? contestSetChoice(offering.typeDefinition, offering.coveredSlotDefinitionIds)
      : null;
    return choice === null ? [] : [{ sportEventId, ...choice, offering }];
  });
  const previewed = offerings.some((offering) => previewsFromTeamSet(offering.typeDefinition));
  return previewed ? [...covered, { sportEventId, ...OWN_TEAM_SET, offering: null }] : covered;
}

/** The event's offerings with what Set up shows of each. `templates` are in their own order, and the offerings soonest first. */
export function setUpOfferingsOf(
  event: Pick<ContestCreateSportEventState, 'status' | 'participantCount'>,
  offerings: readonly CountedOffering[],
  templates: readonly Pick<ContestConfigTemplate, 'id' | 'isDefault'>[],
  sets: readonly SetUpSet[],
): SetUpOffering[] {
  const ownTeamSet = sets.find(({ ask }) => ask.offering === null) ?? NO_SET;
  const defaults = defaultOfferingsOf(offerings, templates);
  return offerings.map((offering) => {
    const { tierSizes } = sets.find(({ ask }) => ask.offering?.templateId === offering.templateId && ask.offering.startingSlotId === offering.startingSlotId) ?? NO_SET;
    return {
      ...offering,
      isDefault: defaults.has(offering),
      needsGame: offering.typeDefinition.playedOnOneGame,
      previewRefusal: pickPreviewRefusal(offering.typeDefinition, { status: event.status, participantCount: event.participantCount, ownTeamSet }),
      tierSet: offering.typeDefinition.picksBy === LineupValue.TIER ? { tierCount: tierSizes.length, tieredRosterChoices: tieredRosterChoices(tierSizes) } : null,
    };
  });
}

/**
 * The offering Set up starts each contest type from: of those that can open now, its default
 * template's, else its first template's in the templates' order, at that template's soonest start.
 * A contest type with none that can open has no default.
 */
function defaultOfferingsOf(offerings: readonly CountedOffering[], templates: readonly Pick<ContestConfigTemplate, 'id' | 'isDefault'>[]): ReadonlySet<CountedOffering> {
  const open = offerings.filter((offering) => offering.opening === ContestOpening.OPEN);
  const inTurn = [...templates.filter((template) => template.isDefault), ...templates.filter((template) => !template.isDefault)];
  const defaults = new Map<string, CountedOffering>();
  for (const template of inTurn) {
    const soonest = open.find((offering) => offering.templateId === template.id);
    if (soonest !== undefined && !defaults.has(soonest.contestType)) defaults.set(soonest.contestType, soonest);
  }
  return new Set(defaults.values());
}

/**
 * The contest types the offerings are of, as Set up lists them (#4569): in the contest type
 * definitions' order, each with why it cannot be set up yet or the presets it can be set up from,
 * and each preset with its starts. `offerings` are one event's (`setUpOfferingsOf`), soonest
 * first, with what the league already runs on each's slots; `templates` are in their own order.
 * A start that waits is left out of a type that can be set up by another.
 */
export function setUpContestTypesOf(
  offerings: readonly LeagueContestOffering[],
  templates: readonly Pick<ContestConfigTemplate, 'id' | 'templateKey' | 'name' | 'description'>[],
  definitions: readonly Pick<ContestTypeDefinition, 'code'>[],
): SetUpContestType[] {
  return definitions.flatMap(({ code: contestType }) => {
    const ofType = offerings.filter((offering) => offering.contestType === contestType);
    const [soonest] = ofType;
    if (soonest === undefined) return [];
    const open = ofType.filter((offering) => offering.opening === ContestOpening.OPEN);
    return [{
      contestType,
      setUpRefusal: open.length > 0 ? null : waitOf(soonest),
      existingContestId: ofType.find((offering) => offering.existingContestId !== null)?.existingContestId ?? null,
      // What the type is and what the event has ready decide these two, so each of its offerings says the same.
      needsGame: soonest.needsGame,
      previewRefusal: soonest.previewRefusal,
      presets: templates.flatMap((template) => {
        const starts = open.filter((offering) => offering.templateId === template.id);
        return starts.length === 0 ? [] : [{
          templateId: template.id,
          templateKey: template.templateKey,
          name: template.name,
          description: template.description,
          isDefault: starts.some((offering) => offering.isDefault),
          starts,
        }];
      }),
    }];
  });
}

/** What an offering that cannot open yet waits for: every wait names its reason (`eventOpening`, `checkedAgainstEvents`). */
function waitOf({ templateId, startingSlotId, openingReason }: SetUpOffering): ContestOpeningReason {
  if (openingReason === null) throw new Error(`The offering of template ${templateId} at slot ${startingSlotId} waits with no reason.`);
  return openingReason;
}
