"""AI help for OpenProcure through OpenCode Zen (an OpenAI-compatible API): a short analysis of a search result, and
a question in words turned into search filters. The key is read at each call from OPENCODE_API_KEY or from
~/.config/openprocure/ai.env, so a new key works without a restart. No key: the callers answer 503."""
import json
import os
import pathlib
import re
import urllib.request

ENV_FILE = pathlib.Path.home() / ".config/openprocure/ai.env"
URL = os.environ.get("OPENPROCURE_AI_URL", "https://opencode.ai/zen/v1/chat/completions")
MODEL = os.environ.get("OPENPROCURE_AI_MODEL", "deepseek-v4.1-flash-free")


def key() -> str | None:
    if os.environ.get("OPENCODE_API_KEY"):
        return os.environ["OPENCODE_API_KEY"]
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text().splitlines():
            k, _, v = line.partition("=")
            if k.strip() == "OPENCODE_API_KEY" and v.strip():
                return v.strip().strip("\"'")
    return None


def chat(system: str, user: str, max_tokens: int = 500) -> str:
    body = json.dumps({"model": MODEL, "max_tokens": max_tokens, "temperature": 0.2,
                       "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]})
    req = urllib.request.Request(URL, body.encode(), {"Authorization": f"Bearer {key()}",
                                                      "Content-Type": "application/json", "User-Agent": "openprocure"})
    with urllib.request.urlopen(req, timeout=45) as r:
        return json.load(r)["choices"][0]["message"]["content"].strip()


ANALYZE = """You write a short analysis of one search of Indian government tenders, for contractors and journalists.
Use only the data you are given. Write in simple English: short sentences, active voice, one fact per sentence.
Give 3 to 5 points as a list. Use at most 120 words. Quote amounts as they are given (lakh, crore).
Write patterns as indicators, never as findings of wrongdoing. Do not name private persons.
Say when the rows are only part of the matches."""


def analyze(query: str, total: int, capped: bool, rows: list[dict]) -> str:
    """rows: the result rows the page shows (fields are trimmed by the caller)."""
    data = {"search": query, "matching_tenders": f"{total}{'+' if capped else ''}", "rows_given": len(rows), "rows": rows}
    return chat(ANALYZE, json.dumps(data, ensure_ascii=False, default=str), max_tokens=400)


ASK = """You turn a question about Indian government tenders into search filters. Answer with one JSON object only, no
prose outside it. Keys (leave out the ones the question does not need):
"q": words to search in titles, buyers and places (no filter words, no state names),
"status": one of "open", "awarded", "closed", "cancelled",
"state": a list of states, each exactly one of: {states},
"category": a list, each one of: {categories},
"min_value", "max_value": rupees as whole numbers (1 lakh = 100000, 1 crore = 10000000),
"published_from", "published_to": dates YYYY-MM-DD (today is {today}),
"sort": one of "newest", "closing", "value", "awarded",
"explain": one short sentence in simple English that says what the filters find."""


def ask(text: str, states: list[str], categories: list[str], today: str) -> dict:
    out = chat(ASK.format(states=", ".join(states), categories=", ".join(categories), today=today), text, max_tokens=300)
    m = re.search(r"\{.*\}", out, re.S)
    return json.loads(m.group(0)) if m else {}
