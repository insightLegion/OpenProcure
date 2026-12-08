// Design G: guided. Three plain questions (what, where, how big); each answer goes into the URL, so Back works.
// The results restate the search as one sentence.
const STEPS = ["what", "where", "size"];
const API = ["q", "status", "state", "source", "category", "min_value", "max_value", "published_from", "published_to", "org", "winner", "sort", "exact"];
const TRADES = [
  ["Road", "road", "road works"], ["Building", "building", "building works"], ["Water supply", "water supply", "water supply works"],
  ["Electrical", "electrical", "electrical works"], ["Drains", "drain", "drain works"], ["Bridges", "bridge", "bridge works"],
  ["Repairs", "repair", "repair works"], ["Solar", "solar", "solar works"], ["Consultancy", "consultancy", "consultancy tenders"],
];
const CATS = { Goods: ["Supply of goods", "supply tenders"], Services: ["Services", "service tenders"], Works: ["Other works", "works"] };
const BANDS = [["Under ₹10 lakh", "", 1e6], ["₹10 lakh to ₹1 crore", 1e6, 1e7], ["₹1 crore to ₹10 crore", 1e7, 1e8], ["Above ₹10 crore", 1e8, ""]];
const ICON_X = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
const ICON_OK = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5"/></svg>`;
let meta = null, page = 1, lastStep = null, allStates = false, counts = {};

const url = () => new URLSearchParams(location.search);
const answered = (u) => [...u.keys()].some((k) => k !== "step");
const stepOf = (u) => STEPS.includes(u.get("step")) ? u.get("step") : answered(u) ? "done" : "what";
function go(change, step) {
  const u = url();
  for (const [k, v] of Object.entries(change)) { u.delete(k); for (const x of [].concat(v)) if (x !== "" && x != null) u.append(k, x); }
  if (!u.has("status")) u.set("status", "open");   // a first-time user looks for work they can still bid on
  if (step) u.set("step", step);
  history.pushState(null, "", "?" + u);
  render();
}
const next = (s) => STEPS[STEPS.indexOf(s) + 1] || "done";

// Plain-words names for each part of the search.
const trade = (q) => TRADES.find((t) => t[1] === (q || "").toLowerCase());
const stateName = (s) => s === "Central" ? "central government" : s;
const list = (a) => a.length < 3 ? a.join(" and ") : a.slice(0, -1).join(", ") + " and " + a.at(-1);
function whatWords(u) {
  const q = u.get("q"), cats = u.getAll("category");
  let w = q ? (trade(q)?.[2] || (/^\d{4}_\w+_\d+_\d+$/.test(q) ? `tender ${q}` : `tenders that mention “${q}”`))
    : cats.length === 1 ? CATS[cats[0]]?.[1] || `${cats[0]} tenders` : "tenders";
  if (q && cats.length) w += ` (${list(cats.map((c) => CATS[c]?.[0].toLowerCase() || c))})`;
  if (!q && cats.length > 1) w = `${list(cats.map((c) => CATS[c]?.[0].toLowerCase() || c))} tenders`;
  return w;
}
function whereWords(u) {
  const st = u.getAll("state"), src = u.getAll("source");
  if (st.length) return st.length === 1 && st[0] === "Central" ? "from central government buyers" : "in " + list(st.map(stateName));
  if (src.length) return src.length === 1 ? `on the ${meta?.sources.find((s) => s.source === src[0])?.label || src[0]} portal` : `on ${src.length} portals`;
  return "across India";
}
function sizeWords(u) {
  const lo = Number(u.get("min_value")) || 0, hi = Number(u.get("max_value")) || 0;
  const rupees = (n) => window.rupees(n).replace(" ", "\u00a0");   // keep "₹1 crore" on one line
  return lo && hi ? `worth ${rupees(lo)} to ${rupees(hi)}` : lo ? `above ${rupees(lo)}` : hi ? `under ${rupees(hi)}` : "";
}
const STATUS = { open: "open", awarded: "awarded", closed: "closed", cancelled: "cancelled" };
function sentence(u) {
  const s = [STATUS[u.get("status")], whatWords(u), whereWords(u), sizeWords(u)];
  if (u.get("org")) s.push(`from buyers named “${u.get("org")}”`);
  if (u.get("published_from")) s.push(`published from ${fmtDate(u.get("published_from"))}`);
  if (u.get("published_to")) s.push(`published up to ${fmtDate(u.get("published_to"))}`);
  const t = s.filter(Boolean).join(" ");
  return t[0].toUpperCase() + t.slice(1);
}

