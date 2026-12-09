import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const FunctionalServerStateSchema = z.object({
  pid: z.number(),
  port: z.number(),
  baseUrl: z.string(),
  runId: z.string(),
  /** The server's captured-mail endpoint (#442); absent on a daemon started by older code. */
  mailInboxUrl: z.string().optional(),
  /** Where the suite takes the requests over the query budget (#1244); absent on an older daemon. */
  queryBudgetUrl: z.string().optional(),
  /** The mock contest feed the fake provider reads, with its pin route (#2039); absent on an older daemon. */
  mockFeedUrl: z.string().optional(),
});
export type FunctionalServerState = z.infer<typeof FunctionalServerStateSchema>;

/** The `APP_BASE_URL` the functional server runs with, so tests can assert exact email links. */
export const FUNCTIONAL_APP_BASE_URL = 'http://app.functional.test';

const DAEMON_STATE_FILE_PATH = path.join(
  process.cwd(),
  'coverage',
  'service-functional-api',
  'daemon',
  'server-state.json',
);

export function getFunctionalStateFilePath(): string {
  const configuredPath = process.env.FUNCTIONAL_SERVER_STATE_FILE;
  if (configuredPath) {
    return configuredPath;
  }

  const invocationId = process.env.FUNCTIONAL_INVOCATION_ID;
  if (invocationId) {
    return path.join(
      process.cwd(),
      'coverage',
      'service-functional-api',
      'runs',
      invocationId,
      'server-state.json',
    );
  }

  return path.join(
    process.cwd(),
    'coverage',
    'service-functional-api',
    'server-state.json',
  );
}

export function readFunctionalServerState(): FunctionalServerState {
  const functionalStateFilePath = getFunctionalStateFilePath();
  const parsed = readStateFile(functionalStateFilePath)
    ?? (() => {
      const daemonState = readStateFile(DAEMON_STATE_FILE_PATH);
      if (!daemonState) {
        return null;
      }

      const runId = process.env.FUNCTIONAL_RUN_ID;
      return {
        ...daemonState,
        runId: typeof runId === 'string' && runId.length > 0
          ? runId
          : daemonState.runId,
      } satisfies Partial<FunctionalServerState>;
    })();

  if (
    !parsed ||
    typeof parsed.pid !== 'number' ||
    typeof parsed.port !== 'number' ||
    typeof parsed.baseUrl !== 'string' ||
    typeof parsed.runId !== 'string'
  ) {
    throw new Error(
      `Functional server state file not found at ${functionalStateFilePath}. ` +
        'The shared functional server was not started.',
    );
  }

  return parsed as FunctionalServerState;
}

function readStateFile(filePath: string): Partial<FunctionalServerState> | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }

  try {
    return FunctionalServerStateSchema.partial().parse(JSON.parse(fs.readFileSync(filePath, 'utf8')));
  } catch {
    return null;
  }
}

export function getFunctionalRunId(): string {
  return readFunctionalServerState().runId;
}

export function getFunctionalEmailPrefix(): string {
  return `functional-${getFunctionalRunId()}-`;
}
