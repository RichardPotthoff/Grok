# trait-sync-poc (static)

Static proof of concept: anywidget-style trait sync between a front end and a **simulated** back end.
Open `index.html` through a web server (GitHub Pages is fine; `file://` will not work with ES modules/workers).
It lives at `cutter-es6/trait-sync-poc/` and imports the real `../es6/drawing-repl.js` and `../es6/gcode.js`.
All URLs are relative.

- Synced traits: `scripts` (`[{id,name,text}]`) and `active`.
- `app.js` front end (page). `worker.js` front-end G-code in a Web Worker. `model.js` small trait model (set / save_changes / change:*).
- `backend-worker.js` simulated back end in its own Web Worker: keeps its own copy of the traits, makes its own G-code with the same code, and keeps a *simulated* serial log.
- Messages (page <-> backend worker, via postMessage): `hello`, `state`, `update_state`, `backend_set`, `custom {cmd: send_to_printer | clear_serial | reset}`, `ack`, `log`, `backend_view`.
- `gcode-job.js` runs a script in `DrawingRepl` (captures `show`/`show3D`, prefers show3D) and then `gcodeLines()`; shared by both workers.
- Backend state is not persisted: reloading the page re-seeds the examples.
