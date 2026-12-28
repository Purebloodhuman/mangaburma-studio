from __future__ import annotations

import asyncio
import json
from typing import Optional

from core.interfaces import BaseTranslator, TranslatedItem, TranslationItem
from core.schemas import GlossaryEntry, TranslationTone, TranslatorConfig
from llm.base import (
    TRANSLATION_JSON_SCHEMA,
    build_manga_system_prompt,
    build_translation_user_prompt,
    clamp_effort,
    parse_translation_response,
)
from llm.cli_runner import resolve_cli_binary, run_cli_isolated


class ClaudeCLITranslator(BaseTranslator):
    async def translate_batch(
        self,
        items: list[TranslationItem],
        config: TranslatorConfig,
        tone: TranslationTone = "colloquial",
        glossary: Optional[list[GlossaryEntry]] = None,
        context_summary: str = "",
        cancel_event: Optional[asyncio.Event] = None,
    ) -> tuple[list[TranslatedItem], str]:
        if not items:
            return [], context_summary

        binary = resolve_cli_binary("claude", config.cliPath)
        if not binary:
            raise RuntimeError(
                "Claude Code CLI (`claude`) was not found on PATH. Install it or set a custom binary path in Settings."
            )

        full_prompt = (
            build_manga_system_prompt(
                tone=tone,
                glossary=glossary,
                keep_names_in_english=config.keepNamesInEnglish,
                source_lang=config.sourceLanguage,
                target_lang=config.targetLanguage,
            )
            + "\n\n"
            + build_translation_user_prompt(
                items,
                context_summary=context_summary,
                source_lang=config.sourceLanguage,
                target_lang=config.targetLanguage,
            )
        )

        schema_str = json.dumps(TRANSLATION_JSON_SCHEMA, separators=(",", ":"))
        args = [
            "-p",
            "--bare",
            "--permission-mode",
            "dontAsk",
            "--max-turns",
            "1",
            "--output-format",
            "json",
            "--json-schema",
            schema_str,
        ]
        if config.model and config.model.strip():
            args.extend(["--model", config.model.strip()])

        effort = clamp_effort(config.reasoningEffort, ["low", "medium", "high", "xhigh", "max"])
        if effort:
            args.extend(["--effort", effort])

        res = await run_cli_isolated(
            binary=binary,
            args=args,
            stdin_text=full_prompt,
            timeout_sec=150.0,
            cancel_event=cancel_event,
        )

        # Retry without newer flags (--bare / --effort / --json-schema) if older Claude Code version rejects them
        if res.returncode != 0 and ("unknown option" in res.stderr.lower() or "unrecognized" in res.stderr.lower()):
            fallback_args = ["-p", "--max-turns", "1", "--output-format", "json"]
            if config.model and config.model.strip():
                fallback_args.extend(["--model", config.model.strip()])
            res = await run_cli_isolated(
                binary=binary,
                args=fallback_args,
                stdin_text=full_prompt,
                timeout_sec=150.0,
                cancel_event=cancel_event,
            )

        if res.returncode != 0:
            err_msg = (res.stderr or res.stdout).strip()[:320]
            if "login" in err_msg.lower() or "auth" in err_msg.lower():
                raise RuntimeError(
                    f"Claude Code CLI is not signed in. Run `claude` in your terminal to log in first. ({err_msg})"
                )
            raise RuntimeError(f"Claude Code CLI failed (code {res.returncode}): {err_msg}")

        return parse_translation_response(
            res.stdout, [it.id for it in items], target_lang=config.targetLanguage
        )

    async def test_connection(self, config: TranslatorConfig) -> dict:
        binary = resolve_cli_binary("claude", config.cliPath)
        if not binary:
            return {"ok": False, "message": "Claude Code CLI (`claude`) not found on PATH."}
        ver = await run_cli_isolated(binary=binary, args=["--version"], timeout_sec=15.0)
        if ver.returncode != 0:
            return {"ok": False, "message": f"Claude CLI error: {(ver.stderr or ver.stdout)[:160]}"}
        return {
            "ok": True,
            "message": f"Detected {ver.stdout.strip() or 'Claude Code CLI'} at {binary}",
            "binary": binary,
        }
