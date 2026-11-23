let n = 0;
module.exports.act = () => { if (++n > 3) throw new Error('boom at turn ' + n); return null; };
