# Faster ticks

`preload.js` makes a private server run its ticks faster without changing what happens in the game. It patches the server's
packages in memory as they load, so no file in `node_modules` (or the Steam folder) is edited.

## Use

Either way, for every server process:

- **As a mod**, first in the world's `mods.json`. This also works with the server that comes with the Steam client:
  `{ "mods": ["C:/path/to/screeps-private-server/fast/preload.js", ...] }`
- **With this package**, nothing to do: `bin/screeps.js` loads it.

`ENGINE_FAST` picks the parts: a list, `all` or `none`. The default is `nodelay,unique,rooms,firsttick`.

| Part | What was slow |
|---|---|
| `nodelay` | Nagle's algorithm with delayed acknowledgements held many of the small messages to the storage process back for about 40 ms. Seen on Linux. |
| `unique` | Storage rebuilt the whole `_id` index on every request. |
| `rooms` | Storage sorted the whole object table again for nearly every request. |
| `nohistory` | Room history and the map view are written every tick for the game client. **Off by default:** the client's replay and map need them. |
| `firsttick` | Not a speedup but a fix. When the runner process starts, and the launcher restarts it every hour, all players but the first lose that tick with `"undefined" is not valid JSON`, as they do not wait for the list of open rooms. Now they wait. |
| `single` | The whole server in one process, for tests with `screeps-server-mockup`. Part of `all`; a standalone server is not affected. See below. |

## One process (`single`)

A test world normally runs in six or seven processes that send each other the world as JSON, several times a tick. With `single`
(`single.js`, `runtime.js`) one process does it all, and does less:

- Storage is called directly. A room is read, played and written in one go, and what did not change is not copied again.
- The player's isolate keeps the world and is only told what changed. Game objects a script seldom looks at (roads, walls,
  ramparts, extensions, containers) are made when it does.
- Start Node with the V8 settings of `flags.js`: `node $(node fast/flags.js) --require .../fast/preload.js test.js`. Without them half of the
  CPU goes to recompiling and garbage collection.

Because a run is now one busy thread, run as many at once as the machine has threads.

To know about it:

- Only the first server of a process gets this. A second one runs in processes of its own, as before.
- A script's own CPU reading is lower than on a stock server, as the engine's part of it got cheaper. Compare CPU only between
  runs on the same version of this server.
- `store.getFreeCapacity` and its three siblings are no longer own properties of each `store`.
- `ENGINE_CHECK=1` makes it compare everything it kept with storage, every tick, and stop at a difference.
- It patches the engine's source as it loads and refuses to start when a passage is not as expected, for instance after an upgrade.

## Measured (2026-12-19, Ryzen 7 7800X3D)

One player with 10 rooms and 237 creeps, 69 rooms loaded, `screeps-server-mockup` with `@screeps/engine` 4.3.2 on Linux (WSL), all parts on:

| | ms per tick |
|---|---|
| stock, 1 processor | about 2,400 |
| stock, 5 processors | 783 |
| fast, 4 processors | 108 |

With `single` (2026-12-24, same world with a newer bot, many runs at once, ticks an hour of the whole machine):

@@TABLE@@

Four bots on the Steam server (Windows), from the same saved world, the default parts:

| | ticks per second |
|---|---|
| stock | 6.3 |
| fast | 12.2 |

## Does the game stay the same?

`node headless/check.js` plays a small world without chance on the stock server, the fast one and the one-process one, and
compares every object, event log and Memory after every tick. Run it after any change here, and after upgrading a package.

`ENGINE_FIXED=1` (`headless/fixed.js`) takes chance out. `ENGINE_SEED=<n>` with it gives a different course of chance for each
`n`, and `ENGINE_CPU=real` leaves the script's CPU reading alone.

## What it assumes

- The built-in LokiJS storage. With another storage mod (MongoDB and Redis) `unique` and `rooms` do nothing.
- The package versions `@screeps/storage` 5.1.4, `driver` 5.3.0, `lokijs` 1.5.12. Check again after an upgrade.
