// Design B: calm. URL holds the search; one short line per tender; the facts open in place.
const KEYS = ["q", "status", "state", "sort", "min_lakh", "org"];
let meta = null, page = 1;
const read = () => { const u = new URLSearchParams(location.search); return Object.fromEntries(KEYS.map((k) => [k, u.get(k) || ""])); };
function write(s) {
  const u = new URLSearchParams();
  for (const k of KEYS) if (s[k]) u.set(k, s[k]);
  history.pushState(null, "", u.toString() ? `?${u}` : location.pathname);
}
function params(s) {
  const p = new URLSearchParams({ page, size: 20 });
  for (const k of ["q", "status", "sort", "org", "state"]) if (s[k]) p.set(k, s[k]);
  if (s.min_lakh) p.set("min_value", Math.round(s.min_lakh * 1e5));
  return p;
}
const stateOf = (src) => meta?.sources.find((s) => s.source === src)?.state;

// Date block: the closing day of an open tender (that is what a bidder plans around), else the day it was published.
function when(t) {
  const d = daysLeft(t), won = t.winner || t.award_value != null;
  const day = d != null ? t.closing : t.published;
  if (!day) return `<span class="when"><b>?</b><i>no date</i></span>`;
  const x = new Date(day);
  return `<span class="when ${d != null ? "open" : won ? "won" : ""}"><b>${x.getDate()}</b><small>${x.toLocaleString("en-IN", { month: "short" })} ${x.getFullYear()}</small><i>${d != null ? "closes" : "published"}</i></span>`;
}
function tag(t) {
  const d = daysLeft(t);
  if (d != null) return `<span class="tag open">${d === 0 ? "Closes today" : d === 1 ? "Closes tomorrow" : `${d} days left`}</span>`;
  if (t.winner || t.award_value != null) return `<span class="tag won">Awarded</span>`;
  return `<span class="tag">${esc(t.stage === "Cancelled" ? "Cancelled" : "Closed")}</span>`;
}

function card(t, i) {
  const value = t.award_value ?? t.estimate;
  const facts = [["Estimated value", rupees(t.estimate)], [t.source === "gem" ? "Lowest offer" : "Awarded value", rupees(t.award_value)],
    ["Winner", t.winner], ["Bids close", fmtDate(t.closing, true)], ["Published", fmtDate(t.published)], ["Bids received", t.bids],
    ["Location", t.location], ["Category", t.category], ["Portal", meta?.sources.find((s) => s.source === t.source)?.label],
    ["Tender ID", t.source === "gem" ? t.ref_no : t.tender_id]].filter(([, v]) => v !== "" && v != null);
  const link = /^https?:\/\//.test(t.url || "") ? `<div class="go"><a href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal</a></div>` : "";
  return `<li style="--i:${i}"><details><summary>
      ${when(t)}
      <span class="main"><span class="t">${esc(t.title || "Untitled tender")}</span>
        <span class="who">${esc([t.org, stateOf(t.source)].filter(Boolean).join(", "))}</span></span>
      <span class="key">${value != null ? `<span class="amt">${rupees(value)}</span>` : ""}${tag(t)}</span></summary>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}${link}</dl></details></li>`;
}

// Landing: the next deadlines, the biggest recent awards, and the states, so the first screen already answers something.
function mini(t) {
  const v = t.award_value ?? t.estimate;
  return `<li data-q="${esc(t.source === "gem" ? t.ref_no : t.tender_id)}">${when(t)}<span><span class="mt">${esc(t.title || "Untitled tender")}</span>
    <span class="ms">${esc([stateOf(t.source), v != null && rupees(v)].filter(Boolean).join(", "))}</span></span></li>`;
}
async function landing() {
  const fill = async (sel, p) => {
    try { const r = (await OP.search(p)).rows; $(sel).innerHTML = r.map(mini).join("") || `<li class="ms">None in this sample.</li>`; }
    catch { $(sel).innerHTML = `<li class="ms">Could not load this list.</li>`; }
  };
  const year = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  fill("#soon", "status=open&sort=closing&size=4");
  fill("#won", `status=awarded&sort=awarded&size=4&published_from=${year}`);
  const n = {};
  for (const s of meta.sources) n[s.state] = (n[s.state] || 0) + Number(s.tenders || 0);
  $("#statelist").innerHTML = Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 9)
    .map(([s, c]) => `<li><button type="button" data-set='${esc(JSON.stringify({ state: s }))}'><span>${esc(s)}</span><small>${c.toLocaleString("en-IN")}</small></button></li>`).join("");
}

