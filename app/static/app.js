// Design A. URL query string <-> filters <-> OP.search (core.js). No framework, no build step.
const LAST_VISIT = localStorage.getItem("op-last-visit");
localStorage.setItem("op-last-visit", new Date().toISOString());
let meta = null, lastOpener = null;

function stamp(t) {
  if (t.closing && new Date(t.closing) > Date.now()) {
    const days = Math.floor((new Date(t.closing) - Date.now()) / 864e5);
    const txt = days === 0 ? "Closes today" : days === 1 ? "Closes tomorrow" : days < 8 ? `Closes in ${days} days` : `Closes ${fmtDate(t.closing)}`;
    return `<span class="stamp ${days < 3 ? "soon" : "open"}">${txt}</span>`;
  }
  if (t.winner || t.award_value) return `<span class="stamp won">Awarded</span>`;
  if (t.stage === "Cancelled") return `<span class="stamp plain">Cancelled</span>`;
  return `<span class="stamp plain">${esc(t.stage || "Closed")}</span>`;
}
const portal = (src) => meta?.sources.find((s) => s.source === src)?.label || src;

// ---- URL state -------------------------------------------------------------------------------------------------
const FIELDS = ["q", "status", "state", "min_lakh", "max_lakh", "published_from", "published_to", "org", "winner", "sort", "page", "since"];
function readUrl() {
  const u = new URLSearchParams(location.search);
  const s = Object.fromEntries(FIELDS.map((k) => [k, u.get(k) || ""]));
  s.category = u.getAll("category");
  return s;
}
function writeUrl(s, push = true) {
  const u = new URLSearchParams();
  for (const k of FIELDS) if (s[k] && !(k === "status" && s[k] === "all") && !(k === "sort" && s[k] === "newest") && !(k === "page" && s[k] == 1)) u.set(k, s[k]);
  for (const c of s.category || []) u.append("category", c);
  history[push ? "pushState" : "replaceState"](null, "", u.toString() ? `?${u}` : location.pathname);
}
function formToState() {
  const f = new FormData($("#filters"));
  return {
    q: $("#q").value.trim(), status: f.get("status"), state: $("#state").value, category: f.getAll("category"),
    min_lakh: f.get("min_lakh"), max_lakh: f.get("max_lakh"), published_from: f.get("published_from"),
    published_to: f.get("published_to"), org: f.get("org").trim(), winner: f.get("winner").trim(),
    sort: $("#sort").value, page: 1, since: readUrl().since,
  };
}
function stateToForm(s) {
  $("#q").value = s.q;
  const f = $("#filters");
  f.status.value = s.status || "all";
  for (const el of f.querySelectorAll("[name=category]")) el.checked = s.category.includes(el.value);
  for (const k of ["min_lakh", "max_lakh", "published_from", "published_to", "org", "winner"]) f[k].value = s[k];
  $("#state").value = s.state;
  $("#sort").value = s.sort || "newest";
}

