import {createHash} from 'node:crypto';
import {existsSync, lstatSync, readFileSync, realpathSync} from 'node:fs';
import {dirname, isAbsolute, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const moduleRoot = fileURLToPath(new URL('../../../', import.meta.url));
export function workspaceRootFrom(engineRoot) { return engineRoot; }
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const fileSha = file => sha256(readFileSync(file));
export function isInside(parent, child) {
  const part = relative(parent, child);
  return part !== '' && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}
export function confined(input, root) {
  const target = resolve(input);
  if (target === root || !isInside(root, target)) throw new Error('结果路径超出工作区');
  let existing = target;
  while (!existsSync(existing)) existing = dirname(existing);
  const actual = realpathSync(existing), actualRoot = realpathSync(root);
  if (actual !== actualRoot && !isInside(actualRoot, actual)) throw new Error('结果路径超出工作区');
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) throw new Error('作品不能是软链接');
  return target;
}
export function json(file) { return JSON.parse(readFileSync(file, 'utf8')); }
export function assertWorkspace(root, manifest) {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('需要 Node.js 22 或更新版本');
  for (const file of manifest.files) {
    const actual = confined(resolve(root, file.path), root);
    if (fileSha(actual) !== file.sha256) throw new Error(`文件已被改动` + file.path);
  }
}
