from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Optional

from core.interfaces import BaseTranslator, TranslatedItem, TranslationItem
from core.languages import get_language_spec
from core.schemas import GlossaryEntry, TranslationTone, TranslatorConfig
from llm.base import (
    TRANSLATION_JSON_SCHEMA,
    build_manga_system_prompt,
    build_translation_user_prompt,
    clamp_effort,
    find_translation_quality_issues,
    parse_translation_response,
)
from llm.cli_runner import resolve_cli_binary, run_cli_isolated


class AgyCLITranslator(BaseTranslator):
    async def translate_batch(
        self,
        items: list[TranslationItem],
        config: TranslatorConfig,
        tone: TranslationTone = "colloquial",
        glossary: Optional[list[GlossaryEntry]] = None,
        context_summary: str = "",
        page_images: Optional[list[tuple[str, bytes]]] = None,
        cancel_event: Optional[asyncio.Event] = None,
    ) -> tuple[list[TranslatedItem], str]:
        if not items:
            return [], context_summary

        binary = resolve_cli_binary("agy", config.cliPath)
        if not binary:
            raise RuntimeError(
                "Antigravity CLI (`agy`) was not found on PATH. Install it or set a custom binary path in Settings."
            )

        scratch = Path(tempfile.mkdtemp(prefix="mb_agy_"))
        try:
            schema_file = scratch / "schema.json"
            schema_file.write_text(json.dumps(TRANSLATION_JSON_SCHEMA), encoding="utf-8")

            # Stage numbered manga page JPEGs in the isolated scratch workspace so `agy`
            # can visually read exact lettering inside #1, #2, #3... boxes and fix OCR typos!
            staged_image_names: list[str] = []
            if page_images:
                for img_name, jpg_bytes in page_images:
                    if jpg_bytes:
                        safe_name = Path(img_name).name
                        (scratch / safe_name).write_bytes(jpg_bytes)
                        staged_image_names.append(safe_name)

            src_spec = get_language_spec(config.sourceLanguage, default="en")
            tgt_spec = get_language_spec(config.targetLanguage, default="my")
            visual_note = ""
            if staged_image_names:
                files_str = ", ".join(staged_image_names)
                visual_note = (
                    f"VISUAL CONTEXT AVAILABLE: The numbered manga page image(s) ({files_str}) "
                    "are in your current working directory. Inspect them FIRST to visually verify "
                    f"the exact {src_spec.name} lettering inside every orange #1, #2, #3... box (fixing any "
                    f"OCR typos or missing spaces) and check speaker expressions/genders for accurate {tgt_spec.name} register/pronouns.\n\n"
                )

            full_prompt = (
                visual_note
                + build_manga_system_prompt(
                    tone=tone,
                    glossary=glossary,
                    keep_names_in_english=config.keepNamesInEnglish,
                    source_lang=src_spec.code,
                    target_lang=tgt_spec.code,
                )
                + "\n\n"
                + build_translation_user_prompt(
                    items,
                    context_summary=context_summary,
                    source_lang=src_spec.code,
                    target_lang=tgt_spec.code,
                )
            )

            # `agy -p` ignores piped stdin when a prompt argument is given.
            # On Windows `.cmd`/`.bat` shims, `cmd.exe` has an 8,191-char limit and interprets
            # newlines/metacharacters (`%`, `&`), so always stage into scratch/prompt.txt for shims.
            is_win_shim = os.name == "nt" and binary.lower().endswith((".cmd", ".bat"))
            if not is_win_shim and len(full_prompt) <= 22000:
                prompt_arg = full_prompt
            else:
                prompt_file = scratch / "prompt.txt"
                prompt_file.write_text(full_prompt, encoding="utf-8")
                prompt_arg = (
                    f"Read prompt.txt in the current directory and translate every listed "
                    f"{src_spec.name} manga region into natural {tgt_spec.name} JSON matching the schema."
                )

            args = [
                "-p",
                prompt_arg,
                "--output-format",
                "json",
                "--json-schema",
                str(schema_file),
                "--disable-slash-commands",
                "--print-timeout",
                "140s",
            ]
            model_slug = (config.model or "").strip()
            if model_slug:
                args.extend(["--model", model_slug])

            # Only pass --effort when the chosen model slug does not already encode an effort tier
            has_effort_suffix = bool(
                re.search(r"-(low|medium|high|xhigh|max|none)$", model_slug, re.IGNORECASE)
            )
            effort = (
                "none"
                if config.reasoningEffort == "off"
                else clamp_effort(config.reasoningEffort, ["low", "medium", "high", "xhigh", "max"])
            )
            if effort and not has_effort_suffix:
                args.extend(["--effort", effort])

            res = await run_cli_isolated(
                binary=binary,
                args=args,
                stdin_text=None,
                timeout_sec=150.0,
                cancel_event=cancel_event,
                scratch_dir=scratch,
            )

            if res.returncode != 0 and (
                "unknown" in res.stderr.lower()
                or "flag" in res.stderr.lower()
                or "effort" in res.stderr.lower()
            ):
                fallback_args = [
                    "-p",
                    prompt_arg,
                    "--output-format",
                    "json",
                    "--json-schema",
                    str(schema_file),
                    "--disable-slash-commands",
                ]
                if model_slug:
                    fallback_args.extend(["--model", model_slug])
                res = await run_cli_isolated(
                    binary=binary,
                    args=fallback_args,
                    stdin_text=None,
                    timeout_sec=150.0,
                    cancel_event=cancel_event,
                    scratch_dir=scratch,
                )

            if res.returncode != 0:
                err_msg = (res.stderr or res.stdout).strip()[:320]
                if "auth" in err_msg.lower() or "login" in err_msg.lower() or "sign in" in err_msg.lower():
                    raise RuntimeError(
                        f"Antigravity CLI (`agy`) is not signed in. Run `agy` in your terminal to authenticate first. ({err_msg})"
                    )
                raise RuntimeError(f"Antigravity CLI failed (code {res.returncode}): {err_msg}")

            translated, summary = parse_translation_response(
                res.stdout, [it.id for it in items], target_lang=tgt_spec.code
            )
            if not any(t.burmese.strip() for t in translated):
                raise RuntimeError(
                    f"Antigravity CLI returned empty translations (summary: {summary[:160]})."
                )

            # One clean auto-retry if a lightweight model leaked foreign scripts or truncated a note
            quality_issues = find_translation_quality_issues(
                items,
                translated,
                source_lang=src_spec.code,
                target_lang=tgt_spec.code,
            )
            if quality_issues and not (cancel_event and cancel_event.is_set()):
                bullet_list = "\n".join(f"- {rid}: {desc}" for rid, desc in quality_issues[:6])
                fix_prompt = (
                    full_prompt
                    + f"\n\nIMPORTANT CORRECTION: Rewrite cleanly in natural {tgt_spec.name} only "
                    "(no leaked foreign characters, never truncate long notes):\n"
                    + bullet_list
                )
                if not is_win_shim and len(fix_prompt) <= 22000:
                    fix_arg = fix_prompt
                else:
                    (scratch / "prompt.txt").write_text(fix_prompt, encoding="utf-8")
                    fix_arg = (
                        f"Read prompt.txt in the current directory and translate every listed "
                        f"{src_spec.name} manga region into natural {tgt_spec.name} JSON matching the schema."
                    )
                retry_args = [
                    "-p",
                    fix_arg,
                    "--output-format",
                    "json",
                    "--json-schema",
                    str(schema_file),
                    "--disable-slash-commands",
                    "--print-timeout",
                    "140s",
                ]
                if model_slug:
                    retry_args.extend(["--model", model_slug])
                res2 = await run_cli_isolated(
                    binary=binary,
                    args=retry_args,
                    stdin_text=None,
                    timeout_sec=150.0,
                    cancel_event=cancel_event,
                    scratch_dir=scratch,
                )
                if res2.returncode == 0:
                    try:
                        t2, s2 = parse_translation_response(
                            res2.stdout, [it.id for it in items], target_lang=tgt_spec.code
                        )
                        if any(t.burmese.strip() for t in t2):
                            return t2, s2 or summary
                    except Exception:
                        pass

            return translated, summary
        finally:
            shutil.rmtree(scratch, ignore_errors=True)

    async def test_connection(self, config: TranslatorConfig) -> dict:
        binary = resolve_cli_binary("agy", config.cliPath)
        if not binary:
            return {"ok": False, "message": "Antigravity CLI (`agy`) not found on PATH."}
        ver = await run_cli_isolated(binary=binary, args=["--version"], timeout_sec=15.0)
        if ver.returncode != 0:
            return {"ok": False, "message": f"Antigravity CLI error: {(ver.stderr or ver.stdout)[:160]}"}
        return {
            "ok": True,
            "message": f"Detected {ver.stdout.strip() or 'Antigravity CLI'} at {binary}",
            "binary": binary,
        }

    async def list_models(self, custom_path: str = "") -> list[str]:
        binary = resolve_cli_binary("agy", custom_path)
        if not binary:
            return []
        res = await run_cli_isolated(binary=binary, args=["models"], timeout_sec=20.0)
        if res.returncode != 0:
            return []
        models: list[str] = []
        for line in res.stdout.splitlines():
            clean = line.strip()
            if not clean or clean.startswith(("#", "-", "=")) or "available" in clean.lower():
                continue
            token = re.split(r"[\s|]+", clean)[0].strip("•*- ")
            if token and len(token) >= 3 and any(c.isalpha() for c in token):
                models.append(token)
        return list(dict.fromkeys(models))
