"""Picnic MCP client: parsing, matching what was ordered, and the HTTP session flow."""
import asyncio
import json
import sys
from pathlib import Path

import pytest

aiohttp = pytest.importorskip("aiohttp")
from aiohttp import web  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "custom_components" / "weekmenu"))
import picnic_mcp as pm  # noqa: E402


def art(pid, name, qty, unit="1 stuk"):
    return {"type": "ORDER_ARTICLE", "id": pid, "name": name, "unit_quantity": unit,
            "decorators": [{"type": "IMMUTABLE"}, {"type": "QUANTITY", "quantity": qty}]}


DELIVERY = {
    "delivery_id": "d1",
    "orders": [
        {"id": "o1", "status": "COMPLETED", "items": [
            {"type": "ORDER_LINE", "items": [art("s1010576", "Picnic halfvolle melk", 3, "2 liter")]},
            {"type": "ORDER_LINE", "items": [art("s1007979", "Bonbébé zeepvrije baby shampoo", 1, "300 ml")]},
            {"type": "ORDER_LINE", "items": [art("s1167710", "Quaker cruesli zero sugar added naturel", 2)]},
            {"type": "ORDER_LINE", "items": [art("s1009400", "Picnic halfvolle vanilleyoghurt", 1)]},
        ]},
        {"id": "o2", "status": "CANCELLED", "items": [{"items": [art("s9", "Chips", 5)]}]},
    ],
}
CART = {"type": "ORDER", "items": [{"order_line_id": "x", "articles": [{"product_id": "s1001440", "name": "Courgette", "quantity": 2}]}]}


def test_parse_json_en_sse():
    assert pm.parse_rpc_body('{"jsonrpc":"2.0","id":1,"result":{"a":1}}', "application/json")["result"] == {"a": 1}
    sse = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"b":2}}\n\n'
    assert pm.parse_rpc_body(sse, "text/event-stream")["result"] == {"b": 2}
    assert pm.parse_rpc_body("", "application/json") is None
    assert pm.parse_rpc_body("<html>403</html>", "text/html") is None


def test_tool_result():
    assert pm.tool_result({"content": [{"type": "text", "text": '{"x": 1}'}]}) == {"x": 1}
    with pytest.raises(pm.PicnicMcpError):
        pm.tool_result({"isError": True, "content": [{"type": "text", "text": "kapot"}]})


def test_ordered_articles():
    rows = {r["picnic_id"]: r for r in pm.ordered_articles(DELIVERY)}
    assert rows["s1010576"]["qty"] == 3 and "s9" not in rows  # geannuleerde order telt niet
    assert pm.ordered_articles(CART) == [{"picnic_id": "s1001440", "name": "Courgette", "unit": None, "qty": 2}]


def test_match_op_id_en_naam():
    ordered = pm.ordered_articles(DELIVERY) + pm.ordered_articles(CART)
    want = {
        "p:s1010576": {"name": "Picnic halfvolle melk 2 liter", "picnic_id": "s1010576", "qty": 2},
        "p:sX1": {"name": "Bonbébé zeepvrije babyshampoo 300 ml", "picnic_id": "sX1", "qty": 1},
        "p:sX2": {"name": "Quaker cruesli zero sugar naturel 400 g", "picnic_id": "sX2", "qty": 2},
        "n:courgette": {"name": "Courgette", "picnic_id": None, "qty": 1},
        "p:sX3": {"name": "Picnic halfvolle melk 1 liter", "picnic_id": "sX3", "qty": 1},  # melk al op door id-match
        "p:sX4": {"name": "Picnic doperwtjes (diepvries) 1 kg", "picnic_id": "sX4", "qty": 1},
    }
    found = pm.match_ordered(want, ordered)
    assert found["p:s1010576"] == 2
    assert found["p:sX1"] == 1 and found["p:sX2"] == 2 and found["n:courgette"] == 1
    assert found.get("p:sX3") == 1  # de derde fles melk (3 besteld, 2 gevraagd) mag hier wel
    assert "p:sX4" not in found


def test_geen_valse_match():
    assert pm.name_score("Picnic halfvolle melk", "Picnic halfvolle vanilleyoghurt") < 0.75
    assert pm.name_score("Ui", "Picnic bruine uien") < 0.75


async def test_client_sessie_en_herstart():
    calls = []
    state = {"sid": "s-1", "expire_once": True}

    async def handler(request):
        assert request.headers["Authorization"] == "Bearer geheim"
        body = await request.json()
        calls.append(body.get("method"))
        if body["method"] == "initialize":
            return web.json_response({"jsonrpc": "2.0", "id": body["id"], "result": {}}, headers={"mcp-session-id": state["sid"]})
        if body["method"] == "notifications/initialized":
            return web.Response(status=202)
        if request.headers.get("mcp-session-id") != state["sid"]:
            return web.json_response({"error": "no session"}, status=404)
        if state["expire_once"]:  # add-on herstart: sessie weg
            state["expire_once"] = False
            state["sid"] = "s-2"
            return web.json_response({"error": "no session"}, status=404)
        result = {"content": [{"type": "text", "text": json.dumps({"results": [{"id": "s1", "name": "Melk", "price": 119, "unit": "1 l"}]})}]}
        text = f"event: message\ndata: {json.dumps({'jsonrpc': '2.0', 'id': body['id'], 'result': result})}\n\n"
        return web.Response(text=text, content_type="text/event-stream")

    app = web.Application()
    app.router.add_post("/mcp", handler)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    try:
        async with aiohttp.ClientSession() as s:
            c = pm.PicnicMcp(s, f"http://127.0.0.1:{port}/mcp", "geheim")
            hits = await c.search("melk")
    finally:
        await runner.cleanup()
    assert hits == [{"name": "Melk", "picnic_id": "s1", "image_id": None, "unit": "1 l", "unit_price": 1.19}]
    assert calls.count("initialize") == 2
