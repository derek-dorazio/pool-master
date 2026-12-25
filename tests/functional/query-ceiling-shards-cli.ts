/** `node --import tsx tests/functional/query-ceiling-shards-cli.ts <folder> <shard count>`: the aggregate CI job's query ceiling check (#3830). */
import { queryCeilingShardsFailure } from './query-ceiling-shards';

const [folder = '', shards] = process.argv.slice(2);
const shardCount = Number(shards);
if (folder === '' || !Number.isInteger(shardCount) || shardCount < 1) {
  console.error('Usage: query-ceiling-shards-cli.ts <folder> <shard count>');
  process.exit(2);
}
const failure = queryCeilingShardsFailure(folder, shardCount);
if (failure !== null) {
  console.error(failure);
  process.exit(1);
}
console.log(`Every declared query ceiling was needed by one of the ${String(shardCount)} functional shards.`);
