import type { ReactNode } from "react";
import { Notice } from "./notice";
import type { StatedRefusal } from "./refusal";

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
      {refusal === null ? null : <div className="mb-4"><Notice data-testid={`${testId}-refused`} id={reasonId} tone="warning">{refusal.words}</Notice></div>}
      {message}
      <fieldset className="m-0 min-w-0 border-0 p-0" disabled={refusal !== null && !staysLive}>{children}</fieldset>
    </>
  );
}
