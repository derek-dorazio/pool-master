import { displayString } from '@poolmaster/contract/display-strings';
import { Eye, EyeOff } from "lucide-react";
import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { buttonVariants } from "./button-variants";
import { cn, type Unstyled } from "./class-names";
import { HelpTip } from "./help-tip";

type FormFieldProps = {
  children: ReactNode;
  error?: string;
  /** How the field works, behind a (?) after the label: never a sentence under the field. */
  help?: string;
  /** One short line about format or result only. */
  helperText?: string;
  id?: string;
  label: string;
  labelAddon?: string;
  /** Says "(optional)" after the label. A required field carries no mark. */
  optional?: boolean;
};

/**
 * A label, its input and its error. `Input`, `Select`, `Textarea`, `Checkbox` and `PasswordInput`
 * come from the same file.
 *
 * - Don't: use a bare `<input>`, or `type="password"` on an `Input`; `PasswordInput` carries its
 *   own Show password button.
 */
export function FormField({
  children,
  error,
  help,
  helperText,
  id,
  label,
  labelAddon,
  optional = false,
}: FormFieldProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const helperTextId = helperText ? `${fieldId}-helper` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const describedBy =
    [helperTextId, errorId].filter(Boolean).join(" ") || undefined;
  const renderedChildren = isValidElement<{
    "aria-describedby"?: string;
    "aria-invalid"?: boolean;
    id?: string;
  }>(children)
    ? cloneElement(
        children,
        {
          "aria-describedby": describedBy,
          "aria-invalid": Boolean(error) || undefined,
          id: children.props.id ?? fieldId,
        },
      )
    : children;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-1.5">
          <label className="text-sm font-medium" htmlFor={fieldId}>
            {label}
            {optional ? <span className="font-normal text-muted-foreground"> {displayString('page.shared.formFieldOptional')}</span> : null}
          </label>
          {help ? (
            <HelpTip label={displayString('page.shared.aboutLabel', { label })} testId={`${fieldId}-help`}>
              {help}
            </HelpTip>
          ) : null}
        </span>
        {labelAddon ? (
          <div className="text-xs text-muted-foreground">{labelAddon}</div>
        ) : null}
      </div>
      {renderedChildren}
      {helperText ? (
        <p className="text-xs text-muted-foreground" id={helperTextId}>
          {helperText}
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive [overflow-wrap:anywhere]" id={errorId}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

const controlClassName =
  "w-full rounded-2xl border border-border bg-background px-4 py-3 text-base text-foreground outline-none sm:text-sm transition placeholder:text-muted-foreground focus:border-primary disabled:cursor-not-allowed disabled:opacity-70";

/** An input a shared piece lays something over or beside. Not exported from `index.ts`. */
export function InputFrame({ as, className, ...props }: ComponentProps<"input"> & { as?: "code" }) {
  return <input className={cn(controlClassName, as === "code" && "font-mono", className)} {...props} />;
}

export type InputProps = Unstyled<ComponentProps<"input">> & {
  /**
   * `code` for text a person copies or types exactly, such as a web address: even-width letters.
   * It does not change the case. The shared form's `text` field adds capitals of its own to it,
   * for a short code a person types.
   */
  as?: "code";
};

export function Input(props: InputProps) {
  return <InputFrame {...props} />;
}

export type PasswordInputProps = Omit<InputProps, "as" | "type">;

/**
 * A password box with an eye button inside its right edge that shows or hides what was typed.
 * It starts hidden. The button's name stays "Show password" and `aria-pressed` says whether it
 * is on, so a screen reader hears one control with a state rather than a label that flips.
 */
export function PasswordInput({ id, ...props }: PasswordInputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [isVisible, setIsVisible] = useState(false);
  const Icon = isVisible ? EyeOff : Eye;

  return (
    <div className="relative">
      <InputFrame
        className="pr-14"
        id={inputId}
        {...props}
        type={isVisible ? "text" : "password"}
      />
      <button
        aria-controls={inputId}
        aria-label={displayString('page.shared.formFieldShowPassword')}
        aria-pressed={isVisible}
        className={cn(buttonVariants({ size: "icon", variant: "ghost" }), "absolute right-1 top-1/2 h-10 w-10 -translate-y-1/2 rounded-xl")}
        disabled={props.disabled}
        onClick={() => setIsVisible((visible) => !visible)}
        type="button"
      >
        <Icon aria-hidden className="text-muted-foreground" size={18} />
      </button>
    </div>
  );
}

export type CheckboxProps = Unstyled<Omit<ComponentProps<"input">, "type">> & {
  /** Tri-state visual: overrides `checked` styling when a subset is selected. */
  indeterminate?: boolean;
};

export function Checkbox({
  indeterminate = false,
  ref,
  ...props
}: CheckboxProps) {
  const innerRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (innerRef.current) {
      innerRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <input
      className="h-4 w-4 shrink-0 max-sm:size-6 rounded border border-border bg-background accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-70"
      ref={(node) => {
        innerRef.current = node;
        if (typeof ref === "function") {
          ref(node);
        } else if (ref) {
          ref.current = node;
        }
      }}
      type="checkbox"
      {...props}
    />
  );
}

export type SelectProps = Unstyled<ComponentProps<"select">>;

/** A select a shared piece sizes for its own bar. Not exported from `index.ts`. */
export function SelectFrame({ className, ...props }: ComponentProps<"select">) {
  return <select className={cn(controlClassName, className)} {...props} />;
}

export function Select(props: SelectProps) {
  return <SelectFrame {...props} />;
}

export type TextareaProps = Unstyled<ComponentProps<"textarea">>;

export function Textarea(props: TextareaProps) {
  return (
    <textarea className={cn(controlClassName, "min-h-24")} {...props} />
  );
}
