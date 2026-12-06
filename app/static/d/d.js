// Design D: Notice. Each tender reads as a Notice Inviting Tender (NIT) extract. The URL holds the search.
const KEYS = ["q", "status", "state", "sort"];
const DEF = { status: "open", sort: "closing" };   // a contractor opens the page to find work they can still bid on
let meta = null, page = 1;

function read() {
  const u = new URLSearchParams(location.search);
  const s = Object.fromEntries(KEYS.map((k) => [k, u.get(k) || DEF[k] || ""]));
  if (s.sort === "closing" && s.status !== "open") s.sort = "newest";   // the API sorts by closing date only over open tenders
  return s;
}
function write(s) {
  const u = new URLSearchParams();
  for (const k of KEYS) if (s[k] && s[k] !== DEF[k]) u.set(k, s[k]);
  history.pushState(null, "", u.toString() ? `?${u}` : location.pathname);
}
const portal = (src) => meta?.sources.find((s) => s.source === src);
const SIZE = 20;

function standing(t) {
  const d = daysLeft(t);
  if (d != null) return ["open", d === 0 ? "Open, closes today" : d === 1 ? "Open, closes tomorrow" : `Open, ${d} days left`];
  if (t.stage === "Cancelled") return ["off", "Cancelled"];
  if (t.winner || t.award_value != null) return ["won", "Awarded"];
  return ["off", "Closed"];
}

// One cell of the NIT schedule: English label, Hindi label as on a printed notice (hidden from screen readers: it repeats the English).
const cell = (en, hi, v, cls = "") => `<div class="${cls}"><dt>${en}<span lang="hi" aria-hidden="true">${hi}</span></dt>
  <dd>${v ? esc(v).replace(/ (am|pm)$/, "\u00a0$1") : `<span class="na">Not given</span>`}</dd></div>`;

function notice(t, i) {
  const [cls, words] = standing(t), id = `n${page}-${i}`, p = portal(t.source);
  const facts = [["Department", t.dept], ["Location", t.location], ["Product", t.product], ["Tender type", t.tender_type],
    ["Stage on the portal", t.stage], ["Bids received", t.bids], [t.source === "gem" ? "Lowest offer" : "Awarded value", rupees(t.award_value)],
    ["Awarded on", fmtDate(t.awarded_on)], ["Winner", t.winner], ["Portal", p?.label], ["Record read", t.scraped_at && ago(t.scraped_at)]]
    .filter(([, v]) => v !== "" && v != null);
  const link = /^https?:\/\//.test(t.url || "")
    ? `<a class="portal" href="${esc(t.url)}" target="_blank" rel="noopener">View on the portal<span class="sr"> (opens in a new tab)</span>
       <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3H3v10h10v-3M9 2h5v5M14 2 7 9"/></svg></a>` : "";
  return `<li><article class="nit" aria-labelledby="${id}">
    <div class="head">
      <p class="no"><span>NIT no.</span> ${esc(t.ref_no || t.tender_id)}</p>
      <p class="state ${cls}">${words}</p>
    </div>
    <p class="by">${esc([t.org, p?.state !== "Central" && p?.state].filter(Boolean).join(", "))}</p>
    <h3 class="work" id="${id}">${esc(t.title || "Untitled tender")}</h3>
    <dl class="sched">
      ${cell("Estimated cost", "अनुमानित लागत", rupees(t.estimate))}
      ${cell("EMD", "धरोहर राशि", rupees(t.emd))}
      ${cell("Published", "प्रकाशन तिथि", fmtDate(t.published))}
      ${cell("Bid closing", "अंतिम तिथि", fmtDate(t.closing, true), cls === "open" ? "due" : "")}
      ${cell("Bid opening", "खुलने की तिथि", fmtDate(t.opening, true))}
    </dl>
    <p class="ids">Tender ID ${esc(t.tender_id)}<span>${esc(t.category || "")}</span><span>${esc(p?.label ? p.label + " portal" : t.source)}</span></p>
    <div class="foot-row">
      <details><summary>More details</summary>
        <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl></details>
      ${link}
    </div>
  </article></li>`;
}

const PHRASE = { open: "open for bids", awarded: "awarded", closed: "closed", cancelled: "cancelled", all: "" };
function heading(s, data) {
  const n = data.total;
  return [`${n.toLocaleString("en-IN")}${data.capped ? "+" : ""} ${n === 1 ? "notice" : "notices"}`, PHRASE[s.status],
    s.state && (s.state === "Central" ? "on central portals" : `in ${s.state}`), s.q && `for “${s.q}”`].filter(Boolean).join(" ");
}

async function run(append = false) {
  const s = read();
  $("#q").value = s.q;
  for (const k of ["status", "state", "sort"]) $(`#${k}`).value = s[k];
  if (!append) { page = 1; $("#count").textContent = "Searching"; $("#fix").innerHTML = ""; }
  const p = new URLSearchParams({ page, size: SIZE });
  for (const k of KEYS) if (s[k]) p.set(k, s[k]);
  let data;
  try { data = await OP.search(p); } catch (e) {
    $("#count").textContent = "The search did not run";
    $("#notices").innerHTML = `<li class="empty">${esc(e.message)}. Wait a moment and search again, or use fewer words.</li>`;
    $("#load").hidden = true; return;
  }
  $("#count").textContent = heading(s, data);
  $("#fix").innerHTML = OP.fixNote?.(data) || "";
  const html = data.rows.map(notice).join("");
  if (append) $("#notices").insertAdjacentHTML("beforeend", html);
  else $("#notices").innerHTML = html || `<li class="empty">No notice matches. Use fewer words, set the status to “Any status”, or choose “All of India”.</li>`;
  $("#load").hidden = page * data.size >= data.total || page >= 200;
}

function set(change) { write({ ...read(), ...change }); run(); }
$("#search").addEventListener("submit", (e) => { e.preventDefault(); set({ q: $("#q").value.trim() }); });
$("#status").addEventListener("change", (e) => set({ status: e.target.value, ...(e.target.value !== "open" && read().sort === "closing" && { sort: "newest" }) }));
$("#sort").addEventListener("change", (e) => set({ sort: e.target.value, ...(e.target.value === "closing" && { status: "open" }) }));
$("#state").addEventListener("change", (e) => set({ state: e.target.value }));
$("#load").onclick = async (e) => {
  const before = $("#notices").children.length;
  page++; e.target.disabled = true; await run(true); e.target.disabled = false;
  $("#notices").children[before]?.querySelector(".work")?.setAttribute("tabindex", "-1");
  $("#notices").children[before]?.querySelector(".work")?.focus();
};
addEventListener("popstate", () => run());

OP.meta().then((m) => {
  meta = m;
  const states = [...new Set(m.sources.map((s) => s.state))].filter((s) => s !== "Central").sort();
  $("#state").insertAdjacentHTML("beforeend", `<option value="Central">Central government</option>` + states.map((s) => `<option>${esc(s)}</option>`).join(""));
  $("#sub").textContent = `${m.tenders.toLocaleString("en-IN")} tenders from ${m.sources.length} central and state e-procurement portals of India, in one search.`;
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${m.sample.toLocaleString("en-IN")} tenders. The full index runs on the S1D Labs server.`; }
  run();
}).catch((e) => { $("#count").textContent = "The notices did not load"; $("#notices").innerHTML = `<li class="empty">${esc(e.message)}. Reload the page in a moment.</li>`; });
