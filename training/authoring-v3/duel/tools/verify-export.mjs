'use strict';
import {resolve} from 'node:path';
import {verify} from '../lib/verify-export.mjs';
try {
 const directory=process.argv[2];if(!directory)throw new Error('???node tools/verify-export.mjs <??????????? ZIP>');
 const result=verify(resolve(directory));
 console.log('PASS ?????'+JSON.stringify(result));
} catch(error) { console.error(error.message); process.exitCode=1; }
