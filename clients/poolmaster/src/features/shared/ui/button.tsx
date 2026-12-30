import { Slot } from "@radix-ui/react-slot";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { Link, type LinkProps } from "react-router";
import { buttonVariants } from "./button-variants";
import { cn } from "./class-names";

/**
 * Where a button sits, never how it looks: its look is `variant`, `size` and `layout`, and a look
 * they don't offer is a new variant here. So a button takes no `className` or `style` (#1615, #3163).
 */
export type ButtonPlacement = {
  /** `full`: its container's width. `fullOnPhone`: full on a phone, its own width from `sm` up. */
  width?: "full" | "fullOnPhone";
  /** Keeps its own width in a flex row that runs short. */
  noShrink?: boolean;
  /** Pushed to the end of its flex row. */
  atRowEnd?: boolean;
  /** Space above it, from the content it follows. */
  spaceAbove?: boolean;
  /** A little space after it, from the text it leads. */
  spaceAfter?: boolean;
  /** Sits in a line of text without making the line taller: pulls back 4px (`sm`) or 8px (`md`) top and bottom. */
  inLine?: "sm" | "md";
};

const PLACEMENT_WIDTH = { full: "w-full", fullOnPhone: "w-full sm:w-auto" } as const;
const PLACEMENT_IN_LINE = { sm: "-my-1", md: "-my-2" } as const;

function placementClassName(placement: ButtonPlacement | undefined) {
  if (!placement) return undefined;
  return cn(
    placement.width ? PLACEMENT_WIDTH[placement.width] : null,
    placement.noShrink ? "shrink-0" : null,
    placement.atRowEnd ? "ml-auto" : null,
    placement.spaceAbove ? "mt-3" : null,
    placement.spaceAfter ? "mr-1" : null,
    placement.inLine ? PLACEMENT_IN_LINE[placement.inLine] : null,
  );
}

type ButtonLook = Omit<VariantProps<typeof buttonVariants>, "className"> & {
  /** For `variant="choice"`: the option is chosen. */
  isSelected?: boolean;
  placement?: ButtonPlacement;
};

export type ButtonProps = Omit<ComponentProps<"button">, "className" | "style"> &
  ButtonLook & {
    asChild?: boolean;
    /**
     * A write this button started is running: a spinner before the same words, `aria-busy`, and
     * presses ignored. Set only by the shared pieces that run a write, never by a page, so the
     * `Button` that `index.ts` exports does not take it (#4236).
     */
    busy?: boolean;
    /** In transition (#4236): the old way to say busy. It leaves with its last caller; new code gives the button its `action`. */
    isLoading?: boolean;
  };

/** The one busy mark: it takes the label's colour, and stands still for a person who asked for less motion. */
function BusySpinner() {
  return (
    <span
      aria-hidden="true"
      className="size-3.5 flex-none rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
      data-testid="button-busy-spinner"
    />
  );
}

export function Button({
  asChild = false,
  busy = false,
  children,
  disabled,
  isLoading = false,
  isSelected,
  layout,
  placement,
  size,
  type = "button",
  variant,
  ...props
}: ButtonProps) {
  const Component = asChild ? Slot : "button";
  const isBusy = busy || isLoading;

  return (
    <Component
      className={cn(buttonVariants({ layout, size, variant }), placementClassName(placement))}
      data-selected={isSelected || undefined}
      aria-busy={isBusy || undefined}
      disabled={disabled || isBusy}
      type={asChild ? undefined : type}
      {...props}
    >
      {/* A slotted child is the one element Slot takes, so it is handed over alone. */}
      {asChild ? children : <>{isBusy ? <BusySpinner /> : null}{children}</>}
    </Component>
  );
}

export type LinkButtonProps = Omit<LinkProps, "className" | "style"> &
  Omit<ButtonLook, "isSelected"> & {
    isDisabled?: boolean;
  };

export function LinkButton({
  children,
  isDisabled = false,
  layout,
  placement,
  size,
  variant,
  ...props
}: LinkButtonProps) {
  return (
    <Link
      aria-disabled={isDisabled}
      className={cn(
        buttonVariants({ layout, size, variant }),
        placementClassName(placement),
        isDisabled ? "pointer-events-none opacity-60" : null,
      )}
      {...props}
    >
      {children}
    </Link>
  );
}
