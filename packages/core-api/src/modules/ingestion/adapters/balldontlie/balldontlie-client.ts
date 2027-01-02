/**
 * The one HTTP client every BALLDONTLIE read goes through: the API key, cursor pagination, the
 * run's payload capture, and parsing each response against the schema of the fields PoolMaster
 * reads. Each request is one attempt run under the provider's call policy, which paces it to this
 * task's share of the plan's rate limit and is the only layer that retries (league model 1c).
 * A client is one read's: it is made for the connection that read was handed (`BalldontlieCalls`).
 *
 * The API key is sent as the bare `Authorization` header value, as the vendor's OpenAPI
 * `ApiKeyAuth` scheme says (no "Bearer" prefix).
 */

import { type ProviderCode, JobErrorType, type ProviderConnection } from '@poolmaster/shared/domain';

import type { Clock } from '../../../../core/clock';
import type { Credential } from '../../../../core/config';
import { z } from 'zod';
import { errorMessage } from '../../../../core/error-message';
import { leavingTheProcess } from '../../../../core/outbound';
import type { ProviderPayloadRecorder } from '../provider-payload-recorder';
import { jobErrorTypeOf, jobErrorTypeOfStatus } from '../../../background-jobs/job-error-type';
import { ProviderCallPolicy, ProviderFailureKind, type ProviderCallFailure, type ProviderCallTuning, type ProviderRateLimitObserver } from '../../core/provider-call-policy';

/** A query value: arrays are sent once per item, under the key exactly as given (`tournament_ids[]`). */
export type BalldontlieQueryValue = string | number | boolean | readonly (string | number)[];
export type BalldontlieQuery = Readonly<Record<string, BalldontlieQueryValue | undefined>>;

/** `Pagination`, on every league's list responses: `next_cursor` is absent (or null) on the last page. */
export const balldontliePaginationSchema = z.object({
  next_cursor: z.number().int().nullable().optional(),
});

/** A list response: its rows and the documented `Pagination` meta. */
export interface BalldontliePage<Row> {
  data: Row[];
  meta?: { next_cursor?: number | null };
}

/** A list response whose rows are not read yet: each is, on its own, against its own schema. */
const untypedPageSchema = z.object({ data: z.array(z.unknown()), meta: balldontliePaginationSchema.optional() });

/** A row of a list that could not be read: as the vendor sent it, and what was wrong with it. */
export interface UnreadVendorRow {
  raw: unknown;
  issues: readonly string[];
}

/** A list read row by row (#4494): the rows that read, and beside them those that did not. */
export interface VendorRows<Row> {
  rows: Row[];
  unread: UnreadVendorRow[];
}

/**
 * Where a read calls and how fast (#1997): the BALLDONTLIE Provider row's base URL and its plan's
 * limit (5 on the free plan, 60 on ALL-STAR, 600 on GOAT and All-Access), as the work making the
 * read just read the row (#3383), so an edit on the Providers page reaches the next read.
 */
export type BalldontlieConnection = Pick<ProviderConnection, 'baseUrl' | 'requestsPerMinute'>;

/** What every BALLDONTLIE call on a task shares, built once as the task starts: none of it is the Provider's row. */
export interface BalldontlieCallsOptions {
  /** The provider's id (the adapter's `providerId`), naming it on a rate-limit refusal. */
  providerCode: ProviderCode;
  apiKey: Credential;
  tuning: ProviderCallTuning;
  payloads: ProviderPayloadRecorder;
  /** The clock the pacing reads (#3082); the wait, injectable so the pacing is testable without real time. */
  now: Clock;
  sleep?: (ms: number) => Promise<void>;
  /** Told how each call ends, for the Provider's rate-limit finding. */
  rateLimits?: ProviderRateLimitObserver;
}

/** The vendor's largest page; fewer pages keep a sweep inside the plan's rate limit. */
export const BALLDONTLIE_MAX_PER_PAGE = 100;
/** A cursor loop that has not ended after this many pages is treated as a vendor fault. */
const MAX_PAGES = 200;

/** The response did not match the documented shape PoolMaster relies on. */
export class BalldontlieContractError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.BAD_DATA;

  constructor(
    readonly path: string,
    readonly issues: readonly string[],
  ) {
    super(`BALLDONTLIE response for ${path} did not match the documented contract: ${issues.join('; ')}`);
    this.name = 'BalldontlieContractError';
  }
}

/**
 * One try of a request the API answered with an error status, or never answered. Its message says
 * which try it was, so the one that ends the call tells its job and sync run how many were made.
 */
