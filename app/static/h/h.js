// Design H "Reader": saved searches on the left, results in the middle, the tender on the right, like a mail client.
// "New" = the portals added it (scraped_at) after you last opened that search. All state stays in localStorage.
const KEYS = ["q", "status", "state", "category", "min_value", "max_value", "org", "published_from", "published_to", "sort", "source", "exact"];
const STARTERS = [
  { name: "Open, closing soonest", qs: "sort=closing&status=open" },
  { name: "Latest added", qs: "sort=updated" },
  { name: "Open works over ₹1 crore", qs: "category=Works&min_value=10000000&status=open" },
  { name: "Awarded, biggest first", qs: "sort=awarded&status=awarded" },
];
const PAGE = 40;
const wide = matchMedia("(min-width: 1024px)");

let meta = null, params = new URLSearchParams(), key = "", rows = [], total = 0, page = 1, sel = -1, since = null, openKey = "";
const seen = new Map();  // search -> last visit before this session, so a search keeps its new marks while you work in it

const store = (() => {
  let s;
  try { s = JSON.parse(localStorage.getItem("op-h")) || {}; } catch { s = {}; }
  s.saved ??= STARTERS.map((x) => ({ ...x })); s.visits ??= {}; s.read ??= [];
  return s;
})();
let read = new Set(store.read);
function persist() {
  store.read = [...read].slice(-3000);  // shortcut: keeps the last 3000 opened tenders, enough for daily use
  try { localStorage.setItem("op-h", JSON.stringify(store)); } catch { /* private mode: works for this visit only */ }
}

// One canonical string per search, so "status=open&sort=closing" and "sort=closing&status=open" are the same search.
function canon(p) {
  const out = new URLSearchParams();
  for (const [k, v] of [...new URLSearchParams(p)].filter(([k, v]) => KEYS.includes(k) && v !== "").sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]))) out.append(k, v);
  return out.toString();
}
const tkey = (t) => `${t.source}/${t.tender_id}`;
const isNew = (t) => !since || new Date(t.scraped_at) > new Date(since);
const unread = (t) => isNew(t) && !read.has(tkey(t));
const stateOf = (src) => meta?.sources.find((s) => s.source === src);

function describe(p) {
  const parts = [];
  if (p.get("q")) parts.push(`“${p.get("q")}”`);
  const st = { open: "Open", awarded: "Awarded", closed: "Closed", cancelled: "Cancelled" }[p.get("status")];
  if (st) parts.push(st);
  parts.push(...p.getAll("state"), ...p.getAll("category"));
  if (p.get("min_value")) parts.push(`over ${rupees(+p.get("min_value"))}`);
  if (p.get("org")) parts.push(`buyer “${p.get("org")}”`);
  const so = { closing: "closing soonest", updated: "latest added", value: "highest estimate", awarded: "biggest award" }[p.get("sort")];
  if (!parts.length) return so ? `All tenders, ${so}` : "All tenders";
  return parts.join(", ") + (so ? `, ${so}` : "");
}

// ---- left pane: saved searches with new counts
function rail() {
  $("#saved").innerHTML = store.saved.map((s, i) => `<li${s.qs === key ? ' class="on"' : ""}>
    <a href="?${esc(s.qs)}" data-qs="${esc(s.qs)}"${s.qs === key ? ' aria-current="page"' : ""}><span class="sn">${esc(s.name)}</span><span class="cnt" data-c="${i}"></span></a>
    <button type="button" class="rm" data-rm="${i}" aria-label="Remove the search ${esc(s.name)}">
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 5.5l9 9M14.5 5.5l-9 9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></li>`).join("")
    || `<li class="none">No saved searches. Search, then select “Save this search”.</li>`;
  $("#save").hidden = store.saved.some((s) => s.qs === key);
  store.saved.forEach(async (s, i) => {
    const v = s.qs === key ? since : store.visits[s.qs];  // never opened: every match counts as new
    const p = new URLSearchParams(s.qs); p.set("size", 1);
    if (v) p.set("since", v);
    try {
      const d = await OP.search(p), el = $(`[data-c="${i}"]`);
      if (el && d.total) { el.textContent = d.total.toLocaleString("en-IN") + (d.capped ? "+" : ""); el.insertAdjacentHTML("beforeend", `<span class="sr"> new</span>`); }
    } catch { /* a count is extra: the link still works */ }
  });
}

