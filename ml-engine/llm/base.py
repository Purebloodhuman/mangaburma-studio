from __future__ import annotations

import json
import re
import unicodedata
from typing import Any, Optional

from core.interfaces import TranslatedItem, TranslationItem
from core.languages import get_language_spec
from core.schemas import GlossaryEntry, ReasoningEffort, TranslationTone


TRANSLATION_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "translations": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "translated": {"type": "string"},
                },
                "required": ["id", "translated"],
                "additionalProperties": False,
            },
        },
        "summary": {"type": "string"},
    },
    "required": ["translations", "summary"],
    "additionalProperties": False,
}


# Per-target-language forbidden script regexes to catch accidental LLM script leaks
_FOREIGN_SCRIPT_BY_TARGET: dict[str, re.Pattern[str]] = {
    "my": re.compile(
        r"[\u0400-\u052f"  # Cyrillic
        r"\u0600-\u06ff"   # Arabic
        r"\u0900-\u097f"   # Devanagari
        r"\u0e00-\u0e7f"   # Thai
        r"\u0e80-\u0eff"   # Lao
        r"\u10a0-\u10ff"   # Georgian
        r"\u1200-\u137f"   # Ethiopic / Amharic
        r"\u1780-\u17ff"   # Khmer
        r"\u3040-\u30ff"   # Japanese Hiragana & Katakana
        r"\u3400-\u4dbf"   # CJK Extension A
        r"\u4e00-\u9fff"   # CJK Unified Ideographs (Kanji/Hanzi)
        r"\uac00-\ud7af]"  # Korean Hangul
    ),
    "en": re.compile(
        r"[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff"
        r"\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff"
        r"\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]"
    ),
    "ja": re.compile(
        r"[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff"
        r"\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff\uac00-\ud7af]"
    ),
    "zh-Hans": re.compile(
        r"[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff"
        r"\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff"
        r"\u3040-\u30ff\uac00-\ud7af]"
    ),
    "zh-Hant": re.compile(
        r"[\u0400-\u052f\u0600-\u06ff\u0900-\u097f\u0e00-\u0e7f\u0e80-\u0eff"
        r"\u1000-\u109f\u10a0-\u10ff\u1200-\u137f\u1780-\u17ff"
        r"\u3040-\u30ff\uac00-\ud7af]"
    ),
}
FOREIGN_SCRIPT_RE = _FOREIGN_SCRIPT_BY_TARGET["my"]


def find_foreign_script_leaks(text: str, target_lang: str = "my") -> list[str]:
    """Return any leaked characters outside the target language's valid script."""
    if not text:
        return []
    pat = _FOREIGN_SCRIPT_BY_TARGET.get(target_lang, _FOREIGN_SCRIPT_BY_TARGET["my"])
    return list(dict.fromkeys(pat.findall(text)))


def find_translation_quality_issues(
    items: list[TranslationItem],
    translated: list[TranslatedItem],
    source_lang: str = "en",
    target_lang: str = "my",
) -> list[tuple[str, str]]:
    """
    Detect automatic retry-worthy translation glitches:
      1. Foreign script leaks incompatible with the target language
      2. Lazy truncation of long multi-clause lines / Translator Notes
    """
    by_id = {t.id: t.burmese for t in translated}
    issues: list[tuple[str, str]] = []
    min_stub_len = 38 if target_lang in ("en", "my") else 12
    for it in items:
        out = (by_id.get(it.id) or "").strip()
        if not out:
            continue
        leaks = find_foreign_script_leaks(out, target_lang=target_lang)
        if leaks:
            issues.append(
                (it.id, f"leaked foreign characters {''.join(leaks)!r} inside {out!r}")
            )
            continue
        src = it.english.strip()
        if len(src) >= 75 and len(out) < min_stub_len and (out.endswith("...") or out.endswith("…")):
            issues.append(
                (
                    it.id,
                    f"truncated long {get_language_spec(source_lang).name} text ({len(src)} chars) into short stub {out!r}",
                )
            )
    return issues


def normalize_myanmar_unicode(text: str) -> str:
    """Normalize Burmese text into clean standard Myanmar Unicode (NFC)."""
    if not text:
        return ""
    cleaned = unicodedata.normalize("NFC", text)
    # Remove stray zero-width spaces / control chars except newlines
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\u200b\ufeff]", "", cleaned)
    # Collapse horizontal whitespace per line while preserving deliberate line breaks
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in cleaned.splitlines()]
    return "\n".join(ln for ln in lines if ln).strip()


