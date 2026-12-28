from __future__ import annotations

import asyncio
import base64
from typing import Any, Callable, Optional
import httpx

from core.interfaces import BaseTranslator, TranslatedItem, TranslationItem
from core.languages import get_language_spec
from core.schemas import GlossaryEntry, TranslationTone, TranslatorConfig
from llm.base import (
    _extract_json_object,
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


GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"

GEMINI_THINKING_BUDGETS: dict[str, Optional[int]] = {
    "default": None,
    "off": 0,
    "low": 1024,
    "medium": 4096,
    "high": 12288,
    "xhigh": 20480,
    "max": 24576,
}


class GeminiTranslator(BaseTranslator):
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
            raise ValueError("Gemini API key is missing. Add it in Settings.")
        if not items:
            return [], context_summary

        model = (config.model or DEFAULT_GEMINI_MODEL).strip()
        if model.startswith("models/"):
            model = model[len("models/") :]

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

        gen_config: dict[str, Any] = {
            "temperature": 0.3,
            "responseMimeType": "application/json",
            "responseSchema": {
                "type": "OBJECT",
                "properties": {
                    "translations": {
                        "type": "ARRAY",
                        "items": {
                            "type": "OBJECT",
                            "properties": {
                                "id": {"type": "STRING"},
                                "translated": {"type": "STRING"},
                            },
                            "required": ["id", "translated"],
                        },
                    },
                    "summary": {"type": "STRING"},
                },
                "required": ["translations", "summary"],
            },
        }

        budget = GEMINI_THINKING_BUDGETS.get(config.reasoningEffort)
        if budget is not None:
            gen_config["thinkingConfig"] = {"thinkingBudget": budget}

        url = f"{GEMINI_API_BASE}/models/{model}:generateContent"
        headers = {"x-goog-api-key": config.apiKey, "Content-Type": "application/json"}
        expected_ids = [it.id for it in items]

        # Track adaptive fallbacks across retry attempts (e.g. drop thinkingConfig or page image if rejected/blocked)
        state: dict[str, Any] = {
            "use_thinking": budget is not None,
            "use_image": bool(page_image_jpeg),
            "correction_hint": "",
            "quality_retries": 0,
        }

        async def _attempt(attempt_num: int) -> tuple[list[TranslatedItem], str]:
            local_gen = dict(gen_config)
            if not state["use_thinking"]:
                local_gen.pop("thinkingConfig", None)
            if state["correction_hint"]:
                local_gen["temperature"] = 0.15

            prompt_text = user_prompt
            if state["correction_hint"]:
                prompt_text = f"{user_prompt}\n\nIMPORTANT CORRECTION FROM PREVIOUS ATTEMPT:\n{state['correction_hint']}"

            parts: list[dict[str, Any]] = [{"text": prompt_text}]
            if state["use_image"] and page_image_jpeg:
                parts.append(
                    {
                        "inlineData": {
                            "mimeType": "image/jpeg",
                            "data": base64.b64encode(page_image_jpeg).decode("ascii"),
                        }
                    }
                )

            body: dict[str, Any] = {
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": [{"role": "user", "parts": parts}],
                "generationConfig": local_gen,
            }

            async with httpx.AsyncClient(timeout=120.0) as client:
                resp = await client.post(url, headers=headers, json=body)

                # Instant 400 compatibility fallbacks (not counted as rate-limit failures)
                if resp.status_code == 400 and state["use_thinking"]:
                    state["use_thinking"] = False
                    body["generationConfig"].pop("thinkingConfig", None)
                    resp = await client.post(url, headers=headers, json=body)
                if resp.status_code == 400 and state["use_image"]:
                    state["use_image"] = False
                    body["contents"] = [{"role": "user", "parts": [{"text": prompt_text}]}]
                    resp = await client.post(url, headers=headers, json=body)

            if resp.status_code in RETRYABLE_HTTP_STATUSES:
                raise RetryableAPIError(
                    resp.status_code,
                    f"Gemini API error ({resp.status_code}): {resp.text[:320]}",
                    retry_after_sec=parse_retry_after_seconds(resp),
                )
            if resp.status_code >= 400:
                raise RuntimeError(f"Gemini API error ({resp.status_code}): {resp.text[:320]}")

            data = resp.json()
            # If safety/block prevented candidates while sending an action manga image, retry text-only!
            candidates = data.get("candidates") or []
            finish_reason = candidates[0].get("finishReason", "") if candidates else "NO_CANDIDATES"
            if (not candidates or finish_reason in ("SAFETY", "PROHIBITED_CONTENT", "RECITATION")) and state["use_image"]:
                state["use_image"] = False
                raise RetryableAPIError(
                    503,
                    f"Gemini blocked visual page ({finish_reason}); retrying text-only",
                    retry_after_sec=1.0,
                )

            raw_text = self._extract_text(data)
            try:
                parsed_items, summary = parse_translation_response(
                    raw_text, expected_ids, target_lang=tgt_spec.code
                )
            except ValueError as parse_err:
                if attempt_num <= max(1, config.maxRetries):
                    raise RetryableAPIError(
                        502,
                        f"Malformed JSON from Gemini ({parse_err})",
                        retry_after_sec=1.5,
                    ) from parse_err
                raise

            # If Gemini returned empty text for >0 expected bubbles on first try, retry once cleanly
            missing = [it.id for it in parsed_items if not it.burmese.strip()]
            if missing and attempt_num == 1 and config.maxRetries >= 1:
                state["correction_hint"] = (
                    f"You omitted translations for region id(s): {', '.join(missing)}. "
                    f"Return a complete {tgt_spec.name} translation for EVERY region id."
                )
                raise RetryableAPIError(
                    502,
                    f"Gemini omitted {len(missing)} region(s)",
                    retry_after_sec=1.5,
                )

            # Catch foreign-script leaks or lazy truncations
            quality_issues = find_translation_quality_issues(
                items,
                parsed_items,
                source_lang=src_spec.code,
                target_lang=tgt_spec.code,
            )
            if quality_issues and state["quality_retries"] < 2 and attempt_num <= config.maxRetries:
                state["quality_retries"] += 1
                bullet_list = "\n".join(f"- {rid}: {desc}" for rid, desc in quality_issues[:6])
                state["correction_hint"] = (
                    f"Fix these defects and rewrite ONLY in natural {tgt_spec.name} (no leaked foreign characters, and never truncate long notes with '...'):\n"
                    + bullet_list
                )
                raise RetryableAPIError(
                    502,
                    f"Detected {len(quality_issues)} script/truncation glitch(es); auto-fixing",
                    retry_after_sec=1.0,
                )

            return parsed_items, summary

        return await run_with_retries(
            _attempt,
            max_retries=config.maxRetries,
            provider_label=f"Gemini ({model})",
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
            raise ValueError("Gemini API key is required for Vision OCR fallback.")
        model = (config.visionModel or config.model or DEFAULT_GEMINI_MODEL).strip()
        if model.startswith("models/"):
            model = model[len("models/") :]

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
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {
                            "text": (
                                f"Read the exact {src_spec.name} manga text inside this cropped speech bubble and translate it "
                                f"into natural {tgt_spec.name} ({tgt_spec.native}). Return JSON only: "
                                "{\"source\": \"...\", \"translated\": \"...\"}"
                            )
                        },
                        {"inlineData": {"mimeType": "image/png", "data": b64}},
                    ],
                }
            ],
            "generationConfig": {
                "temperature": 0.2,
                "responseMimeType": "application/json",
            },
        }
        url = f"{GEMINI_API_BASE}/models/{model}:generateContent"
        headers = {"x-goog-api-key": config.apiKey, "Content-Type": "application/json"}
        async with httpx.AsyncClient(timeout=90.0) as client:
            resp = await client.post(url, headers=headers, json=body)
            if resp.status_code >= 400:
                raise RuntimeError(f"Gemini Vision error ({resp.status_code}): {resp.text[:280]}")
            data = resp.json()
        raw_text = self._extract_text(data)
        parsed = _extract_json_object(raw_text)
        if not isinstance(parsed, dict):
            raise RuntimeError("Gemini Vision did not return a JSON object")
        src_text = str(parsed.get("source") or parsed.get("english") or "").strip()
        tgt_text = str(parsed.get("translated") or parsed.get("burmese") or "")
        return src_text, normalize_translated_text(tgt_text, target_lang=tgt_spec.code)

    async def test_connection(self, config: TranslatorConfig) -> dict:
        if not config.apiKey:
            return {"ok": False, "message": "Enter a Gemini API key first."}
        model = (config.model or DEFAULT_GEMINI_MODEL).strip()
        if model.startswith("models/"):
            model = model.split("/", 1)[1]
        url = f"{GEMINI_API_BASE}/models/{model}:generateContent"
        headers = {"x-goog-api-key": config.apiKey, "Content-Type": "application/json"}
        body = {
            "contents": [{"role": "user", "parts": [{"text": "Reply with OK"}]}],
            "generationConfig": {"maxOutputTokens": 16},
        }
        try:
            async with httpx.AsyncClient(timeout=25.0) as client:
                resp = await client.post(url, headers=headers, json=body)
            if resp.status_code >= 400:
                return {"ok": False, "message": f"HTTP {resp.status_code}: {resp.text[:180]}"}
            return {"ok": True, "message": f"Connected to Gemini ({model})."}
        except Exception as exc:
            return {"ok": False, "message": str(exc)}

    async def list_models(self, api_key: str) -> list[str]:
        if not api_key:
            return []
        url = f"{GEMINI_API_BASE}/models"
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.get(url, headers={"x-goog-api-key": api_key})
            resp.raise_for_status()
            data = resp.json()
        models = []
        for m in data.get("models", []):
            methods = m.get("supportedGenerationMethods", [])
            name = str(m.get("name", ""))
            if "generateContent" in methods and "gemini" in name.lower():
                models.append(name.replace("models/", ""))
        return sorted(set(models), reverse=True)

    @staticmethod
    def _extract_text(data: dict[str, Any]) -> str:
        candidates = data.get("candidates") or []
        if not candidates:
            raise RuntimeError(f"Gemini returned no candidates: {str(data)[:240]}")
        parts = candidates[0].get("content", {}).get("parts", [])
        texts = [p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought")]
        joined = "\n".join(t for t in texts if t).strip()
        if not joined:
            joined = "\n".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
        return joined
