import {checkWorkspace} from './lib/common.mjs';
import {parsePair} from './lib/batch.mjs';
import {freezeCurrent} from './lib/freeze.mjs';

try {
  checkWorkspace();
  const args = parsePair(process.argv.slice(2));
  console.log(JSON.stringify(freezeCurrent(args.entry)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
