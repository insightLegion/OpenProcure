// Design J: phone first. Search at the bottom, filters in a bottom sheet, a tender opens as a full-screen sheet.
// The URL holds the search (API names) and the open tender (?tender=source/id), so Back closes the sheet.
const API = ["q", "status", "state", "source", "category", "min_value", "max_value", "published_from", "published_to", "org", "winner", "sort", "exact"];
const STATUS = [["open", "Open for bids"], ["awarded", "Awarded"], ["closed", "Closed"], ["cancelled", "Cancelled"], ["all", "Any status"]];
const SORTS = [["closing", "Closing soonest"], ["newest", "Newest"], ["value", "Biggest value"], ["awarded", "Biggest award"]];
const BANDS = [["Under ₹10 lakh", "", "1000000"], ["₹10 lakh to ₹1 crore", "1000000", "10000000"], ["₹1 crore to ₹10 crore", "10000000", "100000000"], ["Above ₹10 crore", "100000000", ""]];
const TITLE = { open: "Open tenders", awarded: "Awarded tenders", closed: "Closed tenders", cancelled: "Cancelled tenders", all: "All tenders" };
let meta = null, page = 1, counts = {}, draft = null, pushedDetail = false, busy = false, shown = null;

const url = () => new URLSearchParams(location.search);
const searchKey = () => { const u = url(); u.delete("tender"); return u.toString(); };
// No status in the URL means open tenders, closing first: the list a bidder needs.
const statusOf = (u) => u.get("status") || "open";
const sortOf = (u) => u.get("sort") || (statusOf(u) === "open" ? "closing" : "newest");
function apiParams(u) {
  const p = new URLSearchParams();
  for (const [k, v] of u) if (API.includes(k)) p.append(k, v);
  p.set("status", statusOf(u)); p.set("sort", sortOf(u));
  if (p.get("sort") === "closing" && p.get("status") !== "open") p.set("sort", "newest");   // closing order means open only
  return p;
}
const portal = (t) => meta?.sources.find((s) => s.source === t.source);
const place = (t) => { const s = portal(t)?.state; return s === "Central" ? "Central government" : s; };
const bandOf = (u) => BANDS.find(([, a, b]) => a === (u.get("min_value") || "") && b === (u.get("max_value") || ""));

// The big figure of a card: days left for an open tender, else what happened.
function figure(t) {
  const d = daysLeft(t);
  if (d != null) return `<span class="fig open${d <= 3 ? " soon" : ""}">${d === 0 ? `<b class="word">Today</b>` : `<b>${d}</b>`}<small>${d === 0 ? "last day" : d === 1 ? "day left" : "days left"}</small></span>`;
  const won = t.winner || t.award_value != null;
  return `<span class="fig ${won ? "won" : "past"}"><small>${won ? "Awarded" : t.stage === "Cancelled" ? "Cancelled" : "Closed"}</small></span>`;
}
const closes = (t) => t.closing ? `${daysLeft(t) != null ? "Closes" : "Closed"} ${fmtDate(t.closing, true)}` : "No closing date";
function card(t) {
  const u = url(); u.set("tender", `${t.source}/${t.tender_id}`);
  const v = t.award_value ?? t.estimate;
  return `<li><a class="card" href="?${esc(u)}" data-src="${esc(t.source)}" data-id="${esc(t.tender_id)}">
    ${figure(t)}
    <span class="body"><span class="t">${esc(t.title || "Untitled tender")}</span>
      <span class="org">${esc(t.org || "Buyer not named")}</span>
      <span class="facts">${v != null ? `<b>${rupees(v)}</b>` : ""}${place(t) ? `<span>${esc(place(t))}</span>` : ""}</span>
      <span class="when">${closes(t)}</span></span></a></li>`;
}

