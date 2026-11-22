// Small UI toolkit: element helper, data table, autocomplete, dialogs, menus.

export { pyFixed, fmtInt, fmtComma } from "/shared/pyformat.js";

/** Tiny hyperscript: h("div.card", { onclick }, child, "text"). */
export function h(spec, attrs, ...children) {
  const [tagPart, ...classes] = spec.split(".");
  const el = document.createElement(tagPart || "div");
  if (classes.length) el.className = classes.join(" ");

  if (attrs && (typeof attrs !== "object" || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }

  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "class") {
      el.className += (el.className ? " " : "") + value;
    } else if (key === "value" || key === "checked" || key === "disabled" || key === "hidden") {
      el[key] = value;
    } else if (key === "style" && typeof value === "string") {
      // CSSOM assignment is allowed by the CSP; a style="" attribute is not.
      el.style.cssText = value;
    } else if (key === "dataset") {
      Object.assign(el.dataset, value);
    } else {
      el.setAttribute(key, value === true ? "" : value);
    }
  }

  const append = (child) => {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) child.forEach(append);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  };
  children.forEach(append);
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

let uid = 0;
export const nextId = (prefix = "id") => `${prefix}-${++uid}`;

/** Label + control wrapper. */
export function field(label, control, extraClass = "") {
  const id = control.id || nextId("f");
  if (!control.id && "id" in control) control.id = id;
  return h(`div.field${extraClass ? "." + extraClass : ""}`, h("label", { for: id }, label), control);
}

export function select(options, value, attrs = {}) {
  const el = h("select", attrs);
  setOptions(el, options, value);
  return el;
}

/** options: array of strings or {value,label}. Keeps `value` when still valid. */
export function setOptions(el, options, value = el.value) {
  const list = options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  el.replaceChildren(...list.map((o) => h("option", { value: o.value }, o.label)));
  if (list.some((o) => o.value === value)) el.value = value;
  else if (list.length) el.value = list[0].value;
}

export function debounce(fn, ms = 180) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

// ---------------------------------------------------------------------------
// Data table
// ---------------------------------------------------------------------------

/**
 * columns: [{ key, label, align: "left"|"num"|"ctr", sortable, render(row, index) }]
 * options: { onSort(key), sortKey, sortDir, onRowDblClick(row, index), onContextMenu(row, index, event),
 *            empty: "text" }
 */
export function DataTable(columns, options = {}) {
  const wrap = h("div.table-wrap");
  const table = h("table.data");
  const thead = h("thead");
  const tbody = h("tbody");
  table.append(thead, tbody);
  wrap.append(table);

  let rows = [];
  let selected = -1;
  const state = { sortKey: options.sortKey ?? null, sortDir: options.sortDir ?? "asc" };

  const alignClass = (col) => (col.align === "num" ? "num" : col.align === "ctr" ? "ctr" : "");

  function renderHead() {
    const tr = h("tr");
    for (const col of columns) {
      const th = h(`th${col.sortable ? ".sortable" : ""}`, { class: alignClass(col) }, col.label);
      if (col.sortable && state.sortKey === col.key) {
        th.append(h("span.arrow", state.sortDir === "asc" ? "▲" : "▼"));
      }
      if (col.sortable && options.onSort) th.addEventListener("click", () => options.onSort(col.key));
      tr.append(th);
    }
    clear(thead).append(tr);
  }

  function select(index) {
    selected = index;
    for (const tr of tbody.children) tr.classList.toggle("selected", Number(tr.dataset.i) === index);
  }

  function renderBody() {
    clear(tbody);
    if (rows.length === 0) {
      tbody.append(
        h("tr", h("td", { colspan: columns.length }, h("div.empty", options.empty || "No data."))),
      );
      return;
    }
    const frag = document.createDocumentFragment();
    rows.forEach((row, index) => {
      const tr = h("tr.clickable", { dataset: { i: index } });
      for (const col of columns) {
        const value = col.render ? col.render(row, index) : row[col.key];
        const td = h("td", { class: alignClass(col) }, value ?? "");
        if (typeof value === "string" || typeof value === "number") td.title = String(value);
        tr.append(td);
      }
      frag.append(tr);
    });
    tbody.append(frag);
  }

  tbody.addEventListener("click", (event) => {
    const tr = event.target.closest("tr[data-i]");
    if (tr) select(Number(tr.dataset.i));
  });
  tbody.addEventListener("dblclick", (event) => {
    const tr = event.target.closest("tr[data-i]");
    if (!tr) return;
    const i = Number(tr.dataset.i);
    select(i);
    options.onRowDblClick?.(rows[i], i);
  });
  tbody.addEventListener("contextmenu", (event) => {
    const tr = event.target.closest("tr[data-i]");
    if (!tr) return;
    event.preventDefault();
    const i = Number(tr.dataset.i);
    select(i);
    options.onContextMenu?.(rows[i], i, event);
  });

  renderHead();
  renderBody();

  return {
    el: wrap,
    setRows(next) {
      rows = next;
      selected = -1;
      renderBody();
    },
    setSort(key, dir) {
      state.sortKey = key;
      state.sortDir = dir;
      renderHead();
    },
    getRows: () => rows,
    getSelected: () => (selected >= 0 ? rows[selected] : null),
    getSelectedIndex: () => selected,
    setEmpty(text) {
      options.empty = text;
      if (rows.length === 0) renderBody();
    },
  };
}

