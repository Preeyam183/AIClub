"""Abuse protection for POST /api/v1/rental-search. Gemini is always a mock; no live calls."""
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from rentcheck_assistant.api import app_from_env, create_app
from rentcheck_assistant.rate_limit import MAX_BODY_BYTES, Rate, RentalSearchLimits, client_key, parse_networks, parse_rate

SEARCH = {"message": "two bedrooms near College Ave"}
ORIGIN = "http://localhost:5173"


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def service(*, per_client="3/60", overall="off", trusted="", peer=("203.0.113.10", 50000), gemini_key="gemini-test-key"):
    """The app with a mocked Gemini that counts its calls, a fake clock, and a chosen network peer."""
    calls = []

    def gemini(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": '{"bedsMin": 2, "bedsMax": 2}'}]}, "finishReason": "STOP"}]})

    clock = Clock()
    limits = RentalSearchLimits(per_client=parse_rate(per_client, "per"), overall=parse_rate(overall, "all"),
                                trusted_proxies=parse_networks(trusted, "trusted"), clock=clock)
    app = create_app(api_key=None, model="unused", origins=[ORIGIN], transport=httpx.MockTransport(gemini),
                     gemini_api_key=gemini_key, rental_search_limits=limits)
    return TestClient(app, client=peer), calls, clock


def test_allows_the_limit_then_answers_429_with_retry_after_and_never_calls_gemini():
    client, calls, clock = service(per_client="3/60")
    for _ in range(3):
        assert client.post("/api/v1/rental-search", json=SEARCH).status_code == 200
    clock.now += 10
    refused = client.post("/api/v1/rental-search", json=SEARCH)
    assert refused.status_code == 429
    assert refused.headers["retry-after"] == "50"
    assert refused.json() == {"detail": "Too many rental-search requests. Try again shortly."}
    assert len(calls) == 3


def test_the_window_slides_and_refused_requests_do_not_extend_the_wait():
    client, calls, clock = service(per_client="2/60")
    client.post("/api/v1/rental-search", json=SEARCH)
    clock.now += 30
    client.post("/api/v1/rental-search", json=SEARCH)
    for _ in range(5):  # keeps trying while limited
        clock.now += 5
        assert client.post("/api/v1/rental-search", json=SEARCH).status_code == 429
    clock.now = 1000.0 + 60  # the first request has left the window
    assert client.post("/api/v1/rental-search", json=SEARCH).status_code == 200
    assert client.post("/api/v1/rental-search", json=SEARCH).status_code == 429  # the second is still in it
    assert len(calls) == 3


def test_invalid_requests_count_toward_the_limit_and_never_reach_gemini():
    client, calls, _ = service(per_client="3/60")
    assert client.post("/api/v1/rental-search", json={"message": "x" * 301}).status_code == 422
    assert client.post("/api/v1/rental-search", json={"message": "   "}).status_code == 422
    assert client.post("/api/v1/rental-search", content=b"not json", headers={"content-type": "application/json"}).status_code == 422
    assert client.post("/api/v1/rental-search", json=SEARCH).status_code == 429
    assert calls == []


def test_oversized_or_unsized_bodies_are_refused_before_they_are_read():
    client, calls, _ = service(per_client="off")
    big = json.dumps({"message": "hi", "pad": "x" * MAX_BODY_BYTES})
    assert client.post("/api/v1/rental-search", content=big, headers={"content-type": "application/json"}).status_code == 413
    chunked = client.post("/api/v1/rental-search", content=iter([b'{"message": "hi"}']), headers={"content-type": "application/json"})
    assert chunked.status_code == 411
    # The largest valid message, every character JSON-escaped, still fits.
    largest = json.dumps({"message": "é" * 300, "context": {"filters": {"area": "é" * 80}, "pendingQuestion": {"kind": "basis", "text": "é" * 200}}})
    assert len(largest.encode()) <= MAX_BODY_BYTES
    assert client.post("/api/v1/rental-search", content=largest, headers={"content-type": "application/json"}).status_code == 200
    assert len(calls) == 1


def test_each_client_has_its_own_limit_and_the_overall_limit_covers_everyone():
    first, calls, clock = service(per_client="2/60", overall="3/60", peer=("198.51.100.1", 1))
    second = TestClient(first.app, client=("198.51.100.2", 1))
    third = TestClient(first.app, client=("198.51.100.3", 1))
    assert [first.post("/api/v1/rental-search", json=SEARCH).status_code for _ in range(3)] == [200, 200, 429]
    assert second.post("/api/v1/rental-search", json=SEARCH).status_code == 200
    refused = third.post("/api/v1/rental-search", json=SEARCH)  # its own limit is fine, the overall one isn't
    assert refused.status_code == 429 and refused.headers["retry-after"] == "60"
    assert len(calls) == 3


def test_forwarded_headers_are_ignored_unless_the_connection_is_a_trusted_proxy():
    client, calls, _ = service(per_client="2/60")  # no trusted proxies
    for spoofed in ("192.0.2.1", "192.0.2.2", "192.0.2.3"):
        client.post("/api/v1/rental-search", json=SEARCH, headers={"x-forwarded-for": spoofed})
    assert len(calls) == 2  # one client, whatever the header says

    proxied, calls, _ = service(per_client="1/60", trusted="10.0.0.0/8", peer=("10.0.0.5", 1))
    send = lambda chain: proxied.post("/api/v1/rental-search", json=SEARCH, headers={"x-forwarded-for": chain}).status_code  # noqa: E731
    assert send("203.0.113.7") == 200
    assert send("192.0.2.99, 203.0.113.7") == 429  # a made-up left-hand entry doesn't make a new client
    assert send("203.0.113.8") == 200  # a different client behind the same proxy
    assert len(calls) == 2


def test_client_key():
    trusted = parse_networks("10.0.0.0/8, 127.0.0.1", "trusted")
    assert client_key("203.0.113.5", ["1.2.3.4"], trusted) == "203.0.113.5"
    assert client_key("10.1.2.3", ["1.2.3.4, 203.0.113.5"], trusted) == "203.0.113.5"
    assert client_key("10.1.2.3", ["203.0.113.5, 10.9.9.9", "127.0.0.1"], trusted) == "203.0.113.5"  # several proxies
    assert client_key("10.1.2.3", ["not-an-ip"], trusted) == "10.1.2.3"
    assert client_key("10.1.2.3", [], trusted) == "10.1.2.3"
    assert client_key("2001:db8:1:2:aaaa::1", [], ()) == client_key("2001:db8:1:2:bbbb::9", [], ()) == "2001:db8:1:2::/64"
    assert client_key("::ffff:203.0.113.5", [], ()) == "203.0.113.5"
    assert client_key(None, [], ()) == "peer:unknown"
    assert client_key("testclient", [], ()) == "peer:testclient"


def test_refusals_carry_cors_headers_and_only_rental_search_is_limited():
    client, _, _ = service(per_client="1/60")
    client.post("/api/v1/rental-search", json=SEARCH)
    refused = client.post("/api/v1/rental-search", json=SEARCH, headers={"origin": ORIGIN})
    assert refused.status_code == 429
    assert refused.headers["access-control-allow-origin"] == ORIGIN
    assert "retry-after" in refused.headers["access-control-expose-headers"].lower()
    preflight = client.options("/api/v1/rental-search", headers={"origin": ORIGIN, "access-control-request-method": "POST"})
    assert preflight.status_code == 200
    for _ in range(3):
        assert client.get("/healthz").status_code == 200
        assert client.post("/api/v1/assistant", json={"question": "hi", "listing": {}}).status_code == 503  # its own, unchanged answer


def test_settings_come_from_the_environment():
    base = {"GEMINI_API_KEY": "gemini-test-key"}
    assert app_from_env(base) is not None
    assert app_from_env({**base, "RENTAL_SEARCH_RATE_LIMIT": "10/30", "RENTAL_SEARCH_GLOBAL_RATE_LIMIT": "off",
                         "RENTAL_SEARCH_TRUSTED_PROXIES": "10.0.0.0/8,::1"}) is not None
    for bad in ({"RENTAL_SEARCH_RATE_LIMIT": "lots"}, {"RENTAL_SEARCH_GLOBAL_RATE_LIMIT": "0/60"},
                {"RENTAL_SEARCH_TRUSTED_PROXIES": "everyone"}):
        with pytest.raises(SystemExit):
            app_from_env({**base, **bad})
    assert parse_rate(" 30 / 60 ", "x") == Rate(30, 60)
    assert RentalSearchLimits().per_client == Rate(30, 60) and RentalSearchLimits().overall == Rate(300, 60)
