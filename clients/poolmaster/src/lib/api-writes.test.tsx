import { QueryClient, QueryClientProvider, queryOptions, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useLayoutEffect, useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { apiSaveOnPress, apiStep, apiWrite, useWrite } from './api-writes';
import { ApiError } from './errors';
import { getShownToasts } from './toast-store';
import { refusedByTheApi } from '@/test/refused-by-the-api';

const { logged } = vi.hoisted(() => ({ logged: [] as unknown[] }));

vi.mock('./logger', () => {
  const keep = (payload: unknown) => { logged.push(payload); };
  const logger = { debug: keep, info: keep, warn: keep, error: keep, fatal: keep, child: () => logger };
  return { getLogger: () => logger };
});

type TeamRequest = { path: { teamId: string }; body: { name: string } };
type TeamAnswer = { team: { id: string; name: string } };

/** Stands in for a generated `xMutation`: module-level, and the request arrives only as its variables. */
function generatedMutation(send: (request: TeamRequest) => Promise<TeamAnswer>) {
  return () => ({ mutationFn: send });
}

const savesTheName = (request: TeamRequest): Promise<TeamAnswer> =>
  Promise.resolve({ team: { id: request.path.teamId, name: request.body.name.trim() } });

const teamRead = (teamId: string) => queryOptions({
  queryKey: ['getTeam', { path: { teamId } }],
  queryFn: (): Promise<TeamAnswer> => Promise.resolve({ team: { id: teamId, name: 'as the server has it' } }),
});
const teamListKey = ['listTeams'];
const log = { feature: 'api-writes-test', action: 'team.rename' };

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

function within(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

const request: TeamRequest = { path: { teamId: 'team-1' }, body: { name: ' Big Dawgs ' } };

describe('useWrite runs one defined write', () => {
  it('a saved run answers the API\'s answer, marks the named reads stale and shows the confirmation once', async () => {
    const queryClient = newClient();
    queryClient.setQueryData(teamListKey, ['old list']);
    const write = apiWrite(generatedMutation(savesTheName), {
      invalidates: () => [teamListKey],
      saved: (answer) => ({ title: `${answer.team.name} saved`, tone: 'success' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(queryClient) });

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request); });

    expect(outcome).toEqual({ saved: true, answer: { team: { id: 'team-1', name: 'Big Dawgs' } } });
    expect(queryClient.getQueryState(teamListKey)?.isInvalidated).toBe(true);
    expect(getShownToasts().map((toast) => toast.title)).toEqual(['Big Dawgs saved']);
    expect(result.current.error).toBeNull();
  });

  it('each successful run shows its confirmation once, so two saves show two', async () => {
    const write = apiWrite(generatedMutation(savesTheName), { invalidates: () => [], saved: () => ({ title: 'Team saved' }), log });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    await act(async () => { await result.current.run(request); });
    await act(async () => { await result.current.run(request); });

    expect(getShownToasts()).toHaveLength(2);
  });

  it('fills the read the answer is the whole data of, without asking the API again', async () => {
    const queryClient = newClient();
    const write = apiWrite(generatedMutation(savesTheName), {
      invalidates: () => [],
      caches: (answer, sent, fill) => [fill(teamRead(sent.path.teamId), answer)],
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(queryClient) });

    await act(async () => { await result.current.run(request); });

    expect(queryClient.getQueryData(teamRead('team-1').queryKey)).toEqual({ team: { id: 'team-1', name: 'Big Dawgs' } });
  });

  it('merges a partial answer into every cached read of the operation asked with the named values, and into no other', async () => {
    const queryClient = newClient();
    type Roster = { players: string[] };
    const rosterOptions = (options: { path: { teamId: string }; query?: { week?: string } }) =>
      queryOptions({ queryKey: ['getRoster', options], queryFn: (): Promise<Roster> => Promise.resolve({ players: [] }) });
    const weekOne = rosterOptions({ path: { teamId: 'team-1' }, query: { week: '1' } });
    const everyWeek = rosterOptions({ path: { teamId: 'team-1' } });
    const otherTeam = rosterOptions({ path: { teamId: 'team-2' }, query: { week: '1' } });
    queryClient.setQueryData(weekOne.queryKey, { players: ['a'] });
    queryClient.setQueryData(everyWeek.queryKey, { players: ['a', 'b'] });
    queryClient.setQueryData(otherTeam.queryKey, { players: ['z'] });
    const write = apiWrite(generatedMutation(savesTheName), {
      invalidates: () => [],
      caches: (answer, sent, _fill, merge) => [
        merge(rosterOptions, { path: { teamId: sent.path.teamId } }, (roster) => ({ players: [...roster.players, answer.team.name] })),
      ],
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(queryClient) });

    await act(async () => { await result.current.run(request); });

    expect(queryClient.getQueryData(weekOne.queryKey)).toEqual({ players: ['a', 'Big Dawgs'] });
    expect(queryClient.getQueryData(everyWeek.queryKey)).toEqual({ players: ['a', 'b', 'Big Dawgs'] });
    expect(queryClient.getQueryData(otherTeam.queryKey)).toEqual({ players: ['z'] });
  });

  it('a merged answer leaves a read that has not answered yet with nothing, so its own answer fills it', async () => {
    const queryClient = newClient();
    type Roster = { players: string[] };
    const rosterOptions = (options: { path: { teamId: string } }) =>
      queryOptions({ queryKey: ['getRoster', options], queryFn: () => new Promise<Roster>(() => undefined) });
    const asked = rosterOptions({ path: { teamId: 'team-1' } });
    // The read is on its way and never answers here; the merge cancels it, which rejects it.
    void queryClient.query(asked).catch(() => undefined);
    const next = vi.fn((roster: Roster) => roster);
    const write = apiWrite(generatedMutation(savesTheName), {
      invalidates: () => [],
      caches: (_answer, sent, _fill, merge) => [merge(rosterOptions, { path: { teamId: sent.path.teamId } }, next)],
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(queryClient) });

    await act(async () => { await result.current.run(request); });

    expect(next).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(asked.queryKey)).toBeUndefined();
  });

  it('a read of the filled entry that left before the save does not put its older answer back', async () => {
    const queryClient = newClient();
    let answerOldRead: (answer: TeamAnswer) => void = () => undefined;
    const read = queryOptions({
      queryKey: ['getTeam', { path: { teamId: 'team-1' } }],
      queryFn: () => new Promise<TeamAnswer>((resolve) => { answerOldRead = resolve; }),
    });
    // A poll leaves for the server before the save does.
    void queryClient.query(read).catch(() => undefined);
    const write = apiWrite(generatedMutation(savesTheName), {
      invalidates: () => [],
      caches: (answer, _sent, fill) => [fill(read, answer)],
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(queryClient) });

    await act(async () => { await result.current.run(request); });
    // The poll's answer, read before the save, arrives after it.
    await act(async () => {
      answerOldRead({ team: { id: 'team-1', name: 'old' } });
      await Promise.resolve();
    });

    expect(queryClient.getQueryData(read.queryKey)).toEqual({ team: { id: 'team-1', name: 'Big Dawgs' } });
  });

  it('answers once the API does, with the reads marked stale and the confirmation showing, and stays pending until the re-reads are back', async () => {
    const queryClient = newClient();
    let answerReread: (list: string[]) => void = () => undefined;
    let reads = 0;
    function ShowsTheList() {
      useQuery({
        queryKey: teamListKey,
        queryFn: () => {
          reads += 1;
          // The first read answers; the re-read after the save is held.
          return reads === 1 ? Promise.resolve(['first']) : new Promise<string[]>((resolve) => { answerReread = resolve; });
        },
      });
      return null;
    }
    const write = apiWrite(generatedMutation(savesTheName), { invalidates: () => [teamListKey], saved: () => ({ title: 'Team saved' }), log });
    const { result } = renderHook(() => useWrite(write), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}><ShowsTheList />{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(queryClient.getQueryData(teamListKey)).toEqual(['first']));

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request); });

    expect(outcome?.saved).toBe(true);
    expect(queryClient.getQueryState(teamListKey)?.isInvalidated).toBe(true);
    expect(getShownToasts().map((toast) => toast.title)).toEqual(['Team saved']);
    expect(reads).toBe(2);
    // TanStack tells the hook on its own timer, so the render follows.
    await waitFor(() => expect(result.current.isPending).toBe(true));

    await act(async () => {
      answerReread(['second']);
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.isPending).toBe(false));
  });

  it('is over for a save on a press when the API answers, saying Saved, while the read it made stale is still being read again', async () => {
    const queryClient = newClient();
    let answerReread: (list: string[]) => void = () => undefined;
    let reads = 0;
    function ShowsTheList() {
      useQuery({
        queryKey: teamListKey,
        queryFn: () => {
          reads += 1;
          // The first read answers; the re-read after the save is held.
          return reads === 1 ? Promise.resolve(['first']) : new Promise<string[]>((resolve) => { answerReread = resolve; });
        },
      });
      return null;
    }
    const write = apiSaveOnPress(generatedMutation(savesTheName), { caches: () => [], invalidates: () => [teamListKey], toastWhen: () => null, log });
    const { result } = renderHook(() => useWrite(write), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}><ShowsTheList />{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(queryClient.getQueryData(teamListKey)).toEqual(['first']));

    await act(async () => { await result.current.run(request); });

    // The re-read has started and not answered, and the save is over all the same.
    expect(reads).toBe(2);
    await waitFor(() => expect(result.current.savedInPlace.isShown).toBe(true));
    expect(result.current.isPending).toBe(false);
    expect(queryClient.getQueryData(teamListKey)).toEqual(['first']);

    await act(async () => {
      answerReread(['second']);
      await Promise.resolve();
    });
    await waitFor(() => expect(queryClient.getQueryData(teamListKey)).toEqual(['second']));
  });

  it('logs the ids a request\'s path names and nothing else of the request', async () => {
    logged.length = 0;
    const revoke = apiWrite(
      () => ({ mutationFn: (_sent: { path: { id: string; squadId: string; code: string }; query: { token: string }; body: { name: string } }) => Promise.resolve({ revoked: true }) }),
      { invalidates: () => [], saved: () => ({ title: 'Link cancelled' }), log },
    );
    const { result } = renderHook(() => useWrite(revoke), { wrapper: within(newClient()) });

    await act(async () => {
      await result.current.run({ path: { id: 'league-1', squadId: 'team-1', code: 'JOIN-ME-1234' }, query: { token: 'secret-token' }, body: { name: 'Private' } });
    });

    expect(logged).toEqual([
      expect.objectContaining({ action: 'team.rename.started', data: { id: 'league-1', squadId: 'team-1' } }),
      expect.objectContaining({ action: 'team.rename.succeeded', data: { id: 'league-1', squadId: 'team-1' } }),
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/JOIN-ME-1234|secret-token|Private/);
  });

  it('hands the confirmation the words only the pressed row carries', async () => {
    const write = apiWrite(generatedMutation(savesTheName), {
      invalidates: () => [],
      saved: (_answer, _sent, shown: { ownerName: string }) => ({ title: `Saved for ${shown.ownerName}` }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    await act(async () => { await result.current.run(request, { ownerName: 'Dana' }); });

    expect(getShownToasts().map((toast) => toast.title)).toEqual(['Saved for Dana']);
  });

  it('a refused write resolves as not saved, keeps the refusal in error, shows no confirmation and reads again what the screen may now show wrongly', async () => {
    const queryClient = newClient();
    queryClient.setQueryData(teamRead('team-1').queryKey, { team: { id: 'team-1', name: 'shown on screen' } });
    queryClient.setQueryData(teamListKey, ['list']);
    const refusal = new ApiError({ error: { code: 'LEAGUE_CODE_CONFLICT', kind: 'CONFLICT', message: 'taken' } });
    const write = apiWrite(generatedMutation(() => Promise.reject(refusal)), {
      invalidates: () => [teamListKey],
      rereadsWhenRefused: (sent) => [teamRead(sent.path.teamId).queryKey],
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(queryClient) });

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request); });

    expect(outcome).toMatchObject({ saved: false, error: refusal });
    await waitFor(() => expect(result.current.error).toBe(refusal));
    expect(getShownToasts()).toHaveLength(0);
    expect(queryClient.getQueryState(teamRead('team-1').queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(teamListKey)?.isInvalidated).toBe(false);
  });

  it('a write that never reaches the API resolves as not saved too, with the failure in error', async () => {
    const offline = new TypeError('Failed to fetch');
    const write = apiWrite(generatedMutation(() => Promise.reject(offline)), { invalidates: () => [], saved: () => ({ title: 'Team saved' }), log });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request); });

    expect(outcome).toEqual({ saved: false, error: offline, refusal: 'That did not go through. Try again.' });
    await waitFor(() => expect(result.current.error).toBe(offline));
  });

  it('says to try again when a save is turned away by a rate limit with no words of its own, as a read does, since the next try may work', async () => {
    const write = apiWrite(generatedMutation(() => Promise.reject(refusedByTheApi('RATE_LIMIT'))), { invalidates: () => [], saved: () => ({ title: 'Team saved' }), log });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request); });

    expect(outcome).toMatchObject({ saved: false, refusal: 'That did not go through. Try again.' });
  });

  it('words a refusal from the refused run\'s own request and shown words when the definition\'s refusal is a function, in the outcome and on the hook', async () => {
    const write = apiWrite<TeamAnswer, TeamRequest, { owner: string }>(generatedMutation(() => Promise.reject(refusedByTheApi())), {
      invalidates: () => [],
      refused: (sent, shown) => ({ fallback: `${shown.owner} could not rename ${sent.path.teamId}.` }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request, { owner: 'Dana' }); });

    expect(outcome).toMatchObject({ saved: false, refusal: 'Dana could not rename team-1.' });
    await waitFor(() => expect(result.current.refusal).toBe('Dana could not rename team-1.'));
  });

  it('reset forgets a failed run, so a dialog opened again starts clean', async () => {
    const write = apiWrite(generatedMutation(() => Promise.reject(new Error('no'))), { invalidates: () => [], saved: () => ({ title: 'Team saved' }), log });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });
    await act(async () => { await result.current.run(request); });
    await waitFor(() => expect(result.current.error).not.toBeNull());

    act(() => result.current.reset());

    await waitFor(() => expect(result.current.error).toBeNull());
  });

  it('an optimistic change shows before the API answers and is taken back when the write fails', async () => {
    const queryClient = newClient();
    const key = teamRead('team-1').queryKey;
    queryClient.setQueryData(key, { team: { id: 'team-1', name: 'before' } });
    let refuse: (reason: Error) => void = () => undefined;
    const held = new Promise<TeamAnswer>((_resolve, reject) => { refuse = reject; });
    const write = apiWrite(generatedMutation(() => held), {
      invalidates: () => [],
      before: (client, sent) => {
        const was = client.getQueryData(key);
        client.setQueryData(key, { team: { id: sent.path.teamId, name: sent.body.name } });
        return Promise.resolve(() => { client.setQueryData(key, was); });
      },
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(queryClient) });

    let running: Promise<unknown> = Promise.resolve();
    act(() => { running = result.current.run(request); });
    await waitFor(() => expect(queryClient.getQueryData(key)).toEqual({ team: { id: 'team-1', name: ' Big Dawgs ' } }));
    refuse(new Error('refused'));
    await act(async () => { await running; });

    expect(queryClient.getQueryData(key)).toEqual({ team: { id: 'team-1', name: 'before' } });
  });

  it('two writes on one screen keep their own pending state and error', async () => {
    let finishFirst: (answer: TeamAnswer) => void = () => undefined;
    const first = apiWrite(generatedMutation(() => new Promise<TeamAnswer>((resolve) => { finishFirst = resolve; })), { invalidates: () => [], saved: () => ({ title: 'First saved' }), log });
    const second = apiWrite(generatedMutation(() => Promise.reject(new Error('second refused'))), { invalidates: () => [], saved: () => ({ title: 'Second saved' }), log });
    const { result } = renderHook(() => ({ first: useWrite(first), second: useWrite(second) }), { wrapper: within(newClient()) });

    let running: Promise<unknown> = Promise.resolve();
    act(() => { running = result.current.first.run(request); });
    await act(async () => { await result.current.second.run(request); });

    await waitFor(() => expect(result.current.second.error?.message).toBe('second refused'));
    expect(result.current.first.isPending).toBe(true);
    expect(result.current.first.error).toBeNull();
    expect(result.current.second.isPending).toBe(false);

    finishFirst({ team: { id: 'team-1', name: 'Big Dawgs' } });
    await act(async () => { await running; });
    await waitFor(() => expect(result.current.first.isPending).toBe(false));
  });

  it('a step refreshes its reads and says nothing', async () => {
    const queryClient = newClient();
    queryClient.setQueryData(teamListKey, ['list']);
    const step = apiStep(generatedMutation(savesTheName), { invalidates: () => [teamListKey], log });
    const { result } = renderHook(() => useWrite(step), { wrapper: within(queryClient) });

    await act(async () => { await result.current.run(request); });

    expect(queryClient.getQueryState(teamListKey)?.isInvalidated).toBe(true);
    expect(getShownToasts()).toHaveLength(0);
  });
});