// Chips at the top: one per answer, each removable; unanswered questions show as "Add" buttons.
function chips(u) {
  const c = [], add = [];
  const chip = (label, drop) => c.push(`<li><button type="button" class="chip on" data-drop='${esc(JSON.stringify(drop))}' aria-label="Remove ${esc(label)}">${esc(label)}${ICON_X}</button></li>`);
  if (u.get("status") && u.get("status") !== "all") chip(u.get("status") === "open" ? "Open for bids" : `Only ${STATUS[u.get("status")]}`, { status: "all" });
  else add.push(`<li><button type="button" class="chip add" data-set='{"status":"open"}'>Only open for bids</button></li>`);
  if (u.get("q")) chip(trade(u.get("q"))?.[0] || `“${u.get("q")}”`, { q: "" });
  for (const x of u.getAll("category")) chip(CATS[x]?.[0] || x, { category: u.getAll("category").filter((y) => y !== x) });
  for (const x of u.getAll("state")) chip(x === "Central" ? "Central government" : x, { state: u.getAll("state").filter((y) => y !== x) });
  for (const x of u.getAll("source")) chip(meta?.sources.find((s) => s.source === x)?.label || x, { source: u.getAll("source").filter((y) => y !== x) });
  if (sizeWords(u)) chip(sizeWords(u).replace(/^worth /, "").replace(/^\w/, (m) => m.toUpperCase()), { min_value: "", max_value: "" });
  if (u.get("org")) chip(`Buyer “${u.get("org")}”`, { org: "" });
  if (u.get("published_from") || u.get("published_to")) chip("Published dates", { published_from: "", published_to: "" });
  const step = stepOf(u);
  if (step === "done") {
    if (!u.get("q") && !u.getAll("category").length) add.push(`<li><button type="button" class="chip add" data-step="what">Add the work</button></li>`);
    if (!u.getAll("state").length && !u.getAll("source").length) add.push(`<li><button type="button" class="chip add" data-step="where">Add a place</button></li>`);
    if (!sizeWords(u)) add.push(`<li><button type="button" class="chip add" data-step="size">Add a size</button></li>`);
  }
  return c.join("") + add.join("") + `<li><a href="./" class="again">Start again</a></li>`;
}

// The three questions.
function choice(label, set, on, extra = "") {
  return `<button type="button" class="pick${on ? " on" : ""}" aria-pressed="${on}" data-answer='${esc(JSON.stringify(set))}'>${on ? ICON_OK : ""}<span>${esc(label)}</span>${extra}</button>`;
}
function question(step, u) {
  if (step === "what") {
    const q = u.get("q") || "", cats = u.getAll("category");
    return ["What work are you looking for?", "Type it in your own words, or pick one.",
      `<form class="say" id="say-form"><label for="q" class="sr">The work, in your own words</label>
        <input id="q" type="search" maxlength="200" autocomplete="off" placeholder="For example: pipes, school building" value="${esc(trade(q) ? "" : q)}">
        <button type="submit">Next</button></form>
      <div class="picks">${TRADES.map(([l, w]) => choice(l, { q: w, category: "" }, q.toLowerCase() === w)).join("")}
        ${(meta?.categories || []).map((c) => choice(CATS[c]?.[0] || c, { category: c, q: "" }, !q && cats.length === 1 && cats[0] === c)).join("")}</div>`];
  }
  if (step === "where") {
    const now = u.getAll("state");
    const all = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const top = all.filter(([, c]) => c > 0).slice(0, 8), rest = all.filter((x) => !top.includes(x));
    const pick = ([s, c]) => choice(s === "Central" ? "Central government" : s, { state: s, source: "" }, now.length === 1 && now[0] === s,
      c ? `<small>${c.toLocaleString("en-IN")}</small>` : "");
    return ["Where is the work?", `Pick a state, or central government buyers. The number is how many tenders ${OP.static ? "the sample" : "we"} hold${OP.static ? "s" : ""} for each place.`,
      `<div class="picks">${choice("All of India", { state: "", source: "" }, !now.length && !u.getAll("source").length)}${top.map(pick).join("")}</div>
      ${rest.length ? `<button type="button" class="link" id="all-states" aria-expanded="${allStates}" aria-controls="rest">${allStates ? "Show fewer places" : `Show all ${all.length} places`}</button>
      <div class="picks rest" id="rest"${allStates ? "" : " hidden"}>${rest.sort((a, b) => a[0].localeCompare(b[0])).map(pick).join("")}</div>` : ""}`];
  }
  const lo = u.get("min_value") || "", hi = u.get("max_value") || "";
  return ["How big is the work?", "The value is the buyer's own estimate in the tender notice.",
    `<div class="picks bands">${choice("Any size", { min_value: "", max_value: "" }, !lo && !hi)}
      ${BANDS.map(([l, a, b]) => choice(l, { min_value: a, max_value: b }, String(a) === lo && String(b) === hi)).join("")}</div>`];
}