// ---------------------------------------------------------------------------
// Autocomplete
// ---------------------------------------------------------------------------

/**
 * fetch(query) -> Promise<string[]>. Pass `minChars` (default 2). `onPick(value)` fires
 * when a suggestion is chosen. Stale responses are ignored.
 */
export function Autocomplete({ placeholder = "", fetch, minChars = 2, onPick, onInput, id } = {}) {
  const input = h("input", { type: "text", placeholder, autocomplete: "off", spellcheck: "false", id });
  const list = h("ul.ac-list", { hidden: true, role: "listbox" });
  const root = h("div.ac", input, list);
  let items = [];
  let active = -1;
  let ticket = 0;

  const close = () => {
    list.hidden = true;
    active = -1;
  };

  const paint = () => {
    for (const [i, li] of [...list.children].entries()) li.classList.toggle("active", i === active);
    list.children[active]?.scrollIntoView({ block: "nearest" });
  };

  const pick = (value) => {
    const typed = input.value;
    input.value = value;
    close();
    onPick?.(value, typed);
  };

  const open = (values) => {
    items = values;
    active = -1;
    if (values.length === 0) return close();
    clear(list).append(
      ...values.map((value) =>
        h("li", { role: "option", onmousedown: (event) => {
          event.preventDefault();
          pick(value);
        } }, value),
      ),
    );
    list.hidden = false;
  };

  const query = debounce(async () => {
    const text = input.value.trim();
    if (text.length < minChars) return close();
    const mine = ++ticket;
    try {
      const values = await fetch(text);
      if (mine === ticket && document.activeElement === input) open(values || []);
    } catch {
      if (mine === ticket) close();
    }
  });

  input.addEventListener("input", () => {
    onInput?.(input.value);
    query();
  });
  input.addEventListener("focus", () => {
    if (input.value.trim().length >= minChars) query();
  });
  input.addEventListener("blur", () => {
    ticket += 1;
    close();
  });
  input.addEventListener("keydown", (event) => {
    if (list.hidden) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      active = Math.min(items.length - 1, active + 1);
      paint();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      active = Math.max(0, active - 1);
      paint();
    } else if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      event.stopPropagation();
      pick(items[active]);
    } else if (event.key === "Escape") {
      close();
    }
  });

  return {
    el: root,
    input,
    get value() {
      return input.value;
    },
    set value(v) {
      input.value = v;
    },
    focus: () => input.focus(),
    setFetch(next) {
      fetch = next;
    },
  };
}

// ---------------------------------------------------------------------------
// Dialogs, toasts, context menu
// ---------------------------------------------------------------------------

