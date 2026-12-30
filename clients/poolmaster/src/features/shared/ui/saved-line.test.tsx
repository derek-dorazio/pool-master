import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { apiSaveOnPress, useWrite } from '@/lib/api-writes';
import { SavedLine } from './saved-line';

type PickRequest = { path: { entryId: string }; body: { team: string } };

type Answers = { saved: () => void; refused: () => void };
const waiting: Answers[] = [];

/** The press now at the API, which the test answers; it is taken once, so the next press is a new one. */
async function pressAtTheApi(): Promise<Answers> {
  return waitFor(() => {
    const press = waiting.shift();
    if (press === undefined) throw new Error('No press has reached the API yet');
    return press;
  });
}

/** Stands in for a generated `xMutation`; each press waits for the test to answer it. */
const pickMutation = () => ({
  mutationFn: (request: PickRequest) => new Promise<{ team: string }>((resolve, reject) => {
    waiting.push({ saved: () => resolve({ team: request.body.team }), refused: () => reject(new Error('That game has started.')) });
  }),
});

const savePickWrite = apiSaveOnPress(pickMutation, {
  invalidates: () => [],
  toastWhen: () => null,
  log: { feature: 'saved-line-test', action: 'pick.save' },
});

function Picks() {
  const save = useWrite(savePickWrite);
  return (
    <>
      <button onClick={() => void save.run({ path: { entryId: 'entry-1' }, body: { team: 'Duke' } })} type="button">Duke</button>
      <SavedLine savedInPlace={save.savedInPlace} testId="saved" />
      {save.error ? <p role="alert">{save.error.message}</p> : null}
    </>
  );
}

function renderPicks() {
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(<QueryClientProvider client={queryClient}><Picks /></QueryClientProvider>);
}

const clearPickWrite = apiSaveOnPress(pickMutation, {
  invalidates: () => [],
  toastWhen: () => null,
  log: { feature: 'saved-line-test', action: 'pick.clear' },
});

/** A choice that is two operations: one line for both writes. */
function Toggle() {
  const pick = useWrite(savePickWrite);
  const clear = useWrite(clearPickWrite);
  return (
    <>
      <button onClick={() => void pick.run({ path: { entryId: 'entry-1' }, body: { team: 'Duke' } })} type="button">Pick</button>
      <button onClick={() => void clear.run({ path: { entryId: 'entry-1' }, body: { team: 'Duke' } })} type="button">Clear</button>
      <SavedLine savedInPlace={[pick.savedInPlace, clear.savedInPlace]} testId="saved" />
      {clear.error ? <p role="alert">{clear.error.message}</p> : null}
    </>
  );
}

describe('SavedLine beside choices that save on a press', () => {
  beforeEach(() => {
    waiting.length = 0;
  });

  it('is an empty status line before any press, so a screen reader hears "Saved" arrive', () => {
    renderPicks();

    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('says Saved once a press is saved, and clears when the next press starts', async () => {
    renderPicks();

    fireEvent.click(screen.getByRole('button', { name: 'Duke' }));
    expect(screen.getByTestId('saved')).toHaveTextContent('');
    (await pressAtTheApi()).saved();
    await waitFor(() => expect(screen.getByTestId('saved')).toHaveTextContent('Saved'));

    fireEvent.click(screen.getByRole('button', { name: 'Duke' }));
    await waitFor(() => expect(screen.getByTestId('saved')).toHaveTextContent(''));
  });

  it('does not say Saved after a refused press, and drops an earlier Saved when a later press is refused', async () => {
    renderPicks();

    fireEvent.click(screen.getByRole('button', { name: 'Duke' }));
    (await pressAtTheApi()).saved();
    await waitFor(() => expect(screen.getByTestId('saved')).toHaveTextContent('Saved'));

    fireEvent.click(screen.getByRole('button', { name: 'Duke' }));
    await waitFor(() => expect(screen.getByTestId('saved')).toHaveTextContent(''));
    (await pressAtTheApi()).refused();
    expect(await screen.findByRole('alert')).toHaveTextContent('That game has started.');
    expect(screen.getByTestId('saved')).not.toHaveTextContent('Saved');
  });

  it('with two writes behind one line, shows the state of the write that ran last: a refused clear ends the Saved a pick left', async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><Toggle /></QueryClientProvider>);

    fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
    (await pressAtTheApi()).saved();
    await waitFor(() => expect(screen.getByTestId('saved')).toHaveTextContent('Saved'));

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(screen.getByTestId('saved')).toHaveTextContent(''));
    (await pressAtTheApi()).refused();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('saved')).toHaveTextContent('');

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    (await pressAtTheApi()).saved();
    await waitFor(() => expect(screen.getByTestId('saved')).toHaveTextContent('Saved'));
  });
});
