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
const fmtDate = (s, time) => s ? new Date(s).toLocaleString("en-IN", time
  ? { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }
  : { day: "numeric", month: "short", year: "numeric" }) : "";
function ago(s) {
  const m = Math.round((Date.now() - new Date(s)) / 60000);
  return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}
const daysLeft = (t) => t.closing && new Date(t.closing) > Date.now() ? Math.floor((new Date(t.closing) - Date.now()) / 864e5) : null;

const OP = (() => {
  const root = new URL(".", document.currentScript.src);   // the site root, also under github.io/<repo>/
  const api = (path) => new URL("api/" + path, root).href;
  let snap = null, mode = null;

  async function json(url) {
    const r = await fetch(url);
    if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).detail?.[0]?.msg || r.statusText), { status: r.status });
    return r.json();
  }
  // The live API answers /api/meta; GitHub Pages does not, so the design falls back to data/sample.json.
  async function load() {
    if (mode) return;
    try { await json(api("health")); mode = "live"; return; } catch { mode = "static"; }
    const s = await json(new URL("data/sample.json", root));
    const rows = s.rows.map((r) => Object.fromEntries(s.cols.map((c, i) => [c, r[i]])));
    for (const t of rows) t._hay = " " + [t.title, t.org, t.dept, t.location, t.ref_no, t.product].join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ") + " ";
    snap = { meta: s.meta, rows };
  }

  const ORDER = {
    newest: (a, b) => (b.published || "").localeCompare(a.published || ""),
    closing: (a, b) => (a.closing || "~").localeCompare(b.closing || "~"),
    value: (a, b) => (b.estimate ?? -1) - (a.estimate ?? -1),
    awarded: (a, b) => (b.award_value ?? -1) - (a.award_value ?? -1),
    updated: (a, b) => (b.scraped_at || "").localeCompare(a.scraped_at || ""),
  };
  // The same filters as app/main.py where_clause, over the sample in memory.
  function search(p) {
    const q = (p.get("q") || "").trim(), now = new Date().toISOString();
    const words = q.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const states = p.getAll("state"), sources = p.getAll("source"), cats = p.getAll("category");
    const inState = new Set(snap.meta.sources.filter((s) => states.includes(s.state)).map((s) => s.source));
    const status = p.get("status") || "all", sort = p.get("sort") || "newest";
    const num = (k) => p.get(k) ? Number(p.get(k)) : null, min = num("min_value"), max = num("max_value");
    const has = (s, k) => !p.get(k) || (s || "").toLowerCase().includes(p.get(k).toLowerCase());
    const pf = p.get("published_from"), pt = p.get("published_to"), since = p.get("since");
    const rows = snap.rows.filter((t) =>
      (!q || (/^\d{4}_[A-Za-z0-9]+_\d+_\d+$/.test(q) ? t.tender_id === q : words.every((w) => t._hay.includes(" " + w)))) &&
      (!sources.length || sources.includes(t.source)) && (!states.length || inState.has(t.source)) &&
      (!cats.length || cats.includes(t.category)) &&
      (status === "open" || sort === "closing" ? t.closing >= now
        : status === "closed" ? t.closing < now && !t.winner && t.award_value == null && t.stage !== "Cancelled"
        : status === "awarded" ? t.winner || t.award_value != null
        : status === "cancelled" ? t.stage === "Cancelled" : true) &&
      (min == null || t.estimate >= min) && (max == null || (t.estimate != null && t.estimate <= max)) &&
      (!pf || (t.published || "") >= pf) && (!pt || (t.published && t.published.slice(0, 10) <= pt)) &&
      has(t.org, "org") && has(t.winner, "winner") && (!since || t.scraped_at > since));
    rows.sort((a, b) => ORDER[sort](a, b) || a.tender_id.localeCompare(b.tender_id));
    const page = Number(p.get("page") || 1), size = Number(p.get("size") || 25);
    return { total: rows.length, capped: false, page, size, rows: rows.slice((page - 1) * size, page * size) };
  }

  return {
    get static() { return mode === "static"; },
    api,
    async meta() { await load(); return snap ? snap.meta : json(api("meta")); },
    async search(p) { await load(); return snap ? search(new URLSearchParams(p)) : json(api(`search?${p}`)); },
    async tender(src, id) {
      await load();
      if (snap) { const t = snap.rows.find((r) => r.source === src && r.tender_id === id); return t && { ...t, bids_list: [], details: {} }; }
      try { return await json(api(`tender/${encodeURIComponent(src)}/${encodeURIComponent(id)}`)); } catch (e) { if (e.status === 404) return null; throw e; }
    },
  };
})();

// Design switch links keep the current search.
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-design]");
  if (a) a.href = a.getAttribute("href").split("?")[0] + location.search;
});
