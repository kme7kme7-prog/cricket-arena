import path from 'node:path';
import {exportView} from '../../engine/streams.mjs';
const [runDir, id, turn] = process.argv.slice(2);
console.log(JSON.stringify(exportView(path.resolve(runDir), id, Number(turn))));
