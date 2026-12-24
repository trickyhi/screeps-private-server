// Runs a private server's ticks faster with the same results. Load it into every server process, either way:
//   - list this file in the world's mods.json, first (works with the Steam server too)
//   - NODE_OPTIONS="--require /path/to/fast/preload.js" (bin/screeps.js does this by itself; the Steam launcher drops it)
// It changes the server's packages in memory; no file in node_modules is edited. See README.md here.
//
// ENGINE_FAST picks the parts: a list, `all`, or `none`. Default: nodelay,unique,rooms,firsttick.
//   nodelay   the processes talk to the storage process in small messages over TCP. Nagle's algorithm together with delayed
//             acknowledgements holds many of them back ~40 ms on Linux, while every process sits idle.
//   unique    storage calls ensureUniqueIndex('_id') on every request, and lokijs rebuilds the whole index each time.
//             An index that already covers the collection's data is kept.
//   rooms     any change spoils lokijs's sorted index, so it sorted the whole object table again for nearly every request.
//             The documents of a room (and of a user) are kept as lists in the same order instead.
//   nohistory room history and the map view are written every tick for the game client. Nothing in a tick reads them, but the
//             client's replay and map do, so this one is off unless asked for.
//   firsttick not a speedup but a fix. When the runner starts (and the launcher restarts it every hour), the first player asks
//             for the list of open rooms and the others do not wait for the answer: their scripts fail with "undefined" is
//             not valid JSON and lose the tick. Here they wait.
const Module = require('module');
const setting = process.env.ENGINE_FAST || 'nodelay,unique,rooms,firsttick';
const on = name => setting === 'all' || setting.split(',').includes(name);

// screeps-server-mockup starts the server's processes with an environment of its own: hand these settings on.
const cp = require('child_process'), fork = cp.fork;
cp.fork = function (file, args, options) {
    if (args && !Array.isArray(args)) { options = args; args = []; }
    if (options && options.env) {
        options = Object.assign({}, options, { env: Object.assign({}, options.env) });
        for (const k in process.env) if (k.startsWith('ENGINE_')) options.env[k] = process.env[k];
        const here = on('single') && require('./single').fork(file, options);
        if (here) return here;
    }
    return fork.call(this, file, args, options);
};

if (on('nodelay')) {
    const net = require('net');
    const connect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function () { this.setNoDelay(true); return connect.apply(this, arguments); };
    const listen = net.Server.prototype.listen;
    net.Server.prototype.listen = function () { this.on('connection', s => s.setNoDelay(true)); return listen.apply(this, arguments); };
}

const built = new WeakMap();   // unique index -> the data array it was built from
const groups = new WeakMap();  // collection -> { field: { lists: Map(value -> documents), of: Map($loki -> value) } }

function patchLoki(loki) {
    const proto = loki.Collection.prototype;
    if (on('unique')) {
        const build = proto.ensureUniqueIndex;
        proto.ensureUniqueIndex = function (field) {
            const have = this.constraints.unique[field];
            if (have && built.get(have) === this.data) return have;
            const index = build.call(this, field);
            built.set(index, this.data);
            return index;
        };
    }
    if (on('rooms')) patchGroups(loki);
}

