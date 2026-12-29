/**
 * A contest's entries with the name of the team that made each (#3995). The entries are the
 * contests owner's and the names the squads owner's, so the two are read apart and joined here,
 * once, for every board, entry list, page and email that names an entry's team. The names are one
 * read however many entries there are. An entry whose team was deleted between the two reads went
 * with it, and is left out.
 */

import type {
  ContestEntryRepository,
  ContestEntrySummaryRow,
  ContestEntryWithSquad,
  EntryNameWithSquad,
  ListedContestEntryRow,
  SquadRepository,
} from '@poolmaster/shared/db';

export interface EntriesWithSquadsDeps {
  entries: Pick<ContestEntryRepository, 'findById' | 'findOnRosterBoards' | 'findSubmitted' | 'findSubmittedOfSlot' | 'findSubmittedOfContests' | 'findNamesByContest' | 'findListedTo' | 'findListedOnGrid'>;
  squads: Pick<SquadRepository, 'findById' | 'findNames'>;
}

export class EntriesWithSquads {
  constructor(private readonly deps: EntriesWithSquadsDeps) {}

  /**
   * One entry with its slot rows: for an entry's own page and edits, its opened board row, and a game
   * pick submit, whose receipt names the team (#3989).
   * Don't use for: a pick screen or a pick change, which never names the team
   * (`ContestEntryRepository.findById`), or a contest's entries.
   */
  async findByIdWithSquad(id: string): Promise<ContestEntryWithSquad | null> {
    const entry = await this.deps.entries.findById(id);
    if (entry === null) return null;
    const squad = await this.deps.squads.findById(entry.squadId);
    return squad === null ? null : { ...entry, squadName: squad.name };
  }

  /**
   * The entries on one roster contest's board, live or settled, with their slot rows, in entry-number
   * order: those that submitted, and those with a settled event saved, whatever their status now.
   * Don't use for: several contests (`findOnRosterBoards`), or a pick'em, survivor
   * (`findSubmittedWithSquad`) or bracket board (`findSubmittedForSlot`).
   */
  async findOnRosterBoard(contestId: string): Promise<ContestEntryWithSquad[]> {
    return this.findOnRosterBoards([contestId]);
  }

  /**
   * `findOnRosterBoard` for several contests' boards worked out together (#1315), by contest.
   * Don't use for: one contest (`findOnRosterBoard`).
   */
  async findOnRosterBoards(contestIds: readonly string[]): Promise<ContestEntryWithSquad[]> {
    return this.withNames(await this.deps.entries.findOnRosterBoards(contestIds));
  }

  /**
   * The entries that submitted at least one slot of the contest, with their slot rows, in
   * entry-number order: a pick'em or a survivor contest's board, live or settled (#3990), and the
   * receipts of a drawn contest, whose draw submitted every entry.
   * Don't use for: settling the weeks (`ContestEntryRepository.findSubmitted`, no names), a bracket's
   * board (`findSubmittedForSlot`), or several contests (`findSubmittedByContestsWithSquad`).
   */
  async findSubmittedWithSquad(contestId: string): Promise<ContestEntryWithSquad[]> {
    return this.withNames(await this.deps.entries.findSubmitted(contestId));
  }

  /**
   * The entries that submitted this one covered slot, with their slot rows, in entry-number order: a
   * bracket's board, live or settled, which shows each entry's team and its guess on the slot.
   * Don't use for: settling the slot (`ContestEntryRepository.findSubmittedOfSlot`, no names).
   */
  async findSubmittedForSlot(contestId: string, contestSeasonSlotId: string): Promise<ContestEntryWithSquad[]> {
    return this.withNames(await this.deps.entries.findSubmittedOfSlot(contestId, contestSeasonSlotId));
  }

  /**
   * `findSubmittedWithSquad` for several contests' boards worked out together (#3990), by contest:
   * the pick'em, survivor and bracket ones.
   * Don't use for: one contest, or roster contests' boards (`findOnRosterBoards`).
   */
  async findSubmittedByContestsWithSquad(contestIds: readonly string[]): Promise<ContestEntryWithSquad[]> {
    return this.withNames(await this.deps.entries.findSubmittedOfContests(contestIds));
  }

  /**
   * Every entry of the contest by its number and name, in entry-number order: the final results email
   * and the receipts of a squares draw, which name each entry's team and read no slot row (#3990).
   * Don't use for: a settle or the squares grid, which name no team
   * (`ContestEntryRepository.findNamesByContest`), or a board.
   */
  async findNamesByContestWithSquad(contestId: string): Promise<EntryNameWithSquad[]> {
    return this.withNames(await this.deps.entries.findNamesByContest(contestId));
  }

  /**
   * The entries a viewer sees listed on the page of a contest whose members pick, before its
   * leaderboard shows (#4084): those that have entered, and the viewer's own squad's drafts
   * (`ContestEntryRepository.findListedTo`).
   * Don't use for: a random draw (`findSummariesOfAll`), or squares (`findSummariesOnGrid`).
   */
  async findSummariesListedTo(contestId: string, viewerSquadId: string | null): Promise<ListedContestEntryRow[]> {
    return this.withNames(await this.deps.entries.findListedTo(contestId, viewerSquadId));
  }

  /**
   * Every entry of the contest (#4108): the entry list of a contest whose members make no picks (a
   * random draw), where joining is entering, so no entry is anyone's unfinished draft.
   * Don't use for: a contest whose members pick: another team's draft is not theirs to see
   * (`findSummariesListedTo`).
   */
  async findSummariesOfAll(contestId: string): Promise<ContestEntrySummaryRow[]> {
    const entries = await this.deps.entries.findNamesByContest(contestId);
    return this.withNames(entries.map(({ id, name, squadId }) => ({ id, name, squadId })));
  }

  /**
   * The entries of a squares contest a viewer sees listed (#4108): those holding a box, and the
   * viewer's own squad's (`ContestEntryRepository.findListedOnGrid`).
   * Don't use for: any other contest type.
   */
  async findSummariesOnGrid(contestId: string, viewerSquadId: string | null): Promise<ListedContestEntryRow[]> {
    return this.withNames(await this.deps.entries.findListedOnGrid(contestId, viewerSquadId));
  }

  private async withNames<Entry extends { squadId: string }>(entries: readonly Entry[]): Promise<(Entry & { squadName: string })[]> {
    const names = await this.deps.squads.findNames(entries.map((entry) => entry.squadId));
    return entries.flatMap((entry) => {
      const squadName = names.get(entry.squadId);
      return squadName === undefined ? [] : [{ ...entry, squadName }];
    });
  }
}

/** What a reader of boards, entry lists, pages and emails takes. */
export type EntryWithSquadReads = Pick<EntriesWithSquads, keyof EntriesWithSquads>;
