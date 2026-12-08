// Design P "Ask": one question box. On the live API with AI, OP.ask turns the question into search filters;
// elsewhere a small word-rule reader (parse, below) does it. The filters show as chips that the user can change.
// The URL holds the search with the API names, plus `ask` (the question) and `closing_within` (days, this design only).
const KEYS = ["q", "status", "state", "source", "category", "min_value", "max_value", "published_from", "published_to", "closing_within", "org", "sort", "exact"];
const SIZE = 25;
let meta = null, ai = false, aiRead = null, page = 1, last = null;
const nf = (n) => Number(n).toLocaleString("en-IN");

// ---------- the word-rule reader ----------
const SHORT = [["UP", "Uttar Pradesh"], ["MP", "Madhya Pradesh"], ["J&K", "Jammu and Kashmir"], ["AP", "Andhra Pradesh"],
  ["HP", "Himachal Pradesh"], ["TN", "Tamil Nadu"], ["WB", "West Bengal"]];
const UNIT = { crore: 1e7, crores: 1e7, cr: 1e7, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, thousand: 1e3, k: 1e3 };
const FILLER = new Set(("a an the in on at of for from to with and or all any show me find list give get which what where who are is " +
  "there tender tenders bid bids now please value worth rs inr soon").split(" "));
const iso = (d) => d.toISOString().slice(0, 10);

// parse("Road works in Assam over ₹1 crore", states, today) -> { p: URLSearchParams, spans: [{ s, e, k }] }.
// spans mark which words of the question became which filter key. today: a Date (a parameter, for the self-check).
function parse(text, states, today = new Date()) {
  const p = new URLSearchParams(), spans = [];
  if (/^\d{4}_[A-Za-z0-9]+_\d+_\d+$/.test(text.trim())) return { p: new URLSearchParams({ q: text.trim() }), spans: [] };   // a tender ID
  let rest = text, days = 0, year = false, closing = false, big = false, status = "";
  const take = (re, fn) => { rest = rest.replace(re, (m, ...a) => { const k = fn(m, ...a); if (!k) return m; spans.push({ s: a.at(-2), e: a.at(-2) + m.length, k }); return " ".repeat(m.length); }); };
  take(/\b(over|above|more than|at least|minimum|under|below|less than|up to|upto|maximum)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|thousand|k)?\b/gi, (m, op, n, u) => {
    const v = Math.round(parseFloat(n.replace(/,/g, "")) * (u ? UNIT[u.toLowerCase()] : 1));
    const k = /over|above|more|least|minimum/i.test(op) ? "min_value" : "max_value";
    p.set(k, v); return k;
  });
  take(/\b(this|next) (week|month)\b|\btoday\b/gi, (m) => { days = /today/i.test(m) ? 1 : /week/i.test(m) ? 7 : 30; return "closing_within"; });
  take(/\bthis year\b/gi, () => { year = true; return "published_from"; });
  take(/\b(closing|deadline)\b/gi, () => { closing = true; status = "open"; return "status"; });
  take(/\b(open|live)\b/gi, () => { status = "open"; return "status"; });
  take(/\b(awarded|awards?|won)\b/gi, () => { status = "awarded"; return "status"; });
  take(/\b(cancell?ed|cancellations?)\b/gi, () => { status = "cancelled"; return "status"; });
  take(/\bclosed\b/gi, () => { status = "closed"; return "status"; });
  take(/\b(biggest|largest|highest)\b/gi, () => { big = true; return "sort"; });
  take(/\b(latest|newest|recent)\b/gi, () => { p.set("sort", "newest"); return "sort"; });
  const named = new Set(states);
  take(/\bcentral (government|govt)\b/gi, () => named.has("Central") && (p.append("state", "Central"), "state"));
  for (const s of [...named].filter((s) => s !== "Central").sort((a, b) => b.length - a.length))
    take(new RegExp(`\\b${s}\\b`, "gi"), () => (p.getAll("state").includes(s) || p.append("state", s), "state"));
  for (const [abbr, s] of SHORT)   // capitals only: "UP" is a state, "set up" is not
    take(new RegExp(`(?<![\\w&])${abbr}(?![\\w&])`, abbr === "J&K" ? "gi" : "g"), () => named.has(s) && (p.getAll("state").includes(s) || p.append("state", s), "state"));
  take(/\b(works?|goods|services?)\b/gi, (m) => {
    const c = { work: "Works", works: "Works", goods: "Goods", service: "Services", services: "Services" }[m.toLowerCase()];
    if (!p.getAll("category").includes(c)) p.append("category", c);
    return "category";
  });
  if (status) p.set("status", status);
  if (days && status === "open") p.set("closing_within", days);
  else if (days) {
    p.set("published_from", iso(new Date(today - days * 864e5)));
    for (const x of spans) if (x.k === "closing_within") x.k = "published_from";
  }
  if (year) p.set("published_from", `${today.getFullYear()}-01-01`);
  if (closing || p.get("closing_within")) p.set("sort", "closing");
  if (big) p.set("sort", status === "awarded" ? "awarded" : "value");
  const words = [];
  for (const m of rest.matchAll(/[\p{L}\p{N}]+/gu)) if (!FILLER.has(m[0].toLowerCase())) { words.push(m[0].toLowerCase()); spans.push({ s: m.index, e: m.index + m[0].length, k: "q" }); }
  if (words.length) p.set("q", words.join(" "));
  // the API wants plain keys in this order; spans are sorted for the read-back line
  const out = new URLSearchParams();
  for (const k of KEYS) for (const v of p.getAll(k)) out.append(k, v);
  return { p: out, spans: spans.sort((a, b) => a.s - b.s) };
}

