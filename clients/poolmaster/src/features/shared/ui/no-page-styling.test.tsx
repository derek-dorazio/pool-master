import { forwardRef, memo, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import * as billingPieces from "@/features/billing/components";
import * as championshipPieces from "@/features/championships/components";
import * as contestTypePieces from "@/features/contest-types/components";
import * as contestPieces from "@/features/contests/components";
import * as eventPagePieces from "@/features/event-pages/components";
import * as leaguePieces from "@/features/leagues/components";
import * as planPieces from "@/features/plans/components";
import * as sportLeaguePieces from "@/features/sport-leagues/components";
import * as sharedPieces from "./index";

/** The props that let a page style a piece from outside: `className`, `style`, or a class for one part of it. */
type StylingProp = "className" | "style" | `${string}ClassName`;

/** The ways in that one variant of a piece's props leaves open. A rest that takes any key takes `className` too. */
type WaysInOf<TProps> = TProps extends unknown
  ? string extends keyof TProps ? "any prop at all" : Extract<keyof TProps, StylingProp>
  : never;

type IsAny<T> = 0 extends 1 & T ? true : false;

type PropsWaysIn<TProps> = unknown extends TProps ? "its props cannot be read" : WaysInOf<TProps>;

/**
 * What a page could style `TPiece` with; `never` for a closed piece. A piece whose props cannot be
 * read is reported, never skipped. A plain constant is not a piece.
 */
type WaysIn<TPiece> = IsAny<TPiece> extends true
  ? "its props cannot be read"
  : TPiece extends string | number
    ? never
    : TPiece extends (...args: infer TArgs) => unknown
      ? TArgs extends [] ? never : PropsWaysIn<Exclude<TArgs[0], undefined>>
      : TPiece extends (props: infer TProps, ...rest: never[]) => unknown
        ? PropsWaysIn<TProps>
        : "its props cannot be read";

/** The exports of an index that are pieces: named with a capital, as a component is. */
type PieceName<TName> = TName extends `${infer TFirst}${string}` ? (TFirst extends Uppercase<TFirst> ? TName : never) : never;

/** The pieces of an index a page could still style. */
type OpenPieces<TIndex> = { [TName in keyof TIndex]: [WaysIn<TIndex[TName]>] extends [never] ? never : PieceName<TName> }[keyof TIndex];

/** Takes an index only when none of its pieces is open; the compile error names the open ones. */
function takesNoStyling<TIndex extends object>(index: TIndex & ([OpenPieces<TIndex>] extends [never] ? unknown : { pagesCanStyle: OpenPieces<TIndex> })) {
  return Object.keys(index);
}

// One of each shape a component comes in, each open in one way.
const Plain = (props: { children?: ReactNode; className?: string }) => <div {...props} />;
const Part = (props: { label: string; rowClassName?: string }) => <div className={props.rowClassName}>{props.label}</div>;
const Generic = <TRow,>(props: { idOf: (row: TRow) => string; rows: readonly TRow[]; style?: CSSProperties }) => <div style={props.style}>{props.rows.map(props.idOf)}</div>;
const Extended = (props: HTMLAttributes<HTMLDivElement> & { tone?: string }) => <div {...props} />;
const Rest = (props: Record<string, unknown> & { label: string }) => <div>{props.label}</div>;
const OneVariant = (props: { look: "a" } | { className?: string; look: "b" }) => <div>{props.look}</div>;
const Forwarded = forwardRef<HTMLDivElement, { className?: string }>(function Forwarded(props, ref) {
  return <div {...props} ref={ref} />;
});
const Memoized = memo(Plain);
const Optional = (props: { className?: string } = {}) => <div {...props} />;
const Unreadable = (props: unknown) => <div>{String(props)}</div>;
const Closed = memo(function Closed(props: { children?: ReactNode }) {
  return <div {...props} />;
});

describe("shared pieces and page styling", () => {
  it("compiles only while no piece the index exports takes a class or a style, so a page cannot restyle one", () => {
    // A compile error here names the piece: give the look a named option instead.
    expect(takesNoStyling(sharedPieces)).toContain("Notice");
  });

  it("compiles only while no product piece takes a class or a style, in every feature's components folder", () => {
    // A new folder's index is imported above and added here; the last line fails until it is.
    const held = {
      billing: takesNoStyling(billingPieces),
      championships: takesNoStyling(championshipPieces),
      "contest-types": takesNoStyling(contestTypePieces),
      contests: takesNoStyling(contestPieces),
      "event-pages": takesNoStyling(eventPagePieces),
      leagues: takesNoStyling(leaguePieces),
      plans: takesNoStyling(planPieces),
      "sport-leagues": takesNoStyling(sportLeaguePieces),
    };
    expect(held.contests).toContain("Leaderboard");
    expect(held["event-pages"]).toContain("LandingSection");

    const folders = Object.keys(import.meta.glob("/src/features/*/components/index.ts")).map((path) => path.split("/")[3]);
    expect(Object.keys(held).sort()).toEqual(folders.sort());
  });

  it("would refuse every shape of piece that takes one, and one whose props it cannot read", () => {
    // @ts-expect-error -- a plain component that takes a class
    takesNoStyling({ Plain });
    // @ts-expect-error -- a class for one part of a component
    takesNoStyling({ Part });
    // @ts-expect-error -- a generic component that takes a style
    takesNoStyling({ Generic });
    // @ts-expect-error -- an element's own props, which bring both
    takesNoStyling({ Extended });
    // @ts-expect-error -- a rest that takes any prop
    takesNoStyling({ Rest });
    // @ts-expect-error -- a class in one variant of a union
    takesNoStyling({ OneVariant });
    // @ts-expect-error -- through forwardRef
    takesNoStyling({ Forwarded });
    // @ts-expect-error -- through memo
    takesNoStyling({ Memoized });
    // @ts-expect-error -- props that may be left out as a whole
    takesNoStyling({ Optional });
    // @ts-expect-error -- reported, not skipped
    takesNoStyling({ Unreadable });
    // @ts-expect-error -- one open piece among closed ones
    takesNoStyling({ Closed, Plain });

    expect(takesNoStyling({ Closed, LIMIT: 3, useThing: (className: string) => className })).toEqual(["Closed", "LIMIT", "useThing"]);
  });
});
