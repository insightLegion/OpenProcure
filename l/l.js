// Design L: value bands. A contractor can bid only up to their registration class, so the value band is the main control.
// Bands are inclusive whole-rupee ranges for the API's min_value / max_value.
const BANDS = [
  { id: "1", name: "Under ₹25 lakh", max: 2499999 },
  { id: "2", name: "₹25 lakh to ₹1 crore", min: 2500000, max: 9999999 },
  { id: "3", name: "₹1 crore to ₹5 crore", min: 10000000, max: 49999999 },
  { id: "4", name: "₹5 crore to ₹25 crore", min: 50000000, max: 249999999 },
  { id: "5", name: "Above ₹25 crore", min: 250000000 },
];
const NONE = { id: "none", name: "Value not published" }, ALL = { id: "", name: "All values" };
// "band=none" is not an API name: the API has no filter for a missing value (see the report). Other keys are API names.
const KEYS = ["q", "status", "state", "sort", "min_value", "max_value", "band", "exact"];
const SIZE = 25;
let meta = null, page = 1, seq = 0, ctx = null;

const read = () => { const u = new URLSearchParams(location.search); return Object.fromEntries(KEYS.map((k) => [k, u.get(k) || ""])); };
function write(s) {
  const u = new URLSearchParams();
  for (const k of KEYS) if (s[k]) u.set(k, s[k]);
  history.pushState(null, "", u.toString() ? `?${u}` : location.pathname);
}
const num = (n) => Number(n).toLocaleString("en-IN");
const bandOf = (s) => s.band === "none" ? NONE : !s.min_value && !s.max_value ? ALL
  : BANDS.find((b) => String(b.min ?? "") === s.min_value && String(b.max ?? "") === s.max_value) || null;   // null: a range from another design
const range = (b) => ({ min_value: b.min != null ? String(b.min) : "", max_value: b.max != null ? String(b.max) : "", band: b === NONE ? "none" : "" });
function base(s, q) {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  for (const k of ["status", "state"]) if (s[k]) p.set(k, s[k]);
  return p;
}
const stateOf = (src) => meta?.sources.find((x) => x.source === src)?.state;

// ---------- the band scale ----------
function drawScale() {
  const step = (b, i, cls) => `<label class="step ${cls}" style="--s:${i}">
      <input type="radio" name="band" value="${b.id}" class="sr">
      <span class="count" data-count="${b.id}">&nbsp;</span>
      <span class="bar" aria-hidden="true"></span>
      <span class="bname">${esc(b.name)}</span></label>`;
  $("#scale").innerHTML = step(ALL, 0, "all") + BANDS.map((b, i) => step(b, i + 1, "")).join("") + step(NONE, 0, "none");
}
function showCounts(c) {
  for (const el of document.querySelectorAll("[data-count]")) {
    const v = c?.[el.dataset.count];
    el.innerHTML = c == null ? "&nbsp;" : v == null ? "count not known" : `${num(v.n)}${v.capped ? "+" : ""}<span class="w"> ${v.n === 1 ? "tender" : "tenders"}</span>`;
  }
  $("#scale").classList.toggle("wait", c == null);
}
// Counts for every band of the current search: one request for all values, one per band; "not published" is the rest.
async function counts(s, q) {
  const one = async (b) => {
    const p = base(s, q); p.set("size", 1); p.set("exact", 1);
    if (b.min != null) p.set("min_value", b.min);
    if (b.max != null) p.set("max_value", b.max);
    try { const r = await OP.search(p); return { n: r.total, capped: r.capped }; } catch { return null; }
  };
  const got = await Promise.all(BANDS.map(one));
  const out = Object.fromEntries(BANDS.map((b, i) => [b.id, got[i]]));
  out[""] = ctx.all;
  const known = got.every((g) => g && !g.capped) && !ctx.all.capped;
  out.none = known ? { n: ctx.all.n - got.reduce((a, g) => a + g.n, 0) } : null;
  return out;
}

// ---------- the list ----------
function status(t) {
  const d = daysLeft(t);
  if (d != null) return `<span class="st open">${d === 0 ? "Closes today" : d === 1 ? "Closes tomorrow" : `Closes in ${d} days`}</span>`;
  if (t.winner || t.award_value != null) return `<span class="st">Awarded</span>`;
  return `<span class="st">${t.stage === "Cancelled" ? "Cancelled" : "Closed"}</span>`;
}
function row(t) {
  const facts = [["Estimated value", rupees(t.estimate)], [t.source === "gem" ? "Lowest offer" : "Awarded value", rupees(t.award_value)],
    ["Earnest money (EMD)", rupees(t.emd)], ["Winner", t.winner], ["Bids close", fmtDate(t.closing, true)], ["Published", fmtDate(t.published)],
    ["Bids received", t.bids], ["Location", t.location], ["Department", t.dept], ["Category", t.category],
    ["Portal", meta?.sources.find((x) => x.source === t.source)?.label], ["Tender ID", t.source === "gem" ? t.ref_no : t.tender_id],
    ["Reference", t.source === "gem" ? "" : t.ref_no]].filter(([, v]) => v !== "" && v != null);
  const link = /^https?:\/\//.test(t.url || "") ? `<p class="go"><a href="${esc(t.url)}" target="_blank" rel="noopener">Open this tender on the portal</a></p>` : "";
  return `<li><details><summary>
      <span class="main"><span class="t">${esc(t.title || "Untitled tender")}</span>
        <span class="who">${esc([t.org, stateOf(t.source)].filter(Boolean).join(", "))}</span></span>
      <span class="val"><b>${t.estimate != null ? rupees(t.estimate) : "No value"}</b>${status(t)}</span></summary>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${link}</details></li>`;
}
const skeleton = () => Array.from({ length: 6 }, () => `<li class="ghostrow" aria-hidden="true"><span></span><span></span></li>`).join("");

