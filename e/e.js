// Design E: map. The state is the first question: a tile map of India, each tile shaded by the tenders that match the search.
// One square per state or UT: [short code, row, column], placed roughly where it is on the map.
const TILES = {
  "Jammu and Kashmir": ["JK", 0, 2], "Ladakh": ["LA", 0, 3],
  "Punjab": ["PB", 1, 1], "Chandigarh": ["CH", 1, 2], "Himachal Pradesh": ["HP", 1, 3], "Uttarakhand": ["UK", 1, 4],
  "Sikkim": ["SK", 1, 6], "Arunachal Pradesh": ["AR", 1, 8],
  "Rajasthan": ["RJ", 2, 1], "Haryana": ["HR", 2, 2], "Delhi": ["DL", 2, 3], "Uttar Pradesh": ["UP", 2, 4], "Bihar": ["BR", 2, 5],
  "West Bengal": ["WB", 2, 6], "Assam": ["AS", 2, 7], "Nagaland": ["NL", 2, 8],
  "Gujarat": ["GJ", 3, 1], "Madhya Pradesh": ["MP", 3, 2], "Chhattisgarh": ["CG", 3, 3], "Jharkhand": ["JH", 3, 4], "Odisha": ["OD", 3, 5],
  "Meghalaya": ["ML", 3, 7], "Manipur": ["MN", 3, 8],
  "Dadra and Nagar Haveli and Daman and Diu": ["DH", 4, 1], "Maharashtra": ["MH", 4, 2], "Telangana": ["TG", 4, 3],
  "Tripura": ["TR", 4, 7], "Mizoram": ["MZ", 4, 8],
  "Goa": ["GA", 5, 1], "Karnataka": ["KA", 5, 2], "Andhra Pradesh": ["AP", 5, 3],
  "Lakshadweep": ["LD", 6, 0], "Kerala": ["KL", 6, 2], "Tamil Nadu": ["TN", 6, 3], "Puducherry": ["PY", 6, 4],
  "Andaman and Nicobar Islands": ["AN", 6, 7],
};
const STEPS = ["1+", "10+", "100+", "1,000+", "10,000+"];
const KEYS = ["q", "status", "state", "sort", "exact"];
let meta = null, page = 1, seq = 0, portals = new Set(), counts = {};

const read = () => { const u = new URLSearchParams(location.search); return Object.fromEntries(KEYS.map((k) => [k, u.get(k) || ""])); };
function write(s) {
  const u = new URLSearchParams();
  for (const k of KEYS) if (s[k]) u.set(k, s[k]);
  history.pushState(null, "", u.toString() ? `?${u}` : location.pathname);
}
function params(s, state = s.state) {
  const p = new URLSearchParams({ page, size: 20 });
  for (const k of ["q", "status", "sort", "exact"]) if (s[k]) p.set(k, s[k]);
  if (state) p.set("state", state);
  return p;
}
const num = (n) => Number(n).toLocaleString("en-IN");
const short = (n) => n < 1000 ? String(n) : n < 1e5 ? `${Math.round(n / 1000)}k` : `${(n / 1e5).toFixed(n < 1e6 ? 1 : 0)}L`;
const bin = (n) => n === 0 ? 0 : Math.min(5, Math.floor(Math.log10(n)) + 1);
const stateOf = (src) => meta?.sources.find((s) => s.source === src)?.state;
const codeOf = (state) => TILES[state]?.[0] || (state === "Central" ? "IN" : "");
const nameOf = (state) => state === "Central" ? "Central government portals" : state;

