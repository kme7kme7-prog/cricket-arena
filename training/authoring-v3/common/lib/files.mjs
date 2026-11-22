import {renameSync, writeFileSync} from 'node:fs';
import {basename, dirname, join} from 'node:path';
export function exclusiveJson(file, value) { writeFileSync(file, JSON.stringify(value, null, 2) + '\n', {flag: 'wx'}); }
export function replaceJson(file, value) {
  const temporary = join(dirname(file), '.' + basename(file) + '.' + process.pid);
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', {flag: 'wx'}); renameSync(temporary, file);
}
export function appendJsonLines(file, data) { writeFileSync(file, JSON.stringify(data) + '\n', {flag: 'a'}); }
