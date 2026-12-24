// The engine code that runs inside a player's isolate (driver/build/runtime.bundle.js), with its slowest parts replaced. For
// every tick it makes all game objects anew; this does the same with less searching. Used by single.js.
const fs = require('fs');

function patch(s) {
    const r = (a, b) => {
        if (s.split(a).length !== 2) throw new Error('fast/runtime.js does not know this runtime.bundle.js: ' + a.slice(0, 60));
        s = s.replace(a, () => b);
    };
    // What stands where: 16 lists of 2,500 places for each room, nearly all of them empty. Note it down as place, object, place,
    // object, and make a list when something looks there. An id in place of an object: see `later` below.
    r(`            _.extend(reg, {
                creeps: {},`, `            if (spatial && !(runtimeData.customObjectPrototypes && runtimeData.customObjectPrototypes.length)) {
                reg.flags = {};
                reg.spatial = { creeps: [], structures: [], ownedStructures: [], spawns: [], sources: [], energy: [], flags: [], constructionSites: [], minerals: [],
                    deposits: [], tombstones: [], nukes: [], powerCreeps: [], ruins: [], customObjects: [] };
                return;
            }
            _.extend(reg, {
                creeps: {},`);
    r('reg.spatial[i] = new Array(2500);', 'reg.spatial[i] = [];');
    r('            findCache: {},\n', '            findCache: {},\n            grids: new Map(),\n            unmade: new Set(),\n            make: null,\n            structureOf(id) { return register.structures[id] || (register.make && register.make(id)); },\n');
    r('        var typeResult = privateStore[id].lookTypeSpatialRegisters[typeName][x * 50 + y];', `        const spatial = privateStore[id].lookTypeSpatialRegisters[typeName];
        let grid = register.grids.get(spatial);
        if (grid === undefined) {
            register.grids.set(spatial, grid = new Array(2500));
            for (let k = 0; k < spatial.length; k += 2) {
                const there = grid[spatial[k]];
                if (there === undefined) grid[spatial[k]] = [spatial[k + 1]]; else there.push(spatial[k + 1]);
            }
        }
        var typeResult = grid[x * 50 + y];
        if (typeResult !== undefined) for (let k = 0; k < typeResult.length; k++) if (typeof typeResult[k] === 'string') typeResult[k] = register.make(typeResult[k]);`);
    r(`        if(register.findCache[type] && register.findCache[type][this.name]) {
            result = register.findCache[type][this.name];`, `        if(register.findCache[type] && register.findCache[type][this.name]) {
            result = register.findCache[type][this.name];
            if (register.unmade.has(result)) {
                register.unmade.delete(result);
                for (let k = 0; k < result.length; k++) if (typeof result[k] === 'string') result[k] = register.make(result[k]);
            }`);
    r('                return register._objects[id] || null;', '                return register._objects[id] || (register.make && register.make(id)) || null;');
    if (s.split(/register\.structures\[(\w+\.id)\]/).length < 20) throw new Error('fast/runtime.js does not know this runtime.bundle.js: structures');
    s = s.replace(/register\.structures\[(\w+\.id)\]/g, 'register.structureOf($1)');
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
    r('_.extend(globals, jsonParse(jsonStringify(C)));', '_.extend(globals, jsonParse(constantsText || (constantsText = jsonStringify(C))));');
    r('    function addObjectToRegister(register, type, objectInstance, objectRaw) {', '    let constantsText = null;\n    const UNOWNED = { __proto__: null, road: true, constructedWall: true, container: true }, LATER = { __proto__: null, road: true, constructedWall: true }, NONE = {};\n    const objectKeys = Object.keys, defineOne = Object.defineProperty;\n\n    function addObjectToRegister(register, type, objectInstance, objectRaw) {');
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
        const spatial = room.spatial[type];
        spatial.push(objectRaw.x * 50 + objectRaw.y, objectInstance);`);
    r(`                    if (spatial[index] === undefined) {
                        spatial[index] = [ flag ];
                    } else {
                        spatial[index].push(flag);
                    }`, `                    spatial.push(index, flag);`);
    r(`            register.findCache[type] = register.findCache[type] || {};
            register.findCache[type][objectRaw.room] = register.findCache[type][objectRaw.room] || [];
            register.findCache[type][objectRaw.room].push(objectInstance);`, `            const rooms = register.findCache[type] || (register.findCache[type] = {});
            (rooms[objectRaw.room] || (rooms[objectRaw.room] = [])).push(objectInstance);`);
    r(`        var typeRegister = privateStore[id].lookTypeRegisters[type],
`, `        const placed = privateStore[id].lookTypeSpatialRegisters[type];
        var typeRegister = placed && placed.filter((what, k) => k & 1).map(what => (typeof what === 'string' ? register.make(what) : what)),
`);
    r("                    addObjectToRegister(register, 'ownedStructures', register._objects[i], object);\n", '');   // nothing reads it
    r('        body: (o) => o.body,', '        body: (o) => (o.body = o.body.map(part => Object.assign({}, part))),   // the script may write on it, and single.js keeps the original');
    // Which objects are in a room: a table made when something asks for that room
    r(`        _.forEach(runtimeData.roomObjects, (i, key) => {
            if (i.temp) {
                return;
            }
            register.objectsByRoom[i.room] = register.objectsByRoom[i.room] || {};
            register.objectsByRoom[i.room][key] = i;
            register.objectsByRoomKeys[i.room] = register.objectsByRoomKeys[i.room] || [];
            register.objectsByRoomKeys[i.room].push(key);
        });`, `        const roomObjects = runtimeData.roomObjects, roomObjectIds = objectKeys(roomObjects);
        for (let n = 0, room, keys; n < roomObjectIds.length; n++) {
            const key = roomObjectIds[n], i = roomObjects[key];
            if (i.temp) {
                continue;
            }
            if (room !== i.room || !keys) {
                room = i.room;
                keys = register.objectsByRoomKeys[room];
                if (!keys) {
                    const name = room, list = keys = register.objectsByRoomKeys[name] = [], objects = [];
                    list.objects = objects;
                    defineOne(register.objectsByRoom, name, { configurable: true, enumerable: true, get() {
                        const all = {};
                        for (let k = 0; k < list.length; k++) all[list[k]] = objects[k];
                        defineOne(this, name, { configurable: true, enumerable: true, writable: true, value: all });
                        return all;
                    } });
                }
            }
            keys.push(key);
            keys.objects.push(i);
        }`);
    // The loop that makes the objects: look each one up once
    const from = s.indexOf('        for(var i in runtimeData.roomObjects) {\n            var object = runtimeData.roomObjects[i];'), to = s.indexOf('        runtimeData.flags.forEach(flagRoomData => {');
    if (from < 0 || to < from) throw new Error('fast/runtime.js does not know this runtime.bundle.js: the loop over the objects');
    const loop = s.slice(from, to)
        .replace('        for(var i in runtimeData.roomObjects) {\n            var object = runtimeData.roomObjects[i];', '        const ownable = "my" in globals.Structure.prototype;   // unless the script says so\n' + `        // Two objects of three are roads and walls, and most ticks a script looks at those of a few rooms. They are made when it does.
        const later = ownable ? NONE : LATER, noted = {};
        register.make = id => {
            const object = roomObjects[id];
            if (object === undefined || object.temp || later[object.type] !== true || typeof id !== 'string') return undefined;
            return register._objects[id] || (register.structures[id] = register._objects[id] = new structureTypes[object.type](id));
        };
        for (let n = 0; n < roomObjectIds.length; n++) {
            const i = roomObjectIds[n], object = roomObjects[i];
            let made;
            if (later[object.type] === true && !object.temp) {
                let list = noted[object.room];
                if (list === undefined) {
                    const rooms = register.findCache[C.FIND_STRUCTURES] || (register.findCache[C.FIND_STRUCTURES] = {});
                    register.unmade.add(list = noted[object.room] = rooms[object.room] || (rooms[object.room] = []));
                }
                list.push(i);
                register.byRoom[object.room].spatial.structures.push(object.x * 50 + object.y, i);
                continue;
            }`)
        // Nobody owns a road, a wall or a container: they are neither mine nor hostile.
        .replace('                addObjectToFindCache(register, C.FIND_MY_STRUCTURES,', "                if (ownable || !UNOWNED[object.type]) addObjectToFindCache(register, C.FIND_MY_STRUCTURES,")
        .replace('                addObjectToFindCache(register, C.FIND_HOSTILE_STRUCTURES,', "                if (ownable || !UNOWNED[object.type]) addObjectToFindCache(register, C.FIND_HOSTILE_STRUCTURES,")
        .replace(/register\._objects\[i\] = /g, 'made = register._OBJECTS[i] = ')
        .replace(/register\.(_objects|creeps|structures|spawns|sources|minerals|deposits|energy|constructionSites)\[i\]/g, 'made').replace(/_OBJECTS/g, '_objects');
    return s.slice(0, from) + loop + s.slice(to);
}

exports.patch = patch;
exports.snapshot = (ivm, file) => ivm.Isolate.createSnapshot([{ code: patch(fs.readFileSync(file, 'utf8')), filename: '<runtime>' }]);
