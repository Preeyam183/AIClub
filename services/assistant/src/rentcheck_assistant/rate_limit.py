"""Abuse protection for POST /api/v1/rental-search: rate limits and a request-size cap.

Checked before the request body is read, so a refused request never reaches validation or Gemini.
Guests stay allowed: clients are told apart by network address, not by account.

Counts are kept in this process's memory. That's enough for one server process; several processes
or instances each keep their own counts (see README).
"""
import ipaddress
import math
import re
import time
from collections import deque
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

# The largest valid request: a 300-character message (each character up to 6 bytes once JSON-escaped)
# plus the small, strictly validated context. Anything bigger is refused before it's read.
MAX_BODY_BYTES = 8 * 1024
RENTAL_SEARCH_PATH = "/api/v1/rental-search"

IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
Network = ipaddress.IPv4Network | ipaddress.IPv6Network


@dataclass(frozen=True)
class Rate:
    limit: int
    window_seconds: float


_RATE = re.compile(r"^\s*(\d+)\s*/\s*(\d+)\s*$")


def parse_rate(value: str, name: str) -> Rate | None:
    """'30/60' means 30 requests per 60 seconds; 'off' (or '0') turns the limit off."""
    text = value.strip().lower()
    if text in ("off", "0"):
        return None
    match = _RATE.match(text)
    if not match or int(match.group(1)) < 1 or int(match.group(2)) < 1:
        raise ValueError(f"{name} must look like 30/60 (requests/seconds) or 'off'")
    return Rate(int(match.group(1)), float(match.group(2)))


def parse_networks(value: str, name: str) -> tuple[Network, ...]:
    """Comma-separated IP addresses or CIDR ranges."""
    try:
        return tuple(ipaddress.ip_network(item.strip(), strict=False) for item in value.split(",") if item.strip())
    except ValueError:
        raise ValueError(f"{name} must be comma-separated IP addresses or ranges, like 10.0.0.0/8") from None


class SlidingWindow:
    """At most `limit` requests per `window_seconds` for each key, counting accepted requests only."""

    def __init__(self, rate: Rate, *, clock: Callable[[], float], max_keys: int = 10_000):
        self.rate, self.clock, self.max_keys = rate, clock, max_keys
        self._hits: dict[str, deque[float]] = {}

    def wait(self, key: str, now: float) -> float:
        """Seconds until `key` may make another request; 0 if it may now."""
        hits = self._hits.get(key)
        if hits is None:
            return 0.0 if len(self._hits) < self.max_keys or self._prune(now) else self.rate.window_seconds
        while hits and hits[0] <= now - self.rate.window_seconds:
            hits.popleft()
        return 0.0 if len(hits) < self.rate.limit else hits[0] + self.rate.window_seconds - now

    def record(self, key: str, now: float) -> None:
        self._hits.setdefault(key, deque()).append(now)

    def _prune(self, now: float) -> bool:
        """Forgets clients with no request inside the window. True if there's room for a new one."""
        cutoff = now - self.rate.window_seconds
        for key in [key for key, hits in self._hits.items() if not hits or hits[-1] <= cutoff]:
            del self._hits[key]
        return len(self._hits) < self.max_keys


def _ip(text: str) -> IPAddress | None:
    try:
        ip = ipaddress.ip_address(text.strip())
    except ValueError:
        return None
    return ip.ipv4_mapped or ip if isinstance(ip, ipaddress.IPv6Address) else ip


def client_key(peer: str | None, forwarded_for: Iterable[str], trusted_proxies: tuple[Network, ...]) -> str:
    """Who is asking, for rate limiting.

    The direct connection's address, unless it's one of our own trusted proxies: then the nearest
    X-Forwarded-For entry that isn't a trusted proxy, read from the right (entries further left
    were written by the client and can be anything). IPv6 clients are grouped by /64, the block
    one household or device usually gets.
    """
    ip = _ip(peer) if peer else None
    if ip is None:
        return f"peer:{peer or 'unknown'}"

    def trusted(address: IPAddress) -> bool:
        return any(address in network for network in trusted_proxies)

    if trusted(ip):
        hops = [hop for header in forwarded_for for hop in header.split(",")]
        for hop in reversed(hops):
            address = _ip(hop)
            if address is None:
                break  # malformed: keep the last trusted hop rather than guess
            ip = address
            if not trusted(address):
                break
    if isinstance(ip, ipaddress.IPv6Address):
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip)


@dataclass
class RentalSearchLimits:
    per_client: Rate | None = field(default_factory=lambda: Rate(30, 60))
    overall: Rate | None = field(default_factory=lambda: Rate(300, 60))
    trusted_proxies: tuple[Network, ...] = ()
    clock: Callable[[], float] = time.monotonic

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> "RentalSearchLimits":
        return cls(
            per_client=parse_rate(env.get("RENTAL_SEARCH_RATE_LIMIT", "30/60"), "RENTAL_SEARCH_RATE_LIMIT"),
            overall=parse_rate(env.get("RENTAL_SEARCH_GLOBAL_RATE_LIMIT", "300/60"), "RENTAL_SEARCH_GLOBAL_RATE_LIMIT"),
            trusted_proxies=parse_networks(env.get("RENTAL_SEARCH_TRUSTED_PROXIES", ""), "RENTAL_SEARCH_TRUSTED_PROXIES"),
        )


def _error(status: int, detail: str, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse({"detail": detail}, status_code=status, headers=headers)


class RentalSearchGuard:
    """ASGI middleware: rate limit, then size check, for POST /api/v1/rental-search only."""

    def __init__(self, app: ASGIApp, *, limits: RentalSearchLimits):
        self.app, self.limits = app, limits
        self.per_client = SlidingWindow(limits.per_client, clock=limits.clock) if limits.per_client else None
        self.overall = SlidingWindow(limits.overall, clock=limits.clock) if limits.overall else None

    def _admit(self, key: str) -> float:
        """Records the request and returns 0, or returns the seconds to wait without recording it."""
        now = self.limits.clock()
        windows = [(window, name) for window, name in ((self.per_client, key), (self.overall, "*")) if window]
        wait = max((window.wait(name, now) for window, name in windows), default=0.0)
        if wait > 0:
            return wait
        for window, name in windows:
            window.record(name, now)
        return 0.0

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "POST" or scope["path"] != RENTAL_SEARCH_PATH:
            return await self.app(scope, receive, send)
        headers = [(name.decode("latin-1").lower(), value.decode("latin-1")) for name, value in scope.get("headers", [])]
        client = scope.get("client")
        key = client_key(client[0] if client else None,
                         (value for name, value in headers if name == "x-forwarded-for"), self.limits.trusted_proxies)
        wait = self._admit(key)
        if wait > 0:
            response = _error(429, "Too many rental-search requests. Try again shortly.", {"Retry-After": str(max(1, math.ceil(wait)))})
            return await response(scope, receive, send)

        lengths = [value for name, value in headers if name == "content-length"]
        if not lengths:
            return await _error(411, "Content-Length is required.")(scope, receive, send)
        if len(lengths) > 1 or not lengths[0].strip().isdigit():
            return await _error(400, "Invalid Content-Length.")(scope, receive, send)
        if int(lengths[0]) > MAX_BODY_BYTES:
            return await _error(413, "The request is too large.")(scope, receive, send)
        # The server reads exactly Content-Length bytes, so the body can't be bigger than that.
        await self.app(scope, receive, send)