def normalize_translated_text(text: str, target_lang: str = "my") -> str:
    """Normalize translated dialogue cleanly according to the target language."""
    if not text:
        return ""
    if target_lang == "my":
        return normalize_myanmar_unicode(text)
    cleaned = unicodedata.normalize("NFC", text)
    cleaned = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\u200b\ufeff]", "", cleaned)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in cleaned.splitlines()]
    return "\n".join(ln for ln in lines if ln).strip()


def _target_style_rules(
    source_name: str,
    target_lang: str,
    tone: TranslationTone,
    keep_names_in_english: bool,
) -> tuple[str, str, str, str]:
    """Return (tone_guidance, script_and_names_rule, pronoun_hint, idiom_hint) for target_lang."""
    if target_lang == "my":
        tone_guidance = {
            "colloquial": (
                "Use natural, vivid spoken Burmese (စကားပြော) for speech bubbles "
                "(e.g., တယ်/ဘူး/လား/ကွာ/ဟေ့ and natural character pronouns like ငါ/မင်း/နင်/ကျွန်တော်/ခင်ဗျား based on speaker relationship). "
                "Use crisp literary/narrative Burmese (စာအရေးအသား — သည်/ခဲ့သည်) ONLY for narration boxes."
            ),
            "formal": (
                "Use polite, clean Burmese suitable for historical, dramatic, or formal manga dialogue, "
                "keeping narration boxes crisp and literary."
            ),
            "action": (
                "Use punchy, energetic, short spoken Burmese suited for battle/shonen action manga "
                "with strong emotional impact and concise exclamations."
            ),
        }.get(tone, "Use natural spoken Burmese for dialogue and crisp literary Burmese for narration.")
        names_rule = (
            "5. KEEP PROPER NAMES IN ENGLISH + PURE MYANMAR UNICODE FOR DIALOGUE: "
            "Keep ALL character names, surnames, place names, and organization/game names in their original English/Romanized spelling "
            "(e.g., 'Conan', 'Akai-san', 'Yamato', 'FBI' -> e.g., 'Yamato က အဲဒီလို ပြောခဲ့တာလား?'). "
            "Do NOT transliterate character or place names into Burmese script (unless overridden in the Mandatory Glossary). "
            "Translate ALL non-name dialogue naturally into pure Myanmar Unicode (U+1000–U+109F). "
            "STRICTLY FORBIDDEN: NEVER output Zawgyi, CJK/Kanji/Kana, Thai, Lao, Ethiopic, Georgian, Cyrillic, or Korean.\n"
            if keep_names_in_english
            else "5. STRICT PURE MYANMAR UNICODE ONLY: Output ONLY standard Myanmar Unicode (U+1000–U+109F) plus standard punctuation/digits. "
            "STRICTLY FORBIDDEN: NEVER output Zawgyi, CJK/Kanji/Kana, Thai, Lao, Ethiopic, Georgian, Cyrillic, or Korean — "
            "transliterate names cleanly into pure Myanmar script (keep only universal acronyms like FBI/CIA/AI in Latin when appropriate).\n"
        )
        pronoun_hint = "Burmese pronouns (ငါ/မင်း/နင်/ကျွန်တော်/ခင်ဗျား/ရှင်) and emotional particles (လား/လေ/ကွာ/နော်/ပဲ)"
        idiom_hint = "e.g., 'Don't tell me...' in shock means 'မဟုတ်မှလွဲရော...' or 'မဖြစ်နိုင်တာ...'; 'No way!' -> 'မဖြစ်နိုင်ဘူး!'"
        return tone_guidance, names_rule, pronoun_hint, idiom_hint

    if target_lang == "en":
        tone_guidance = {
            "colloquial": "Use natural, punchy spoken English comic dialogue with natural contractions (don't, can't, I'm, gonna) matching each character's personality.",
            "formal": "Use polished, articulate English suited for dramatic, historical, or formal dialogue.",
            "action": "Use short, high-impact, energetic English exclamations suited for battle/shonen panels.",
        }.get(tone, "Use natural comic-book English dialogue.")
        names_rule = (
            "5. PURE NATURAL ENGLISH ONLY: Output ONLY standard English/Latin script and punctuation. "
            "Keep authentic romanized character/place names (and honorifics like -san/-kun only when natural). "
            "STRICTLY FORBIDDEN: NEVER leak Myanmar, Japanese, Chinese, Korean, Thai, or Cyrillic characters.\n"
        )
        pronoun_hint = "natural English voice, tone, and register matching each character's age and relationship"
        idiom_hint = "localize source idioms naturally instead of stiff word-for-word translation"
        return tone_guidance, names_rule, pronoun_hint, idiom_hint

    if target_lang == "ja":
        tone_guidance = {
            "colloquial": "Use authentic, vivid manga spoken Japanese with character-appropriate pronouns (俺/僕/私/あたし/お前/君/あなた) and sentence-ending particles (よ/ね/ぞ/ぜ/わ/な/か).",
            "formal": "Use natural polite/formal Japanese (です・ます / 敬語) fitting the speaker's status, keeping narration crisp.",
            "action": "Use sharp, terse, high-energy Japanese comic dialogue with dramatic punctuation.",
        }.get(tone, "Use natural spoken Japanese manga dialogue.")
        names_rule = (
            "5. KEEP PROPER NAMES IN ENGLISH/ROMANIZED + NATURAL JAPANESE DIALOGUE: "
            "Keep Western/English proper names in their original spelling where appropriate, and write all dialogue in natural Japanese (Kanji, Hiragana, Katakana). "
            "STRICTLY FORBIDDEN: NEVER leak Myanmar, Korean Hangul, Thai, or Cyrillic characters.\n"
            if keep_names_in_english
            else "5. NATURAL JAPANESE ONLY: Output standard Japanese (Kanji, Hiragana, Katakana) and Japanese punctuation (。、！？…). "
            "Transliterate foreign names naturally in Katakana (unless overridden in the Mandatory Glossary). "
            "STRICTLY FORBIDDEN: NEVER leak Myanmar, Korean Hangul, Thai, or Cyrillic characters.\n"
        )
        pronoun_hint = "Japanese first/second-person pronouns (俺/僕/私/お前/君) and politeness level (タメ口 vs 敬語)"
        idiom_hint = f"localize {source_name} idioms into natural Japanese speech patterns"
        return tone_guidance, names_rule, pronoun_hint, idiom_hint

    if target_lang == "zh-Hans":
        tone_guidance = {
            "colloquial": "Use natural, expressive Simplified Chinese (简体中文) manga dialogue with lively particles (吧/呢/啊/嘛/呀) matching speaker personality.",
            "formal": "Use refined, polished Simplified Chinese suited for dramatic, historical, or formal dialogue.",
            "action": "Use short, punchy Simplified Chinese exclamations suited for action/battle scenes.",
        }.get(tone, "Use natural Simplified Chinese manga dialogue.")
        names_rule = (
            "5. KEEP PROPER NAMES ORIGINAL + SIMPLIFIED CHINESE (简体中文) FOR DIALOGUE: "
            "Keep English/Romanized proper names as written when requested, and write ALL dialogue strictly in Simplified Chinese characters. "
            "STRICTLY FORBIDDEN: NEVER output Japanese Kana (Hiragana/Katakana), Myanmar, Korean, Thai, or Traditional-only character forms.\n"
            if keep_names_in_english
            else "5. STRICT SIMPLIFIED CHINESE (简体中文) ONLY: Write ALL dialogue and transliterated names in standard Simplified Chinese characters with Chinese punctuation (。，！？…). "
            "STRICTLY FORBIDDEN: NEVER output Traditional-only forms, Japanese Kana, Myanmar, Korean, or Thai characters.\n"
        )
        pronoun_hint = "Chinese pronouns/address terms (你/您/我/咱们) and speaker tone"
        idiom_hint = f"localize {source_name} idioms naturally into vivid Simplified Chinese"
        return tone_guidance, names_rule, pronoun_hint, idiom_hint

    # zh-Hant
    tone_guidance = {
        "colloquial": "Use natural, expressive Traditional Chinese (繁體中文) manga dialogue with lively particles (吧/呢/啊/嘛/呀) matching speaker personality.",
        "formal": "Use refined, polished Traditional Chinese suited for dramatic, historical, or formal dialogue.",
        "action": "Use short, punchy Traditional Chinese exclamations suited for action/battle scenes.",
    }.get(tone, "Use natural Traditional Chinese manga dialogue.")
    names_rule = (
        "5. KEEP PROPER NAMES ORIGINAL + TRADITIONAL CHINESE (繁體中文) FOR DIALOGUE: "
        "Keep English/Romanized proper names as written when requested, and write ALL dialogue strictly in Traditional Chinese characters. "
        "STRICTLY FORBIDDEN: NEVER output Japanese Kana (Hiragana/Katakana), Myanmar, Korean, Thai, or Simplified-only character forms.\n"
        if keep_names_in_english
        else "5. STRICT TRADITIONAL CHINESE (繁體中文) ONLY: Write ALL dialogue and transliterated names in standard Traditional Chinese characters with Chinese punctuation (。，！？…). "
        "STRICTLY FORBIDDEN: NEVER output Simplified-only forms, Japanese Kana, Myanmar, Korean, or Thai characters.\n"
    )
    pronoun_hint = "Chinese pronouns/address terms (你/您/我/咱們) and speaker tone"
    idiom_hint = f"localize {source_name} idioms naturally into vivid Traditional Chinese"
    return tone_guidance, names_rule, pronoun_hint, idiom_hint


