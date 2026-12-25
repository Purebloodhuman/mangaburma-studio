from __future__ import annotations

from typing import Any

from core.interfaces import BaseTranslator
from core.schemas import ProviderId, TranslatorConfig
from llm.claude import ClaudeTranslator
from llm.cli_agy import AgyCLITranslator
from llm.cli_claude import ClaudeCLITranslator
from llm.cli_codex import CodexCLITranslator
from llm.cli_runner import resolve_cli_binary
from llm.gemini import GeminiTranslator
from llm.openai_compat import OpenAICompatTranslator


_GEMINI = GeminiTranslator()
_OPENAI_COMPAT = OpenAICompatTranslator()
_CLAUDE = ClaudeTranslator()
_CLI_CODEX = CodexCLITranslator()
_CLI_CLAUDE = ClaudeCLITranslator()
_CLI_AGY = AgyCLITranslator()


PROVIDER_CATALOG: list[dict[str, Any]] = [
    {
        "id": "gemini",
        "name": "Google Gemini API",
        "kind": "cloud",
        "requiresApiKey": True,
        "supportsVision": True,
        "supportsReasoning": True,
        "reasoningLevels": ["default", "off", "low", "medium", "high", "max"],
        "defaultModel": "gemini-2.5-flash",
        "presetModels": ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.5-flash-lite"],
    },
    {
        "id": "openai",
        "name": "OpenAI API",
        "kind": "cloud",
        "requiresApiKey": True,
        "supportsVision": True,
        "supportsReasoning": True,
        "reasoningLevels": ["default", "off", "low", "medium", "high", "xhigh"],
        "defaultModel": "gpt-4.1-mini",
        "presetModels": ["gpt-4.1-mini", "gpt-4.1", "gpt-4o-mini", "o4-mini"],
    },
    {
        "id": "claude",
        "name": "Anthropic Claude API",
        "kind": "cloud",
        "requiresApiKey": True,
        "supportsVision": True,
        "supportsReasoning": True,
        "reasoningLevels": ["default", "off", "low", "medium", "high", "max"],
        "defaultModel": "claude-sonnet-4-5",
        "presetModels": ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-5"],
    },
    {
        "id": "openrouter",
        "name": "OpenRouter",
        "kind": "cloud",
        "requiresApiKey": True,
        "supportsVision": True,
        "supportsReasoning": True,
        "reasoningLevels": ["default", "off", "low", "medium", "high"],
        "defaultModel": "google/gemini-2.5-flash",
        "presetModels": [
            "google/gemini-2.5-flash",
            "anthropic/claude-sonnet-4.5",
            "openai/gpt-4.1-mini",
        ],
    },
    {
        "id": "custom",
        "name": "Custom OpenAI-Compatible (Ollama / LM Studio)",
        "kind": "cloud",
        "requiresApiKey": False,
        "supportsVision": True,
        "supportsReasoning": True,
        "reasoningLevels": ["default", "off", "low", "medium", "high"],
        "defaultModel": "llama3.1",
        "presetModels": ["llama3.1", "qwen2.5:14b", "gemma3:12b"],
    },
    {
        "id": "cli_codex",
        "name": "Codex CLI (Local)",
        "kind": "cli",
        "cliCommand": "codex",
        "requiresApiKey": False,
        "supportsVision": False,
        "supportsReasoning": True,
        "reasoningLevels": ["default", "low", "medium", "high", "xhigh"],
        "defaultModel": "",
        "presetModels": ["gpt-5.4", "gpt-5.3-codex", "o4-mini"],
    },
    {
        "id": "cli_claude",
        "name": "Claude Code CLI (Local)",
        "kind": "cli",
        "cliCommand": "claude",
        "requiresApiKey": False,
        "supportsVision": False,
        "supportsReasoning": True,
        "reasoningLevels": ["default", "low", "medium", "high", "xhigh", "max"],
        "defaultModel": "sonnet",
        "presetModels": ["sonnet", "haiku", "opus"],
    },
    {
        "id": "cli_agy",
        "name": "Antigravity CLI / agy (Local)",
        "kind": "cli",
        "cliCommand": "agy",
        "requiresApiKey": False,
        "supportsVision": False,
        "supportsReasoning": True,
        "reasoningLevels": ["default", "low", "medium", "high", "xhigh", "max"],
        "defaultModel": "",
        "presetModels": [
            "gemini-4-hydrogen-medium",
            "gemini-4-carbon-medium",
            "gemini-4-neon-high",
            "claude-sonnet-5-5-medium",
        ],
    },
]


def get_translator(provider: ProviderId) -> BaseTranslator:
    mapping: dict[ProviderId, BaseTranslator] = {
        "gemini": _GEMINI,
        "openai": _OPENAI_COMPAT,
        "openrouter": _OPENAI_COMPAT,
        "custom": _OPENAI_COMPAT,
        "claude": _CLAUDE,
        "cli_codex": _CLI_CODEX,
        "cli_claude": _CLI_CLAUDE,
        "cli_agy": _CLI_AGY,
    }
    return mapping[provider]


def detect_local_clis() -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for pid, cmd in (("cli_codex", "codex"), ("cli_claude", "claude"), ("cli_agy", "agy")):
        binary = resolve_cli_binary(cmd)
        result[pid] = {
            "command": cmd,
            "installed": binary is not None,
            "path": binary or "",
        }
    return result


async def discover_models(config: TranslatorConfig) -> list[str]:
    if config.provider == "gemini":
        return await _GEMINI.list_models(config.apiKey)
    if config.provider in ("openai", "openrouter", "custom"):
        return await _OPENAI_COMPAT.list_models(config)
    if config.provider == "claude":
        return await _CLAUDE.list_models(config.apiKey)
    if config.provider == "cli_agy":
        return await _CLI_AGY.list_models(config.cliPath)
    for item in PROVIDER_CATALOG:
        if item["id"] == config.provider:
            return list(item["presetModels"])
    return []