// ---- middle pane: the result list
function when(t) {
  const sort = params.get("sort");
  if (sort === "updated") return ago(t.scraped_at);
  if (sort === "closing") return fmtDate(t.closing);
  return fmtDate(t.published);
}
function state(t) {
  const d = daysLeft(t);
  if (d != null) return `<span class="st open">${d === 0 ? "Closes today" : d === 1 ? "1 day left" : `${d} days left`}</span>`;
  if (t.stage === "Cancelled") return `<span class="st">Cancelled</span>`;
  if (t.winner || t.award_value != null) return `<span class="st won">Awarded</span>`;
  return `<span class="st">Closed</span>`;
}
function item(t, i) {
  const u = unread(t), money = t.award_value != null ? `Award ${rupees(t.award_value)}` : rupees(t.estimate);
  return `<li><a class="it${u ? " un" : ""}" href="#t=${encodeURIComponent(tkey(t))}" data-i="${i}" tabindex="${i === Math.max(sel, 0) ? 0 : -1}"${i === sel ? ' aria-current="true"' : ""}>
    <span class="dot" aria-hidden="true"></span>${u ? '<span class="sr">New. </span>' : ""}
    <span class="ti">${esc(t.title || "Untitled tender")}</span>
    <span class="wh">${esc(when(t))}</span>
    <span class="by">${esc(t.org || t.dept || "")}</span>
    <span class="meta">${state(t)}${money ? `<span class="mn">${money}</span>` : ""}<span class="pl">${esc(stateOf(t.source)?.state || "")}</span></span></a></li>`;
}
const skel = () => Array.from({ length: 8 }, () => `<li class="sk" aria-hidden="true"><span></span><span></span><span></span></li>`).join("");

async function run() {
  params = new URLSearchParams(canon(location.search)); key = params.toString();
  if (!seen.has(key)) { seen.set(key, store.visits[key] || null); store.visits[key] = new Date().toISOString(); persist(); }
  since = seen.get(key);
  // form controls follow the URL
  const f = $("#find");
  for (const el of f.elements) if (el.name) el.value = params.get(el.name) || "";
  const extra = ["state", "category", "min_value", "org"].filter((k) => params.get(k)).length;
  $("#more-n").textContent = extra ? `(${extra})` : "";
  const named = store.saved.find((s) => s.qs === key);
  $("#list-h").textContent = named ? named.name : describe(params);
  document.title = `${$("#list-h").textContent}: OpenProcure reader`;
  $("#save-form").hidden = true;
  rail();
  rows = []; page = 1; sel = -1;
  $("#list").innerHTML = skel(); $("#list").setAttribute("aria-busy", "true");
  await more(true);
}

async function more(first) {
  const p = new URLSearchParams(params); p.set("page", page); p.set("size", PAGE);
  let data;
  try { data = await OP.search(p); } catch (e) {
    $("#list").removeAttribute("aria-busy");
    $("#list").innerHTML = `<li class="msg">The search did not run (${esc(e.message)}). Check the connection, then <a href="">load the page again</a>.</li>`;
    $("#count").textContent = ""; return;
  }
  const start = rows.length;
  rows = rows.concat(data.rows); total = data.total;
  $("#list").removeAttribute("aria-busy");
  if (first) {
    $("#list").innerHTML = rows.map(item).join("") || `<li class="msg">No tenders match this search. Use fewer words, or set Status to Any.</li>`;
    count(data);
  } else {
    $("#list .more-li")?.remove();
    $("#list").insertAdjacentHTML("beforeend", data.rows.map((t, j) => item(t, start + j)).join(""));
  }
  if (rows.length < total && page < 200) $("#list").insertAdjacentHTML("beforeend", `<li class="more-li"><button type="button" class="btn ghost" id="next">Show ${Math.min(PAGE, total - rows.length)} more</button></li>`);
  $("#mark").hidden = !rows.some(unread);
  if (first) { const h = hashKey(); const i = rows.findIndex((t) => tkey(t) === h); if (h) open(i, !wide.matches, h); }
}

async function count(data) {
  const n = data.total.toLocaleString("en-IN") + (data.capped ? "+" : "");
  const fix = OP.fixNote ? OP.fixNote(data) : "";
  let line = `${n} ${data.total === 1 ? "tender" : "tenders"}`;
  if (data.total) {
    if (!since) line += ". This is your first visit to this search: all of them count as new";
    else {
      const p = new URLSearchParams(params); p.set("since", since); p.set("size", 1);
      try { const d = await OP.search(p); line += `, <b>${d.total.toLocaleString("en-IN")} new</b> since your last visit on ${fmtDate(since, true)}`; } catch { /* count only */ }
    }
  }
  $("#count").innerHTML = line + (fix ? ` <span class="fix">${fix}</span>` : "");
}

