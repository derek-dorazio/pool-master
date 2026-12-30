import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Point reads remembered for one request (#1176): the permission gate, the plan gate, the
 * handler and the service each ask for the league or the caller's membership, and within a
 * request the row does not change unless the request itself writes it. Each read is made once
 * per request and the later askers share its promise.
 *
 * A repository opts a read in with `memoizedRead` and forgets the reads a write touches with
 * `forgetReads`. Outside a request scope (scheduler sweeps, scripts, unit tests) both pass
 * straight through, so nothing is remembered there.
 *
 * Remembered values are shared between callers: treat them as read-only.
 */
class ReadMemo {
  private readonly reads = new Map<string, Promise<unknown>>();

  read<T>(key: string, load: () => Promise<T>): Promise<T> {
    const known = this.reads.get(key) as Promise<T> | undefined;
    if (known !== undefined) {
      return known;
    }
    const loading = load();
    this.reads.set(key, loading);
    // A failed read is not remembered: the next asker tries again.
    loading.catch(() => {
      if (this.reads.get(key) === loading) {
        this.reads.delete(key);
      }
    });
    return loading;
  }

  /**
   * The values under `keys`, loading the ones not yet known in one `load` call. A key `load`
   * does not answer is remembered as null, as a point read of a missing row is.
   */
  readMany<T>(keys: readonly string[], load: (missing: readonly string[]) => Promise<Map<string, T>>): Promise<Array<T | null>> {
    const missing = [...new Set(keys.filter((key) => !this.reads.has(key)))];
    if (missing.length > 0) {
      const loading = load(missing);
      for (const key of missing) {
        void this.read(key, async () => (await loading).get(key) ?? null);
      }
    }
    return Promise.all(keys.map((key) => this.reads.get(key) as Promise<T | null>));
  }

  /** The read held under the first of `keys` that is held, or undefined. */
  held(keys: readonly string[]): Promise<unknown> | undefined {
    return keys.map((key) => this.reads.get(key)).find((read) => read !== undefined);
  }

  /** What the memo holds now, for `restore` to put back. */
  snapshot(): Map<string, Promise<unknown>> {
    return new Map(this.reads);
  }

  /** Holds exactly `held` again: every read since the snapshot is forgotten, and every read forgotten since is back. */
  restore(held: Map<string, Promise<unknown>>): void {
    this.reads.clear();
    for (const [key, read] of held) this.reads.set(key, read);
  }

  forget(prefix: string): void {
    for (const key of this.reads.keys()) {
      if (key.startsWith(prefix)) {
        this.reads.delete(key);
      }
    }
  }
}

const scope = new AsyncLocalStorage<ReadMemo>();

/**
 * Takes what the open read memo holds and answers a function that puts it back, for a savepoint
 * that is undone (`mayFailOnConstraint`): a read made inside the undone step saw rows that are
 * gone, so it must not be served afterwards. With no memo open, putting back does nothing.
 */
export function readMemoMark(): () => void {
  const memo = scope.getStore();
  if (memo === undefined) return () => undefined;
  const held = memo.snapshot();
  return () => { memo.restore(held); };
}

/** Runs `work` with its own read memo: the request hook, and anything else that wants one. */
export function runWithReadMemo<T>(work: () => T): T {
  return scope.run(new ReadMemo(), work);
}

/**
 * Runs `work` with no read memo, for work a request starts but does not wait for, such as a
 * background sync: it may outlive the request, and must not read what the request remembered.
 */
export function outsideReadMemo<T>(work: () => T): T {
  return scope.exit(work);
}

/**
 * `load`'s result, made once per request under `key`. Pass `client` as the repository's Prisma
 * client: a read through an interactive transaction's client is never remembered, so a
 * transaction always sees its own rows.
 */
export function memoizedRead<T>(
  client: object,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const memo = scope.getStore();
  if (memo === undefined || !isRootClient(client)) {
    return load();
  }
  return memo.read(key, load);
}

/**
 * A read answered from a wider one of the same row the request already holds, else by `load`:
 * `widerKeys` name reads whose answer has every field this one's does (the caller names only such reads), so
 * asking a second, narrower question of a row already read costs no statement.
 */
export function fromWiderRead<T>(
  client: object,
  widerKeys: readonly string[],
  load: () => Promise<T>,
): Promise<T> {
  const memo = isRootClient(client) ? scope.getStore() : undefined;
  return (memo?.held(widerKeys) as Promise<T> | undefined) ?? load();
}

/**
 * `fromWiderRead` for several rows: each id's row from the first of the reads `widerPrefixes` name
 * that the request holds for it, and the rest by one `load` call. An id no read finds is left out.
 */
export async function manyFromWiderReads<T extends object>(
  client: object,
  widerPrefixes: readonly ReadMemoPrefix[],
  ids: readonly string[],
  load: (ids: readonly string[]) => Promise<T[]>,
): Promise<T[]> {
  const memo = isRootClient(client) ? scope.getStore() : undefined;
  const asked = [...new Set(ids)].map((id) => ({ id, held: memo?.held(widerPrefixes.map((prefix) => `${prefix}${id}`)) as Promise<T | null> | undefined }));
  const missing = asked.flatMap(({ id, held }) => (held === undefined ? [id] : []));
  const [known, loaded] = await Promise.all([Promise.all(asked.map(({ held }) => held ?? Promise.resolve(null))), missing.length === 0 ? [] : load(missing)]);
  return [...known.filter((row): row is Awaited<T> => row !== null), ...loaded];
}

/**
 * The rows under `ids`, each remembered under `prefix` + id as `memoizedRead` remembers one, so
 * a later point read of any of them is answered here. Only the ids not yet read are loaded, in
 * one `load` call. Rows come back in the order of `ids`, missing ones left out.
 */
export async function memoizedReadMany<T extends { id: string }>(
  client: object,
  prefix: ReadMemoPrefix,
  ids: readonly string[],
  load: (ids: readonly string[]) => Promise<T[]>,
): Promise<T[]> {
  const memo = scope.getStore();
  if (memo === undefined || !isRootClient(client)) {
    return load(ids);
  }
  const rows = await memo.readMany<T>(ids.map((id) => `${prefix}${id}`), async (keys) => {
    const loaded = await load(keys.map((key) => key.slice(prefix.length)));
    return new Map(loaded.map((row) => [`${prefix}${row.id}`, row]));
  });
  return [...new Set(rows)].filter((row): row is T => row !== null);
}

/**
 * The value under `prefix` + each of `keys`, for a read grouped by a parent, such as an event's
 * field rows: only the keys not yet read are loaded, in one `load` call, which answers each key it
 * is asked for. Answers a map from each key to its value.
 */
export async function memoizedReadGroups<T>(
  client: object,
  prefix: ReadMemoPrefix,
  keys: readonly string[],
  load: (keys: readonly string[]) => Promise<Map<string, T>>,
): Promise<Map<string, T>> {
  const memo = scope.getStore();
  if (memo === undefined || !isRootClient(client)) {
    return load(keys);
  }
  const values = await memo.readMany<T>(keys.map((key) => `${prefix}${key}`), async (missing) => {
    const loaded = await load(missing.map((key) => key.slice(prefix.length)));
    return new Map([...loaded].map(([key, value]) => [`${prefix}${key}`, value]));
  });
  return new Map(keys.flatMap((key, index) => {
    const value = values[index];
    return value === null || value === undefined ? [] : [[key, value] as const];
  }));
}

/** Drops the remembered reads whose keys start with `prefix`: a write calls it for what it changes. */
export function forgetReads(prefix: ReadMemoPrefix): void {
  scope.getStore()?.forget(prefix);
}

/** Drops every remembered read: a write whose reach spans kinds, such as deleting a league. */
export function forgetAllReads(): void {
  scope.getStore()?.forget('');
}

/** Runs a write, then drops the remembered reads under each prefix, whether or not it succeeded. */
export async function forgettingReads<T>(prefixes: ReadMemoPrefix | readonly ReadMemoPrefix[], write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } finally {
    for (const prefix of typeof prefixes === 'string' ? [prefixes] : prefixes) {
      forgetReads(prefix);
    }
  }
}

