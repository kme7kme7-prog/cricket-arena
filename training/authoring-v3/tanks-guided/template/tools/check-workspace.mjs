import {checkWorkspace} from './lib/common.mjs';

try {
  const manifest = checkWorkspace();
  console.log('PASS workspace integrity');
  console.log('rules ' + manifest.rules + ' · core ' + manifest.core_sha256);
  console.log('files ' + manifest.files.length + ' · opponents ' + manifest.opponents.length);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
