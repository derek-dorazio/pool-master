import { createContext } from 'react';

/**
 * Told when a write made under it is refused as a dead link, by the refusal's kind. Only
 * `EmailedLinkPage` provides it and only `useWrite` reads it, so no page holds the fact or passes
 * a callback. Not for features.
 */
export const DeadLinkContext = createContext<(() => void) | null>(null);
