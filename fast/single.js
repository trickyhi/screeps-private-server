// The whole server in the process that drives the ticks (screeps-server-mockup only). See README.md here, "single".
// Three things make it fast: nothing is turned into JSON and sent over a socket, a room is read, played and written in one
// go, and the player's isolate keeps the world and is only told what changed.
const fs = require('fs'), path = require('path'), Module = require('module'), { EventEmitter } = require('events');
const has = Object.prototype.hasOwnProperty, CHECK = process.env.ENGINE_CHECK === '1';

// What a trip through JSON leaves of a value, as the processes used to talk in JSON: no undefined, no NaN, no shared parts.
function clone(v) {
    if (typeof v !== 'object') return typeof v === 'number' ? (v !== v || v === Infinity || v === -Infinity ? null : v + 0) : typeof v === 'function' ? undefined : v;
    if (v === null) return null;
    if (Array.isArray(v)) {
        const n = v.length, out = new Array(n);
        for (let i = 0; i < n; i++) { const x = clone(v[i]); out[i] = x === undefined ? null : x; }
        return out;
    }
    if (typeof v.toJSON === 'function') return clone(v.toJSON());
    const out = {};
    for (const k in v) {
        if (!has.call(v, k)) continue;
        const x = v[k];
        if (typeof x === 'string' || typeof x === 'boolean') out[k] = x;
        else { const y = clone(x); if (y !== undefined) out[k] = y; }
    }
    return out;
}

let connect = null, stock = null, over = false;   // see fork
let methods = null, loki = null, storage = null, driver = null, processRoom = null, terrain = null, waiting = 0;
const OBJECTS = 'rooms.objects';
// The mockup starts its processes and does not wait for them: the first tick does.
let runnerStarted, processorStarted;
const runnerUp = new Promise(f => { runnerStarted = f; }), processorUp = new Promise(f => { processorStarted = f; });

// Runs a storage method and gives back its answer. Every one but the queue's waiting ones answers during the call.
function now(name, ...args) {
    let error = null, result;
    methods[name](...args, (e, r) => { error = e; result = r; });
    if (error) throw error;
    return result;
}
// A collection, made with its indexes by storage on first use.
let collections = new Map();
function table(name) {
    let c = collections.get(name);
    if (!c) { now('dbRequest', name, 'count', [{}]); collections.set(name, c = loki.getCollection(name)); }
    return c;
}
const env = () => loki.getCollection('env').get(1).data;
const find = (collection, query) => now('dbRequest', collection, 'find', [query]);
const findOne = (collection, query) => now('dbRequest', collection, 'findOne', [query]);

// ---- Storage ----------------------------------------------------------------------------------------------------------

// Who has to hear of a changed room object: one note per isolate, `_id` -> the fields that changed, true (all) or false (gone).
const listeners = new Set();
const kept = new Map();   // see copyOf
const tables = new Map(), roomOf = new Map();   // see roomTable
function moved(doc) {
    const was = roomOf.get(doc._id);
    if (was === doc.room) { const t = tables.get(was); if (t) t.live.add(doc._id); return; }
    if (was !== undefined) tables.delete(was);
    tables.delete(doc.room);
}
let fields = null;   // the fields of the update being written, or null when not known
function changed(doc) {
    kept.delete(doc._id);
    moved(doc);
    for (const l of listeners) {
        const have = l.get(doc._id);
        if (have === true) continue;
        if (!fields || have === false) l.set(doc._id, true);
        else if (have) for (const f of fields) have.add(f);
        else l.set(doc._id, new Set(fields));
    }
}
const gone = doc => { kept.delete(doc._id); tables.delete(roomOf.get(doc._id)); tables.delete(doc.room); roomOf.delete(doc._id); for (const l of listeners) l.set(doc._id, false); };

function patchCollections(Loki) {
    const proto = Loki.Collection.prototype;
    for (const [name, note] of [['insertOne', changed], ['update', changed], ['remove', gone]]) {
        const f = proto[name];
        proto[name] = function (doc) {
            const known = this.name !== OBJECTS || Array.isArray(doc) || !doc || typeof doc !== 'object';
            if (!known && name === 'remove') note(doc);
            const out = f.apply(this, arguments);
            if (!known && name !== 'remove') note(doc);
            return out;
        };
    }
    for (const name of ['clear', 'removeBatch', 'removeBatchByPositions']) {
        const f = proto[name];
        proto[name] = function () { if (this.name === OBJECTS) forget(); return f.apply(this, arguments); };
    }
}
// Something went at the objects as a whole: every isolate gets the world anew.
function forget() { kept.clear(); tables.clear(); roomOf.clear(); for (const l of listeners) l.all = true; }

