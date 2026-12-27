from __future__ import annotations

import json
import re
import unicodedata
from typing import Any, Optional

from core.interfaces import TranslatedItem, TranslationItem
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
                    "burmese": {"type": "string"},
                },
                "required": ["id", "burmese"],
                "additionalProperties": False,
            },
        },
        "summary": {"type": "string"},
    },
    "required": ["translations", "summary"],
    "additionalProperties": False,
}


# Non-Myanmar / non-Latin scripts that lightweight LLMs occasionally leak into Burmese
FOREIGN_SCRIPT_RE = re.compile(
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
)


def find_foreign_script_leaks(text: str) -> list[str]:
    """Return any leaked non-Myanmar/non-Latin characters (Thai, Lao, Ethiopic, Georgian, CJK, etc.)."""
    if not text:
        return []
    return list(dict.fromkeys(FOREIGN_SCRIPT_RE.findall(text)))


def find_translation_quality_issues(
    items: list[TranslationItem],
    translated: list[TranslatedItem],
) -> list[tuple[str, str]]:
    """
    Detect automatic retry-worthy translation glitches:
      1. Foreign script leaks (e.g., Thai/Lao/Ethiopic/Georgian/Kanji mixed into Burmese)
      2. Lazy truncation of long multi-clause English lines / Translator Notes (`TN:...`)
    """
    by_id = {t.id: t.burmese for t in translated}
    issues: list[tuple[str, str]] = []
    for it in items:
        bur = (by_id.get(it.id) or "").strip()
        if not bur:
            continue
        leaks = find_foreign_script_leaks(bur)
        if leaks:
            issues.append(
                (it.id, f"leaked foreign characters {''.join(leaks)!r} inside {bur!r}")
            )
            continue
        eng = it.english.strip()
        # Catch lazy summarization/truncation of long Translator Notes or long speech bubbles
        if len(eng) >= 75 and len(bur) < 38 and (bur.endswith("...") or bur.endswith("…")):
            issues.append(
                (it.id, f"truncated long English text ({len(eng)} chars) into short stub {bur!r}")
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


def build_manga_system_prompt(
    tone: TranslationTone = "colloquial",
    glossary: Optional[list[GlossaryEntry]] = None,
    keep_names_in_english: bool = False,
) -> str:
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

    glossary_block = ""
    if glossary:
        rows = [
            f"- {g.source} => {g.target}" + (f" ({g.note})" if g.note else "")
            for g in glossary
            if g.source.strip() and g.target.strip()
        ]
        if rows:
            glossary_block = "\nMandatory Glossary (always follow these exact terms/names):\n" + "\n".join(rows) + "\n"

    names_rule = (
        "5. KEEP PROPER NAMES IN ENGLISH + PURE MYANMAR UNICODE FOR DIALOGUE: "
        "Keep ALL character names, surnames, place names, and organization/game names in their original English/Romanized spelling "
        "(e.g., 'Conan', 'Akai-san', 'Yamato', 'Uehara', 'Akiyama', 'Kawanakajima', 'FBI' -> e.g., 'Yamato က အဲဒီလို ပြောခဲ့တာလား?', 'Conan-kun ဘယ်သွားမလို့လဲ?'). "
        "Do NOT transliterate character or place names into Burmese script (unless explicitly overridden in the Mandatory Glossary below). "
        "Translate ALL non-name English dialogue, verbs, particles, and grammar naturally into pure Myanmar Unicode (U+1000–U+109F). "
        "STRICTLY FORBIDDEN: NEVER output Zawgyi, NEVER leak ANY Chinese/Japanese Kanji or Kana, Thai, Lao, Ethiopic/Amharic, Georgian, Cyrillic, or Korean characters.\n"
        if keep_names_in_english
        else "5. STRICT PURE MYANMAR UNICODE ONLY: Output ONLY standard Myanmar Unicode (U+1000–U+109F) plus standard punctuation/digits. "
        "STRICTLY FORBIDDEN: NEVER output Zawgyi, NEVER leak ANY Chinese/Japanese Kanji or Kana (e.g., 吊, 無理, コ), Thai (ร, ึ, ฮ), Lao, Ethiopic/Amharic, Georgian, Cyrillic, or Korean characters — "
        "transliterate every Japanese/Western name cleanly in pure Myanmar script (e.g., မစ်ဆုဟိကို, အန်ဒရီ ကာမယ်). Only keep universal acronyms (FBI, CIA, AI) or page labels in Latin when appropriate.\n"
    )

    return (
        "You are an expert English-to-Burmese manga translator localizing fictional comic dialogue.\n"
        "Core Translation Rules:\n"
        "1. CONTEXT FIRST — READ ALL REGIONS BEFORE TRANSLATING: Adjacent bubbles on a page often form ONE continuous thought, reaction, or split sentence across panels (e.g., 'This man...' -> 'Don't tell me...' -> 'He's the one from that time!!!'). Translate every line based on the full dramatic situation, speaker emotion, and surrounding bubbles—NEVER translate isolated words literally.\n"
        "2. LOCALIZE ENGLISH MANGA IDIOMS BY MEANING: Convert idiomatic expressions into natural Burmese equivalents matching the scene's emotion (for example, 'Don't tell me...' in shock/realization means 'မဟုတ်မှလွဲရော...' or 'မဖြစ်နိုင်တာ...', NEVER literal 'မပြောနဲ့တော့။'; 'No way!' -> 'မဖြစ်နိုင်ဘူး!'; 'Wait a second...' -> 'နေဦး...').\n"
        "3. USE NUMBERED PAGE IMAGE & VISUAL CONTEXT: If a manga page image is attached or provided in the working directory, orange boxes labeled #1, #2, #3... match each region's `boxNumber` below. ALWAYS visually read the text inside #N on the page image to fix OCR typos, missing words, or split letters, and use characters' expressions/ages/relationships to pick authentic Burmese pronouns (ငါ/မင်း/နင်/ကျွန်တော်/ခင်ဗျား/သူ/ရှင်) and emotional particles (လား/လေ/ကွာ/နော်/ပဲ/ဟာ).\n"
        "4. TRANSLATE COMPLETELY — NEVER TRUNCATE: Translate every full sentence, including long Translator Notes (TN: ...), completely into natural Burmese. NEVER abbreviate or cut off an explanation mid-sentence with '...'.\n"
        f"{names_rule}"
        f"6. REGISTER & STYLE: {tone_guidance}\n"
        "7. CONCISENESS FOR BUBBLES: Keep dialogue punchy and natural so it fits cleanly inside manga speech bubbles (while still translating the full meaning without dropping clauses).\n"
        "8. CONSISTENT CHAPTER PRONOUNS & STRICT JSON OUTPUT: Follow any prior Rolling Chapter Context so character pronouns (ငါ/မင်း/နင်/ကျွန်တော်/ခင်ဗျား/ရှင်) and politeness stay consistent across pages. Output ONLY valid JSON matching the required schema: {\"translations\": [{\"id\": \"...\", \"burmese\": \"...\"}], \"summary\": \"1-2 concise sentences noting who spoke, key plot clues, and Burmese pronoun/politeness register used for the next page\"}. Every input region id MUST appear exactly once."
        f"{glossary_block}"
    )


def build_translation_user_prompt(
    items: list[TranslationItem],
    context_summary: str = "",
) -> str:
    payload: dict[str, Any] = {
        "scene_and_surrounding_context": context_summary.strip() or "(Start of chapter)",
        "regions_to_translate_in_reading_order": [
            {
                "boxNumber": idx,
                "id": it.id,
                "type": it.region_type,
                "english": it.english,
            }
            for idx, it in enumerate(items, start=1)
        ],
    }
    return (
        "First read the entire scene_and_surrounding_context, visually check the numbered boxes (#1, #2, ...) "
        "in the attached manga page image (if provided) to correct any OCR errors, and read ALL regions together "
        "for full dramatic continuity. Then translate every region completely into pure Myanmar Unicode Burmese "
        "(zero foreign/CJK/Thai/Georgian/Ethiopic characters) and return JSON only.\n\n"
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
        burmese = normalize_myanmar_unicode(str(entry.get("burmese") or ""))
        if rid:
            by_id[rid] = burmese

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