describe('a write sends what the pressed render shows (#3613)', () => {
  const sent = vi.fn<(name: string) => void>();
  const write = apiWrite(generatedMutation((asked) => {
    sent(asked.body.name);
    return savesTheName(asked);
  }), { invalidates: () => [], saved: () => ({ title: 'Team saved' }), log });

  /**
   * Presses its own save in the commit that enables it: a layout effect runs inside that commit,
   * before React's passive effects, which is where a person's press can land (#3533). The request
   * is built in the press from that render's state, so there is no earlier render's function to run.
   */
  function PressedInTheEnablingCommit() {
    const [name, setName] = useState<string | null>(null);
    const { run } = useWrite(write);
    useLayoutEffect(() => {
      if (name !== null) void run({ path: { teamId: 'team-1' }, body: { name } });
    }, [name, run]);
    // The name arrives as data does, not from a press, so this commit's passive effects wait.
    return <button type="button" onClick={() => { setTimeout(() => { setName('bracket'); }, 0); }}>Choose bracket</button>;
  }

  it('a save on a press shows no toast for a plain save and the toast its definition answers for the save the API marks', async () => {
    type Answer = TeamAnswer & { returnedToDraft: boolean };
    const write = apiSaveOnPress(() => ({
      mutationFn: (sent: TeamRequest): Promise<Answer> => Promise.resolve({ team: { id: sent.path.teamId, name: sent.body.name }, returnedToDraft: sent.body.name === 'no longer passes' }),
    }), {
      // No read is cached here: the harness itself holds what the answer says.
      caches: () => [],
      invalidates: () => [],
      toastWhen: (answer) => (answer.returnedToDraft ? { title: 'Your entry is a draft again' } : null),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    await act(async () => { await result.current.run(request); });
    expect(getShownToasts()).toHaveLength(0);

    await act(async () => { await result.current.run({ ...request, body: { name: 'no longer passes' } }); });
    expect(getShownToasts().map((toast) => toast.title)).toEqual(['Your entry is a draft again']);
  });

  it('answers a refused press as not saved even when the definition\'s own undo throws', async () => {
    const write = apiWrite(generatedMutation(() => Promise.reject(new Error('refused'))), {
      invalidates: () => [],
      before: () => Promise.resolve(() => { throw new Error('the undo broke'); }),
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request); });

    expect(outcome).toMatchObject({ saved: false, error: new Error('refused') });
    await waitFor(() => expect(result.current.error?.message).toBe('refused'));
  });

  it('answers a refused press as not saved even when naming the reads to ask again throws', async () => {
    const write = apiWrite(generatedMutation(() => Promise.reject(new Error('refused'))), {
      invalidates: () => [],
      rereadsWhenRefused: () => { throw new Error('no such read'); },
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request); });

    expect(outcome).toMatchObject({ saved: false });
  });

  it('answers a saved press as saved, with no failure shown, even when the definition\'s own follow-up throws', async () => {
    const write = apiWrite(generatedMutation(savesTheName), {
      invalidates: () => { throw new Error('no such read'); },
      saved: () => ({ title: 'Team saved' }),
      log,
    });
    const { result } = renderHook(() => useWrite(write), { wrapper: within(newClient()) });

    let outcome: Awaited<ReturnType<typeof result.current.run>> | undefined;
    await act(async () => { outcome = await result.current.run(request); });

    expect(outcome).toMatchObject({ saved: true });
    await waitFor(() => expect(result.current.isPending).toBe(false));
    expect(result.current.error).toBeNull();
  });

  it('sends the state that enabled the press when the press lands in the enabling commit', async () => {
    render(<QueryClientProvider client={newClient()}><PressedInTheEnablingCommit /></QueryClientProvider>);

    fireEvent.click(screen.getByRole('button', { name: 'Choose bracket' }));

    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent).toHaveBeenCalledWith('bracket');
  });
});
