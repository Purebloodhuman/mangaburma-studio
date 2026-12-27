from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path


def main() -> None:
    ml_dir = Path(__file__).resolve().parent
    repo_root = ml_dir.parent
    out_resources = repo_root / "src-tauri" / "resources"
    dist_dir = ml_dir / "dist"
    build_dir = ml_dir / "build"
    target_bin_dir = out_resources / "ml-engine-bin"

    if target_bin_dir.exists():
        shutil.rmtree(target_bin_dir)
    if dist_dir.exists():
        shutil.rmtree(dist_dir)

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--onedir",
        "--noconfirm",
        "--clean",
        "--name",
        "mangaburma-engine",
        "--paths",
        str(ml_dir),
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(build_dir),
        "--specpath",
        str(build_dir),
        # Bundle RapidOCR YAML configs, default ONNX models & dictionaries
        "--collect-all",
        "rapidocr_onnxruntime",
        # Bundle ONNX Runtime + DirectML native DLLs without bloating with onnxruntime.transformers
        "--collect-binaries",
        "onnxruntime",
        "--collect-data",
        "onnxruntime",
        "--hidden-import",
        "onnxruntime.capi._pybind_state",
        "--hidden-import",
        "onnxruntime.capi.onnxruntime_pybind11_state",
        # Dynamic uvicorn / starlette / multipart imports
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols",
        "--hidden-import",
        "uvicorn.protocols.http",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.protocols.http.h11_impl",
        "--hidden-import",
        "uvicorn.protocols.websockets",
        "--hidden-import",
        "uvicorn.protocols.websockets.auto",
        "--hidden-import",
        "uvicorn.lifespan",
        "--hidden-import",
        "uvicorn.lifespan.on",
        "--hidden-import",
        "multipart",
        "--hidden-import",
        "python_multipart",
        "--hidden-import",
        "img2pdf",
        "--hidden-import",
        "pikepdf",
        # Explicitly include lazily-imported local engine & exporter modules
        "--hidden-import",
        "core.onnx_runtime",
        "--hidden-import",
        "pipeline.orchestrator",
        "--hidden-import",
        "pipeline.inpainter",
        "--hidden-import",
        "exporter.cbz",
        "--hidden-import",
        "exporter.epub",
        "--hidden-import",
        "exporter.pdf",
        "--hidden-import",
        "exporter.images_zip",
        "--hidden-import",
        "exporter.vertical_strip",
        # Exclude test tooling & unused heavy submodules to keep the Windows installer lean & fast
        "--exclude-module",
        "onnxruntime.transformers",
        "--exclude-module",
        "onnxruntime.quantization",
        "--exclude-module",
        "onnxruntime.tools",
        "--exclude-module",
        "pytest",
        "--exclude-module",
        "unittest",
        "--exclude-module",
        "pydoc",
        "--exclude-module",
        "doctest",
        "--exclude-module",
        "tkinter",
        "--exclude-module",
        "matplotlib",
        "--exclude-module",
        "scipy",
        "--exclude-module",
        "pandas",
        "--exclude-module",
        "sympy",
        "--exclude-module",
        "IPython",
        "--exclude-module",
        "PyQt5",
        "--exclude-module",
        "PyQt6",
        "--exclude-module",
        "PySide6",
        str(ml_dir / "server_entry.py"),
    ]

    print("[build_sidecar] Running PyInstaller...")
    subprocess.run(cmd, cwd=str(ml_dir), check=True)

    built_dir = dist_dir / "mangaburma-engine"
    if not built_dir.exists():
        raise FileNotFoundError(f"Expected PyInstaller output at {built_dir}")

    out_resources.mkdir(parents=True, exist_ok=True)
    shutil.copytree(built_dir, target_bin_dir, symlinks=False, ignore_dangling_symlinks=True)
    print(f"[build_sidecar] Sidecar ready at {target_bin_dir}")


if __name__ == "__main__":
    main()
