import json

import httpx
import pytest
from fastapi.testclient import TestClient

from rentcheck_assistant.api import app_from_env, create_app

ONE_BED_SEARCH = {"area": "College Ave", "beds": {"min": 1, "max": 1}, "budget": {"max": 2000, "basis": "total"}}


def gemini(output, *, status=200, finish="STOP"):
    """A mocked Gemini generateContent API that returns `output` as its JSON text."""
    sent = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append({"url": str(request.url), "headers": dict(request.headers), "body": json.loads(request.content)})
        text = output if isinstance(output, str) else json.dumps(output)
        return httpx.Response(status, json={"candidates": [{"content": {"parts": [{"text": text}], "role": "model"}, "finishReason": finish}]})
    return httpx.MockTransport(handler), sent


def client_for(transport, gemini_key="gemini-test-key"):
    return TestClient(create_app(api_key=None, model="unused", origins=[], transport=transport, gemini_api_key=gemini_key))


def test_sends_only_the_message_and_needed_context_to_gemini_with_a_server_key():
    transport, sent = gemini({"show": "cheapest", "refine": True})
    response = client_for(transport).post("/api/v1/rental-search", json={
        "message": "lowest price",
        "context": {"filters": ONE_BED_SEARCH, "lastSearchHadMatches": True},
    })
    assert response.status_code == 200
    assert response.json() == {"search": {"show": "cheapest", "refine": True}}
    request = sent[0]
    assert request["url"] == "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent"
    assert request["headers"]["x-goog-api-key"] == "gemini-test-key"
    assert "gemini-test-key" not in json.dumps(request["body"])
    config = request["body"]["generationConfig"]
    assert config["responseMimeType"] == "application/json"
    assert config["responseJsonSchema"]["additionalProperties"] is False
    prompt = json.loads(request["body"]["contents"][0]["parts"][0]["text"])
    assert prompt == {"MESSAGE": "lowest price", "CONTEXT": {"filters": ONE_BED_SEARCH, "lastSearchHadMatches": True}}


def test_rejects_extra_context_so_listings_and_history_are_never_forwarded():
    transport, sent = gemini({})
    client = client_for(transport)
    assert client.post("/api/v1/rental-search", json={"message": "hi", "context": {"listings": []}}).status_code == 422
    assert client.post("/api/v1/rental-search", json={"message": "hi", "history": []}).status_code == 422
    assert client.post("/api/v1/rental-search", json={"message": "x" * 301}).status_code == 422
    assert sent == []


def test_change_of_bedrooms_comes_back_as_a_refinement():
    transport, _ = gemini({"bedsMin": 3, "bedsMax": 3, "refine": True})
    response = client_for(transport).post("/api/v1/rental-search", json={
        "message": "Actually, make it three bedrooms",
        "context": {"filters": {"area": "College Ave", "beds": {"min": 2, "max": 2}, "budget": {"max": 1200, "basis": "per_bed"}}, "lastSearchHadMatches": True},
    })
    assert response.json() == {"search": {"beds": {"min": 3, "max": 3}, "refine": True}}


def test_no_after_zero_matches_comes_back_as_an_answer():
    transport, sent = gemini({"answer": "no"})
    response = client_for(transport).post("/api/v1/rental-search", json={"message": "No", "context": {"lastSearchHadMatches": False}})
    assert response.json() == {"search": {"answer": "no"}}
    assert json.loads(sent[0]["body"]["contents"][0]["parts"][0]["text"])["CONTEXT"] == {"lastSearchHadMatches": False}


def test_normalizes_valid_output_and_drops_false_flags():
    transport, _ = gemini({"area": "  Easton Ave ", "bedsMin": 3, "maxRent": 1199.6, "rentBasis": "per_bed", "furnished": False, "pets": True})
    response = client_for(transport).post("/api/v1/rental-search", json={"message": "3+ beds on Easton under 1200 a bed, pets"})
    assert response.json() == {"search": {"area": "Easton Ave", "beds": {"min": 3}, "maxRent": 1200, "rentBasis": "per_bed", "pets": True}}


