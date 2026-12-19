// One run for check.js: three small scripted players in the mockup's nine-room world. Writes the state after every tick.
const fs = require('fs'), os = require('os'), path = require('path');
const { botPrelude, hash } = require('./fixed');
const ticks = Number(process.env.CHECK_TICKS || 150), processors = Number(process.env.CHECK_PROCESSORS || 1), out = process.env.CHECK_STATE;

const BOT = `
const fixed = require('fixed');
module.exports.loop = function () {
    fixed.fix();
    for (const n in Memory.creeps) if (!Game.creeps[n]) delete Memory.creeps[n];
    const spawn = Object.values(Game.spawns)[0];
    if (!spawn) return;
    const room = spawn.room, creeps = Object.values(Game.creeps), sources = room.find(FIND_SOURCES);
    if (creeps.length < 6) spawn.spawnCreep([WORK, CARRY, MOVE], 'c' + Game.time, { memory: { s: Math.floor(Math.random() * sources.length) } });
    if (Game.time % 20 === 0) room.createConstructionSite(spawn.pos.x + Math.floor(Math.random() * 7) - 3, spawn.pos.y + Math.floor(Math.random() * 7) - 3, STRUCTURE_ROAD);
    for (const c of creeps) {
        if (c.store.getFreeCapacity() === 0) c.memory.full = true;
        if (c.store.energy === 0) c.memory.full = false;
        const site = room.find(FIND_MY_CONSTRUCTION_SITES)[0];
        const target = !c.memory.full ? sources[c.memory.s] : spawn.store.getFreeCapacity('energy') > 0 ? spawn : site && c.name.length % 2 ? site : room.controller;
        const r = !c.memory.full ? c.harvest(target) : target === spawn ? c.transfer(spawn, 'energy') : target === site ? c.build(site) : c.upgradeController(target);
        if (r === ERR_NOT_IN_RANGE) c.moveTo(target);
    }
};`;

(async () => {
    const { ScreepsServer } = require('screeps-server-mockup');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screeps-check-'));
    const server = new ScreepsServer({ path: dir, logdir: path.join(dir, 'logs'), port: 21025 + Math.floor(Math.random() * 2000) * 3 });
    await server.world.stubWorld();
    const { db, env } = await server.world.load();
    const bots = [];
    for (const { room } of (await db['rooms.objects'].find({ type: 'controller' })).sort((a, b) => (a.room < b.room ? -1 : 1))) {
        if (bots.length === 3) break;
        const terrain = await server.world.getTerrain(room), taken = await db['rooms.objects'].find({ room });
        let at = null;
        for (let x = 10; x < 40 && !at; x++) for (let y = 10; y < 40 && !at; y++) {
            let open = true;
            for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) if (terrain.get(x + dx, y + dy) === 'wall' || taken.some(o => o.x === x + dx && o.y === y + dy)) open = false;
            if (open) at = { x, y };
        }
        if (at) bots.push(await server.world.addBot(Object.assign({ username: 'bot' + bots.length, room, modules: { main: BOT, fixed: botPrelude } }, at)));
    }
    // The mockup adds objects side by side, so their order in the database, which the game follows, differs from run to run.
    const start = (await db['rooms.objects'].find({})).map(o => { const c = Object.assign({}, o); delete c.$loki; delete c.meta; return c; });
    start.sort((a, b) => (a._id < b._id ? -1 : 1));
    await db['rooms.objects'].removeWhere({});
    for (const o of start) await db['rooms.objects'].insert(o);
    await server.start();
    const processor = path.resolve(path.dirname(require.resolve('@screeps/engine')), 'processor.js');
    for (let i = 1; i < processors; i++) server.startProcess('engine_processor_' + (i + 1), processor, { DRIVER_MODULE: '@screeps/driver', MODFILE: path.resolve(dir, 'db.json'), STORAGE_PORT: String(server.opts.port) });
    const states = [];
    let spent = 0;
    for (let t = 0; t < ticks; t++) {
        const t0 = process.hrtime.bigint();
        await server.tick();
        spent += Number(process.hrtime.bigint() - t0) / 1e6;
        const objects = (await db['rooms.objects'].find({})).map(o => { const c = Object.assign({}, o); delete c.$loki; delete c.meta; return c; });
        const rooms = {};
        for (const o of objects) (rooms[o.room] || (rooms[o.room] = [])).push(o);
        const names = Object.keys(rooms).sort(), events = await env.hmget(env.keys.ROOM_EVENT_LOG, names);
        const memory = [];
        for (const b of bots) {
            memory.push(await env.get(env.keys.MEMORY + b.id));
            await db.users.update({ _id: b.id }, { $set: { cpuAvailable: 10000 } });
        }
        states.push({ rooms: names.map(r => r + hash(JSON.stringify(rooms[r]))), events: hash(JSON.stringify(events)), memory: hash(JSON.stringify(memory)), creeps: objects.filter(o => o.type === 'creep').length });
    }
    fs.writeFileSync(out, JSON.stringify({ ms: spent / ticks, states }));
    server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
