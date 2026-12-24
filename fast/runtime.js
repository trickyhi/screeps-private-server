// The engine code that runs inside a player's isolate (driver/build/runtime.bundle.js), with its slowest parts replaced. For
// every tick it makes all game objects anew; this does the same with less searching. Used by single.js.
const fs = require('fs');

function patch(s) {
    const r = (a, b) => {
        if (s.split(a).length !== 2) throw new Error('fast/runtime.js does not know this runtime.bundle.js: ' + a.slice(0, 60));
        s = s.replace(a, () => b);
    };
    // What stands where: 16 lists of 2,500 places for each room, nearly all of them empty. Note it down as place, object, place,
    // object, and make a list when something looks there. An id in place of an object: see `make` below.
    r(`            _.extend(reg, {
                creeps: {},`, `            if (spatial) {
                reg.flags = {};
                reg.spatial = {};
                return;
            }
            _.extend(reg, {
                creeps: {},`);
    r('            findCache: {},\n', '            findCache: {},\n            grids: {},\n            make: null, structuresIn: null, placed: null,\n            structureOf(id) { return register.structures[id] || (register.make && runtimeData.roomObjects[id] && isStructure(id) ? register.make(id) : undefined); },\n');
    r('        var typeResult = privateStore[id].lookTypeSpatialRegisters[typeName][x * 50 + y];', `        const grids = register.grids[id] || (register.grids[id] = {});
        let grid = grids[typeName];
        if (grid === undefined) {
            const placed = register.placed(id, typeName);
            grids[typeName] = grid = placed.length ? new Array(2500) : [];
            for (let k = 0; k < placed.length; k += 2) {
                const there = grid[placed[k]];
                if (there === undefined) grid[placed[k]] = [placed[k + 1]]; else there.push(placed[k + 1]);
            }
        }
        var typeResult = grid[x * 50 + y];
        if (typeResult !== undefined) for (let k = 0; k < typeResult.length; k++) if (typeof typeResult[k] === 'string') typeResult[k] = register.make(typeResult[k]);`);
    r(`        opts = opts || {};
        if(register.findCache[type] && register.findCache[type][this.name]) {`, `        opts = opts || {};
        if (type === C.FIND_STRUCTURES || type === C.FIND_MY_STRUCTURES || type === C.FIND_HOSTILE_STRUCTURES) register.structuresIn(this.name, type);
        if(register.findCache[type] && register.findCache[type][this.name]) {`);
    r('                return register._objects[id] || null;', '                return register._objects[id] || (typeof id === "string" && register.make && register.make(id)) || null;');
    if (s.split(/register\.structures\[(\w+\.id)\]/).length < 20) throw new Error('fast/runtime.js does not know this runtime.bundle.js: structures');
    s = s.replace(/register\.structures\[(\w+\.id)\]/g, 'register.structureOf($1)');
    // The store of an object: four functions, their descriptors and a search through 89 names for each. The functions are shared
    // here, know their object by `_of`, and still come before anything a script puts on Store.prototype.
    const from1 = s.indexOf('    var Store = register.wrapFn(function(object) {'), to1 = s.indexOf("    Object.defineProperty(globals, 'Store', {enumerable: true, value: Store});");
    if (from1 < 0 || to1 < from1 || require('crypto').createHash('md5').update(s.slice(from1, to1)).digest('hex') !== '94cba65730ff8ebaf6cbe23aae8416c9') throw new Error('fast/runtime.js does not know this runtime.bundle.js: Store');
    s = s.slice(0, from1) + `    const defineOne = Object.defineProperty, hidden = { __proto__: null, value: undefined }, capacityOf = utils.capacityForResource, RESOURCE = new Set(C.RESOURCES_ALL);
    const sumOf = store => {
        let sum = 0;
        if (store) for (const k of Object.keys(store)) sum += +store[k] || 0;
        return sum;
    };
    const keep = (store, name, value) => { hidden.value = value; defineOne(store, name, hidden); hidden.value = undefined; return value; };
    const total = store => (store._sum === undefined ? keep(store, '_sum', sumOf(store._of.store)) : store._sum);
    const METHODS = {
        __proto__: null,
        getCapacity: function getCapacity(resource) {
            const object = this._of;
            if (!resource) return object.storeCapacityResource ? null : object.storeCapacity || null;
            return capacityOf(object, resource) || null;
        },
        getUsedCapacity: function getUsedCapacity(resource) {
            const object = this._of;
            if (!resource) return !!object.storeCapacityResource && capacityOf(object, resource) === 0 ? null : total(this);
            return object.store[resource] || (!!object.storeCapacityResource && capacityOf(object, resource) === 0 ? null : 0);
        },
        getFreeCapacity: function getFreeCapacity(resource) {
            const object = this._of, capacity = capacityOf(object, resource);
            if (capacity === 0) return null;
            if (!object.storeCapacity) return this.getCapacity(resource) - this.getUsedCapacity(resource);
            const most = this.getCapacity(resource);
            if (!most) return null;
            return object.storeCapacityResource ? most - this.getUsedCapacity(resource) : most - total(this);
        },
        toString: function toString() { return '[store]'; }
    };
    const handler = {
        get(target, name) {
            const method = METHODS[name];
            if (method !== undefined) return method;
            const value = target[name];
            if (value !== undefined) return value;
            if (RESOURCE.has(name)) return 0;
        }
    };
    var Store = register.wrapFn(function(object) {
        const store = object.store;
        for (const k of Object.keys(store)) if (store[k]) this[k] = store[k];
        keep(this, '_of', object);
        return new Proxy(this, handler);
    });

` + s.slice(to1);
    r(`    return object.storeCapacityResource &&
        object.storeCapacityResource[resourceType] ||
        Math.max(0, (object.storeCapacity||0) - _.sum(object.storeCapacityResource));`, `    const each = object.storeCapacityResource;
    let left = object.storeCapacity || 0;
    if (each) {
        if (each[resourceType]) return each[resourceType];
        let sum = 0;
        for (const k of Object.keys(each)) sum += +each[k] || 0;
        left -= sum;
    }
    return Math.max(0, left);`);
    // Distances: the position is in one number, room and all
    for (const [name, apart, answer] of [['getRangeTo', 'Infinity', 'max(dx, dy)'], ['isNearTo', 'false', 'dx <= 1 && dy <= 1']]) r(`    RoomPosition.prototype.${name} = register.wrapFn(function(firstArg, secondArg) {`, `    RoomPosition.prototype.${name} = register.wrapFn(function(firstArg, secondArg) {
        if (secondArg === undefined && typeof firstArg === 'object' && firstArg !== null) {
            const pos = firstArg.pos, other = pos && pos instanceof globals.RoomPosition ? pos : firstArg instanceof globals.RoomPosition ? firstArg : null;
            if (other !== null) {
                const a = this.__packedPos, b = other.__packedPos;
                if ((a ^ b) >>> 16) return ${apart};
                const dx = abs(((a >> 8) & 0xff) - ((b >> 8) & 0xff)), dy = abs((a & 0xff) - (b & 0xff));
                return ${answer};
            }
        }`);
    // A property of a game object: worked out on its first use (or again while it is falsy), read once instead of twice
    r(`                    if(!this['_\${name}']) {
                        this['_\${name}'] = properties['\${name}'](dataFn(this.id), this.id);
                    }
                    return this['_\${name}'];`, `                    const known = this['_\${name}'];
                    if (known) return known;
                    return (this['_\${name}'] = properties['\${name}'](dataFn(this.id), this.id));`);
    r(`            result = _.filter(result, opts.filter);`, `            const all = result, fits = opts.filter;
            if (typeof fits === 'function') {
                result = [];
                for (let k = 0, n = all.length; k < n; k++) { const object = all[k]; if (fits(object, k, all)) result.push(object); }
            } else result = _.filter(all, fits);`);
    r(`        else {
            result = _.clone(result);`, `        else {
            result = result.slice();`);
    r('exports.roomNameToXY = function(name) {', `const knownRooms = new Map();
exports.roomNameToXY = function(name) {
    let xy = knownRooms.get(name);
    if (xy === undefined) {
        xy = readRoomName(name);
        if (typeof name === 'string' && knownRooms.size < 20000) knownRooms.set(name, xy);
    }
    return [xy[0], xy[1]];
};
const readRoomName = function(name) {`);
    // Objects come room by room: keep the last room's half of the packed position
    r(`        let xy = roomName === 'sim' ? [-kMaxWorldSize2, -kMaxWorldSize2] : utils.roomNameToXY(roomName);
        xy[0] += kMaxWorldSize2;
        xy[1] += kMaxWorldSize2;
        if (
            xy[0] < 0 || xy[0] > kMaxWorldSize || xy[0] !== xy[0] ||
            xy[1] < 0 || xy[1] > kMaxWorldSize || xy[1] !== xy[1] ||
            xx < 0`, `        if (roomName !== lastRoom || typeof roomName !== 'string') {
            const xy = roomName === 'sim' ? [-kMaxWorldSize2, -kMaxWorldSize2] : utils.roomNameToXY(roomName);
            xy[0] += kMaxWorldSize2;
            xy[1] += kMaxWorldSize2;
            if (
                xy[0] < 0 || xy[0] > kMaxWorldSize || xy[0] !== xy[0] ||
                xy[1] < 0 || xy[1] > kMaxWorldSize || xy[1] !== xy[1]
            ) {
                throw new Error('Invalid arguments in RoomPosition constructor');
            }
            lastRoom = roomName;
            lastBits = xy[0] << 24 | xy[1] << 16;
        }
        if (
            xx < 0`);
    // The same descriptor for every position in place of a new one
    r(`        Object.defineProperty(this, '__packedPos', {
            enumerable: false,
            value: xy[0] << 24 | xy[1] << 16 | xx << 8 | yy,
            writable: true,
        });`, `        packed.value = lastBits | xx << 8 | yy;
        defineOne(this, '__packedPos', packed);`);
    r('    const kMaxWorldSize = 256;', `    const defineOne = Object.defineProperty, packed = Object.create(null);
    packed.enumerable = false; packed.value = 0; packed.writable = true;
    let lastRoom = null, lastBits = 0;
    const kMaxWorldSize = 256;`);
    r('_.extend(globals, jsonParse(jsonStringify(C)));', `const constants = jsonParse(constantsText || (constantsText = jsonStringify(C)));
        for (const k of objectKeys(constants)) if (globals[k] !== constants[k]) globals[k] = constants[k];`);
    r('    function addObjectToRegister(register, type, objectInstance, objectRaw) {', '    let constantsText = null;\n    const UNOWNED = { __proto__: null, road: true, constructedWall: true, container: true }, LATER = { __proto__: null, road: true, constructedWall: true, rampart: true, extension: true, container: true }, NONE = {};\n    let isStructure = null;\n    const objectKeys = Object.keys, defineOne = Object.defineProperty;\n\n    function addObjectToRegister(register, type, objectInstance, objectRaw) {');
    r(`        register[type][objectInstance.id] = objectInstance;
        register.byRoom[objectRaw.room][type][objectInstance.id] = objectInstance;
        let index = objectRaw.x * 50 + objectRaw.y;
        let spatial = register.byRoom[objectRaw.room].spatial[type];
        if (spatial[index] === undefined) {
            spatial[index] = [ objectInstance ];
        } else {
            spatial[index].push(objectInstance);
        }`, `        const id = objectInstance.id, room = register.byRoom[objectRaw.room];
        register[type][id] = objectInstance;
        (room.spatial[type] || (room.spatial[type] = [])).push(objectRaw.x * 50 + objectRaw.y, objectInstance);`);
    r(`                    if (spatial[index] === undefined) {
                        spatial[index] = [ flag ];
                    } else {
                        spatial[index].push(flag);
                    }`, `                    (spatial || (register.byRoom[flagRoomData.room].spatial.flags = [])).push(index, flag);`);
    r(`            register.findCache[type] = register.findCache[type] || {};
            register.findCache[type][objectRaw.room] = register.findCache[type][objectRaw.room] || [];
            register.findCache[type][objectRaw.room].push(objectInstance);`, `            const rooms = register.findCache[type] || (register.findCache[type] = {});
            (rooms[objectRaw.room] || (rooms[objectRaw.room] = [])).push(objectInstance);`);
    r(`        var typeRegister = privateStore[id].lookTypeRegisters[type],
`, `        const placed = type in privateStore[id].lookTypeSpatialRegisters && register.placed(id, type);
        var typeRegister = placed && placed.filter((what, k) => k & 1).map(what => (typeof what === 'string' ? register.make(what) : what)),
`);
    r("                    addObjectToRegister(register, 'ownedStructures', register._objects[i], object);\n", '');   // nothing reads it
    r('        body: (o) => o.body,', '        body: (o) => o.body.map(part => Object.assign({}, part)),   // the script may write on it, and single.js keeps the original');
    // Which objects are in a room: a table made when something asks for that room
    r(`        _.forEach(runtimeData.roomObjects, (i, key) => {
            if (i.temp) {
                return;
            }
            register.objectsByRoom[i.room] = register.objectsByRoom[i.room] || {};
            register.objectsByRoom[i.room][key] = i;
            register.objectsByRoomKeys[i.room] = register.objectsByRoomKeys[i.room] || [];
            register.objectsByRoomKeys[i.room].push(key);
        });`, `        // The objects by room, as single.js keeps them: those of others in the rooms in sight, then the player's own.
        const roomObjects = runtimeData.roomObjects, { inSight, mine } = runtimeData, ownIn = {};
        for (const e of mine) (ownIn[e.doc.room] || (ownIn[e.doc.room] = [])).push(e);
        const allIn = name => (inSight[name] || []).concat(ownIn[name] || []);
        const tables = name => {
            const all = {};
            for (const e of allIn(name)) all[e.id] = e.doc;
            defineOne(register.objectsByRoom, name, { configurable: true, enumerable: true, writable: true, value: all });
            return all;
        };
        for (const name of new Set(objectKeys(inSight).concat(objectKeys(ownIn)))) {
            if (!(inSight[name] && inSight[name].length) && !ownIn[name]) continue;
            defineOne(register.objectsByRoom, name, { configurable: true, enumerable: true, get() { return tables(name); } });
        }
        register.objectsByRoomKeys = new Proxy({}, { get(t, name) { if (!(name in t) && typeof name === 'string' && (inSight[name] && inSight[name].length || ownIn[name])) t[name] = allIn(name).map(e => e.id); return t[name]; } });`);
    // The loop that makes the objects: look each one up once
    const from = s.indexOf('        for(var i in runtimeData.roomObjects) {\n            var object = runtimeData.roomObjects[i];'), to = s.indexOf('        runtimeData.flags.forEach(flagRoomData => {');
    if (from < 0 || to < from) throw new Error('fast/runtime.js does not know this runtime.bundle.js: the loop over the objects');
    const loop = s.slice(from, to)
        .replace('        for(var i in runtimeData.roomObjects) {\n            var object = runtimeData.roomObjects[i];', '        const ownable = "my" in globals.Structure.prototype;   // unless the script says so\n' + `        // Nine objects of ten are roads, walls, ramparts, extensions and containers, and most ticks a script looks at those of a few
        // rooms. They are made when it does.
        const later = ownable ? NONE : LATER, REGISTERS = { __proto__: null, creep: 'creeps', resource: 'energy', source: 'sources', mineral: 'minerals', deposit: 'deposits', flag: 'flags',
            constructionSite: 'constructionSites', tombstone: 'tombstones', ruin: 'ruins', nuke: 'nukes', powerCreep: 'powerCreeps' };
        isStructure = id => structureTypes[roomObjects[id].type] !== undefined;
        register.make = id => {
            const made = register._objects[id], object = made ? null : roomObjects[id];
            if (made || object === undefined || later[object.type] !== true) return made;
            return (register.structures[id] = register._objects[id] = new structureTypes[object.type](id));
        };
        register.structuresIn = (name, type) => {
            const rooms = register.findCache[type] || (register.findCache[type] = {}), none = nothing[type] || (nothing[type] = {});
            if (rooms[name] || name in none || (ownable && type !== C.FIND_STRUCTURES)) return;
            const all = [], fits = findCacheFn[type];
            for (const e of allIn(name)) if (structureTypes[e.doc.type] && (!fits || !UNOWNED[e.doc.type])) {
                const made = register.make(e.id);
                if (!fits || fits(made)) all.push(made);
            }
            if (all.length) rooms[name] = all; else none[name] = true;
        };
        const nothing = {};
        if (!ownable) defineOne(game, 'structures', { configurable: true, enumerable: true, get() {
            const all = {};
            for (const e of mine) if (structureTypes[e.doc.type]) { const made = register.make(e.id); if (made instanceof globals.OwnedStructure) all[made.id] = made; }
            game.structures = all;
            return all;
        }, set(value) { defineOne(game, 'structures', { configurable: true, enumerable: true, writable: true, value }); } });
        register.placed = (name, type) => {
            if (type !== 'structure') return register.byRoom[name].spatial[REGISTERS[type] || type] || [];
            const all = [];
            for (const e of allIn(name)) if (structureTypes[e.doc.type]) all.push(e.doc.x * 50 + e.doc.y, e.id);
            return all;
        };
        const lists = objectKeys(inSight).map(name => inSight[name]);
        lists.push(mine);
        for (const list of lists) for (let n = 0, own = list === mine; n < list.length; n++) {
            const i = list[n].id, object = list[n].doc;
            if (later[object.type] === true) {
                if (own && !object.off && object.type === 'extension') {
                    const room = register.rooms[object.room];
                    room.energyAvailable += object.store.energy;
                    room.energyCapacityAvailable += object.storeCapacityResource.energy;
                }
                continue;
            }
            let made;`)
        .replace(/if \(runtimeData\.userObjects\[i\]\)/g, 'if (own)')
        .replace("                addObjectToRegister(register, 'structures', register._objects[i], object);\n", '                register.STRUCTURES[i] = made;\n')
        .replace('                addObjectToFindCache(register, C.FIND_STRUCTURES, register.structures[i], object);\n', '')
        .replace("                        game.structures[register.structures[i].id] = register.structures[i];", "                        if (ownable) game.structures[made.id] = made;")
        .replace('                addObjectToFindCache(register, C.FIND_MY_STRUCTURES,', "                if (ownable) addObjectToFindCache(register, C.FIND_MY_STRUCTURES,")
        .replace('                addObjectToFindCache(register, C.FIND_HOSTILE_STRUCTURES,', "                if (ownable) addObjectToFindCache(register, C.FIND_HOSTILE_STRUCTURES,")
        .replace(/register\._objects\[i\] = /g, 'made = register._OBJECTS[i] = ')
        .replace(/register\.(_objects|creeps|structures|spawns|sources|minerals|deposits|energy|constructionSites)\[i\]/g, 'made').replace(/_OBJECTS/g, '_objects').replace(/STRUCTURES\[i\]/g, 'structures[i]');
    return s.slice(0, from) + loop + s.slice(to);
}

exports.patch = patch;
exports.snapshot = (ivm, file) => ivm.Isolate.createSnapshot([{ code: patch(fs.readFileSync(file, 'utf8')), filename: '<runtime>' }]);