// Rows with no value: the API sorts them last under sort=value, so they are the last N rows of that order.
async function noneRows(s, q, n) {
  const rows = [];
  while (rows.length < 10 && (page - 1) * SIZE < ctx.all.n && page <= 200) {
    const p = base(s, q); p.set("sort", "value"); p.set("exact", 1); p.set("size", SIZE); p.set("page", page);
    const r = await OP.search(p);
    rows.push(...r.rows.filter((t) => t.estimate == null));
    page++;
  }
  page--;
  return { total: n, rows, more: page * SIZE < ctx.all.n && page < 200 };
}

async function run(append = false) {
  const s = read(), me = ++seq, band = bandOf(s);
  $("#q").value = s.q;
  $("#state").value = s.state;
  $("#sort").value = s.sort || "newest";
  $("#sort").disabled = band === NONE;
  for (const r of document.querySelectorAll('[name="status"]')) r.checked = r.value === s.status;
  for (const r of document.querySelectorAll('[name="band"]')) r.checked = band != null && r.value === band.id;
  const what = band === NONE ? "with no published value" : band === ALL ? "of all values"
    : band ? band.name.replace(/^Under/, "under").replace(/^Above/, "above").replace(/^₹/, "from ₹")
    : `from ${rupees(Number(s.min_value || 0))} to ${s.max_value ? rupees(Number(s.max_value)) : "any value"}`;
  try {
    if (!append) {
      page = 1;
      $("#count").textContent = "Searching";
      $("#rows").innerHTML = skeleton();
      $("#load").hidden = true;
      showCounts(null);
      // First the whole search, for the total and any spelling fix; the bands then count the same words.
      const p = base(s, s.q); p.set("size", 1);
      if (s.exact) p.set("exact", 1);
      const all = await OP.search(p);
      if (me !== seq) return;
      ctx = { all: { n: all.total, capped: all.capped }, q: all.fixed?.to ?? s.q, fix: OP.fixNote ? OP.fixNote(all) : "" };
      $("#fix").innerHTML = ctx.fix;
      counts(s, ctx.q).then((c) => { if (me === seq) { ctx.counts = c; showCounts(c); if (band === NONE) list(s, band, what, me, false); } });
      if (band === NONE) return;   // its list needs the counts
    }
    await list(s, band, what, me, append);
  } catch (e) {
    if (me !== seq) return;
    $("#count").textContent = "The search did not run";
    $("#rows").innerHTML = `<li class="empty">${esc(e.message)}. Try again, or use fewer words.</li>`;
    $("#load").hidden = true;
  }
}

async function list(s, band, what, me, append) {
  let data;
  if (band === NONE) {
    const n = ctx.counts?.none?.n;
    $("#note").hidden = false;
    if (n == null) {
      $("#count").textContent = "Tenders with no published value";
      $("#note").textContent = "This search has too many tenders to count the ones with no value. Add words or choose a state.";
      $("#rows").innerHTML = ""; return;
    }
    $("#note").textContent = "These tenders are listed by tender ID, because they have no value to sort by.";
    if (!append) page = Math.floor((ctx.all.n - n) / SIZE) + 1; else page++;
    if (page > 200) { $("#note").textContent = "These tenders are too far down the list to show. Add words or choose a state."; $("#rows").innerHTML = ""; return; }
    data = await noneRows(s, ctx.q, n);
  } else {
    $("#note").hidden = true;
    if (append) page++;
    const p = base(s, ctx.q); p.set("exact", 1); p.set("size", SIZE); p.set("page", page);
    if (s.sort) p.set("sort", s.sort);
    if (s.min_value) p.set("min_value", s.min_value);
    if (s.max_value) p.set("max_value", s.max_value);
    const r = await OP.search(p);
    data = { total: r.total, rows: r.rows, more: page * SIZE < r.total && page < 200, capped: r.capped };
  }
  if (me !== seq) return;
  $("#count").textContent = `${num(data.total)}${data.capped ? "+" : ""} ${data.total === 1 ? "tender" : "tenders"} ${what}`;
  const html = data.rows.map(row).join("");
  if (append) $("#rows").insertAdjacentHTML("beforeend", html);
  else $("#rows").innerHTML = html || `<li class="empty">No tenders in this band match. Choose another band, use fewer words, or remove a filter.</li>`;
  $("#load").hidden = !data.more;
  if (data.total === 1 && !append) $("#rows details").open = true;
}

function set(change) { write({ ...read(), ...change }); run(); }
$("#search").addEventListener("submit", (e) => { e.preventDefault(); set({ q: $("#q").value.trim(), exact: "" }); });
$("#status").addEventListener("change", (e) => set({ status: e.target.value }));
$("#state").addEventListener("change", (e) => set({ state: e.target.value }));
$("#sort").addEventListener("change", (e) => set({ sort: e.target.value === "newest" ? "" : e.target.value }));
$("#bands").addEventListener("change", (e) => set(range([ALL, NONE, ...BANDS].find((b) => b.id === e.target.value))));
$("#load").onclick = () => run(true);
addEventListener("popstate", () => run());

OP.meta().then((m) => {
  meta = m;
  const states = [...new Set(m.sources.map((x) => x.state))].sort();
  $("#state").insertAdjacentHTML("beforeend", states.map((x) => `<option>${esc(x)}</option>`).join(""));
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${num(m.sample)} tenders. The full index runs on the S1D Labs server.`; }
  drawScale();
  run();
}).catch(() => {
  $("#count").textContent = "The data did not load";
  $("#rows").innerHTML = `<li class="empty">The tender index did not answer. Reload the page in a minute.</li>`;
});
