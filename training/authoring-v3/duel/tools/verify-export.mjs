'use strict';
import {resolve} from 'node:path';
import {verify} from '../lib/verify-export.mjs';
try {
 const directory=process.argv[2];if(!directory)throw new Error('用法：node tools/verify-export.mjs <提交目录或 ZIP>');
 const result=verify(resolve(directory));
 console.log('PASS 校验通过'+JSON.stringify(result));
} catch(error) { console.error(error.message); process.exitCode=1; }