async function run(append = false) {
  const s = read();
  const searched = Object.values(s).some(Boolean);
  document.body.classList.toggle("searched", searched);
  $("#results").hidden = !searched;
  $("#q").value = s.q;
  for (const k of ["status", "state", "sort", "min_lakh", "org"]) $(`#${k}`).value = s[k] || (k === "sort" ? "newest" : "");
  for (const b of document.querySelectorAll("[data-set]")) b.setAttribute("aria-pressed", Object.entries(JSON.parse(b.dataset.set)).every(([k, v]) => s[k] === v));
  if (!searched) return;
  if (!append) { page = 1; $("#count").textContent = "Searching"; }
  let data;
  try { data = await OP.search(params(s)); } catch (e) {
    $("#count").textContent = "The search did not run"; $("#cards").innerHTML = `<li class="empty">${esc(e.message)}. Try fewer words.</li>`; return;
  }
  $("#count").textContent = `${data.total.toLocaleString("en-IN")}${data.capped ? "+" : ""} ${data.total === 1 ? "tender" : "tenders"}`;
  if (!append) { $("#fix").innerHTML = OP.fixNote(data); $("#fix").hidden = !data.fixed; }
  const html = data.rows.map((t, i) => card(t, i)).join("");
  if (append) $("#cards").insertAdjacentHTML("beforeend", html);
  else $("#cards").innerHTML = html || `<li class="empty">Nothing matches. Use fewer words or remove a filter.</li>`;
  $("#load").hidden = page * data.size >= data.total || page >= 200;
  if (data.total === 1) $("#cards details").open = true;
}

function set(change) { write({ ...read(), ...change }); run(); }
$("#search").addEventListener("submit", (e) => { e.preventDefault(); set({ q: $("#q").value.trim() }); });
document.addEventListener("click", (e) => {
  const li = e.target.closest(".mini li[data-q]"); if (li) return set({ q: li.dataset.q, status: "", sort: "", state: "" });
  const b = e.target.closest("[data-set]"); if (!b) return;
  const v = JSON.parse(b.dataset.set);
  set(b.getAttribute("aria-pressed") === "true" ? Object.fromEntries(Object.keys(v).map((k) => [k, ""])) : { status: "", sort: "", ...v });
});
for (const k of ["status", "state", "sort"]) $(`#${k}`).addEventListener("change", (e) => set({ [k]: e.target.value }));
$("#more-btn").onclick = (e) => { const open = $("#more").hidden; $("#more").hidden = !open; e.target.setAttribute("aria-expanded", open); };
$("#more").addEventListener("submit", (e) => { e.preventDefault(); set({ min_lakh: $("#min_lakh").value, org: $("#org").value.trim() }); });
$("#load").onclick = () => { page++; run(true); };
addEventListener("popstate", () => run());

OP.meta().then((m) => {
  meta = m;
  const states = [...new Set(m.sources.map((s) => s.state))].sort();
  $("#state").insertAdjacentHTML("beforeend", states.map((s) => `<option>${esc(s)}</option>`).join(""));
  $("#sub").textContent = `${m.tenders.toLocaleString("en-IN")} tenders from ${m.sources.length} central and state portals, in one place.`;
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${m.sample.toLocaleString("en-IN")} tenders. The full index runs on the S1D Labs server.`; }
  landing();
  run();
});
