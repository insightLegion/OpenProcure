// Design F: deadlines. The next 21 days as a strip of closing days; a day opens its tenders, by the hour they close.
const KEYS = ["q", "state", "day", "view", "exact"];   // exact=1: the search as typed, no spelling fix
const DAYS = 21, MONTHS = 12, PAGE = 100, STEP = 5, LIST = 30;   // STEP: pages per fetch round, so the strip costs few requests
let meta = null, ctx = null, seq = 0, pick = 0;

const read = () => { const u = new URLSearchParams(location.search); return Object.fromEntries(KEYS.map((k) => [k, u.get(k) || ""])); };
function write(s, replace) {
  const u = new URLSearchParams();
  for (const k of KEYS) if (s[k]) u.set(k, s[k]);
  history[replace ? "replaceState" : "pushState"](null, "", u.toString() ? `?${u}` : location.pathname);
}
const stateOf = (src) => meta?.sources.find((s) => s.source === src)?.state;
const portalOf = (src) => meta?.sources.find((s) => s.source === src)?.label;
// Portal times are IST and carry no zone, so days are the date part of the string, and "today" is today in IST.
const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
const utc = (k) => new Date((k.length === 7 ? k + "-01" : k) + "T00:00:00Z");
const addDays = (k, n) => new Date(utc(k).getTime() + n * 864e5).toISOString().slice(0, 10);
const addMonths = (m, n) => { const d = utc(m); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };
const fmt = (k, o) => utc(k).toLocaleDateString("en-IN", { timeZone: "UTC", ...o });
const num = (n) => n.toLocaleString("en-IN");
const plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;
const close = (n) => `${plural(n, "tender")} ${n === 1 ? "closes" : "close"}`;
const where = (s) => [s.q && `“${s.q}”`, s.state && `in ${s.state}`].filter(Boolean).join(" ");
const scope = (s) => (s.q ? `For “${s.q}”${s.state ? ` in ${s.state}` : ""}.` : s.state ? `In ${s.state}.` : "");
const base = (s) => { const p = new URLSearchParams(); for (const k of ["q", "state", "exact"]) if (s[k]) p.set(k, s[k]); return p; };
const fixLine = (d) => (d && OP.fixNote ? OP.fixNote(d) : "");

