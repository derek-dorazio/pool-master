/** A value read from outside the type system: each key may be missing or hold anything. */
type Unvalidated<T> = { readonly [K in keyof T]?: unknown };

export type AuthRouteMode = 'login' | 'register';

export type ParsedRouteState = {
  from?: string;
  /** The account that was signed in on `from` when its session lapsed; sign-in returns only that account there. */
  fromUserId?: string;
  authMode?: AuthRouteMode;
};

export function parseRouteState(value: unknown): ParsedRouteState {
  if (!value || typeof value !== 'object') {
    return {};
  }

  // Router state is whatever the navigating page passed; read the keys, check each value.
  const candidate = value as Unvalidated<ParsedRouteState>;
  const parsed: ParsedRouteState = {};

  if (typeof candidate.from === 'string') {
    parsed.from = candidate.from;
  }

  if (typeof candidate.fromUserId === 'string') {
    parsed.fromUserId = candidate.fromUserId;
  }

  if (candidate.authMode === 'login' || candidate.authMode === 'register') {
    parsed.authMode = candidate.authMode;
  }

  return parsed;
}
