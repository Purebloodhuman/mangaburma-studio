from __future__ import annotations

import asyncio
import json
import shutil
import tempfile
from pathlib import Path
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


class CodexCLITranslator(BaseTranslator):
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

        binary = resolve_cli_binary("codex", config.cliPath)
        if not binary:
            raise RuntimeError(
                "Codex CLI (`codex`) was not found on PATH. Install it or set a custom binary path in Settings."
            )

        scratch = Path(tempfile.mkdtemp(prefix="mb_codex_"))
        try:
            schema_file = scratch / "schema.json"
            out_file = scratch / "last_message.json"
            schema_file.write_text(json.dumps(TRANSLATION_JSON_SCHEMA), encoding="utf-8")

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

            args = [
                "exec",
                "--skip-git-repo-check",
                "-s",
                "read-only",
                "--output-schema",
                str(schema_file),
                "-o",
                str(out_file),
            ]

            if config.model and config.model.strip():
                args.extend(["-m", config.model.strip()])

            effort = clamp_effort(config.reasoningEffort, ["low", "medium", "high", "xhigh"])
            if effort:
                args.extend(["-c", f'model_reasoning_effort="{effort}"'])

            args.append("-")

            res = await run_cli_isolated(
                binary=binary,
                args=args,
                stdin_text=full_prompt,
                timeout_sec=150.0,
                cancel_event=cancel_event,
                scratch_dir=scratch,
            )

            # Retry cleanly if an older Codex CLI version rejects --skip-git-repo-check or another flag
            err_lower = res.stderr.lower()
            if res.returncode != 0 and ("unexpected argument" in err_lower or "unrecognized" in err_lower):
                fallback_args = ["exec", "-s", "read-only"]
                if "--skip-git-repo-check" not in err_lower:
                    fallback_args.append("--skip-git-repo-check")
                fallback_args.extend(["--output-schema", str(schema_file), "-o", str(out_file)])
                if config.model and config.model.strip():
                    fallback_args.extend(["-m", config.model.strip()])
                if effort:
                    fallback_args.extend(["-c", f'model_reasoning_effort="{effort}"'])
                fallback_args.append("-")
                res = await run_cli_isolated(
                    binary=binary,
                    args=fallback_args,
                    stdin_text=full_prompt,
                    timeout_sec=150.0,
                    cancel_event=cancel_event,
                    scratch_dir=scratch,
                )

            if res.returncode != 0:
                err_msg = (res.stderr or res.stdout).strip()[:320]
                if "login" in err_msg.lower() or "auth" in err_msg.lower() or "unauthorized" in err_msg.lower():
                    raise RuntimeError(
                        f"Codex CLI is not signed in. Run `codex login` in your terminal first. ({err_msg})"
                    )
                raise RuntimeError(f"Codex CLI failed (code {res.returncode}): {err_msg}")

            raw = out_file.read_text(encoding="utf-8") if out_file.exists() else res.stdout
            if not raw.strip():
                raw = res.stdout
            return parse_translation_response(
                raw, [it.id for it in items], target_lang=config.targetLanguage
            )
        finally:
            shutil.rmtree(scratch, ignore_errors=True)

    async def test_connection(self, config: TranslatorConfig) -> dict:
        binary = resolve_cli_binary("codex", config.cliPath)
        if not binary:
            return {"ok": False, "message": "Codex CLI (`codex`) not found on PATH."}
        ver = await run_cli_isolated(binary=binary, args=["--version"], timeout_sec=15.0)
        if ver.returncode != 0:
            return {"ok": False, "message": f"Codex CLI error: {(ver.stderr or ver.stdout)[:160]}"}
        return {
            "ok": True,
            "message": f"Detected {ver.stdout.strip() or 'Codex CLI'} at {binary}",
            "binary": binary,
        }