function renderAsk(u, step) {
  $("#ask").hidden = step === "done";
  if (step === "done") return;
  const [h, hint, body] = question(step, u);
  $("#qh").textContent = h; $("#hint").textContent = hint; $("#body").innerHTML = body;
  const i = STEPS.indexOf(step);
  document.querySelectorAll("#steps button").forEach((b, j) => {
    b.toggleAttribute("aria-current", j === i); if (j === i) b.setAttribute("aria-current", "step");
    b.classList.toggle("seen", j < i);
  });
  $("#back").hidden = i === 0;
  // Motion only for the step change: forward slides in from the right, back from the left.
  if (lastStep && lastStep !== step) {
    const dir = STEPS.indexOf(step) > STEPS.indexOf(lastStep) || lastStep === "done" ? "fwd" : "bwd";
    $("#panel").classList.remove("fwd", "bwd"); void $("#panel").offsetWidth; $("#panel").classList.add(dir);
    $("#qh").focus({ preventScroll: true });
  }
}

// Results: one row per tender; the facts open in place.
function status(t) {
  const d = daysLeft(t);
  if (d != null) return `<span class="st open">${d === 0 ? "Last day to bid is today" : d === 1 ? "1 day left to bid" : `${d} days left to bid`}</span>`;
  if (t.winner || t.award_value != null) return `<span class="st won">Awarded</span>`;
  return `<span class="st">${t.stage === "Cancelled" ? "Cancelled" : "Closed"}</span>`;
}
function row(t) {
  const portal = meta?.sources.find((s) => s.source === t.source);
  const facts = [["Last day to bid", fmtDate(t.closing, true)], ["Estimated value", rupees(t.estimate)], ["Deposit (EMD)", rupees(t.emd)],
    [t.source === "gem" ? "Lowest offer" : "Contract awarded for", rupees(t.award_value)], ["Winner", t.winner], ["Bids received", t.bids],
    ["Buyer", t.org], ["Office", t.dept], ["Place", t.location], ["Kind of work", t.category], ["Published", fmtDate(t.published)],
    ["Tender ID", t.source === "gem" ? t.ref_no : t.tender_id], ["Portal", portal?.label]].filter(([, v]) => v !== "" && v != null);
  const link = /^https?:\/\//.test(t.url || "") ? `<a class="portal" href="${esc(t.url)}" target="_blank" rel="noopener">Open this tender on the portal</a>` : "";
  const v = t.estimate ?? t.award_value;
  return `<li><details><summary><span class="t">${esc(t.title || "Untitled tender")}</span>
      <span class="who">${esc([t.org, portal?.state === "Central" ? "Central government" : portal?.state].filter(Boolean).join(", "))}</span>
      <span class="side">${v != null ? `<b>${rupees(v)}</b>` : ""}${status(t)}</span></summary>
    <div class="open-in"><dl>${facts.map(([k, x]) => `<div><dt>${esc(k)}</dt><dd>${esc(x)}</dd></div>`).join("")}</dl>${link}</div></details></li>`;
}
function emptyState(u) {
  const ways = [];
  if (u.get("status") && u.get("status") !== "all") ways.push(["Include closed and awarded tenders", { status: "all" }]);
  if (u.getAll("state").length || u.getAll("source").length) ways.push(["Search all of India", { state: "", source: "" }]);
  if (sizeWords(u)) ways.push(["Any size", { min_value: "", max_value: "" }]);
  if (u.get("q")) ways.push([`Remove “${trade(u.get("q"))?.[0] || u.get("q")}”`, { q: "" }]);
  return `<li class="empty"><p>No tenders match all your answers. Try one of these:</p>
    <div class="picks">${ways.map(([l, d]) => `<button type="button" class="pick" data-drop='${esc(JSON.stringify(d))}'><span>${esc(l)}</span></button>`).join("")}</div></li>`;
}

