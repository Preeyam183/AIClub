"""RentCheck "Ask about this place" AI fallback.

The website answers size and listing questions itself. Anything else (open questions such as
"is this good for someone who works from home?") comes here. Claude gets the listing and the
3D tour's measured rooms and furniture, can do exact arithmetic with a `calculate` tool, and
must reply through the `answer` tool so the site gets plain text plus the ids to highlight.
"""
import ast
import json
import logging
import operator
import os
from typing import Any

import httpx
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

log = logging.getLogger(__name__)
API_URL = "https://api.anthropic.com/v1/messages"
API_VERSION = "2026-10-21"
MAX_TURNS = 4

SYSTEM = """You are RentCheck's assistant on a single apartment listing near Rutgers–New Brunswick.
Answer the renter's question using only the LISTING and TOUR data below. Rules:
- Sizes come from TOUR. Use metres with feet in brackets. Never estimate a size that isn't in the data.
- If TOUR.scale is "unverified", give relative comparisons only, no metres.
- Use the calculate tool for any arithmetic, then reply with the answer tool.
- If the data doesn't answer the question, say so and suggest asking the owner. Don't invent facts
  about the building, neighbourhood, safety, or lease terms.
- Plain, friendly sentences, at most about 90 words. No markdown.
- In `highlight`, list the ids of rooms/objects your answer is about (ids from TOUR), or [].
"""

TOOLS = [
    {
        "name": "calculate",
        "description": "Evaluate an arithmetic expression exactly, e.g. '22.9 - 14.4' or '(2.35*0.95)/22.9*100'.",
        "input_schema": {"type": "object", "properties": {"expression": {"type": "string"}}, "required": ["expression"]},
    },
    {
        "name": "answer",
        "description": "Give the final answer to show the renter.",
        "input_schema": {
            "type": "object",
            "properties": {
                "text": {"type": "string"},
                "highlight": {"type": "array", "items": {"type": "string"}},
            },
            "required": ["text", "highlight"],
        },
    },
]

_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
        ast.Pow: operator.pow, ast.USub: operator.neg, ast.UAdd: operator.pos}


def calculate(expression: str) -> str:
    """Safe arithmetic: numbers, + - * / ** and brackets only."""
    def walk(node: ast.AST) -> float:
        if isinstance(node, ast.Expression):
            return walk(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return node.value
        if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
            right = walk(node.right)
            if isinstance(node.op, ast.Pow) and abs(right) > 8:
                raise ValueError("exponent too large")
            return _OPS[type(node.op)](walk(node.left), right)
        if isinstance(node, ast.UnaryOp) and type(node.op) in _OPS:
            return _OPS[type(node.op)](walk(node.operand))
        raise ValueError("only numbers and + - * / ** ( ) are allowed")
    try:
        value = walk(ast.parse(expression[:200], mode="eval"))
        return f"{round(value, 4):g}"
    except (SyntaxError, ValueError, ZeroDivisionError) as error:
        return f"error: {error}"


class Turn(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    text: str = Field(max_length=2000)


class Question(BaseModel):
    question: str = Field(min_length=1, max_length=300)
    history: list[Turn] = Field(default_factory=list, max_length=6)
    listing: dict[str, Any]
    facts: dict[str, Any] | None = None


class Reply(BaseModel):
    text: str
    highlight: list[str]


def _context(body: Question) -> str:
    facts = body.facts or {"scale": "unverified", "rooms": [], "objects": []}
    data = json.dumps({"LISTING": body.listing, "TOUR": facts}, separators=(",", ":"))
    if len(data) > 60_000:
        raise HTTPException(413, "Too much tour data.")
    return data


async def ask_claude(body: Question, *, client: httpx.AsyncClient, api_key: str, model: str) -> Reply:
    messages: list[dict[str, Any]] = [{"role": t.role, "content": t.text} for t in body.history if t.text]
    while messages and messages[0]["role"] != "user":
        messages.pop(0)
    messages.append({"role": "user", "content": body.question})
    system = SYSTEM + "\nDATA:\n" + _context(body)
    known_ids = {str(item.get("id")) for key in ("rooms", "objects") for item in (body.facts or {}).get(key, [])}

    for _ in range(MAX_TURNS):
        response = await client.post(API_URL, timeout=45, headers={
            "x-api-key": api_key, "anthropic-version": API_VERSION, "content-type": "application/json",
        }, json={"model": model, "max_tokens": 700, "system": system, "tools": TOOLS, "messages": messages})
        if response.status_code != 200:
            log.warning("Claude API returned %s", response.status_code)
            raise HTTPException(502, "The assistant is unavailable right now.")
        content = response.json().get("content", [])
        results = []
        for block in content:
            if block.get("type") != "tool_use":
                continue
            if block["name"] == "answer":
                text = str(block["input"].get("text", "")).strip()
                highlight = [i for i in block["input"].get("highlight", []) if str(i) in known_ids]
                return Reply(text=text or "I couldn't find that in this listing. Try asking the owner.", highlight=highlight)
            result = calculate(str(block["input"].get("expression", ""))) if block["name"] == "calculate" else "unknown tool"
            results.append({"type": "tool_result", "tool_use_id": block["id"], "content": result})
        if not results:  # plain text reply without the answer tool
            text = " ".join(b.get("text", "") for b in content if b.get("type") == "text").strip()
            return Reply(text=text or "I couldn't find that in this listing. Try asking the owner.", highlight=[])
        messages += [{"role": "assistant", "content": content}, {"role": "user", "content": results}]
    return Reply(text="That question needs more working out than I can do here. Try asking it a simpler way.", highlight=[])


def create_app(*, api_key: str, model: str, origins: list[str], transport: httpx.AsyncBaseTransport | None = None) -> FastAPI:
    app = FastAPI(title="RentCheck assistant")
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["POST"], allow_headers=["Content-Type"])
    client = httpx.AsyncClient(transport=transport)

    @app.post("/api/v1/assistant", response_model=Reply)
    async def assistant(body: Question) -> Reply:
        return await ask_claude(body, client=client, api_key=api_key, model=model)

    @app.get("/healthz")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    return app


def main() -> None:
    api_key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("Set ANTHROPIC_API_KEY before starting the assistant service.")
    origins = [o.strip() for o in os.environ.get("ASSISTANT_CORS_ORIGINS", "http://localhost:5173").split(",") if o.strip()]
    app = create_app(api_key=api_key, model=os.environ.get("ASSISTANT_MODEL", "claude-sonnet-5-5"), origins=origins)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8090")))


if __name__ == "__main__":
    main()
