import { displayString } from '@poolmaster/contract/display-strings';
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import { cn, PHONE_TAP_TARGET, TOP_EDGE_WHEN_REFUSED } from "./class-names";
import { FactValue, type Fact, type StatusFact } from "./fact-kinds";
import { Heading } from "./heading";
import { IconAvatar } from "./icon-avatar";
import { isFact } from "./is-fact";
import { hasActions, type ActionSlotValue } from "./action-data";
import { ActionSlot } from "./action-slot";

type Breadcrumb = {
  href?: string;
  label: string;
};

export type PageHeaderProps = {
  breadcrumbLabel?: string;
  /** The trail up to this page, on the header's first line above the title. */
  breadcrumbs?: Breadcrumb[];
  /**
   * Words under the facts, with the header's test id and `-description`: a rule the reader needs ("Members never see which plan it is
   * on"), or the entity's own words, such as a league's description. Never a sentence saying
   * what the page is: the title and the tab name already say it. A node the page drew is the old form
   * (`rules/architecture-principles.md` §5 row O).
   */
  description?: ReactNode;
  /**
   * One compact chip at the far right of the header's first line: the status the API sent, as a
   * `status` fact, drawn as its badge with the header's test id and `-status`. A node the page
   * drew, such as a count's chip, is the old form. It sits beside the
   * breadcrumb when there is one, otherwise at the end of the title row, after any actions, and
   * stays on the first line on a phone, so it adds no height.
   */
  status?: ReactNode | StatusFact;
  /**
   * A filter that changes the whole page, such as a season or sport picker (`FilterPicker`), on
   * the header's bottom line at its right end. A page's views are navigation, which the app
   * shell draws; the header holds none.
   */
  tabsEnd?: ReactNode;
  testId?: string;
  title: string;
  /** Beside the title, such as an info icon whose callout holds the subject's status. */
  titleAside?: ReactNode;
} & (
  /**
   * The right slot holds at most two small buttons about this page's subject. They sit beside
   * the title while they fit, and wrap under it on a phone when they don't.
   */
  | { actions?: ActionSlotValue; search?: never }
  /** Or the page's search box: beside the title on a desktop, a full-width line on a phone. */
  | { search: ReactNode; actions?: never }
) & (
  /** An icon, drawn in the standard avatar square and named `<title> icon`. */
  | { icon?: ReactNode; avatar?: never }
  /** A whole avatar of the caller's own, such as a team's in its icon colours. */
  | { avatar: ReactNode; icon?: never }
) & (
  /** One muted line of two or three facts, in the page's order; the header draws the dot between them. */
  | { facts?: readonly Fact[]; meta?: never }
  /** The same line drawn by the page: the old form (`rules/architecture-principles.md` §5 row O). */
  | { meta: ReactNode; facts?: never }
);

/**
 * The one header at the top of a page: an optional breadcrumb line, the title straight on the
 * page (no card), an optional icon, fact line, right slot and status chip, then a page filter
 * on a ruled bottom line. Title, facts and filter stay within about 100px on a desktop and
 * 120px on a phone.
 *
 * - Props that matter: `title` (straight on the page, never in a card); `titleAside` for a
 *   `HelpTip`; `breadcrumbs`; `icon` or `avatar`; `facts`, one line of `Fact`s ("12 members · 2 active
 *   contests"), dotted by the header; `actions`, at most two small buttons, or `search`, the page's search box (a
 *   full-width line on a phone, feeding a `DataGrid` through its `searchTerm`); `status`, a
 *   `status` fact drawn as its badge (Live, Final) at the far right of the first line, which stays there
 *   on a phone; `tabsEnd`, a filter that changes the whole page, such as
 *   a `FilterPicker`. `description` is only for a rule the reader needs or the
 *   entity's own words, never a sentence saying what the page is. Title, facts and filter fit in
 *   about 100px on a desktop and 120px on a phone. `Breadcrumbs` is exported for a header-like
 *   line elsewhere.
 */