export class BalldontlieRequestError extends Error implements ProviderCallFailure {
  constructor(
    readonly path: string,
    readonly status: number | null,
    message: string,
    options: { tryNumber: number; cause?: unknown; retryAfterMs?: number | null },
  ) {
    super(`BALLDONTLIE request ${path} failed on try ${String(options.tryNumber)}: ${message}`, options);
    this.name = 'BalldontlieRequestError';
    this.retryAfterMs = options.retryAfterMs ?? null;
  }

  /** The wait a 429's Retry-After named. */
  readonly retryAfterMs: number | null;

  /**
   * A 429 is rate limited; a 5xx or a dropped connection is worth trying again at once; a try that
   * timed out and anything else is final.
   */
  get providerFailure(): ProviderFailureKind {
    if (this.status === 429) return ProviderFailureKind.RATE_LIMITED;
    const isWorthRetrying = this.status === null ? this.jobErrorType !== JobErrorType.TIMEOUT : RETRYABLE_STATUSES.has(this.status);
    return isWorthRetrying ? ProviderFailureKind.TRANSIENT : ProviderFailureKind.FINAL;
  }

  /**
   * Activity's Error column (#1861): a 429 is RATE_LIMITED and any other status PROVIDER_ERROR; no
   * answer at all is TIMEOUT when the last try timed out, else PROVIDER_ERROR.
   */
  get jobErrorType(): JobErrorType {
    if (this.status !== null) return jobErrorTypeOfStatus(this.status);
    return jobErrorTypeOf(this.cause) === JobErrorType.TIMEOUT ? JobErrorType.TIMEOUT : JobErrorType.PROVIDER_ERROR;
  }
}

/** Statuses a later try may answer differently: the server's own failures. A 429 is rate limited. */
const RETRYABLE_STATUSES = new Set([500, 502, 503, 504]);

/**
 * The task's BALLDONTLIE calls (#3383): the key, the payload capture and the one call policy every
 * read is paced by, whichever league it is for. It hands each read a client for the connection that
 * read was given.
 */
export class BalldontlieCalls {
  private readonly policy: ProviderCallPolicy;

  constructor(private readonly options: BalldontlieCallsOptions) {
    this.policy = new ProviderCallPolicy({
      providerCode: options.providerCode,
      tuning: options.tuning,
      now: options.now,
      ...(options.sleep && { sleep: options.sleep }),
      ...(options.rateLimits && { rateLimits: options.rateLimits }),
    });
  }

  /** The client of one read: the task's pacing and key, with the connection the read works for. */
  clientFor(connection: BalldontlieConnection): BalldontlieClient {
    return new BalldontlieClient({ connection, apiKey: this.options.apiKey, payloads: this.options.payloads, policy: this.policy, timeoutMs: this.options.tuning.timeoutMs });
  }
}

interface BalldontlieClientOptions {
  connection: BalldontlieConnection;
  apiKey: Credential;
  payloads: ProviderPayloadRecorder;
  policy: ProviderCallPolicy;
  timeoutMs: number;
}

export class BalldontlieClient {
  constructor(private readonly options: BalldontlieClientOptions) {}

  /** One GET, parsed against `schema`. */
  async get<S extends z.ZodType>(path: string, query: BalldontlieQuery, schema: S): Promise<z.infer<S>> {
    const url = this.buildUrl(path, query);
    const body = await this.request(url);
    return parseAgainst(schema, url, body);
  }

  /**
   * Every page of a cursor-paginated list, each page parsed against `schema` and its rows
   * concatenated. A row that does not match fails the whole read.
   * Don't use for: a list whose rows are results or games (a roster's players, a tournament's
   * golfers, an event's games). Use `getAllRows`.
   */
  async getAllPages<Row>(
    path: string,
    query: BalldontlieQuery,
    schema: z.ZodType<BalldontliePage<Row>>,
  ): Promise<Row[]> {
    const rows: Row[] = [];
    for await (const page of this.pages(path, query, schema)) rows.push(...page.data);
    return rows;
  }

  /**
   * Every page of a cursor-paginated list, each row read on its own against `rowSchema` (#4494), so
   * one that does not match is answered beside the rest. A page that is no list of rows still fails
   * the read: it says nothing of any row.
   * Don't use for: a list whose reader cannot say a row is missing (a league's teams). Use
   * `getAllPages`. Where one reader of a games list needs it whole, `everyRow` refuses a short one.
   */
  async getAllRows<Row>(path: string, query: BalldontlieQuery, rowSchema: z.ZodType<Row>): Promise<VendorRows<Row>> {
    const raw: unknown[] = [];
    for await (const page of this.pages(path, query, untypedPageSchema)) raw.push(...page.data);
    return rowsAgainst(rowSchema, raw);
  }

