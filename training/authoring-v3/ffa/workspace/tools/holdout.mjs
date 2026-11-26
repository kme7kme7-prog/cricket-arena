import {checkWorkspace} from './lib/common.mjs';
import {parsePair} from './lib/batch.mjs';
import {ensureHoldout} from './lib/holdout.mjs';

try {
  checkWorkspace();
  const args = parsePair(process.argv.slice(2));
  if (!args.candidate) throw new Error('需要 --candidate <完整源码 SHA>');
  console.log(JSON.stringify(await ensureHoldout({entry: args.entry, candidate: args.candidate})));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
