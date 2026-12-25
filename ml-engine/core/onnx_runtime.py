from __future__ import annotations

import platform
from pathlib import Path
from typing import Any

try:
    import onnxruntime as ort
except Exception:  # pragma: no cover
    ort = None  # type: ignore


PREFERRED_PROVIDERS = [
    "DmlExecutionProvider",
    "CoreMLExecutionProvider",
    "CUDAExecutionProvider",
    "CPUExecutionProvider",
]


def get_available_providers() -> list[str]:
    if ort is None:
        return []
    try:
        return list(ort.get_available_providers())
    except Exception:
        return ["CPUExecutionProvider"]


def select_providers(force_cpu: bool = False) -> list[str]:
    available = get_available_providers()
    if force_cpu or not available:
        return ["CPUExecutionProvider"]
    ordered = [p for p in PREFERRED_PROVIDERS if p in available]
    if "CPUExecutionProvider" not in ordered:
        ordered.append("CPUExecutionProvider")
    return ordered


def get_runtime_info(force_cpu: bool = False) -> dict[str, Any]:
    available = get_available_providers()
    selected = select_providers(force_cpu=force_cpu)
    active = selected[0] if selected else "CPUExecutionProvider"
    friendly = {
        "DmlExecutionProvider": "DirectML GPU (Windows)",
        "CoreMLExecutionProvider": "CoreML (macOS)",
        "CUDAExecutionProvider": "NVIDIA CUDA",
        "CPUExecutionProvider": "CPU",
    }.get(active, active)
    return {
        "onnxruntimeVersion": getattr(ort, "__version__", "unavailable"),
        "platform": platform.system(),
        "availableProviders": available,
        "selectedProviders": selected,
        "activeProvider": active,
        "activeLabel": friendly,
    }


def create_session(model_path: Path, force_cpu: bool = False) -> Any:
    if ort is None:
        raise RuntimeError("onnxruntime is not installed")
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    providers = select_providers(force_cpu=force_cpu)
    try:
        return ort.InferenceSession(str(model_path), sess_options=opts, providers=providers)
    except Exception:
        return ort.InferenceSession(
            str(model_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
