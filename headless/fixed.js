// ENGINE_FIXED=1: the server without chance, so two runs can be compared object by object. Random numbers
// come from a seed made of the room and its turn, and a new object's id from its contents, so neither depends on which
// process took which room first. The bot's side (its random numbers, clock and CPU reading) is fixed by botPrelude, which the test puts
// ahead of the bot's main loop.
// ENGINE_SEED=<n> gives another course of chance for each n, for test runs in pairs: two versions of a bot with the same luck.
// ENGINE_CPU=real leaves the bot's CPU reading as it is, so the run measures CPU; it then differs a little from run to run.
const crypto = require('crypto');
const SEED = process.env.ENGINE_SEED ? process.env.ENGINE_SEED + ':' : '', BOT_SEED = SEED ? parseInt(crypto.createHash('md5').update(SEED).digest('hex').slice(0, 7), 16) : 0;
const hash = s => crypto.createHash('md5').update(s).digest('hex');
function rng(seed) { let a = parseInt(hash(SEED + seed).slice(0, 8), 16); return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// In the bot's isolate, ahead of everything: the same numbers for the same tick.
const botPrelude = `
const __imul = Math.imul;
let __a = 0, __cpu = 0;
Math.random = () => { __a = (__a + 0x6D2B79F5) | 0; let t = __imul(__a ^ (__a >>> 15), 1 | __a); t = (t + __imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
Date.now = () => 1797680000000 + Game.time * 3000;
module.exports.fix = () => { __a = __imul(Game.time + ${BOT_SEED}, 2654435761) | 0;${process.env.ENGINE_CPU === 'real' ? '' : ' __cpu = 5; Game.cpu.getUsed = () => (__cpu += 0.002);'} };
`;

function install(Module) {
    if (process.env.ENGINE_FIXED !== '1') return;
    Math.random = rng('start');
    const previous = Module._load, done = new Set();
    Module._load = function (request) {
        const out = previous.apply(this, arguments);
        if (request === 'lokijs' && out.Collection && !done.has(out)) {
            done.add(out);
            const insert = out.Collection.prototype.insert;
            const taken = new Map();
            out.Collection.prototype.insert = function (doc) {
                for (const d of Array.isArray(doc) ? doc : [doc]) {
                    // storage's genId (random + clock): 4 random, the clock's hex from its 5th digit, 4 random.
                    if (typeof d._id === 'string' && /^[0-9a-f]{15}$/.test(d._id)) {
                        const body = JSON.stringify(Object.assign({}, d, { _id: undefined }));
                        const n = (taken.get(body) || 0) + 1;
                        taken.set(body, n);
                        d._id = hash(body + n).slice(0, 24);
                    }
                }
                return insert.apply(this, arguments);
            };
        }
        // The processors take rooms off a queue: each room's turn gets its own seed.
        if (out && out.create && out.createDoneListener && !done.has(out)) {
            done.add(out);
            const create = out.create, turns = {};
            out.create = function (name) {
                const q = create.apply(this, arguments);
                if (name !== 'rooms' || q.seeded) return q;
                q.seeded = true;
                const fetch = q.fetch;
                q.fetch = () => fetch().then(id => { global.__room = id; return id; });
                return q;
            };
        }
        if (out && out.getRoomObjects && out.getGameTime && !done.has(out)) {
            done.add(out);
            const bulk = out.bulkObjectsWrite;
            // processRoom starts its writes first, with the room's time known by then.
            if (bulk) out.bulkObjectsWrite = function () { Math.random = rng(global.__room + ':' + global.__time); return bulk.apply(this, arguments); };
            const gt = out.getGameTime;
            out.getGameTime = function () { return gt.apply(this, arguments).then(t => { global.__time = t; return t; }); };
        }
        return out;
    };
}
// Preloaded with --require after ../fast/preload.js; a test can also require it for botPrelude and hash.
const Module = require('module');
install(Module);
module.exports = { botPrelude, hash };
