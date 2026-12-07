"""Talk to Picnic through the Picnic MCP add-on (rubenhartong/Picnic-mcp).

The core Picnic integration breaks now and then (Dec 2026: Picnic blocks its fixed device id).
The add-on has its own login and device id, so Weekmenu can search, fill the cart and see
what was ordered through it instead. Protocol: MCP streamable HTTP (JSON-RPC, a session id
in the `mcp-session-id` header, answers as JSON or as server-sent events).

The parsing and matching helpers at the bottom are pure and unit tested.
"""

from __future__ import annotations

import asyncio
import json
import re
import unicodedata
from typing import Any

import aiohttp

PROTOCOL_VERSION = "2025-06-18"
TIMEOUT = aiohttp.ClientTimeout(total=45)


class PicnicMcpError(Exception):
    """The add-on could not be reached or a tool answered with an error."""


class PicnicMcp:
    """Minimal MCP client for the tools Weekmenu needs."""

    def __init__(self, session: aiohttp.ClientSession, url: str, token: str) -> None:
        self._http = session
        self._url = url.rstrip("/")
        self._token = token
        self._sid: str | None = None
        self._lock = asyncio.Lock()
        self._id = 0

    def _headers(self) -> dict[str, str]:
        h = {
            "Accept": "application/json, text/event-stream",
            "Content-Type": "application/json",
            "Authorization": f"Bearer {self._token}",
            "MCP-Protocol-Version": PROTOCOL_VERSION,
        }
        if self._sid:
            h["mcp-session-id"] = self._sid
        return h

    async def _post(self, payload: dict[str, Any]) -> tuple[int, dict[str, Any] | None, Any]:
        try:
            async with self._http.post(self._url, json=payload, headers=self._headers(), timeout=TIMEOUT) as resp:
                text = await resp.text()
                return resp.status, parse_rpc_body(text, resp.headers.get("Content-Type", "")), resp.headers
        except (aiohttp.ClientError, asyncio.TimeoutError) as err:
            raise PicnicMcpError(f"Picnic MCP add-on niet bereikbaar: {err}") from err

    async def _initialize(self) -> None:
        self._sid = None
        self._id += 1
        status, body, headers = await self._post(
            {
                "jsonrpc": "2.0",
                "id": self._id,
                "method": "initialize",
                "params": {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {"name": "ha-weekmenu", "version": "1"},
                },
            }
        )
        if status == 401:
            raise PicnicMcpError("Picnic MCP: token geweigerd. Controleer het token bij Weekmenu → Configureren.")
        sid = headers.get("mcp-session-id") if headers else None
        if status >= 400 or not sid:
            raise PicnicMcpError(f"Picnic MCP: starten mislukt (HTTP {status}).")
        self._sid = sid
        await self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})

    async def call(self, name: str, args: dict[str, Any] | None = None) -> Any:
        """Call a tool and return its result (the JSON in the text content, parsed)."""
        async with self._lock:
            for attempt in (1, 2):
                if not self._sid:
                    await self._initialize()
                self._id += 1
                status, body, _ = await self._post(
                    {"jsonrpc": "2.0", "id": self._id, "method": "tools/call", "params": {"name": name, "arguments": args or {}}}
                )
                if status in (400, 404) and attempt == 1:
                    self._sid = None  # session expired (add-on restarted): start a new one
                    continue
                if status >= 400 or body is None:
                    raise PicnicMcpError(f"Picnic MCP: {name} mislukt (HTTP {status}).")
                if "error" in body:
                    raise PicnicMcpError(f"Picnic MCP: {name}: {body['error'].get('message', body['error'])}")
                return tool_result(body.get("result") or {}, name)
        raise PicnicMcpError(f"Picnic MCP: {name} mislukt.")

    # ---- the tools Weekmenu uses ---------------------------------------------
    async def search(self, query: str, limit: int = 12) -> list[dict[str, Any]]:
        res = await self.call("picnic_search", {"query": query, "limit": limit})
        return [norm_search_hit(r) for r in (res or {}).get("results") or [] if r.get("name")]

    async def add(self, product_id: str, count: int) -> None:
        await self.call("picnic_add_to_cart", {"productId": product_id, "count": count})

    async def cart(self) -> dict[str, Any]:
        return await self.call("picnic_get_cart") or {}

    async def deliveries(self, limit: int = 5) -> list[dict[str, Any]]:
        res = await self.call("picnic_get_deliveries", {"limit": limit})
        return (res or {}).get("deliveries") or []

    async def delivery(self, delivery_id: str) -> dict[str, Any]:
        return await self.call("picnic_get_delivery", {"deliveryId": delivery_id}) or {}