  /** One unpaged list, each row read on its own, as `getAllRows` reads a paged one. */
  async getRows<Row>(path: string, query: BalldontlieQuery, rowSchema: z.ZodType<Row>): Promise<VendorRows<Row>> {
    return rowsAgainst(rowSchema, (await this.get(path, query, untypedPageSchema)).data);
  }

  /** The pages of a list, one after another, as the cursor requires. */
  private async *pages<Row>(path: string, query: BalldontlieQuery, schema: z.ZodType<BalldontliePage<Row>>): AsyncGenerator<BalldontliePage<Row>> {
    let cursor: number | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const url = this.buildUrl(path, { ...query, per_page: BALLDONTLIE_MAX_PER_PAGE, cursor });
      const body = await this.request(url);
      const parsed = parseAgainst(schema, url, body);
      yield parsed;
      const nextCursor = parsed.meta?.next_cursor;
      // The vendor's documented page shows next_cursor set even on the final page, so a short
      // page ends the loop as surely as a missing cursor does.
      if (nextCursor === undefined || nextCursor === null || parsed.data.length < BALLDONTLIE_MAX_PER_PAGE) return;
      cursor = nextCursor;
    }
    throw new BalldontlieContractError(path, [`pagination did not end after ${String(MAX_PAGES)} pages`]);
  }

  private buildUrl(path: string, query: BalldontlieQuery): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const item of value as readonly (string | number)[]) params.append(key, String(item));
        continue;
      }
      params.append(key, String(value));
    }
    const search = params.toString();
    return search ? `${path}?${search}` : path;
  }

  /** Leaves the process: refused inside a unit of work (#3005), before any try or rate-limit wait. */
  private request(pathAndQuery: string): Promise<unknown> {
    return leavingTheProcess('balldontlie.get', () => this.options.policy.execute((tryNumber) => this.attempt(pathAndQuery, tryNumber), this.options.connection.requestsPerMinute));
  }

  /** One try: the parsed body, or the error that says what kind of failure it was. */
  private async attempt(pathAndQuery: string, tryNumber: number): Promise<unknown> {
    const noAnswer = (error: unknown) => new BalldontlieRequestError(pathAndQuery, null, `no response: ${errorMessage(error)}`, { tryNumber, cause: error });
    let response: Response;
    try {
      response = await fetch(`${this.options.connection.baseUrl.replace(/\/$/, '')}${pathAndQuery}`, {
        headers: { Authorization: this.options.apiKey.reveal(), Accept: 'application/json' },
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw noAnswer(error);
    }

    if (response.ok) {
      // The connection can still drop, or the try run out of time, while the body arrives.
      const text = await response.text().catch((error: unknown) => { throw noAnswer(error); });
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch (error) {
        throw new BalldontlieContractError(pathAndQuery, [`response is not JSON: ${errorMessage(error)}`]);
      }
      this.options.payloads.record(pathAndQuery, text.length, body);
      return body;
    }

    throw new BalldontlieRequestError(
      pathAndQuery,
      response.status,
      `${String(response.status)} ${await readErrorMessage(response)}`,
      { tryNumber, retryAfterMs: retryAfterMs(response) },
    );
  }
}

/** Retry-After in whole seconds, as a 429 may carry it; an HTTP-date or junk is ignored. */
function retryAfterMs(response: Response): number | null {
  const header = response.headers.get('retry-after');
  if (header === null || !/^\d+$/.test(header.trim())) return null;
  return Number(header.trim()) * 1_000;
}

/** The vendor's `Error` body (`{ "error": "..." }`) when there is one, else the status text. */
async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = JSON.parse(await response.text()) as unknown;
    if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
      return body.error;
    }
  } catch {
    // Not JSON, or the connection dropped before the body arrived: the status is known all the same.
  }
  return response.statusText;
}

function parseAgainst<S extends z.ZodType>(schema: S, path: string, body: unknown): z.infer<S> {
  const result = schema.safeParse(body);
  if (!result.success) throw new BalldontlieContractError(path, issuesOf(result.error));
  return result.data;
}

function rowsAgainst<Row>(rowSchema: z.ZodType<Row>, raw: readonly unknown[]): VendorRows<Row> {
  const read: VendorRows<Row> = { rows: [], unread: [] };
  for (const row of raw) {
    const result = rowSchema.safeParse(row);
    if (result.success) read.rows.push(result.data);
    else read.unread.push({ raw: row, issues: issuesOf(result.error) });
  }
  return read;
}

function issuesOf(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`);
}
