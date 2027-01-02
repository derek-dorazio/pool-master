import type { ReactNode } from "react";
import { Notice } from "./notice";
import type { StatedRefusal } from "./refusal";

/**
 * The one way a form frame says why the API refuses the whole form, wherever it stands: in a
 * notice at the top (`top`), which is also what the form's button is described by, or beside a
 * held button that may be on screen without the notice (`button`). There it is for the eye only:
 * a screen reader has the reason from the button already.
 */
export function RefusalReason(props: { refusal: StatedRefusal | null; testId: string } & ({ place: "top"; reasonId: string } | { place: "button" })) {
  const { refusal, testId } = props;
  if (refusal === null) return null;
  if (props.place === "button") {
    return <p aria-hidden="true" className="min-w-0 flex-1 basis-60 text-sm max-sm:basis-full [color:var(--text-secondary)] [overflow-wrap:anywhere]" data-testid={testId}>{refusal.words}</p>;
  }
  return <div className="mb-4"><Notice data-testid={testId} id={props.reasonId} tone="warning">{refusal.words}</Notice></div>;
}

/**
 * A form's fields under the API's refusal of the whole form, for the two form frames alone: the
 * refusal in a notice above them, and, unless the form submits what was made elsewhere, the
 * fields held so that nothing is typed to lose. With no refusal it is the fields.
 */
export function RefusableFields({ children, message, reasonId, refusal, staysLive, testId }: {
  children: ReactNode;
  /** The form's own message, between the refusal and the fields. */
  message: ReactNode;
  /** The notice's id, which the form's button is described by. */
  reasonId: string;
  refusal: StatedRefusal | null;
  /** A form that cannot be submitted yet keeps its fields: its reason is the ordinary state of a pick screen, and the name is typed meanwhile. */
  staysLive: boolean;
  /** The form's; the notice is `-refused`. */
  testId: string;
}) {
  return (
    <>
      <RefusalReason place="top" reasonId={reasonId} refusal={refusal} testId={`${testId}-refused`} />
      {message}
      <fieldset className="m-0 min-w-0 border-0 p-0" disabled={refusal !== null && !staysLive}>{children}</fieldset>
    </>
  );
}
