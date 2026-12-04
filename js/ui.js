/**
 * Small UI kit: modal sheets (replace prompt/confirm/alert) and toasts with undo.
 */

const host = () => document.getElementById("app");

let sheetStack = 0;

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
export { escapeHtml };

/**
 * Show a modal bottom sheet.
 * @param {object} opts
 * @param {string} opts.title
 * @param {string|Node} [opts.body] HTML string or node
 * @param {{label:string, value:any, kind?:'primary'|'danger'|'ghost', submit?:boolean}[]} opts.actions
 * @param {any} [opts.dismissValue] value when closed via scrim / Esc / Back
 * @param {(root:HTMLElement)=>void} [opts.onOpen]
 * @param {(value:any, root:HTMLElement)=>any} [opts.collect] maps the chosen action value
 * @returns {Promise<any>}
 */
export function showSheet({
  title,
  body = "",
  actions = [{ label: "OK", value: true, kind: "primary" }],
  dismissValue = null,
  onOpen,
  collect,
  className = "",
}) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";

    const sheet = document.createElement("form");
    sheet.className = `modal-sheet ${className}`.trim();
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-modal", "true");
    const titleId = `sheet-title-${Date.now()}`;
    sheet.setAttribute("aria-labelledby", titleId);
    sheet.noValidate = true;

    sheet.innerHTML = `
      <div class="sheet-grip" aria-hidden="true"></div>
      <h2 class="modal-title" id="${titleId}">${escapeHtml(title)}</h2>
      <div class="modal-body"></div>
      <div class="modal-actions"></div>`;
    const bodyEl = sheet.querySelector(".modal-body");
    if (typeof body === "string") bodyEl.innerHTML = body;
    else if (body) bodyEl.appendChild(body);

    const actionsEl = sheet.querySelector(".modal-actions");
    actions.forEach((a) => {
      const b = document.createElement("button");
      b.type = a.submit ? "submit" : "button";
      b.className = `btn ${a.kind || ""}`.trim();
      b.textContent = a.label;
      if (a.autofocus) b.setAttribute("data-autofocus", "");
      b.addEventListener("click", (ev) => {
        if (a.submit) return; // handled by submit
        ev.preventDefault();
        finish(a.value);
      });
      if (a.submit) b.dataset.value = JSON.stringify(a.value ?? true);
      actionsEl.appendChild(b);
    });

    sheet.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const btn = actionsEl.querySelector('button[type="submit"]');
      finish(btn ? JSON.parse(btn.dataset.value) : true);
    });

    let done = false;
    function finish(value) {
      if (done) return;
      const result = collect ? collect(value, sheet) : value;
      if (result === undefined && collect) return; // validation failed
      done = true;
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("awas:back", onBack);
      sheetStack -= 1;
      scrim.remove();
      sheet.remove();
      if (prevFocus && typeof prevFocus.focus === "function") {
        try { prevFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
      resolve(result);
    }

    function onKey(ev) {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        finish(dismissValue);
      } else if (ev.key === "Tab") {
        // Focus trap
        const f = [...sheet.querySelectorAll("button, input, select, textarea, [tabindex]:not([tabindex='-1'])")]
          .filter((n) => !n.disabled && n.offsetParent !== null);
        if (!f.length) return;
        const first = f[0];
        const last = f[f.length - 1];
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    }
    function onBack(ev) {
      ev.preventDefault();
      finish(dismissValue);
    }

    scrim.addEventListener("click", () => finish(dismissValue));
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("awas:back", onBack);
    sheetStack += 1;

    host().appendChild(scrim);
    host().appendChild(sheet);
    onOpen?.(sheet);
    const focusTarget =
      sheet.querySelector("[autofocus], [data-autofocus]") ||
      sheet.querySelector("input, select, textarea") ||
      actionsEl.querySelector(".primary, .danger") ||
      actionsEl.querySelector("button");
    setTimeout(() => focusTarget?.focus(), 30);
  });
}

export function isSheetOpen() {
  return sheetStack > 0;
}

export function confirmSheet({ title, message, okLabel = "OK", danger = false }) {
  return showSheet({
    title,
    body: `<p class="modal-text">${escapeHtml(message)}</p>`,
    actions: [
      // Destructive: default focus on Cancel so Enter/Space can't wipe data by accident
      { label: "Cancel", value: false, kind: "ghost", autofocus: danger },
      { label: okLabel, value: true, kind: danger ? "danger" : "primary" },
    ],
    dismissValue: false,
  });
}

export function infoSheet({ title, html, okLabel = "OK", extra = [] }) {
  return showSheet({
    title,
    body: html,
    actions: [...extra, { label: okLabel, value: true, kind: "primary" }],
    dismissValue: false,
  });
}

/* ---------- Toasts ---------- */

let toastTimer = null;

/**
 * @param {string} message
 * @param {{actionLabel?:string, onAction?:()=>void, duration?:number}} [opts]
 */
export function toast(message, { actionLabel, onAction, duration = 5000 } = {}) {
  let region = document.getElementById("toastRegion");
  if (!region) {
    region = document.createElement("div");
    region.id = "toastRegion";
    region.className = "toast-region";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    host().appendChild(region);
  }
  region.innerHTML = "";
  clearTimeout(toastTimer);

  const t = document.createElement("div");
  t.className = "toast";
  const span = document.createElement("span");
  span.textContent = message;
  t.appendChild(span);
  if (actionLabel && onAction) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "toast-action";
    b.textContent = actionLabel;
    b.addEventListener("click", () => {
      clearTimeout(toastTimer);
      t.remove();
      onAction();
    });
    t.appendChild(b);
  }
  region.appendChild(t);
  toastTimer = setTimeout(() => t.remove(), duration);
}
