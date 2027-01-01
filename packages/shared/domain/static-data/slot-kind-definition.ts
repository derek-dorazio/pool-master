/**
 * Static data: the slot kind definitions (#4424). What each kind of competition slot IS, one entry
 * per `SlotKind`, loaded by the static adapter (`staticDefinitionReader`) and read through
 * `SlotKindDefinitionReader`. Read `README.md` beside this file before changing it.
 *
 * - Belongs here: a fact that is true of a kind of slot itself, the same for every league, and
 *   changes only with a deployment (whether a bracket chains it, who
 *   plays its match, whether a loss in it ends a team's run).
 * - Does not belong here: anything that can change while the app runs, or a fact about one
 *   league's or one Season's slot. Those are table rows (`SportLeagueCompetitionSlot`,
 *   `SportLeagueSeasonCompetitionSlot`). Nor words a member reads (display strings).
 * - To add a kind: add the member to `SlotKind`, and the compiler asks for its entry here with
 *   every fact. To add a fact: add the field to `SlotKindDefinition`, and the compiler asks for it
 *   on every entry.
 *
 * Do not import this list's value. Only the composition root does, to hand it to the adapter
 * (`packages/core-api/src/composition/definitions.ts`).
 */
import { SlotKind } from '@poolmaster/contract';
import type { SlotKindDefinition } from '../slot-kind-definition';

export const SLOT_KIND_DEFINITIONS = {
  [SlotKind.WEEK]: {
    code: SlotKind.WEEK,
    description: 'A week of a season\'s games, or a matchday of a tournament\'s group stage.',
    isChainRound: false,
    playedByLosers: false,
    sendsLosersOn: false,
    playsKnockoutRounds: false,
    playsBeforeKnockoutRounds: true,
    takesPoll: true,
    isWholeEvent: false,
  },
  [SlotKind.PLAY_IN]: {
    code: SlotKind.PLAY_IN,
    description: 'The games played for the last places of the main draw before it starts.',
    isChainRound: false,
    playedByLosers: false,
    sendsLosersOn: false,
    playsKnockoutRounds: true,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: false,
  },
  [SlotKind.ROUND_OF_64]: {
    code: SlotKind.ROUND_OF_64,
    description: 'A knockout round of 64 teams.',
    isChainRound: true,
    playedByLosers: false,
    sendsLosersOn: false,
    playsKnockoutRounds: true,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: false,
  },
  [SlotKind.ROUND_OF_32]: {
    code: SlotKind.ROUND_OF_32,
    description: 'A knockout round of 32 teams.',
    isChainRound: true,
    playedByLosers: false,
    sendsLosersOn: false,
    playsKnockoutRounds: true,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: false,
  },
  [SlotKind.ROUND_OF_16]: {
    code: SlotKind.ROUND_OF_16,
    description: 'A knockout round of 16 teams.',
    isChainRound: true,
    playedByLosers: false,
    sendsLosersOn: false,
    playsKnockoutRounds: true,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: false,
  },
  [SlotKind.QUARTERFINAL]: {
    code: SlotKind.QUARTERFINAL,
    description: 'The knockout round of eight teams.',
    isChainRound: true,
    playedByLosers: false,
    sendsLosersOn: false,
    playsKnockoutRounds: true,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: false,
  },
  [SlotKind.SEMIFINAL]: {
    code: SlotKind.SEMIFINAL,
    description: 'The knockout round of four teams, whose winners meet in the final.',
    isChainRound: true,
    playedByLosers: false,
    sendsLosersOn: true,
    playsKnockoutRounds: true,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: false,
  },
  [SlotKind.THIRD_PLACE]: {
    code: SlotKind.THIRD_PLACE,
    description: 'The match for third place, between the semifinals\' losers.',
    isChainRound: false,
    playedByLosers: true,
    sendsLosersOn: false,
    playsKnockoutRounds: false,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: false,
  },
  [SlotKind.FINAL]: {
    code: SlotKind.FINAL,
    description: 'The match that decides the champion.',
    isChainRound: true,
    playedByLosers: false,
    sendsLosersOn: false,
    playsKnockoutRounds: true,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: false,
  },
  [SlotKind.TOURNAMENT]: {
    code: SlotKind.TOURNAMENT,
    description: 'A whole tournament played as one event, such as a golf tournament or a race.',
    isChainRound: false,
    playedByLosers: false,
    sendsLosersOn: false,
    playsKnockoutRounds: true,
    playsBeforeKnockoutRounds: false,
    takesPoll: false,
    isWholeEvent: true,
  },
} as const satisfies Record<SlotKind, SlotKindDefinition>;
