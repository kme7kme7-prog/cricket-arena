// Open the replay dialog and screenshot it, to prove the canvas actually draws.
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const OUT = 'C:/proj/cricket-arena/_verify/shots/tanks-replay.png';
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
// Use a tiny helper page that clicks the button for us, via a data URL is not
// possible (cross-origin), so just deep-link and use the dialog open state.
