// Design N "Buyers": a search lands on the government offices (the `org` field) whose tenders match, busiest first.
// ?org=<exact buyer name> opens that buyer's record. Every figure counts only the rows this page reads:
// up to PAGES pages of SIZE rows, and the page says so.
const PAGES = 3, SIZE = 100, NS = "http://www.w3.org/2000/svg";
let meta = null;

const nf = (n) => Number(n).toLocaleString("en-IN");
const plural = (n, one, many) => `${nf(n)} ${n === 1 ? one : many}`;
const stateOf = (t) => meta.sources.find((s) => s.source === t.source)?.state || "";
const portalOf = (t) => meta.sources.find((s) => s.source === t.source)?.label || t.source;
const isOpen = (t) => t.closing && ist(t.closing) >= Date.now();
const where = (sample) => (sample ? "in the sample" : "in the index");
function median(a) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
function counts(list, fn) {
  const m = new Map();
  for (const t of list) { const k = fn(t); if (k) m.set(k, (m.get(k) || 0) + 1); }
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
const href = (o) => { const p = new URLSearchParams(location.search); p.delete("exact"); for (const k in o) o[k] ? p.set(k, o[k]) : p.delete(k); return "?" + p; };

// Up to PAGES pages of one search. Returns a new object: OP's cached answers stay unchanged.
async function read(params) {
  const q = new URLSearchParams(params); q.set("size", SIZE); q.set("page", 1);
  const first = await OP.search(q);
  const n = Math.min(PAGES, Math.ceil(first.total / SIZE));
  const rest = await Promise.all(Array.from({ length: Math.max(0, n - 1) }, (_, i) => { const x = new URLSearchParams(q); x.set("page", i + 2); return OP.search(x); }));
  return { ...first, rows: first.rows.concat(...rest.map((d) => d.rows)) };
}

function failed(e, what) {
  $("#view").innerHTML = `<div class="state"><h1>The ${what} did not load</h1><p>The server answered: ${esc(e.message || "no answer")}. Check the connection, then search again.</p></div>`;
  $("#view").removeAttribute("aria-busy");
}

// ---- the list of buyers
function skeletonList() {
  $("#view").setAttribute("aria-busy", "true");
  $("#view").innerHTML = `<div class="lede sk-line w60"></div><div class="sheet">${"<div class='sk-row'><span></span><span></span></div>".repeat(8)}</div>`;
}

function profileLine(list) {
  const est = list.map((t) => t.estimate).filter((v) => v > 0), med = median(est);
  const st = counts(list, stateOf), cat = counts(list, (t) => t.category);
  return [med != null && `median estimate ${rupees(med)}`, cat[0] && cat[0][0], st.slice(0, 2).map((s) => s[0]).join(", ")]
    .filter(Boolean).map(esc).join(" · ");
}

async function buyers(p, preset) {
  const q = (p.get("q") || "").trim(), st = p.get("state");
  let d, openRows = null;
  if (preset) d = preset;
  else {
    skeletonList();
    const s = new URLSearchParams({ sort: "newest" });
    if (q) s.set("q", q);
    if (st) s.set("state", st);
    if (p.get("exact")) s.set("exact", "1");
    const o = new URLSearchParams(s); o.set("sort", "closing"); o.set("size", SIZE);   // open ones, counted apart from the newest
    try { [d, { rows: openRows }] = await Promise.all([read(s), OP.search(o)]); } catch (e) { return failed(e, "buyers"); }
  }
  const groups = new Map();
  for (const t of d.rows) { const k = t.org || "Buyer not named"; (groups.get(k) || groups.set(k, []).get(k)).push(t); }
  const list = [...groups].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const words = [q && `“${esc(d.fixed ? d.fixed.to : q)}”`, st && esc(st), preset && `a buyer name that contains “${esc(p.get("org"))}”`].filter(Boolean).join(", ");
  const all = d.rows.length >= d.total, of = d.capped ? `more than ${nf(d.total)}` : nf(d.total);
  document.title = `${q ? q + ": " : ""}buyers: OpenProcure`;
  if (!d.rows.length) {
    $("#view").removeAttribute("aria-busy");
    $("#view").innerHTML = `<div class="state"><h1>No buyer found</h1><p>No tender ${where(OP.static)} matches ${words || "this search"}. Check the spelling, or use one short word such as <a href="${esc(href({ q: "road", state: "", org: "" }))}">road</a>.</p></div>`;
    return;
  }
  const lede = preset
    ? `No buyer is named exactly “${esc(p.get("org"))}”. These ${plural(list.length, "buyer", "buyers")} have it in their name.`
    : all
      ? `<b>${plural(list.length, "buyer", "buyers")}</b> published the ${plural(d.total, "tender", "tenders")} ${words ? "that match " + words : where(OP.static)}.`
      : `<b>${plural(list.length, "buyer", "buyers")}</b> published the newest ${nf(d.rows.length)} of ${of} tenders ${words ? "that match " + words : where(OP.static)}.`;
  const openOf = (name, ts) => (openRows ? openRows.filter((t) => t.org === name) : ts.filter(isOpen)).length;
  const show = 40;
  const row = ([name, ts], i) => `<tr${i >= show ? " hidden" : ""}><td class="sl">${i + 1}</td>
    <th scope="row"><a href="${esc(href({ org: name }))}">${esc(name)}</a><span class="pl">${profileLine(ts)}</span></th>
    <td class="n">${nf(ts.length)}</td>${((k) => `<td class="n${k ? "" : " zero"}">${k ? `<span class="open-mark">${nf(k)}</span>` : 0}</td>`)(openOf(name, ts))}</tr>`;
  $("#view").innerHTML = `
    <h1 class="lede">${lede}</h1>
    ${OP.fixNote(d) ? `<p class="fix">${OP.fixNote(d)}</p>` : ""}
    <p class="cover">${all || preset ? "" : `Tenders: the count in these ${nf(d.rows.length)} newest. `}${openRows ? `Open now: the count in the ${openRows.length >= SIZE ? `first ${SIZE} ` : ""}open tenders that match. ` : ""}Open a buyer to read its full record.</p>
    <div class="sheet">
      <table class="reg">
        <caption class="sr">Buyers, the most tenders first</caption>
        <thead><tr><th scope="col" class="sl">Sl. No.</th><th scope="col">Buyer and its profile in these tenders</th><th scope="col" class="n">Tenders</th><th scope="col" class="n">Open now</th></tr>
        <tr class="colno" aria-hidden="true"><td>(1)</td><td>(2)</td><td class="n">(3)</td><td class="n">(4)</td></tr></thead>
        <tbody>${list.map(row).join("")}</tbody>
      </table>
      ${list.length > show ? `<button type="button" class="more" id="more">Show all ${nf(list.length)} buyers</button>` : ""}
    </div>`;
  $("#view").removeAttribute("aria-busy");
  $("#more")?.addEventListener("click", (e) => { $("#view").querySelectorAll("tr[hidden]").forEach((r) => (r.hidden = false)); e.target.remove(); });
}

// ---- one buyer
function skeletonBuyer(name) {
  $("#view").setAttribute("aria-busy", "true");
  $("#view").innerHTML = `<div class="cover-band"><p class="back sk-line w30"></p><h1 class="buyer">${esc(name)}</h1><p class="sub sk-line w60"></p></div>
    <div class="sheet ledger-sk">${"<div class='sk-row'><span></span><span></span></div>".repeat(7)}</div>`;
}

async function buyer(p) {
  const name = p.get("org").trim();
  if (name.length < 3) { $("#view").innerHTML = `<div class="state"><h1>The buyer name is too short</h1><p>Use at least three letters of the buyer's name.</p></div>`; return; }
  skeletonBuyer(name);
  const base = { org: name };
  let all, open, won;
  try {
    [all, open, won] = await Promise.all([
      read(new URLSearchParams({ ...base, sort: "newest" })),
      OP.search(new URLSearchParams({ ...base, sort: "closing", size: SIZE })),
      OP.search(new URLSearchParams({ ...base, status: "awarded", sort: "newest", size: SIZE })),
    ]);
  } catch (e) { return failed(e, "buyer's record"); }
  const mine = (t) => t.org === name;
  const R = all.rows.filter(mine), O = open.rows.filter(mine), A = won.rows.filter(mine);
  if (!R.length) return buyers(p, all);   // no exact name: list the buyers whose names contain it
  document.title = `${name}: OpenProcure buyers`;
  const q = p.get("q"), complete = all.rows.length >= all.total;
  const back = q || p.get("state") ? `Back to buyers for ${[q && `“${esc(q)}”`, p.get("state") && esc(p.get("state"))].filter(Boolean).join(", ")}` : "All buyers";
  const dept = counts(R, (t) => t.dept)[0], states = counts(R, stateOf), cats = counts(R, (t) => t.category);
  const est = R.map((t) => t.estimate).filter((v) => v > 0), med = median(est);
  const pub = R.map((t) => t.published).filter(Boolean).sort();
  const awarded = R.filter((t) => t.award_value != null || t.winner).length;
  const pct = (n) => `${Math.round((100 * n) / R.length)}%`;
  const readNote = complete
    ? `All ${plural(R.length, "tender", "tenders")} ${where(OP.static)} that name this buyer.`
    : R.length === all.rows.length
      ? `This page reads the newest ${nf(R.length)} of the ${all.capped ? "more than " : ""}${nf(all.total)} tenders of this buyer. The figures below count those ${nf(R.length)}.`
      : `This page reads the newest ${nf(all.rows.length)} of ${all.capped ? "more than " : ""}${nf(all.total)} tenders whose buyer name contains this name. The figures below count the ${nf(R.length)} that name this buyer exactly.`;
  const leader = (k, v, note) => `<div class="li"><dt>${k}</dt><dd>${v}${note ? `<small>${note}</small>` : ""}</dd></div>`;
  const openList = O.length
    ? `<ol class="closing">${O.slice(0, 12).map((t) => { const dl = daysLeft(t); return `<li><span class="when"><b>${esc(fmtDate(t.closing, true))}</b>${dl == null ? "" : dl === 0 ? "Closes today" : `In ${plural(dl, "day", "days")}`}</span>${tenderLink(t)}</li>`; }).join("")}</ol>${O.length > 12 ? `<p class="cover">${nf(O.length - 12)} more open tenders: see the list of all tenders below.</p>` : ""}`
    : `<p class="quiet">No tender of this buyer is open ${where(OP.static)} now.</p>`;
  const winner = !OP.static;   // the static sample holds no winner names
  const awards = A.slice().sort((a, b) => (b.awarded_on || "").localeCompare(a.awarded_on || "")).slice(0, 10);
  const awardTable = awards.length ? `<div class="scroll"><table class="reg awards">
      <thead><tr><th scope="col">Awarded on</th><th scope="col">Tender</th><th scope="col" class="n">Award value</th>${winner ? '<th scope="col">Winner</th>' : ""}</tr>
      <tr class="colno" aria-hidden="true"><td>(1)</td><td>(2)</td><td class="n">(3)</td>${winner ? "<td>(4)</td>" : ""}</tr></thead>
      <tbody>${awards.map((t) => `<tr><td class="d">${esc(fmtDate(t.awarded_on)) || "Not given"}</td><th scope="row">${tenderLink(t)}</th><td class="n">${t.award_value != null ? esc(rupees(t.award_value)) : "Not given"}</td>${winner ? `<td>${esc(t.winner || "Not given")}</td>` : ""}</tr>`).join("")}</tbody></table></div>
      <p class="cover">An award value is the value in the portal's award notice, not money spent.${winner ? "" : " This preview has no winner names: the full index on the S1D Labs server shows them."}</p>`
    : `<p class="quiet">No award notice of this buyer is ${where(OP.static)}.</p>`;

  $("#view").innerHTML = `
    <div class="cover-band">
      <p class="back"><a href="${esc(href({ org: "" }))}">${back}</a></p>
      <h1 class="buyer">${esc(name)}</h1>
      <p class="sub">${[dept && dept[0] !== name && esc(dept[0]), states.map((s) => esc(s[0])).join(", ")].filter(Boolean).join(" · ")}</p>
    </div>
    <p class="cover">${readNote}${OP.static ? " The full index on the S1D Labs server holds more." : ""}</p>
    <section class="sheet" aria-labelledby="h-led">
      <h2 id="h-led">The record</h2>
      <dl class="ledger">
        ${leader("Tenders published", complete ? nf(R.length) : `${nf(R.length)} or more`, complete ? "" : `counted in the newest ${nf(all.rows.length)} read`)}
        ${leader("Open now", `<span class="open-mark">${O.length >= SIZE ? "at least " : ""}${nf(O.length)}</span>`, O[0] ? `next closes ${esc(fmtDate(O[0].closing))}` : "")}
        ${leader("Typical estimate", med != null ? esc(rupees(med)) : "Not given", med != null ? `median of ${plural(est.length, "tender", "tenders")} with an estimate` : "no tender gives an estimate")}
        ${est.length > 1 ? leader("Range of estimates", `${esc(rupees(Math.min(...est)))} to ${esc(rupees(Math.max(...est)))}`, "as the portals publish them") : ""}
        ${leader("Tenders with an award", nf(awarded), pct(awarded) + " of the tenders read")}
        ${pub.length ? leader("Published", `${esc(fmtDate(pub[0]))} to ${esc(fmtDate(pub[pub.length - 1]))}`) : ""}
        ${leader("Portals", counts(R, portalOf).map((s) => esc(s[0])).join(", "))}
      </dl>
      <div class="twin">
        <div><h3>Categories</h3><dl class="ledger small">${cats.map(([k, n]) => leader(esc(k), nf(n), pct(n))).join("") || "<p class='quiet'>Not given</p>"}</dl></div>
        <div><h3>Places</h3><dl class="ledger small">${counts(R, (t) => t.location).slice(0, 6).map(([k, n]) => leader(esc(k), nf(n))).join("") || "<p class='quiet'>Not given</p>"}</dl></div>
      </div>
    </section>
    <section class="sheet" aria-labelledby="h-time">
      <h2 id="h-time">Tenders by month published</h2>
      <div id="chart"></div>
    </section>
    <section class="sheet" aria-labelledby="h-open">
      <h2 id="h-open">Open now, by closing date</h2>
      ${openList}
    </section>
    <section class="sheet" aria-labelledby="h-won">
      <h2 id="h-won">Latest awards</h2>
      ${awardTable}
    </section>
    <section class="sheet" aria-labelledby="h-all">
      <h2 id="h-all">All tenders read, newest first</h2>
      <ol class="tenders" id="tenders"></ol>
      <button type="button" class="more" id="more" hidden>Show 20 more</button>
    </section>`;
  $("#view").removeAttribute("aria-busy");
  chart(R, complete);
  let shown = 0;
  const more = () => {
    $("#tenders").insertAdjacentHTML("beforeend", R.slice(shown, shown + 20).map(item).join(""));
    shown += 20; $("#more").hidden = shown >= R.length;
  };
  $("#more").addEventListener("click", more); more();
}

function tenderLink(t) {
  return `<a class="tl" href="${esc(t.url || "#")}" rel="noopener" target="_blank">${esc(t.title || t.tender_id)}<span class="sr"> (opens the portal page)</span></a>`;
}
function item(t) {
  const f = (k, v) => (v ? `<div><dt>${k}</dt><dd>${v}</dd></div>` : "");
  return `<li><details><summary><span class="t">${esc(t.title || t.tender_id)}</span><span class="m">${esc(fmtDate(t.published))}${t.estimate > 0 ? " · " + esc(rupees(t.estimate)) : ""}${isOpen(t) ? ' · <span class="open-mark">open</span>' : ""}</span></summary>
    <dl class="facts">${f("Tender ID", esc(t.tender_id))}${f("Reference", esc(t.ref_no))}${f("Department", esc(t.dept))}${f("Place", esc(t.location))}
    ${f("Category", esc([t.category, t.tender_type].filter(Boolean).join(", ")))}${f("Stage", esc(t.stage))}${f("Closing", esc(fmtDate(t.closing, true)))}
    ${f("Estimate", t.estimate != null ? esc(rupees(t.estimate)) : "")}${f("EMD", t.emd != null ? esc(rupees(t.emd)) : "")}
    ${f("Award value", t.award_value != null ? esc(rupees(t.award_value)) : "")}${f("Portal", esc(portalOf(t)))}</dl>
    ${t.url ? `<p><a href="${esc(t.url)}" rel="noopener" target="_blank">Open the notice on the portal</a></p>` : ""}</details></li>`;
}

// Tenders per month: single-series columns, hand-written SVG, the last 24 months that hold tenders.
function chart(R, complete) {
  const by = new Map();
  for (const t of R) if (t.published) { const k = t.published.slice(0, 7); by.set(k, (by.get(k) || 0) + 1); }
  const box = $("#chart");
  if (!by.size) { box.innerHTML = "<p class='quiet'>No tender gives a publication date.</p>"; return; }
  const keys = [...by.keys()].sort(), last = keys[keys.length - 1];
  const months = [];
  for (let [y, m] = last.split("-").map(Number), i = 0; i < 24; i++) { months.unshift(`${y}-${String(m).padStart(2, "0")}`); if (--m === 0) { m = 12; y--; } }
  while (months.length > 6 && !by.get(months[0])) months.shift();   // start at the first month with tenders
  const before = keys.filter((k) => k < months[0]).reduce((s, k) => s + by.get(k), 0);
  const vals = months.map((k) => by.get(k) || 0), max = Math.max(...vals);
  const step = max <= 5 ? 1 : max <= 10 ? 2 : max <= 25 ? 5 : max <= 50 ? 10 : max <= 100 ? 20 : 50, top = Math.ceil(max / step) * step;
  const W = Math.max(300, Math.round(box.clientWidth) || 720), H = 200, L = 34, B = 26, T = 12, band = (W - L) / months.length, bw = Math.min(24, band - 2);
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const label = (k) => new Date(k + "-01T00:00:00").toLocaleString("en-IN", { month: "short", year: "numeric" });
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="group" aria-label="Tenders by month published, ${label(months[0])} to ${label(last)}">`;
  for (let v = 0; v <= top; v += step) svg += `<line class="grid" x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="tick" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  months.forEach((k, i) => {
    const v = vals[i], x = L + i * band + (band - bw) / 2, yy = y(v), base = y(0), r = Math.min(4, base - yy);
    const d = v ? `M${x},${base}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + bw - r}Q${x + bw},${yy} ${x + bw},${yy + r}V${base}Z` : "";
    svg += `<g class="col" tabindex="0" role="img" aria-label="${label(k)}: ${plural(v, "tender", "tenders")}" data-tip="${label(k)}: ${plural(v, "tender", "tenders")}">
      <rect class="hit" x="${L + i * band}" y="${T}" width="${band}" height="${H - T - B}"/>${d ? `<path d="${d}"/>` : ""}</g>`;
    const room = Math.ceil(56 / band);   // a month label needs about 56 px
    if (i === 0 || i === months.length - 1 || (k.endsWith("-01") && i >= room && i <= months.length - 1 - room))
      svg += `<text class="tick" x="${L + i * band + band / 2}" y="${H - 8}" text-anchor="middle">${label(k)}</text>`;
    if (v === max && vals.indexOf(max) === i) svg += `<text class="val" x="${x + bw / 2}" y="${yy - 4}" text-anchor="middle">${v}</text>`;
  });
  svg += "</svg>";
  const notes = [before && `${plural(before, "tender", "tenders")} published before ${label(months[0])} are not drawn.`,
    !complete && "Only the newest tenders read: earlier months can be short."].filter(Boolean).join(" ");
  box.innerHTML = `<div class="plot">${svg}<div class="tip" id="tip" hidden></div></div>${notes ? `<p class="cover">${notes}</p>` : ""}
    <details class="numbers"><summary>Show the numbers</summary><table class="reg"><thead><tr><th scope="col">Month</th><th scope="col" class="n">Tenders</th></tr></thead>
    <tbody>${months.map((k, i) => `<tr><td>${label(k)}</td><td class="n">${vals[i]}</td></tr>`).join("")}</tbody></table></details>`;
  const tip = $("#tip"), plot = box.querySelector(".plot");
  const showTip = (g) => {
    tip.textContent = g.dataset.tip; tip.hidden = false;
    const a = g.getBoundingClientRect(), b = plot.getBoundingClientRect();
    tip.style.left = `${Math.min(Math.max(a.left - b.left + a.width / 2, 60), b.width - 60)}px`;
  };
  box.querySelectorAll(".col").forEach((g) => {
    g.addEventListener("pointerenter", () => showTip(g)); g.addEventListener("focus", () => showTip(g));
    g.addEventListener("pointerleave", () => (tip.hidden = true)); g.addEventListener("blur", () => (tip.hidden = true));
  });
}

// ---- routing
function route() {
  const p = new URLSearchParams(location.search);
  $("#q").value = p.get("q") || ""; $("#state").value = p.get("state") || "";
  p.get("org") ? buyer(p) : buyers(p);
}
$("#find").addEventListener("submit", (e) => {
  e.preventDefault();
  const p = new URLSearchParams();
  if ($("#q").value.trim()) p.set("q", $("#q").value.trim());
  if ($("#state").value) p.set("state", $("#state").value);
  history.pushState(null, "", "?" + p);
  route(); $("#main").focus();
});
document.addEventListener("click", (e) => {
  const a = e.target.closest("#view a[href^='?']");
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault(); history.pushState(null, "", a.getAttribute("href")); route(); scrollTo(0, 0); $("#main").focus({ preventScroll: true });
});
addEventListener("popstate", route);

(async () => {
  try { meta = await OP.meta(); } catch (e) { return failed(e, "data"); }
  const states = [...new Set(meta.sources.map((s) => s.state).filter(Boolean))].sort();
  $("#state").insertAdjacentHTML("beforeend", states.map((s) => `<option>${esc(s)}</option>`).join(""));
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${nf(meta.sample)} tenders. The full index runs on the S1D Labs server.`; }
  route();
})();