def build_manga_system_prompt(
    tone: TranslationTone = "colloquial",
    glossary: Optional[list[GlossaryEntry]] = None,
    keep_names_in_english: bool = False,
    source_lang: str = "en",
    target_lang: str = "my",
) -> str:
    src_spec = get_language_spec(source_lang, default="en")
    tgt_spec = get_language_spec(target_lang, default="my")
    tone_guidance, names_rule, pronoun_hint, idiom_hint = _target_style_rules(
        src_spec.name, tgt_spec.code, tone, keep_names_in_english
    )

    glossary_block = ""
    if glossary:
        rows = [
            f"- {g.source} => {g.target}" + (f" ({g.note})" if g.note else "")
            for g in glossary
            if g.source.strip() and g.target.strip()
        ]
        if rows:
            glossary_block = "\nMandatory Glossary (always follow these exact terms/names):\n" + "\n".join(rows) + "\n"

    return (
        f"You are an expert {src_spec.name}-to-{tgt_spec.name} manga translator localizing fictional comic dialogue.\n"
        "Core Translation Rules:\n"
        "1. CONTEXT FIRST — READ ALL REGIONS BEFORE TRANSLATING: Adjacent bubbles on a page often form ONE continuous thought, reaction, or split sentence across panels. Translate every line based on the full dramatic situation, speaker emotion, and surrounding bubbles—NEVER translate isolated words literally.\n"
        f"2. LOCALIZE IDIOMS BY MEANING: Convert idiomatic {src_spec.name} expressions into natural {tgt_spec.name} equivalents matching the scene's emotion ({idiom_hint}).\n"
        f"3. USE NUMBERED PAGE IMAGE & VISUAL CONTEXT: If a manga page image is attached or provided in the working directory, orange boxes labeled #1, #2, #3... match each region's `boxNumber` below. ALWAYS visually read the text inside #N on the page image to fix OCR typos, missing words, or unreadable text (especially for Burmese/Japanese/vertical bubbles), and use characters' expressions/ages/relationships to pick {pronoun_hint}.\n"
        f"4. TRANSLATE COMPLETELY — NEVER TRUNCATE: Translate every full sentence, including long Translator Notes, completely into natural {tgt_spec.name}. NEVER abbreviate or cut off an explanation mid-sentence with '...'.\n"
        f"{names_rule}"
        f"6. REGISTER & STYLE: {tone_guidance}\n"
        "7. CONCISENESS FOR BUBBLES: Keep dialogue punchy and natural so it fits cleanly inside manga speech bubbles (while still translating the full meaning without dropping clauses).\n"
        f"8. CONSISTENT CHAPTER VOICE & STRICT JSON OUTPUT: Follow any prior Rolling Chapter Context so {pronoun_hint} stay consistent across pages. Output ONLY valid JSON matching the required schema: {{\"translations\": [{{\"id\": \"...\", \"translated\": \"...\"}}], \"summary\": \"1-2 concise sentences noting who spoke, key plot clues, and register/pronouns used for the next page\"}}. Every input region id MUST appear exactly once."
        f"{glossary_block}"
    )


