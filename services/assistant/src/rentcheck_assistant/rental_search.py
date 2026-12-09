"""Gemini interpretation for the Ask RentCheck rental-search chat.

Gemini reads one renter message and returns search fields as structured JSON. It never sees
listings: the website still matches listings, checks prices and builds listing links, and it
falls back to its own local rules whenever this endpoint fails.

Timeouts. The website gives up after 8 seconds and searches locally, so the whole Gemini call here has
an overall deadline shorter than that (6 seconds by default, RENTAL_SEARCH_DEADLINE_SECONDS): past it,
the request to Gemini is cancelled and the reply is a 504. Inside that deadline, httpx's own timeouts
bound each step (connecting, sending, waiting for each piece of the answer); on their own they don't
bound the total, which is what the deadline is for. If the browser disconnects first, the Gemini call
is cancelled too (see run_unless_disconnected).
"""
import asyncio
import json
import logging
import re
from collections.abc import Awaitable, Callable
from typing import Any, Literal

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

log = logging.getLogger(__name__)
# Email addresses are replaced before anything is sent to Gemini; nothing else in the request changes.
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
EMAIL_REDACTED = "[email removed]"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
DEFAULT_MODEL = "gemini-3.5-flash-lite"
# The website's own timeout (src/lib/rentalSearchApi.ts); the deadline must end before it.
WEBSITE_TIMEOUT_SECONDS = 8.0
DEFAULT_DEADLINE_SECONDS = 6.0
# Per step, not in total: at most 2 s to connect, 5 s for each read, write or pooled connection.
HTTP_TIMEOUT = httpx.Timeout(5.0, connect=2.0)


def parse_deadline(value: str | None) -> float:
    """RENTAL_SEARCH_DEADLINE_SECONDS: 1 to 7 seconds, so it always ends before the website gives up."""
    if value is None or not value.strip():
        return DEFAULT_DEADLINE_SECONDS
    try:
        seconds = float(value)
    except ValueError:
        seconds = float("nan")
    if not 1 <= seconds <= WEBSITE_TIMEOUT_SECONDS - 1:
        raise ValueError(f"RENTAL_SEARCH_DEADLINE_SECONDS must be 1 to {WEBSITE_TIMEOUT_SECONDS - 1:g} seconds, "
                         f"shorter than the website's {WEBSITE_TIMEOUT_SECONDS:g}-second timeout.")
    return seconds


SYSTEM = """You read one message from a renter using RentCheck's apartment search near Rutgers–New Brunswick, NJ,
and return only the search fields it states, as JSON matching the schema. RentCheck matches listings itself;
you never see or describe listings.

CONTEXT has the renter's active search filters, the question RentCheck is waiting on (if any), and whether the
last search had matches. Rules:
- Include only fields the message states or clearly implies. Omit everything else.
- area: a neighborhood, street, campus or town as the renter wrote it, e.g. "College Ave", "Busch", "Easton Ave".
  Omit it for "near Rutgers" or "near campus", which cover every listing.
- bedsMin/bedsMax: studio = 0 and 0; "two bedrooms" = 2 and 2; "3+ bedrooms" = bedsMin 3 only.
- maxRent: the monthly budget in dollars. rentBasis: "per_bed" for a price per bed, person or room;
  "total" for the whole unit's rent. Omit rentBasis when the message doesn't say.
- roomsOnly: true when they want one room in a shared place ("a room near ..."), not a whole apartment.
- refine: true when the message changes or adds to the active filters ("actually, make it three bedrooms",
  "lowest price", "furnished only") instead of starting a new search.
- show: "cheapest" when they ask for the lowest price or the cheapest option.
- answer: "yes" to agree to RentCheck's question; "no" for a plain no; "skip-budget" to drop the budget;
  "change-budget" to change it.
- alert: "request" when the renter asks to be emailed, notified or alerted if a listing's rent drops (that is
  their consent); "interest" when they only say they'd consider or take a place if its rent dropped.
  alertListing: the address or name they give, e.g. "66 Sicard"; omit it for "this place" or "it".
  alertBelow and alertBasis: the price they name and whether it is per bed or total; omit what they don't say.
  When alert is set, leave out the search fields.
- reset: true for "start over".
- If the message isn't about finding a place to rent, return {}.
"""