// The self-check: open the page with ?selftest=1 and read the console.
function selftest() {
  const states = ["Assam", "Kerala", "Uttar Pradesh", "Madhya Pradesh", "Jammu and Kashmir", "Bihar", "Central"];
  const today = new Date("2026-12-07T10:00:00+05:30");
  const cases = [
    ["Road works in Assam over ₹1 crore", "q=road&state=Assam&category=Works&min_value=10000000"],
    ["Hospital equipment tenders closing this week", "q=hospital+equipment&status=open&closing_within=7&sort=closing"],
    ["Biggest awards in Kerala this year", "status=awarded&state=Kerala&published_from=2026-01-01&sort=awarded"],
    ["Solar tenders open now", "q=solar&status=open"],
    ["UP road under 50 lakh", "q=road&state=Uttar+Pradesh&max_value=5000000"],
    ["pump to set up in bihar", "q=pump+set+up&state=Bihar"],
    ["J&K bridges above Rs. 10 lakh", "q=bridges&state=Jammu+and+Kashmir&min_value=1000000"],
    ["cancelled MP goods", "status=cancelled&state=Madhya+Pradesh&category=Goods"],
    ["awarded services this month", "status=awarded&category=Services&published_from=2026-11-07"],
    ["central government solar over 5,00,000", "q=solar&state=Central&min_value=500000"],
    ["largest open works", "status=open&category=Works&sort=value"],
    ["2024_PWD_123_1", "q=2024_PWD_123_1"],
  ];
  let pass = 0;
  for (const [text, want] of cases) {
    const got = parse(text, states, today).p.toString();
    console.assert(got === want, `parse("${text}")\n  got  ${got}\n  want ${want}`);
    if (got === want) pass++;
  }
  const sp = parse("Road works in Assam", states, today).spans.length;
  console.assert(sp === 3, "spans: road, works, Assam");
  console.log(`p.js self-check: ${pass} of ${cases.length} parse cases pass${sp === 3 ? ", spans pass" : ", spans FAIL"}`);
}

// ---------- words for filters ----------
const STATUS = { open: "Open for bids", awarded: "Awarded", closed: "Closed", cancelled: "Cancelled" };
const SORT = { newest: "Newest first", closing: "Closing soonest first", value: "Biggest estimate first", awarded: "Biggest award first", updated: "Latest added first" };
function chipText(k, v) {
  return {
    q: () => ["Words", v], exact: () => ["Spelling", "as typed"], source: () => ["Portal", meta.sources.find((s) => s.source === v)?.label || v], status: () => ["Status", STATUS[v] || v], state: () => ["State", v], category: () => ["Category", v],
    min_value: () => ["Value over", rupees(+v)], max_value: () => ["Value under", rupees(+v)],
    published_from: () => ["Published from", fmtDate(v)], published_to: () => ["Published until", fmtDate(v)],
    closing_within: () => ["Closes within", `${v} ${v == 1 ? "day" : "days"}`], org: () => ["Buyer", v], sort: () => ["Order", SORT[v] || v],
  }[k]();
}
// One plain sentence from the filters, for when the AI sentence is absent or out of date.
function describe(p) {
  const st = p.get("status"), parts = [];
  let head = [st === "open" ? "open" : (STATUS[st] || "").toLowerCase(), p.getAll("category").join(" and ").toLowerCase(), "tenders"].filter(Boolean).join(" ");
  head = head[0].toUpperCase() + head.slice(1);
  if (p.getAll("source").length) parts.push(`on ${p.getAll("source").map((v) => chipText("source", v)[1]).join(" or ")}`);
  if (p.getAll("state").length) parts.push(`in ${p.getAll("state").join(" or ")}`);
  if (p.get("q")) parts.push(`with the words “${p.get("q")}”`);
  if (p.get("org")) parts.push(`from buyers named “${p.get("org")}”`);
  if (p.get("min_value")) parts.push(`valued over ${rupees(+p.get("min_value"))}`);
  if (p.get("max_value")) parts.push(`valued under ${rupees(+p.get("max_value"))}`);
  if (p.get("closing_within")) parts.push(`that close within ${chipText("closing_within", p.get("closing_within"))[1]}`);
  if (p.get("published_from")) parts.push(`published from ${fmtDate(p.get("published_from"))}`);
  if (p.get("published_to")) parts.push(`published until ${fmtDate(p.get("published_to"))}`);
  const sort = p.get("sort") && SORT[p.get("sort")];
  return `${head}${parts.length ? " " + parts.join(", ") : ""}${sort ? `. ${sort}` : ""}.`;
}