// ---------- the map ----------
function tile(state, code, row, col) {
  const has = portals.has(state);
  return `<button type="button" class="tile${has ? "" : " none"}" data-state="${esc(state)}" style="grid-row:${row + 1};grid-column:${col + 1}"
    aria-pressed="false" ${has ? "" : 'aria-disabled="true"'}><b>${code}</b><small></small></button>`;
}
function drawMap() {
  $("#map").innerHTML = Object.entries(TILES).map(([s, [c, r, col]]) => tile(s, c, r, col)).join("");
  const central = portals.has("Central");
  $("#central").innerHTML = central ? `${tile("Central", "IN", 0, 0).replace(/ style="[^"]*"/, "")}<span>Central government portals, not tied to one state</span>` : "";
  $("#steps").innerHTML = `<li><span class="sw b0" aria-hidden="true"></span>0</li>` +
    STEPS.map((t, i) => `<li><span class="sw b${i + 1}" aria-hidden="true"></span>${t}</li>`).join("");
  $("#steps").setAttribute("aria-label", "Tenders that match, from none to 10,000 or more");
}
function label(state) {
  if (!portals.has(state)) return `${nameOf(state)}: no portal of this state is in the data yet`;
  const c = counts[state];
  if (!c) return `${nameOf(state)}: counting`;
  if (c.n == null) return `${nameOf(state)}: the count did not load`;
  return `${nameOf(state)}: ${num(c.n)}${c.capped ? " or more" : ""} ${c.n === 1 ? "tender matches" : "tenders match"}`;
}
function paint(selected) {
  for (const b of document.querySelectorAll(".tile")) {
    const st = b.dataset.state, c = counts[st];
    b.className = "tile" + (!portals.has(st) ? " none" : c?.n == null ? " wait" : ` b${bin(c.n)}`);
    b.querySelector("small").textContent = portals.has(st) && c?.n ? short(c.n) + (c.capped ? "+" : "") : "";
    b.setAttribute("aria-label", label(st));
    b.setAttribute("aria-pressed", st === selected);
  }
  // Roving focus: one tile in the tab order, the selected one or the first with a portal.
  const tabbable = document.querySelector(`.map .tile[aria-pressed="true"]`) || document.querySelector(".map .tile:not(.none)");
  document.querySelectorAll(".map .tile").forEach((b) => (b.tabIndex = b === tabbable ? 0 : -1));
}
async function count(s, q) {
  const states = [...portals];
  // The whole index with no filter: the per-portal totals in meta are exact and need no requests.
  if (!q && !s.status && s.sort !== "closing" && !OP.static) {
    counts = {};
    for (const x of meta.sources) counts[x.state] = { n: (counts[x.state]?.n || 0) + Number(x.tenders || 0) };
    return;
  }
  const base = params({ ...s, q }, "");
  base.set("size", 1); base.delete("page"); base.set("exact", 1);
  const out = {}; let i = 0;
  // shortcut: one request per state, 6 at a time (about 35 states); an API that counts per state in one call would be faster.
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (i < states.length) {
      const st = states[i++], p = new URLSearchParams(base);
      p.set("state", st);
      try { const r = await OP.search(p); out[st] = { n: r.total, capped: r.capped }; } catch { out[st] = { n: null }; }
    }
  }));
  counts = out;
}

// ---------- the list ----------
function tag(t) {
  const d = daysLeft(t);
  if (d != null) return `<span class="tag open">${d === 0 ? "Closes today" : d === 1 ? "Closes tomorrow" : `${d} days left`}</span>`;
  if (t.winner || t.award_value != null) return `<span class="tag won">Awarded</span>`;
  return `<span class="tag">${t.stage === "Cancelled" ? "Cancelled" : "Closed"}</span>`;
}
function row(t) {
  const st = stateOf(t.source), value = t.award_value ?? t.estimate;
  const facts = [["Estimated value", rupees(t.estimate)], [t.source === "gem" ? "Lowest offer" : "Awarded value", rupees(t.award_value)],
    ["Winner", t.winner], ["Bids close", fmtDate(t.closing, true)], ["Published", fmtDate(t.published)], ["Bids received", t.bids],
    ["Location", t.location], ["Department", t.dept], ["Category", t.category], ["Portal", meta?.sources.find((s) => s.source === t.source)?.label],
    ["Tender ID", t.source === "gem" ? t.ref_no : t.tender_id], ["Reference", t.source === "gem" ? "" : t.ref_no]].filter(([, v]) => v !== "" && v != null);
  const link = /^https?:\/\//.test(t.url || "") ? `<p class="go"><a href="${esc(t.url)}" target="_blank" rel="noopener">Open this tender on the portal</a></p>` : "";
  return `<li><details><summary>
      <span class="code" title="${esc(nameOf(st))}" aria-label="${esc(nameOf(st))}">${esc(codeOf(st))}</span>
      <span class="main"><span class="t">${esc(t.title || "Untitled tender")}</span><span class="who">${esc(t.org || "")}</span></span>
      <span class="key">${tag(t)}${value != null ? `<span class="amt">${rupees(value)}</span>` : ""}</span></summary>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${link}</details></li>`;
}
const skeleton = () => Array.from({ length: 6 }, () => `<li class="ghostrow" aria-hidden="true"><span></span><span></span></li>`).join("");

