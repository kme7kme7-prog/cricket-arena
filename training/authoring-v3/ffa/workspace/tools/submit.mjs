import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Compatibility wrapper for older instructions. The delivery command is now
// export.mjs: it freezes the selected bytes, ensures holdout evidence, evaluates
// readiness, and never applies the retired improved/exhausted hard proof gate.
const args = process.argv.slice(2)
  .filter(arg => arg !== '--claim-exhausted' && !arg.startsWith('--claim-exhausted='));
console.error('注意：tools/submit.mjs 已改为兼容入口，实际执行 tools/export.mjs；--claim-exhausted 已不再是交稿条件。');
const target = path.join(path.dirname(fileURLToPath(import.meta.url)), 'export.mjs');
const result = spawnSync(process.execPath, [target, ...args], {stdio: 'inherit', windowsHide: true});
if (result.error) {
  console.error(result.error.message);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
