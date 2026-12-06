// Design I "Report": the search result as a short analyst report. Reads up to 5 pages of 100 rows and
// draws value bands, buyers, states and months in hand-written SVG. Figures cover only the rows read.
const PAGES = 5, SIZE = 100;
const KEYS = ["q", "status", "state", "category", "published_from", "published_to", "sort", "org", "min_value", "max_value", "source", "exact"];
const SORTS = { newest: "newest", closing: "closing soonest", value: "highest-estimate", updated: "latest added", awarded: "biggest-award" };
const NS = "http://www.w3.org/2000/svg";
let meta = null, rows = [], total = 0, capped = false, showAll = false, stats = null;

const nf = (n) => Number(n).toLocaleString("en-IN");
const plural = (n, one, many) => `${nf(n)} ${n === 1 ? one : many}`;
const stateOf = (t) => meta.sources.find((s) => s.source === t.source)?.state || "State not known";

function describe(p) {
  const parts = [];
  if (p.get("q")) parts.push(`“${p.get("q")}”`);
  const st = { open: "open", awarded: "awarded", closed: "closed", cancelled: "cancelled" }[p.get("status")];
  if (st) parts.push(st);
  parts.push(...p.getAll("state"), ...p.getAll("category").map((c) => c.toLowerCase()));
  if (p.get("published_from") || p.get("published_to")) parts.push(`published ${p.get("published_from") ? "from " + fmtDate(p.get("published_from")) : ""} ${p.get("published_to") ? "to " + fmtDate(p.get("published_to")) : ""}`.replace(/\s+/g, " ").trim());
  if (p.get("org")) parts.push(`buyer “${p.get("org")}”`);
  return parts.length ? `Tenders: ${parts.join(", ")}` : "All tenders";
}

// ---- data
async function run() {
  const p = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(location.search)) if (KEYS.includes(k) && v) p.append(k, v);
  for (const el of $("#f").elements) if (el.name) el.value = p.get(el.name) || "";
  const nf_ = [...p.keys()].filter((k) => k !== "q" && k !== "sort").length;
  $("#fl-n").textContent = nf_ ? `(${nf_} on)` : "";
  $("#title").textContent = describe(p);
  document.title = `${describe(p)}: OpenProcure report`;
  const R = $("#report");
  R.setAttribute("aria-busy", "true"); R.classList.toggle("refetch", rows.length > 0);
  if (!rows.length) $("#lede").textContent = "Reading the tenders.";
  let first, rest = [];
  try {
    first = await OP.search(qs(p, 1));
    const n = Math.min(PAGES, Math.ceil(first.total / SIZE));
    rest = await Promise.all(Array.from({ length: Math.max(0, n - 1) }, (_, i) => OP.search(qs(p, i + 2))));
  } catch (e) {
    R.removeAttribute("aria-busy"); R.classList.remove("refetch");
    $("#lede").textContent = "The report did not load.";
    $("#cov").textContent = `The search failed (${e.message}). Check the connection, then select Make the report again.`;
    return;
  }
  rows = first.rows.concat(...rest.map((d) => d.rows)); total = first.total; capped = first.capped; showAll = false;
  stats = compute(rows);
  R.removeAttribute("aria-busy"); R.classList.remove("refetch");
  text(p, first);
  draw();
  list();
}
function qs(p, page) { const q = new URLSearchParams(p); q.set("page", page); q.set("size", SIZE); return q; }

function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function group(list, fn) {
  const m = new Map();
  for (const t of list) { const k = fn(t); const g = m.get(k) || { label: k, n: 0, value: 0 }; g.n++; g.value += t.estimate > 0 ? t.estimate : 0; m.set(k, g); }
  return [...m.values()].sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
}

