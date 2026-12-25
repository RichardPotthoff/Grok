/* Offline cache for the ESM cutter. Relative URLs so this works
   on GitHub Pages (/Grok/cutter-es6/) and on the Grok preview.
   Bump VERSION whenever app sources change so waiting clients can update. */
const VERSION = "cutter-offline-v111-20261225";
const PRECACHE = [
  "./standalone.html",
  "./drawing.html",
  "./drawing_anyui.html",
  "./drawing_anyui_main.js",
  "./drawing_anyui.css",
  "./manifest.json",
  "./icon-180.png",
  "./favicon.svg",
  "./index.html",
  "./es6/turtle-graphics.js",
  "./es6/geometry.js",
  "./es6/m4.js",
  "./es6/cookiecutters.js",
  "./es6/path-utils.js",
  "./es6/close-path.js",
  "./es6/biarc.js",
  "./es6/curve-editor.js",
  "./es6/drawing-doc.js",
  "./es6/tool-icons.js",
  "./es6/path-xform.js",
  "./es6/turtle-cmd.js",
  "./es6/blocks.js",
  "./es6/brickwork.js",
  "./es6/gcode.js",
  "./es6/preview3d.js",
  "./es6/lod-mesh.js",
  "./es6/printer-sim.js",
  "./es6/drawing-repl.js",
  "./es6/drawing-ui.js",
  "./es6/gallery.js",
  "./es6/shp-font.js",
  "./es6/icon-examples.js",
  "./es6/site.js",
  "./es6/drawing-ui-cls.js",
  "./es6/ZipEngine.js",
  "./es6/clipboard.js",
  "./es6/device-client.js",
  "./es6/sync-schema.js",
  "./anyui/collapsible.js",
  "./anyui/collapsible-cls.js",
  "./anyui/collapsible.css",
  "./anyui/tree.js",
  "./anyui/tree-cls.js",
  "./anyui/tree.css",
  "./anyui/dropdown.js",
  "./anyui/dropdown-cls.js",
  "./anyui/float-slider.js",
  "./anyui/float-slider-cls.js",
  "./anyui/float-slider.css",
  "./anyui/int-slider.js",
  "./anyui/int-slider-cls.js",
  "./anyui/int-slider.css",
  "./anyui/checkbox.js",
  "./anyui/checkbox-cls.js",
  "./anyui/checkbox.css",
  "./es6/plate-snippet.js",
  "./es6/webgl-cutter.js",
  "./es6/curve-editor-widget.js",
  "./es6/webgl-cutter-widget.js",
  "./es6/download-kit.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      await Promise.all(
        PRECACHE.map(async (url) => {
          try {
            const res = await fetch(url, { cache: "no-cache" });
            if (res.ok) await cache.put(url, res);
          } catch (_) {
            /* optional file */
          }
        }),
      );
      await self.skipWaiting(); // v104: activate at once (no force-close of the PWA); activate claims the open pages
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "skipWaiting" || event.data?.type === "skipWaiting") self.skipWaiting();
});