// Chips of the filters in use; a tap removes one.
function active(u) {
  const c = [], chip = (label, drop) => c.push(`<li><button type="button" data-drop='${esc(JSON.stringify(drop))}' aria-label="Remove filter: ${esc(label)}">${esc(label)}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg></button></li>`);
  if (u.get("q")) chip(`“${u.get("q")}”`, { q: "" });
  if (statusOf(u) !== "all") chip(STATUS.find((s) => s[0] === statusOf(u))[1], { status: "all" });
  for (const x of u.getAll("state")) chip(x === "Central" ? "Central government" : x, { state: u.getAll("state").filter((y) => y !== x) });
  for (const x of u.getAll("source")) chip(meta?.sources.find((s) => s.source === x)?.label || x, { source: u.getAll("source").filter((y) => y !== x) });
  for (const x of u.getAll("category")) chip(x, { category: u.getAll("category").filter((y) => y !== x) });
  if (u.get("min_value") || u.get("max_value")) chip(bandOf(u)?.[0] || [u.get("min_value") && `From ${rupees(+u.get("min_value"))}`, u.get("max_value") && `up to ${rupees(+u.get("max_value"))}`].filter(Boolean).join(" "), { min_value: "", max_value: "" });
  if (u.get("org")) chip(`Buyer “${u.get("org")}”`, { org: "" });
  if (u.get("published_from") || u.get("published_to")) chip("Published dates", { published_from: "", published_to: "" });
  return c.join("");
}
function go(change) {
  const u = url(); u.delete("tender");
  for (const [k, v] of Object.entries(change)) { u.delete(k); for (const x of [].concat(v)) if (x !== "" && x != null) u.append(k, x); }
  history.pushState(null, "", u.toString() ? "?" + u : location.pathname);
  render();
}

async function render(append = false) {
  const u = url(); u.delete("tender");
  shown = u.toString();
  if (!append) page = 1;
  $("#q").value = u.get("q") || "";
  $("#title").textContent = TITLE[statusOf(u)] || "Tenders";
  $("#active").innerHTML = active(u);
  const n = $("#active").children.length - (statusOf(u) === "open" && !u.get("status") ? 1 : 0);
  $("#badge").hidden = !n; $("#badge").textContent = n;
  $("#open-sheet").querySelector(".sr").textContent = n ? `Filters, ${n} in use` : "Filters";
  if (!append) { $("#cards").innerHTML = '<li class="skel"></li>'.repeat(5); $("#cards").setAttribute("aria-busy", "true"); $("#more").hidden = true; }
  const p = apiParams(u); p.set("page", page); p.set("size", 20);
  let data;
  busy = true;
  try { data = await OP.search(p); } catch (e) {
    busy = false;
    $("#count").textContent = "The search did not run";
    $("#cards").innerHTML = `<li class="empty"><p>${esc(e.message || "No answer from the server")}. Check your connection, then try again.</p><button type="button" class="pill" id="retry">Try again</button></li>`;
    $("#cards").removeAttribute("aria-busy"); return;
  }
  busy = false;
  if (searchKey() !== u.toString()) return;   // a newer search started
  $("#cards").removeAttribute("aria-busy");
  const total = data.total, by = SORTS.find((s) => s[0] === p.get("sort"))?.[1].toLowerCase();
  $("#count").textContent = `${total.toLocaleString("en-IN")}${data.capped ? "+" : ""} ${total === 1 ? "tender" : "tenders"}, ${by} first`;
  const fix = OP.fixNote ? OP.fixNote(data) : "";
  $("#fix").hidden = !fix; $("#fix").innerHTML = fix;
  const html = data.rows.map(card).join("");
  if (append) $("#cards").insertAdjacentHTML("beforeend", html);
  else $("#cards").innerHTML = html || `<li class="empty"><p>No tenders match. Use fewer words or remove a filter.</p>
    ${statusOf(u) === "open" ? `<button type="button" class="pill" data-drop='{"status":"all"}'>Include closed and awarded tenders</button>` : ""}
    <button type="button" class="pill" id="clear-all">Clear all filters</button></li>`;
  $("#more").hidden = page * data.size >= total || page >= 200;
}

// Filter sheet: changes go into a draft; the button shows how many tenders the draft finds.
function chipset(name, key, items, multi) {
  const on = (v) => multi ? draft.getAll(key).includes(v) : (key === "status" ? statusOf(draft) : key === "sort" ? sortOf(draft) : draft.get(key) || "") === v;
  return `<fieldset><legend>${name}</legend><div class="chips">${items.map(([v, label, extra]) =>
    `<button type="button" class="chip" aria-pressed="${on(v)}" data-key="${key}" data-v="${esc(v)}"${multi ? " data-multi" : ""}>${esc(label)}${extra ? `<small>${extra}</small>` : ""}</button>`).join("")}</div></fieldset>`;
}
function sheetBody() {
  const states = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const band = bandOf(draft)?.[0] || (draft.get("min_value") || draft.get("max_value") ? "custom" : "");
  $("#sheet-body").innerHTML =
    chipset("Status", "status", STATUS, false) +
    chipset("Order", "sort", SORTS.filter(([v]) => v !== "closing" || statusOf(draft) === "open"), false) +
    chipset("Kind of work", "category", (meta?.categories || []).map((c) => [c, c]), true) +
    `<fieldset><legend>Value</legend><div class="chips">${[["Any value", "", ""], ...BANDS].map(([l, a, b]) =>
      `<button type="button" class="chip" aria-pressed="${band === (a || b ? l : "")}" data-band='${esc(JSON.stringify([a, b]))}'>${esc(l)}</button>`).join("")}</div></fieldset>` +
    chipset("Place", "state", states.map(([s, c]) => [s, s === "Central" ? "Central government" : s, c ? c.toLocaleString("en-IN") : ""]), true);
  countDraft();
}
let countTimer;
function countDraft() {
  clearTimeout(countTimer);
  $("#apply").textContent = "Show tenders";
  countTimer = setTimeout(async () => {
    const p = apiParams(draft); p.set("size", 1);
    try { const n = (await OP.search(p)).total; $("#apply").textContent = n ? `Show ${n.toLocaleString("en-IN")} ${n === 1 ? "tender" : "tenders"}` : "No tenders match"; } catch { /* the button keeps its plain label */ }
  }, 150);
}
function openSheet() {
  draft = url(); draft.delete("tender");
  sheetBody();
  $("#sheet").showModal();
}

