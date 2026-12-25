/** `node --import tsx tests/functional/query-ceiling-shards-cli.ts <folder>`: the aggregate CI job's query ceiling check (#3830). */
import { queryCeilingShardsFailure } from './query-ceiling-shards';

const [folder = ''] = process.argv.slice(2);
if (folder === '') {
  console.error('Usage: query-ceiling-shards-cli.ts <folder>');
  process.exit(2);
}
const failure = queryCeilingShardsFailure(folder);
if (failure !== null) {
  console.error(failure);
  process.exit(1);
}
console.log('Every declared query ceiling was needed by one of the functional shards.');