function pick(i, focus = true) {
  if (!rows.length) return;
  sel = Math.max(0, Math.min(rows.length - 1, i));
  for (const a of document.querySelectorAll("#list .it")) {
    const on = +a.dataset.i === sel;
    a.tabIndex = on ? 0 : -1; on ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current");
  }
  const a = $(`#list .it[data-i="${sel}"]`);
  if (focus) a?.focus();
  a?.scrollIntoView({ block: "nearest" });
  if (wide.matches) open(sel, false);
}

// ---- right pane: one tender
const hashKey = () => decodeURIComponent((/^#t=(.+)$/.exec(location.hash) || [])[1] || "");
function fact(k, v) { return v === "" || v == null ? "" : `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`; }
async function open(i, show = true, k = null) {
  const r = rows[i];
  k ??= r && tkey(r);
  if (!k) return;
  if (i >= 0) { sel = i; read.add(k); persist(); $(`#list .it[data-i="${i}"]`)?.classList.remove("un"); $("#mark").hidden = !rows.some(unread); }
  if (location.hash !== `#t=${encodeURIComponent(k)}`) history.replaceState(null, "", `${location.search || "?"}#t=${encodeURIComponent(k)}`);
  if (show) document.body.dataset.view = "detail";
  if (openKey === k && $("#detail .d")) { if (show) $("#d-title")?.focus(); return; }
  openKey = k;
  const D = $("#detail");
  D.innerHTML = `<div class="d" aria-busy="true"><p class="loading">Loading the tender</p></div>`;
  const [src, ...rest] = k.split("/"), id = rest.join("/");
  let t;
  try { t = await OP.tender(src, id); } catch (e) { D.innerHTML = `<div class="d"><p class="msg">The tender did not load (${esc(e.message)}). Select it again.</p></div>`; return; }
  if (openKey !== k) return;  // another one was opened meanwhile
  if (!t) { D.innerHTML = `<div class="d">${back()}<p class="msg">This tender is not in the index any more. Search for its ID on the portal.</p></div>`; return; }
  const portal = stateOf(t.source);
  const facts = [["Reference", t.ref_no], ["Category", t.category], ["Product", t.product], ["Tender type", t.tender_type], ["Stage", t.stage],
    ["Location", t.location], ["Office", t.dept], ...Object.entries(t.details || {}).map(([a, b]) => [a.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), b])];
  const money = [["Estimate", rupees(t.estimate)], ["EMD", rupees(t.emd)], [t.source === "gem" ? "L1 offer" : "Award", rupees(t.award_value)], ["Bids", t.bids]].filter(([, v]) => v !== "" && v != null);
  D.innerHTML = `<div class="d">${back()}
    <p class="src">${esc(portal?.label || t.source)} portal <span aria-hidden="true">·</span> <span class="id">${esc(t.tender_id)}</span></p>
    <h2 id="d-title" tabindex="-1">${esc(t.title || "Untitled tender")}</h2>
    <p class="buyer">${esc(t.org || "")}</p>
    <p class="status">${state(t)}${t.closing ? ` <span>Bids close ${esc(fmtDate(t.closing, true))}</span>` : ""}</p>
    ${money.length ? `<dl class="nums">${money.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join("")}</dl>` : ""}
    ${/^https?:\/\//.test(t.url || "") ? `<p class="go"><a class="btn primary" href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal<span class="sr"> (new tab)</span></a></p>` : ""}
    <h3>Dates</h3>
    <dl class="facts">${fact("Published", fmtDate(t.published, true))}${fact("Bids close", fmtDate(t.closing, true))}${fact("Bids open", fmtDate(t.opening, true))}${fact("Contract date", fmtDate(t.awarded_on))}</dl>
    <h3>Details</h3>
    <dl class="facts">${facts.map(([a, b]) => fact(a, b)).join("")}</dl>
    ${t.bids_list?.length ? `<h3>Bids</h3><table class="bids"><thead><tr><th scope="col">Bidder</th><th scope="col">Status</th></tr></thead><tbody>${t.bids_list.map((b) => `<tr><td>${esc(b.bidder)}</td><td>${esc(b.status)}</td></tr>`).join("")}</tbody></table>` : ""}
    <p class="prov">This is the portal's own record, read by the S1D Labs scrape pool ${esc(ago(t.scraped_at))}. Dates and values are as the portal publishes them.</p>
  </div>`;
  if (show) $("#d-title").focus();
}
const back = () => `<button type="button" class="btn ghost back" data-back>
  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5L7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>Back to the list</button>`;
function toList() {
  document.body.dataset.view = "list";
  $(`#list .it[data-i="${Math.max(sel, 0)}"]`)?.focus();
}

// ---- events
function go(qs) {
  history.pushState(null, "", qs ? `?${qs}` : location.pathname);
  document.body.dataset.view = "list"; openKey = "";
  $("#detail").innerHTML = `<div class="empty-d"><div><p class="e1">Select a tender to read it here.</p><p>Press <kbd>j</kbd> to start, <kbd>k</kbd> to go back up. A saffron dot marks a tender that the portals added after your last visit to this search.</p></div></div>`;
  run();
}
$("#find").addEventListener("submit", (e) => {
  e.preventDefault();
  const p = new URLSearchParams(new FormData($("#find")));
  if (params.get("exact")) p.set("exact", params.get("exact"));
  go(canon(p)); $("#q").blur();
});
for (const id of ["status", "sort"]) $("#" + id).addEventListener("change", () => $("#find").requestSubmit());
$("#to-rail").onclick = () => { document.body.dataset.view = "rail"; $("#saved a")?.focus(); };
$("#to-list").onclick = toList;
$("#rail").addEventListener("click", (e) => {
  const a = e.target.closest("a[data-qs]");
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); go(a.dataset.qs); return; }
  const rm = e.target.closest("[data-rm]");
  if (rm) { store.saved.splice(+rm.dataset.rm, 1); persist(); rail(); $("#saved a, #save")?.focus(); }
});
$("#save").onclick = () => { $("#save-form").hidden = false; $("#save-name").value = describe(params).slice(0, 60); $("#save-name").select(); };
$("#save-cancel").onclick = () => { $("#save-form").hidden = true; $("#save").focus(); };
$("#save-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("#save-name").value.trim(); if (!name) return;
  store.saved.push({ name, qs: key }); persist();
  $("#save-form").hidden = true; $("#list-h").textContent = name; rail();
  $(`#saved a[data-qs="${CSS.escape(key)}"]`)?.focus();
});
$("#mark").onclick = () => { for (const t of rows) read.add(tkey(t)); since = new Date().toISOString(); seen.set(key, since); store.visits[key] = since; persist(); run(); };
$("#list").addEventListener("click", (e) => {
  if (e.target.closest("#next")) { page++; const n = rows.length; more(false).then(() => pick(n)); return; }
  const a = e.target.closest(".it");
  if (!a || e.metaKey || e.ctrlKey) return;
  e.preventDefault(); open(+a.dataset.i);
});
$("#detail").addEventListener("click", (e) => { if (e.target.closest("[data-back]")) toList(); });
addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) { if (e.key === "Escape") e.target.blur(); return; }
  if (/^(BUTTON|A)$/.test(e.target.tagName) && (e.key === "Enter" || e.key === " ")) return;
  const fn = {
    j: () => pick(sel + 1), k: () => pick(sel - 1), ArrowDown: () => pick(sel + 1), ArrowUp: () => pick(sel - 1),
    Enter: () => sel >= 0 && open(sel), "/": () => $("#q").focus(),
    Escape: () => document.body.dataset.view !== "list" && toList(),
  }[e.key];
  // Arrow keys move in the list only; elsewhere they scroll the page as usual.
  if (fn && !(e.key.startsWith("Arrow") && !e.target.closest?.("#list"))) { e.preventDefault(); fn(); }
});
addEventListener("popstate", () => { openKey = ""; document.body.dataset.view = "list"; run(); });

OP.meta().then((m) => {
  meta = m;
  $("#state").insertAdjacentHTML("beforeend", [...new Set(m.sources.map((s) => s.state).filter(Boolean))].sort().map((s) => `<option>${esc(s)}</option>`).join(""));
  $("#category").insertAdjacentHTML("beforeend", m.categories.map((c) => `<option>${esc(c)}</option>`).join(""));
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${m.sample.toLocaleString("en-IN")} tenders. The full index runs on the S1D Labs server.`; }
  run();
}).catch((e) => { $("#list").innerHTML = `<li class="msg">The tender index did not load (${esc(e.message)}). Load the page again.</li>`; });
