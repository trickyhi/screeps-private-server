// How to start Node for a process that holds a whole test server (single.js), e.g. node $(node fast/flags.js) ...
// V8 is tuned for one busy program with the machine to itself; here many runs share it. Without these, half of the CPU goes to
// helper threads: a full garbage collection every few ticks, which also throws away the compiled code of the player's short-lived
// functions, and then compiling that code again, 20 functions a tick.
module.exports = [
    '--single-threaded-gc',
    '--max-semi-space-size=32', '--min-semi-space-size=16',   // room for what one tick leaves behind
    '--heap-growing-percent=400',                             // collect the old objects rarely
    '--invocation-count-for-turbofan=60000',                  // compile only what stays busy
];
if (require.main === module) console.log(module.exports.join(' '));
