import { useRef, type ReactNode, type RefObject } from "react";
import { Button } from "./action-button";
import { ActionData, type ActionInMenu, type DrawnAction } from "./action-data";
import { Button as BaseButton, LinkButton, type ButtonPlacement } from "./button";
import { Heading } from "./heading";
import { HELD } from "./held-button";
import { JoinFormData } from "./join-form";
import { Stack } from "./layout";
import { PageOverReads, type PageEnd, type PageReads } from "./page";
import { TitlePlaceholder } from "./pending-page";
import { StickyActionBar } from "./sticky-action-bar";
import { TileFrame } from "./tile";
import type { Read, ReadsData } from "./use-reads";

/** What the person does on the page: its one form, or its actions, or nothing. Never two of them. */
type JoinWork<TRead extends Read> =
  | {
      /** Made with `joinForm`. */
      form: (data: ReadsData<TRead>) => JoinFormData;
      actions?: never;
      handWiredForm?: never;
    }
  | {
      /** Made with `actionOf`, in order of importance: the first is the main one, which the phone's bar repeats. */
      actions: (data: ReadsData<TRead>) => readonly ActionData[];
      form?: never;
      handWiredForm?: never;
    }
  | {
      /**
       * In transition (`rules/architecture-principles.md` §5 row K): a form that is not on the
       * shared form yet, drawn by the page with its own button. It takes no new caller.
       */
      handWiredForm: (data: ReadsData<TRead>) => ReactNode;
      form?: never;
      actions?: never;
    }
  | { form?: never; actions?: never; handWiredForm?: never };

export type PublicInviteJoinPageProps<TRead extends Read> = PageReads<TRead> & {
  /** What the invitation leads to (`InvitationCard`). Nothing here saves. */
  children: (data: ReadsData<TRead>) => ReactNode;
  /** Why the invitation that was read cannot be used, from the state the API sent; null when it can. */
  ended: (data: ReadsData<TRead>) => PageEnd | null;
  title: (data: ReadsData<TRead>) => string;
} & JoinWork<TRead>;

/**
 * The frame of a public invitation or join page: one centred card with the page's title, what
 * the invitation leads to, and the one thing to do about it.
 *
 * It runs the invitation's read and draws every state but the loaded one, as `Page` does: a
 * placeholder title over the loading or failed line, and a `StatusPage` with the way back for a
 * link the API does not know, or one that is not this viewer's. An invitation that was read but has
 * `ended` (expired, withdrawn, used) is the same `StatusPage`. The page's own test id names the
 * parts: `-loading`, `-error`, `-not-found`, `-no-access`, `-ended`, `-sticky`.
 *
 * Use it for: a page someone reaches from an invite link and is asked to join from.
 *
 * Do not use it for: a page inside the app (`Page`); a page that is only a status (`StatusPage`).
 *
 * - Props that matter: `form`, the page's one form, made with `joinForm` from the data `FormPage`
 *   takes. The frame draws it as a section after `children`, and the form owns its button, its
 *   refusal and the phone's bar. `actions`, for a page with no form: `actionOf` data, the main one
 *   first. On a phone a bar at the bottom keeps that one in reach while the row is out of view.
 *   The type takes one of the two, or neither. `ended` turns the state the API sent into the
 *   words of the page; it compares no date.
 */
export function PublicInviteJoinPage<TRead extends Read>({
  actions,
  children,
  form,
  handWiredForm,
  title,
  ...reading
}: PublicInviteJoinPageProps<TRead>) {
  const { testId } = reading;
  return (
    <PageOverReads
      {...reading}
      frame={(data, body) => (
        <main className="mx-auto flex min-h-screen w-full max-w-3xl items-center px-4 pb-20 pt-10 md:pb-10" data-testid={testId}>
          <TileFrame className="w-full" padding="lg" radius="panel">
            <Stack gap="section">
              {data === undefined ? <TitlePlaceholder /> : <Heading level={1} variant="page">{title(data.is)}</Heading>}
              {body}
            </Stack>
          </TileFrame>
        </main>
      )}
      size="plain"
    >
      {(data) => (
        <Stack gap="section">
          {children(data)}
          {form === undefined ? null : JoinFormData.sectionOf(form(data))}
          {handWiredForm?.(data)}
          {actions === undefined ? null : <JoinActions actions={actions(data)} testId={testId} />}
        </Stack>
      )}
    </PageOverReads>
  );
}

/** The page's actions, the main one last in the row and alone in the phone's bar while the row is out of view. */
function JoinActions({ actions, testId }: { actions: readonly ActionData[]; testId: string }) {
  const row = useRef<HTMLDivElement>(null);
  if (actions.length === 0) return null;
  const [main, ...others] = actions.map((action) => ActionData.drawnOf(action));
  const rest = others.reverse().map((action) => <span className="contents" key={action.label}>{action.button({ isMain: false, size: "md" })}</span>);
  const place = { action: main, barTestId: `${testId}-sticky`, rest, row };
  const { menu } = main;
  if (main.unavailable === undefined && "useRun" in menu) return <RunningMain {...place} useRun={menu.useRun} />;
  return <MainInBothPlaces {...place} draw={(copy) => <StillButton action={main} {...copy} />} />;
}

type MainPlace = { action: DrawnAction; barTestId: string; rest: ReactNode; row: RefObject<HTMLDivElement | null> };
type Copy = { placement?: ButtonPlacement; testId: string | undefined };

/** The main action drawn twice: at the end of its row, and in the phone's bar. */
function MainInBothPlaces({ action, barTestId, draw, rest, row }: MainPlace & { draw: (copy: Copy) => ReactNode }) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-3" ref={row}>
        {rest}
        {draw({ testId: action.testId })}
      </div>
      <StickyActionBar testId={barTestId} watch={row}>
        {draw({ placement: { width: "full" }, testId: action.testId === undefined ? undefined : `${action.testId}-sticky` })}
      </StickyActionBar>
    </>
  );
}

/** A main action that goes or opens somewhere, or cannot be pressed now. */
function StillButton({ action: { label, menu, unavailable }, placement, testId }: Copy & { action: DrawnAction }) {
  if (unavailable !== undefined) return <Button data-testid={testId} placement={placement} unavailable={unavailable}>{label}</Button>;
  if ("to" in menu) return <LinkButton data-testid={testId} placement={placement} state={menu.state} to={menu.to}>{label}</LinkButton>;
  return <Button data-testid={testId} onClick={"onSelect" in menu ? menu.onSelect : undefined} placement={placement}>{label}</Button>;
}

/** A main action that runs a write: one run behind both of its buttons, so the join cannot be sent once from each. */
function RunningMain({ useRun, ...place }: MainPlace & { useRun: Extract<ActionInMenu, { useRun: unknown }>["useRun"] }) {
  const { isBusy, isHeld, press, question } = useRun({ onRunEnd: () => undefined });
  return (
    <>
      <MainInBothPlaces
        {...place}
        draw={({ placement, testId }) => (
          <BaseButton {...(isHeld ? HELD : null)} busy={isBusy} data-testid={testId} onClick={press} placement={placement}>{place.action.label}</BaseButton>
        )}
      />
      {question}
    </>
  );
}
