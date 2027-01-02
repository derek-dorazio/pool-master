import type { ReactNode } from "react";
import type { ActionData } from "./action-data";
import { Heading } from "./heading";
import { JoinFormData } from "./join-form";
import { Stack } from "./layout";
import { MainActionTwice } from "./main-action-twice";
import { PageOverReads, type PageEnd, type PageReads } from "./page";
import { TitlePlaceholder } from "./header-placeholder";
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
        <div className="mx-auto flex min-h-screen w-full max-w-3xl items-center px-4 pb-20 pt-10 md:pb-10" data-testid={testId}>
          <TileFrame className="w-full" padding="lg" radius="panel">
            <Stack gap="section">
              {data === undefined ? <TitlePlaceholder /> : <Heading level={1} variant="page">{title(data.is)}</Heading>}
              {body}
            </Stack>
          </TileFrame>
        </div>
      )}
      size="plain"
    >
      {(data) => (
        <Stack gap="section">
          {children(data)}
          {form === undefined ? null : JoinFormData.sectionOf(form(data))}
          {handWiredForm?.(data)}
          {actions === undefined ? null : <MainActionTwice actions={actions(data)} barTestId={`${testId}-sticky`} place="cardEnd" />}
        </Stack>
      )}
    </PageOverReads>
  );
}
