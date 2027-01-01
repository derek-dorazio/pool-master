import type { SlotKind } from '@poolmaster/contract';

/**
 * What a kind of competition slot is: one object per `SlotKind`, holding every fact that is true
 * of the kind itself, the same for every sport and league, and changes only with a deployment
 * (#4424; `rules/domain-model-conventions-rules.md` §17 *A fixed set of facts is a definition,
 * read through a port*). A fact about one league's slot is a column on its slot definition
 * (`SportLeagueCompetitionSlot`), never a field here.
 *
 * How code gets one: a slot's seats, the slot a round or match is played in and an event's slot
 * definitions carry it (`kindDefinition`, attached by the adapter that reads them), and a function
 * takes the definition. Code that holds only a slot's kind asks `SlotKindDefinitionReader` in its
 * service.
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
  /**
   * Whether a slot of the kind plays knockout rounds (#2241): rounds a loss ends a team's run in,
   * which knockout round points score. A week of games or a group matchday is none, since a team
   * plays on after a loss; the third-place play-off is a match beside the bracket, no round of it.
   * A whole tournament holds an event's whole knockout (a tennis Slam).
   */
  readonly playsKnockoutRounds: boolean;
  /**
   * Whether a slot of the kind is played before any knockout round (#2971): a week of a season's
   * games, or a tournament's group matchday. What a contest's points for a win before the knockout
   * rounds score (`nonKnockoutWinPoints`). Not the opposite of `playsKnockoutRounds`: the
   * third-place play-off is neither, and scores nothing.
   */
  readonly playsBeforeKnockoutRounds: boolean;
  /**
   * Whether a slot of the kind takes a weekly poll where its league's feed sends one (#2165). The
   * half of `slotTakesPoll` a kind answers alone.
   */
  readonly takesPoll: boolean;
  /** Whether a slot of the kind is an event of its own, so it is never one of several slots of one event (#2010). */
  readonly isWholeEvent: boolean;
}
