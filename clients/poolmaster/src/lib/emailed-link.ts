import { createContext } from 'react';

/**
 * What a page opened from an emailed link holds for the pieces on it: `dies` turns the page into
 * its dead-link state, and `says` puts a refused press's words in the page (null takes them away),
 * which `refusal` gives to the card that shows them. Held by `EmailedLinkPage`; null elsewhere.
 */
export const EmailedLinkContext = createContext<{
  dies: () => void;
  refusal: string | null;
  says: (refusal: string | null) => void;
} | null>(null);
