// Portal status page (design A's look): /api/status on the server; on GitHub Pages a snapshot, data/status.json.
const at = (s) => s ? new Date(s).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "";
const LABEL = { "up": "Up", "refuses our checker": "Refuses our checker", "not the normal page": "Not the normal page",
  "not answering": "Not answering", "not checked": "Not checked" };

function row(p) {
  const search = (q) => `./?source=${encodeURIComponent(p.source)}${q}`;
  const hours = p.hours.length
    ? `<span class="st-hours" role="img" aria-label="Up in ${p.hours.filter((h) => h > 0).length} of the last ${p.hours.length} hours">` +
      p.hours.map((h) => `<i class="${h >= 1 ? "up" : h > 0 ? "part" : ""}"></i>`).join("") + "</span>"
    : `<span class="st-sub">No checks</span>`;
  return `<tr data-s="${esc(p.state)}">
    <th scope="row"><span class="st-dot" data-s="${esc(p.state)}"></span><span class="st-name">${esc(p.label)}</span>
      ${p.portal ? `<a class="st-host" href="${esc(p.portal)}" rel="noopener">${esc(new URL(p.portal).host)}</a>` : ""}</th>
    <td><b>${LABEL[p.state]}</b>${p.checked_at ? `<span class="st-sub">${at(p.checked_at)}${p.detail && p.state !== "up" ? `, ${esc(p.detail.split(":")[0])}` : ""}</span>` : ""}</td>
    <td>${p.state === "up" ? "Now" : p.last_ok ? at(p.last_ok) : p.state === "not checked" ? "" : "Not in our records"}</td>
    <td>${hours}</td>
    <td class="st-n"><a href="${search("")}">${Number(p.tenders).toLocaleString("en-IN")}</a></td>
    <td class="st-n">${p.open_now ? `<a href="${search("&status=open&sort=closing")}">${p.open_now}</a>` : "0"}</td></tr>`;
}

(async () => {
  let d, snap = false;
  try { d = await (await fetch(OP.api("status"), { headers: { Accept: "application/json" } })).json(); }
  catch { try { d = await (await fetch("data/status.json")).json(); snap = true; } catch { d = null; } }
  if (!d?.portals) {
    $("#st-lede").textContent = "The portal status is not available now. Try again in a few minutes.";
    $("#st-rows").innerHTML = `<tr><td colspan="6">No data.</td></tr>`;
    return;
  }
  const down = d.checked - d.up, last = d.portals.map((p) => p.checked_at).filter(Boolean).sort().pop();
  $("#st-lede").textContent = `${d.up} of ${d.checked} portals passed our last check${last ? `, at ${at(last)}` : ""}.` +
    (down ? ` ${down} did not.` : "") + (snap ? " This public preview shows a copy of the checks from that time." : "");
  $("#st-rows").innerHTML = d.portals.map(row).join("");
})();

// theme switch, as on the search page
function paintMode() { for (const b of document.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", b.dataset.mode === document.documentElement.dataset.theme); }
document.querySelector(".mode").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]"); if (!b) return;
  document.documentElement.dataset.theme = b.dataset.mode; localStorage.setItem("op-theme", b.dataset.mode); paintMode();
});
paintMode();