async function run(append = false) {
  const s = read(), me = ++seq;
  $("#q").value = s.q;
  $("#sort").value = s.sort || "newest";
  for (const r of document.querySelectorAll('[name="status"]')) r.checked = r.value === s.status;
  $("#list-h").textContent = s.state ? nameOf(s.state) : "All states";
  $("#clear-state").hidden = !s.state;
  if (!append) {
    page = 1;
    $("#count").textContent = "Searching";
    $("#rows").innerHTML = skeleton();
    document.querySelectorAll(".tile").forEach((b) => b.classList.add("wait"));
  }
  let data;
  try { data = await OP.search(params(s)); } catch (e) {
    if (me !== seq) return;
    $("#count").textContent = "The search did not run";
    $("#rows").innerHTML = `<li class="empty">${esc(e.message)}. Try again, or use fewer words.</li>`;
    $("#load").hidden = true;
    return;
  }
  if (me !== seq) return;
  const where = s.state ? ` in ${nameOf(s.state)}` : "";
  $("#count").textContent = `${num(data.total)}${data.capped ? "+" : ""} ${data.total === 1 ? "tender" : "tenders"}${where}`;
  $("#fix").innerHTML = OP.fixNote ? OP.fixNote(data) : "";
  const html = data.rows.map(row).join("");
  if (append) $("#rows").insertAdjacentHTML("beforeend", html);
  else $("#rows").innerHTML = html || `<li class="empty">No tenders match${where}. ${s.state ? "Choose a shaded state on the map, or use" : "Use"} fewer words or another status.</li>`;
  $("#load").hidden = page * data.size >= data.total || page >= 200;
  if (data.total === 1 && !append) $("#rows details").open = true;
  if (append) return;
  // The map counts the same search in every state; after a spelling fix it counts the fixed words.
  await count(s, data.fixed?.to ?? s.q);
  if (me !== seq) return;
  paint(s.state);
  show(document.querySelector(".tile:hover, .tile:focus")?.dataset.state || s.state);
}

function show(state) {
  $("#readout").textContent = state ? label(state) : "Select a state to see its count.";
}
function set(change) { write({ ...read(), ...change }); run(); }

$("#search").addEventListener("submit", (e) => { e.preventDefault(); set({ q: $("#q").value.trim(), exact: "" }); });
$("#status").addEventListener("change", (e) => set({ status: e.target.value }));
$("#sort").addEventListener("change", (e) => set({ sort: e.target.value === "newest" ? "" : e.target.value }));
$("#clear-state").onclick = () => { set({ state: "" }); document.querySelector(".map .tile:not(.none)")?.focus(); };
$("#load").onclick = () => { page++; run(true); };
addEventListener("popstate", () => run());

document.addEventListener("click", (e) => {
  const b = e.target.closest(".tile");
  if (!b) return;
  if (b.getAttribute("aria-disabled") === "true") return show(b.dataset.state);
  set({ state: b.getAttribute("aria-pressed") === "true" ? "" : b.dataset.state });
});
for (const ev of ["mouseover", "focusin"]) document.addEventListener(ev, (e) => { const b = e.target.closest?.(".tile"); if (b) show(b.dataset.state); });
$("#map").addEventListener("mouseleave", () => show(read().state));

// Arrow keys move to the nearest tile in that direction, so the map reads like the country.
$("#map").addEventListener("keydown", (e) => {
  const dir = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
  const at = e.target.closest(".tile");
  if (!dir || !at) return;
  e.preventDefault();
  const pos = (b) => TILES[b.dataset.state].slice(1);
  const [r, c] = pos(at);
  let best = null, cost = Infinity;
  for (const b of document.querySelectorAll(".map .tile")) {
    const [r2, c2] = pos(b), along = (r2 - r) * dir[0] + (c2 - c) * dir[1], across = Math.abs(dir[0] ? c2 - c : r2 - r);
    if (along > 0 && along + 2 * across < cost) { cost = along + 2 * across; best = b; }
  }
  if (best) { at.tabIndex = -1; best.tabIndex = 0; best.focus(); }
});

OP.meta().then((m) => {
  meta = m;
  portals = new Set(m.sources.map((s) => s.state));
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${num(m.sample)} tenders. The full index runs on the S1D Labs server.`; }
  drawMap();
  paint(read().state);
  run();
}).catch(() => {
  $("#count").textContent = "The data did not load";
  $("#rows").innerHTML = `<li class="empty">The tender index did not answer. Reload the page in a minute.</li>`;
});
