/**
 * Who an Open contest is still waiting on (#3437): the active teams of its league, which are the
 * squads owner's, less those with an entry that has entered, which are the contests owner's (#3995).
 */
import type { ContestRepository, SquadRepository } from '@poolmaster/shared/db';
import type { ContestRow } from '@poolmaster/shared/domain';

/** A team of a contest's league that has not entered it: no entry of it has. */
export interface ContestSquadYetToEnter {
  squadId: string;
  name: string;
  /** It holds an entry that has yet to enter: a draft, or a squares entry with no box. */
  hasUnsubmittedEntry: boolean;
}

/** Where an Open contest's entering stands: who it waits on, and whether it has an entered entry at all. */
export interface ContestTurnout {
  squadsYetToEnter: ContestSquadYetToEnter[];
  /** No entry has entered it (#3455), a team no longer active included: its entry still counts. */
  nobodyHasEntered: boolean;
}

export interface SquadsYetToEnterDeps {
  contests: Pick<ContestRepository, 'findSquadsHoldingEntries'>;
  squads: Pick<SquadRepository, 'findActiveNames'>;
}

export class SquadsYetToEnterReader {
  constructor(private readonly deps: SquadsYetToEnterDeps) {}

  /**
   * The teams yet to enter one contest, by name, and whether nobody has: what the commissioner's
   * contest page names and says.
   * Don't use for: how many teams have entered, which the contest's entry list counts.
   */
  async ofContest(contest: Pick<ContestRow, 'id' | 'leagueId' | 'typeDefinition'>): Promise<ContestTurnout> {
    const [squads, holding] = await Promise.all([
      this.deps.squads.findActiveNames(contest.leagueId),
      this.deps.contests.findSquadsHoldingEntries(contest),
    ]);
    return {
      squadsYetToEnter: squads.flatMap(({ id, name }) => {
        const held = holding.get(id);
        return held?.hasEntered === true ? [] : [{ squadId: id, name, hasUnsubmittedEntry: held !== undefined }];
      }),
      nobodyHasEntered: ![...holding.values()].some(({ hasEntered }) => hasEntered),
    };
  }

  /**
   * The same in the answer to a contest's opening: every active team of its league is yet to enter
   * and nobody has, since a contest takes no entry while it is in Set up. One read, on a request at its limit of
   * database calls.
   * Don't use for: a contest opened before now (`ofContest`).
   */
  async ofContestJustOpened(leagueId: string): Promise<ContestTurnout> {
    const squads = await this.deps.squads.findActiveNames(leagueId);
    return {
      squadsYetToEnter: squads.map(({ id, name }) => ({ squadId: id, name, hasUnsubmittedEntry: false })),
      nobodyHasEntered: true,
    };
  }
}
