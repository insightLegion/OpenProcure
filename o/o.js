// Design O "Watchlist": a morning briefing. The user follows searches (words, a buyer, a state, a value floor);
// each is a query string kept in localStorage. Per watch: the tenders added since the last visit (since=, which
// compares scraped_at) and the newest five; then the open tenders of all watches that close first.
const KEY = "op-o-watches", LAST = "op-o-last", PREV = "op-o-prev";
const KEYS = ["q", "org", "state", "source", "category", "status", "min_value", "max_value"];   // what a watch can hold
const NAMES = { org: "Buyer", state: "State", source: "Portal", category: "Category", status: "Status" };
let meta = null;
const nf = (n) => Number(n).toLocaleString("en-IN");

// ---- visits: the previous visit stays fixed for this browser tab, so a reload does not reset the counts
const now = new Date().toISOString();
let prev = sessionStorage.getItem(PREV);
if (prev === null) { prev = localStorage.getItem(LAST) || ""; sessionStorage.setItem(PREV, prev); localStorage.setItem(LAST, now); }
const first = !prev;
const when = (iso) => new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

// ---- watches
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; } };
let watches = load();
const save = () => localStorage.setItem(KEY, JSON.stringify(watches));
function label(qs) {
  const p = new URLSearchParams(qs), out = [];
  for (const [k, v] of p) {
    if (k === "q") out.push(`“${v}”`);
    else if (k === "min_value") out.push(`Over ${rupees(Number(v))}`);
    else if (k === "max_value") out.push(`Up to ${rupees(Number(v))}`);
    else out.push(`${NAMES[k]}: ${v}`);
  }
  return out.join(" · ");
}
// "bridge", "buyer:NHAI", "state:assam", "over:1 crore" -> a query string, or throws with the reason
function parse(text) {
  const t = text.trim(); let m;
  if (!t) throw new Error("Type a word, or buyer:, state: or over: and a value.");
  if ((m = t.match(/^buyer\s*:\s*(.*)$/i))) {
    if (m[1].trim().length < 3) throw new Error("Type at least three letters of the buyer's name after buyer:");
    return new URLSearchParams({ org: m[1].trim() }).toString();
  }
  if ((m = t.match(/^state\s*:\s*(.*)$/i))) {
    const s = states().find((x) => x.toLowerCase() === m[1].trim().toLowerCase()) || states().find((x) => x.toLowerCase().startsWith(m[1].trim().toLowerCase()) && m[1].trim());
    if (!s) throw new Error(`No portal of a state named “${m[1].trim()}”. Try state:Assam or state:Kerala.`);
    return new URLSearchParams({ state: s }).toString();
  }
  if ((m = t.match(/^(?:over|above|min)\s*:?\s*(?:₹|rs\.?)?\s*([\d.,]+)\s*(crore|cr|lakh|lac|l)?\s*$/i))) {
    const n = Number(m[1].replace(/,/g, "")) * ({ crore: 1e7, cr: 1e7, lakh: 1e5, lac: 1e5, l: 1e5 }[(m[2] || "").toLowerCase()] || 1);
    if (!(n > 0)) throw new Error("Write the value as a number, for example over:50 lakh.");
    return new URLSearchParams({ min_value: Math.round(n) }).toString();
  }
  if (/^\w+\s*:/.test(t)) throw new Error("Use buyer:, state: or over:, or type words without a colon.");
  return new URLSearchParams({ q: t }).toString();
}
const states = () => [...new Set(meta.sources.map((s) => s.state).filter(Boolean))].sort();

function add(qs) {
  if (watches.includes(qs)) { $("#add-err").textContent = `You already watch ${label(qs)}.`; return; }
  watches.push(qs); save(); render();
}
function chips() {
  $("#chips").innerHTML = watches.map((w, i) => `<li><a href="#w${i}">${esc(label(w))}</a><button type="button" data-rm="${i}" aria-label="Stop watching ${esc(label(w))}"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7m0-7l-7 7"/></svg></button></li>`).join("")
    || `<li class="none">You watch nothing yet. Add a word, a buyer, a state or a value below.</li>`;
  const top = [...meta.sources].sort((a, b) => b.tenders - a.tenders)[0];
  const ideas = ["q=bridge", "q=solar", top && new URLSearchParams({ state: top.state }).toString(), "min_value=10000000", "org=National+Highways+Authority+of+India"]
    .filter((x) => x && !watches.includes(x)).slice(0, 4);
  $("#suggest").innerHTML = ideas.length ? `<span>Ideas:</span> ${ideas.map((x) => `<button type="button" data-add="${esc(x)}">${esc(label(x))}</button>`).join(" ")}` : "";
}