// Half-decade bands on a log scale: below ₹10,000, then ₹10,000 to ₹31,623 ... up to ₹1,000 crore and more.
const EDGES = Array.from({ length: 13 }, (_, i) => 10 ** (4 + i / 2));
function band(v) { if (v < EDGES[0]) return 0; for (let i = 1; i < EDGES.length; i++) if (v < EDGES[i]) return i; return EDGES.length; }
const roundR = (v) => rupees(v >= 1e5 ? Math.round(v / 1e3) * 1e3 : Math.round(v / 100) * 100);
const bandName = (i) => i === 0 ? `Below ${rupees(EDGES[0])}` : i === EDGES.length ? `${rupees(EDGES.at(-1))} or more` : `${roundR(EDGES[i - 1])} to ${roundR(EDGES[i])}`;

function compute(list) {
  const est = list.map((t) => t.estimate).filter((v) => v > 0);
  const bins = Array(EDGES.length + 1).fill(0);
  for (const v of est) bins[band(v)]++;
  // 24 months that end at the latest publish month (at most 12 months after today): portals publish some
  // dates in the future, and those stay visible, set apart after the "today" mark.
  const now = new Date(), cur = now.toISOString().slice(0, 7), mkey = (d) => d.toISOString().slice(0, 7);
  const cap = mkey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 12, 1)));
  const last = list.reduce((a, t) => (t.published && t.published.slice(0, 7) > a ? t.published.slice(0, 7) : a), cur);
  const end = last > cap ? cap : last, [ey, em] = end.split("-").map(Number);
  const months = Array.from({ length: 24 }, (_, i) => ({ m: mkey(new Date(Date.UTC(ey, em - 24 + i, 1))), n: 0 }));
  let future = 0, ahead = 0, earlier = 0, later = 0, undated = 0;
  for (const t of list) {
    if (!t.published) { undated++; continue; }
    const k = t.published.slice(0, 7), m = months.find((x) => x.m === k);
    if (k > cur) future++;
    if (new Date(t.published) > now) ahead++;
    m ? m.n++ : k < months[0].m ? earlier++ : later++;
  }
  return {
    est, bins, med: median(est), none: list.length - est.length,
    open: list.filter((t) => daysLeft(t) != null).length,
    buyers: group(list, (t) => (t.org || t.dept || "Buyer not given").trim()),
    states: group(list, stateOf),
    months, future, ahead, earlier, later, undated, cur,
  };
}

// ---- words
function text(p, first) {
  const k = rows.length, S = stats, sort = SORTS[p.get("sort") || "newest"];
  const fix = OP.fixNote ? OP.fixNote(first) : "";
  if (!k) {
    $("#lede").textContent = "No tenders match this search.";
    $("#cov").innerHTML = `Use fewer words, set Status to Any, or remove the dates.${fix ? " " + fix : ""}`;
    for (const id of ["value", "buyers", "states", "months", "list"]) $("#cap-" + id).textContent = "";
    return;
  }
  const top = S.states[0];
  const where = S.states.length === 1 ? `All ${plural(k, "tender", "tenders")} come from ${top.label}` : `Of these ${nf(k)} tenders, ${top.label} has the most (${nf(top.n)})`;
  const med = S.med != null ? `the median estimate is ${rupees(S.med)}` : "none has an estimate";
  const open = S.open ? `${nf(S.open)} ${S.open === 1 ? "is" : "are"} open now` : "none is open now";
  $("#lede").textContent = `${where}, ${med}, and ${open}.`;
  const all = k >= total;
  const scope = OP.static ? " in the public sample" : "";
  $("#cov").innerHTML = esc(all
    ? `These figures cover all ${plural(k, "matching tender", "matching tenders")}${scope}${OP.static ? ", not all of India" : " in the OpenProcure index"}.`
    : `These figures cover the ${nf(k)} ${sort} of ${nf(total)}${capped ? "+" : ""} matching tenders${scope}, not all of them${OP.static ? " and not all of India" : ""}.`)
    + (fix ? ` <span class="fix">${fix}</span>` : "");

  const big = S.bins.at(-1);
  $("#cap-value").textContent = S.est.length
    ? `${plural(S.est.length, "tender has", "tenders have")} an estimate; half are worth ${rupees(S.med)} or less.`
      + (S.none ? ` ${plural(S.none, "tender has", "tenders have")} no estimate and ${S.none === 1 ? "is" : "are"} not in the chart.` : "")
      + (big ? ` ${plural(big, "estimate is", "estimates are")} ₹1,000 crore or more: check ${big === 1 ? "it" : "them"} on the portal.` : "")
    : "No tender here has an estimate, so there is no chart.";
  const b = S.buyers[0];
  $("#cap-buyers").textContent = `${plural(S.buyers.length, "buyer", "buyers")}. The busiest is ${b.label}, with ${plural(b.n, "tender", "tenders")}.${S.buyers.length > 10 ? " The chart shows the top 10." : ""}`;
  $("#cap-states").textContent = S.states.length === 1 ? `All from ${top.label}.` : `${plural(S.states.length, "state", "states")}. ${top.label} has ${Math.round((100 * top.n) / k)}% of the tenders read.${S.states.length > 12 ? " The chart shows the top 12." : ""}`;
  const shown = S.months.reduce((a, m) => a + m.n, 0);
  const off = [S.earlier && `${nf(S.earlier)} published earlier`, S.later && `${nf(S.later)} dated more than a year ahead`, S.undated && `${nf(S.undated)} with no date`].filter(Boolean);
  $("#cap-months").textContent = `${plural(shown, "tender", "tenders")} in these 24 months.`
    + (S.ahead ? ` ${plural(S.ahead, "tender has", "tenders have")} a publish date after today, as the portal gives it.` : "")
    + (S.future ? ` Grey columns show months after this month.` : "")
    + (off.length ? ` Not in the chart: ${off.join(", ")}.` : "");
}

