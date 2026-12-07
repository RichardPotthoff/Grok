/**
 * Clipboard helpers that work in non-secure contexts (v91).
 *
 * `navigator.clipboard` exists only in secure contexts (https, localhost, file:// in some browsers). The bundled
 * app served by the ESP32 runs on plain http://10.0.0.x/app/, so there:
 *   copyText:  hidden <textarea> + document.execCommand("copy") (needs a user gesture, which a button tap is)
 *   pasteText: a visible dialog with a <textarea> the user pastes into (long-press > Paste on iPad), then OK
 * With a secure context both use navigator.clipboard first and fall back on any failure (iOS Safari refuses
 * readText() without a fresh gesture and shows its own "Paste" bubble).
 *
 * `env` is injectable for tests (default: the page's window).
 */

/** @returns {Promise<"clipboard"|"execCommand"|"">} how the text was copied; "" if it could not be */
export async function copyText(text, env = globalThis) {
  const nav = env.navigator;
  if (env.isSecureContext !== false && nav && nav.clipboard && nav.clipboard.writeText) {
    try {
      await nav.clipboard.writeText(text);
      return "clipboard";
    } catch {
      /* permission / focus / gesture problem: try the textarea */
    }
  }
  return execCommandCopy(text, env) ? "execCommand" : "";
}

function execCommandCopy(text, env) {
  const doc = env.document;
  if (!doc || !doc.body || !doc.execCommand) return false;
  const ta = doc.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px";
  doc.body.append(ta);
  let ok = false;
  try {
    ta.focus({ preventScroll: true });
    ta.select();
    ta.setSelectionRange(0, text.length); // iOS Safari: select() alone does not select a readonly textarea
    ok = !!doc.execCommand("copy");
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

/**
 * @returns {Promise<string|null>} the clipboard text; null if the user cancelled (or there is no document)
 */
export async function pasteText(env = globalThis, title = "Paste") {
  const nav = env.navigator;
  if (env.isSecureContext !== false && nav && nav.clipboard && nav.clipboard.readText) {
    try {
      const t = await nav.clipboard.readText();
      if (typeof t === "string") return t;
    } catch {
      /* denied: ask the user to paste into a box */
    }
  }
  return pasteDialog(env, title);
}

function pasteDialog(env, title) {
  const doc = env.document;
  if (!doc || !doc.body) return Promise.resolve(null);
  return new Promise((resolve) => {
    const overlay = doc.createElement("div");
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:12px";
    const card = doc.createElement("form");
    card.style.cssText =
      "background:#f7f3ea;color:#222;border-radius:8px;padding:12px;width:min(560px,100%);display:flex;flex-direction:column;gap:8px;font:15px -apple-system,system-ui,sans-serif;box-shadow:0 4px 24px rgba(0,0,0,.4)";
    const head = doc.createElement("div");
    head.textContent = title + " — long-press the box and choose Paste, then OK";
    const ta = doc.createElement("textarea");
    ta.rows = 10;
    ta.spellcheck = false;
    ta.setAttribute("autocapitalize", "off");
    ta.setAttribute("autocorrect", "off");
    ta.style.cssText = "width:100%;box-sizing:border-box;font:16px ui-monospace,Menlo,monospace;min-height:40vh";
    const row = doc.createElement("div");
    row.style.cssText = "display:flex;gap:8px;justify-content:flex-end";
    const cancel = doc.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    const ok = doc.createElement("button");
    ok.type = "submit";
    ok.textContent = "OK";
    row.append(cancel, ok);
    card.append(head, ta, row);
    overlay.append(card);
    doc.body.append(overlay);
    const close = (value) => {
      overlay.remove();
      resolve(value);
    };
    cancel.onclick = () => close(null);
    card.onsubmit = (e) => {
      e.preventDefault();
      close(ta.value);
    };
    ta.focus();
  });
}