@pytest.mark.parametrize("output", [
    "not json",
    {"bedsMin": -1},
    {"bedsMin": 3, "bedsMax": 2},
    {"bedsMax": 2},
    {"maxRent": 5},
    {"rentBasis": "weekly"},
    {"area": "x", "listings": ["made up"]},
    ["a list"],
])
def test_invalid_gemini_output_is_a_502_so_the_website_falls_back(output):
    transport, _ = gemini(output)
    assert client_for(transport).post("/api/v1/rental-search", json={"message": "2 beds"}).status_code == 502


def test_gemini_errors_truncation_and_network_failures_are_502():
    transport, _ = gemini({"bedsMin": 2}, status=500)
    assert client_for(transport).post("/api/v1/rental-search", json={"message": "2 beds"}).status_code == 502
    transport, _ = gemini({"bedsMin": 2}, finish="MAX_TOKENS")
    assert client_for(transport).post("/api/v1/rental-search", json={"message": "2 beds"}).status_code == 502
    blocked = httpx.MockTransport(lambda request: httpx.Response(200, json={"promptFeedback": {"blockReason": "SAFETY"}}))
    assert client_for(blocked).post("/api/v1/rental-search", json={"message": "2 beds"}).status_code == 502

    def offline(request):
        raise httpx.ConnectError("offline")
    assert client_for(httpx.MockTransport(offline)).post("/api/v1/rental-search", json={"message": "2 beds"}).status_code == 502


def test_starts_without_an_anthropic_key_and_reports_each_missing_key():
    transport, _ = gemini({"bedsMin": 2, "bedsMax": 2})
    client = client_for(transport)
    assert client.post("/api/v1/rental-search", json={"message": "2 beds"}).status_code == 200
    assert client.post("/api/v1/assistant", json={"question": "Is it quiet?", "listing": {"id": "x"}}).status_code == 503
    assert client_for(transport, gemini_key=None).post("/api/v1/rental-search", json={"message": "2 beds"}).status_code == 503

    app = app_from_env({"GEMINI_API_KEY": "gemini-test-key"})
    assert {route.path for route in app.routes} >= {"/api/v1/rental-search", "/api/v1/assistant"}
    with pytest.raises(SystemExit):
        app_from_env({})


