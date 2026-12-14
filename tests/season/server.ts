/**
 * The season suite's server (test code): the real `buildApp()` with the default provider factory,
 * so the BALLDONTLIE adapter it builds reads the fake vendor the suite serves. Nothing is added to
 * the app: the suite reaches it through the generated SDK only.
 */
import fs from 'node:fs/promises';
import { buildApp } from '../../packages/core-api/src/index';

const stateFile = process.env['SEASON_SERVER_STATE_FILE'];
if (!stateFile) throw new Error('SEASON_SERVER_STATE_FILE is required');
const stateFilePath: string = stateFile;

async function main(): Promise<void> {
  const app = buildApp();
  await app.ready();
  // A restart takes the port the run's first boot was given, so every member's client still reaches it.
  await app.listen({ host: '127.0.0.1', port: Number(process.env['SEASON_SERVER_PORT'] ?? '0') });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('The season server did not bind to a TCP port');
  // Written whole then renamed into place, so the harness polling for it never reads it half written.
  await fs.writeFile(`${stateFilePath}.partial`, JSON.stringify({ pid: process.pid, baseUrl: `http://127.0.0.1:${String(address.port)}` }));
  await fs.rename(`${stateFilePath}.partial`, stateFilePath);

  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    await app.close().catch(() => undefined);
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGINT', () => void shutdown());
  // The suite's process is this one's parent: when it goes, so does this.
  const parent = process.ppid;
  setInterval(() => {
    try { process.kill(parent, 0); } catch { void shutdown(); }
  }, 5_000).unref();
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