_BOOL = {"type": "boolean"}
RESPONSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "area": {"type": "string"},
        "bedsMin": {"type": "integer", "minimum": 0, "maximum": 20},
        "bedsMax": {"type": "integer", "minimum": 0, "maximum": 20},
        "maxRent": {"type": "number", "minimum": 100, "maximum": 100000},
        "rentBasis": {"type": "string", "enum": ["total", "per_bed"]},
        "listingType": {"type": "string", "enum": ["Lease", "Sublease", "Rental"]},
        "furnished": _BOOL, "pets": _BOOL, "roomsOnly": _BOOL, "refine": _BOOL, "reset": _BOOL,
        "answer": {"type": "string", "enum": ["yes", "no", "skip-budget", "change-budget"]},
        "show": {"type": "string", "enum": ["cheapest"]},
        "alert": {"type": "string", "enum": ["interest", "request"]},
        "alertListing": {"type": "string"},
        "alertBelow": {"type": "number", "minimum": 100, "maximum": 100000},
        "alertBasis": {"type": "string", "enum": ["total", "per_bed"]},
    },
}

Basis = Literal["total", "per_bed"]
ListingType = Literal["Lease", "Sublease", "Rental"]
_STRICT = ConfigDict(extra="forbid")


class Beds(BaseModel):
    model_config = _STRICT
    min: int = Field(ge=0, le=20)
    max: int | None = Field(default=None, ge=0, le=20)


class Budget(BaseModel):
    model_config = _STRICT
    max: int = Field(ge=100, le=100000)
    basis: Basis


class ActiveFilters(BaseModel):
    model_config = _STRICT
    area: str | None = Field(default=None, max_length=80)
    beds: Beds | None = None
    budget: Budget | None = None
    listingType: ListingType | None = None
    furnished: bool | None = None
    pets: bool | None = None
    roomsOnly: bool | None = None


class PendingQuestion(BaseModel):
    model_config = _STRICT
    kind: Literal["basis", "changeOrSkip", "newBudget", "alertListing", "alertConsent", "alertBasis", "alertRoomPrice",
                  "alertThreshold", "alertSignIn"]
    text: str = Field(max_length=200)
    maxRent: int | None = Field(default=None, ge=100, le=100000)


class SearchContext(BaseModel):
    """Only what Gemini needs: no listings, no account details, no earlier messages."""
    model_config = _STRICT
    filters: ActiveFilters | None = None
    pendingQuestion: PendingQuestion | None = None
    lastSearchHadMatches: bool | None = None


class RentalSearchRequest(BaseModel):
    model_config = _STRICT
    message: str = Field(min_length=1, max_length=300)
    context: SearchContext = Field(default_factory=SearchContext)

    @field_validator("message")
    @classmethod
    def not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("message is blank")
        return value


class GeminiSearch(BaseModel):
    """Gemini's structured answer, validated before anything is passed on."""
    model_config = _STRICT
    area: str | None = Field(default=None, max_length=80)
    bedsMin: int | None = Field(default=None, ge=0, le=20)
    bedsMax: int | None = Field(default=None, ge=0, le=20)
    maxRent: float | None = Field(default=None, ge=100, le=100000)
    rentBasis: Basis | None = None
    listingType: ListingType | None = None
    furnished: bool | None = None
    pets: bool | None = None
    roomsOnly: bool | None = None
    refine: bool | None = None
    reset: bool | None = None
    answer: Literal["yes", "no", "skip-budget", "change-budget"] | None = None
    show: Literal["cheapest"] | None = None
    alert: Literal["interest", "request"] | None = None
    alertListing: str | None = Field(default=None, max_length=80)
    alertBelow: float | None = Field(default=None, ge=100, le=100000)
    alertBasis: Basis | None = None

    @model_validator(mode="after")
    def consistent(self) -> "GeminiSearch":
        if self.bedsMax is not None and (self.bedsMin is None or self.bedsMax < self.bedsMin):
            raise ValueError("bedsMax needs a bedsMin no larger than it")
        if self.alert is None and (self.alertListing or self.alertBelow is not None or self.alertBasis):
            raise ValueError("alert details need an alert")
        return self


class RentalSearchReply(BaseModel):
    search: dict[str, Any]