@pytest.mark.parametrize("origin", ["http://localhost:5173", "http://127.0.0.1:5173"])
def test_default_local_config_allows_both_browser_addresses(origin):
    transport, _ = gemini({"bedsMin": 2, "bedsMax": 2})
    app = app_from_env({"GEMINI_API_KEY": "gemini-test-key"})
    # Swap in the mock Gemini without changing the origins the env config produced.
    origins = next(m.kwargs["allow_origins"] for m in app.user_middleware if m.cls.__name__ == "CORSMiddleware")
    client = TestClient(create_app(api_key=None, model="unused", origins=origins, transport=transport, gemini_api_key="gemini-test-key"))
    preflight = client.options("/api/v1/rental-search", headers={
        "Origin": origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"})
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == origin
    response = client.post("/api/v1/rental-search", json={"message": "2 beds"}, headers={"Origin": origin})
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin


def test_other_browser_origins_are_still_refused():
    client = TestClient(app_from_env({"GEMINI_API_KEY": "gemini-test-key"}))
    preflight = client.options("/api/v1/rental-search", headers={"Origin": "http://evil.example", "Access-Control-Request-Method": "POST"})
    assert preflight.status_code == 400
    assert "access-control-allow-origin" not in preflight.headers


def test_email_addresses_are_removed_before_gemini_and_the_rest_is_kept():
    import re
    transport, sent = gemini({"bedsMin": 2, "bedsMax": 2, "refine": True})
    filters = {"area": "College Ave, reply to Second.Renter@Mail.Example.ORG", "beds": {"min": 1, "max": 1},
               "budget": {"max": 1200, "basis": "per_bed"}, "furnished": True}
    response = client_for(transport).post("/api/v1/rental-search", json={
        "message": "Email me at renter.one+test@example.edu about 2 bedrooms near College Ave under $1,200 per bed",
        "context": {"filters": filters, "pendingQuestion": {"kind": "basis", "text": "Total rent or rent per bed?", "maxRent": 1200},
                    "lastSearchHadMatches": True},
    })
    assert response.status_code == 200
    body = json.dumps(sent[0]["body"])
    assert "@" not in body
    assert not re.search(r"[\w.+-]+@[\w-]+\.[\w.]+", body)
    prompt = json.loads(sent[0]["body"]["contents"][0]["parts"][0]["text"])
    assert prompt == {
        "MESSAGE": "Email me at [email removed] about 2 bedrooms near College Ave under $1,200 per bed",
        "CONTEXT": {"filters": {**filters, "area": "College Ave, reply to [email removed]"},
                    "pendingQuestion": {"kind": "basis", "text": "Total rent or rent per bed?", "maxRent": 1200},
                    "lastSearchHadMatches": True},
    }


def test_failures_log_no_message_text_or_key(caplog):
    transport, _ = gemini("not json")
    with caplog.at_level("DEBUG"):
        assert client_for(transport).post("/api/v1/rental-search", json={"message": "2 beds for renter.one@example.edu"}).status_code == 502
    assert caplog.records
    assert not any(text in caplog.text for text in ("2 beds", "example.edu", "gemini-test-key"))


def test_price_drop_alert_requests_come_back_as_an_alert_only():
    transport, sent = gemini({"alert": "request", "alertListing": " 66 Sicard ", "alertBelow": 1100, "alertBasis": "per_bed", "bedsMin": 2, "bedsMax": 2})
    response = client_for(transport).post("/api/v1/rental-search", json={"message": "Notify me if 66 Sicard drops below $1,100 per bed"})
    assert response.json() == {"search": {"alert": {"kind": "request", "listing": "66 Sicard", "below": 1100, "basis": "per_bed"}}}
    schema = sent[0]["body"]["generationConfig"]["responseJsonSchema"]["properties"]
    assert schema["alert"]["enum"] == ["interest", "request"] and "yes" in schema["answer"]["enum"]


def test_implied_interest_and_yes_answers_to_the_open_alert_question():
    transport, _ = gemini({"alert": "interest"})
    assert client_for(transport).post("/api/v1/rental-search", json={"message": "I'd consider this place if the rent drops"}).json() == {"search": {"alert": {"kind": "interest"}}}
    transport, sent = gemini({"answer": "yes"})
    response = client_for(transport).post("/api/v1/rental-search", json={"message": "go for it", "context": {
        "pendingQuestion": {"kind": "alertConsent", "text": "Want me to email you if the listed rent for 2-bedroom at 66 Sicard St drops?"}}})
    assert response.json() == {"search": {"answer": "yes"}}
    assert json.loads(sent[0]["body"]["contents"][0]["parts"][0]["text"])["CONTEXT"]["pendingQuestion"]["kind"] == "alertConsent"


@pytest.mark.parametrize("output", [{"alertBelow": 1100}, {"alertListing": "66 Sicard"}, {"alert": "maybe"}, {"alert": "request", "alertBelow": 5}])
def test_invalid_alert_output_is_a_502(output):
    transport, _ = gemini(output)
    assert client_for(transport).post("/api/v1/rental-search", json={"message": "alert me"}).status_code == 502


def test_room_price_question_is_a_known_pending_kind():
    transport, sent = gemini({"answer": "yes"})
    response = client_for(transport).post("/api/v1/rental-search", json={"message": "sure", "context": {
        "pendingQuestion": {"kind": "alertRoomPrice", "text": "Want me to track the per-bed price instead?"}}})
    assert response.json() == {"search": {"answer": "yes"}}
    assert json.loads(sent[0]["body"]["contents"][0]["parts"][0]["text"])["CONTEXT"]["pendingQuestion"]["kind"] == "alertRoomPrice"
