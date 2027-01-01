import { Link, type LinkProps } from "react-router";
import { cn, PHONE_REACH } from "./class-names";
import { Text, type TextProps } from "./text";

type TextLinkProps = Pick<TextProps, "size" | "tone" | "truncate" | "variant" | "weight"> & {
  /** The words of the link: a record's name, or what the page it opens is. */
  children: string;
  testId?: string;
  to: LinkProps["to"];
  /**
   * `hover` for a name in a list, a table or a tile, where names open. `always` where nothing else
   * says the words are a link: inside a sentence, or on a line of their own.
   */
  underline?: "always" | "hover";
};

/**
 * Words that open a page: an entry's or a team's name in a list, a link inside a sentence. It
 * takes `Text`'s looks and, unless told otherwise, the size and colour of the text around it, and
 * owns its underline, focus ring and phone tap target.
 *
 * Not for a step the page offers beside its content, such as "See plans" under a setting: that is
 * a `LinkButton`. Not for a card or a picture that opens a page as a whole: that is a `LinkTile`.
 *
 * - Props that matter: `to`; `underline` (`hover` for a name where names open, `always` inside a
 *   sentence or on a line of its own); `truncate`; and `Text`'s `variant`, `tone`, `size`,
 *   `weight`. It takes the size and colour of the text around it unless told otherwise, and owns
 *   its focus ring and phone tap target, which reaches 44px without taking room from its
 *   neighbours.
 * - Don't: use it for a step the page offers beside its content, such as "See plans" under a
 *   setting (a `LinkButton`), or for a card or picture that opens a page as a whole (a
 *   `LinkTile`).
 */
export function TextLink({ children, size = "inherit", testId, to, truncate = false, underline = "hover", ...look }: TextLinkProps) {
  return (
    <Text {...look} asChild size={size} truncate={truncate}>
      <Link
        className={cn(
          "rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          underline === "always" ? "underline" : "hover:underline",
          PHONE_REACH,
        )}
        data-testid={testId}
        data-underline={underline}
        title={truncate ? children : undefined}
        to={to}
      >
        {children}
      </Link>
    </Text>
  );
}