// ---------- URL ----------
function current() {
  const u = new URLSearchParams(location.search), p = new URLSearchParams();
  for (const k of KEYS) for (const v of u.getAll(k)) if (v) p.append(k, v);
  return { ask: u.get("ask") || "", p };
}
function go(ask, p, push = true) {
  const u = new URLSearchParams();
  if (ask) u.set("ask", ask);
  for (const [k, v] of p) u.append(k, v);
  const s = u.toString();
  history[push ? "pushState" : "replaceState"](null, "", s ? `?${s}` : location.pathname);
  show();
}

// ---------- asking ----------
async function askNow(text) {
  text = text.trim();
  if (!text) return $("#q").focus();
  if (ai) {
    $("#go").disabled = true; $("#go").textContent = "Reading";
    try {
      const r = await OP.ask(text);
      const p = new URLSearchParams(r.params);
      aiRead = { key: p.toString(), explain: r.explain };
      return go(text, p);
    } catch (e) {
      if (e.status !== 503 && e.status !== 502) console.warn(e);
      mode("The AI reader did not answer, so simple word rules read your question.");
    } finally { $("#go").disabled = false; $("#go").textContent = "Ask"; }
  }
  aiRead = null;
  go(text, parse(text, meta.sources.map((s) => s.state)).p);
}
function mode(line) { $("#mode").hidden = !line; $("#mode").textContent = line; }

// ---------- showing ----------
function echo(ask, p) {
  if (!ask) return "";
  // Mark the words that became a filter that is still on. The word rules find the words, also when the AI read the question.
  const on = new Set(p.keys()), spans = parse(ask, meta.sources.map((s) => s.state)).spans.filter((x) => on.has(x.k));
  let html = "", at = 0;
  for (const x of spans) { if (x.s < at) continue; html += esc(ask.slice(at, x.s)) + `<mark>${esc(ask.slice(x.s, x.e))}</mark>`; at = x.e; }
  return `<span class="you">You asked</span> ${html}${esc(ask.slice(at))}`;
}
function chips(p) {
  const list = [...p].map(([k, v], i) => {
    const [name, val] = chipText(k, v);
    return `<li><button type="button" class="chip" data-i="${i}" aria-label="Change ${esc(name)}: ${esc(val)}"><span>${esc(name)}</span> <b>${esc(val)}</b></button>` +
      `<button type="button" class="chip-x" data-x="${i}" aria-label="Remove ${esc(name)}: ${esc(val)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7m0-7l-7 7"/></svg></button></li>`;
  });
  return list.join("") || `<li class="none">No filters: all tenders, newest first.</li>`;
}

async function show() {
  const { ask, p } = current();
  const asked = !!(ask || [...p].length);
  $("#q").value = ask;
  $("#edit").hidden = true;
  const swap = () => {
    document.body.classList.toggle("start", !asked);
    $("#examples").hidden = asked;
    $("#read").hidden = !asked;
    $("#results").hidden = !asked;
  };
  if (document.body.classList.contains("start") === asked && document.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches)
    document.startViewTransition(swap);
  else swap();
  if (!asked) return;
  $("#echo").innerHTML = echo(ask, p);
  $("#echo").hidden = !ask;
  const fromAi = aiRead && aiRead.key === p.toString();
  $("#explain").innerHTML = fromAi && aiRead.explain ? `${esc(aiRead.explain)} <span class="by">Read by AI. Check the filters.</span>` : esc(describe(p));
  $("#chips").innerHTML = chips(p);
  document.title = `${describe(p)} OpenProcure`;
  page = 1;
  await results(false);
}

