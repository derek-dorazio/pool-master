import type { LucideIcon } from "lucide-react";
import type { QueryKey } from "@tanstack/react-query";
import { useId } from "react";
import { Link, useLocation, type LinkProps } from "react-router";
import { ChoiceCardMark, ChoiceCardText } from "./choice-card";
import { CHOICE_CARD_FOCUS, choiceCardClassName } from "./choice-card-styles";
import { cn } from "./class-names";
import { CountPeek, type CountPeekProps } from "./count-peek";
import type { StatedRefusal } from "./refusal";
import { Text } from "./text";
import { TextLink } from "./text-link";
import { addressWith, choosableOf, fallbackOf, useChosenCard, type OpensOn } from "./use-address-choice";

/** One card: what it chooses, the words to choose by, and what stands on the line under it. */
export type ChoiceCardsOption<TAnswer, TError, TRow, TKey extends QueryKey> = {
  /** What the address holds while this card is chosen. */
  value: string;
  label: string;
  /** The line to choose by, as the API or the contract's words give it. */
  description?: string;
  icon?: LucideIcon;
  /** Why the API says it cannot be chosen now: the card stays, is out of reach, and says why under itself. */
  refusal?: StatedRefusal | null;
  /** One link under the card, outside it: "How to Play". */
  link?: { label: string; to: LinkProps["to"] };
  /** The count under the card and the read of the names it opens: who this choice covers. */
  count?: Omit<CountPeekProps<TAnswer, TError, TRow, TKey>, "testId">;
};

/**
 * A handful of cards, one chosen, where the choice is kept in the page's address and decides what
 * the page below it is: the format of a contest being set up, then its setup, then where it
 * starts. The page reads the same choice with `useChosenCard` and draws the rest from it, so a
 * link to the page opens on the same card, and Back leaves the page.
 *
 * Three pieces offer one choice of a few, and where the choice goes says which:
 * - a value the form sends with the rest is `field.choice` (`look="cards"` for a line on each);
 * - a place in a page's address, where a name is enough to choose by, is `ChoiceList`, or a
 *   `FilterPicker` where it narrows a list;
 * - a place in the address that decides what the page below is, where each option needs a line to
 *   choose by, is this.
 *
 * - Props that matter: `param`, the address's name for the choice; `options`, in the API's order,
 *   each with its `description`, and under the card the API's `refusal`, one `link` and one
 *   `count` whose names open (`CountPeek`'s own props); `opensOn`, what is chosen while the address
 *   names none: the `first` card, `nothing`, or `{ value }`, the card the API names as the default.
 *   Give `useChosenCard` the same three.
 * - What it does: a card the API refuses is never the choice, by default or by address; a card is a link to this page with the choice changed and every other parameter
 *   kept. With changes in a form on the page, the form asks "Discard your changes?" first, as for
 *   any link. Cards in a row are one height and their lines start level; one a row on a phone.
 * - Don't: use it inside a form's `fields`, for more than a handful of options, or for a choice
 *   that only narrows a list. Give the form below it a `key` of the choice, so it starts again.
 */
export function ChoiceCards<TAnswer = unknown, TError = Error, TRow = unknown, TKey extends QueryKey = QueryKey>({
  label,
  opensOn = "first",
  options,
  param,
  testId,
}: {
  /** What is being chosen, over the cards: "Format". */
  label: string;
  opensOn?: OpensOn;
  options: readonly ChoiceCardsOption<TAnswer, TError, TRow, TKey>[];
  param: string;
  testId: string;
}) {
  const labelId = useId();
  const chosen = useChosenCard(param, options, opensOn);
  const fallback = fallbackOf(choosableOf(options), opensOn);
  const { search } = useLocation();
  // Cards with a line under them share their row's two tracks, so the lines start level.
  const hasLines = options.some((option) => option.refusal || option.link || option.count);
  return (
    <div aria-labelledby={labelId} className="space-y-2" data-testid={testId} role="group">
      <Text id={labelId} variant="strong">{label}</Text>
      <div className="grid gap-x-3 gap-y-4 md:grid-cols-2">
        {options.map((option) => (
          <div className={cn("grid content-start gap-y-1.5", hasLines ? "md:row-span-2 md:grid-rows-subgrid" : "md:content-stretch")} key={option.value}>
            <Card isChosen={option.value === chosen} option={option} search={addressWith(search, param, option.value, fallback)} testId={`${testId}-${option.value}`} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** The card and, outside it, the line that belongs to it. */
function Card<TAnswer, TError, TRow, TKey extends QueryKey>({ isChosen, option, search, testId }: {
  isChosen: boolean;
  option: ChoiceCardsOption<TAnswer, TError, TRow, TKey>;
  search: string;
  testId: string;
}) {
  const reasonId = useId();
  const { count, description, icon, label, link, refusal } = option;
  const look = cn(choiceCardClassName({ isOff: Boolean(refusal), isSelected: isChosen }), CHOICE_CARD_FOCUS);
  const content = (
    <>
      <ChoiceCardMark isSelected={isChosen} />
      <ChoiceCardText description={description} icon={icon} label={label} />
    </>
  );
  return (
    <>
      {refusal ? (
        // A link with nowhere to go: still reached by the keyboard, which then hears why.
        <span aria-current={isChosen ? "true" : undefined} aria-describedby={reasonId} aria-disabled className={look} data-testid={testId} role="link" tabIndex={0}>{content}</span>
      ) : (
        <Link
          aria-current={isChosen ? "true" : undefined}
          className={look}
          data-testid={testId}
          // Chosen already, so there is nowhere to go, and a form with changes has nothing to ask.
          onClick={isChosen ? (event) => event.preventDefault() : undefined}
          preventScrollReset
          replace
          to={{ search }}
        >
          {content}
        </Link>
      )}
      {refusal || link || count ? (
        <div className="space-y-1 px-1">
          {refusal ? <Text data-testid={`${testId}-refused`} id={reasonId} tone="muted" variant="caption">{refusal.words}</Text> : null}
          {/* On a phone the link is pressed 14px above its words: room for that, clear of the card and of the reason. */}
          {link || count ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 max-sm:pt-2.5">
              {link ? <TextLink size="sm" testId={`${testId}-link`} to={link.to} underline="always">{link.label}</TextLink> : null}
              {count ? <CountPeek {...count} testId={`${testId}-count`} /> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