def build_translation_user_prompt(
    items: list[TranslationItem],
    context_summary: str = "",
    source_lang: str = "en",
    target_lang: str = "my",
) -> str:
    src_spec = get_language_spec(source_lang, default="en")
    tgt_spec = get_language_spec(target_lang, default="my")
    payload: dict[str, Any] = {
        "source_language": src_spec.name,
        "target_language": tgt_spec.name,
        "scene_and_surrounding_context": context_summary.strip() or "(Start of chapter)",
        "regions_to_translate_in_reading_order": [
            {
                "boxNumber": idx,
                "id": it.id,
                "type": it.region_type,
                "source": it.english,
            }
            for idx, it in enumerate(items, start=1)
        ],
    }
    return (
        f"First read the entire scene_and_surrounding_context, visually check the numbered boxes (#1, #2, ...) "
        f"in the attached manga page image (if provided) to read or correct the {src_spec.name} text, and read ALL regions together "
        f"for full dramatic continuity. Then translate every region completely into natural {tgt_spec.name} "
        f"({tgt_spec.native}) and return JSON only using the field name \"translated\".\n\n"
        + json.dumps(payload, ensure_ascii=False, indent=2)
    )


def _extract_json_object(raw: str) -> Any:
    text = raw.strip()
    if not text:
        raise ValueError("Empty response from translator")

    # Direct parse
    try:
        return json.loads(text)
    except Exception:
        pass

    # Markdown code fence
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if fenced:
        try:
            return json.loads(fenced.group(1).strip())
        except Exception:
            pass

    # JSONL lines (e.g., CLI stream output): try last valid JSON line with translations/result
    for line in reversed([ln.strip() for ln in text.splitlines() if ln.strip()]):
        if line.startswith("{") and line.endswith("}"):
            try:
                parsed = json.loads(line)
                if isinstance(parsed, dict) and (
                    "translations" in parsed
                    or "structured_output" in parsed
                    or "result" in parsed
                ):
                    return parsed
            except Exception:
                continue

    # Outermost braces fallback
    first = text.find("{")
    last = text.rfind("}")
    if first != -1 and last > first:
        return json.loads(text[first : last + 1])

    raise ValueError(f"Could not parse JSON from model output: {text[:240]}")


