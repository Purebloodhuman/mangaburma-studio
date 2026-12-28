from __future__ import annotations

import asyncio
import base64
import json
from typing import Any, Callable, Optional
import httpx

from core.interfaces import BaseTranslator, TranslatedItem, TranslationItem
from core.languages import get_language_spec
from core.schemas import GlossaryEntry, TranslationTone, TranslatorConfig
from llm.base import (
    build_manga_system_prompt,
    build_translation_user_prompt,
    find_translation_quality_issues,
    normalize_translated_text,
    parse_translation_response,
)
from llm.retry import (
    RETRYABLE_HTTP_STATUSES,
    RetryableAPIError,
    parse_retry_after_seconds,
    run_with_retries,
)


ANTHROPIC_API_BASE = "https://api.anthropic.com/v1"
DEFAULT_CLAUDE_MODEL = "claude-sonnet-4-5"

CLAUDE_THINKING_BUDGETS: dict[str, Optional[int]] = {
    "default": None,
    "off": 0,
    "low": 1024,
    "medium": 4096,
    "high": 10240,
    "xhigh": 16384,
    "max": 20480,
}


class ClaudeTranslator(BaseTranslator):
    def _headers(self, api_key: str) -> dict[str, str]:
        return {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }

    async def translate_batch(
        self,
        items: list[TranslationItem],
        config: TranslatorConfig,
        tone: TranslationTone = "colloquial",
        glossary: Optional[list[GlossaryEntry]] = None,
        context_summary: str = "",
        page_image_jpeg: Optional[bytes] = None,
        on_retry: Optional[Callable[[str], None]] = None,
        cancel_event: Optional[asyncio.Event] = None,
    ) -> tuple[list[TranslatedItem], str]:
        if not config.apiKey:
            raise ValueError("Anthropic Claude API key is missing. Add it in Settings.")
        if not items:
            return [], context_summary

        model = (config.model or DEFAULT_CLAUDE_MODEL).strip()
        src_spec = get_language_spec(config.sourceLanguage, default="en")
        tgt_spec = get_language_spec(config.targetLanguage, default="my")
        system_prompt = build_manga_system_prompt(
            tone=tone,
            glossary=glossary,
            keep_names_in_english=config.keepNamesInEnglish,
            source_lang=src_spec.code,
            target_lang=tgt_spec.code,
        )
        user_prompt = build_translation_user_prompt(
            items,
            context_summary=context_summary,
            source_lang=src_spec.code,
            target_lang=tgt_spec.code,
        )

        user_content: Any = user_prompt
        if page_image_jpeg:
            b64 = base64.b64encode(page_image_jpeg).decode("ascii")
            user_content = [
                {
                    "type": "image",
                    "source": {"type": "base64", "media_type": "image/jpeg", "data": b64},
                },
                {"type": "text", "text": user_prompt},
            ]

        budget = CLAUDE_THINKING_BUDGETS.get(config.reasoningEffort)
        max_tokens = 4096
        body: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            "system": system_prompt,
            "messages": [{"role": "user", "content": user_content}],
        }
        if budget and budget > 0:
            body["max_tokens"] = max(max_tokens, budget + 4096)
            body["thinking"] = {"type": "enabled", "budget_tokens": budget}

        state = {"quality_retries": 0}

        async def _attempt(attempt_num: int) -> tuple[list[TranslatedItem], str]:
            async with httpx.AsyncClient(timeout=120.0) as client:
                resp = await client.post(
                    f"{ANTHROPIC_API_BASE}/messages",
                    headers=self._headers(config.apiKey),
                    json=body,
                )
                if resp.status_code == 400 and ("thinking" in body or page_image_jpeg):
                    retry_body = dict(body)
                    if "thinking" in retry_body:
                        # Step 1: drop only thinking while keeping the page image intact
                        retry_body.pop("thinking", None)
                        retry_body["max_tokens"] = 4096
                        resp = await client.post(
                            f"{ANTHROPIC_API_BASE}/messages",
                            headers=self._headers(config.apiKey),
                            json=retry_body,
                        )
                    if resp.status_code == 400 and page_image_jpeg:
                        # Step 2: fall back to text-only if image payload is rejected
                        retry_body["messages"] = [{"role": "user", "content": user_prompt}]
                        resp = await client.post(
                            f"{ANTHROPIC_API_BASE}/messages",
                            headers=self._headers(config.apiKey),
                            json=retry_body,
                        )

            if resp.status_code in RETRYABLE_HTTP_STATUSES or resp.status_code == 529:
                raise RetryableAPIError(
                    resp.status_code,
                    f"Claude API error ({resp.status_code}): {resp.text[:320]}",
                    retry_after_sec=parse_retry_after_seconds(resp),
                )
            if resp.status_code >= 400:
                raise RuntimeError(f"Claude API error ({resp.status_code}): {resp.text[:320]}")
            data = resp.json()
            blocks = data.get("content", [])
            raw_text = "\n".join(
                b.get("text", "") for b in blocks if isinstance(b, dict) and b.get("type") == "text"
            ).strip()
            try:
                parsed_items, summary = parse_translation_response(
                    raw_text, [it.id for it in items], target_lang=tgt_spec.code
                )
            except ValueError as parse_exc:
                if attempt_num <= max(1, config.maxRetries):
                    raise RetryableAPIError(
                        502,
                        f"Malformed JSON output: {parse_exc}",
                        retry_after_sec=1.0,
                    )
                raise
            quality_issues = find_translation_quality_issues(
                items,
                parsed_items,
                source_lang=src_spec.code,
                target_lang=tgt_spec.code,
            )
            if quality_issues and state["quality_retries"] < 1 and attempt_num <= config.maxRetries:
                state["quality_retries"] += 1
                raise RetryableAPIError(
                    502,
                    f"Detected {len(quality_issues)} script/truncation glitch(es); retrying",
                    retry_after_sec=1.0,
                )
            return parsed_items, summary

        return await run_with_retries(
            _attempt,
            max_retries=config.maxRetries,
            provider_label=f"Claude ({model})",
            on_retry=on_retry,
            cancel_event=cancel_event,
        )

    async def vision_ocr_and_translate(
        self,
        image_png_bytes: bytes,
        config: TranslatorConfig,
        tone: TranslationTone = "colloquial",
        glossary: Optional[list[GlossaryEntry]] = None,
    ) -> tuple[str, str]:
        if not config.apiKey:
            raise ValueError("Claude API key is required for Vision OCR fallback.")
        model = (config.visionModel or config.model or DEFAULT_CLAUDE_MODEL).strip()
        b64 = base64.b64encode(image_png_bytes).decode("ascii")
        src_spec = get_language_spec(config.sourceLanguage, default="en")
        tgt_spec = get_language_spec(config.targetLanguage, default="my")
        system_prompt = build_manga_system_prompt(
            tone=tone,
            glossary=glossary,
            keep_names_in_english=config.keepNamesInEnglish,
            source_lang=src_spec.code,
            target_lang=tgt_spec.code,
        )
        body = {
            "model": model,
            "max_tokens": 1024,
            "system": system_prompt,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": "image/png",
                                "data": b64,
                            },
                        },
                        {
                            "type": "text",
                            "text": (
                                f"Read the exact {src_spec.name} manga text in this speech bubble image and translate it "
                                f"into natural {tgt_spec.name} ({tgt_spec.native}). Output JSON only: "
                                "{\"source\": \"...\", \"translated\": \"...\"}"
                            ),
                        },
                    ],
                }
            ],
        }
        async with httpx.AsyncClient(timeout=90.0) as client:
            resp = await client.post(
                f"{ANTHROPIC_API_BASE}/messages",
                headers=self._headers(config.apiKey),
                json=body,
            )
            if resp.status_code >= 400:
                raise RuntimeError(f"Claude Vision error ({resp.status_code}): {resp.text[:280]}")
            data = resp.json()
        blocks = data.get("content", [])
        raw = "\n".join(
            b.get("text", "") for b in blocks if isinstance(b, dict) and b.get("type") == "text"
        ).strip()
        from llm.base import _extract_json_object

        parsed = _extract_json_object(raw)
        if not isinstance(parsed, dict):
            raise RuntimeError("Claude Vision did not return a JSON object")
        src_text = str(parsed.get("source") or parsed.get("english") or "").strip()
        tgt_text = str(parsed.get("translated") or parsed.get("burmese") or "")
        return src_text, normalize_translated_text(tgt_text, target_lang=tgt_spec.code)

    async def test_connection(self, config: TranslatorConfig) -> dict:
        if not config.apiKey:
            return {"ok": False, "message": "Enter an Anthropic API key first."}
        model = (config.model or DEFAULT_CLAUDE_MODEL).strip()
        body = {
            "model": model,
            "max_tokens": 16,
            "messages": [{"role": "user", "content": "Reply with OK"}],
        }
        try:
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(
                    f"{ANTHROPIC_API_BASE}/messages",
                    headers=self._headers(config.apiKey),
                    json=body,
                )
            if resp.status_code >= 400:
                return {"ok": False, "message": f"HTTP {resp.status_code}: {resp.text[:180]}"}
            return {"ok": True, "message": f"Connected to Claude ({model})."}
        except Exception as exc:
            return {"ok": False, "message": str(exc)}

    async def list_models(self, api_key: str) -> list[str]:
        if not api_key:
            return []
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(f"{ANTHROPIC_API_BASE}/models", headers=self._headers(api_key))
            resp.raise_for_status()
            data = resp.json()
        return [str(m.get("id", "")) for m in data.get("data", []) if m.get("id")]
