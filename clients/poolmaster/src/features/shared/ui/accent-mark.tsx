import type { ReactNode } from "react";

/**
 * The site's full yellow on something drawn: a step's numeral, an icon in its square, a count in a
 * standings table. On a light surface it is too pale to read as words, so it is never words, and
 * never the only way a fact is said. The one exception is a count that opens what it counts
 * (`Button`'s `count` look), yellow by the owner's choice; its button says the count to a screen
 * reader.
 *
 * It draws only the colour: the size and the face are the piece's around it. Only `Icon`'s `accent`
 * tone and this piece write its class, and `index.ts` does not export it.
 */
export function AccentMark({ children }: { children: ReactNode }) {
  return <span className="accent-mark contents" data-mark="accent">{children}</span>;
}
