import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {verify} from '../lib/verify-export.mjs';
const output=process.argv[2];
assert.ok(output,'use node tests/export.test.mjs <submission>');
const result=verify(resolve(output));
console.log('PASS export',JSON.stringify(result));