// ---- search ------------------------------------------------------------------------------------------------------
async function run() {
  const s = readUrl();
  document.body.classList.toggle("home", !location.search);
  stateToForm(s);
  renderQuick(s);
  const p = new URLSearchParams();
  for (const k of ["q", "status", "published_from", "published_to", "org", "winner", "sort", "page", "since"]) if (s[k]) p.set(k, s[k]);
  for (const c of s.category) p.append("category", c);
  if (s.state) { const [kind, v] = s.state.split(":"); p.append(kind, v); }
  if (s.min_lakh) p.set("min_value", Math.round(s.min_lakh * 1e5));
  if (s.max_lakh) p.set("max_value", Math.round(s.max_lakh * 1e5));
  const fp = new URLSearchParams(p); fp.delete("page"); fp.set("sort", "updated"); fp.set("size", "50"); fp.set("format", "atom");
  $("#feed").href = OP.api(`search?${fp}`); $("#feed").hidden = OP.static;
  $("#count").textContent = "Searching";
  $("#list").setAttribute("aria-busy", "true");
  $("#list").classList.add("busy"); $("#bar").classList.add("busy");
  let data;
  try {
    data = await OP.search(p);
  } catch (e) {
    $("#count").textContent = "Search failed";
    $("#list").innerHTML = `<li class="empty">The search did not run: ${esc(e.message)}. Change the filters and try again.</li>`;
    return;
  } finally { $("#list").removeAttribute("aria-busy"); $("#list").classList.remove("busy"); $("#bar").classList.remove("busy"); }
  const n = data.total.toLocaleString("en-IN") + (data.capped ? "+" : "");
  $("#count").textContent = `${n} ${data.total === 1 ? "tender" : "tenders"}`;
  $("#fix").innerHTML = OP.fixNote(data); $("#fix").hidden = !data.fixed;
  $("#list").innerHTML = data.rows.length ? data.rows.map((t, i) => row(t, i, data.fixed?.to || s.q)).join("")
    : `<li class="empty">No tenders match. Remove a filter or use fewer words.</li>`;
  if (data.total === 1 && data.rows[0].tender_id === s.q.trim()) openDetail(data.rows[0].source, data.rows[0].tender_id);
  const page = data.page, last = Math.ceil(data.total / data.size);
  $("#prev").disabled = page <= 1;
  $("#next").disabled = page >= Math.min(last, 200);
  $("#pageinfo").textContent = data.total ? `Page ${page} of ${Math.min(last, 200).toLocaleString("en-IN")}${data.capped ? "+" : ""}` : "";
}

