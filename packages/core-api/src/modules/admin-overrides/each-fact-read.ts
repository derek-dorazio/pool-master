/**
 * A read asked of each fact for the overrides of that fact alone (#3492): the overrides grouped by
 * fact in a type the compiler checks, so one fact's reads are never handed another fact's override.
 */
import { AdminOverrideFact } from '@poolmaster/shared/domain';
import type { AdminOverrideWhere } from './admin-override-actions';

/** Overrides grouped by their fact: each fact's list holds only overrides of that fact, by its type. */
type OverridesByFact<Override extends AdminOverrideWhere> = { [Fact in AdminOverrideFact]: (Override & AdminOverrideWhere<Fact>)[] };

/** Files one override under its own fact. */
function fileUnderFact<Fact extends AdminOverrideFact, Override extends AdminOverrideWhere>(grouped: OverridesByFact<Override>, override: Override & AdminOverrideWhere<Fact>): void {
  grouped[override.fact].push(override);
}

/**
 * A read asked of each fact's reads for the overrides of that fact alone, the answers by override id:
 * one call per fact among the overrides, none for a fact with none. The overrides are grouped by
 * fact in a type the compiler checks, so a fact's reads are handed only overrides of that fact.
 */
export async function eachFactRead<Override extends AdminOverrideWhere, Answer>(
  overrides: readonly Override[],
  read: <Fact extends AdminOverrideFact>(fact: Fact, ofFact: readonly (Override & AdminOverrideWhere<Fact>)[]) => Promise<ReadonlyMap<string, Answer>>,
): Promise<Map<string, Answer>> {
  // One line per fact, so a new fact does not compile without its list.
  const grouped: OverridesByFact<Override> = {
    [AdminOverrideFact.GAME_KICKOFF]: [],
    [AdminOverrideFact.GAME_PERIOD_SCORES]: [],
    [AdminOverrideFact.GAME_SIDE_SCORE]: [],
    [AdminOverrideFact.STROKE_PLAY_ROUND]: [],
    [AdminOverrideFact.RACE_RESULT]: [],
    [AdminOverrideFact.GAME_PLAYER_STAT]: [],
    [AdminOverrideFact.FIELD_ROW_RANKING]: [],
    [AdminOverrideFact.FIELD_ROW_SEED]: [],
    [AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN]: [],
    [AdminOverrideFact.FIELD_ROW_STATUS]: [],
    [AdminOverrideFact.FIELD_ROW_PLACE]: [],
    [AdminOverrideFact.SEASON_SCHEDULE_STATE]: [],
    [AdminOverrideFact.SEASON_SLOT_START]: [],
    [AdminOverrideFact.WEEK_POLL]: [],
    [AdminOverrideFact.PARTICIPANT_NAME]: [],
    [AdminOverrideFact.PARTICIPANT_NATIONALITY]: [],
    [AdminOverrideFact.PARTICIPANT_STATUS]: [],
    [AdminOverrideFact.SLOT_VALUATION_TIER]: [],
    [AdminOverrideFact.SLOT_VALUATION_PRICE]: [],
    [AdminOverrideFact.EVENT_NAME]: [],
    [AdminOverrideFact.EVENT_VENUE]: [],
    [AdminOverrideFact.EVENT_LOCATION]: [],
    [AdminOverrideFact.GAME_STATUS]: [],
  };
  for (const override of overrides) fileUnderFact(grouped, override);
  const answers = new Map<string, Answer>();
  for (const fact of Object.values(AdminOverrideFact)) {
    const ofFact = grouped[fact];
    if (ofFact.length > 0) for (const [id, answer] of await read(fact, ofFact)) answers.set(id, answer);
  }
  return answers;
}
