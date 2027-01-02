import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codePatternOf } from "@poolmaster/contract";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts } from "@/lib/toast-store";
import { FormDialog } from "./form-dialog";
import { Toaster } from "./toaster";

/** Stands in for a generated request schema: every limit below is the API's, read by the form. */
const zCreateAccountRequest = z.object({
  email: z.email(),
  inviteCode: z.string().regex(codePatternOf("LEAGUE_ADDRESS")).optional(),
  nickname: z.string().regex(/^[a-z]+$/).optional(),
  password: z.string().min(8),
  timeFormat: z.enum(["H12", "H24"]),
  colorScheme: z.enum(["LIGHT", "DARK"]).optional(),
  entriesPerMember: z.number().int().min(1).max(5),
  tiebreaker: z.number().nullish(),
  allowsLateEntries: z.boolean(),
});
type Body = z.output<typeof zCreateAccountRequest>;
type Request = { path: { id: string }; body: Body };
type Answer = { id: string };

const TIME_FORMATS = [{ value: "H12", label: "12-hour" }, { value: "H24", label: "24-hour" }] as const;
const COLOR_SCHEMES = [{ value: "LIGHT", label: "Light" }, { value: "DARK", label: "Dark" }] as const;
const log = { feature: "form-kinds-test", action: "account.create" };

function CreateAccount({ allowsLateEntries = false, lateEntriesLocked, send, tiebreakerRange }: { allowsLateEntries?: boolean; lateEntriesLocked?: string; send: (request: Request) => Promise<Answer>; tiebreakerRange?: { min: number; max: number } }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "We could not create that." }, log }));
  return (
    <FormDialog
      creates="Create account"
      fields={(field) => [
        field.text("email", { label: "Email", as: "email" }),
        field.text("inviteCode", { label: "Invite code", as: "code", codeKind: "LEAGUE_ADDRESS" }),
        field.text("nickname", { label: "Nickname" }),
        field.password("password", { label: "Password", autoComplete: "new-password", confirm: { label: "Confirm password" } }),
        field.select("timeFormat", { label: "Time format", options: TIME_FORMATS }),
        field.select("colorScheme", { label: "Colour scheme", options: COLOR_SCHEMES, noChoice: "Match my device" }),
        field.number("entriesPerMember", { label: "Entries per member" }),
        field.number("tiebreaker", { label: "Tiebreaker", ...tiebreakerRange }),
        field.yesNo("allowsLateEntries", { label: "Allow late entries", helperText: "Members can enter after the first game starts.", locked: lateEntriesLocked }),
      ]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "league-1" }, body: values })}
      schema={zCreateAccountRequest}
      testId="account"
      title="Create account"
      values={{ email: "", inviteCode: "", nickname: "", password: "", timeFormat: "H12", colorScheme: "", entriesPerMember: 1, tiebreaker: "", allowsLateEntries }}
      write={write}
    />
  );
}

function show(props: Parameters<typeof CreateAccount>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><CreateAccount {...props} /><Toaster /></QueryClientProvider>);
}

const lands = () => vi.fn((_request: Request) => Promise.resolve<Answer>({ id: "account-1" }));
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const create = () => fireEvent.click(screen.getByRole("button", { name: "Create account" }));
function fillRequired() {
  type("account-email", "pat@example.com");
  type("account-password", "long enough");
  type("account-password-again", "long enough");
}

afterEach(() => dismissAllToasts());

