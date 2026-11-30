"""CPU utility tools for Automatia. Models load on first use and stay cached."""

from __future__ import annotations

import re
from functools import lru_cache
from typing import Any

from fastapi import FastAPI

app = FastAPI()
_embed_cache: dict[str, list[float]] = {}
_models: dict[str, Any] = {}


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/embed")
def embed(body: dict[str, Any]) -> dict[str, list[list[float]]]:
    texts = body.get("texts") if isinstance(body.get("texts"), list) else []
    return {"vectors": [vector_for(str(text)) for text in texts[:64]]}


@app.post("/run")
def run(body: dict[str, Any]) -> dict[str, Any]:
    tool = str(body.get("tool") or "")
    args = body.get("args") if isinstance(body.get("args"), dict) else {}
    text = str(args.get("text") or "")
    if tool == "UTILITY_SUMMARISE":
        mode = str(args.get("mode") or "extractive")
        summary = abstractive(text) if mode == "abstractive" else extractive(text)
        return {"data": {"summary": summary, "mode": "abstractive" if mode == "abstractive" else "extractive"}}
    if tool == "UTILITY_EXTRACT_ENTITIES":
        labels = args.get("labels") if isinstance(args.get("labels"), list) else ["person", "place", "organisation"]
        return {"data": {"entities": named_things(text, [str(label) for label in labels])}}
    if tool == "UTILITY_CLASSIFY":
        labels = [str(label) for label in args.get("labels", [])] if isinstance(args.get("labels"), list) else []
        if not labels:
            return {"error": "Tell me which tags to choose from."}
        return {"data": {"label": nearest(text, labels)}}
    if tool == "UTILITY_TRANSLATE":
        translated = translate(text, str(args.get("language") or ""))
        if not translated:
            return {"error": "I couldn't translate that just now."}
        return {"data": {"translation": translated}}
    if tool == "UTILITY_FORMAT":
        return {"data": {"text": "\n\n".join(lines(text))}}
    if tool == "UTILITY_FILTER":
        return {"data": {"text": "\n".join(line for line in lines(text) if nearest(line, [str(args.get("keep") or ""), ""]) == str(args.get("keep") or ""))}}
    if tool == "UTILITY_DEDUPE":
        return {"data": {"text": "\n".join(dict.fromkeys(lines(text)))}}
    if tool == "UTILITY_COUNT":
        return {"data": {"count": len(lines(text))}}
    if tool == "UTILITY_SORT":
        ordered = sorted(lines(text), key=lambda line: nearest_score(line, str(args.get("by") or line)), reverse=bool(args.get("by")))
        return {"data": {"text": "\n".join(ordered)}}
    return {"error": "That step can't be run."}


