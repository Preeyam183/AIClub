import json

import httpx
from fastapi.testclient import TestClient

from rentcheck_assistant.api import calculate, create_app

FACTS = {
    "scale": "metric",
    "rooms": [{"id": "living-room", "label": "Living room", "width": 5.2, "length": 4.4, "area": 22.9}],
    "objects": [{"id": "living-room-couch", "label": "Couch", "category": "sofa", "roomId": "living-room",
                 "width": 2.35, "depth": 0.95, "height": 0.76}],
}
BODY = {"question": "Is it good for working from home?", "listing": {"id": "maple-loft", "price": 1850}, "facts": FACTS,
        "history": [{"role": "assistant", "text": "Hi"}, {"role": "user", "text": "How big is the couch?"},
                    {"role": "assistant", "text": "2.35 m"}]}


def scripted(replies):
    sent = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        assert request.headers["x-api-key"] == "test-key"
        assert request.headers["anthropic-version"] == "2026-10-21"
        return httpx.Response(200, json={"content": replies[len(sent) - 1]})
    return httpx.MockTransport(handler), sent


def test_calculate_is_exact_and_safe():
    assert calculate("22.9 - 14.4") == "8.5"
    assert calculate("(2.35*0.95)/22.9*100") == "9.7489"
    assert calculate("__import__('os')").startswith("error")
    assert calculate("9**99").startswith("error")


def test_uses_the_calculator_then_answers_with_known_highlights():
    transport, sent = scripted([
        [{"type": "tool_use", "id": "t1", "name": "calculate", "input": {"expression": "2.35*0.95"}}],
        [{"type": "tool_use", "id": "t2", "name": "answer",
          "input": {"text": "Yes, the living room fits a desk beside the couch.", "highlight": ["living-room", "made-up-id"]}}],
    ])
    client = TestClient(create_app(api_key="test-key", model="claude-sonnet-5-5", origins=["http://localhost:5173"], transport=transport))
    response = client.post("/api/v1/assistant", json=BODY)
    assert response.status_code == 200
    assert response.json() == {"text": "Yes, the living room fits a desk beside the couch.", "highlight": ["living-room"]}
    first = sent[0]
    assert first["model"] == "claude-sonnet-5-5"
    assert '"living-room-couch"' in first["system"]
    assert first["messages"][0]["role"] == "user"  # leading assistant turn dropped
    assert first["messages"][-1] == {"role": "user", "content": "Is it good for working from home?"}
    assert sent[1]["messages"][-1]["content"][0] == {"type": "tool_result", "tool_use_id": "t1", "content": "2.2325"}


def test_rejects_oversized_questions_and_reports_upstream_errors():
    transport = httpx.MockTransport(lambda request: httpx.Response(529, json={}))
    client = TestClient(create_app(api_key="test-key", model="m", origins=[], transport=transport))
    assert client.post("/api/v1/assistant", json={**BODY, "question": "x" * 301}).status_code == 422
    assert client.post("/api/v1/assistant", json=BODY).status_code == 502
