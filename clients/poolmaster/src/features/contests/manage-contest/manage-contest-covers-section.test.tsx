import { ContestType } from '@poolmaster/contract';
import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { buildContest } from '../test/contest-admin-fixtures';
import {
  bindManageContestMocks,
  primeMocks,
  renderAt,
} from '../test/manage-contest-scene';

bindManageContestMocks();

describe('Commissioner tools › Contests › one contest › what it covers', () => {
  it('lists every slot a contest covers in play order, named as the league names it, under Covers, in order', async () => {
    const [round] = buildContest().coveredSlots;
    primeMocks({
      contest: buildContest({
        contestType: ContestType.BRACKET,
        coveredSlots: [
          { ...round, seasonSlotId: 'slot-r16', key: 'ROUND_OF_16', name: null, slotKind: 'ROUND_OF_16' },
          { ...round, seasonSlotId: 'slot-qf', key: 'QUARTERFINAL', name: null, slotKind: 'QUARTERFINAL' },
          { ...round, seasonSlotId: 'slot-final', key: 'FINAL', name: 'Championship Game', slotKind: 'FINAL' },
        ],
      }),
    });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    const listed = within(await screen.findByRole('region', { name: 'Covers, in order' })).getAllByRole('listitem');
    expect(listed.map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^Round of 16.*1$/),
      expect.stringMatching(/^Quarterfinal.*2$/),
      expect.stringMatching(/^Championship Game.*3$/),
    ]);
  });

  it('lists no separate coverage section for a contest that covers one slot', async () => {
    primeMocks();

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    expect(await screen.findByTestId('manage-contest-event-row')).toHaveTextContent('The Masters');
    expect(screen.queryByTestId('manage-contest-slot-list')).not.toBeInTheDocument();
  });
});