const dialogEl = () => document.getElementById("dialog");

function openDialog(kind, build) {
  return new Promise((resolve) => {
    const dialog = dialogEl();
    dialog.className = `dialog ${kind || ""}`;
    const finish = (result) => {
      dialog.close();
      resolve(result);
    };
    clear(dialog).append(build(finish));
    dialog.addEventListener("close", () => resolve(undefined), { once: true });
    dialog.showModal();
  });
}

export function alertDialog(title, message, kind = "") {
  return openDialog(kind, (done) =>
    h(
      "form",
      { method: "dialog", onsubmit: (e) => { e.preventDefault(); done(true); } },
      h("h3", title),
      h("p.message", message),
      h("div.actions", h("button.primary", { type: "submit", autofocus: true }, "OK")),
    ),
  );
}

export const errorDialog = (title, message) => alertDialog(title, message, "error");
export const warningDialog = (title, message) => alertDialog(title, message, "warning");

export function confirmDialog(title, message, okLabel = "OK") {
  return openDialog("", (done) =>
    h(
      "form",
      { method: "dialog", onsubmit: (e) => { e.preventDefault(); done(true); } },
      h("h3", title),
      h("p.message", message),
      h(
        "div.actions",
        h("button", { type: "button", onclick: () => done(false) }, "Cancel"),
        h("button.primary", { type: "submit", autofocus: true }, okLabel),
      ),
    ),
  ).then(Boolean);
}

/** body: Node(s) shown above the actions; collect() -> value or throws Error to keep it open. */
export function formDialog(title, body, collect, okLabel = "Save") {
  return openDialog("", (done) => {
    const error = h("p.message", { hidden: true, style: "color: var(--bad)" });
    const form = h(
      "form",
      {
        method: "dialog",
        onsubmit: (event) => {
          event.preventDefault();
          try {
            done(collect());
          } catch (err) {
            error.textContent = err.message;
            error.hidden = false;
          }
        },
      },
      h("h3", title),
      body,
      error,
      h(
        "div.actions",
        h("button", { type: "button", onclick: () => done(null) }, "Cancel"),
        h("button.primary", { type: "submit" }, okLabel),
      ),
    );
    return form;
  });
}

export function toast(message, ms = 2600) {
  const el = h("div.toast", message);
  document.getElementById("toasts").append(el);
  setTimeout(() => el.remove(), ms);
}

export function contextMenu(event, entries) {
  const menu = document.getElementById("menu");
  clear(menu).append(
    ...entries.map(({ label, action }) =>
      h("button", { type: "button", onclick: () => { hideMenu(); action(); } }, label),
    ),
  );
  menu.hidden = false;
  const { innerWidth, innerHeight } = window;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(event.clientX, innerWidth - rect.width - 8)}px`;
  menu.style.top = `${Math.min(event.clientY, innerHeight - rect.height - 8)}px`;
}

export function hideMenu() {
  document.getElementById("menu").hidden = true;
}

document.addEventListener("click", hideMenu);
window.addEventListener("blur", hideMenu);
document.addEventListener("keydown", (e) => e.key === "Escape" && hideMenu());

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

/** Parse an optional number field; "" -> null; invalid -> throws a readable Error. */
export function optionalNumber(text, label) {
  const clean = String(text ?? "").trim();
  if (!clean) return null;
  const value = Number(clean.replace(/,/g, ""));
  if (!Number.isFinite(value)) throw new Error(`${label} must be a number.`);
  return value;
}

/** Coloured rarity label ("Uncommon", "Mythic"...). */
export function rarityBadge(name) {
  const text = String(name ?? "").trim();
  if (!text) return "-";
  return h(`span.rarity.rar-${text.toLowerCase().replace(/[^a-z]/g, "")}`, text);
}

export function progressBar() {
  return h("div.progress", { hidden: true });
}

/** Run `fn` while `button` is disabled. */
export async function withBusy(button, fn) {
  button.disabled = true;
  try {
    return await fn();
  } finally {
    button.disabled = false;
  }
}
