import { createElement, type ReactElement } from "react";
import type { WriteRequest } from "@/lib/api-writes";
import type { FormOf, FormSchema } from "./form";
import { FormPage, type FormPageProps } from "./form-page";

/** The page's one form: the form's own five things, and what `FormPage` says around them as a section. */
type JoinForm<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest> =
  FormOf<Schema, TAnswer, TRequest> & Pick<Extract<FormPageProps<FormSchema, unknown, WriteRequest>, { inSection: true }>, "cancelTo" | "help" | "otherWay" | "refusal" | "title"> &
  /** Joining always goes somewhere: into what was joined. */
  { then: (answer: TAnswer) => void };

/** A join page's one form, made only by `joinForm`. Opaque to a page, as an action is. */
export class JoinFormData {
  readonly #section: ReactElement;

  constructor(section: ReactElement) {
    this.#section = section;
  }

  /** For the frame alone. */
  static sectionOf(form: JoinFormData): ReactElement {
    return form.#section;
  }
}

/**
 * The form a join page gives its frame, as data: what `FormPage` takes for a section. The frame
 * draws it, so the page neither places a form nor adds anything beside it.
 */
export function joinForm<Schema extends FormSchema, TAnswer, TRequest extends WriteRequest>(form: JoinForm<Schema, TAnswer, TRequest>): JoinFormData {
  return new JoinFormData(createElement(FormPage<Schema, TAnswer, TRequest>, { ...form, inSection: true }));
}
