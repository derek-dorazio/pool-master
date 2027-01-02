import { SeasonSlotStatus } from '@poolmaster/contract';
import { displayString, testSlotName } from '@poolmaster/contract/display-strings';
import { actionOf, refusalOf, type ActionData } from '@/features/shared/ui';
import { seasonReads } from '@/features/contests/use-sport-league-seasons';
import {
  listEventSlotStatusMovesOptions,
  setEventSlotStatusMutation,
  type ListEventSlotStatusMovesResponse,
  type SetEventSlotStatusData,
  type SlotStatusMoveConsequenceDto,
  type SportLeagueSeasonCompetitionSlotDto,
} from '@/lib/api';
import { apiWrite, askedConsequence } from '@/lib/api-writes';
import { SLOT_STATUS_MOVE_WORDS, slotStatusMoveText } from './slot-status-move-text';
import { fieldWriteKeys } from './use-sport-event';

type MoveStatus = SlotStatusMoveConsequenceDto['toStatus'];
type MoveRequest = Pick<SetEventSlotStatusData, 'body' | 'path'>;

/** What the move will do now, by the API's own counts (#3300); null where the slot no longer takes it. */
const moveConsequence = askedConsequence({
  read: ({ body, path }: MoveRequest) => ({
    ...listEventSlotStatusMovesOptions({ path }),
    select: ({ moves }: ListEventSlotStatusMovesResponse) => moves.find(({ toStatus }) => toStatus === body.toStatus) ?? null,
  }),
  words: (consequence) => (consequence === null
    ? { lead: displayString('page.rootAdmin.slotMoveGone'), notOffered: displayString('page.rootAdmin.slotMoveGoneNext') }
    : { lead: slotStatusMoveText(consequence) }),
});

/** One move's write: each has its own question, in its own words. */
function statusWrite(toStatus: MoveStatus, tone: 'danger' | 'default') {
  const words = SLOT_STATUS_MOVE_WORDS[toStatus];
  return apiWrite(setEventSlotStatusMutation, {
    // The Seasons carry the slot's and its event's status, and the phase's with them.
    invalidates: (_answer, { path }) => [...fieldWriteKeys(path.eventId), ...seasonReads()],
    asks: {
      title: (_request, { slotName }: { slotName: string }) => words.title(slotName),
      consequence: moveConsequence,
      confirmLabel: words.confirm,
      cancelLabel: words.dismiss,
      tone,
    },
    refused: { fallback: displayString('page.rootAdmin.slotMoveNotSaved') },
    log: { feature: 'root-admin-season-slots', action: 'event.slot.status.set' },
  });
}

const STATUS_WRITES = {
  [SeasonSlotStatus.IN_PROGRESS]: statusWrite(SeasonSlotStatus.IN_PROGRESS, 'default'),
  [SeasonSlotStatus.COMPLETED]: statusWrite(SeasonSlotStatus.COMPLETED, 'default'),
  [SeasonSlotStatus.CANCELLED]: statusWrite(SeasonSlotStatus.CANCELLED, 'danger'),
} as const satisfies Record<MoveStatus, unknown>;

/** Which of a slot's own dialogs a row's menu opens. */
export type SeasonSlotDialogKind = 'window' | 'seeds' | 'games';

/**
 * What a root admin can do to a Season slot, for its row's "⋯" on the Season tab: the status moves
 * the API offers now, each asking first with what it will do; its date window, held with the
 * API's reason while it is locked; its bracket seeds; and the feed games it holds. A slot takes
 * the dialogs its league's provider places it by, as the API says.
 */
export function seasonSlotActions(slot: SportLeagueSeasonCompetitionSlotDto, open: (kind: SeasonSlotDialogKind) => void): ActionData[] {
  const { allowedStatusMoves, bracketSeatCount, id, placedByConfirmedGames, placedByWindow, sportEventId, windowRefusal } = slot;
  const testId = (action: string) => `root-admin-league-season-slot-${id}-${action}`;
  return [
    ...(sportEventId === null ? [] : allowedStatusMoves.map((toStatus) => actionOf.runs({
      label: SLOT_STATUS_MOVE_WORDS[toStatus].name,
      action: {
        write: STATUS_WRITES[toStatus],
        request: { path: { eventId: sportEventId, seasonSlotId: id }, body: { toStatus } },
        shown: { slotName: testSlotName(slot) },
      },
      testId: testId(`set-${toStatus.toLowerCase()}`),
    }))),
    ...(placedByWindow
      ? [actionOf.opens({ label: displayString('page.rootAdmin.seasonSlotWindow'), opens: () => open('window'), refusal: refusalOf('SlotWindowRefusal', windowRefusal), testId: testId('window') })]
      : []),
    ...(bracketSeatCount === 0 ? [] : [actionOf.opens({ label: displayString('page.rootAdmin.seasonSlotSeeds'), opens: () => open('seeds'), testId: testId('seeds') })]),
    ...(placedByConfirmedGames ? [actionOf.opens({ label: displayString('page.rootAdmin.seasonSlotGames'), opens: () => open('games'), testId: testId('games') })] : []),
  ];
}