# ---- pure helpers (unit tested) ---------------------------------------------------
def parse_rpc_body(text: str, content_type: str) -> dict[str, Any] | None:
    """JSON-RPC message from a JSON body or from server-sent events (last message with a result/error)."""
    text = (text or "").strip()
    if not text:
        return None
    if "text/event-stream" in (content_type or "") or text.startswith(("event:", "data:")):
        found = None
        for block in re.split(r"\r?\n\r?\n", text):
            data = "\n".join(line[5:].lstrip() for line in block.splitlines() if line.startswith("data:"))
            if not data:
                continue
            try:
                msg = json.loads(data)
            except ValueError:
                continue
            if isinstance(msg, dict) and ("result" in msg or "error" in msg):
                found = msg
        return found
    try:
        msg = json.loads(text)
    except ValueError:
        return None
    return msg if isinstance(msg, dict) else None


def tool_result(result: dict[str, Any], name: str = "tool") -> Any:
    """Parse a tools/call result: the tools answer with JSON as text content."""
    texts = [c.get("text", "") for c in result.get("content") or [] if c.get("type") == "text"]
    if result.get("isError"):
        raise PicnicMcpError(f"Picnic MCP: {name}: {' '.join(texts)[:300] or 'fout'}")
    if result.get("structuredContent") is not None:
        return result["structuredContent"]
    joined = "\n".join(texts).strip()
    if not joined:
        return None
    try:
        return json.loads(joined)
    except ValueError:
        return joined


def norm_search_hit(r: dict[str, Any]) -> dict[str, Any]:
    price = r.get("price")
    return {
        "name": r.get("name"),
        "picnic_id": str(r["id"]) if r.get("id") else None,
        "image_id": r.get("image_id"),
        "unit": r.get("unit"),
        "unit_price": round(price / 100, 2) if isinstance(price, (int, float)) else None,
    }


def _quantity(article: dict[str, Any]) -> int:
    if article.get("quantity") is not None:
        return int(article["quantity"])
    for d in article.get("decorators") or []:
        if d.get("type") == "QUANTITY" and d.get("quantity") is not None:
            return int(d["quantity"])
    return 1


def ordered_articles(doc: dict[str, Any]) -> list[dict[str, Any]]:
    """Articles with amounts from a cart (picnic_get_cart) or a delivery (picnic_get_delivery)."""
    lines: list[dict[str, Any]] = []
    if doc.get("orders"):
        for order in doc["orders"]:
            if order.get("status") == "CANCELLED" or order.get("cancellation_time"):
                continue
            lines += order.get("items") or []
    else:
        lines = doc.get("items") or []
    out: dict[str, dict[str, Any]] = {}
    for line in lines:
        for a in line.get("articles") or line.get("items") or []:
            pid = str(a.get("product_id") or a.get("id") or "")
            if not pid or not a.get("name"):
                continue
            row = out.setdefault(pid, {"picnic_id": pid, "name": a["name"], "unit": a.get("unit") or a.get("unit_quantity"), "qty": 0})
            row["qty"] += _quantity(a)
    return list(out.values())


def _tokens(text: str) -> list[str]:
    text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode().lower()
    return re.findall(r"[a-z0-9]+", text)


def name_score(article_name: str, item_name: str) -> float:
    """How well a Picnic article name matches a list row name (0..1)."""
    a, b = _tokens(article_name), _tokens(item_name)
    if not a or not b:
        return 0.0
    ca, cb = "".join(a), "".join(b)
    if min(len(ca), len(cb)) >= 6 and (ca in cb or cb in ca):
        return 1.0
    words = [w for w in a if not w.isdigit()]
    if not words:
        return 0.0
    hit = sum(1 for w in words if w in b)
    return hit / len(words) if hit >= min(2, len(words)) else 0.0


def match_ordered(want: dict[str, dict[str, Any]], ordered: list[dict[str, Any]]) -> dict[str, int]:
    """Product key -> amount found in what was ordered/is in the cart.

    First on Picnic id, then on name (Claude may have picked the same product under another
    id). Each ordered unit is used only once.
    """
    left = {o["picnic_id"]: int(o["qty"]) for o in ordered}
    names = {o["picnic_id"]: o["name"] for o in ordered}
    found: dict[str, int] = {}
    pending = []
    for pk, w in want.items():
        pid = w.get("picnic_id")
        if pid and left.get(pid, 0) > 0:
            n = min(left[pid], int(w["qty"]))
            left[pid] -= n
            found[pk] = n
            if n < int(w["qty"]):
                pending.append(pk)
        else:
            pending.append(pk)
    for pk in pending:
        need = int(want[pk]["qty"]) - found.get(pk, 0)
        best, score = None, 0.0
        for pid, n in left.items():
            if n <= 0:
                continue
            s = name_score(names[pid], want[pk].get("name", ""))
            if s > score:
                best, score = pid, s
        if best and score >= 0.75:
            n = min(left[best], need)
            left[best] -= n
            found[pk] = found.get(pk, 0) + n
    return found