def _unwrap_envelope(data: Any) -> dict[str, Any]:
    """Unwrap CLI JSON envelopes like claude's `.structured_output` or `.result`."""
    if isinstance(data, dict):
        if "translations" in data:
            return data
        for key in ("structured_output", "output", "response", "result", "content", "message"):
            if key in data and data[key] is not None:
                val = data[key]
                if isinstance(val, dict):
                    inner = _unwrap_envelope(val)
                    if "translations" in inner:
                        return inner
                elif isinstance(val, str) and val.strip():
                    try:
                        parsed = _extract_json_object(val)
                        inner = _unwrap_envelope(parsed)
                        if "translations" in inner:
                            return inner
                    except Exception:
                        continue
    return data if isinstance(data, dict) else {}


def parse_translation_response(
    raw_text: str,
    expected_ids: list[str],
    target_lang: str = "my",
) -> tuple[list[TranslatedItem], str]:
    parsed = _extract_json_object(raw_text)
    obj = _unwrap_envelope(parsed)

    raw_list = obj.get("translations")
    if not isinstance(raw_list, list):
        raise ValueError(f"Missing 'translations' list in JSON output: {str(obj)[:240]}")

    by_id: dict[str, str] = {}
    for entry in raw_list:
        if not isinstance(entry, dict):
            continue
        rid = str(entry.get("id") or "").strip()
        raw_val = entry.get("translated")
        if raw_val is None or not str(raw_val).strip():
            raw_val = entry.get("burmese")
        if raw_val is None or not str(raw_val).strip():
            raw_val = entry.get("text")
        normalized = normalize_translated_text(str(raw_val or ""), target_lang=target_lang)
        if rid:
            by_id[rid] = normalized

    items = [
        TranslatedItem(id=rid, burmese=by_id.get(rid, ""))
        for rid in expected_ids
    ]
    summary = str(obj.get("summary") or "").strip()
    return items, summary


def clamp_effort(effort: ReasoningEffort, supported: list[str]) -> Optional[str]:
    """Map unified UI reasoning effort tier onto the nearest provider-supported value."""
    if effort == "default":
        return None
    if effort in supported:
        return effort
    fallback_order: dict[str, list[str]] = {
        "off": ["off", "minimal", "low"],
        "low": ["low", "minimal", "medium"],
        "medium": ["medium", "low", "high"],
        "high": ["high", "medium", "xhigh", "max"],
        "xhigh": ["xhigh", "max", "high"],
        "max": ["max", "xhigh", "high"],
    }
    for candidate in fallback_order.get(effort, []):
        if candidate in supported:
            return candidate
    return None