async function renderResults(u, step, append) {
  const show = step !== "what" || answered(u);
  $("#results").hidden = !show;
  if (!show) return;
  const p = new URLSearchParams();
  for (const [k, v] of u) if (API.includes(k)) p.append(k, v);
  const open = (u.get("status") || "all") === "open";
  $("#sort").querySelector('[value="closing"]').hidden = !open;
  const sort = u.get("sort") || (open ? "closing" : "newest");
  $("#sort").value = sort; p.set("sort", sort);
  p.set("page", page); p.set("size", 20);
  const words = sentence(u);
  if (!append) {
    $("#say").textContent = words + ": looking";
    $("#list").innerHTML = '<li class="skel"></li>'.repeat(4); $("#list").setAttribute("aria-busy", "true");
  }
  let data;
  try { data = await OP.search(p); } catch (e) {
    $("#say").textContent = "The search did not run";
    $("#list").innerHTML = `<li class="empty"><p>${esc(e.message || "No answer from the server")}. Check your connection, then try again.</p>
      <div class="picks"><button type="button" class="pick" id="retry"><span>Try again</span></button></div></li>`;
    $("#list").removeAttribute("aria-busy"); return;
  }
  if (url().toString() !== u.toString()) return;   // a newer search started
  $("#list").removeAttribute("aria-busy");
  const n = data.total;
  $("#say").innerHTML = `${esc(words)}: <span class="n">${n.toLocaleString("en-IN")}${data.capped ? "+" : ""} ${n === 1 ? "tender" : "tenders"}</span>`;
  const fix = OP.fixNote ? OP.fixNote(data) : "";
  $("#fix").hidden = !fix; $("#fix").innerHTML = fix;
  const html = data.rows.map(row).join("");
  if (append) $("#list").insertAdjacentHTML("beforeend", html);
  else $("#list").innerHTML = html || emptyState(u);
  $("#more").hidden = page * data.size >= n || page >= 200;
}

function render(append = false) {
  const u = url(), step = stepOf(u);
  if (!append) page = 1;
  $("#picked").hidden = !answered(u);
  $("#chips").innerHTML = chips(u);
  if (!append) renderAsk(u, step);
  renderResults(u, step, append);
  if (step === "done" && lastStep && lastStep !== "done") $("#say").focus({ preventScroll: false });
  lastStep = step;
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  const u = url(), step = stepOf(u);
  if (b.dataset.answer) return go(JSON.parse(b.dataset.answer), next(step));
  if (b.dataset.drop) return go(JSON.parse(b.dataset.drop));
  if (b.dataset.set) return go(JSON.parse(b.dataset.set));
  if (b.dataset.step) return go({}, b.dataset.step);
  if (b.id === "skip") return go({}, next(step));
  if (b.id === "back") return go({}, STEPS[STEPS.indexOf(step) - 1]);
  if (b.id === "more") { page++; return render(true); }
  if (b.id === "retry") return render();
  if (b.id === "all-states") { allStates = !allStates; renderAsk(u, step); $("#all-states").focus(); }
});
document.addEventListener("submit", (e) => {
  if (e.target.id !== "say-form") return;
  e.preventDefault();
  const q = $("#q").value.trim();
  go(q ? { q, category: "" } : {}, "where");
});
$("#sort").addEventListener("change", (e) => go({ sort: e.target.value }));
addEventListener("popstate", () => render());

OP.meta().then(async (m) => {
  meta = m;
  // Tenders per place: the index counts on the server; in the sample, count the sample itself.
  for (const s of m.sources) counts[s.state] = (counts[s.state] || 0) + Number(s.tenders || 0);
  if (OP.static) for (const st of Object.keys(counts)) counts[st] = (await OP.search(new URLSearchParams({ state: st, size: 1 }))).total;
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${m.sample.toLocaleString("en-IN")} tenders. The full index runs on the S1D Labs server.`; }
  render();
}).catch(() => { $("#hint").textContent = "The tender list did not load. Reload the page to try again."; });