describe("the form's field kinds", () => {
  it("has a create dialog's button on from the start under the create word, and sends each kind as the API's type", async () => {
    const send = lands();
    show({ send });

    expect(screen.getByRole("button", { name: "Create account" })).toBeEnabled();
    fillRequired();
    type("account-inviteCode", "ABCD");
    type("account-timeFormat", "H24");
    type("account-entriesPerMember", "3");
    fireEvent.click(screen.getByTestId("account-allowsLateEntries"));
    create();

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toEqual({
      path: { id: "league-1" },
      body: { email: "pat@example.com", inviteCode: "ABCD", password: "long enough", timeFormat: "H24", entriesPerMember: 3, tiebreaker: null, allowsLateEntries: true },
    });
  });

  it("ticks and sends a locked yes or no as the API answers it now, when that changed after the form opened", async () => {
    const send = lands();
    const { rerender } = show({ lateEntriesLocked: "The first game has started.", send });
    fillRequired();
    expect(screen.getByTestId("account-allowsLateEntries")).not.toBeChecked();
    rerender(<QueryClientProvider client={new QueryClient()}><CreateAccount allowsLateEntries lateEntriesLocked="The first game has started." send={send} /><Toaster /></QueryClientProvider>);

    expect(screen.getByTestId("account-allowsLateEntries")).toBeChecked();
    expect(screen.getByTestId("account-allowsLateEntries")).toBeDisabled();
    create();

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toMatchObject({ allowsLateEntries: true, email: "pat@example.com" });
  });

  it("turns small letters typed into a code field into the capitals it shows, and sends those", async () => {
    const send = lands();
    show({ send });

    fillRequired();
    type("account-inviteCode", "ab12cd");
    expect(screen.getByTestId("account-inviteCode")).toHaveValue("AB12CD");
    create();

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.inviteCode).toBe("AB12CD");
  });

  it("leaves the caret where a small letter was typed in the middle of a code", () => {
    show({ send: lands() });
    const box = screen.getByTestId<HTMLInputElement>("account-inviteCode");
    type("account-inviteCode", "ABCD");

    // What a browser leaves after "x" is typed between B and C: the new text, with the caret after it.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(box, "ABxCD");
    box.setSelectionRange(3, 3);
    fireEvent.input(box);

    expect(box).toHaveValue("ABXCD");
    expect(box.selectionStart).toBe(3);
  });

  it("says to check a field under it, and takes the keyboard there, when the failed check has no words of its own", async () => {
    const send = lands();
    show({ send });

    fillRequired();
    type("account-nickname", "AB12");
    create();

    expect(await screen.findByText("Check Nickname.")).toBeInTheDocument();
    expect(screen.getByTestId("account-nickname")).toHaveFocus();
    expect(send).not.toHaveBeenCalled();
  });

  it("says what a code of the field's kind may hold when the typed one breaks its rule", async () => {
    const send = lands();
    show({ send });

    fillRequired();
    type("account-inviteCode", "AB!D");
    create();

    expect(await screen.findByText("Invite code needs 3 to 16 letters or numbers.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("says an email is not valid from the schema's own check, and gives the email box the email keyboard", async () => {
    const send = lands();
    show({ send });

    fillRequired();
    type("account-email", "pat at example");
    create();

    expect(await screen.findByText("Enter a valid email address.")).toBeInTheDocument();
    expect(screen.getByTestId("account-email")).toHaveAttribute("inputmode", "email");
    expect(send).not.toHaveBeenCalled();
  });

  it("says the passwords do not match under the second box, sends nothing, and clears it when the second box is typed in again", async () => {
    const send = lands();
    show({ send });

    fillRequired();
    type("account-password-again", "long enuogh");
    create();

    expect(await screen.findByText("Passwords do not match.")).toBeInTheDocument();
    expect(screen.getByTestId("account-password-again")).toHaveAccessibleDescription("Passwords do not match.");
    expect(send).not.toHaveBeenCalled();

    type("account-password-again", "long enough");
    await waitFor(() => expect(screen.queryByText("Passwords do not match.")).not.toBeInTheDocument());
    create();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });

  it("says the API's own check on a password before the form's check that the two match", async () => {
    show({ send: lands() });

    type("account-email", "pat@example.com");
    type("account-password", "short");
    create();

    expect(await screen.findByText("Password must be at least 8 characters.")).toBeInTheDocument();
    expect(screen.queryByText("Passwords do not match.")).not.toBeInTheDocument();
  });

  it("says an empty box is required, not too short, and keeps the length words for what was typed", async () => {
    const send = lands();
    show({ send });

    type("account-email", "pat@example.com");
    create();
    expect(await screen.findByText("Password is required.")).toBeInTheDocument();
    expect(screen.queryByText("Password must be at least 8 characters.")).not.toBeInTheDocument();

    type("account-password", "ab");
    expect(await screen.findByText("Password must be at least 8 characters.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a password as typed, keeping a space at its end", async () => {
    const send = lands();
    show({ send });

    type("account-email", "pat@example.com");
    type("account-password", "trailing space ");
    type("account-password-again", "trailing space ");
    create();

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.password).toBe("trailing space ");
  });

  it("offers no blank choice on a select the API requires, and a blank one sent as absent on a select it does not", async () => {
    const send = lands();
    show({ send });

    expect(within(screen.getByTestId("account-timeFormat")).getAllByRole("option")).toHaveLength(2);
    expect(within(screen.getByTestId("account-colorScheme")).getAllByRole("option")).toHaveLength(3);
    expect(screen.getByTestId("account-colorScheme")).toHaveDisplayValue("Match my device");
    fillRequired();
    create();

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.colorScheme).toBeUndefined();
  });

  it("reads a number's bounds from the schema and says them in words", async () => {
    const send = lands();
    show({ send });

    fillRequired();
    type("account-entriesPerMember", "9");
    create();
    expect(await screen.findByText("Entries per member must be at most 5.")).toBeInTheDocument();

    type("account-entriesPerMember", "0");
    create();
    expect(await screen.findByText("Entries per member must be at least 1.")).toBeInTheDocument();

    type("account-entriesPerMember", "");
    create();
    expect(await screen.findByText("Entries per member is required.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("checks a number against a range an API read gave, which no schema holds", async () => {
    const send = lands();
    show({ send, tiebreakerRange: { min: 10, max: 90 } });

    fillRequired();
    type("account-tiebreaker", "95");
    create();
    expect(await screen.findByText("Tiebreaker must be at most 90.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();

    type("account-tiebreaker", "45");
    create();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.tiebreaker).toBe(45);
  });

  it("draws a yes or no as a checkbox named by its label, with its help line read out", () => {
    show({ send: lands() });

    const box = screen.getByRole("checkbox", { name: "Allow late entries" });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription("Members can enter after the first game starts.");
  });
});

describe("a locked select left empty", () => {
  function Locked({ noChoice }: { noChoice?: string }) {
    const [write] = useState(() => apiWrite(() => ({ mutationFn: (_request: { path: { id: string }; body: { colorScheme?: "LIGHT" | "DARK" } }) => Promise.resolve({ id: "account-1" }) }), { invalidates: () => [], log }));
    const [client] = useState(() => new QueryClient());
    return (
      <QueryClientProvider client={client}>
        <FormDialog
          fields={(field) => [field.select("colorScheme", { label: "Colour scheme", options: COLOR_SCHEMES, noChoice, locked: "Set by your league." })]}
          onClose={() => undefined}
          open
          request={(values) => ({ path: { id: "league-1" }, body: values })}
          schema={zCreateAccountRequest.pick({ colorScheme: true })}
          testId="locked"
          title="Colour"
          values={{ colorScheme: "" }}
          write={write}
        />
      </QueryClientProvider>
    );
  }

  it.each([[undefined, "None"], ["Match my device", "Match my device"]])("shows the words of its empty choice (%s shows %s)", (noChoice, shown) => {
    render(<Locked noChoice={noChoice} />);

    expect(screen.getByTestId("locked-colorScheme")).toHaveTextContent(shown);
  });
});

describe("a select's empty choice", () => {
  const zTheme = z.object({ colorScheme: z.enum(["LIGHT", "DARK"]).optional(), tiebreak: z.enum(["LIGHT", "DARK"]).nullable().optional() });

  function Theme({ start }: { start: "" | "LIGHT" }) {
    const [write] = useState(() => apiWrite(() => ({ mutationFn: (_request: { body: z.output<typeof zTheme> }) => Promise.resolve({ id: "account-1" }) }), { invalidates: () => [], log }));
    const [client] = useState(() => new QueryClient());
    return (
      <QueryClientProvider client={client}>
        <FormDialog
          fields={(field) => [
            field.select("colorScheme", { label: "Theme", options: COLOR_SCHEMES }),
            field.select("tiebreak", { label: "Tiebreak", options: COLOR_SCHEMES }),
          ]}
          onClose={() => undefined}
          open
          request={(values) => ({ body: values })}
          schema={zTheme}
          testId="theme"
          title="Theme"
          values={{ colorScheme: start, tiebreak: start }}
          write={write}
        />
      </QueryClientProvider>
    );
  }
  const optionsOf = (testId: string) => within(screen.getByTestId(testId)).getAllByRole("option").map((option) => option.textContent);

  it("is not listed on a field with a value that may only be left out, since leaving it out means unchanged", () => {
    render(<Theme start="LIGHT" />);

    expect(optionsOf("theme-colorScheme")).toEqual(["Light", "Dark"]);
  });

  it("is listed where the value can be cleared, even once one is chosen", () => {
    render(<Theme start="LIGHT" />);

    expect(optionsOf("theme-tiebreak")).toEqual(["None", "Light", "Dark"]);
  });

  it("is listed on a field that may be left out and opens empty, so the box shows what it holds", () => {
    render(<Theme start="" />);

    expect(screen.getByTestId("theme-colorScheme")).toHaveDisplayValue("None");
  });
});
