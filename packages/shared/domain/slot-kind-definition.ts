import type { SlotKind } from '@poolmaster/contract';

/**
 * What a kind of competition slot is: one object per `SlotKind`, holding every fact that is true
 * of the kind itself, the same for every sport and league, and changes only with a deployment
 * (#4424; `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition,
 * read through a port*). A fact about one league's slot is a column on its slot definition
 * (`SportLeagueCompetitionSlot`), never a field here.
 *
 * How code gets one: a slot's seats carry it (`SlotSeats.kindDefinition`, attached by the adapter
 * that reads them), and a function takes the definition. Code that holds only a slot's kind asks
 * `SlotKindDefinitionReader` in its service.
 *
 * To add a fact: add the field here, and the compiler names every entry of the list that lacks it.
 */
export interface SlotKindDefinition {
  /** Which kind this is. The key a table and the API hold; never the definition. */
  readonly code: SlotKind;
  /** What the kind is, in English, for agents and root admins. Not a display string: no member reads it. */
  readonly description: string;
  /** Whether a slot of the kind is in the chain of rounds a bracket links, each feeding the next (#2182). */
  readonly isChainRound: boolean;
  /**
   * Whether the kind's match is played by the semifinals' losers (#2353): its winner is neither
   * champion nor through to a further round, so standings and "rounds reached" pass it by.
   */
  readonly playedByLosers: boolean;
  /** Whether the kind's matches send their losers on to a match their losers play (#2353). */
  readonly sendsLosersOn: boolean;
}