// ---- charts (SVG drawn at the container's real width, so text stays at its real size)
function svg(el, w, h, label) {
  el.innerHTML = "";
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", `0 0 ${w} ${h}`); s.setAttribute("width", w); s.setAttribute("height", h);
  s.setAttribute("role", "img"); s.setAttribute("aria-label", label);
  el.append(s); return s;
}
function add(parent, tag, attrs, txt) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (txt != null) e.textContent = txt;
  parent.append(e); return e;
}
// A bar with a 4px rounded data end and a square base.
function colPath(x, y, w, h) { const r = Math.min(4, w / 2, h); return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; }
function barPath(x, y, w, h) { const r = Math.min(4, h / 2, w); return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`; }
function ticks(max, n = 4) {
  if (max <= 0) return [0];
  const raw = max / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}
const width = (el) => Math.max(280, Math.floor(el.clientWidth));

function histogram() {
  const el = $("#c-value"), S = stats, w = width(el), narrow = w < 560;
  if (!S.est.length) { el.innerHTML = `<p class="nochart">No estimates to show.</p>`; return; }
  const m = { l: 36, r: 8, t: 30, b: 40 }, h = 260, pw = w - m.l - m.r, ph = h - m.t - m.b;
  const n = S.bins.length, slot = pw / n, top = ticks(Math.max(...S.bins)), ymax = top.at(-1);
  const s = svg(el, w, h, `Histogram of estimates in ${n} value bands on a log scale. The table below has the numbers.`);
  const y = (v) => m.t + ph - (v / ymax) * ph;
  for (const t of top) {
    add(s, "line", { x1: m.l, x2: w - m.r, y1: y(t), y2: y(t), class: t ? "grid" : "axis" });
    add(s, "text", { x: m.l - 6, y: y(t) + 4, class: "tick", "text-anchor": "end" }, nf(t));
  }
  S.bins.forEach((c, i) => {
    const g = add(s, "g", { "data-tip": `${bandName(i)}: ${plural(c, "tender", "tenders")}` });
    add(g, "rect", { x: m.l + i * slot, y: m.t, width: slot, height: ph, class: "hit" });
    if (c) add(g, "path", { d: colPath(m.l + i * slot + 1, y(c), slot - 2, m.t + ph - y(c)), class: "mk" });
  });
  // Decade ticks under the band edges: bins 1, 3, 5 ... start at ₹10,000, ₹1 lakh, ₹10 lakh ...
  const short = ["₹10k", "₹1L", "₹10L", "₹1Cr", "₹10Cr", "₹100Cr", "₹1,000Cr"];
  for (let d = 0; d <= 6; d++) {
    const x = m.l + (1 + 2 * d) * slot;
    add(s, "line", { x1: x, x2: x, y1: m.t + ph, y2: m.t + ph + 5, class: "axis" });
    if (2 * slot < 64 && d % 2 === 0) continue;  // narrow: label every other decade so the labels do not touch
    add(s, "text", { x, y: m.t + ph + 20, class: "tick", "text-anchor": "middle" }, narrow ? short[d] : rupees(EDGES[2 * d]).replace(" crore", " cr"));
  }
  add(s, "text", { x: m.l + pw / 2, y: h - 4, class: "tick", "text-anchor": "middle" }, "Estimate, log scale");
  // The median as one marked line, labelled in text ink.
  const lv = Math.log10(S.med), bx = S.med < EDGES[0] ? 0.5 : Math.min(n - 0.5, 1 + (lv - 4) * 2);
  const x = m.l + bx * slot;
  add(s, "line", { x1: x, x2: x, y1: m.t - 8, y2: m.t + ph, class: "med" });
  add(s, "text", { x: x + (x > w / 2 ? -6 : 6), y: m.t - 12, class: "lab", "text-anchor": x > w / 2 ? "end" : "start" }, `Median ${rupees(S.med)}`);
  table("#t-value", ["Estimate band", "Tenders"], S.bins.map((c, i) => [bandName(i), nf(c)]));
}

function hbars(sel, items, label, unit) {
  const el = $(sel), w = width(el), row = 46, h = items.length * row + 4;
  const s = svg(el, w, h, label), max = Math.max(...items.map((d) => d.n)), pw = w - 56;
  const chars = Math.floor(w / 7.4);
  items.forEach((d, i) => {
    const y0 = i * row, bw = Math.max(2, (d.n / max) * pw);
    const g = add(s, "g", { "data-tip": `${d.label}: ${plural(d.n, unit[0], unit[1])}${d.value ? `, estimates add up to ${rupees(d.value)}` : ""}` });
    add(g, "rect", { x: 0, y: y0, width: w, height: row, class: "hit" });
    add(g, "text", { x: 0, y: y0 + 16, class: "name" }, d.label.length > chars ? d.label.slice(0, chars - 1).trimEnd() + "…" : d.label);
    add(g, "path", { d: barPath(0, y0 + 24, bw, 12), class: d.other ? "mk other" : "mk" });
    add(g, "text", { x: bw + 6, y: y0 + 34, class: "val" }, nf(d.n));
  });
  add(s, "line", { x1: 0.5, x2: 0.5, y1: 20, y2: h, class: "axis" });
}

function columns() {
  const el = $("#c-months"), S = stats, w = width(el), m = { l: 36, r: 8, t: 22, b: 30 }, h = 240;
  const pw = w - m.l - m.r, ph = h - m.t - m.b, n = S.months.length, slot = pw / n, bw = Math.min(24, slot - 4);
  const max = Math.max(1, ...S.months.map((d) => d.n)), tk = ticks(max), ymax = tk.at(-1);
  const s = svg(el, w, h, "Columns of tenders per publish month, 24 months. The table below has the numbers.");
  const y = (v) => m.t + ph - (v / ymax) * ph;
  for (const t of tk) {
    add(s, "line", { x1: m.l, x2: w - m.r, y1: y(t), y2: y(t), class: t ? "grid" : "axis" });
    add(s, "text", { x: m.l - 6, y: y(t) + 4, class: "tick", "text-anchor": "end" }, nf(t));
  }
  const mname = (k, long) => new Date(k + "-01T00:00:00").toLocaleString("en-IN", { month: long ? "long" : "short", year: "numeric" });
  const jan = S.months.findIndex((d) => d.m.endsWith("-01"));
  const peak = S.months.reduce((a, d, i) => (d.n > S.months[a].n ? i : a), 0);
  S.months.forEach((d, i) => {
    const x = m.l + i * slot + (slot - bw) / 2;
    const g = add(s, "g", { "data-tip": `${mname(d.m, true)}: ${plural(d.n, "tender", "tenders")}` });
    add(g, "rect", { x: m.l + i * slot, y: m.t, width: slot, height: ph, class: "hit" });
    if (d.n) add(g, "path", { d: colPath(x, y(d.n), bw, m.t + ph - y(d.n)), class: d.m > S.cur ? "mk other" : "mk" });
    const [yy, mm] = d.m.split("-");
    if (mm === "01" || (i === 0 && (jan < 0 || jan * slot > 80))) add(s, "text", { x: m.l + i * slot + slot / 2, y: h - 8, class: "tick", "text-anchor": i === 0 ? "start" : "middle" }, i === 0 && mm !== "01" && w >= 560 ? mname(d.m) : yy);
  });
  // A "today" mark after the current month, when later months are in the window.
  const ci = S.months.findIndex((d) => d.m === S.cur);
  if (ci >= 0 && ci < n - 1) {
    const tx = m.l + (ci + 1) * slot;
    add(s, "line", { x1: tx, x2: tx, y1: m.t - 4, y2: m.t + ph, class: "axis" });
    add(s, "text", { x: tx + 4, y: m.t - 8, class: "tick" }, "Today");
  }
  // Label only the peak month.
  if (S.months[peak].n) add(s, "text", { x: m.l + peak * slot + slot / 2, y: y(S.months[peak].n) - 6, class: "lab", "text-anchor": peak > n - 3 ? "end" : "middle" }, nf(S.months[peak].n));
  if (S.months.some((d) => d.n && d.m > S.cur)) el.insertAdjacentHTML("beforeend", `<p class="lg"><span><i class="sw"></i>Published by today</span><span><i class="sw other"></i>Publish month after this month</span></p>`);
  table("#t-months", ["Month", "Tenders"], S.months.map((d) => [mname(d.m, true), nf(d.n)]));
}

function table(sel, head, body) {
  $(sel).innerHTML = `<table><thead><tr>${head.map((x, i) => `<th scope="col"${i ? ' class="num"' : ""}>${esc(x)}</th>`).join("")}</tr></thead>
    <tbody>${body.map((r) => `<tr>${r.map((c, i) => i ? `<td class="num">${esc(c)}</td>` : `<th scope="row">${esc(c)}</th>`).join("")}</tr>`).join("")}</tbody></table>`;
}
function fold(list, keep) {
  if (list.length <= keep) return list;
  const rest = list.slice(keep - 1);
  return [...list.slice(0, keep - 1), { label: `${rest.length} others`, n: rest.reduce((a, d) => a + d.n, 0), value: rest.reduce((a, d) => a + d.value, 0), other: true }];
}

function draw() {
  for (const id of ["value", "buyers", "states", "months"]) $("#s-" + id).hidden = !rows.length;
  $(".toc").hidden = !rows.length;
  if (!rows.length) return;
  histogram();
  const B = stats.buyers.slice(0, 10), St = fold(stats.states, 12);
  hbars("#c-buyers", B, "Bars of the top buyers by number of tenders. The table below has the numbers.", ["tender", "tenders"]);
  hbars("#c-states", St, "Bars of tenders per state. The table below has the numbers.", ["tender", "tenders"]);
  $("#c-states").style.setProperty("--h", `${St.length * 46 + 4}px`);
  $("#c-buyers").style.setProperty("--h", `${B.length * 46 + 4}px`);
  table("#t-buyers", ["Buyer", "Tenders", "Estimates added up"], stats.buyers.slice(0, 50).map((d) => [d.label, nf(d.n), d.value ? rupees(d.value) : ""]));
  table("#t-states", ["State", "Tenders", "Estimates added up"], stats.states.map((d) => [d.label, nf(d.n), d.value ? rupees(d.value) : ""]));
  columns();
}

// ---- the list of tenders, details open in place
function status(t) {
  const d = daysLeft(t);
  if (d != null) return `<span class="st open">${d === 0 ? "Closes today" : d === 1 ? "1 day left" : `${d} days left`}</span>`;
  if (t.stage === "Cancelled") return `<span class="st">Cancelled</span>`;
  if (t.winner || t.award_value != null) return `<span class="st">Awarded</span>`;
  return `<span class="st">Closed</span>`;
}
function list() {
  const k = rows.length, show = showAll ? rows : rows.slice(0, 20);
  $("#s-list").hidden = !k;
  $("#cap-list").textContent = k ? (k > show.length ? `The first ${show.length} of the ${nf(k)} tenders read, in the order you chose.` : `All ${plural(k, "tender", "tenders")} read, in the order you chose.`) : "";
  const fact = (a, b) => b === "" || b == null ? "" : `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`;
  $("#tl").innerHTML = show.map((t) => `<li><details>
    <summary><span class="tt">${esc(t.title || "Untitled tender")}</span>
      <span class="sub">${esc(t.org || t.dept || "")} <span aria-hidden="true">·</span> ${esc(stateOf(t))}</span>
      <span class="side">${t.estimate > 0 ? `<b>${rupees(t.estimate)}</b>` : ""}${status(t)}</span></summary>
    <div class="dx"><dl>${fact("Tender ID", t.tender_id)}${fact("Reference", t.ref_no)}${fact("Office", t.dept)}${fact("Category", [t.category, t.product].filter(Boolean).join(", "))}
      ${fact("Location", t.location)}${fact("Published", fmtDate(t.published, true))}${fact("Bids close", fmtDate(t.closing, true))}${fact("EMD", rupees(t.emd))}
      ${fact(t.source === "gem" ? "L1 offer" : "Award", rupees(t.award_value))}${fact("Bids", t.bids)}</dl>
      ${/^https?:\/\//.test(t.url || "") ? `<p><a href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal<span class="sr"> (new tab)</span></a></p>` : ""}</div>
  </details></li>`).join("");
  $("#all").hidden = showAll || k <= 20;
  $("#all").textContent = `Show all ${nf(k)} tenders read`;
}

// ---- hover readout for marks; the tables carry the same numbers for keyboard and screen readers
const tip = $("#tip");
document.addEventListener("pointermove", (e) => {
  const g = e.target.closest?.("[data-tip]");
  if (!g) { tip.hidden = true; return; }
  tip.textContent = g.dataset.tip; tip.hidden = false;
  const r = tip.getBoundingClientRect(), x = Math.min(innerWidth - r.width - 8, e.clientX + 14), y = e.clientY - r.height - 12;
  tip.style.translate = `${Math.max(8, x)}px ${y < 8 ? e.clientY + 18 : y}px`;
});

$("#f").addEventListener("submit", (e) => {
  e.preventDefault();
  const p = new URLSearchParams();
  for (const [k, v] of new FormData($("#f"))) if (v) p.append(k, v);
  history.pushState(null, "", p.toString() ? `?${p}` : location.pathname);
  run();
});
$("#all").onclick = () => { showAll = true; list(); $("#tl li:nth-child(21) summary")?.focus(); };
addEventListener("popstate", run);
// Wide screens show every filter; on a phone they fold under "Filters" so the report starts on the first screen.
const wide = matchMedia("(min-width: 900px)");
$("#fl").open = wide.matches;
wide.addEventListener("change", () => { $("#fl").open = wide.matches; });
let lastW = 0;
new ResizeObserver(([e]) => { const w = Math.round(e.contentRect.width); if (stats && rows.length && w !== lastW) { lastW = w; draw(); } }).observe($("#report"));

OP.meta().then((m) => {
  meta = m;
  $("#state").insertAdjacentHTML("beforeend", [...new Set(m.sources.map((s) => s.state).filter(Boolean))].sort().map((s) => `<option>${esc(s)}</option>`).join(""));
  $("#category").insertAdjacentHTML("beforeend", m.categories.map((c) => `<option>${esc(c)}</option>`).join(""));
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${nf(m.sample)} tenders. The full index runs on the S1D Labs server.`; }
  run();
}).catch((e) => { $("#lede").textContent = "The tender index did not load."; $("#cov").textContent = `${e.message}. Load the page again.`; });
