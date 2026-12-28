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
    TRANSLATION_JSON_SCHEMA,
    _extract_json_object,
    build_manga_system_prompt,
    build_translation_user_prompt,
    clamp_effort,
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


DEFAULT_BASES = {
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "custom": "http://127.0.0.1:11434/v1",
}

DEFAULT_MODELS = {
    "openai": "gpt-4.1-mini",
    "openrouter": "google/gemini-2.5-flash",
    "custom": "llama3.1",
}


class OpenAICompatTranslator(BaseTranslator):
    def _resolve_endpoint(self, config: TranslatorConfig) -> tuple[str, str, dict[str, str]]:
        provider = config.provider if config.provider in DEFAULT_BASES else "openai"
        base = (config.baseUrl or DEFAULT_BASES[provider]).rstrip("/")
        model = (config.model or DEFAULT_MODELS[provider]).strip()
        headers = {"Content-Type": "application/json"}
        if config.apiKey:
            headers["Authorization"] = f"Bearer {config.apiKey}"
        if provider == "openrouter":
            headers["HTTP-Referer"] = "https://mangostudio.local"
            headers["X-Title"] = "Mango Studio"
        return base, model, headers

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
        if config.provider in ("openai", "openrouter") and not config.apiKey:
            raise ValueError(f"{config.provider.title()} API key is missing. Add it in Settings.")
        if not items:
            return [], context_summary

        base, model, headers = self._resolve_endpoint(config)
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
        if page_image_jpeg and config.provider in ("openai", "openrouter"):
            b64 = base64.b64encode(page_image_jpeg).decode("ascii")
            user_content = [
                {"type": "text", "text": user_prompt},
                {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
            ]

        body: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
            "response_format": (
                {
                    "type": "json_schema",
                    "json_schema": {
                        "name": "manga_translation",
                        "strict": True,
                        "schema": TRANSLATION_JSON_SCHEMA,
                    },
                }
                if config.provider == "openai"
                else {"type": "json_object"}
            ),
        }

        effort = clamp_effort(config.reasoningEffort, ["minimal", "low", "medium", "high", "xhigh"])
        if effort and config.reasoningEffort != "off":
            if config.provider == "openrouter":
                body["reasoning"] = {"effort": "high" if effort == "xhigh" else effort}
            elif config.provider == "openai":
                body["reasoning_effort"] = effort
        elif config.reasoningEffort == "off" and config.provider == "openrouter":
            body["reasoning"] = {"effort": "none"}

        state = {"quality_retries": 0}

        async def _attempt(attempt_num: int) -> tuple[list[TranslatedItem], str]:
            async with httpx.AsyncClient(timeout=120.0) as client:
                resp = await client.post(f"{base}/chat/completions", headers=headers, json=body)
                if resp.status_code in (400, 422):
                    retry_body = dict(body)
                    had_reasoning = "reasoning_effort" in retry_body or "reasoning" in retry_body
                    if had_reasoning:
                        # Step 1: drop only reasoning flags while preserving page image & json_schema
                        retry_body.pop("reasoning_effort", None)
                        retry_body.pop("reasoning", None)
                        resp = await client.post(
                            f"{base}/chat/completions", headers=headers, json=retry_body
                        )
                    if resp.status_code in (400, 422):
                        # Step 2: drop page image & downgrade json_schema -> json_object
                        retry_body["messages"] = [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt},
                        ]
                        if retry_body.get("response_format", {}).get("type") == "json_schema":
                            retry_body["response_format"] = {"type": "json_object"}
                        resp = await client.post(
                            f"{base}/chat/completions", headers=headers, json=retry_body
                        )
                    if resp.status_code in (400, 422):
                        # Step 3: drop response_format completely
                        retry_body.pop("response_format", None)
                        resp = await client.post(
                            f"{base}/chat/completions", headers=headers, json=retry_body
                        )

            if resp.status_code in RETRYABLE_HTTP_STATUSES:
                raise RetryableAPIError(
                    resp.status_code,
                    f"API error ({resp.status_code}): {resp.text[:320]}",
                    retry_after_sec=parse_retry_after_seconds(resp),
                )
            if resp.status_code >= 400:
                raise RuntimeError(f"API error ({resp.status_code}): {resp.text[:320]}")
            data = resp.json()
            if isinstance(data, dict) and data.get("error"):
                err_obj = data["error"]
                err_msg = err_obj.get("message", str(err_obj)) if isinstance(err_obj, dict) else str(err_obj)
                err_code = err_obj.get("code") if isinstance(err_obj, dict) else None
                if err_code in RETRYABLE_HTTP_STATUSES or "rate" in err_msg.lower() or "overloaded" in err_msg.lower():
                    raise RetryableAPIError(503, f"Upstream API error: {err_msg[:300]}")
                raise RuntimeError(f"API error: {err_msg[:300]}")
            choices = data.get("choices") if isinstance(data, dict) else None
            if not choices or not isinstance(choices, list):
                raise RetryableAPIError(502, f"Empty choices in API response: {str(data)[:240]}")
            raw_text = (choices[0].get("message") or {}).get("content")
            if not raw_text:
                raise RetryableAPIError(502, "Translator returned empty content")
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
            provider_label=f"{config.provider} ({model})",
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
        base, model, headers = self._resolve_endpoint(config)
        vision_model = (config.visionModel or model).strip()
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
            "model": vision_model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": (
                                f"Read the exact {src_spec.name} manga dialogue in this speech bubble image and translate it "
                                f"into natural {tgt_spec.name} ({tgt_spec.native}). Return JSON only: "
                                "{\"source\": \"...\", \"translated\": \"...\"}"
                            ),
                        },
                        {
                            "type": "image_url",
                            "image_url": {"url": f"data:image/png;base64,{b64}"},
                        },
                    ],
                },
            ],
            "response_format": {"type": "json_object"},
        }
        async with httpx.AsyncClient(timeout=90.0) as client:
            resp = await client.post(f"{base}/chat/completions", headers=headers, json=body)
            if resp.status_code >= 400:
                raise RuntimeError(f"Vision API error ({resp.status_code}): {resp.text[:280]}")
            data = resp.json()
        choices = data.get("choices") if isinstance(data, dict) else None
        raw = (choices[0].get("message") or {}).get("content") if choices else ""
        parsed = _extract_json_object(str(raw or ""))
        if not isinstance(parsed, dict):
            raise RuntimeError("Vision API did not return a JSON object")
        src_text = str(parsed.get("source") or parsed.get("english") or "").strip()
        tgt_text = str(parsed.get("translated") or parsed.get("burmese") or "")
        return src_text, normalize_translated_text(tgt_text, target_lang=tgt_spec.code)

    async def test_connection(self, config: TranslatorConfig) -> dict:
        if config.provider in ("openai", "openrouter") and not config.apiKey:
            return {"ok": False, "message": f"Enter your {config.provider} API key first."}
        base, model, headers = self._resolve_endpoint(config)
        body = {
            "model": model,
            "messages": [{"role": "user", "content": "Reply with OK"}],
            "max_tokens": 12,
        }
        try:
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(f"{base}/chat/completions", headers=headers, json=body)
                if resp.status_code == 400 and "max_tokens" in body:
                    retry_body = dict(body)
                    retry_body.pop("max_tokens", None)
                    retry_body["max_completion_tokens"] = 16
                    resp = await client.post(f"{base}/chat/completions", headers=headers, json=retry_body)
            if resp.status_code >= 400:
                return {"ok": False, "message": f"HTTP {resp.status_code}: {resp.text[:180]}"}
            return {"ok": True, "message": f"Connected to {config.provider} ({model})."}
        except Exception as exc:
            return {"ok": False, "message": str(exc)}

    async def list_models(self, config: TranslatorConfig) -> list[str]:
        base, _, headers = self._resolve_endpoint(config)
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(f"{base}/models", headers=headers)
            resp.raise_for_status()
            data = resp.json()
        ids = [str(m.get("id", "")) for m in data.get("data", []) if m.get("id")]
        return sorted(set(ids))[:80]
