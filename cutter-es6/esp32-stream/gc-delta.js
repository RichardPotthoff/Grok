/*
 * The -i instrumentation dump resets "XS Garbage Collection Count" every second
 * (modInstrumentMachineReset). A simple end-minus-start snapshot can then go
 * negative (Richard's v75 log: gen no-wifi "gc": -5). Sample often (the 10 ms
 * heartbeat) and accumulate; a drop is a reset, and `reading` is GCs since then.
 */
export function newGcState() {
  return { last: -1, total: 0 };
}
export function accumulateGc(state, reading) {
  if (reading < 0) return state.total;
  if (state.last < 0) { state.last = reading; return state.total; }
  if (reading >= state.last) state.total += reading - state.last;
  else state.total += reading;
  state.last = reading;
  return state.total;
}