// Detail sheet.
async function openDetail(src, id, push) {
  if (push) { const u = url(); u.set("tender", `${src}/${id}`); history.pushState(null, "", "?" + u); pushedDetail = true; }
  const box = $("#detail-body");
  box.innerHTML = `<div class="skel tall"></div>`; $("#detail-foot").innerHTML = "";
  if (!$("#detail").open) $("#detail").showModal();
  let t;
  try { t = await OP.tender(src, id); } catch (e) { box.innerHTML = `<p class="empty">The tender did not load: ${esc(e.message)}. Go back and try again.</p>`; return; }
  if (!t) { box.innerHTML = `<p class="empty">This tender is not in the index any more. Go back to the list.</p>`; return; }
  const d = daysLeft(t), won = t.winner || t.award_value != null;
  const big = d != null
    ? `<div class="hero open${d <= 3 ? " soon" : ""}"><b>${d === 0 ? "Today" : d}</b><span>${d === 0 ? "is the last day to bid" : d === 1 ? "day left to bid" : "days left to bid"}<br>Closes ${esc(fmtDate(t.closing, true))}</span></div>`
    : `<div class="hero past"><span>${won ? "Awarded" : t.stage === "Cancelled" ? "Cancelled" : "Closed for bids"}${t.closing ? `<br>Bids closed ${esc(fmtDate(t.closing, true))}` : ""}</span></div>`;
  const facts = [["Estimated value", rupees(t.estimate)], ["Deposit (EMD)", rupees(t.emd)],
    [t.source === "gem" ? "Lowest offer" : "Awarded value", rupees(t.award_value)], ["Awarded on", fmtDate(t.awarded_on)], ["Winner", t.winner],
    ["Bids received", t.bids], ["Bids open", fmtDate(t.opening, true)], ["Published", fmtDate(t.published)],
    ["Office", t.dept], ["Location", t.location], ["Kind of work", [t.category, t.product].filter(Boolean).join(", ")], ["Tender type", t.tender_type],
    ["Stage", t.stage], ["Reference", t.ref_no], ["Tender ID", t.tender_id], ["Portal", portal(t)?.label], ["Checked", t.scraped_at && ago(t.scraped_at)]]
    .filter(([, v]) => v !== "" && v != null);
  const bids = (t.bids_list || []).filter((b) => b.bidder);
  box.innerHTML = `${big}<h2 id="d-title">${esc(t.title || "Untitled tender")}</h2>
    <p class="d-org">${esc([t.org, place(t)].filter(Boolean).join(", "))}</p>
    <dl class="d-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
    ${bids.length ? `<h3>Bidders</h3><ul class="d-bids">${bids.map((b) => `<li>${esc(b.bidder)}${b.status ? `<small>${esc(b.status)}</small>` : ""}</li>`).join("")}</ul>` : ""}
    <p class="d-note">An award value is the contract value, not money spent. Values are as the portal publishes them.</p>`;
  $("#detail-foot").innerHTML = /^https?:\/\//.test(t.url || "")
    ? `<a class="primary" href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal</a>`
    : `<p class="d-note">The portal gave no link for this tender. Search its ID on the portal.</p>`;
  $("#d-title").setAttribute("tabindex", "-1");
  $("#d-title").focus();   // screen readers start at the title, not at the back button
}
function closeDetail() {
  if (!url().has("tender")) return $("#detail").close();
  if (pushedDetail) { pushedDetail = false; history.back(); }
  else { const u = url(); u.delete("tender"); history.replaceState(null, "", u.toString() ? "?" + u : location.pathname); $("#detail").close(); render(); }
}
function syncDetail() {
  const t = url().get("tender");
  if (t) { const i = t.indexOf("/"); openDetail(t.slice(0, i), t.slice(i + 1), false); }
  else if ($("#detail").open) $("#detail").close();
}

