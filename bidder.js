// Bidder and buyer records (app/bidders.py). ?name=<firm> a firm, ?org=<buyer>[&source=&unit=] a buyer, else: find a firm.
const nf = (n) => Number(n || 0).toLocaleString("en-IN");
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : "";
const q = new URLSearchParams(location.search);
let labels = {};
const portal = (s) => labels[s] || s;
const firmHref = (name) => `bidder.html?name=${encodeURIComponent(name)}`;
const buyerHref = (org, source, unit) => `bidder.html?${new URLSearchParams({ org, ...(source ? { source } : {}), ...(unit != null ? { unit } : {}) })}`;
const tenderHref = (a) => `./?q=${encodeURIComponent(a.source === "gem" ? a.ref_no || "" : a.tender_id)}`;

async function get(path) {
  const r = await fetch(OP.api(path));
  if (!r.ok) throw Object.assign(new Error(r.status === 404 ? "not found" : r.statusText), { status: r.status });
  return r.json();
}
const view = (html) => { $("#view").innerHTML = html; };

const SIGNS_NOTE = `<p class="note">A warning sign is an indicator to check, not a finding of wrongdoing. The numbers come from the portals' records. A value can be wrong on the portal (for example lakh in place of rupees).</p>`;
function signs(list, none) {
  if (!list.length) return `<p class="note">${none}</p>`;
  return `<ul class="signs">${list.map((s) => `<li class="sign"><b>${esc(s.title)}</b><span>${esc(s.text)}</span></li>`).join("")}</ul>${SIGNS_NOTE}`;
}
const stat = (label, value, sub = "") => value === "" || value == null ? "" : `<div><dt>${esc(label)}</dt><dd>${value}${sub ? `<small>${sub}</small>` : ""}</dd></div>`;
const table = (head, rows) => `<div class="scroll"><table class="ptable"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;

// ---- one firm ------------------------------------------------------------------------------------------------------
async function firm(name, page) {
  view(`<p class="note">Reading the record of ${esc(name)}</p>`);
  let d;
  try { d = await get(`bidder?${new URLSearchParams({ name, page })}`); } catch (e) {
    if (e.status === 404) return find(name, `No awards are on record under the name “${esc(name)}”. These firms have a similar name.`);
    return view(`<h1 class="ptitle">The record did not load</h1><p>${esc(e.message)}. Try again later.</p>`);
  }
  const b = d.bidder, maxYear = Math.max(1, ...d.years.map((y) => y.wins + y.gem_l1));
  document.title = `${b.name}: bidder record, OpenProcure`;
  const rec = d.bid_record?.tenders ? `${nf(d.bid_record.wins)} wins in ${nf(d.bid_record.tenders)} tenders bid` : "";
  const pages = Math.ceil(d.total / d.size);
  view(`
    <p class="eyebrow">Bidder record</p>
    <h1 class="ptitle">${esc(b.name)}</h1>
    <div class="match"><p>Matched by the name on the portals. The same firm can have more names, and two firms can share one name.</p>
      ${d.names.length > 1 ? `<details><summary>${nf(d.names.length)} spellings of this name</summary><p>${d.names.map(esc).join("; ")}</p></details>` : ""}</div>
    <dl class="pstats">
      ${stat("Awards", nf(b.wins), b.first_on ? `${fmtDate(b.first_on)} to ${fmtDate(b.last_on)}` : "")}
      ${stat("Awarded value", rupees(b.value) || "", "as published; not money spent")}
      ${stat("Buyers", nf(b.buyers), b.states?.length ? esc(b.states.sort().join(", ")) : "")}
      ${rec ? stat("Bid record", rec, d.bid_record.first_year ? `CPPP and GePNIC portals, ${d.bid_record.first_year} to ${d.bid_record.last_year}` : "") : ""}
      ${b.gem_l1 ? stat("GeM L1 offers", nf(b.gem_l1), `${rupees(b.gem_value)}; the lowest offer, not a contract`) : ""}
    </dl>
    <section aria-labelledby="h-signs"><h2 id="h-signs">Warning signs</h2>${signs(d.signs, "No warning sign in this record.")}</section>
    <div class="cols">
      <section aria-labelledby="h-years"><h2 id="h-years">Awards by year</h2>
        ${table(["Year", "Awards", "Value", "<span class='sr'>Bar</span>"], d.years.filter((y) => y.year).reverse().map((y) => `<tr><td>${y.year}</td>
          <td>${nf(y.wins)}${y.gem_l1 ? `<small> + ${nf(y.gem_l1)} GeM L1</small>` : ""}</td><td>${rupees(y.value)}</td>
          <td class="barcell" aria-hidden="true"><span class="ybar" style="--w:${(100 * (y.wins + y.gem_l1) / maxYear).toFixed(1)}%"></span></td></tr>`))}
      </section>
      <section aria-labelledby="h-buyers"><h2 id="h-buyers">Top buyers</h2>
        ${d.buyers.length ? table(["Buyer", "Awards", "Share of the buyer's awards"], d.buyers.map((r) => `<tr>
          <td><a href="${esc(buyerHref(r.org, r.source, r.unit))}">${esc(r.org || "No buyer name")}</a>${r.unit ? `<small>${esc(r.unit)}</small>` : ""}<small>${esc(portal(r.source))}</small></td>
          <td>${nf(r.awards)}<small>${rupees(r.value)}</small></td><td>${pct(r.awards, r.total)}<small>of ${nf(r.total)}</small></td></tr>`)) : `<p class="note">No awards outside GeM.</p>`}
      </section>
    </div>
    ${d.co_bidders.length ? `<section aria-labelledby="h-co"><h2 id="h-co">Firms that often bid on the same tenders</h2>
      ${table(["Firm", "Tenders together", "This firm won", "The other firm won"], d.co_bidders.map((p) => `<tr>
        <td><a href="${esc(firmHref(p.name))}">${esc(p.name)}</a></td><td>${nf(p.n)}</td><td>${nf(p.won)}</td><td>${nf(p.other_won)}</td></tr>`))}
      <p class="note">From the bid lists of the CPPP and GePNIC portals. Only pairs with ten or more tenders together on one portal. Many firms in one trade and one district bid on the same tenders: this is normal. Check the pattern of wins.</p></section>` : ""}
    <section aria-labelledby="h-awards"><h2 id="h-awards">Awards, newest first</h2>
      <ol class="list">${d.awards.map((a, i) => `<li class="row" style="--i:${i}">
        <h3><a href="${esc(tenderHref(a))}">${esc(a.title || "Untitled tender")}</a></h3>
        <div class="buyer">${esc([a.org, a.dept?.split(" / ")[0]].filter(Boolean).join(", "))}</div>
        <div class="meta">${[portal(a.source), a.location, a.awarded_on ? `Contract ${fmtDate(a.awarded_on)}` : a.published && `Published ${fmtDate(a.published)}`,
          a.bids != null && `${nf(a.bids)} ${a.bids === 1 ? "bid" : "bids"}`, a.estimate && `Estimate ${rupees(a.estimate)}`].filter(Boolean).map((m) => `<span>${esc(m)}</span>`).join("")}</div>
        <div class="side"><div class="amount">${rupees(a.award_value)}<small>${a.source === "gem" ? "L1 offer" : "awarded"}</small></div></div></li>`).join("")}</ol>
      <nav class="pager" aria-label="Pages">
        <a class="btn" ${d.page > 1 ? `href="${esc(firmHref(name))}&page=${d.page - 1}"` : `aria-disabled="true"`}>Previous</a>
        <span>Page ${d.page} of ${nf(pages)}</span>
        <a class="btn" ${d.page < pages ? `href="${esc(firmHref(name))}&page=${d.page + 1}"` : `aria-disabled="true"`}>Next</a>
      </nav>
    </section>`);
}

// ---- one buyer -----------------------------------------------------------------------------------------------------
async function buyer(org, source, unit) {
  view(`<p class="note">Reading the record of ${esc(org)}</p>`);
  let d;
  try { d = await get(`buyer?${new URLSearchParams({ org, ...(source ? { source } : {}), ...(unit != null ? { unit } : {}) })}`); } catch (e) {
    return view(`<h1 class="ptitle">${e.status === 404 ? "No awards of this buyer" : "The record did not load"}</h1>
      <p>${e.status === 404 ? `The index has no awards of “${esc(org)}” outside GeM.` : esc(e.message)}</p><p><a href="./?org=${encodeURIComponent(org)}">Search its tenders</a></p>`);
  }
  const t = d.totals;
  document.title = `${org}: buyer record, OpenProcure`;
  view(`
    <p class="eyebrow">Buyer record</p>
    <h1 class="ptitle">${esc(org)}</h1>
    <p class="match">${[unit && esc(unit), source && esc(portal(source))].filter(Boolean).join(", ") || "All offices and portals with this buyer name"}.
      ${unit != null || source ? `<a href="${esc(buyerHref(org))}">All offices of ${esc(org)}</a>.` : ""} Awards only: GeM gives L1 offers, not awards.</p>
    <dl class="pstats">
      ${stat("Awards", nf(t.awards))}
      ${stat("Awarded value", rupees(t.value) || "", "as published; not money spent")}
      ${stat("Awards with one bid", nf(t.single_bid), pct(t.single_bid, t.awards))}
    </dl>
    <section aria-labelledby="h-signs"><h2 id="h-signs">Warning signs</h2>${signs(d.signs, "No warning sign for this buyer.")}</section>
    <section aria-labelledby="h-win"><h2 id="h-win">Top winners</h2>
      ${table(["Firm", "Awards", "Share of the awards", "Value", "With one bid"], d.winners.map((w) => `<tr>
        <td><a href="${esc(firmHref(w.name))}">${esc(w.name)}</a></td><td>${nf(w.awards)}</td>
        <td>${pct(w.awards, t.awards)}</td><td>${rupees(w.value)}</td><td>${nf(w.single_bid)}</td></tr>`))}
    </section>
    ${unit == null && d.units.length > 1 ? `<section aria-labelledby="h-units"><h2 id="h-units">Offices</h2>
      ${table(["Office", "Portal", "Awards", "Value"], d.units.map((u) => `<tr>
        <td><a href="${esc(buyerHref(org, u.source, u.unit))}">${esc(u.unit || "No office name")}</a></td>
        <td>${esc(portal(u.source))}</td><td>${nf(u.awards)}</td><td>${rupees(u.value)}</td></tr>`))}</section>` : ""}
    <p><a href="./?${new URLSearchParams({ org, status: "awarded", sort: "awarded" })}">See the awarded tenders of this buyer</a></p>`);
}

// ---- find a firm ---------------------------------------------------------------------------------------------------
async function find(text, intro) {
  document.title = "Find a firm: OpenProcure";
  view(`<p class="eyebrow">Bidder records</p>
    <h1 class="ptitle">Find a firm</h1>
    <p class="match">See the awards of a firm on all portals, its buyers, and warning signs to check. Records are matched by name.</p>
    <form class="search" role="search" id="find"><label for="fq" class="sr">Firm name</label>
      <input id="fq" name="q" type="search" minlength="3" maxlength="100" placeholder="A firm name, for example Balaji Construction" value="${esc(text || "")}">
      <button type="submit">Find</button></form>
    <div id="found">${intro ? `<p>${intro}</p>` : ""}</div>`);
  $("#find").onsubmit = (e) => { e.preventDefault(); const v = $("#fq").value.trim(); if (v.length >= 3) { history.pushState(null, "", `?find=${encodeURIComponent(v)}`); find(v); } };
  if (!text || text.length < 3) return;
  let d;
  try { d = await get(`bidders?q=${encodeURIComponent(text)}`); } catch (e) { $("#found").innerHTML = `<p>The search did not run: ${esc(e.message)}.</p>`; return; }
  $("#found").innerHTML = (intro ? `<p>${intro}</p>` : "") + (d.rows.length ? table(["Firm", "Awards", "Value", "GeM L1 offers", "Last award"], d.rows.map((r) => `<tr>
    <td><a href="${esc(firmHref(r.name))}">${esc(r.name)}</a></td><td>${nf(r.wins)}</td><td>${rupees(r.value)}</td><td>${nf(r.gem_l1)}</td><td>${fmtDate(r.last_on)}</td></tr>`))
    : `<p>No firm matches “${esc(text)}”. Use fewer words.</p>`);
}

async function main() {
  try { labels = Object.fromEntries((await OP.meta()).sources.map((s) => [s.source, s.label])); } catch { /* labels are a nicety */ }
  if (OP.static) return view(`<h1 class="ptitle">Bidder records need the full index</h1><p>This public preview has no winner names. The full index runs on the S1D Labs server.</p><p><a href="./">Search the sample of tenders</a></p>`);
  if (q.get("name")) return firm(q.get("name"), Number(q.get("page")) || 1);
  if (q.get("org")) return buyer(q.get("org"), q.get("source"), q.get("unit"));
  find(q.get("find"));
}
main();
addEventListener("popstate", () => location.reload());

// theme switch, as on the search page
function paintMode() { for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === document.documentElement.dataset.theme); }
document.querySelector(".mode").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]"); if (!b) return;
  document.documentElement.dataset.theme = b.dataset.mode; localStorage.setItem("op-theme", b.dataset.mode); paintMode();
});
paintMode();
