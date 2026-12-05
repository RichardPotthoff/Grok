// On the device there is nothing to exit to; the host build maps "platform-exit" to host/exit-lin.js.
export default function platformExit(code) { trace(`(exit ${code} ignored on the device)\n`); }
