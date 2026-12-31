/* Offline cache for the ESM cutter. Relative URLs so this works
   on GitHub Pages (/Grok/cutter-es6/) and on the Grok preview.
   Bump VERSION whenever app sources change so waiting clients can update. */
const VERSION = "cutter-offline-v118p-20261231";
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
  "./es6/klipper-proto.js",
  "./es6/klipper-mcu-sim.js",
  "./es6/klipper-host.js",
  "./es6/klipper-thermal.js",
  "./es6/klipper-twin.js",
  "./es6/klipper-driver.js",
  "./es6/drawing-repl.js",
  "./es6/drawing-ui.js",
  "./es6/gallery.js",
  "./es6/shp-font.js",
  "./es6/icon-examples.js",
  "./es6/site.js",
  "./es6/polar-spoke-mesh.js",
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

self.addEventListener("fetch", (event) => {
  // v108p: the bundled app is only on GitHub Pages after the manual build; never answer it from this cache
  if (new URL(event.request.url).pathname.endsWith("/index_drawing_anyui.html")) return;
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  const live =
    event.request.mode === "navigate" ||
    path.endsWith(".html") ||
    path.endsWith(".js") ||
    path.endsWith(".json") ||
    path.endsWith(".css") ||
    path.endsWith("/sw.js");

  event.respondWith(
    (async () => {
      const cache = await caches.open(VERSION);
      if (live) {
        try {
          const res = await fetch(event.request, { cache: "no-cache" });
          if (res.ok) cache.put(event.request, res.clone());
          return res;
        } catch (_) {
          return (
            (await caches.match(event.request, { ignoreSearch: true })) ||
            (await caches.match("./standalone.html")) ||
            Response.error()
          );
        }
      }
      const cached = await caches.match(event.request, { ignoreSearch: true });
      if (cached) {
        fetch(event.request)
          .then((res) => {
            if (res.ok) cache.put(event.request, res);
          })
          .catch(() => {});
        return cached;
      }
      try {
        const res = await fetch(event.request);
        if (res.ok) cache.put(event.request, res.clone());
        return res;
      } catch (_) {
        return Response.error();
      }
    })(),
  );
});