function startStorage(file, given) {
    const lib = path.join(path.dirname(file), '..', 'lib');
    process.env.DB_PATH = given.DB_PATH;
    const from = Module.createRequire(file), common = from('@screeps/common');
    patchCollections(from('lokijs'));
    from(path.join(lib, 'index.js'));
    const pubsub = from(path.join(lib, 'pubsub.js')).create().methods;
    methods = Object.assign({}, from(path.join(lib, 'db.js')), from(path.join(lib, 'queue.js')), { publish: pubsub.publish });
    storage = common.storage;
    const config = common.configManager.config;
    config.storage.dbOptions = { autosave: false };   // the temp folder is thrown away
    const getDb = config.storage.getDb;
    config.storage.getDb = function () { return (loki = getDb.apply(this, arguments)); };

    // Most writes set some fields of an object. lokijs then goes over all its indexes, which only know room and user.
    const { dbBulk, dbUpdate, dbResetAllData, queueAddMulti } = methods;
    methods.dbBulk = function (name, bulk, cb) {
        if (name !== OBJECTS) return dbBulk(name, bulk, cb);
        try {
            const objects = table(name);
            for (const op of bulk) {
                const set = op.op === 'update' && op.update.$set;
                if (!set || Object.keys(op.update).length !== 1) { dbBulk(name, [op], e => { if (e) throw e; }); continue; }
                const doc = objects.by('_id', op.id);
                if (!doc) continue;
                fields = Object.keys(set);
                try {
                    const indexed = 'room' in set || 'user' in set || '_id' in set;
                    Object.assign(doc, set);
                    if (indexed) objects.update(doc); else changed(doc);
                } finally { fields = null; }
            }
            cb(null);
        } catch (e) { console.error(e); cb(e.message || e); }
    };
    methods.dbResetAllData = cb => dbResetAllData((...a) => { collections = new Map(); intentsOf.clear(); forget(); cb(...a); });
    methods.queueAddMulti = (name, list, cb) => { if (name === 'rooms') waiting += list.length; queueAddMulti(name, list, cb); };

    const QUIET = new Set(['dbEnvSet', 'dbEnvHmset', 'dbEnvSadd', 'dbEnvHset']);   // they answer with the whole value; nobody reads it
    const request = (method, ...args) => new Promise((done, fail) => {
        methods[method](...args.map(clone), (error, result) => (error ? fail(error) : done(QUIET.has(method) ? undefined : clone(result))));
    });
    connect = storage._connect;
    storage._connect = function () {
        if (storage._connected) return Promise.resolve();
        for (const name of config.common.dbCollections) {
            const c = storage.db[name] = {};
            for (const m of ['find', 'findOne', 'by', 'clear', 'count', 'ensureIndex', 'removeWhere', 'insert']) c[m] = (...args) => request('dbRequest', name, m, args);
            c.update = (query, update, params) => request('dbUpdate', name, query, update, params);
            c.bulk = bulk => request('dbBulk', name, bulk);
            c.findEx = (query, opts) => request('dbFindEx', name, query, opts);
        }
        storage.resetAllData = () => request('dbResetAllData');
        const bind = method => (...args) => request(method, ...args);
        Object.assign(storage.queue, { fetch: bind('queueFetch'), add: bind('queueAdd'), addMulti: bind('queueAddMulti'), markDone: bind('queueMarkDone'), reset: bind('queueReset'),
            whenAllDone: name => (name === 'rooms' ? processorUp.then(processRooms) : name === 'usersIvm' ? runnerUp.then(runUsers) : request('queueWhenAllDone', name)) });
        for (const m of ['Get', 'Mget', 'Set', 'Setex', 'Expire', 'Ttl', 'Del', 'Hmget', 'Hmset', 'Hget', 'Hset', 'Sadd', 'Smembers']) storage.env[m.toLowerCase()] = bind('dbEnv' + m);
        Object.assign(storage.pubsub, { publish: bind('publish'), subscribe(channel, cb) { pubsub.subscribe(channel, ({ channel, data }) => cb.call({ channel }, data)); } });
        storage._connected = true;
        return Promise.resolve();
    };
    return config.storage.loadDb();
}

// ---- Rooms ------------------------------------------------------------------------------------------------------------

function put(what, source, from, to) {
    if (source.split(from).length !== 2) throw new Error(`fast/single.js does not know this ${what}: ${from}`);
    return source.replace(from, () => to);
}
const read = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/^#!.*/, '');
function load(file, source) {
    const m = new Module(file, module);
    m.filename = file;
    m.paths = Module._nodeModulePaths(path.dirname(file));
    m._compile(source, file);
    return m.exports;
}