// Share: the phone's share menu when there is one, else copy the link.
let toastTimer;
function toast(msg) { $("#toast").textContent = msg; $("#toast").classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => $("#toast").classList.remove("on"), 2400); }
async function share(title) {
  const link = location.href;
  if (navigator.share) { try { await navigator.share({ title, url: link }); } catch { /* the user closed the share menu */ } return; }
  try { await navigator.clipboard.writeText(link); toast("Link copied"); } catch { toast("Copy the link from the address bar"); }
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a.card");
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); return openDetail(a.dataset.src, a.dataset.id, true); }
  const b = e.target.closest("button"); if (!b) return;
  if (b.dataset.drop) return go(JSON.parse(b.dataset.drop));
  if (b.id === "clear-all") return go(Object.fromEntries(API.map((k) => [k, ""])));
  if (b.id === "retry") return render();
  if (b.id === "more") { page++; return render(true); }
  if (b.id === "open-sheet") return openSheet();
  if (b.id === "close-sheet") return $("#sheet").close();
  if (b.id === "close-detail") return closeDetail();
  if (b.id === "share-search") return share(`${$("#title").textContent}: OpenProcure`);
  if (b.id === "share-tender") return share($("#d-title")?.textContent || "Tender");
  if (b.id === "clear") { const q = draft.get("q"); draft = new URLSearchParams(q ? { q } : {}); return sheetBody(); }
  if (b.id === "apply") { $("#sheet").close(); const q = draft; history.pushState(null, "", q.toString() ? "?" + q : location.pathname); return render(); }
  if (b.dataset.key) {
    const k = b.dataset.key, v = b.dataset.v;
    if (b.hasAttribute("data-multi")) { const now = draft.getAll(k); draft.delete(k); for (const x of now.includes(v) ? now.filter((y) => y !== v) : [...now, v]) draft.append(k, x); }
    else draft.set(k, v);
    if (k === "status" && v !== "open" && draft.get("sort") === "closing") draft.delete("sort");
  } else if (b.dataset.band) {
    const [lo, hi] = JSON.parse(b.dataset.band);
    draft.delete("min_value"); draft.delete("max_value");
    if (lo) draft.set("min_value", lo); if (hi) draft.set("max_value", hi);
  } else return;
  const y = $("#sheet-body").scrollTop, key = b.dataset.key || "band", v = b.dataset.v ?? b.dataset.band;
  sheetBody();
  $("#sheet-body").scrollTop = y;
  [...$("#sheet-body").querySelectorAll("button")].find((x) => (x.dataset.key || "band") === key && (x.dataset.v ?? x.dataset.band) === v)?.focus();
});
// Tap on the dim area outside a sheet closes it.
for (const d of [$("#sheet"), $("#detail")]) d.addEventListener("click", (e) => { if (e.target === d) d.id === "detail" ? closeDetail() : d.close(); });
$("#detail").addEventListener("cancel", (e) => { e.preventDefault(); closeDetail(); });
$("#dock").addEventListener("submit", (e) => { e.preventDefault(); $("#q").blur(); go({ q: $("#q").value.trim() }); });
// Load the next page when the button scrolls into view; the button also works on its own.
new IntersectionObserver((es) => { if (es[0].isIntersecting && !$("#more").hidden && !busy) $("#more").click(); }, { rootMargin: "300px" }).observe($("#more"));
addEventListener("popstate", () => { pushedDetail = false; syncDetail(); if (searchKey() !== shown) render(); });

OP.meta().then(async (m) => {
  meta = m;
  for (const s of m.sources) counts[s.state] = (counts[s.state] || 0) + Number(s.tenders || 0);
  // In the sample, count the sample, so the numbers in the sheet match what a search finds.
  if (OP.static) {
    for (const st of Object.keys(counts)) counts[st] = (await OP.search(new URLSearchParams({ state: st, size: 1 }))).total;
    $("#sample").hidden = false;
    $("#sample").textContent = `This public preview searches a sample of ${m.sample.toLocaleString("en-IN")} tenders. The full index runs on the S1D Labs server.`;
  }
  render();
  syncDetail();
}).catch(() => { $("#count").textContent = "The tender list did not load. Reload the page to try again."; });