/* ---------- the strip ---------- */
function drawStrip(items, sel, animate) {
  const max = Math.max(1, ...items.map((i) => i.n || 0));
  $("#strip").innerHTML = items.map((it, i) => `<li class="${[it.we && "we", it.wk && "wk", it.st, it.n === 0 && "zero"].filter(Boolean).join(" ")}">
    <button type="button" class="d" data-k="${it.k}" aria-pressed="${it.k === sel}" tabindex="${it.k === sel ? 0 : -1}" aria-label="${esc(it.label)}">
      <span class="n" aria-hidden="true">${it.n == null ? (it.st === "unknown" ? "?" : "") : num(it.n) + (it.st === "min" ? "+" : "")}</span>
      <span class="col" aria-hidden="true"><i style="--h:${(it.n || 0) / max};--i:${i}"></i></span>
      <span class="mo" aria-hidden="true">${esc(it.mo)}</span>
      <span class="wd" aria-hidden="true">${esc(it.top)}</span>
      <span class="dn" aria-hidden="true">${esc(it.big)}</span>
    </button></li>`).join("");
  if (animate) { const s = $("#strip"); s.classList.remove("grow"); void s.offsetWidth; s.classList.add("grow"); }
  $("#strip [aria-pressed=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/* ---------- view 1: closing days ---------- */
// Open tenders come soonest first; fetch pages until the list passes `until`, at most STEP pages a round.
function grow(c, until) {
  c.busy = (c.busy || Promise.resolve()).then(async () => {
    const stop = c.page + (OP.static ? 50 : STEP);   // the static sample is in memory: no request cost
    while (!c.done && c.page < stop && (!c.rows.length || c.rows.at(-1).closing.slice(0, 10) <= until)) {
      const p = base(c.s);
      p.set("status", "open"); p.set("sort", "closing"); p.set("size", PAGE); p.set("page", ++c.page);
      const d = await OP.search(p);
      c.data ??= d; c.total = d.total; c.capped = d.capped; c.rows.push(...d.rows);
      c.done = d.rows.length < PAGE || c.page * PAGE >= d.total;
    }
  });
  return c.busy;
}
// Days before `reach` are counted in full; that day may have more; later days are not counted yet.
const reach = (c) => (c.done ? "9999" : (c.rows.at(-1)?.closing || "").slice(0, 10));
const stOf = (c, k) => (k < reach(c) ? "" : k === reach(c) ? "min" : "unknown");

function closingItems(c, wait) {
  const n = {};
  for (const t of c.rows) { const k = (t.closing || "").slice(0, 10); n[k] = (n[k] || 0) + 1; }
  return c.days.map((k, i) => {
    const d = utc(k), dow = d.getUTCDay(), st = wait ? "wait" : stOf(c, k), cnt = wait || st === "unknown" ? null : n[k] || 0;
    const day = `${i === 0 ? "Today, " : ""}${fmt(k, { weekday: "long", day: "numeric", month: "long" })}`;
    return { k, n: cnt, st, top: i === 0 ? "Today" : fmt(k, { weekday: "short" }), big: String(d.getUTCDate()),
      mo: i === 0 || d.getUTCDate() === 1 ? fmt(k, { month: "short" }) : "", we: dow === 0 || dow === 6, wk: dow === 1 && i > 0,
      label: `${day}: ${cnt == null ? "not counted yet" : (st === "min" ? "at least " : "") + close(cnt)}` };
  });
}

function summary(c) {
  const last = c.days.at(-1), inWin = c.rows.filter((t) => (t.closing || "").slice(0, 10) <= last).length, full = reach(c) > last;
  $("#sum").textContent = inWin ? `${full ? "" : "At least "}${plural(inWin, "open tender")} ${inWin === 1 ? "closes" : "close"} in the next ${DAYS} days`
    : `No open tender closes in the next ${DAYS} days`;
  const later = c.total - inWin;
  $("#sub").textContent = [scope({ ...c.s, q: c.data?.fixed?.to || c.s.q }),
    full ? (later > 0 ? `${num(later)}${c.capped ? "+" : ""} more close after ${fmt(last, { day: "numeric", month: "long" })}.` : "")
      : `The strip counts the first ${num(c.rows.length)}. Select a later day to count further.`].filter(Boolean).join(" ");
}
async function closing(s, id) {
  const days = Array.from({ length: DAYS }, (_, i) => addDays(today(), i));
  ctx = { view: "closing", s, days, rows: [], page: 0, done: false, total: 0 };
  drawStrip(closingItems(ctx, true), null);
  await grow(ctx, days.at(-1));
  if (id !== seq) return;
  const c = ctx;
  if (!c.total) return nothing(s, `No open tenders match ${where(s) || "this search"}.`, true);
  summary(c);
  fix(c.data);
  const counts = closingItems(c);
  const sel = days.includes(s.day) ? s.day : (counts.find((i) => i.n) || counts[0]).k;
  drawStrip(counts, sel, true);
  select(sel, true);
}

/* ---------- view 2: published months, for a search with no open tenders ---------- */
function monthParams(s, m, size, page) {
  const p = base(s);
  p.set("published_from", m + "-01"); p.set("published_to", addDays(addMonths(m, 1) + "-01", -1));
  p.set("sort", "newest"); p.set("size", size); p.set("page", page);
  return p;
}
function monthItems(c, wait) {
  return c.months.map((m, i) => ({ k: m, n: wait ? null : c.counts[m], st: wait ? "wait" : "", top: fmt(m, { year: "numeric" }),
    big: fmt(m, { month: "short" }), mo: "", we: false, wk: false,
    label: `${fmt(m, { month: "long", year: "numeric" })}: ${wait ? "counting" : plural(c.counts[m], "tender") + " published"}` }));
}
async function published(s, id) {
  // The window ends at the newest published month of this search (never after this month: some portal dates are typos).
  const p = base(s); p.set("sort", "newest"); p.set("size", 1);
  const top = (await OP.search(p)).rows[0]?.published?.slice(0, 7), now = today().slice(0, 7);
  if (id !== seq) return;
  const end = top && top < now ? top : now;
  ctx = { view: "published", s, months: Array.from({ length: MONTHS }, (_, i) => addMonths(end, -i)), counts: {}, list: [], page: 0 };
  drawStrip(monthItems(ctx, true), null);
  // One count per month (size 1): exact totals, and 12 small requests instead of paging through every row.
  const res = await Promise.all(ctx.months.map((m) => OP.search(monthParams(s, m, 1, 1))));
  if (id !== seq) return;
  ctx.months.forEach((m, i) => { ctx.counts[m] = res[i].total; });
  const all = res.reduce((a, d) => a + d.total, 0);
  if (!all) return nothing(s, `Nothing matches ${where(s) || "this search"}.`, false);
  const span = end === now ? `in the last ${MONTHS} months` : `in the ${MONTHS} months to ${fmt(end, { month: "long", year: "numeric" })}`;
  $("#sum").textContent = `${plural(all, "tender")} published ${span}`;
  $("#sub").textContent = `${scope(s)} None of them is open now. Newest month first.`;
  fix(res.find((d) => d.fixed) || res[0]);
  const sel = ctx.months.includes(s.day) ? s.day : ctx.months.find((m) => ctx.counts[m]);
  drawStrip(monthItems(ctx), sel, true);
  select(sel, true);
}
async function monthPage(c, m) {
  const d = await OP.search(monthParams(c.s, m, LIST, ++c.page));
  c.list.push(...d.rows);
}

/* ---------- the day (or month) list ---------- */
function item(t, prev) {
  const time = ctx.view === "closing" ? (t.closing || "").slice(11, 16) : fmt((t.published || "").slice(0, 10), { day: "numeric", month: "short" });
  const facts = [["Estimated value", rupees(t.estimate)], ["Bid security (EMD)", rupees(t.emd)], ["Bids close", fmtDate(t.closing, true)],
    ["Bids open", fmtDate(t.opening, true)], ["Published", fmtDate(t.published)], ["Stage", t.stage], ["Category", t.category],
    ["Location", t.location], ["Department", t.dept], ["Portal", portalOf(t.source)], ["Tender ID", t.source === "gem" ? t.ref_no : t.tender_id],
    ["Reference", t.source === "gem" ? "" : t.ref_no]].filter(([, v]) => v !== "" && v != null);
  const link = /^https?:\/\//.test(t.url || "") ? `<a class="go" href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal</a>` : "";
  return `<li><details><summary>
      <time class="hr${time === prev ? " rep" : ""}">${esc(time)}</time>
      <span class="main"><span class="t">${esc(t.title || "Untitled tender")}</span>
        <span class="who">${esc([t.org, stateOf(t.source)].filter(Boolean).join(", "))}</span></span>
      <span class="amt">${t.estimate != null ? rupees(t.estimate) : ""}</span></summary>
    <div class="facts"><dl>${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${link}</div></details></li>`;
}
function drawList(rows, total, partial) {
  let prev = null;
  $("#list").innerHTML = rows.map((t) => {
    const h = item(t, prev);
    prev = ctx.view === "closing" ? (t.closing || "").slice(11, 16) : fmt((t.published || "").slice(0, 10), { day: "numeric", month: "short" });
    return h;
  }).join("") || `<li class="empty">${ctx.view === "closing" ? "No tender closes on this day. Select a day with a bar." : "No tender was published in this month. Select a month with a bar."}</li>`;
  $("#more").hidden = !(rows.length < total || partial);
  $("#more").textContent = rows.length < total ? `Show more (${num(total - rows.length)} left)` : "Count more tenders for this day";
}
const skel = () => { $("#list").innerHTML = '<li class="skel"></li>'.repeat(4); $("#more").hidden = true; };

async function select(k, first) {
  const c = ctx, tok = ++pick;
  c.sel = k; c.shown = LIST;
  if (!first) write({ ...read(), day: k }, true);
  for (const b of document.querySelectorAll("#strip .d")) { const on = b.dataset.k === k; b.setAttribute("aria-pressed", on); b.tabIndex = on ? 0 : -1; }
  if (c.view === "closing") {
    $("#day-h").innerHTML = `${k === c.days[0] ? "Today, " : ""}${esc(fmt(k, { weekday: "long", day: "numeric", month: "long" }))}`;
    if (stOf(c, k) === "unknown") {
      skel();
      await grow(c, k);
      if (tok !== pick || c !== ctx) return;
      drawStrip(closingItems(c), k); summary(c);
    }
    showDay(c);
  } else {
    $("#day-h").textContent = fmt(k, { month: "long", year: "numeric" });
    skel();
    c.list = []; c.page = 0;
    await monthPage(c, k);
    if (tok !== pick || c !== ctx) return;
    drawList(c.list, c.counts[k], false);
    $("#day-h").insertAdjacentHTML("beforeend", ` <span class="cnt">${plural(c.counts[k], "tender")} published</span>`);
  }
}
function showDay(c) {
  const rows = c.rows.filter((t) => (t.closing || "").slice(0, 10) === c.sel), st = stOf(c, c.sel);
  const h = $("#day-h"); h.querySelector(".cnt")?.remove();
  h.insertAdjacentHTML("beforeend", ` <span class="cnt">${st === "min" ? "at least " : ""}${close(rows.length)}</span>`);
  drawList(rows.slice(0, c.shown), rows.length, st === "min" && c.shown >= rows.length);
}

/* ---------- page ---------- */
function fix(d) { const f = fixLine(d); $("#fix").innerHTML = f; $("#fix").hidden = !f; }
function nothing(s, text, offer) {
  $("#axis").hidden = true; $("#day").hidden = true; $("#none").hidden = false;
  $("#sum").textContent = offer ? "No open tenders" : "No tenders";
  $("#sub").textContent = "";
  $("#none-text").textContent = text + (offer ? " Tenders that closed or got an award can still match. See when they were published." : " Use fewer words or another state.");
  $("#show-pub").hidden = !offer;
  $("#clear").hidden = !s.q && !s.state;
}

async function run() {
  const s = read(), id = ++seq;
  $("#q").value = s.q; $("#state").value = s.state;
  $("#axis").hidden = false; $("#day").hidden = false; $("#none").hidden = true; $("#fix").hidden = true;
  $("#back").hidden = s.view !== "published";
  $("#sum").textContent = s.view === "published" ? "Counting tenders by month" : "Counting open tenders by closing day";
  $("#sub").textContent = scope(s) || "All portals.";
  $("#day-h").textContent = ""; skel();
  try { await (s.view === "published" ? published(s, id) : closing(s, id)); }
  catch (e) {
    if (id !== seq) return;
    $("#axis").hidden = true; $("#day").hidden = true;
    $("#sum").textContent = "The search did not run";
    $("#sub").textContent = `${e.message || "No answer from the server"}. Check the connection, then search again with fewer words.`;
  }
}

function set(change) { write({ ...read(), ...change }); run(); }
$("#search").addEventListener("submit", (e) => { e.preventDefault(); set({ q: $("#q").value.trim(), state: $("#state").value, day: "", view: "", exact: "" }); });
$("#state").addEventListener("change", () => set({ q: $("#q").value.trim(), state: $("#state").value, day: "", view: "", exact: "" }));
$("#show-pub").onclick = () => set({ view: "published", day: "" });
$("#back").onclick = () => set({ view: "", day: "" });
$("#clear").onclick = () => set({ q: "", state: "", day: "", view: "", exact: "" });
$("#strip").addEventListener("click", (e) => { const b = e.target.closest(".d"); if (b && ctx?.sel !== undefined) select(b.dataset.k); });
// Arrow keys move along the axis and select, like tabs.
$("#strip").addEventListener("keydown", (e) => {
  const all = [...document.querySelectorAll("#strip .d")], i = all.indexOf(document.activeElement);
  const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: all.length - 1 }[e.key];
  if (i < 0 || j == null || !all[j] || ctx?.sel === undefined) return;
  e.preventDefault(); all[j].focus(); select(all[j].dataset.k);
});
$("#more").onclick = async () => {
  const c = ctx;
  if (c.view === "closing") {
    const rows = c.rows.filter((t) => (t.closing || "").slice(0, 10) === c.sel).length;
    if (c.shown < rows) c.shown += LIST;
    else { $("#more").disabled = true; await grow(c, c.sel); $("#more").disabled = false; if (c !== ctx) return; drawStrip(closingItems(c), c.sel); summary(c); }
    showDay(c);
  } else {
    $("#more").disabled = true; await monthPage(c, c.sel); $("#more").disabled = false;
    if (c === ctx) drawList(c.list, c.counts[c.sel], false);
  }
};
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
}).catch(() => { $("#sum").textContent = "OpenProcure did not load"; $("#sub").textContent = "Reload the page. If it fails again, try later."; });
