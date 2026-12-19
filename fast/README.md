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

## Measured (2026-12-19, Ryzen 7 7800X3D)

One player with 10 rooms and 237 creeps, 69 rooms loaded, `screeps-server-mockup` with `@screeps/engine` 4.3.2 on Linux (WSL), all parts on:

| | ms per tick |
|---|---|
| stock, 1 processor | about 2,400 |
| stock, 5 processors | 783 |
| fast, 4 processors | 108 |

About 80 of the 108 is the phase that runs the player's own script.

Four bots on the Steam server (Windows), from the same saved world, the default parts:

| | ticks per second |
|---|---|
| stock | 6.3 |
| fast | 12.2 |

## Does the game stay the same?

`node headless/check.js` plays a small world without chance on the stock and the fast server and compares every object, event
log and Memory after every tick. Run it after any change here, and after upgrading a package.

## What it assumes

- The built-in LokiJS storage. With another storage mod (MongoDB and Redis) `unique` and `rooms` do nothing.
- The package versions `@screeps/storage` 5.1.4, `driver` 5.3.0, `lokijs` 1.5.9. Check again after an upgrade.
