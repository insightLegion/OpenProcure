// Design M: large print. One column, plain words, no motion. The form sends all choices at once (no change on select),
// so a screen reader user hears nothing move until they press Search. The URL holds the search.
const KEYS = ["q", "status", "state", "sort"];
const DEF = { status: "open", sort: "closing" };
const SIZE = 10;
let meta = null, page = 1, shown = 0;
const form = $("#search");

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

const day = (s) => new Date(s).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const time = (s) => new Date(s).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const portal = (src) => meta?.sources.find((s) => s.source === src);

// The one line a bidder needs first: can I still bid, and until when.
function when(t) {
  const d = daysLeft(t);
  if (d === 0) return ["open", `Closes today, ${day(t.closing)}, at ${time(t.closing)}.`];
  if (d === 1) return ["open", `Closes tomorrow, ${day(t.closing)}, at ${time(t.closing)}.`];
  if (d != null) return ["open", `Closes in ${d} days, on ${day(t.closing)}.`];
  const closed = t.closing ? ` Bids closed on ${day(t.closing)}.` : "";
  if (t.stage === "Cancelled") return ["shut", `Cancelled.${closed}`];
  if (t.winner || t.award_value != null) return ["shut", `Awarded.${closed}`];
  return ["shut", t.closing ? `Closed on ${day(t.closing)}.` : "Closing date not given."];
}
function money(t) {
  if (t.award_value != null) return `Awarded for ${rupees(t.award_value)}${t.awarded_on ? ` on ${day(t.awarded_on)}` : ""}.`
    + (t.estimate != null ? ` The estimate was ${rupees(t.estimate)}.` : "");
  return t.estimate != null ? `Estimated at ${rupees(t.estimate)}.` : "The website does not give a value.";
}

function item(t, i) {
  const p = portal(t.source), [cls, close] = when(t), id = `t${page}-${i}`;
  const place = [t.location, p?.state !== "Central" && p?.state].filter(Boolean).join(", ");
  const more = [["Tender ID", t.tender_id], ["Reference number", t.ref_no], ["Department", t.dept], ["Kind of work", [t.category, t.product].filter(Boolean).join(", ")],
    ["Published on", t.published && day(t.published)], ["Bids open on", t.opening && day(t.opening)], ["Earnest money (EMD)", rupees(t.emd)],
    ["Bids received", t.bids], ["Stage on the website", t.stage], ["Winner", t.winner], ["Website", p?.label]].filter(([, v]) => v !== "" && v != null);
  const link = /^https?:\/\//.test(t.url || "")
    ? `<p><a href="${esc(t.url)}" target="_blank" rel="noopener">Open this tender on the ${esc(p?.label || "government")} website<span class="nw"> (opens in a new tab)</span></a></p>` : "";
  return `<li><article aria-labelledby="${id}">
    <h3 id="${id}" tabindex="-1">${esc(t.title || "Tender with no name")}</h3>
    <p class="when ${cls}">${esc(close)}</p>
    <p><span class="k">Buyer:</span> ${esc(t.org || "Not given")}.</p>
    <p><span class="k">Place:</span> ${esc(place || "Not given")}.</p>
    <p><span class="k">Value:</span> ${esc(money(t))}</p>
    <details><summary>More about this tender</summary>
      <dl>${more.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl></details>
    ${link}
  </article></li>`;
}

const SAY = { open: "open for bids", awarded: "awarded", closed: "closed", cancelled: "cancelled", all: "" };
function counted(s, data) {
  const n = data.total.toLocaleString("en-IN") + (data.capped ? " or more" : "");
  const what = [`${n} ${data.total === 1 ? "tender" : "tenders"}`, SAY[s.status], s.state && (s.state === "Central" ? "from central government" : `in ${s.state}`),
    s.q && `for “${s.q}”`].filter(Boolean).join(" ");
  return data.total ? `${what}. Showing 1 to ${shown.toLocaleString("en-IN")}.` : `No tenders found${s.q ? ` for “${s.q}”` : ""}.`;
}

async function run(append = false) {
  const s = read();
  form.q.value = s.q; form.state.value = s.state; form.sort.value = s.sort;
  for (const r of form.status) r.checked = r.value === s.status;
  if (!append) { page = 1; $("#count").textContent = "Searching. Please wait."; }
  const p = new URLSearchParams({ page, size: SIZE });
  for (const k of KEYS) if (s[k]) p.set(k, s[k]);
  let data;
  try { data = await OP.search(p); } catch (e) {
    $("#count").textContent = `The search did not work (${e.message}). Check your internet connection, then press Search again.`;
    $("#more").hidden = true; return;
  }
  shown = (append ? shown : 0) + data.rows.length;
  $("#count").textContent = counted(s, data);
  $("#fix").innerHTML = OP.fixNote?.(data) || "";
  const html = data.rows.map(item).join("");
  if (append) $("#list").insertAdjacentHTML("beforeend", html);
  else $("#list").innerHTML = html || `<li class="none"><p>Try fewer words. Or choose “All tenders” and “All of India”, then press Search.</p></li>`;
  $("#more").hidden = shown >= data.total || page >= 200;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  write({ q: form.q.value.trim(), status: form.status.value, state: form.state.value, sort: form.sort.value });
  await run();
  $("#results-heading").focus();   // the count is in a live region, so the reader hears the result after the heading
});
$("#more").onclick = async () => {
  const first = $("#list").children.length;
  page++; await run(true);
  $("#list").children[first]?.querySelector("h3")?.focus();
};
addEventListener("popstate", () => run());

OP.meta().then((m) => {
  meta = m;
  const states = [...new Set(m.sources.map((s) => s.state))].filter((s) => s !== "Central").sort();
  form.state.insertAdjacentHTML("beforeend", `<option value="Central">Central government</option>` + states.map((s) => `<option>${esc(s)}</option>`).join(""));
  if (OP.static) { $("#sample").hidden = false; $("#sample").textContent = `This public preview searches a sample of ${m.sample.toLocaleString("en-IN")} tenders. The full index runs on the S1D Labs server.`; }
  run();
}).catch((e) => { $("#count").textContent = `The tenders did not load (${e.message}). Reload the page in a moment.`; });
