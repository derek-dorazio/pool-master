import type { SharedEnumName } from './display-strings/display-strings-module';

type OfSharedEnums<E extends SharedEnumName> = E;

/**
 * Which enums are refusals (#4404): each says why the API refuses a thing now, as a read answers it
 * and the write refuses by, and each value has the whole words a held control shows. Marked here
 * once; the shared pieces' `refusal` takes one of these and nothing else, so a status is never a
 * reason. A new refusal enum joins the list in the change that adds it.
 */
export type RefusalEnumName = OfSharedEnums<
  | 'LeagueChangeRefusal'
  | 'LeagueDeleteRefusal'
  | 'AccountDeleteRefusal'
  | 'InvitationSendRefusal'
  | 'SlotWindowRefusal'
  | 'SquadChangeRefusal'
  | 'SlotPicksRefusal'
  | 'PicksSubmitRefusal'
  | 'GameSidePickRefusal'
  | 'TiebreakerGuessRefusal'
  | 'ParticipantPickRefusal'
  | 'ContestEntryRefusal'
  | 'ContestOpeningReason'
  | 'PickPreviewRefusal'
  | 'EntryReminderBlock'
  | 'EventPageOfferRefusal'
  | 'LeagueOfferRefusal'
>;