export function PageHeader({
  actions,
  avatar,
  breadcrumbLabel = "Breadcrumbs",
  breadcrumbs,
  description,
  facts,
  icon,
  meta,
  search,
  status,
  tabsEnd,
  testId,
  title,
  titleAside,
}: PageHeaderProps) {
  const picture = avatar ?? (icon ? (
    <IconAvatar label={displayString('page.shared.pageHeaderIcon', { title })} size="md">
      {icon}
    </IconAvatar>
  ) : null);

  const factLine = facts?.length ? facts.map((fact, index) => <span key={index}><FactValue fact={fact} /></span>) : meta;
  const badge = isFact(status) ? <FactValue fact={status} testId={testId ? `${testId}-status` : undefined} /> : status;

  const hasTrail = Boolean(breadcrumbs?.length);
  const statusSlot = badge && !(isFact(status) && status.value === null) ? (
    <div
      className={cn("flex shrink-0 items-center", !hasTrail && "sm:order-last")}
      data-testid={testId ? `${testId}-status-slot` : undefined}
    >
      {badge}
    </div>
  ) : null;

  return (
    <header data-testid={testId}>
      {hasTrail ? (
        <div
          className="mb-2 flex items-center justify-between gap-3"
          data-testid={testId ? `${testId}-trail-row` : undefined}
        >
          <Breadcrumbs items={breadcrumbs ?? []} label={breadcrumbLabel} singleLine />
          {statusSlot}
        </div>
      ) : null}
      <div
        className={cn("flex flex-wrap items-center gap-x-4 gap-y-3", tabsEnd ? "pb-2" : "border-b border-border pb-3.5")}
        data-testid={testId ? `${testId}-title-row` : undefined}
      >
        {picture}
        {/* The title never gets narrower than 12rem: on a phone the actions wrap under it
            instead of squeezing it to a couple of letters. */}
        <div className="min-w-0 flex-[1_1_12rem]" data-testid={testId ? `${testId}-title-block` : undefined}>
          <div className="flex items-center gap-2">
            <Heading data-testid={testId ? `${testId}-name` : undefined} level={1} variant="pageTitle">
              {title}
            </Heading>
            {titleAside}
          </div>
          {factLine ? (
            // Each fact is an element of its own that ends with a dot before the next, so a
            // line that wraps ends on a dot rather than opening with one. A fact that draws nothing (a time that
            // has passed) takes no room and no dot.
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted-foreground [&>*:empty]:hidden [&>*:not(:empty):has(~_*:not(:empty))]:after:ml-1.5 [&>*:not(:empty):has(~_*:not(:empty))]:after:content-['·']"
              data-testid={testId ? `${testId}-meta` : undefined}
            >
              {factLine}
            </div>
          ) : null}
          {description ? (
            <div className="mt-1 max-w-3xl space-y-1 text-sm text-muted-foreground" data-testid={typeof description === "string" && testId ? `${testId}-description` : undefined}>{description}</div>
          ) : null}
        </div>
        {/* Without a trail the status ends the title row: beside the title on a phone, so it
            keeps the first line while actions wrap, and after the actions on a wider screen. */}
        {hasTrail ? null : statusSlot}
        {search ? (
          <div className="max-sm:basis-full sm:w-72" data-testid={testId ? `${testId}-search` : undefined}>
            {search}
          </div>
        ) : null}
        {hasActions(actions) ? (
          <div className={cn("flex flex-wrap items-center gap-2", TOP_EDGE_WHEN_REFUSED)} data-testid={testId ? `${testId}-actions` : undefined}>
            <ActionSlot about={title} actions={actions} place="header" testId={testId ? `${testId}-actions` : undefined} />
          </div>
        ) : null}
      </div>
      {tabsEnd ? (
        // The filter has the bottom line to itself, over the rule.
        <div className="flex justify-end border-b border-border pb-2" data-testid={testId ? `${testId}-tab-row` : undefined}>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">{tabsEnd}</div>
        </div>
      ) : null}
    </header>
  );
}

/**
 * A trail of links up to the current page, which is marked with `aria-current`. `singleLine`
 * keeps it to one line, shortening long names with an ellipsis, as on a page header's first line
 * beside its status chip.
 */
export function Breadcrumbs({
  items,
  label = "Breadcrumbs",
  singleLine = false,
}: {
  items: Breadcrumb[];
  label?: string;
  singleLine?: boolean;
}) {
  return (
    <nav aria-label={label} className="min-w-0">
      <ol className={cn("flex items-center gap-2 text-sm text-muted-foreground", singleLine ? "flex-nowrap" : "flex-wrap")}>
        {items.map((breadcrumb, index) => {
          const isLast = index === items.length - 1;

          return (
            <Fragment
              key={`${breadcrumb.label}-${breadcrumb.href ?? index}`}
            >
              <li
                // On one line the trail's first step keeps its whole name and later ones shorten.
                className={singleLine ? (index === 0 ? "shrink-0" : "min-w-0 truncate") : undefined}
                title={singleLine ? breadcrumb.label : undefined}
              >
                {isLast || !breadcrumb.href ? (
                  <span
                    aria-current={isLast ? "page" : undefined}
                    className="font-medium text-foreground"
                  >
                    {breadcrumb.label}
                  </span>
                ) : (
                  <Link
                    className={cn("rounded-sm font-medium text-foreground underline transition hover:opacity-80 focus-ring", PHONE_TAP_TARGET)}
                    to={breadcrumb.href}
                  >
                    {breadcrumb.label}
                  </Link>
                )}
              </li>
              {!isLast ? (
                <li
                  aria-hidden="true"
                  className="shrink-0 text-muted-foreground/70"
                >
                  /
                </li>
              ) : null}
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
