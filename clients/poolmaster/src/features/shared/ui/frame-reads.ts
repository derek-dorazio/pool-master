import { createContext } from "react";
import type { ReadFailure, ReadsState } from "./use-reads";

/** Whether the answers a page frame is drawing are the API's latest, or are being read again. */
export type FrameAnswers =
  | { status: "latest" }
  | { status: "readingAgain" }
  | { status: "failed"; failure: ReadFailure; /** Reads again what failed. */ retry: () => void; isRetrying: boolean };

const LATEST: FrameAnswers = { status: "latest" };
const READING_AGAIN: FrameAnswers = { status: "readingAgain" };

/**
 * Where the answers of the frames around a piece stand (`Page`, `PageByRead` and the frames
 * built on `PageOverReads`, and a list around its row's dialog), for a piece that takes an answer once. `FormPage` and `FormDialog` read it: a form
 * starts from its values one time, so it opens only on answers that are the latest. The frame
 * states it in the same draw that hands its body the data, so the two never disagree. `latest`
 * outside a frame that reads, so a form under no frame that reads is the only one that opens
 * at once. Internal to shared UI: it is not in the index, and no page reads or sets it.
 */
export const FrameReads = createContext<FrameAnswers>(LATEST);

/** A frame's answers under the frames around it: an outer frame still reading again comes first. */
export function frameAnswers(outer: FrameAnswers, own: ReadsState<unknown>): FrameAnswers {
  if (outer.status !== "latest") return outer;
  if (own.status === "failed") return { status: "failed", failure: own.failure, retry: own.retry, isRetrying: own.isRetrying };
  return own.status === "ready" ? LATEST : READING_AGAIN;
}