// ---- one watch
function item(t, isNew) {
  const d = t.published ? ist(t.published) : null, dl = daysLeft(t);
  const meta_ = [t.org, t.location, t.estimate > 0 && rupees(t.estimate), dl != null && (dl === 0 ? "closes today" : `closes in ${dl} ${dl === 1 ? "day" : "days"}`)].filter(Boolean).map(esc).join(" · ");
  return `<li><time class="tc" ${t.published ? `datetime="${esc(t.published)}"` : ""}>${d ? `<b>${d.toLocaleString("en-IN", { day: "numeric", timeZone: "Asia/Kolkata" })} ${d.toLocaleString("en-IN", { month: "short", timeZone: "Asia/Kolkata" })}</b>${d.getFullYear()}` : "<b>No date</b>"}</time>
    <div><a class="tl" href="${esc(t.url || "#")}" rel="noopener" target="_blank">${esc(t.title || t.tender_id)}<span class="sr"> (opens the portal page)</span></a>${isNew ? ' <span class="new">New</span>' : ""}
    <p class="tm">${meta_}</p></div></li>`;
}

async function watch(qs, i) {
  const box = $(`#w${i}`);
  const p = (extra) => { const x = new URLSearchParams(qs); for (const k in extra) x.set(k, extra[k]); return x; };
  let latest, fresh, open;
  try {
    [latest, fresh, open] = await Promise.all([
      OP.search(p({ sort: "updated", size: 5 })),
      first ? null : OP.search(p({ since: prev, size: 1 })),
      OP.search(p({ sort: "closing", size: 10 })),
    ]);
  } catch (e) {
    box.querySelector(".body").innerHTML = `<p class="quiet">This watch did not load (${esc(e.message || "no answer")}). Reload the page to try again.</p>`;
    box.removeAttribute("aria-busy");
    return { n: 0, open: [] };
  }
  const n = first ? latest.total : fresh.total, more = latest.capped ? "more than " : "";
  const line = first
    ? `${n === 1 ? "tender" : "tenders"} on this watch. On a first visit, all count as new.`
    : n ? `new since your last visit` : `Nothing new since ${esc(when(prev))}.`;
  const feed = OP.static
    ? `<span class="off">A feed reader can follow this watch on the S1D Labs server; this preview has no server.</span>`
    : `<a href="${esc(OP.api("search?" + p({ sort: "newest" }) + "&format=atom"))}">Follow in a feed reader</a>`;
  box.querySelector(".count").innerHTML = first || n ? `<span class="num">${more}${nf(n)}</span>` : "";
  box.querySelector(".count").classList.toggle("calm", !first && !n);
  box.querySelector(".body").innerHTML = `
    <p class="line">${line}</p>
    ${latest.rows.length ? `<h4 class="sub">Newest ${latest.rows.length === 1 ? "tender" : latest.rows.length + " tenders"} added</h4>
    <ol class="items">${latest.rows.map((t) => item(t, !first && t.scraped_at > prev)).join("")}</ol>`
      : `<p class="quiet">No tender ${OP.static ? "in the sample" : "in the index"} matches this watch. Check the spelling, or remove it and watch a shorter word.</p>`}
    ${OP.fixNote(latest) ? `<p class="fix">${OP.fixNote(latest, "../?" + p({ exact: 1 }))}</p>` : ""}
    <p class="links">${latest.total ? `<a href="../?${esc(p({}))}">See all ${more}${nf(latest.total)} in the search</a>` : ""}${feed}</p>`;
  box.removeAttribute("aria-busy");
  return { n, open: open.rows.map((t) => ({ t, w: label(qs) })) };
}

function soon(results) {
  const seen = new Map();
  for (const r of results) for (const { t, w } of r.open) {
    const k = t.source + "/" + t.tender_id, hit = seen.get(k);
    hit ? hit.w.includes(w) || hit.w.push(w) : seen.set(k, { t, w: [w] });
  }
  const list = [...seen.values()].sort((a, b) => (a.t.closing || "~").localeCompare(b.t.closing || "~")).slice(0, 10);
  $("#soon").innerHTML = list.length
    ? `<ol class="items closing">${list.map(({ t, w }) => { const dl = daysLeft(t); return `<li><time class="tc" datetime="${esc(t.closing)}"><b>${esc(ist(t.closing).toLocaleString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }))}</b>${esc(ist(t.closing).toLocaleString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }))}</time>
        <div><a class="tl" href="${esc(t.url || "#")}" rel="noopener" target="_blank">${esc(t.title || t.tender_id)}<span class="sr"> (opens the portal page)</span></a>
        <p class="tm">${[dl === 0 ? "Closes today" : `Closes in ${dl} ${dl === 1 ? "day" : "days"}`, t.org, t.estimate > 0 && rupees(t.estimate)].filter(Boolean).map(esc).join(" · ")}</p>
        <p class="on">On ${w.map(esc).join(", ")}</p></div></li>`; }).join("")}</ol>`
    : `<p class="quiet">No tender on your watches is open now. ${OP.static ? "The sample holds few open tenders. " : ""}When one opens, it shows here with its closing time.</p>`;
}