// Title with the searched words marked; the text is escaped piece by piece, so a match never splits an entity.
function highlight(text, q) {
  const words = (q || "").toLowerCase().match(/[\p{L}\p{N}]+/gu);
  if (!words || /^\d{4}_|^GEM\//i.test(q.trim())) return esc(text);
  const re = new RegExp(`((?<![\\p{L}\\p{N}])(?:${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})[\\p{L}\\p{N}]*)`, "giu");
  return text.split(re).map((p, i) => i % 2 ? `<mark>${esc(p)}</mark>` : esc(p)).join("");
}

function row(t, i = 0, q = "") {
  const value = t.award_value ? `${rupees(t.award_value)}<small>${t.source === "gem" ? "L1 offer" : "awarded"}</small>` : t.estimate ? `${rupees(t.estimate)}<small>estimate</small>` : "";
  const meta = [portal(t.source), t.location, t.category, t.published && `Published ${fmtDate(t.published)}`, t.source === "gem" ? t.ref_no : t.tender_id].filter(Boolean);
  return `<li class="row" style="--i:${i}" data-src="${esc(t.source)}" data-id="${esc(t.tender_id)}">
    <h3><a href="#" data-open>${highlight(t.title || "Untitled tender", q)}</a></h3>
    <div class="buyer">${esc(t.org || "")}</div>
    <div class="meta">${meta.map((m) => `<span>${esc(m)}</span>`).join("")}</div>
    <div class="side"><div class="amount">${value}</div>${stamp(t)}</div>
  </li>`;
}

function renderQuick(s) {
  const chips = [
    ["Open now", { status: "open", sort: "closing" }],
    ["Over ₹10 crore", { min_lakh: "1000" }],
    ["Awarded this year", { status: "awarded", published_from: `${new Date().getFullYear()}-01-01` }],
  ];
  if (LAST_VISIT) chips.push(["Updated since your last visit", { since: LAST_VISIT, sort: "updated" }]);
  $("#quick").innerHTML = chips.map(([label, v], i) => {
    const on = Object.entries(v).every(([k, x]) => s[k] === x);
    return `<button type="button" data-chip="${i}" aria-pressed="${on}">${esc(label)}</button>`;
  }).join("");
  $("#quick").onclick = (e) => {
    const b = e.target.closest("[data-chip]"); if (!b) return;
    const [, v] = chips[b.dataset.chip];
    const cur = readUrl();
    const on = b.getAttribute("aria-pressed") === "true";
    for (const [k, x] of Object.entries(v)) cur[k] = on ? "" : x;
    cur.page = 1;
    writeUrl(cur); run();
  };
}

// ---- detail drawer -----------------------------------------------------------------------------------------------
async function openDetail(src, id) {
  lastOpener = document.activeElement;
  $("#scrim").hidden = false; $("#drawer").hidden = false;
  $("#detail").innerHTML = `<p class="note">Loading tender ${esc(id)}</p>`;
  $("#drawer").focus();
  const t = await OP.tender(src, id);
  if (!t) { $("#detail").innerHTML = `<p>This tender is not in the index any more.</p>`; return; }
  const facts = [
    ["Buyer", t.org], ["Office", t.dept], ["Portal", portal(t.source)], ...(t.source === "gem" ? [["Bid number", t.ref_no]] : [["Tender ID", t.tender_id], ["Reference", t.ref_no]]),
    ["Category", [t.category, t.product].filter(Boolean).join(", ")], ["Type", t.tender_type], ["Stage", t.stage],
    ["Location", t.location], ["Published", fmtDate(t.published, true)], ["Bids close", fmtDate(t.closing, true)],
    ["Bids open", fmtDate(t.opening, true)], ["Estimate", rupees(t.estimate)], ["EMD", rupees(t.emd)],
    ["Bids received", t.bids], ...(t.source === "gem"
      ? [["L1 seller", t.winner], ["L1 offer", rupees(t.award_value)]]
      : [["Winner", t.winner], ["Awarded value", rupees(t.award_value)]]),
    ["Contract date", fmtDate(t.awarded_on)],
    ...Object.entries(t.details).map(([k, v]) => [k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), v]),
  ].filter(([, v]) => v !== "" && v != null);
  const bids = t.bids_list.length ? `<h3>Bids (${t.bids_list.length})</h3>
    <table class="bids"><thead><tr><th>Bidder</th><th>Result</th><th>Record on all portals</th></tr></thead><tbody>
    ${t.bids_list.map((b) => `<tr class="${/AOC/.test(b.status) && /Accepted/.test(b.status) ? "win" : ""}">
      <td>${esc(b.bidder)}</td><td>${esc(b.status)}${b.remarks ? `<br><span class="note">${esc(b.remarks)}</span>` : ""}</td>
      <td>${b.stats ? `${b.stats.wins} wins in ${b.stats.tenders} tenders (${b.stats.first_year}–${b.stats.last_year})<br>` : ""}
      ${b.bidder && b.bidder.length >= 3 ? `<button type="button" class="linkbtn" data-winner="${esc(b.bidder.slice(0, 100))}">See tenders this firm won</button>` : ""}</td></tr>`).join("")}
    </tbody></table>
    ${t.source === "gem" ? `<p class="note">GeM shows the ranked offers. L1 is the lowest offer; the contract can differ.</p>` : ""}
    <p class="note">Bidder records are matched by the portal's bidder name. The same firm can appear under more than one name.</p>` : "";
  $("#detail").innerHTML = `${stamp(t)}
    <h2 id="d-title">${esc(t.title || "Untitled tender")}</h2>
    <dl class="facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    ${bids}
    ${/^(gepnic|eprocure)-/.test(t.source) && !OP.static ? `<section id="docs" data-src="${esc(t.source)}" data-id="${esc(t.tender_id)}"></section>` : ""}
    ${/^https?:\/\//.test(t.url || "") ? `<a class="source-link" href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal</a>
      <p class="note">Portal links can expire. If it does not open, search the tender ID on ${esc(new URL(t.url).host)}.</p>` : ""}
    <p class="note">Last read from the portal ${esc(fmtDate(t.scraped_at, true))}.</p>`;
  loadDocs();
  bidderBits(t);
}

