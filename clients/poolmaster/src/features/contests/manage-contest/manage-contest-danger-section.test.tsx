import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  bindManageContestMocks,
  manageContestMocks,
  primeMocks,
  renderAt,
} from '../test/manage-contest-scene';

bindManageContestMocks();
const {
  deleteContest: deleteContestMock,
} = manageContestMocks;

describe('Commissioner tools › Contests › one contest › Delete contest', () => {
  it('deletes a contest only after the confirm, then returns to the contest list', async () => {
    primeMocks();
    deleteContestMock.mockResolvedValue({ data: undefined });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-delete'));
    expect(await screen.findByTestId('contest-delete-dialog')).toBeInTheDocument();
    expect(deleteContestMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('contest-delete-confirm'));

    await waitFor(() => expect(deleteContestMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: { contestId: 'contest-1' } }),
    ));
    expect(await screen.findByTestId('contests-list-destination')).toBeInTheDocument();
  });

  it('keeps the delete dialog open with a message when the delete is refused', async () => {
    primeMocks();
    deleteContestMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR' } }, status: 500 });

    renderAt('/league/BIGDAWGS/admin/contests/contest-1');

    fireEvent.click(await screen.findByTestId('contest-delete'));
    fireEvent.click(await screen.findByTestId('contest-delete-confirm'));

    expect(await screen.findByTestId('contest-delete-dialog-error')).toHaveTextContent('We could not delete that contest. Please try again.');
    expect(screen.queryByTestId('contests-list-destination')).not.toBeInTheDocument();
  });
});
