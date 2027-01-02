import { render, screen } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ActionData } from './action-data';
import { actionOf } from './action-of';
import { Modal } from './modal-templates';
import { refusalOf } from './refusal';
import { RowActionsMenu } from './row-actions-menu';

function renderMenu(actions: ActionData[]) {
  return render(
    <MemoryRouter initialEntries={['/list']}>
      <Routes>
        <Route element={<RowActionsMenu actions={actions} label="Actions for Masters Pool" testId="row-actions" />} path="/list" />
        <Route element={<p>Opened page</p>} path="/opened" />
      </Routes>
    </MemoryRouter>,
  );
}

describe('RowActionsMenu', () => {
  it('shows no button when the row has no quick actions', () => {
    renderMenu([]);

    expect(screen.queryByRole('button', { name: 'Actions for Masters Pool' })).not.toBeInTheDocument();
  });

  it('opens from a button named for the row and runs the chosen action, then closes', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    renderMenu([actionOf.opens({ label: 'Delete', opens: onDelete, testId: 'row-delete', tone: 'danger' })]);

    await user.click(screen.getByRole('button', { name: 'Actions for Masters Pool' }));
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.getByText('Delete')).toHaveAttribute('data-tone', 'danger');

    await user.click(screen.getByTestId('row-delete'));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens a link action as a page in the app', async () => {
    const user = userEvent.setup();
    renderMenu([actionOf.goes({ label: 'View team page', testId: 'row-view', to: '/opened' })]);

    await user.click(screen.getByRole('button', { name: 'Actions for Masters Pool' }));
    expect(screen.getByRole('menuitem', { name: 'View team page' })).toHaveAttribute('href', '/opened');
    expect(screen.getByText('View team page')).not.toHaveAttribute('data-tone');

    await user.click(screen.getByTestId('row-view'));
    expect(await screen.findByText('Opened page')).toBeInTheDocument();
  });

  it('opens from the keyboard and moves through its items with the arrow keys', async () => {
    const user = userEvent.setup();
    renderMenu([
      actionOf.opens({ label: 'Resend', opens: vi.fn() }),
      actionOf.opens({ label: 'Cancel invite', opens: vi.fn(), tone: 'danger' }),
    ]);

    screen.getByRole('button', { name: 'Actions for Masters Pool' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Cancel invite' })).toHaveFocus();
  });

  it('mutes a refused action\'s name, says why, and lets the keyboard reach it without running it', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    renderMenu([actionOf.opens({ label: 'Delete', opens: onDelete, refusal: refusalOf('LeagueChangeRefusal', 'LEAGUE_INACTIVE'), testId: 'row-delete', tone: 'danger' })]);

    screen.getByRole('button', { name: 'Actions for Masters Pool' }).focus();
    await user.keyboard('{Enter}');
    const row = await screen.findByTestId('row-delete');
    expect(row).toHaveFocus();
    expect(row).toHaveAttribute('data-highlighted');
    expect(screen.getByText('Delete')).toHaveAttribute('data-muted', 'true');
    expect(screen.getByText('Delete')).not.toHaveAttribute('data-tone');
    expect(row).toHaveTextContent(/^Delete.+/);

    await user.keyboard('{Enter}');

    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  /** A page that opens its own dialog from a row's menu, as an Edit or a Details row does. */
  function RowWithDialog({ kind }: { kind: 'opens' | 'edit' }) {
    const [isOpen, setIsOpen] = useState(false);
    const open = () => setIsOpen(true);
    const action = kind === 'opens'
      ? actionOf.opens({ label: 'Details', opens: open, testId: 'row-open-dialog' })
      : actionOf.edit({ opens: open, testId: 'row-open-dialog' });
    return (
      <MemoryRouter>
        <RowActionsMenu actions={[action]} label="Actions for Masters Pool" testId="row-actions" />
        <Modal onOpenChange={setIsOpen} open={isOpen} title="Masters Pool">
          <button onClick={() => setIsOpen(false)} type="button">Done</button>
        </Modal>
      </MemoryRouter>
    );
  }

  /** Lets the frames the dialog waits on run. */
  async function settleFocus() {
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
  }

  it.each([
    ['opens', 'Escape'],
    ['opens', 'its own button'],
    ['edit', 'Escape'],
  ] as const)('gives the keyboard back to the row\'s "⋯" when a dialog a row of kind %s opened closes by %s', async (kind, closedBy) => {
    const user = userEvent.setup();
    render(<RowWithDialog kind={kind} />);

    await user.click(screen.getByRole('button', { name: 'Actions for Masters Pool' }));
    await user.click(await screen.findByTestId('row-open-dialog'));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());

    if (closedBy === 'Escape') await user.keyboard('{Escape}');
    else await user.click(screen.getByRole('button', { name: 'Done' }));
    await settleFocus();

    expect(screen.getByRole('button', { name: 'Actions for Masters Pool' })).toHaveFocus();
  });
});