// ---- bidder records and warning signs (bidder.html, app/bidders.py): links on the winner and bidder names, and the
// tender's warning signs after the facts. All of this feature's code in app.js is in this block and the call above.
function bidderBits(t) {
  if (OP.static) return;
  const link = (name) => `<a href="bidder.html?name=${encodeURIComponent(name)}">${esc(name)}</a>`;
  for (const dt of $("#detail").querySelectorAll(".facts dt"))
    if (/^(Winner|L1 seller)$/.test(dt.textContent) && t.winner) dt.nextElementSibling.innerHTML = link(t.winner);
  $("#detail").querySelectorAll(".bids tbody tr").forEach((tr, i) => {
    const b = t.bids_list[i]?.bidder;
    if (b && b.length >= 3) tr.firstElementChild.innerHTML = link(b);
  });
  if (!t.signs?.length) return;
  $("#detail .facts").insertAdjacentHTML("afterend", `<h3>Warning signs</h3>
    <ul class="signs">${t.signs.map((s) => `<li class="sign"><b>${esc(s.title)}</b><span>${esc(s.text)}</span></li>`).join("")}</ul>
    <p class="note">A warning sign is an indicator to check, not a finding of wrongdoing.
      ${t.source === "gem" ? "" : `<a href="bidder.html?${new URLSearchParams({ org: t.org || "", source: t.source, unit: (t.dept || "").split(" / ")[0] })}">See the record of this buyer</a>`}</p>`);
}
// ---- tender documents and "Read the documents" (AI); API in app/documents.py. Keep this block together. -----------
const docsUrl = (box, path) => new URL(`api/tender/${encodeURIComponent(box.dataset.src)}/${encodeURIComponent(box.dataset.id)}/${path}`, location).href;
const kb = (n) => (n == null ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
const label = (k) => String(k || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()).replace(/\bboq\b/i, "BOQ");
async function loadDocs() {
  const box = $("#docs"); if (!box) return;
  const r = await fetch(docsUrl(box, "documents")).catch(() => null);
  const d = r?.ok ? await r.json() : null;
  if (!box.isConnected) return;                       // another tender is open now
  if (!d?.documents.length) { box.remove(); return; }
  const canRead = d.store && d.ai && d.documents.some((x) => x.stored && x.type === "pdf");
  box.innerHTML = `<h3>Documents (${d.documents.length})</h3>
    <ul class="docs">${d.documents.map((x) => `<li>${d.store && x.stored
      ? `<a href="${docsUrl(box, `documents/${x.n}`)}" target="_blank" rel="noopener">${esc(x.name)}</a>` : esc(x.name)}
      <span class="note">${esc([label(x.kind), x.type?.toUpperCase(), kb(x.bytes), x.stored ? "" : "not stored"].filter(Boolean).join(" · "))}</span></li>`).join("")}</ul>
    ${canRead ? `<button type="button" class="btn" id="read-docs">Read the documents</button>`
      : `<p class="note">${d.store ? "AI reading is not set up on this server." : "This server cannot open the stored files yet. Open the documents on the portal."}</p>`}
    <div id="doc-summary" aria-live="polite"></div>`;
}
async function readDocs(btn) {
  const box = $("#docs"), out = $("#doc-summary");
  btn.disabled = true; btn.textContent = "Reading the documents…";
  out.innerHTML = `<p class="note">The AI reads up to four documents. This can take a minute.</p>`;
  const r = await fetch(docsUrl(box, "read"), { method: "POST" }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!box.isConnected) return;
  btn.disabled = false;
  if (!r?.ok) { btn.textContent = "Try again"; out.innerHTML = `<p class="note">${esc(typeof j.detail === "string" ? j.detail : "The server did not answer.")}</p>`; return; }
  btn.hidden = true;
  const s = j.summary, list = (a) => (a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "");
  const rows = [["Work and scope", esc(s.work_and_scope || "")],
    ...Object.entries(s.eligibility).map(([k, v]) => [`Eligibility: ${label(k).toLowerCase()}`, esc(v || "")]),
    ["EMD and fees", esc(s.emd_and_fees || "")], ["Key dates", list(s.key_dates)], ["Documents to submit", list(s.documents_to_submit)],
    ["Special conditions", list(s.special_conditions)], ["Check these", list(s.check_these)]].filter(([, v]) => v);
  out.innerHTML = `<p class="note"><b>AI summary (${esc(j.model)}). Check each fact against the documents.</b></p>
    <dl class="facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>
    <p class="note">Read from: ${esc(j.documents.join(", "))}.${j.no_text.length ? ` No text (scans): ${esc(j.no_text.join(", "))}.` : ""}${j.trimmed ? " Long documents were cut." : ""}</p>`;
}
$("#detail").addEventListener("click", (e) => { if (e.target.id === "read-docs") readDocs(e.target); });
// ---- end of the documents block ----------------------------------------------------------------------------------
function closeDetail() {
  $("#scrim").hidden = true; $("#drawer").hidden = true;
  lastOpener?.focus();
}

// ---- meta, live updates ------------------------------------------------------------------------------------------
async function loadMeta(first) {
  const m = await OP.meta();
  if (!first && meta && m.synced_at !== meta.synced_at && m.tenders !== meta.tenders) $("#banner").hidden = false;
  meta = m;
  $("#sync").textContent = m.synced_at ? `Synced ${ago(m.synced_at)}. ${m.open_now.toLocaleString("en-IN")} tenders open now.` : "Not synced yet";
  $(".live").classList.toggle("idle", !m.synced_at || Date.now() - new Date(m.synced_at) > 6 * 36e5);
  if (!first) return;
  $("#n-portals").textContent = m.sources.length;
  if (OP.static) {
    $("#sample").hidden = false; $("#n-sample").textContent = m.sample.toLocaleString("en-IN");
    for (const a of document.querySelectorAll(".live-only")) a.hidden = true;
  }
  countUp(m.tenders);
  const states = {};
  for (const s of m.sources) states[s.state] = (states[s.state] || 0) + Number(s.tenders || 0);
  const opt = (v, label, n) => `<option value="${esc(v)}">${esc(label)} (${Number(n).toLocaleString("en-IN")})</option>`;
  $("#state").insertAdjacentHTML("beforeend",
    `<optgroup label="States and Union">${Object.entries(states).sort().map(([s, n]) => opt(`state:${s}`, s, n)).join("")}</optgroup>
     <optgroup label="Portals">${[...m.sources].sort((a, b) => a.label.localeCompare(b.label)).map((s) => opt(`source:${s.source}`, s.label, s.tenders)).join("")}</optgroup>`);
  $("#cats").innerHTML = m.categories.map((c) => `<label><input type="checkbox" name="category" value="${esc(c)}"> ${esc(c)}</label>`).join("");
}

// ---- events ------------------------------------------------------------------------------------------------------
function submit(e) { e.preventDefault(); writeUrl(formToState()); run(); }
$("#search").addEventListener("submit", submit);
$("#filters").addEventListener("submit", submit);
$("#filters").addEventListener("change", (e) => { if (e.target.type === "radio" || e.target.type === "checkbox" || e.target.tagName === "SELECT") submit(e); });
$("#filters").addEventListener("reset", () => { history.pushState(null, "", location.pathname); setTimeout(run); });
$("#sort").addEventListener("change", submit);
$("#prev").onclick = () => { const s = readUrl(); s.page = Math.max(1, (+s.page || 1) - 1); writeUrl(s); run(); scrollTo(0, 0); };
$("#next").onclick = () => { const s = readUrl(); s.page = (+s.page || 1) + 1; writeUrl(s); run(); scrollTo(0, 0); };
$("#reload").onclick = () => { $("#banner").hidden = true; run(); };
$("#list").addEventListener("click", (e) => {
  const li = e.target.closest(".row"); if (!li) return;
  e.preventDefault(); openDetail(li.dataset.src, li.dataset.id);
});
$("#detail").addEventListener("click", (e) => {
  const b = e.target.closest("[data-winner]"); if (!b) return;
  closeDetail();
  writeUrl({ ...readUrl(), q: "", winner: b.dataset.winner, status: "awarded", page: 1, sort: "awarded", category: [] }); run();
});
$("#close").onclick = closeDetail;
$("#scrim").onclick = closeDetail;
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#drawer").hidden) closeDetail();
  if (e.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); $("#q").focus(); }
});
addEventListener("popstate", run);
if (matchMedia("(max-width: 860px)").matches) $("#filters-box").open = false;

