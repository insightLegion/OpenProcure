// Design K: stages. One board, five columns, a tender's life from open to award. Each column is its own search.
const KEYS = ["q", "state", "exact"];   // exact=1: the search as typed, no spelling fix
const SIZE = 8, PAGE = 100;
let meta = null, seq = 0, cols = {}, scan = null, weekEnd = "";

const read = () => { const u = new URLSearchParams(location.search); return Object.fromEntries(KEYS.map((k) => [k, u.get(k) || ""])); };
function write(s) {
  const u = new URLSearchParams(location.search);
  for (const k of KEYS) s[k] ? u.set(k, s[k]) : u.delete(k);
  history.pushState(null, "", u.toString() ? `?${u}` : location.pathname);
}
const base = (s) => { const p = new URLSearchParams(); for (const k of KEYS) if (s[k]) p.set(k, s[k]); return p; };
const num = (n) => n.toLocaleString("en-IN");
const portalOf = (src) => meta?.sources.find((s) => s.source === src)?.label;
const stateOf = (src) => meta?.sources.find((s) => s.source === src)?.state;
// Portal times are IST and carry no zone: compare them as strings with "now" in IST.
const istAt = (ms) => new Date(ms + 5.5 * 36e5).toISOString().slice(0, 16);
const shortDay = (k) => new Date(k.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
const dayTime = (s) => s && ist(s).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
const fixLine = (d) => (d && OP.fixNote ? OP.fixNote(d) : "");

// The five stages. The first two split one list (open tenders, soonest first) at seven days from now.
const STAGES = [
  { id: "open", name: "Open", rule: () => `Bids close after ${shortDay(weekEnd)}`, when: (t) => ["Closes", fmtDate(t.closing)] },
  { id: "week", name: "Closing this week", rule: () => `Bids close by ${shortDay(weekEnd)}`, when: (t) => ["Closes", dayTime(t.closing)] },
  { id: "closed", status: "closed", name: "Closed, no award yet", rule: () => "Bids closed. No award on record.", when: (t) => ["Closed", fmtDate(t.closing)] },
  { id: "awarded", status: "awarded", name: "Awarded", rule: () => "An award is on record.", when: (t) => [t.awarded_on ? "Awarded" : "Closed", fmtDate(t.awarded_on || t.closing)] },
  { id: "cancelled", status: "cancelled", name: "Cancelled", rule: () => "Marked cancelled on the portal.", when: (t) => ["Published", fmtDate(t.published)] },
];
const value = (t, id) => id === "awarded" && t.award_value != null ? `${t.source === "gem" ? "Lowest offer" : "Award"} ${rupees(t.award_value)}`
  : t.estimate != null ? rupees(t.estimate) : "";

/* ---------- data ---------- */
// Open tenders, soonest first, in pages of 100, until `enough()` or a few pages (the static sample costs no requests).
function grow(s, enough) {
  const c = scan;
  c.busy = (c.busy || Promise.resolve()).then(async () => {
    const stop = c.page + (OP.static ? 50 : 3);
    while (!c.done && c.page < stop && !enough()) {
      const p = base(s);
      p.set("status", "open"); p.set("sort", "closing"); p.set("size", PAGE); p.set("page", ++c.page);
      const d = await OP.search(p);
      c.data ??= d; c.total = d.total; c.capped = d.capped; c.rows.push(...d.rows);
      c.done = d.rows.length < PAGE || c.page * PAGE >= d.total;
    }
  });
  return c.busy;
}
const inWeek = (t) => (t.closing || "").slice(0, 16) <= weekEnd;
const split = () => ({ week: scan.rows.filter(inWeek), later: scan.rows.filter((t) => !inWeek(t)), sure: scan.done || scan.rows.some((t) => !inWeek(t)) });

function rowsOf(id) {
  if (id === "open" || id === "week") return split()[id === "week" ? "week" : "later"];
  return cols[id].rows;
}
function totalOf(id) {
  const c = cols[id];
  if (c.state !== "ok") return null;
  if (id === "week" || id === "open") {
    const { week, sure } = split();
    if (id === "week") return { n: week.length, more: !sure };
    return sure ? { n: scan.total - week.length, more: scan.capped } : { n: scan.total - week.length, upto: true };
  }
  return { n: c.total, more: c.capped };
}

async function loadStatus(s, id, id0) {
  const c = cols[id], p = base(s);
  p.set("status", STAGES.find((x) => x.id === id).status); p.set("sort", "newest"); p.set("size", SIZE); p.set("page", ++c.page);
  const d = await OP.search(p);
  if (id0 !== seq) return d;
  c.rows.push(...d.rows); c.total = d.total; c.capped = d.capped; c.state = "ok";
  return d;
}

/* ---------- board ---------- */
function card(t, id, i) {
  const [w, d] = STAGES.find((x) => x.id === id).when(t), v = value(t, id);
  return `<li><button type="button" class="card" data-c="${id}" data-i="${i}">
    <span class="t">${esc(t.title || "Untitled tender")}</span>
    <span class="b">${esc([t.org, stateOf(t.source)].filter(Boolean).join(", "))}</span>
    <span class="m"><span class="v">${esc(v)}</span>${d ? `<span class="k">${esc(w)} ${esc(d)}</span>` : ""}</span>
  </button></li>`;
}
function drawCol(id) {
  const st = STAGES.find((x) => x.id === id), c = cols[id], el = document.getElementById("col-" + id);
  const tot = totalOf(id), rows = rowsOf(id), shown = rows.slice(0, c.shown);
  el.querySelector(".tot").innerHTML = tot == null ? (c.state === "err" ? "–" : '<span class="dots">…</span>')
    : `${tot.upto ? '<small>up to</small> ' : ""}${num(tot.n)}${tot.more ? "+" : ""}<span class="sr"> tenders</span>`;
  el.querySelector(".rule").textContent = st.rule();
  el.setAttribute("aria-busy", c.state === "wait");
  el.querySelector(".cards").innerHTML = c.state === "wait" ? '<li class="skel"></li>'.repeat(3)
    : c.state === "err" ? `<li class="msg">This stage did not load. <button type="button" class="link" data-retry="${id}">Try again</button></li>`
    : shown.map((t, i) => card(t, id, i)).join("") || `<li class="msg">No tender of this search is at this stage.</li>`;
  const left = id === "open" || id === "week" ? rows.length > c.shown || (!scan.done && (id === "open" || !split().sure)) : c.total > rows.length || rows.length > c.shown;
  const more = el.querySelector(".more");
  more.hidden = c.state !== "ok" || !left;
}
function skeleton() {
  $("#board").innerHTML = STAGES.map((st, i) => `<section class="col st-${st.id}" id="col-${st.id}" aria-labelledby="h-${st.id}">
    <header class="col-h">
      <span class="node" aria-hidden="true"></span>
      <h2 id="h-${st.id}">${esc(st.name)}</h2>
      <p class="tot"></p>
      <p class="rule"></p>
    </header>
    <ol class="cards"></ol>
    <button type="button" class="more" data-more="${st.id}" hidden>Show more</button>
  </section>`).join("");
}

async function run() {
  const s = read(), id0 = ++seq;
  $("#q").value = s.q; $("#state").value = s.state;
  $("#scope").textContent = s.q ? `For “${s.q}”${s.state ? ` in ${s.state}` : ""}.` : s.state ? `In ${s.state}.` : "All portals.";
  $("#fix").hidden = true;
  weekEnd = istAt(Date.now() + 7 * 864e5);
  scan = { rows: [], page: 0, done: false, total: 0 };
  cols = Object.fromEntries(STAGES.map((st) => [st.id, { state: "wait", rows: [], page: 0, total: 0, shown: SIZE }]));
  skeleton();
  STAGES.forEach((st) => drawCol(st.id));
  const sc = scan;
  const open = grow(s, () => split().sure && split().later.length >= SIZE).then(() => {
    if (id0 !== seq) return;
    cols.open.state = cols.week.state = "ok"; drawCol("open"); drawCol("week"); fix(sc.data);
  }, () => { if (id0 === seq) { cols.open.state = cols.week.state = "err"; drawCol("open"); drawCol("week"); } });
  const rest = STAGES.filter((st) => st.status).map((st) => loadStatus(s, st.id, id0).then((d) => { if (id0 === seq) { drawCol(st.id); fix(d); } },
    () => { if (id0 === seq) { cols[st.id].state = "err"; drawCol(st.id); } }));
  await Promise.all([open, ...rest]);
  if (id0 === seq && STAGES.every((st) => cols[st.id].state === "ok" && !totalOf(st.id).n))
    $("#scope").textContent = `Nothing matches ${s.q ? `“${s.q}”` : "this search"}${s.state ? ` in ${s.state}` : ""}. Use fewer words or another state.`;
}
// The autocorrect line comes from any column whose search was fixed; one line for the board.
function fix(d) {
  const f = fixLine(d), s = read();
  if (!f) return;
  $("#fix").innerHTML = f; $("#fix").hidden = false;
  $("#scope").textContent = `For “${d.fixed.to}”${s.state ? ` in ${s.state}` : ""}.`;
}

async function more(id) {
  const c = cols[id], s = read(), id0 = seq, btn = document.querySelector(`[data-more="${id}"]`);
  c.shown += SIZE; btn.disabled = true;
  try {
    if (id === "open") await grow(s, () => split().later.length >= c.shown);
    else if (id === "week") await grow(s, () => split().sure || split().week.length >= c.shown);
    else if (c.rows.length < c.shown) await loadStatus(s, id, id0);
  } catch { /* the column keeps what it has; the button stays for another try */ }
  if (id0 !== seq) return;
  btn.disabled = false;
  drawCol(id);
  if (id === "open" || id === "week") drawCol(id === "open" ? "week" : "open");   // one list feeds both columns
  document.querySelector(`#col-${id} .cards li:nth-child(${c.shown - SIZE + 1}) .card`)?.focus();
}

/* ---------- the detail sheet ---------- */
function track(id) {
  const steps = ["open", "week", "closed", "awarded"], at = steps.indexOf(id);
  return `<ol class="track" aria-label="Stage">${steps.map((x, i) => `<li class="${i < at ? "past" : i === at ? "now" : ""}"${i === at ? ' aria-current="step"' : ""}>${esc(STAGES.find((y) => y.id === x).name)}</li>`).join("")}
    ${id === "cancelled" ? '<li class="now off" aria-current="step">Cancelled</li>' : ""}</ol>`;
}
function facts(t) {
  return [["Buyer", t.org], ["Office", t.dept], ["Portal", portalOf(t.source)],
    ...(t.source === "gem" ? [["Bid number", t.ref_no]] : [["Tender ID", t.tender_id], ["Reference", t.ref_no]]),
    ["Category", [t.category, t.product].filter(Boolean).join(", ")], ["Tender type", t.tender_type], ["Stage on the portal", t.stage],
    ["Location", t.location], ["Published", fmtDate(t.published, true)], ["Bids close", fmtDate(t.closing, true)],
    ["Bids open", fmtDate(t.opening, true)], ["Estimated value", rupees(t.estimate)], ["Bid security (EMD)", rupees(t.emd)],
    ["Bids received", t.bids],
    ...(t.source === "gem" ? [["Lowest offer (L1)", rupees(t.award_value)]] : [["Award value", rupees(t.award_value)]]),
    ["Contract date", fmtDate(t.awarded_on)],
    ...Object.entries(t.details || {}).map(([k, v]) => [k.replace(/_/g, " ").replace(/^./, (x) => x.toUpperCase()), v]),
  ].filter(([, v]) => v !== "" && v != null);
}
function sheetHtml(t, id, full) {
  const link = /^https?:\/\//.test(t.url || "") ? `<a class="go" href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal</a>` : "";
  const bids = full?.bids_list?.length ? `<h3>Bids (${full.bids_list.length})</h3><ul class="bids">${full.bids_list.map((b) =>
    `<li><span>${esc(b.bidder)}</span><small>${esc([b.status, b.remarks].filter(Boolean).join(". "))}</small></li>`).join("")}</ul>
    <p class="small">Bidder names are as the portal shows them.</p>` : "";
  return `${track(id)}
    <h2 id="s-title">${esc(t.title || "Untitled tender")}</h2>
    ${link}
    <dl class="facts">${facts(full || t).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
    ${full ? bids : '<p class="small" aria-live="polite">Loading the full record.</p>'}`;
}
async function openSheet(id, i) {
  const t = rowsOf(id)[i];
  if (!t) return;
  const body = $("#s-body"), sheet = $("#sheet");
  body.innerHTML = sheetHtml(t, id);
  if (!sheet.open) sheet.showModal();
  body.scrollTop = 0;
  let full = null;
  try { full = await OP.tender(t.source, t.tender_id); } catch { /* keep the row we have */ }
  if (!sheet.open) return;
  body.innerHTML = sheetHtml(t, id, full || { ...t, bids_list: [] });
  if (full === null) body.insertAdjacentHTML("beforeend", '<p class="small">The full record did not load. The facts above come from the search.</p>');
}

/* ---------- events ---------- */
function set(change) { write({ ...read(), ...change }); run(); }
$("#search").addEventListener("submit", (e) => { e.preventDefault(); set({ q: $("#q").value.trim(), state: $("#state").value, exact: "" }); });
$("#state").addEventListener("change", () => set({ q: $("#q").value.trim(), state: $("#state").value, exact: "" }));
$("#board").addEventListener("click", (e) => {
  const c = e.target.closest(".card"); if (c) return openSheet(c.dataset.c, Number(c.dataset.i));
  const m = e.target.closest("[data-more]"); if (m) return more(m.dataset.more);
  if (e.target.closest("[data-retry]")) run();
});
$("#x").onclick = () => $("#sheet").close();
$("#sheet").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });   // a click on the backdrop
addEventListener("popstate", run);

OP.meta().then((m) => {
  meta = m;
  const states = [...new Set(m.sources.map((s) => s.state).filter(Boolean))].sort();
  $("#state").insertAdjacentHTML("beforeend", states.map((s) => `<option>${esc(s)}</option>`).join(""));
  if (OP.static) {
    $("#sample").hidden = false;
    $("#sample").textContent = `This public preview searches a sample of ${num(m.sample)} tenders. The full index runs on the S1D Labs server.`;
  }
  run();
}).catch(() => { $("#scope").textContent = "OpenProcure did not load. Reload the page. If it fails again, try later."; });