/** An interactive transaction's client has no `$transaction` of its own. */
function isRootClient(client: object): boolean {
  return '$transaction' in client;
}

/** Key prefixes, one per remembered read, so a write names exactly what it forgets. */
export const ReadMemoKey = {
  league: 'league:',
  leagueMembership: 'league-membership:',
  contest: 'contest:',
  /** A contest's own row (#2089, #3986): under the contest's prefix, so every write that forgets the contest forgets it. */
  contestRow: 'contest:row:',
  /** A contest with its coverage and draw (#3986): under the contest's prefix too, so the same writes forget it. */
  contestWithDraw: 'contest:with-draw:',
  /** Every remembered part of a contest's configuration (#3987): what a write of it forgets. */
  contestConfiguration: 'contest-configuration:',
  /** A contest's rules: under its configuration's prefix, so every write that forgets the configuration forgets them. */
  contestConfigurationRules: 'contest-configuration:rules:',
  /** What a roster contest's picks are checked and dealt by (`ContestRosterRules`): under the configuration's prefix too. */
  contestConfigurationRosterRules: 'contest-configuration:roster-rules:',
  /** What a roster contest's room shows (`ContestPickSetup`): under the configuration's prefix too. */
  contestConfigurationPickSetup: 'contest-configuration:pick-setup:',
  /** What a game pick week is checked complete by (`ContestGamePickRules`): under the configuration's prefix too. */
  contestConfigurationGamePickRules: 'contest-configuration:game-pick-rules:',
  /** What a pick'em's picks are scored by (`ContestScoringSetup`): under the configuration's prefix too. */
  contestConfigurationScoringSetup: 'contest-configuration:scoring-setup:',
  /** What a roster contest's picks are scored by (`ContestRosterScoring`): under the configuration's prefix too. */
  contestConfigurationRosterScoring: 'contest-configuration:roster-scoring:',
  /** What a bracket's picks are scored by (`ContestBracketScoring`): under the configuration's prefix too. */
  contestConfigurationBracketScoring: 'contest-configuration:bracket-scoring:',
  /** A contest's whole configuration, for the commissioner's edit page: under the configuration's prefix too. */
  contestConfigurationForEdit: 'contest-configuration:for-edit:',
  /** A cup's own row: its plan gate and its page each ask whether it is crowned. */
  cup: 'cup:',
  squad: 'squad:',
  squadMembership: 'squad-membership:',
  sportEvent: 'sport-event:',
  /** An event's own row (#3981): under the event's prefix, as every read of it below is, so every write that forgets the event forgets it. */
  sportEventRow: 'sport-event:row:',
  /** Which family scores an event, and its sport (#3981). */
  sportEventScoringFamily: 'sport-event:scoring-family:',
  /** An event's row and its slots' match formats (#3981). */
  sportEventMatchFormats: 'sport-event:match-formats:',
  /** An event as its play moves it (#3981). */
  sportEventPlay: 'sport-event:play:',
  /** An event as a contest on it is shown and settled by (#3981). */
  sportEventContest: 'sport-event:contest:',
  /** An event with its round count (#3981). */
  sportEventRoundCount: 'sport-event:round-count:',
  /** How an event is fed (#3981): a Game's status moves it too, so it is read under the event's lock or before a write. */
  sportEventSyncDetail: 'sport-event:sync-detail:',
  /** How an event is fed, with its round count (#3981). */
  sportEventBracketTarget: 'sport-event:bracket-target:',
  /** An event's slots with how each slot's set was tiered and priced (#2044): under the event's prefix, so every write that forgets the event forgets them. */
  sportEventSetSlots: 'sport-event:set-slots:',
  /** A Season slot as the choice of the slots holding a set reads it, by the slot: forgotten with the event slots it is read beside. */
  sportEventSetChoiceSlots: 'sport-event:set-choice-slots:',
  /** The active templates that list a slot definition and pick from a set, by the definition: forgotten with the event slots they are read beside. */
  sportEventSetTemplates: 'sport-event:set-templates:',
  /** A tier profile an event slot was tiered with: forgotten with the event slots it is read beside. */
  sportEventTierProfiles: 'sport-event:tier-profiles:',
  /** A slot's tier rows, by the slot: under the event's prefix, so every write that forgets the event forgets them too. */
  sportEventSlotTiers: 'sport-event:slot-tiers:',
  /** A slot's player tier rows (#2030), by the slot: under the slot tiers' prefix, so every write that forgets a slot's tiers forgets them too. */
  sportEventSlotPlayerTiers: 'sport-event:slot-tiers:player:',
  /** A seated event's seeds by team, from its Season seats (10h.2c.5): under the event's prefix too; a seat write forgets them. */
  sportEventSeatSeeds: 'sport-event:seat-seeds:',
  /** An event's field rows (#2371), by the event: under the event's prefix too; every field-row write forgets them. */
  sportEventFieldRows: 'sport-event:field-rows:',
  /** How many rows an event's field has (#3986), by the event: under the event's prefix too; every field-row write forgets them. */
  sportEventFieldCount: 'sport-event:field-count:',
  /** An event's FIELD Games' results, a golf round's or a race's (#2371), by the event: under the event's prefix too; every result write forgets them. */
  sportEventFieldResults: 'sport-event:field-results:',
  /** A week event's league and week number (#2314), by the event: under the event's prefix too; both are set once, so nothing forgets them sooner. */
  sportEventWeekName: 'sport-event:week-name:',
  /** Every read of a sport league below sits under this prefix, so a write of the league forgets them all. */
  sportLeague: 'sport-league:',
  sportLeagueSettings: 'sport-league:settings:',
  sportLeagueSyncProviders: 'sport-league:sync-providers:',
  /** The kinds a league syncs, as its events read them (#3993), by the league. */
  sportLeagueEventSyncs: 'sport-league:event-syncs:',
  sportLeagueName: 'sport-league:name:',
  /** A Season's name and year with its league's name (#4198), by the Season: under the league's prefix, so a write of the league forgets them; a Season's name and year never change. */
  seasonIdentity: 'sport-league:season-identity:',
  sportLeagueReleaseSettings: 'sport-league:release-settings:',
  /** A seed group's names in one Season (#3993), by the group and the Season competition; a write of a Season's names forgets them. */
  seedGroupNames: 'seed-group:names:',
  /** A Season slot's play-in links (#3993), by the slot; every write of links forgets them. */
  playInLinks: 'season-slot:play-in-links:',
  /** A platform lock profile (#3077): only a migration writes one, so nothing forgets it sooner. */
  platformLockProfile: 'platform-lock-profile:',
  /** A provider league as a sport league's mapping to it is read (#3994). */
  mappedProviderLeague: 'provider-league:mapped:',
  user: 'user:',
} as const;

/** One of the `ReadMemoKey` prefixes: what a write names to forget. */
export type ReadMemoPrefix = (typeof ReadMemoKey)[keyof typeof ReadMemoKey];
