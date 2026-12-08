"""A free MCP server (streamable HTTP) at /mcp: search Indian government tenders from an AI assistant.

Add it to Claude Code: claude mcp add --transport http openprocure http://localhost:8000/mcp
Each tool calls a route of this app in-process (app.ocds.local_get), so it has the same checks and caches."""
from contextlib import asynccontextmanager
from typing import Literal
from urllib.parse import quote, urlencode

from fastapi import APIRouter, HTTPException
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from starlette.routing import Route

from app.ocds import local_get

server = MCPServer("openprocure", instructions=(
    "Indian government tenders from the central, state and PSU portals and GeM, 2007 to now (OpenProcure). "
    "Amounts are in rupees, as the portals publish them. An award is a contract value, not money spent. "
    "On GeM the award value is the L1 (lowest) offer. Bidder names are as the portals publish them: "
    "one firm can have several names."))

SHORT = ("source", "tender_id", "title", "org", "location", "category", "stage", "published", "closing", "estimate",
         "award_value", "winner", "bids")


async def _get(path, **params):
    try:
        return await local_get(path, urlencode({k: v for k, v in params.items() if v not in (None, "", [])},
                                               doseq=True))
    except HTTPException as e:   # a tool answers with the reason, not a stack trace
        raise ToolError(f"{e.status_code}: {e.detail}") from None


@server.tool()
async def search_tenders(q: str | None = None, status: Literal["all", "open", "closed", "awarded", "cancelled"] = "all",
                         state: str | None = None, source: str | None = None, category: str | None = None,
                         min_value: int | None = None, max_value: int | None = None,
                         published_from: str | None = None, published_to: str | None = None,
                         org: str | None = None, winner: str | None = None,
                         sort: Literal["newest", "closing", "value", "awarded", "updated"] = "newest",
                         page: int = 1, size: int = 10) -> dict:
    """Search tenders. q: words or a tender ID. state: a state name (list_sources gives them). category: Goods,
    Works or Services. Values in rupees; dates YYYY-MM-DD. org: buyer name contains; winner: winner name contains.
    size: at most 20. Gives the total (capped at 10,000) and the short rows."""
    r = await _get("/api/search", q=q, status=status, state=state, source=source, category=category,
                   min_value=min_value, max_value=max_value, published_from=published_from,
                   published_to=published_to, org=org, winner=winner, sort=sort, page=page, size=min(size, 20))
    return {"total": r["total"], "capped": r["capped"], "fixed": r["fixed"],
            "rows": [{k: t[k] for k in SHORT if t[k] not in (None, "")} for t in r["rows"]]}


@server.tool()
async def get_tender(source: str, tender_id: str) -> dict:
    """One tender with its bids (bidder, status), from search_tenders' source and tender_id."""
    t = await _get(f"/api/tender/{quote(source, safe='')}/{quote(tender_id, safe='')}")
    t["bids_list"] = [{"bidder": b["bidder"], "status": b["status"]} for b in t["bids_list"][:50]]
    return {k: v for k, v in t.items() if v not in (None, "", [], {})}


@server.tool()
async def get_bidder(name: str, page: int = 1) -> dict:
    """Awards won by a firm: tenders whose winner name contains `name` (at least 3 letters), biggest first.
    A name match is a candidate: one firm can have several names, and two firms can share one."""
    # TODO: use app/bidders.py (bidder records over all portals) when it exists; this reads only op.tenders winners.
    r = await _get("/api/search", winner=name, status="awarded", sort="awarded", page=page, size=10)
    return {"total_awards": r["total"], "capped": r["capped"],
            "rows": [{k: t[k] for k in SHORT if t[k] not in (None, "")} for t in r["rows"]]}


@server.tool()
async def ocds_release(source: str, tender_id: str) -> dict:
    """One tender as an OCDS 1.1 release (Open Contracting Data Standard), with the tenderers."""
    return (await _get(f"/api/ocds/release/{quote(source, safe='')}/{quote(tender_id, safe='')}"))["releases"][0]


@server.tool()
async def list_sources() -> dict:
    """The portals: source code, name, state, number of tenders, open now."""
    return {"sources": [{k: s[k] for k in ("source", "label", "state", "tenders", "open_now")}
                        for s in (await _get("/api/meta"))["sources"]]}


# The session manager runs once per app start: a new one for each start (tests start the app several times).
_asgi = None


@asynccontextmanager
async def lifespan(_):
    global _asgi
    # Read-only public data: no DNS-rebinding check, so the server also works behind a proxy with a public host name.
    _asgi = server.streamable_http_app(stateless_http=True, json_response=True,
                                       transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))
    async with _asgi.router.lifespan_context(_asgi):
        yield


class Endpoint:   # a class, so Starlette passes the raw ASGI call (a function would get a Request)
    async def __call__(self, scope, receive, send):
        await _asgi(scope, receive, send)


router = APIRouter(lifespan=lifespan)
router.routes.append(Route("/mcp", Endpoint(), methods=["GET", "POST", "DELETE"]))