// processRoom without its waits, and without the loop that calls it.
function startProcessor(file) {
    let source = read(file);
    const p = (from, to) => { source = put('processor.js', source, from, to); };
    p('return q.when().then(() => {\n\n        var bulk', 'return (() => {\n\n        var bulk');
    p('        return q.all(resultPromises);\n    });', '        return resultPromises;\n    })();');
    // One tick function a type: a table in place of a comparison with every type there is.
    const from = source.indexOf("            if (object.type == 'invaderCore') require('./processor/intents/invader-core/tick')"), last = "require('./processor/intents/factories/tick')(object, scope);\n", to = source.indexOf(last) + last.length;
    if (from < 0 || to < from) throw new Error('fast/single.js does not know this processor.js: ticks');
    const ticks = [...source.slice(from, to).matchAll(/if \(object\.type == '(\w+)'\) (require\('[^']+'\))\(object, scope\);/g)];
    if (ticks.length !== source.slice(from, to).trim().split('\n').length) throw new Error('fast/single.js does not know this processor.js: ticks');
    source = source.slice(0, from) + '            const tickOf = TICKS[object.type];\n            if (tickOf) tickOf(object, scope);\n' + source.slice(to);
    p('function processRoom(', `const TICKS = { __proto__: null, ${ticks.map(m => `${m[1]}: ${m[2]}`).join(', ')} };\nconst heard = name => driver.config.listenerCount(name) > 0;\nfunction processRoom(`);
    // Room history and the map view: copies of everything, for the game client.
    const h = source.indexOf("            if (object.type != 'flag') {\n                objectsToHistory"), e = source.indexOf("            driver.config.emit('postProcessObject'");
    if (h < 0 || e < h) throw new Error('fast/single.js does not know this processor.js: history');
    source = source.slice(0, h) + source.slice(e);
    // Roads and walls have nothing to prepare, and rarely anything to do.
    p(`            if (!object) {
                return;
            }

            if (object.type == 'creep') {`, `            if (!object || ((object.type === 'road' || object.type === 'constructedWall') && !object.user && !object.decayTime && !heard('processObject'))) {
                return;
            }

            if (object.type == 'creep') {`);
    p(`            if (!object || object._skip) {
                return;
            }`, `            if (!object || object._skip || (object.type === 'road' && object.nextDecayTime && gameTime < object.nextDecayTime - 1 && !object.effects && !heard('postProcessObject'))) {
                return;
            }`);
    p("scope.energyAvailable = _(roomObjects).filter(i => !i.off && (i.type == 'spawn' || i.type == 'extension')).sum('store.energy');",
        "scope.energyAvailable = 0;\n        for (const i of __roomList(roomObjects)) if ((i.type == 'spawn' || i.type == 'extension') && !i.off) scope.energyAvailable += +(i.store && i.store.energy) || 0;");
    for (const name of ['processObject', 'preProcessObjectIntents', 'processObjectIntents', 'postProcessObject']) p(`driver.config.emit('${name}'`, `if (heard('${name}')) driver.config.emit('${name}'`);
    if (source.split('_.forEach(roomObjects, object => {').length !== 3) throw new Error('fast/single.js does not know this processor.js: loops');
    source = source.replace(/_\.forEach\(roomObjects, object => \{/g, '__each(roomObjects, object => {');
    p("driver.connect('processor').then(", "module.exports = processRoom;\nif (false) driver.connect('processor').then(");
    p("if (typeof self == 'undefined') {\n    setInterval(", 'if (false) {\n    setInterval(');
    p('            saveRoomHistory(roomId, objectsToHistory, gameTime);\n        }\n\n        if (!_.isEqual', '        }\n\n        if (!_.isEqual');
    startDriver(file);
    quickRequire();
    processRoom = load(file, source);
    processorStarted();
}

// The engine looks for things in a room by going through a dictionary of its objects, several times for each creep. A list of
// them is quicker to go through; it is made again after the dictionary gains or loses an object.
let listed = null, list = null, reshaped = false;
global.__roomList = objects => {
    if (listed !== objects) { listed = objects; list = Object.values(objects); }
    else if (CHECK) { const now = Object.values(objects); if (now.length !== list.length || now.some((o, i) => o !== list[i])) throw new Error('the list of a room is out of date'); }
    return list;
};
global.__roomChanged = objects => { listed = null; reshaped = true; return objects; };
global.__each = (objects, f) => { for (const id of Object.keys(objects)) if (f(objects[id], id) === false) break; };   // lodash's: what goes on the way is met as undefined
global.__at = (objects, x, y) => { const out = []; for (const o of __roomList(objects)) if (o.x === x && o.y === y) out.push(o); return out; };
global.__same = (a, b) => {   // of two things JSON can hold
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const k of keys) if (!has.call(b, k) || !__same(a[k], b[k])) return false;
    return true;
};
const ROOM_CODE = /[\\/]engine[\\/]dist[\\/]processor([\\/]intents[\\/].*)?\.js$/;
const useLists = source => source.replace('_.isEqual(object.actionLog, object._actionLog)', '__same(object.actionLog, object._actionLog)')
    .replace('_.filter(roomObjects, { x: object.x + dx, y: object.y + dy })', '__at(roomObjects, object.x + dx, object.y + dy)').replace('_.filter(roomObjects, i => i.x == move.x && i.y == move.y)', '__at(roomObjects, move.x, move.y)')
    .replace('_(object.body).filter(i => i.type != C.MOVE && i.type != C.CARRY).size()', 'object.body.reduce((n, i) => (i.type != C.MOVE && i.type != C.CARRY ? n + 1 : n), 0)')
    .replace(/_\.(find|filter|any|some)\(roomObjects,/g, '_.$1(__roomList(roomObjects),').replace('_.forEach(roomObjects, i => {\n        if (i.x != x || i.y != y) {', '_.forEach(__roomList(roomObjects), i => {\n        if (i.x != x || i.y != y) {')
    .replace(/delete (scope\.)?roomObjects\[/g, 'delete __roomChanged($1roomObjects)[').replace(/^(\s*)(scope\.)?roomObjects(\[[^\]=]+\] = )/gm, '$1__roomChanged($2roomObjects)$3')
    .replace(/(function recalcBody\(object\) \{\n)/, '$1    __ownBody(object);\n').replace(/^    (var nonBoostedParts = _\.filter\(target\.body|target\.body\.forEach\()/m, '    __ownBody(target);\n    $1').replace(/^( +)(target\.body\.forEach\(i => \{)/m, '$1__ownBody(target);\n$1$2')
    .replace(/require\(('[^']+')\)\(/g, '(__used[$1] || (__used[$1] = require($1)))(').replace(/^('use strict';)?/, '$1const __used = {};');
// The parts of a creep's body are the bulk of a room and seldom change: the copy of a creep shares them with storage until the
// engine is about to write on them, which these four files do.
global.__ownBody = creep => { if (!creep._ownBody) { creep._ownBody = true; creep.body = creep.body.map(part => Object.assign({}, part)); } };
const WRITES_BODY = /[\\/](_recalc-body|boost-creep|unboost-creep|renew-creep)\.js$/;

// The engine asks for its modules by `require` where it uses them, for every object and tick, and Node looks at the disk each time.
function quickRequire() {
    const compile = Module.prototype._compile;
    Module.prototype._compile = function (source, file, ...rest) { 
        if (!ROOM_CODE.test(file)) return compile.call(this, source, file, ...rest);
        const code = useLists(source);
        if (WRITES_BODY.test(file) !== code.includes('__ownBody')) throw new Error('fast/single.js does not know this ' + file);
        return compile.call(this, code, file, ...rest);
    };
    const req = Module.prototype.require, ours = /[\\/]@screeps[\\/](engine|driver|common)[\\/]/, seen = new WeakMap();
    Module.prototype.require = function (id) {
        let known = seen.get(this);
        if (!known) seen.set(this, known = ours.test(this.filename || '') && this.loaded ? new Map() : null);
        if (!known) { if (known === null && this.loaded) seen.delete(this); return req.call(this, id); }
        let out = known.get(id);
        if (out === undefined) { out = req.call(this, id); known.set(id, out); }
        return out;
    };
}

// The processor gets a copy of every object and writes on it. Whatever it changes in one of these it also writes to storage,
// so an object nobody has written to since is still the same as its copy, and the copy serves again.
const STILL = new Set(['road', 'constructedWall', 'rampart', 'extension', 'container', 'source', 'mineral', 'keeperLair', 'storage']);
function copyOf(doc) {
    if (doc.type === 'creep' && Array.isArray(doc.body)) {
        const out = {};
        for (const k of Object.keys(doc)) { const v = k === 'body' ? doc.body : clone(doc[k]); if (v !== undefined) out[k] = v; }
        if (CHECK) { Object.freeze(doc.body); doc.body.forEach(Object.freeze); }
        return out;
    }
    if (!STILL.has(doc.type) || doc.decayTime) return clone(doc);
    let copy = kept.get(doc._id);
    if (!copy) kept.set(doc._id, copy = clone(doc));
    return copy;
}
// The table of a room's objects the processor works on, in storage's order. It serves again until an object comes or goes; `live`
// are the objects that need a new copy.
function roomTable(id) {
    let t = tables.get(id);
    if (t) {
        for (const oid of t.live) {
            const doc = table(OBJECTS).by('_id', oid), old = t.objects[oid];
            if (doc.user !== old.user) { t = null; break; }
            const copy = t.objects[oid] = copyOf(doc);
            if (kept.get(oid) === copy) t.live.delete(oid);
        }
        if (t) return t;
    }
    t = { objects: {}, live: new Set(), users: new Set() };
    for (const doc of table(OBJECTS).find({ room: id })) {
        const copy = t.objects[doc._id] = copyOf(doc);
        if (kept.get(doc._id) !== copy) t.live.add(doc._id);
        if (doc.user) t.users.add(doc.user);
        roomOf.set(doc._id, id);
    }
    tables.set(id, t);
    return t;
}
// ENGINE_CHECK=1: is that so?
function checkCopies() {
    const plain = o => JSON.stringify(Object.keys(o).filter(k => k[0] !== '_' && k !== '$loki' && k !== 'meta').sort().map(k => [k, o[k]]));
    for (const [id, copy] of kept) if (plain(copy) !== plain(table(OBJECTS).by('_id', id))) throw new Error('a kept copy differs: ' + plain(copy));
}

// lodash's merge for what JSON can hold: `from` is laid over `to`, lists by position.
function merge(to, from) {
    const list = Array.isArray(from);
    for (const k of Object.keys(from)) {
        const v = from[k];
        if (v !== null && typeof v === 'object') {
            const have = to[k];
            if (have === v) continue;
            const same = have !== null && typeof have === 'object' && Array.isArray(have) === Array.isArray(v);
            merge(same ? have : (to[k] = Array.isArray(v) ? (have !== null && typeof have === 'object' && have.length >= 0 ? [...have] : []) : {}), v);
        } else if (v !== undefined || (list && !(k in to))) to[k] = v;
    }
    return to;
}
function hide(o) {   // driver/lib/bulk.js removeHidden
    for (const k in o) {
        if (k[0] === '_') delete o[k];
        else if (o[k] !== null && typeof o[k] === 'object') { if (Array.isArray(o[k])) o[k].forEach(hide); else hide(o[k]); }
    }
    if (o.$loki) delete o.$loki;   // throws on null, as the driver does
}
// driver/lib/bulk.js, which goes through five lodash calls for each change.
function bulkFor(name) {
    const bulk = [], updates = {}, inserts = {};
    let ops = 0, count = 0;
    return {
        update(id, data) {
            if (!id) return;
            ops++;
            const object = typeof id === 'object' ? id : null, out = {};
            for (const k of Object.keys(data)) {
                const v = data[k];
                if (v !== null && typeof v === 'object') {
                    if (!object) throw new Error(`can not update an object diff property '${k}' without object reference`);
                    if (object[k] && typeof object[k] !== 'object') { if (k[0] !== '_') out[k] = object[k]; continue; }   // lodash merges nothing into a plain value
                    const have = object[k] || {}, was = have === object[k];
                    out[k] = have === v ? v : merge(have, v);
                    if (!was) object[k] = merge(Array.isArray(have) ? [] : {}, have);
                    if (k[0] !== '_') { if (Array.isArray(out[k])) out[k].forEach(hide); else hide(out[k]); }
                } else {
                    out[k] = v;
                    if (object && v !== undefined) object[k] = v;
                }
                if (k[0] === '_') delete out[k];
            }
            if (out.$loki) delete out.$loki;
            const key = object ? object._id : id;
            Object.assign(inserts[key] || updates[key] || (updates[key] = {}), out);
        },
        insert(data, id) {
            data = clone(data);
            hide(data);
            if (id) data._id = id;
            ops++;
            inserts[++count] = data;
            return count;
        },
        remove(id) {
            if (!id) return;
            ops++;
            if (inserts[id]) { delete inserts[id]; count--; return; }
            bulk.push({ op: 'remove', id });
        },
        inc(id, key, amount) {
            if (!id) return;
            if (typeof id === 'object') { id[key] = (id[key] || 0) + amount; id = id._id; }
            ops++;
            bulk.push({ op: 'update', id, update: { $inc: { [key]: amount } } });
        },
        addToSet(id, key, value) { if (id) { ops++; bulk.push({ op: 'update', id: typeof id === 'object' ? id._id : id, update: { $addToSet: { [key]: value } } }); } },
        pull(id, key, value) { if (id) { ops++; bulk.push({ op: 'update', id: typeof id === 'object' ? id._id : id, update: { $pull: { [key]: value } } }); } },
        execute() {
            if (!ops) return {};
            if (name === 'users') players.clear();
            for (const id in updates) bulk.push({ op: 'update', id, update: { $set: updates[id] } });
            for (const id in inserts) bulk.push({ op: 'insert', data: inserts[id] });
            return now('dbBulk', name, bulk.map(clone));
        },
    };
}

// What the players want done, by room. Only the driver's own functions write it and only the processor reads it.
const intentsOf = new Map();
function takeIntents(room) {
    const stored = table('rooms.intents');
    let out = intentsOf.get(room) || null;
    intentsOf.delete(room);
    if (stored.data.length) {   // put there by a test
        const doc = findOne('rooms.intents', { room });
        if (doc) { out = merge(clone(doc), out || {}); now('dbRequest', 'rooms.intents', 'removeWhere', [{ room }]); }
    }
    return out;
}

let activated = [];
// Players change in few rooms: the copies serve until something writes to one.
const players = new Map();
function userCopy(id) {
    let copy = players.get(id);
    if (!copy) {
        const doc = table('users').by('_id', id);
        if (!doc) return null;
        players.set(id, copy = clone(doc));
    } else if (CHECK && JSON.stringify(copy) !== JSON.stringify(clone(table('users').by('_id', id)))) throw new Error('the copy of a player is out of date');
    return copy;
}
// The queue gives the last room first, as storage's does.
async function processRooms() {
    if (!terrain) {
        terrain = await driver.getAllTerrainData();
        const from = Module.createRequire(driverFile);
        from('./path-finder').init(from('../native/build/Release/native'), terrain);
    }
    sizing = realSize;
    const gameTime = await driver.getGameTime();
    players.clear();
    for (; waiting > 0; waiting--) {
        let id;
        methods.queueFetch('rooms', (e, r) => { id = r; });
        try {
            const { objects, users: names } = roomTable(id), users = {}, roomTerrain = {};
            if (CHECK) {
                const now = table(OBJECTS).find({ room: id });
                if (JSON.stringify(now.map(o => o._id)) !== JSON.stringify(Object.keys(objects)) || now.some(o => JSON.stringify(clone(o)) !== JSON.stringify(objects[o._id], (k, v) => (k[0] === '_' && k !== '_id' ? undefined : v)))) throw new Error('the table of ' + id + ' is out of date');
            }
            for (const u of names) { const doc = userCopy(u); if (doc) users[u] = doc; }
            for (const t of table('rooms.terrain').find({ room: id })) roomTerrain[t._id] = t;
            const intents = takeIntents(id), roomInfo = clone(table('rooms').by('_id', id)) || null, flags = table('rooms.flags').find({ room: id }).map(clone);
            global.__room = id;   // headless/fixed.js seeds its random numbers by it
            listed = null;
            reshaped = false;
            processRoom(id, { intents, roomObjects: objects, users, roomTerrain, gameTime, roomInfo, flags });
            if (reshaped) tables.delete(id);
        } catch (e) {
            tables.delete(id);
            console.log('Error processing room ' + id + ':', (e && e.stack) || e); }
        methods.queueMarkDone('rooms', id, () => {});
    }
    if (activated.length) now('dbEnvSadd', storage.env.keys.ACTIVE_ROOMS, activated);
    activated = [];
    sizing = mainSize;
    if (CHECK) checkCopies();
    return true;
}

// ---- Players ----------------------------------------------------------------------------------------------------------

// Runs in the player's isolate ahead of the driver's cleanup, which takes `_start` out of reach. Keeps the world between
// ticks and hands the driver's own start function what it always got. A changed object is replaced and never written to, as
// what a script kept from an earlier tick still points at the old one.
const keep = function () {
    const start = global._start, parse = JSON.parse, assign = Object.assign, entries = new Map(), rooms = new Map();
    let mine = [], unsorted = new Set(), code = null, fixed = {}, inSight = {}, roomObjects = {}, userObjects = {};
    const byAge = (a, b) => a.doc.$loki - b.doc.$loki;
    const listOf = (doc, user) => {
        if (doc.user === user) return mine;
        let l = rooms.get(doc.room);
        if (!l) rooms.set(doc.room, l = []);
        return l;
    };
    // `roomObjects` holds what is in a room in sight and all that is the player's, in no special order: runtime.js goes by the lists.
    const show = e => { roomObjects[e.id] = e.out; }, hide = e => { delete roomObjects[e.id]; };
    // Creep.body is the one part of an object a script gets its hands on: runtime.js puts a copy in `out` when asked for it.
    const view = e => (e.out = e.doc.body ? assign({}, e.doc) : e.doc);
    const drop = (e, user) => {
        const l = listOf(e.doc, user), i = l.indexOf(e);
        if (i >= 0) l.splice(i, 1);
        hide(e);
        if (l === mine) delete userObjects[e.id];
    };
    const add = (e, user) => {
        const l = listOf(e.doc, user);
        if (l.length && l[l.length - 1].doc.$loki > e.doc.$loki) unsorted.add(l);
        l.push(e);
        view(e);
        if (l === mine) userObjects[e.id] = e.out;
        if (l === mine || e.doc.room in inSight) show(e);
    };

    global._start = function (text, big, newCode) {
        const data = parse(text), user = data.user._id;
        if (data.cpu === null) data.cpu = Infinity;
        if (data.cpuBucket === null) data.cpuBucket = Infinity;
        if (data.all) { entries.clear(); rooms.clear(); mine = []; inSight = {}; roomObjects = {}; userObjects = {}; }
        for (const [id, what, doc] of data.changes) {
            const e = entries.get(id);
            if (what === 2) {
                const next = assign({}, e.doc, doc);
                if (next.room === e.doc.room && next.user === e.doc.user) {
                    e.doc = next;
                    view(e);
                    if (next.user === user) roomObjects[id] = userObjects[id] = e.out;
                    else if (next.room in inSight) show(e);
                    continue;
                }
                drop(e, user);
                e.doc = next;
                add(e, user);
                continue;
            }
            if (e) { drop(e, user); entries.delete(id); }
            if (what === 1) { const n = { id, doc, out: null }; entries.set(id, n); add(n, user); }
        }
        for (const l of unsorted) l.sort(byAge);
        unsorted.clear();
        const before = inSight;
        inSight = {};
        for (const r of data.order) {
            let l = rooms.get(r);
            if (!l) rooms.set(r, l = []);
            inSight[r] = l;
            if (!(r in before)) l.forEach(show);
        }
        for (const r in before) if (!(r in inSight)) before[r].forEach(hide);
        const fresh = e => { if (e.out !== e.doc && e.out.body !== e.doc.body) { view(e); roomObjects[e.id] = e.out; if (e.doc.user === user) userObjects[e.id] = e.out; } };
        for (const e of mine) fresh(e);
        for (const r in inSight) inSight[r].forEach(fresh);
        if (data.check) {
            const want = new Map();
            for (const r of data.order) for (const e of inSight[r]) want.set(e.id, e);
            for (const e of mine) want.set(e.id, e);
            const same = (o, e) => o === e.out && Object.keys(o).length === Object.keys(e.doc).length && Object.keys(o).every(k => o[k] === e.doc[k]);
            if (Object.keys(roomObjects).length !== want.size || [...want.values()].some(e => !same(roomObjects[e.id], e)) || Object.keys(userObjects).length !== mine.length || mine.some(e => userObjects[e.id] !== e.out)) throw new Error('fast/single.js: the tables of the isolate are out of date');
        }
        data.inSight = inSight;
        data.mine = mine;
        if (newCode) code = newCode;
        for (const k in data.fixed) fixed[k] = data.fixed[k];
        data.roomObjects = roomObjects;
        data.userObjects = userObjects;
        data.userCode = code;
        data.accessibleRooms = fixed.accessibleRooms;
        data.roomStatusData = parse(fixed.roomStatusData);
        data.market = { orders: parse(fixed.orders), history: parse(fixed.history), myOrders: parse(fixed.myOrders) };
        data.transactions = parse(fixed.transactions);
        data.userMemory = { data: big.memory, userId: user };
        data.roomEventLog = big.events;
        if (big.segments) data.memorySegments = big.segments;
        delete data.changes; delete data.order; delete data.fixed; delete data.all;
        return start(data);
    };
};

let ivm = null, vms = null, utils = null, driverFile = null, engineConfig = null, realSize = 0, mainSize = 0, sizing = 0;
// The mockup's main process looks at the size of the world before the test has made it, the others after. Transfer costs of
// terminals come from the first, everything else from the second; both are kept as they were.
function startDriver(file) {
    if (driverFile) return;
    const from = Module.createRequire(file);
    driver = from('@screeps/driver');
    driverFile = from.resolve('@screeps/driver');
    stock = Object.assign({}, driver);
    mainSize = sizing = driver.getWorldSize();
    realSize = Module.createRequire(driverFile)('@screeps/common').calcWorldSize(find('rooms', {}));
    driver.getWorldSize = () => sizing;
    driver.mapViewSave = () => {};
    // headless/fixed.js seeds the random numbers of a room in bulkObjectsWrite: let it.
    const made = driver.bulkObjectsWrite;
    driver.bulkObjectsWrite = () => { made(); return bulkFor(OBJECTS); };
    for (const [f, name] of [['bulkFlagsWrite', 'rooms.flags'], ['bulkUsersWrite', 'users'], ['bulkRoomsWrite', 'rooms'], ['bulkTransactionsWrite', 'transactions'], ['bulkMarketOrders', 'market.orders'],
        ['bulkMarketIntershardOrders', 'market.orders'], ['bulkUsersMoney', 'users.money'], ['bulkUsersResources', 'users.resources'], ['bulkUsersPowerCreeps', 'users.power_creeps']]) driver[f] = () => bulkFor(name);
    const keys = storage.env.keys;
    driver.saveRoomEventLog = (id, log) => { const all = env(); (all[keys.ROOM_EVENT_LOG] || (all[keys.ROOM_EVENT_LOG] = {}))[id] = JSON.stringify(log); };
    driver.activateRoom = room => { if (typeof room === 'string') activated.push(room); else now('dbEnvSadd', keys.ACTIVE_ROOMS, room); };
    driver.saveRoomInfo = (id, info) => now('dbUpdate', 'rooms', { _id: id }, { $set: clone(info) }, undefined);
    const save = driver.saveUserIntents;
    driver.saveUserIntents = async (userId, intents) => {
        const others = {}, rooms = [];
        for (const room in intents) {
            if (room === 'notify' || room === 'global') { others[room] = intents[room]; continue; }
            rooms.push(room);
            const at = intentsOf.get(room);
            const objects = clone(intents[room]);
            if (!at) intentsOf.set(room, { room, users: { [userId]: { objects } } });
            else merge(at, { users: { [userId]: { objects } } });
        }
        if (rooms.length) driver.activateRoom(rooms);
        await save(userId, others);
    };
}
function startRunner(file) {
    startDriver(file);
    const lib = path.join(path.dirname(driverFile), 'runtime', 'user-vm.js'), from = Module.createRequire(lib);
    ivm = from('isolated-vm');
    engineConfig = driver.config;
    utils = Module.createRequire(file)('./utils');
    let source = read(lib);
    source = put('user-vm.js', source, 'await initScript.run(context);', `await initScript.run(context);\n            await (await isolate.compileScript(${JSON.stringify(`(${keep})()`)})).run(context);`);
    source = put('user-vm.js', source, "new ivm.ExternalCopy(fs.readFileSync(require.resolve('../../build/runtime.snapshot.bin')).buffer)", `require(${JSON.stringify(path.join(__dirname, 'runtime.js'))}).snapshot(ivm, require.resolve('../../build/runtime.bundle.js'))`);
    vms = load(lib, source);
    vms.init();
    storage.pubsub.subscribe(storage.pubsub.keys.RUNTIME_RESTART, () => vms.clearAll());
    runnerStarted();
}

let staticTerrain = null;
async function terrainForIsolates() {
    if (staticTerrain) return staticTerrain;
    const rooms = await driver.getAllTerrainData(), size = rooms.length * 2500, view = new Uint8Array(new SharedArrayBuffer(size)), roomOffsets = {};
    const from = Module.createRequire(driverFile);
    from('./path-finder').init(from('../native/build/Release/native.node'), rooms);
    rooms.forEach((room, n) => {
        for (let i = 0; i < 2500; i++) view[i + n * 2500] = Number(room.terrain.charAt(i));
        roomOffsets[room.room] = n * 2500;
    });
    return (staticTerrain = { size, data: { buffer: view.buffer, roomOffsets } });
}

const worlds = new WeakMap();   // vm -> what its isolate has been given
const accessible = { until: 0 }, status = { until: 0 }, history = { until: 0 };
const cached = (c, ms, make) => { if (Date.now() > c.until) { c.until = Date.now() + ms; c.value = make(); } return c.value; };

// The data of driver/lib/runtime/data.js, as text, with the room objects as changes.
function gather(user, code, world) {
    const id = user._id, keys = storage.env.keys, objects = loki.getCollection(OBJECTS);
    const own = find(OBJECTS, { user: id });
    if (!own.length) return null;
    const seen = {};
    for (const o of own) {
        if (o.type === 'flag' || o.type === 'constructionSite') continue;
        seen[o.room] = true;
        if (o.type === 'observer') seen[o.observeRoom] = true;
    }
    const names = Object.keys(seen), rooms = find('rooms', { _id: { $in: names } });
    const order = names.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));   // storage's index on `room`
    const changes = [];
    let all = false;
    if (world.notes.all) {
        all = true;
        for (const doc of objects.data) changes.push([doc._id, 1, doc]);
    } else for (const [oid, what] of world.notes) {
        if (what === false) { changes.push([oid, 0]); continue; }
        const doc = objects.by('_id', oid);
        if (what === true || [...what].some(f => doc[f] === undefined)) { changes.push([oid, 1, doc]); continue; }
        const part = {};
        for (const f of what) part[f] = doc[f];
        changes.push([oid, 2, part]);
    }
    world.notes.clear();
    world.notes.all = false;

    const fixed = {}, tell = (k, v) => { const text = typeof v === 'string' ? v : JSON.stringify(v); if (world.fixed[k] !== text) fixed[k] = world.fixed[k] = text; };
    tell('accessibleRooms', cached(accessible, 60e3, () => env()[keys.ACCESSIBLE_ROOMS]));
    tell('roomStatusData', cached(status, 60e3, () => env()[keys.ROOM_STATUS_DATA]));
    const orders = { all: {} };
    for (const o of find('market.orders', { active: true })) {
        const i = clone(o);
        i.id = '' + i._id;
        delete i._id;
        (orders[i.resourceType] || (orders[i.resourceType] = {}))[i.id] = i;
        orders.all[i.id] = i;
    }
    tell('orders', orders);
    tell('history', cached(history, 3 * 3600e3, () => {
        const out = { all: [] };
        for (const h of find('market.stats', {})) {
            const i = clone(h);
            delete i._id; delete i.meta; delete i.$loki;
            (out[i.resourceType] || (out[i.resourceType] = [])).push(i);
            out.all.push(i);
        }
        return JSON.stringify(out);
    }));
    tell('myOrders', find('market.orders', { user: id }));
    const last = query => now('dbFindEx', 'transactions', query, { sort: { time: -1 }, limit: 100 });
    tell('transactions', { outgoing: last({ sender: id }), incoming: last({ recipient: id }) });

    const consoleCommands = clone(find('users.console', { user: id }));
    if (consoleCommands.length) now('dbRequest', 'users.console', 'removeWhere', [{ _id: { $in: consoleCommands.map(i => i._id) } }]);
    const users = {}, power = {}, byId = {};
    for (const u of find('users', {})) users[u._id] = u;
    for (const p of find('users.power_creeps', { user: id })) power[p._id] = p;
    for (const r of rooms) byId[r._id] = r;
    const cpuBucket = user.cpu ? Math.max(0, user.cpuAvailable || 0) : Infinity, cpu = user.cpu ? Math.min(cpuBucket + user.cpu, engineConfig.cpuMaxPerTick) : Infinity;
    const data = { user, check: CHECK, all, changes, order, fixed, rooms: byId, users, consoleCommands, cpu, cpuBucket, time: parseInt(env()[keys.GAMETIME]), userCodeTimestamp: (code && code.timestamp) || 0,
        flags: find('rooms.flags', { user: id }), userPowerCreeps: power };
    const foreign = user.activeForeignSegment;
    if (foreign && foreign.user_id && foreign.id) {
        const open = env()[keys.PUBLIC_MEMORY_SEGMENTS + foreign.user_id];
        if (open && open.split(',').indexOf('' + foreign.id) !== -1) data.foreignMemorySegment = { username: foreign.username, id: foreign.id, data: now('dbEnvHget', keys.MEMORY_SEGMENTS + foreign.user_id, foreign.id) };
    }
    const logs = now('dbEnvHmget', keys.ROOM_EVENT_LOG, names), events = {};
    names.forEach((r, i) => { events[r] = logs[i] === undefined ? null : logs[i]; });
    const big = { memory: env()[keys.MEMORY + id] || '', events };
    if (user.activeSegments && user.activeSegments.length) {
        const s = now('dbEnvHmget', keys.MEMORY_SEGMENTS + id, user.activeSegments);
        big.segments = {};
        user.activeSegments.forEach((n, i) => { big.segments[n] = s[i] || ''; });
    }
    let modules = null;
    const version = code ? code._id + ':' + code.meta.revision : '';
    if (world.code !== version) {
        world.code = version;
        modules = {};
        for (const k in (code && code.modules) || {}) modules[k.replace(/\$DOT\$/g, '.').replace(/\$SLASH\$/g, '/').replace(/\$BACKSLASH\$/g, '\\')] = clone(code.modules[k]);
    }
    return { text: JSON.stringify(data), big, modules, time: data.time, seen };
}

function intentCount(list) {
    let n = 0;
    for (const id in list) for (const name in list[id]) if (name !== 'say' && name !== 'pull') n += Array.isArray(list[id][name]) ? list[id][name].length : 1;
    return n;
}
const setUser = (id, update) => now('dbUpdate', 'users', { _id: id }, clone(update), undefined);

// driver/lib/runtime/make.js: one player's tick.
async function run(userId, scope) {
    const { size, data: staticTerrainData } = await terrainForIsolates();
    const user = clone(findOne('users', { _id: userId }));
    if (user.cpu) {
        if (user.skipTicksPenalty > 0) {
            setUser(userId, { $set: { lastUsedCpu: 0, lastUsedDirtyTime: 0 }, $inc: { skipTicksPenalty: -1 } });
            throw { type: 'error', error: 'Your script is temporary blocked due to a hard reset inflicted to the runtime process.\nPlease try to change your code in order to prevent causing hard timeout resets.' };
        }
        if (user.cpuAvailable < 0) {
            setUser(userId, { $set: { lastUsedCpu: 0, lastUsedDirtyTime: 0, cpuAvailable: user.cpuAvailable < -user.cpu * 2 ? -user.cpu * 2 : user.cpuAvailable + user.cpu } });
            throw { type: 'error', error: 'Script execution has been terminated: CPU bucket is empty' };
        }
    }
    let result;
    try {
        const code = findOne('users.code', { $and: [{ user: userId }, { activeWorld: true }] });
        if (!find(OBJECTS, { user: userId }).length) { setUser(userId, { $set: { active: 0 } }); throw false; }
        sizing = realSize;
        await vms.create({ userId, staticTerrainData, staticTerrainDataSize: size, codeTimestamp: (code && code.timestamp) || 0 });
        sizing = mainSize;
        const vm = vms.get(userId);
        let world = worlds.get(vm);
        if (!world) {
            worlds.set(vm, world = { notes: new Map(), fixed: {}, code: null, user: userId });
            world.notes.all = true;
            for (const l of listeners) if (l.user === userId) listeners.delete(l);
            world.notes.user = userId;
            listeners.add(world.notes);
        }
        const data = gather(user, code, world);
        const start = await vm.start.apply(undefined, [data.text, new ivm.ExternalCopy(data.big).copyInto({ release: true }), data.modules ? new ivm.ExternalCopy(data.modules).copyInto({ release: true }) : null]);
        if (scope.abort) throw 'aborted';
        engineConfig.emit('playerSandbox', {
            run: code => vm.isolate.compileScriptSync(code).runSync(vm.context),
            set: (name, value) => vm.context.global.setSync(name, new ivm.ExternalCopy(value).copyInto()),
            get: name => vm.context.global.getSync(name).copySync(),
            getIsolate: () => vm.isolate, getContext: () => vm.context, getGlobal: () => vm.jail,
        }, userId);
        result = await start.apply(undefined, [], {});
        start.release();

        const objects = loki.getCollection(OBJECTS);
        const lookup = ok => new Proxy({}, { get: (t, id) => { const o = typeof id === 'string' && objects.by('_id', id); return o && ok(o) ? o : undefined; } });
        result.intents = utils.storeIntents(userId, result.intentsList, { userObjects: lookup(o => o.user === userId), roomObjects: lookup(o => data.seen[o.room]) }, engineConfig.customIntentTypes);
        const cpuUsed = Math.ceil(result.usedCleanTime + 0.2 * intentCount(result.intentsList));
        const $set = { lastUsedCpu: result.usedTime, lastUsedDirtyTime: result.usedDirtyTime };
        if (result.activeSegments) $set.activeSegments = result.activeSegments;
        if (result.defaultPublicSegment !== undefined) $set.defaultPublicSegment = result.defaultPublicSegment;
        if (user.cpu) $set.cpuAvailable = Math.min(user.cpuAvailable + user.cpu - cpuUsed, engineConfig.cpuBucketSize);
        setUser(userId, { $set });
        const f = result.activeForeignSegment;
        if (f === null) setUser(userId, { $unset: { activeForeignSegment: true } });
        else if (f !== undefined) {
            if (user.activeForeignSegment && f.username == user.activeForeignSegment.username && f.id) setUser(userId, { $merge: { activeForeignSegment: { id: f.id } } });
            else {
                const other = findOne('users', { username: f.username });
                if (other) { f.user_id = other._id; if (!f.id && other.defaultPublicSegment) f.id = other.defaultPublicSegment; }
                setUser(userId, { $set: { activeForeignSegment: f } });
            }
        }
        if (result.publicSegments) now('dbEnvSet', storage.env.keys.PUBLIC_MEMORY_SEGMENTS + userId, result.publicSegments);
        methods.publish(`user:${userId}/cpu`, JSON.stringify({ cpu: /CPU limit reached/.test(result.error) ? 'error' : result.usedTime, memory: result.memory.data.length }));
        return result;
    } catch (error) {
        sizing = mainSize;
        const vm = vms.get(userId);
        if (vm && vm.didHaltByUserRequest) { vms.clear(userId); throw { error: 'CPU halted' }; }
        if (/Isolate is disposed|Isolate has exhausted v8 heap space/.test('' + error)) vms.clear(userId);
        if (/Array buffer allocation failed/.test('' + error) && !result) { vms.clear(userId); throw { error: 'Script execution has been terminated: unable to allocate memory, restarting virtual machine' }; }
        throw { error: (error && error.stack) || error };
    }
}

// engine/dist/runner.js: run a player and save what came of it.
async function runUser(userId) {
    const scope = { abort: false };
    let timer;
    const late = new Promise((_, fail) => {
        timer = setTimeout(() => {
            scope.abort = true;
            vms.clear(userId);
            console.error('isolated-vm timeout', userId);
            methods.publish(`user:${userId}/cpu`, JSON.stringify({ cpu: 'error' }));
            fail({ error: 'Script execution timed out ungracefully, restarting virtual machine' });
        }, Math.max(5000, engineConfig.mainLoopResetInterval));
    });
    const r = await Promise.race([run(userId, scope), late]).catch(e => e);
    clearTimeout(timer);
    if (r.console) driver.sendConsoleMessages(userId, r.console);
    if (r.error) driver.sendConsoleError(userId, r.error);
    if (r.memory) {
        if (r.memory.data.length > 2 * 1024 * 1024) throw 'Script execution has been terminated: memory allocation limit reached';
        now('dbEnvSet', storage.env.keys.MEMORY + userId, r.memory.data);
    }
    if (r.memorySegments) await driver.saveUserMemorySegments(userId, r.memorySegments);
    if (r.intents) await driver.saveUserIntents(userId, r.intents);
}
let users = 0;
async function runUsers() {
    const one = async () => {
        while (users > 0) {
            users--;
            let id;
            methods.queueFetch('usersIvm', (e, r) => { id = r; });
            try { await runUser(id); } catch (e) { console.error('Error in runner loop:', (e && e.stack) || e); }
            methods.queueMarkDone('usersIvm', id, () => {});
        }
    };
    await Promise.all([one(), one()]);
    return true;
}

// ---- In place of the processes ----------------------------------------------------------------------------------------

// Stands in for cp.fork: a child that is really this process. null: not one of ours.
// Only for the first server of a process. The engine keeps things from one tick to the next that no one can take back (the path
// finder's terrain, for one), so a second server gets processes of its own, over a socket as always.
function fork(file, options) {
    const of = p => file.split(path.sep).join('/').endsWith(p);
    if (methods && !over && of('storage/bin/start.js')) {
        over = true;
        if (vms) vms.clearAll();
        storage._connect = connect;
        storage._connected = false;
        if (stock) Object.assign(driver, stock);
    }
    if (over) return null;
    if (!Object.keys(require.cache).some(f => /screeps-server-mockup/.test(f))) return null;
    const child = Object.assign(new EventEmitter(), { pid: process.pid, kill() { child.emit('exit', null, 'SIGTERM'); } });
    const run = f => setImmediate(() => Promise.resolve().then(f).catch(e => { console.error(path.basename(file), e); process.exit(1); }));
    if (of('storage/bin/start.js')) {
        run(async () => {
            await startStorage(file, options.env);
            const add = methods.queueAddMulti;
            methods.queueAddMulti = (q, list, cb) => { if (q === 'usersIvm') users += list.length; add(q, list, cb); };
            child.emit('message', 'storageLaunched');
        });
    } else if (of('engine/dist/runner.js')) startRunner(file);
    else if (of('engine/dist/processor.js')) { if (!processRoom) startProcessor(file); }
    else return null;
    return child;
}

module.exports = { fork, clone };
