import { ContestType } from '@poolmaster/shared/domain';
import { describePlayoffPools } from './prediction-scenarios';

// A playoff survivor pool on every playoff league's last-season test seed, through the SDK: the
// entry that picks a winner it has not used each round survives every round, and the other is out
// in week 1. The rows and their story are in prediction-scenarios.ts.
describePlayoffPools(ContestType.SURVIVOR);
