from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Optional

LanguageCode = Literal["en", "my", "ja", "zh-Hans", "zh-Hant"]


@dataclass(frozen=True)
class LanguageSpec:
    code: LanguageCode
    name: str
    native: str
    short: str
    iso639_1: str
    export_suffix: str
    default_font: str
    default_line_height: float
    ocr_mode: Literal["en", "ja", "zh", "vision"]
    vision_primary: bool = False


LANGUAGE_REGISTRY: dict[LanguageCode, LanguageSpec] = {
    "en": LanguageSpec(
        code="en",
        name="English",
        native="English",
        short="EN",
        iso639_1="en",
        export_suffix="EN",
        default_font="Space Grotesk",
        default_line_height=1.30,
        ocr_mode="en",
        vision_primary=False,
    ),
    "my": LanguageSpec(
        code="my",
        name="Burmese",
        native="မြန်မာ",
        short="MY",
        iso639_1="my",
        export_suffix="MM",
        default_font="Noto Sans Myanmar",
        default_line_height=1.50,
        ocr_mode="vision",
        vision_primary=True,
    ),
    "ja": LanguageSpec(
        code="ja",
        name="Japanese",
        native="日本語",
        short="JA",
        iso639_1="ja",
        export_suffix="JA",
        default_font="Yu Gothic UI",
        default_line_height=1.32,
        ocr_mode="ja",
        vision_primary=False,
    ),
    "zh-Hans": LanguageSpec(
        code="zh-Hans",
        name="Chinese (Simplified)",
        native="简体中文",
        short="ZH-S",
        iso639_1="zh",
        export_suffix="ZHS",
        default_font="Microsoft YaHei",
        default_line_height=1.32,
        ocr_mode="zh",
        vision_primary=False,
    ),
    "zh-Hant": LanguageSpec(
        code="zh-Hant",
        name="Chinese (Traditional)",
        native="繁體中文",
        short="ZH-T",
        iso639_1="zh-Hant",
        export_suffix="ZHT",
        default_font="Microsoft JhengHei",
        default_line_height=1.32,
        ocr_mode="zh",
        vision_primary=False,
    ),
}


def get_language_spec(code: Optional[str], default: LanguageCode = "en") -> LanguageSpec:
    if code and code in LANGUAGE_REGISTRY:
        return LANGUAGE_REGISTRY[code]  # type: ignore[index]
    return LANGUAGE_REGISTRY[default]
