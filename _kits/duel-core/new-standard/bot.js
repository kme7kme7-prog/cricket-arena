const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
module.exports.act = () => [1,0,0,0,0];
process.stdin.on("end", () => { if (process.env.DUEL_DEADLINE_LATE === "1") sleep(950); });
// timing fixture with a second digest