const nowMs = () => Date.now();
async function results(append) {
  const { p } = current(), within = Number(p.get("closing_within") || 0);
  const s = new URLSearchParams(p);
  s.delete("closing_within");
  if (within) { s.set("status", "open"); s.set("sort", "closing"); }
  // shortcut: closing_within reads one page of 100 tenders closing soonest and cuts at the date; upgrade when the API has closing_to.
  s.set("size", within ? 100 : SIZE); s.set("page", page);
  if (!append) {
    $("#count").textContent = "Searching";
    $("#list").innerHTML = Array.from({ length: 5 }, () => `<li class="skel" aria-hidden="true"><span></span><span></span></li>`).join("");
    $("#summary").hidden = true; $("#summary").innerHTML = ""; $("#fix").hidden = true;
    $("#results").setAttribute("aria-busy", "true");
  }
  let d;
  try { d = await OP.search(s); }
  catch (e) {
    $("#results").removeAttribute("aria-busy");
    $("#count").textContent = "The search did not run";
    $("#list").innerHTML = `<li class="empty"><p>${esc(e.message || "No answer from the server")}.</p><p>Check the connection, then ask again. Fewer words also help.</p></li>`;
    $("#more").hidden = true; $("#sum-go").hidden = true;
    return;
  }
  $("#results").removeAttribute("aria-busy");
  if (within) {
    const end = nowMs() + within * 864e5, rows = d.rows.filter((t) => t.closing && ist(t.closing) <= end);
    d = { ...d, rows, total: rows.length, capped: rows.length === d.rows.length && d.total > rows.length };
  }
  last = append ? { ...d, rows: last.rows.concat(d.rows) } : d;
  $("#count").textContent = `${nf(d.total)}${d.capped ? "+" : ""} ${d.total === 1 ? "tender" : "tenders"}`;
  if (!append) { $("#fix").innerHTML = OP.fixNote(d); $("#fix").hidden = !d.fixed; }
  const html = d.rows.map(row).join("");
  if (append) $("#list").insertAdjacentHTML("beforeend", html);
  else $("#list").innerHTML = html || `<li class="empty"><p>No tender matches all these filters.</p><p>Remove a filter above, or ask with fewer words.</p></li>`;
  $("#more").hidden = within || page * d.size >= d.total || page >= 200;
  $("#sum-go").hidden = !ai || !d.total;
}

const stateOf = (src) => meta.sources.find((s) => s.source === src)?.state;
function flag(t) {
  const n = daysLeft(t);
  if (n != null) return `<span class="flag">${n === 0 ? "Closes today" : n === 1 ? "Closes tomorrow" : `Closes in ${n} days`}</span>`;
  if (t.winner || t.award_value != null) return `<span class="st won">Awarded</span>`;
  return `<span class="st">${t.stage === "Cancelled" ? "Cancelled" : t.closing ? "Closed" : esc(t.stage || "Status not given")}</span>`;
}
function row(t) {
  const won = t.award_value != null, v = won ? t.award_value : t.estimate;
  const facts = [["Estimated value", rupees(t.estimate)], ["EMD", rupees(t.emd)], [t.source === "gem" ? "Lowest offer" : "Award value", rupees(t.award_value)],
    ["Awarded on", fmtDate(t.awarded_on)], ["Bids close", fmtDate(t.closing, true)], ["Bids open", fmtDate(t.opening, true)],
    ["Published", fmtDate(t.published)], ["Bids received", t.bids], ["Buyer", [t.org, t.dept].filter(Boolean).join(", ")],
    ["Location", t.location], ["Category", t.category], ["Portal", meta.sources.find((s) => s.source === t.source)?.label],
    ["Tender ID", t.tender_id], ["Reference", t.ref_no]].filter(([, x]) => x !== "" && x != null);
  const link = /^https?:\/\//.test(t.url || "") ? `<a class="portal" href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal</a>` : "";
  return `<li><details><summary>
    <span class="t">${esc(t.title || "Untitled tender")}</span>
    <span class="who">${esc([t.org, stateOf(t.source)].filter(Boolean).join(", "))}</span>
    <span class="side">${v != null ? `<span class="amt">${rupees(v)}<small>${won ? (t.source === "gem" ? "lowest offer" : "award") : "estimate"}</small></span>` : ""}${flag(t)}</span>
  </summary><div class="body"><dl>${facts.map(([k, x]) => `<div><dt>${esc(k)}</dt><dd>${esc(x)}</dd></div>`).join("")}</dl>${link}</div></details></li>`;
}

