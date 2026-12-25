from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Optional
import numpy as np

from core.schemas import BoundingBox, GlossaryEntry, RegionType, TranslationTone, TranslatorConfig


@dataclass
class DetectedRegion:
    box: BoundingBox
    mask: np.ndarray  # uint8 binary mask (0 or 255) matching cropped box dimensions
    confidence: float
    region_type: RegionType = "bubble"
    rotation: float = 0.0
    ocr_text: str = ""
    needs_crop_ocr: bool = True


@dataclass
class OCRResult:
    text: str
    confidence: float


@dataclass
class TranslationItem:
    id: str
    english: str
    region_type: RegionType = "bubble"


@dataclass
class TranslatedItem:
    id: str
    burmese: str
    notes: str = ""


class BaseDetector(ABC):
    @abstractmethod
    def detect(self, image_bgr: np.ndarray) -> list[DetectedRegion]:
        ...


class BaseOCR(ABC):
    @abstractmethod
    def recognize(self, crop_bgr: np.ndarray) -> OCRResult:
        ...


class BaseInpainter(ABC):
    @abstractmethod
    def inpaint_region(
        self,
        image_bgr: np.ndarray,
        box: BoundingBox,
        mask: Optional[np.ndarray] = None,
        mode: str = "auto",
    ) -> np.ndarray:
        ...


class BaseTranslator(ABC):
    @abstractmethod
    async def translate_batch(
        self,
        items: list[TranslationItem],
        config: TranslatorConfig,
        tone: TranslationTone = "colloquial",
        glossary: Optional[list[GlossaryEntry]] = None,
        context_summary: str = "",
    ) -> tuple[list[TranslatedItem], str]:
        ...

    @abstractmethod
    async def test_connection(self, config: TranslatorConfig) -> dict:
        ...
