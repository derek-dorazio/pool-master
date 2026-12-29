/**
 * The settled part of the boards this task computed lately (#4098): what a board of a contest over
 * several weeks reads from its settled weeks' saved rows (a pick'em board's saved totals, a survivor
 * board's saved weeks), kept apart from the board's live part under the version the board's key
 * gives it (`ContestBoardKey.settled`).
 *
 * A board is computed again on every live score, and its settled part did not change: a read under
 * the same version answers from the kept part with no statement. A settle or a Re-settle moves the
 * version, and the next read replaces the part. The version is read before the part, so a kept part
 * is never older than its version.
 *
 * Nothing is kept inside a unit of work, which sees its own uncommitted rows, or for a read that
 * names no version (an email's board, computed afresh). A read that fails keeps nothing. Kept parts
 * are shared between readers: treat them as read-only. Nothing is written to the database.
 */
import { inUnitOfWork } from '../../core/unit-of-work';
import type { LeaderboardKind } from '@poolmaster/shared/domain';

/** Whose settled part: one is kept a contest and board kind. */
export interface SettledPartSubject {
  contestId: string;
  kind: LeaderboardKind;
}

/** One task's settled parts, at most `maxParts` of them: the least recently read is dropped first. */
export class SettledBoardParts {
  /** In order of last read, oldest first. */
  private readonly parts = new Map<string, { version: string; part: Promise<unknown> }>();

  constructor(private readonly maxParts: number) {}

  /**
   * The subject's settled part under `version`: the kept one when its version is the same, else
   * `read` now, kept when it lands. Readers asking for the same version at once share one read.
   * `version` null reads and keeps nothing.
   */
  async of<Part>(subject: SettledPartSubject, version: string | null, read: () => Promise<Part>): Promise<Part> {
    if (version === null || this.maxParts === 0 || inUnitOfWork()) return read();
    const place = JSON.stringify([subject.contestId, subject.kind]);
    const kept = this.parts.get(place);
    if (kept?.version === version) {
      this.parts.delete(place);
      this.parts.set(place, kept);
      // Its read is `read` under the same subject and version, so it is a `Part`.
      return kept.part as Promise<Part>;
    }
    const part = read();
    this.parts.delete(place);
    this.parts.set(place, { version, part });
    for (const oldest of this.parts.keys()) {
      if (this.parts.size <= this.maxParts) break;
      this.parts.delete(oldest);
    }
    part.catch(() => {
      if (this.parts.get(place)?.part === part) this.parts.delete(place);
    });
    return part;
  }
}
