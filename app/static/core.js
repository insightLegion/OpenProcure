// Shared by the A, B and C designs: formatting, and data from the live API (on the box) or from a static
// sample (on GitHub Pages, where there is no API). Load it before a design's own script.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ₹ in Indian units: 4,20,00,000 -> "₹4.2 crore"
function rupees(n) {
  if (n == null) return "";
  const two = (x) => x.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (n >= 1e7) return `₹${two(n / 1e7)} crore`;
  if (n >= 1e5) return `₹${two(n / 1e5)} lakh`;
  return "₹" + Number(n).toLocaleString("en-IN");
}
// Portal times are Indian time without a zone ("2026-12-21T15:00:00"); read and show them as Indian time in every browser.
const ist = (s) => new Date(/Z|[+-]\d\d:\d\d$/.test(s) ? s : s.length === 10 ? s + "T00:00:00+05:30" : s + "+05:30");
const fmtDate = (s, time) => s ? ist(s).toLocaleString("en-IN", time
  ? { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }
  : { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "";
function ago(s) {
  const m = Math.round((Date.now() - ist(s)) / 60000);
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}
const daysLeft = (t) => t.closing && ist(t.closing) > Date.now() ? Math.floor((ist(t.closing) - Date.now()) / 864e5) : null;

const OP = (() => {
  const root = new URL(".", document.currentScript.src);   // the site root, also under github.io/<repo>/
  const api = (path) => new URL("api/" + path, root).href;
  let snap = null, mode = null;

  async function json(url, init) {
    const r = await fetch(url, init);
    if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).detail?.[0]?.msg || r.statusText), { status: r.status });
    return r.json();
  }
  // Live GETs are kept for a minute: Back, Forward and designs that ask for many counts do not wait twice.
  const memo = new Map();
  function cached(url) {
    const hit = memo.get(url);
    if (hit && hit.t > Date.now() - 60e3) return hit.p;
    const p = json(url);
    memo.set(url, { t: Date.now(), p });
    p.catch(() => memo.delete(url));
    if (memo.size > 300) memo.delete(memo.keys().next().value);
    return p;
  }
  // The live API answers /api/meta; GitHub Pages does not, so the design falls back to data/sample.json.
  async function load() {
    if (mode) return;
    try { await json(api("health")); mode = "live"; return; } catch { mode = "static"; }
    const s = await json(new URL("data/sample.json", root));
    const rows = s.rows.map((r) => Object.fromEntries(s.cols.map((c, i) => [c, r[i]])));
    for (const t of rows) t._hay = " " + [t.title, t.org, t.dept, t.location, t.ref_no, t.product].join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ") + " ";
    const vocab = new Map();   // word -> number of tenders with it, for spelling fixes
    for (const t of rows) for (const w of new Set(t._hay.split(" "))) if (w.length >= 3 && !/\d/.test(w)) vocab.set(w, (vocab.get(w) || 0) + 1);
    snap = { meta: s.meta, rows, vocab };
  }

  const STOP = new Set(["a", "an", "and", "at", "by", "for", "from", "in", "of", "on", "or", "the", "to", "with"]);   // as app/main.py
  const ID = /^\d{4}_[A-Za-z0-9]+_\d+_\d+$/;   // a tender ID: exact match, never spelling-fixed
  const ORDER = {
    newest: (a, b) => (b.published || "").localeCompare(a.published || ""),
    closing: (a, b) => (a.closing || "~").localeCompare(b.closing || "~"),
    value: (a, b) => (b.estimate ?? -1) - (a.estimate ?? -1),
    awarded: (a, b) => (b.award_value ?? -1) - (a.award_value ?? -1),
    updated: (a, b) => (b.scraped_at || "").localeCompare(a.scraped_at || ""),
  };
  // The same filters as app/main.py where_clause, over the sample in memory.
  function search(p) {
    const q = (p.get("q") || "").trim(), now = Date.now(), open = (t) => t.closing && ist(t.closing) >= now;
    const all = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [], some = all.filter((w) => !STOP.has(w));
    const words = some.length ? some : all;
    const states = p.getAll("state"), sources = p.getAll("source"), cats = p.getAll("category");
    const inState = new Set(snap.meta.sources.filter((s) => states.includes(s.state)).map((s) => s.source));
    const status = p.get("status") || "all", sort = p.get("sort") || "newest";
    const num = (k) => p.get(k) ? Number(p.get(k)) : null, min = num("min_value"), max = num("max_value");
    const has = (s, k) => !p.get(k) || (s || "").toLowerCase().includes(p.get(k).toLowerCase());
    const pf = p.get("published_from"), pt = p.get("published_to"), since = p.get("since");
    const rows = snap.rows.filter((t) =>
      (!q || (ID.test(q) ? t.tender_id === q : words.every((w) => t._hay.includes(" " + w)))) &&
      (!sources.length || sources.includes(t.source)) && (!states.length || inState.has(t.source)) &&
      (!cats.length || cats.includes(t.category)) &&
      (status === "open" || sort === "closing" ? open(t)
        : status === "closed" ? t.closing && !open(t) && !t.winner && t.award_value == null && t.stage !== "Cancelled"
        : status === "awarded" ? t.winner || t.award_value != null
        : status === "cancelled" ? t.stage === "Cancelled" : true) &&
      (min == null || t.estimate >= min) && (max == null || (t.estimate != null && t.estimate <= max)) &&
      (!pf || (t.published || "") >= pf) && (!pt || (t.published && t.published.slice(0, 10) <= pt)) &&
      has(t.org, "org") && has(t.winner, "winner") && (!since || t.scraped_at > since));
    rows.sort((a, b) => ORDER[sort](a, b) || a.tender_id.localeCompare(b.tender_id));
    const page = Number(p.get("page") || 1), size = Number(p.get("size") || 25);
    return { total: rows.length, capped: false, page, size, rows: rows.slice((page - 1) * size, page * size) };
  }

  // Spelling fix, the same rules as spell() in app/main.py: each misspelt word -> the nearest far commoner word.
  function osa(a, b) {   // edit distance; two neighbouring letters swapped count as one edit
    const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i * j ? 0 : i + j));
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  }
  function spell(q) {
    let changed = false;
    const out = (q.toLowerCase().match(/[\p{L}\p{N}_]+/gu) || []).map((w) => {
      if (w.length < 3 || !/^\p{L}+$/u.test(w)) return w;
      const own = snap.vocab.get(w) || 0;
      let best = null;
      for (const [v, n] of snap.vocab) {
        if (n < 20 * own || v === w) continue;      // a known word changes only for a far commoner one
        if (v.startsWith(w)) return w;              // still being typed
        if (Math.abs(v.length - w.length) > 2) continue;
        const dist = osa(w, v);
        if (!best || dist < best[0] || (dist === best[0] && n > best[1])) best = [dist, n, v];
      }
      if (!best || best[0] > (w.length <= 4 ? 1 : 2)) return w;
      changed = true;
      return best[2];
    });
    return changed ? out.join(" ") : null;
  }

  return {
    get static() { return mode === "static"; },
    api,
    async meta() { await load(); return snap ? snap.meta : cached(api("meta")); },
    async search(p) {
      await load();
      if (!snap) return cached(api(`search?${p}`));
      p = new URLSearchParams(p);
      const d = search(p), q = (p.get("q") || "").trim(), to = q && !p.get("exact") && !ID.test(q) && spell(q);
      if (to) { p.set("q", to); const d2 = search(p); if (d2.total) return { ...d2, fixed: { from: q, to } }; }
      return d;
    },
    // "Showing results for road. Search for raod instead": the line to show when a search result was spelling-fixed.
    // href: the link that repeats the search as typed; by default the page's query string with q = the original and exact=1.
    fixNote(d, href) {
      if (!d.fixed) return "";
      if (!href) { const p = new URLSearchParams(location.search); p.set("q", d.fixed.from); p.set("exact", "1"); p.delete("page"); href = "?" + p; }
      return `Showing results for <b>${esc(d.fixed.to)}</b>. <a href="${esc(href)}">Search for “${esc(d.fixed.from)}” instead</a>`;
    },
    async tender(src, id) {
      await load();
      if (snap) { const t = snap.rows.find((r) => r.source === src && r.tender_id === id); return t && { ...t, bids_list: [], details: {} }; }
      try { return await cached(api(`tender/${encodeURIComponent(src)}/${encodeURIComponent(id)}`)); } catch (e) { if (e.status === 404) return null; throw e; }
    },
    // AI, on the live API only (meta.ai is true when the server has a key). Static mode: null.
    // analyze(words, data): a short analysis of the result `data` that the page shows -> { text, model }.
    async analyze(query, d) {
      await load();
      if (snap) return null;
      return json(api("analyze"), { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, total: d.total, capped: d.capped, rows: d.rows.slice(0, 100) }) });
    },
    // ask("road works in Assam over 1 crore") -> { params: "q=road&state=Assam&min_value=10000000", explain }.
    async ask(text) { await load(); return snap ? null : cached(api(`ask?text=${encodeURIComponent(text)}`)); },
  };
})();

