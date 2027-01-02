import { jest } from '@jest/globals';
import http from 'node:http';
import { closeConnectionsOnceIdle, stopOnSignal, type StoppableApp, type StoppableProcess } from '../../../packages/core-api/src/core/shutdown';
import { buildTestFastify } from '../../support/test-fastify';

/** A process whose signals the test sends, and whose exit codes it reads. */
function fakeProcess() {
  const listeners = new Map<string, () => void>();
  const exits: number[] = [];
  const runningProcess: StoppableProcess = {
    on: (signal, listener) => listeners.set(signal, listener),
    exit: (code) => { exits.push(code); },
  };
  return { runningProcess, exits, send: (signal: 'SIGTERM' | 'SIGINT') => listeners.get(signal)?.() };
}

const neverEnding = () => new Promise<void>(() => undefined);
const flush = () => new Promise((resolve) => { setImmediate(resolve); });

describe('stopOnSignal', () => {
  it('closes the app before it exits with 0 on a stop signal', async () => {
    const { runningProcess, exits, send } = fakeProcess();
    const app = buildTestFastify();
    let closed: () => void = () => undefined;
    app.addHook('onClose', () => new Promise<void>((resolve) => { closed = resolve; }));
    await app.ready();
    stopOnSignal(app, 1_000, runningProcess);

    send('SIGTERM');
    await flush();
    expect(exits).toEqual([]);
    closed();
    await app.close();
    await flush();

    expect(exits).toEqual([0]);
  });

  it('exits with 1 at its limit when closing never ends, so the task is not killed without a word', async () => {
    const { runningProcess, exits, send } = fakeProcess();
    const { log } = buildTestFastify();
    const logged = jest.spyOn(log, 'error');
    const app: StoppableApp = { log, close: neverEnding };
    stopOnSignal(app, 20, runningProcess);

    send('SIGTERM');
    await new Promise((resolve) => { setTimeout(resolve, 60); });

    expect(exits).toEqual([1]);
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ action: 'shutdown.timedOut' }), expect.any(String));
  });

  it('exits with 1 at once on a second signal, closing the app only once', async () => {
    const { runningProcess, exits, send } = fakeProcess();
    const close = jest.fn(neverEnding);
    const app: StoppableApp = { log: buildTestFastify().log, close };
    stopOnSignal(app, 200, runningProcess);

    send('SIGTERM');
    send('SIGINT');

    expect(exits).toEqual([1]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('exits with 1 when closing fails', async () => {
    const { runningProcess, exits, send } = fakeProcess();
    const app: StoppableApp = { log: buildTestFastify().log, close: () => Promise.reject(new Error('the database connection is gone')) };
    stopOnSignal(app, 1_000, runningProcess);

    send('SIGTERM');
    await flush();

    expect(exits).toEqual([1]);
  });
});

describe('closeConnectionsOnceIdle', () => {
  it('answers the request in flight and closes soon after, rather than waiting out the connection\'s keep-alive time', async () => {
    const app = buildTestFastify();
    closeConnectionsOnceIdle(app);
    let asked: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => { asked = resolve; });
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    app.get('/slow', async () => {
      asked();
      await answered;
      return 'done';
    });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const agent = new http.Agent({ keepAlive: true });
    const response = new Promise<http.IncomingMessage>((resolve) => { http.get(`${address}/slow`, { agent }, resolve); });
    await inFlight;

    const closing = app.close();
    // Answered only once the server has closed its idle connections, so this one goes idle after that.
    while (app.server.listening) await flush();
    answer();
    const reply = await response;
    reply.resume();
    await closing;

    expect(reply.statusCode).toBe(200);
    agent.destroy();
  }, 5_000);
});