// ---------- editing a chip ----------
let editing = null;
function editChip(i) {
  const { p } = current(), [k, v] = [...p][i], [name] = chipText(k, v);
  editing = i;
  const opts = (o) => Object.entries(o).map(([a, b]) => `<option value="${esc(a)}"${a === v ? " selected" : ""}>${esc(b)}</option>`).join("");
  const states = [...new Set(meta.sources.map((s) => s.state))].sort();
  const ctl = {
    status: () => `<select id="edit-in">${opts(STATUS)}</select>`,
    sort: () => `<select id="edit-in">${opts(SORT)}</select>`,
    state: () => `<select id="edit-in">${opts(Object.fromEntries(states.map((s) => [s, s])))}</select>`,
    category: () => `<select id="edit-in">${opts(Object.fromEntries(meta.categories.map((s) => [s, s])))}</select>`,
    closing_within: () => `<select id="edit-in">${opts({ 1: "1 day", 3: "3 days", 7: "7 days", 14: "14 days", 30: "30 days" })}</select>`,
    min_value: () => `<input id="edit-in" type="number" min="0" step="any" value="${+v / 1e5}" aria-describedby="edit-u"> <span id="edit-u">lakh rupees</span>`,
    published_from: () => `<input id="edit-in" type="date" value="${esc(v)}">`,
  };
  ctl.max_value = ctl.min_value; ctl.published_to = ctl.published_from;
  $("#edit-l").textContent = name;
  $("#edit-ctl").innerHTML = (ctl[k] || (() => `<input id="edit-in" type="text" maxlength="200" value="${esc(v)}">`))();
  $("#edit").hidden = false;
  $("#edit-in").focus();
}
$("#edit").addEventListener("submit", (e) => {
  e.preventDefault();
  const { ask, p } = current(), pairs = [...p], [k] = pairs[editing];
  let v = $("#edit-in").value.trim();
  if (k === "min_value" || k === "max_value") v = v === "" ? "" : String(Math.round(Number(v) * 1e5));
  if (v) pairs[editing] = [k, v]; else pairs.splice(editing, 1);
  go(ask, new URLSearchParams(pairs));
});
$("#edit-x").onclick = () => { $("#edit").hidden = true; $(`.chip[data-i="${editing}"]`)?.focus(); };

$("#chips").addEventListener("click", (e) => {
  const x = e.target.closest("[data-x]"), c = e.target.closest("[data-i]");
  if (x) {
    const { ask, p } = current(), pairs = [...p];
    pairs.splice(+x.dataset.x, 1);
    go(ask, new URLSearchParams(pairs));
    ($(".chip") || $("#q")).focus();
  } else if (c) editChip(+c.dataset.i);
});

// ---------- the AI summary ----------
$("#sum-go").onclick = async () => {
  const box = $("#summary"), btn = $("#sum-go");
  box.hidden = false; btn.disabled = true;
  box.innerHTML = `<p class="wait">Writing a summary of these tenders. This takes a few seconds.</p>`;
  try {
    const r = await OP.analyze(describe(current().p), last);
    box.innerHTML = `<p class="by">AI summary (${esc(r.model)}). Check each fact against the tenders below.</p><p class="text">${esc(r.text)}</p>`;
  } catch (e) {
    box.innerHTML = `<p class="wait">${e.status === 503 ? "AI summaries are not set up on this server." : "The AI service did not answer. Try again in a minute."}</p>`;
  } finally { btn.disabled = false; }
};

// ---------- start ----------
$("#form").addEventListener("submit", (e) => { e.preventDefault(); askNow($("#q").value); });
$("#examples").addEventListener("click", (e) => { const b = e.target.closest("[data-ask]"); if (b) { $("#q").value = b.textContent; askNow(b.textContent); } });
$("#more").onclick = () => { page++; results(true); };
addEventListener("popstate", show);

OP.meta().then((m) => {
  meta = m;
  ai = !OP.static && !!m.ai;
  if (OP.static) {
    mode("This preview reads your question with simple word rules. The full AI version runs on the S1D Labs server.");
    $("#sample").hidden = false;
    $("#sample").textContent = `This public preview searches a sample of ${nf(m.sample)} tenders. The full index runs on the S1D Labs server.`;
  } else if (!ai) mode("Simple word rules read your question. The AI version is not set up on this server.");
  if (new URLSearchParams(location.search).get("selftest")) selftest();
  show();
}).catch(() => { $("#mode").hidden = false; $("#mode").textContent = "The tender data did not load. Reload the page to try again."; });