loadMeta(true).then(run);
setInterval(() => loadMeta(false), 60000);

// ---- the look: theme switch, hero words, counter, register ---------------------------------------------------------
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
function paintMode() {
  for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === document.documentElement.dataset.theme);
}
document.querySelector(".mode").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]"); if (!b || b.dataset.mode === document.documentElement.dataset.theme) return;
  const flip = () => { document.documentElement.dataset.theme = b.dataset.mode; localStorage.setItem("op-theme", b.dataset.mode); paintMode(); };
  if (still || !document.startViewTransition) return flip();
  // ink spreads from the button that was pressed
  const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  const end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  document.startViewTransition(flip).ready.then(() => document.documentElement.animate(
    { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${end}px at ${x}px ${y}px)`] },
    { duration: 520, easing: "cubic-bezier(.23,1,.32,1)", pseudoElement: "::view-transition-new(root)" }));
});
paintMode();

const h = $("#hero-title");
h.innerHTML = h.textContent.split(" ").map((w, i) => `<span class="w" style="--i:${i}">${esc(w)}</span>`).join(" ");

// 2,41,23,456 tenders -> "2.41 crore", counted up from zero
function countUp(n) {
  const [div, unit] = n >= 1e7 ? [1e7, "crore"] : n >= 1e5 ? [1e5, "lakh"] : [1, ""];
  $("#n-unit").textContent = unit;
  const show = (v) => { $("#n-big").textContent = (v / div).toLocaleString("en-IN", { minimumFractionDigits: div > 1 ? 2 : 0, maximumFractionDigits: div > 1 ? 2 : 0 }); };
  if (still) return show(n);
  const t0 = performance.now(), ms = 1600;
  const step = (t) => { const p = Math.min(1, (t - t0) / ms); show(n * (1 - Math.pow(2, -10 * p))); if (p < 1) requestAnimationFrame(step); else show(n); };
  requestAnimationFrame(step);
}

// The register: the latest tenders the sync read, one new line rolling in at the top every few seconds.
let reg = [], regTimer = null;
function tick(item) {
  const age = item.published ? fmtDate(item.published) : "";
  $("#ticker").insertAdjacentHTML("afterbegin", `<li data-src="${esc(item.source)}" data-id="${esc(item.tender_id)}">
    <div class="tt">${esc(item.title || "Untitled tender")}</div>
    <div class="tm"><span>${esc(portal(item.source))}${age ? `, ${esc(age)}` : ""}</span><b>${rupees(item.award_value || item.estimate)}</b></div></li>`);
  const lis = $("#ticker").children;
  while (lis.length > 6) lis[lis.length - 1].remove();
}
async function loadRegister() {
  try { reg = (await OP.search("sort=updated&size=24")).rows; } catch { return; }
  $("#ticker").innerHTML = "";
  reg.slice(0, 6).reverse().forEach(tick);
  let k = 6;
  clearInterval(regTimer);
  if (!still && reg.length > 6) regTimer = setInterval(() => {
    if (document.hidden || $(".register").matches(":hover") || !document.body.classList.contains("home")) return;
    tick(reg[k++ % reg.length]);
  }, 3800);
}
$("#ticker").addEventListener("click", (e) => { const li = e.target.closest("li"); if (li) openDetail(li.dataset.src, li.dataset.id); });
loadRegister();

addEventListener("scroll", () => $(".top").classList.toggle("scrolled", scrollY > 8), { passive: true });

// ---- alerts: "Alert me" next to the feed link (API app/alerts.py, page account.html). Hidden with the feed link in
// static mode (style.css). It reads the search from the feed link, which run() keeps in the API's own form.
$("#feed").insertAdjacentHTML("afterend", `<button type="button" id="alertme" class="alertme">Alert me</button>`);
$("#alertme").onclick = () => {
  const p = new URL($("#feed").href).searchParams;
  for (const k of ["size", "format"]) p.delete(k);
  location.href = `account.html?${new URLSearchParams({ new: p, name: readUrl().q || "My search" })}`;
};
