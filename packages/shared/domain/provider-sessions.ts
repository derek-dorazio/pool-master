/**
 * The sessions a provider lists for a field event, and which of them the event plays as Rounds
 * (#2045). A Formula 1 weekend has practice, qualifying, a sprint and the race; pools run only on
 * the race. Which sessions are played is data, never code, and `playedSessionsOf` is the one place
 * it is answered: a provider that names our own keys sends only the sessions played, so every one it
 * sends is a Round (#3290); a vendor's session type mappings name, out of its own vocabulary, the
 * types played, inclusion only, so a session of a type no mapping names is not synced.
 *
 * This is the one place a session becomes a Round. The events sync numbers a new event's Rounds
 * here, and the live-score writer finds each session's Round here, so the two never disagree.
 */

/** One session of a provider event, as the provider's feed lists it. */
export interface ProviderSession {
  /** The provider's own id for the session. */
  providerSessionId: string;
  /** The session's type, exactly as the feed sends it ("Race"): what the session type mappings name. */
  sessionType: string;
  /** When the session starts; null while the provider has not scheduled it. */
  startsAt: Date | null;
}

/** Which of an event's sessions its league plays as Rounds, as `playedSessionsOf` answers it. */
export type PlayedSessions =
  /** Every session the provider sends: one that names our own keys sends only those played. */
  | { readonly every: true }
  /** Only the sessions of these types, exactly as the vendor's feed names them. */
  | { readonly every: false; readonly types: ReadonlySet<string> };

/** No session played: a league with no provider for its scores, or a vendor mapping naming no type. */
export const NO_PLAYED_SESSIONS: PlayedSessions = { every: false, types: new Set() };

/**
 * Which sessions a league's provider mapping plays as Rounds (#3290): every session for a provider
 * that names our own keys, whatever its mapping rows say, otherwise the session types they name.
 * The session type stays a label carried through; nothing matches on its text for such a provider.
 */
export function playedSessionsOf(mapping: { namesOurKeys: boolean; sessionTypes: readonly string[] }): PlayedSessions {
  return mapping.namesOurKeys ? { every: true } : { every: false, types: new Set(mapping.sessionTypes) };
}

/** A session the event plays as a Round, with that Round's number. */
export interface SessionRound<Session extends ProviderSession> {
  roundNumber: number;
  /** The session, which has a start: one with none is not numbered. */
  session: Session & { startsAt: Date };
}

/**
 * The sessions `played` names, numbered as the event's Rounds from 1 in the order they start.
 * A session with no start yet is left out: it cannot be scheduled, and numbering it would shift
 * every Round after it once it is.
 */
export function sessionRounds<Session extends ProviderSession>(
  sessions: readonly Session[],
  played: PlayedSessions,
): SessionRound<Session>[] {
  return sessions
    .filter((session): session is Session & { startsAt: Date } => session.startsAt !== null && (played.every || played.types.has(session.sessionType)))
    .sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime() || left.providerSessionId.localeCompare(right.providerSessionId))
    .map((session, index) => ({ roundNumber: index + 1, session }));
}