// The documents of a collection by one field, each list in the order lokijs gives them: its sorted index keeps equal
// values in the order of the data array, which is the order of $loki (inserts append, removals close up).
function groupsOf(collection, field) {
    let all = groups.get(collection);
    if (!all) groups.set(collection, all = {});
    if (all[field] && all[field].data === collection.data) return all[field];
    const g = all[field] = { data: collection.data, lists: new Map(), of: new Map() };
    for (const doc of collection.data) join(g, doc, doc[field]);
    return g;
}
function join(g, doc, value) {
    g.of.set(doc.$loki, value);
    let list = g.lists.get(value);
    if (!list) g.lists.set(value, list = []);
    let i = list.length;
    while (i > 0 && list[i - 1].$loki > doc.$loki) i--;
    list.splice(i, 0, doc);
}
function leave(g, id) {
    const value = g.of.get(id), list = g.lists.get(value);
    g.of.delete(id);
    if (!list) return;
    const i = list.findIndex(d => d.$loki === id);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) g.lists.delete(value);
}
function patchGroups(loki) {
    const proto = loki.Collection.prototype, FIELDS = ['room', 'user'];
    const each = (collection, f) => { const all = groups.get(collection); if (all) for (const field in all) f(all[field], field); };
    const find = proto.find;
    const fieldOf = (collection, query) => {
        if (!query || typeof query !== 'object') return null;
        const keys = Object.keys(query);
        return keys.length === 1 && FIELDS.includes(keys[0]) && typeof query[keys[0]] === 'string' && collection.binaryIndices[keys[0]] ? keys[0] : null;
    };
    proto.find = function (query) {
        const field = fieldOf(this, query);
        if (!field) return find.apply(this, arguments);
        const list = (groupsOf(this, field).lists.get(query[field]) || []).slice();
        // For a test that has to show it would notice a wrong order.
        return process.env.ENGINE_BREAK === '1' ? list.reverse() : list;
    };
    const insertOne = proto.insertOne;
    proto.insertOne = function () {
        const doc = insertOne.apply(this, arguments);
        if (doc) each(this, (g, field) => join(g, doc, doc[field]));
        return doc;
    };
    const update = proto.update;
    proto.update = function (doc) {
        const out = update.apply(this, arguments);
        if (Array.isArray(doc)) groups.delete(this);
        else if (out) each(this, (g, field) => {
            const list = g.lists.get(out[field]);
            if (g.of.get(out.$loki) === out[field] && list && list.includes(out)) return;
            leave(g, out.$loki);
            join(g, out, out[field]);
        });
        return out;
    };
    const remove = proto.remove;
    proto.remove = function (doc) {
        const id = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc.$loki : undefined;
        if (id === undefined) groups.delete(this);
        else each(this, g => leave(g, id));
        return remove.apply(this, arguments);
    };
    // Whatever else changes a collection: the lists are made again when next asked for.
    for (const name of ['clear', 'removeBatch', 'removeBatchByPositions', 'rollback']) {
        const f = proto[name];
        proto[name] = function () { groups.delete(this); return f.apply(this, arguments); };
    }
    // storage also asks for the sorted index on every request. It is only needed by a search that uses it.
    let using = 0;
    for (const [owner, name] of [[loki.Resultset.prototype, 'find'], [loki.Resultset.prototype, 'simplesort'], [proto, 'ensureAllIndexes']]) {
        const f = owner[name];
        owner[name] = function () { using++; try { return f.apply(this, arguments); } finally { using--; } };
    }
    const ensure = proto.ensureIndex;
    proto.ensureIndex = function (field, force) {
        if (!using && !force && this.binaryIndices[field]) return;
        return ensure.apply(this, arguments);
    };
}

function patchDriver(driver) {
    if (!on('nohistory')) return;
    const done = () => Promise.resolve();
    driver.mapViewSave = done;
    if (driver.history) { driver.history.saveTick = done; driver.history.upload = done; }
}

function patchPlayerData(data) {
    if (!on('firsttick')) return;
    const get = data.get;
    data.get = function (userId) {
        const args = arguments;
        return get.apply(this, args).then(r => (r && r.accessibleRooms === undefined
            ? new Promise(done => setTimeout(done, 5)).then(() => data.get.apply(data, args)) : r));
    };
}

const load = Module._load, seen = new Set();
function look(out, isLoki, isData) {
    if (!out || (typeof out !== 'object' && typeof out !== 'function') || seen.has(out)) return;
    if (isLoki && out.Collection) { seen.add(out); patchLoki(out); }
    else if (isData && out.get) { seen.add(out); patchPlayerData(out); }
    else if (out.mapViewSave && out.getAllRoomsNames) { seen.add(out); patchDriver(out); }
}
const DATA = /[\\/]driver[\\/]lib[\\/]runtime[\\/]data\.js$/;
Module._load = function (request, parent) {
    const out = load.apply(this, arguments);
    look(out, request === 'lokijs', request === './data' && !!parent && DATA.test((parent.filename || '').replace(/[^\\/]+$/, 'data.js')));
    return out;
};
// As a mod this comes after some of the server's packages.
for (const id in Module._cache) look(Module._cache[id].exports, /[\\/]lokijs[\\/]src[\\/]lokijs\.js$/.test(id), DATA.test(id));

// The server calls each mod with its config.
module.exports = function () {};
