"""Rental-search timeouts with a mocked Gemini API: no network beyond this machine, no real key."""
import asyncio
import json
import re
import time
from pathlib import Path

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient

from rentcheck_assistant import rental_search
from rentcheck_assistant.api import app_from_env, create_app

BODY = {"message": "two bedrooms near College Ave"}
ANSWER = {"candidates": [{"content": {"parts": [{"text": json.dumps({"bedsMin": 2, "bedsMax": 2})}]}, "finishReason": "STOP"}]}


def slow_gemini(seconds: float):
    """A mocked Gemini that takes `seconds` to answer, and records whether its call was cancelled."""
    calls = {"started": 0, "cancelled": 0, "finished": 0, "timeouts": []}

    async def handler(request: httpx.Request) -> httpx.Response:
        calls["started"] += 1
        calls["timeouts"].append(request.extensions.get("timeout"))
        try:
            await asyncio.sleep(seconds)
        except asyncio.CancelledError:
            calls["cancelled"] += 1
            raise
        calls["finished"] += 1
        return httpx.Response(200, json=ANSWER)
    return httpx.MockTransport(handler), calls


def app_with(transport, deadline: float):
    return create_app(api_key=None, model="unused", origins=[], transport=transport, gemini_api_key="gemini-test-key",
                      rental_search_deadline=deadline)


def test_defaults_end_before_the_website_gives_up():
    website = Path(__file__).parents[3] / "src" / "lib" / "rentalSearchApi.ts"
    website_ms = int(re.search(r"RENTAL_SEARCH_TIMEOUT_MS = (\d+)", website.read_text()).group(1))
    assert website_ms == rental_search.WEBSITE_TIMEOUT_SECONDS * 1000 == 8000
    assert rental_search.DEFAULT_DEADLINE_SECONDS == 6
    # Each step's own limit fits inside the overall deadline.
    limits = rental_search.HTTP_TIMEOUT
    assert max(limits.connect, limits.read, limits.write, limits.pool) < rental_search.DEFAULT_DEADLINE_SECONDS


def test_a_fast_answer_is_unaffected_and_gemini_gets_per_step_timeouts():
    transport, calls = slow_gemini(0)
    response = TestClient(app_with(transport, 6)).post("/api/v1/rental-search", json=BODY)
    assert response.status_code == 200
    assert response.json() == {"search": {"beds": {"min": 2, "max": 2}}}
    assert calls["timeouts"] == [{"connect": 2.0, "read": 5.0, "write": 5.0, "pool": 5.0}]


def test_the_overall_deadline_cancels_a_slow_gemini_call_with_a_504():
    transport, calls = slow_gemini(10)
    started = time.monotonic()
    response = TestClient(app_with(transport, 0.2)).post("/api/v1/rental-search", json=BODY)
    assert response.status_code == 504
    assert response.json() == {"detail": "Rental search AI took too long."}
    assert time.monotonic() - started < 2
    assert calls == {"started": 1, "cancelled": 1, "finished": 0, "timeouts": calls["timeouts"]}


def test_the_deadline_covers_an_answer_that_trickles_in_without_hitting_a_read_timeout():
    async def handler(request: httpx.Request) -> httpx.Response:
        async def trickle():
            for _ in range(100):  # a byte every 50 ms: each read is quick, the whole answer takes 5 s
                await asyncio.sleep(0.05)
                yield b" "
        return httpx.Response(200, content=trickle())
    started = time.monotonic()
    response = TestClient(app_with(httpx.MockTransport(handler), 0.3)).post("/api/v1/rental-search", json=BODY)
    assert response.status_code == 504
    assert time.monotonic() - started < 2


@pytest.mark.parametrize("error, status", [
    (httpx.ConnectTimeout("connect"), 504),
    (httpx.ReadTimeout("read"), 504),
    (httpx.PoolTimeout("pool"), 504),
    (httpx.ConnectError("refused"), 502),
])
def test_a_step_timeout_is_a_504_and_other_failures_stay_502(error, status, caplog):
    def handler(request: httpx.Request) -> httpx.Response:
        raise error
    response = TestClient(app_with(httpx.MockTransport(handler), 6)).post("/api/v1/rental-search", json=BODY)
    assert response.status_code == status
    assert "College Ave" not in caplog.text and "gemini-test-key" not in caplog.text


def test_a_browser_that_gives_up_cancels_the_gemini_call():
    """A real server on this machine: the client times out and disconnects; the Gemini call stops at once."""
    transport, calls = slow_gemini(30)

    async def scenario():
        server = uvicorn.Server(uvicorn.Config(app_with(transport, 6), host="127.0.0.1", port=0, log_level="warning"))
        serving = asyncio.create_task(server.serve())
        while not server.started:
            await asyncio.sleep(0.01)
        port = server.servers[0].sockets[0].getsockname()[1]
        try:
            async with httpx.AsyncClient(timeout=0.3) as browser:
                with pytest.raises(httpx.ReadTimeout):
                    await browser.post(f"http://127.0.0.1:{port}/api/v1/rental-search", json=BODY)
            for _ in range(100):  # well under the 6-second deadline
                if calls["cancelled"]:
                    break
                await asyncio.sleep(0.01)
        finally:
            server.should_exit = True
            await serving

    started = time.monotonic()
    asyncio.run(scenario())
    assert calls["started"] == 1 and calls["cancelled"] == 1 and calls["finished"] == 0
    assert time.monotonic() - started < 3


def test_run_unless_disconnected_returns_the_result_when_the_client_stays():
    async def scenario():
        stay = asyncio.Event()

        async def receive():
            await stay.wait()  # never disconnects
            return {"type": "http.disconnect"}

        async def work():
            await asyncio.sleep(0.01)
            return "answer"
        return await rental_search.run_unless_disconnected(work(), receive)
    assert asyncio.run(scenario()) == "answer"


def test_run_unless_disconnected_passes_errors_through():
    async def scenario():
        async def receive():
            await asyncio.Event().wait()
            return {"type": "http.disconnect"}

        async def work():
            raise rental_search.HTTPException(502, "unavailable")
        await rental_search.run_unless_disconnected(work(), receive)
    with pytest.raises(rental_search.HTTPException) as error:
        asyncio.run(scenario())
    assert error.value.status_code == 502


@pytest.mark.parametrize("value, seconds", [(None, 6.0), ("", 6.0), ("4", 4.0), ("1", 1.0), ("7", 7.0)])
def test_deadline_setting(value, seconds):
    assert rental_search.parse_deadline(value) == seconds


@pytest.mark.parametrize("value", ["0", "0.5", "7.5", "8", "15", "-1", "abc", "nan", "inf"])
def test_deadline_setting_must_end_before_the_website_gives_up(value):
    with pytest.raises(ValueError, match="shorter than the website's 8-second timeout"):
        rental_search.parse_deadline(value)
    with pytest.raises(SystemExit):
        app_from_env({"GEMINI_API_KEY": "gemini-test-key", "RENTAL_SEARCH_DEADLINE_SECONDS": value})