def extractive(text: str) -> str:
    try:
        from sumy.nlp.tokenizers import Tokenizer
        from sumy.parsers.plaintext import PlaintextParser
        from sumy.summarizers.text_rank import TextRankSummarizer

        parser = PlaintextParser.from_string(text, Tokenizer("english"))
        sentences = list(TextRankSummarizer()(parser.document, max(1, len(list(parser.document.sentences)) // 2 or 1)))
        summary = " ".join(str(sentence) for sentence in sentences).strip()
        if summary:
            return summary
    except Exception:
        pass
    return fallback_rank(text)


def abstractive(text: str) -> str:
    model = model_for("summariser")
    if model is None:
        return extractive(text)
    tokenizer, pipe = model
    result = pipe(text[:1024], max_length=80, min_length=8, do_sample=False)
    summary = result[0].get("summary_text", "") if result else ""
    return summary or extractive(text)


def named_things(text: str, labels: list[str]) -> list[dict[str, str]]:
    model = model_for("entities")
    if model is not None:
        found = model.predict_entities(text, labels or ["person", "place", "organisation"], threshold=0.4)
        return [{"name": item["text"], "label": item["label"]} for item in found][:12]
    phrases = []
    for match in re.finditer(r"\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b", text):
        phrase = match.group(0)
        if phrase not in phrases:
            phrases.append(phrase)
    return [{"name": phrase, "label": nearest(phrase, labels or ["person", "place", "organisation"])} for phrase in phrases[:12]]


def translate(text: str, language: str) -> str:
    model = model_for("translator", language)
    if model is None:
        return ""
    result = model(text[:512])
    return str(result[0].get("translation_text", "")) if result else ""


def vector_for(text: str) -> list[float]:
    key = " ".join(text.lower().split())[:2000]
    cached = _embed_cache.get(key)
    if cached is not None:
        return cached
    model = model_for("embed")
    if model is not None:
        vector = [float(value) for value in model.encode(key, normalize_embeddings=True)]
    else:
        vector = hash_embed(key)
    if len(_embed_cache) > 2000:
        _embed_cache.clear()
    _embed_cache[key] = vector
    return vector


def model_for(kind: str, language: str = "") -> Any:
    key = f"{kind}:{language}"
    if key in _models:
        return _models[key]
    try:
        if kind == "embed":
            from sentence_transformers import SentenceTransformer

            _models[key] = SentenceTransformer("BAAI/bge-small-en-v1.5")
        elif kind == "summariser":
            from transformers import pipeline

            _models[key] = (None, pipeline("summarization", model="google/flan-t5-small", device=-1))
        elif kind == "entities":
            from gliner import GLiNER

            _models[key] = GLiNER.from_pretrained("urchade/gliner_small-v2.1")
        elif kind == "translator" and language:
            from transformers import pipeline

            _models[key] = pipeline("translation", model="Helsinki-NLP/opus-mt-en-fr" if language.lower().startswith("fr") else "Helsinki-NLP/opus-mt-en-de", device=-1)
        else:
            _models[key] = None
    except Exception:
        _models[key] = None
    return _models[key]


def nearest(text: str, labels: list[str]) -> str:
    best = labels[0] if labels else ""
    score = -1.0
    for label in labels:
        next_score = nearest_score(text, label)
        if next_score > score:
            score = next_score
            best = label
    return best


def nearest_score(left: str, right: str) -> float:
    a = vector_for(left)
    b = vector_for(right)
    return sum(x * y for x, y in zip(a, b))


def hash_embed(text: str) -> list[float]:
    dim = 128
    vec = [0.0] * dim
    for word in re.findall(r"[a-z0-9]{3,}", text.lower()):
        add(vec, word, 1)
        if len(word) >= 5:
            add(vec, word[:5], 0.9)
    scale = sum(value * value for value in vec) ** 0.5
    return [value / scale for value in vec] if scale else vec


def add(vec: list[float], token: str, weight: float) -> None:
    hash_value = 2166136261
    for char in token:
        hash_value = ((hash_value ^ ord(char)) * 16777619) & 0xFFFFFFFF
    vec[hash_value % 128] += weight


def lines(text: str) -> list[str]:
    return [line.strip() for line in text.splitlines() if line.strip()]


def fallback_rank(text: str) -> str:
    sentences = [part.strip() for part in re.split(r"(?<=[.!?])\s+|\n+", text) if part.strip()]
    if len(sentences) <= 2:
        return " ".join(sentences)
    scores = [0.0] * len(sentences)
    for left in range(len(sentences)):
        for right in range(left + 1, len(sentences)):
            shared = overlap(sentences[left], sentences[right])
            scores[left] += shared
            scores[right] += shared
    keep = max(1, (len(sentences) + 1) // 2)
    chosen = sorted(range(len(sentences)), key=lambda index: (-scores[index], index))[:keep]
    return " ".join(sentences[index] for index in sorted(chosen))


def overlap(left: str, right: str) -> float:
    a = {word for word in re.findall(r"[a-z0-9]{4,}", left.lower())}
    b = re.findall(r"[a-z0-9]{4,}", right.lower())
    if not a or not b:
        return 0
    return sum(1 for word in b if word in a) / (len(a) * len(b)) ** 0.5


@lru_cache(maxsize=1)
def _ready() -> bool:
    return True