async function render() {
  chips();
  $("#add-err").textContent = "";
  $("#sections").innerHTML = watches.map((w, i) => `<section class="watch" id="w${i}" tabindex="-1" aria-busy="true" aria-labelledby="w${i}-h">
      <header><h3 id="w${i}-h">${esc(label(w))}</h3><p class="count"><span class="num sk"></span></p></header>
      <div class="body"><p class="line sk-line"></p><ol class="items">${'<li class="sk-item"><span></span><span></span></li>'.repeat(3)}</ol></div></section>`).join("");
  if (!watches.length) { $("#summary").textContent = "Add a watch to start your briefing."; $("#soon").innerHTML = `<p class="quiet">Your watches' open tenders show here, the first to close at the top.</p>`; return; }
  $("#summary").textContent = "Reading your watches.";
  const res = await Promise.all(watches.map(watch));
  const total = res.reduce((s, r) => s + r.n, 0), many = `${watches.length} ${watches.length === 1 ? "watch" : "watches"}`;
  $("#summary").innerHTML = first
    ? `This is your first visit, so every tender on your ${many} counts as new. From your next visit, the counts show only the tenders added after now.`
    : total
      ? `<b>${nf(total)} new ${total === 1 ? "tender" : "tenders"}</b> on your ${many} since your last visit on ${esc(when(prev))}.`
      : `No new tenders on your ${many} since your last visit on ${esc(when(prev))}. The newest ones are below.${OP.static ? " The sample in this preview does not change, so it has nothing new after your first visit." : ""}`;
  soon(res);
}

// A search from another design (?q=road&state=Assam) can be followed here.
function adopt() {
  const p = new URLSearchParams();
  for (const [k, v] of new URLSearchParams(location.search)) if (KEYS.includes(k) && v && !(k === "status" && v === "all")) p.append(k, v);
  const qs = p.toString(), box = $("#adopt");
  box.hidden = !qs || watches.includes(qs);
  if (box.hidden) return;
  box.innerHTML = `<p>Follow the search ${esc(label(qs))} every day?</p><button type="button" id="adopt-b">Watch this search</button>`;
  $("#adopt-b").addEventListener("click", () => { add(qs); box.hidden = true; });
}

$("#add").addEventListener("submit", (e) => {
  e.preventDefault();
  try { add(parse($("#watch-in").value)); $("#watch-in").value = ""; adopt(); }
  catch (err) { $("#add-err").textContent = err.message; $("#watch-in").focus(); }
});
document.addEventListener("click", (e) => {
  const rm = e.target.closest("[data-rm]"), ad = e.target.closest("[data-add]");
  if (rm) { watches.splice(Number(rm.dataset.rm), 1); save(); render(); adopt(); $("#watch-in").focus(); }
  if (ad) { add(ad.dataset.add); adopt(); }
});

(async () => {
  const d = new Date(), f = (o) => d.toLocaleString("en-IN", { ...o, timeZone: "Asia/Kolkata" });
  $("#day").textContent = f({ day: "numeric" }); $("#weekday").textContent = f({ weekday: "long" }); $("#month").textContent = f({ month: "long", year: "numeric" });
  $("#date").setAttribute("aria-label", f({ weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  try { meta = await OP.meta(); } catch (e) { $("#summary").textContent = `The data did not load (${e.message}). Check the connection, then reload the page.`; return; }
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${nf(meta.sample)} tenders. The full index runs on the S1D Labs server.`; }
  if (!Array.isArray(watches)) {   // first visit: two watches to start, so the briefing is not empty
    const top = [...meta.sources].sort((a, b) => b.tenders - a.tenders)[0];
    watches = ["q=road", top && new URLSearchParams({ state: top.state }).toString()].filter(Boolean); save();
    $("#add-help").insertAdjacentText("afterbegin", "Two watches are here to start: remove them or add your own. ");
  }
  watches = watches.filter((w) => typeof w === "string");
  adopt(); render();
})();
