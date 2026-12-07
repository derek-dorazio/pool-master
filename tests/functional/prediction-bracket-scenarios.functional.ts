import { ContestType } from '@poolmaster/shared/domain';
import { describePlayoffPools } from './prediction-scenarios';

// A bracket pool on every playoff league's last-season test seed, through the SDK: the entry that
// picks every real winner takes every point, and the other is scored by the knockout rule. The
// rows and their story are in prediction-scenarios.ts.
describePlayoffPools(ContestType.BRACKET);
