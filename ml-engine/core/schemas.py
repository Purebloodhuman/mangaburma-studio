from __future__ import annotations

from typing import Literal, Optional
from pydantic import BaseModel, Field

from core.languages import LanguageCode  # noqa: F401


ReadingDirection = Literal["rtl", "ltr"]
TranslationTone = Literal["colloquial", "formal", "action"]
PageStatus = Literal["pending", "processing", "review", "done", "error"]
RegionType = Literal["bubble", "narration", "floating", "manual"]
AutoFitMode = Literal["compact", "balanced", "large", "max"]
DetectionScope = Literal["bubbles_only", "bubbles_and_margins", "all_including_sfx"]
ReasoningEffort = Literal["default", "off", "low", "medium", "high", "xhigh", "max"]
VisionFallbackMode = Literal["off", "auto", "always"]
PageContextMode = Literal["auto", "always", "off"]
ProviderId = Literal[
    "gemini",
    "openai",
    "claude",
    "openrouter",
    "custom",
    "cli_codex",
    "cli_claude",
    "cli_agy",
]


class BoundingBox(BaseModel):
    x: float
    y: float
    w: float
    h: float


class TextStyle(BaseModel):
    fontFamily: str = "Noto Sans Myanmar"
    fontSize: int = 18
    autoFit: bool = True
    fitMode: AutoFitMode = "balanced"
    lineHeight: float = 1.45
    align: Literal["left", "center", "right"] = "center"
    color: str = "#111111"
    strokeColor: str = "#FFFFFF"
    strokeWidth: float = 0.0
    bold: bool = False
    italic: bool = False
    padding: int = 8
    rotation: float = 0.0
    bgOverride: Optional[str] = None


class TextRegion(BaseModel):
    id: str
    order: int
    box: BoundingBox
    cleanedBox: Optional[BoundingBox] = None
    englishText: str = ""
    burmeseText: str = ""
    ocrConfidence: float = 1.0
    regionType: RegionType = "bubble"
    style: TextStyle = Field(default_factory=TextStyle)
    maskFile: Optional[str] = None
    deleted: bool = False
    needsVisionFallback: bool = False


class PageRecord(BaseModel):
    id: str
    index: int
    filename: str
    width: int
    height: int
    originalFile: str
    cleanedFile: Optional[str] = None
    status: PageStatus = "pending"
    excluded: bool = False
    error: Optional[str] = None
    regions: list[TextRegion] = Field(default_factory=list)


class GlossaryEntry(BaseModel):
    source: str
    target: str
    note: str = ""


class SeriesGlossary(BaseModel):
    id: str
    name: str
    keepNamesInEnglish: bool = False
    entries: list[GlossaryEntry] = Field(default_factory=list)
    updatedAt: str = ""


class ProjectData(BaseModel):
    id: str
    name: str
    createdAt: str
    updatedAt: str
    readingDirection: ReadingDirection = "rtl"
    tone: TranslationTone = "colloquial"
    sourceLanguage: LanguageCode = "en"
    targetLanguage: LanguageCode = "my"
    keepNamesInEnglish: bool = False
    seriesGlossaryId: Optional[str] = None
    glossary: list[GlossaryEntry] = Field(default_factory=list)
    defaultStyle: TextStyle = Field(default_factory=TextStyle)
    pages: list[PageRecord] = Field(default_factory=list)


class ProjectSummary(BaseModel):
    id: str
    name: str
    createdAt: str
    updatedAt: str
    pageCount: int
    translatedCount: int
    coverPageId: Optional[str] = None
    coverFile: Optional[str] = None
    sourceLanguage: LanguageCode = "en"
    targetLanguage: LanguageCode = "my"


class TranslatorConfig(BaseModel):
    provider: ProviderId = "gemini"
    apiKey: str = ""
    baseUrl: str = ""
    model: str = ""
    reasoningEffort: ReasoningEffort = "medium"
    cliPath: str = ""
    visionFallback: VisionFallbackMode = "auto"
    visionProvider: Optional[ProviderId] = None
    visionModel: str = ""
    visionApiKey: str = ""
    batchPages: int = 1
    parallelPages: int = Field(default=1, ge=1, le=3)
    pageContextMode: PageContextMode = "auto"
    forceCpu: bool = False
    detectionScope: DetectionScope = "bubbles_and_margins"
    sourceLanguage: LanguageCode = "en"
    targetLanguage: LanguageCode = "my"
    keepNamesInEnglish: bool = False
    maxRetries: int = 4
    requestDelaySec: float = 0.0


class TranslateJobRequest(BaseModel):
    pageIds: list[str] = Field(default_factory=list)
    translator: TranslatorConfig
    skipVision: bool = False
    retranslateOnly: bool = False


class RetranslateRegionRequest(BaseModel):
    translator: TranslatorConfig
    englishText: Optional[str] = None
    useVisionOcr: bool = False


class ManualCleanRegionRequest(BaseModel):
    box: BoundingBox
    mode: Literal["auto", "fill", "lama"] = "auto"
    regionId: Optional[str] = None
    restorePrevious: bool = True


class BrushPoint(BaseModel):
    x: float
    y: float


class ManualCleanupRequest(BaseModel):
    shape: Literal["brush", "rect"] = "brush"
    mode: Literal["white", "sample", "inpaint", "restore"] = "white"
    points: list[BrushPoint] = Field(default_factory=list)
    radius: float = 20.0
    box: Optional[BoundingBox] = None


class ProviderTestRequest(BaseModel):
    translator: TranslatorConfig


class ExportConfig(BaseModel):
    format: Literal["images_folder", "images_zip", "cbz", "pdf", "epub", "vertical_strip"]
    imageFormat: Literal["png", "jpg", "webp"] = "png"
    quality: int = 92
    outputDir: Optional[str] = None
    outputFilename: Optional[str] = None
    maxWidth: Optional[int] = None
    includeComicInfo: bool = True
    title: Optional[str] = None
    readingDirection: ReadingDirection = "rtl"
    targetLanguage: LanguageCode = "my"
    stripWidthMode: Literal["widest", "narrowest", "custom"] = "widest"
    stripCustomWidth: int = 1000
    stripGapPx: int = 0
    stripGapColor: str = "#FFFFFF"
    stripAutoSliceHeight: int = 0