def to_parsed_search(result: GeminiSearch) -> dict[str, Any]:
    """The website's ParsedSearch shape. True flags only; empty values are dropped."""
    if result.alert:
        # An alert message carries only the alert; any search fields are ignored.
        alert: dict[str, Any] = {"kind": result.alert}
        if result.alertListing and result.alertListing.strip():
            alert["listing"] = result.alertListing.strip()
        if result.alertBelow is not None:
            alert["below"] = round(result.alertBelow)
        if result.alertBasis:
            alert["basis"] = result.alertBasis
        return {"alert": alert}
    search: dict[str, Any] = {}
    if result.area and result.area.strip():
        search["area"] = result.area.strip()
    if result.bedsMin is not None:
        search["beds"] = {"min": result.bedsMin, **({"max": result.bedsMax} if result.bedsMax is not None else {})}
    if result.maxRent is not None:
        search["maxRent"] = round(result.maxRent)
    for key in ("rentBasis", "listingType", "answer", "show"):
        if getattr(result, key) is not None:
            search[key] = getattr(result, key)
    for key in ("furnished", "pets", "roomsOnly", "refine", "reset"):
        if getattr(result, key):
            search[key] = True
    return search


def redact_emails(value: Any) -> Any:
    """Replaces email addresses in every string, keeping the structure and all other values."""
    if isinstance(value, str):
        return EMAIL.sub(EMAIL_REDACTED, value)
    if isinstance(value, dict):
        return {key: redact_emails(item) for key, item in value.items()}
    if isinstance(value, list):
        return [redact_emails(item) for item in value]
    return value


def gemini_request(body: RentalSearchRequest) -> dict[str, Any]:
    payload = redact_emails({"MESSAGE": body.message, "CONTEXT": body.context.model_dump(exclude_none=True)})
    prompt = json.dumps(payload, separators=(",", ":"))
    return {
        "systemInstruction": {"parts": [{"text": SYSTEM}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"responseMimeType": "application/json", "responseJsonSchema": RESPONSE_SCHEMA, "maxOutputTokens": 300},
    }


async def interpret_with_gemini(body: RentalSearchRequest, *, client: httpx.AsyncClient, api_key: str, model: str,
                                deadline: float = DEFAULT_DEADLINE_SECONDS) -> RentalSearchReply:
    try:
        # The whole call, including reading the answer, ends by the deadline; leaving the block cancels it.
        async with asyncio.timeout(deadline):
            response = await client.post(GEMINI_URL.format(model=model), timeout=HTTP_TIMEOUT, json=gemini_request(body),
                                         headers={"x-goog-api-key": api_key, "content-type": "application/json"})
    except (TimeoutError, httpx.TimeoutException) as error:
        log.warning("Gemini request timed out: %s", type(error).__name__)
        raise HTTPException(504, "Rental search AI took too long.") from None
    except httpx.HTTPError as error:
        log.warning("Gemini request failed: %s", type(error).__name__)
        raise HTTPException(502, "Rental search AI is unavailable right now.") from None
    if response.status_code != 200:
        log.warning("Gemini API returned %s", response.status_code)
        raise HTTPException(502, "Rental search AI is unavailable right now.")
    try:
        candidate = response.json()["candidates"][0]
        if candidate.get("finishReason", "STOP") != "STOP":
            raise ValueError(f"finishReason {candidate.get('finishReason')}")
        text = "".join(part.get("text", "") for part in candidate["content"]["parts"])
        result = GeminiSearch.model_validate_json(text)
    except (KeyError, IndexError, TypeError, ValueError, ValidationError) as error:
        # Message text is never logged.
        log.warning("Gemini returned unusable output: %s", type(error).__name__)
        raise HTTPException(502, "Rental search AI returned an unusable answer.") from None
    return RentalSearchReply(search=to_parsed_search(result))


async def run_unless_disconnected[T](work: Awaitable[T], receive: Callable[[], Awaitable[dict[str, Any]]]) -> T:
    """
    Runs `work`, cancelling it if the browser disconnects first (it timed out or the page closed).
    Call after the request body has been read: the server's next message is then the disconnect.
    """
    task = asyncio.ensure_future(work)

    async def disconnected() -> None:
        while (await receive())["type"] != "http.disconnect":
            pass

    watcher = asyncio.ensure_future(disconnected())
    try:
        await asyncio.wait({task, watcher}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        watcher.cancel()
        if not task.done():
            task.cancel()  # the browser is gone, or this handler was cancelled
    if task.cancelled():
        log.info("Rental search request abandoned by the client; Gemini call cancelled")
        raise HTTPException(499, "Client closed the request.")
    return task.result()
