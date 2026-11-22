'use strict';
import {readFileSync} from 'node:fs';
export function validate(replay){if(!replay||!Array.isArray(replay.frames)||!replay.frames.length)throw new Error('?????');let turn=0;for(const frame of replay.frames){if(frame.turn!==turn++)throw new Error('???????');if(!Array.isArray(frame.cells)||!frame.cells.every(c=>Number.isInteger(c.owner)&&Number.isInteger(c.army)))throw new Error('???????');}return {frames:replay.frames.length,turns:turn-1};}
export function load(file){return validate(JSON.parse(readFileSync(file,'utf8')));}
