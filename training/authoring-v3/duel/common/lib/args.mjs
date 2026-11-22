export function options(argv, allowed) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (!allowed.includes(flag)) throw new Error(`?????${flag}`);
    const value = argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`?????${flag}`);
    const key = flag.slice(2);
    if (Object.hasOwn(result, key)) throw new Error(`?????${flag}`);
    result[key] = value;
  }
  return result;
}
export function integers(text, minimum = 0, maximum = 0xffffffff) {
  const items = String(text).split(','), parsed = items.map(Number);
  if (items.some((item, index) => !/^\d+$/.test(item) || parsed[index] < minimum || parsed[index] > maximum) ||
      new Set(parsed).size !== parsed.length) throw new Error('???????????????');
  return parsed;
}
