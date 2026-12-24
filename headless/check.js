// Does the fast server play the same game as the stock one? node check.js [ticks=150]
// The stock server here has the one bug fix of ../fast/preload.js (firsttick): without it, players lose a tick at random.
// The same small world, with chance taken out (fixed.js), on the stock server with one processor (the reference), the stock
// server with three, the fast one with three, and the fast one in a single process, checking itself (ENGINE_CHECK). Every object, event log and Memory is compared after every tick. A last run
// breaks the order of a room's objects on purpose: the check has to notice.
const cp = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const ticks = Number(process.argv[2] || 150), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screeps-check-'));
const RUNS = [['stock, 1 processor', 'firsttick', 1, ''], ['stock, 3 processors', 'firsttick', 3, ''], ['fast, 3 processors', 'nodelay,unique,rooms,nohistory,firsttick', 3, ''], ['fast, one process', 'all', 3, ''], ['broken on purpose', 'all', 3, '1']];
let ok = true, reference = null;
for (const [name, fast, processors, broken] of RUNS) {
    const file = path.join(dir, name.replace(/\W+/g, '-') + '.json');
    const r = cp.spawnSync(process.execPath, ['--require', path.join(__dirname, '..', 'fast', 'preload.js'), '--require', path.join(__dirname, 'fixed.js'), path.join(__dirname, 'run.js')], { encoding: 'utf8',
        env: Object.assign({}, process.env, { NODE_OPTIONS: '', ENGINE_FIXED: '1', ENGINE_CHECK: '1', ENGINE_FAST: fast, ENGINE_BREAK: broken, CHECK_TICKS: String(ticks), CHECK_PROCESSORS: String(processors), CHECK_STATE: file }) });
    if (!fs.existsSync(file)) { console.log(`${name}: did not finish\n${(r.stdout + r.stderr).slice(-1500)}`); ok = false; continue; }
    const run = JSON.parse(fs.readFileSync(file, 'utf8'));
    let note = `${run.states[run.states.length - 1].creeps} creeps at the end`;
    if (!reference) reference = run;
    else {
        const at = run.states.findIndex((s, i) => JSON.stringify(s) !== JSON.stringify(reference.states[i]));
        if ((at >= 0) !== !!broken) ok = false;
        note = at < 0 ? `same as the reference in all ${ticks} ticks` : `differs from tick ${at + 1}${broken ? ', as it should' : ''}`;
    }
    console.log(`${name}: ${run.ms.toFixed(0)} ms/tick, ${note}`);
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(ok ? 'OK' : 'FAILED');
process.exitCode = ok ? 0 : 1;
