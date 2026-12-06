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

function card(t, i) {
  const d = daysLeft(t);
  const key = d != null ? `<span class="key soon">${d === 0 ? "Closes today" : d === 1 ? "Closes tomorrow" : `Closes in ${d} days`}</span>`
    : t.award_value ? `<span class="key won">${rupees(t.award_value)}<br><small>awarded</small></span>`
    : t.estimate ? `<span class="key">${rupees(t.estimate)}</span>` : `<span class="key dim">${esc(t.stage || "Closed")}</span>`;
  const facts = [["Estimated value", rupees(t.estimate)], [t.source === "gem" ? "Lowest offer" : "Awarded value", rupees(t.award_value)],
    ["Winner", t.winner], ["Bids close", fmtDate(t.closing, true)], ["Published", fmtDate(t.published)], ["Bids received", t.bids],
    ["Location", t.location], ["Category", t.category], ["Portal", meta?.sources.find((s) => s.source === t.source)?.label],
    ["Tender ID", t.source === "gem" ? t.ref_no : t.tender_id]].filter(([, v]) => v !== "" && v != null);
  const link = /^https?:\/\//.test(t.url || "") ? `<div class="go"><a href="${esc(t.url)}" target="_blank" rel="noopener">Open on the portal</a></div>` : "";
  return `<li style="--i:${i}"><details><summary>
      <span class="t">${esc(t.title || "Untitled tender")}</span>${key}
      <span class="who">${esc([t.org, stateOf(t.source)].filter(Boolean).join(", "))}</span></summary>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}${link}</dl></details></li>`;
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
  const html = data.rows.map((t, i) => card(t, i)).join("");
  if (append) $("#cards").insertAdjacentHTML("beforeend", html);
  else $("#cards").innerHTML = html || `<li class="empty">Nothing matches. Use fewer words or remove a filter.</li>`;
  $("#load").hidden = page * data.size >= data.total || page >= 200;
  if (data.total === 1) $("#cards details").open = true;
}

function set(change) { write({ ...read(), ...change }); run(); }
$("#search").addEventListener("submit", (e) => { e.preventDefault(); set({ q: $("#q").value.trim() }); });
$("#intents").addEventListener("click", (e) => {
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
  run();
});