// Every design, for the switcher that core.js puts into each <nav class="designs">. A is the design in use (8 Dec 2026);
// the others are archived: they still work, but get no new features. C was deleted.
const DESIGNS = [["", "A", "Index"], ["b/", "B", "Calm"], ["d/", "D", "Notice"], ["e/", "E", "Map"],
  ["f/", "F", "Deadlines"], ["g/", "G", "Guided"], ["h/", "H", "Reader"], ["i/", "I", "Report"], ["j/", "J", "Phone"],
  ["k/", "K", "Stages"], ["l/", "L", "Value bands"], ["m/", "M", "Large print"], ["n/", "N", "Buyers"],
  ["o/", "O", "Watchlist"], ["p/", "P", "Ask"], ["q/", "Q", "Hindi"]];
// The switcher: Prev, a strip of letters that slides sideways on a phone, Next. Each design styles the links.
{
  const root = new URL(".", document.currentScript.src);
  const css = document.createElement("style");
  css.textContent = `nav.designs{min-width:0;max-width:100%}
.ds-row{display:flex;align-items:center;gap:.5em;min-width:0;max-width:100%;flex:1 1 auto}
.ds-strip{display:flex;gap:.3em;overflow-x:auto;min-width:0;scroll-snap-type:x proximity;scrollbar-width:thin;padding:.2em .1em;overscroll-behavior-x:contain}
.ds-strip a,.ds-row>a,.ds-row>span[aria-disabled]{flex:none;scroll-snap-align:center;white-space:nowrap}
.ds-row>span[aria-disabled]{opacity:.45}`;
  document.head.prepend(css);   // first, so a design's own CSS wins where both set the same thing
  const fill = () => document.querySelectorAll("nav.designs").forEach((nav) => {
    const paths = DESIGNS.map(([path]) => new URL(path, root).pathname);
    const at = paths.indexOf(location.pathname);
    const step = (i, text, rel) => i >= 0 && i < DESIGNS.length && at >= 0
      ? `<a data-design rel="${rel}" href="${paths[i]}" title="${DESIGNS[i][1]} ${DESIGNS[i][2]}">${text}</a>`
      : `<span aria-disabled="true">${text}</span>`;
    nav.innerHTML = `<span class="ds-row">${step(at - 1, "‹ Prev", "prev")}<span class="ds-strip">` + DESIGNS.map(([, k, name], i) =>
      `<a data-design href="${paths[i]}" title="${k} ${name}"${i === at ? ' aria-current="page"' : ""}>${k}</a>`).join("") +
      `</span>${step(at + 1, "Next ›", "next")}</span>`;
    const strip = nav.querySelector(".ds-strip"), cur = strip.querySelector("[aria-current]");
    if (cur) strip.scrollLeft = cur.offsetLeft - strip.offsetLeft - (strip.clientWidth - cur.offsetWidth) / 2;
  });
  const archived = () => {
    if (location.pathname === root.pathname || !DESIGNS.some(([p]) => p && new URL(p, root).pathname === location.pathname)) return;
    const bar = document.createElement("p");
    bar.setAttribute("role", "note");
    bar.style.cssText = "margin:0;padding:8px 16px;background:#121641;color:#fff;font:14px/1.4 system-ui,sans-serif;text-align:center";
    bar.innerHTML = `This test design is archived and gets no new features. <a href="${root.pathname}${location.search}" style="color:#FB8849">Open the current design</a>`;
    document.body.prepend(bar);
  };
  const both = () => { fill(); archived(); };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", both) : both();
}

// Design switch links keep the current search.
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-design]");
  if (a) a.href = a.getAttribute("href").split("?")[0] + location.search;
});
