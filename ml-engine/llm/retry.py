from __future__ import annotations

import asyncio
import random
import re
from typing import Awaitable, Callable, Optional, TypeVar
import httpx


T = TypeVar("T")

RETRYABLE_HTTP_STATUSES = {408, 429, 500, 502, 503, 504}
RETRY_DELAY_RE = re.compile(r"retry(?:\s+in|\s+after)?\s+([0-9]+(?:\.[0-9]+)?)\s*(s|sec|seconds|ms)?", re.IGNORECASE)


class RetryableAPIError(RuntimeError):
    def __init__(self, status_code: int, message: str, retry_after_sec: Optional[float] = None):
        super().__init__(message)
        self.status_code = status_code
        self.retry_after_sec = retry_after_sec


def parse_retry_after_seconds(resp: httpx.Response) -> Optional[float]:
    """Extract wait duration from HTTP Retry-After header or Gemini JSON error text."""
    header = resp.headers.get("retry-after", "").strip()
    if header:
        try:
            return max(0.5, min(120.0, float(header)))
        except ValueError:
            pass

    # Gemini often includes `"retryDelay": "14s"` or `"Please retry in 14.32s."`
    body_text = resp.text or ""
    m_json = re.search(r'"retryDelay"\s*:\s*"([0-9]+(?:\.[0-9]+)?)s"', body_text)
    if m_json:
        try:
            return max(1.0, min(120.0, float(m_json.group(1))))
        except ValueError:
            pass

    m_prose = RETRY_DELAY_RE.search(body_text)
    if m_prose:
        try:
            val = float(m_prose.group(1))
            unit = (m_prose.group(2) or "s").lower()
            if unit == "ms":
                val /= 1000.0
            return max(1.0, min(120.0, val))
        except ValueError:
            pass

    return None


async def sleep_cancellable(seconds: float, cancel_event: Optional[asyncio.Event] = None) -> None:
    if seconds <= 0:
        return
    if cancel_event is None:
        await asyncio.sleep(seconds)
        return
    if cancel_event.is_set():
        raise asyncio.CancelledError("Cancelled by user")
    try:
        await asyncio.wait_for(cancel_event.wait(), timeout=seconds)
        raise asyncio.CancelledError("Cancelled by user")
    except asyncio.TimeoutError:
        return


async def run_with_retries(
    operation: Callable[[int], Awaitable[T]],
    max_retries: int = 4,
    base_delay: float = 2.0,
    max_delay: float = 60.0,
    provider_label: str = "API",
    on_retry: Optional[Callable[[str], None]] = None,
    cancel_event: Optional[asyncio.Event] = None,
) -> T:
    """
    Execute an async API call with exponential backoff + jitter, honoring server Retry-After
    hints on 429/5xx and retrying transient network timeouts cleanly.
    """
    attempts = max(1, min(8, int(max_retries) + 1))
    last_exc: Optional[Exception] = None

    for attempt in range(1, attempts + 1):
        if cancel_event and cancel_event.is_set():
            raise asyncio.CancelledError("Cancelled by user")
        try:
            return await operation(attempt)
        except asyncio.CancelledError:
            raise
        except RetryableAPIError as exc:
            last_exc = exc
            if attempt >= attempts:
                raise
            if exc.retry_after_sec is not None:
                delay = min(max_delay, exc.retry_after_sec + random.uniform(0.3, 1.2))
            else:
                exp = base_delay * (2 ** (attempt - 1))
                # Give 429 rate-limits slightly more breathing room than transient 5xx
                if exc.status_code == 429:
                    exp = max(exp, 5.0 * attempt)
                delay = min(max_delay, exp + random.uniform(0.4, 1.8))

            reason = "rate-limited (429)" if exc.status_code == 429 else f"temporary error ({exc.status_code})"
            if on_retry:
                on_retry(
                    f"{provider_label} {reason} — retrying in {delay:.1f}s (attempt {attempt + 1}/{attempts})..."
                )
            await sleep_cancellable(delay, cancel_event=cancel_event)
        except (
            httpx.TimeoutException,
            httpx.ConnectError,
            httpx.ReadError,
            httpx.RemoteProtocolError,
        ) as exc:
            last_exc = exc
            if attempt >= attempts:
                raise RuntimeError(f"{provider_label} network error after {attempts} attempts: {exc}") from exc
            delay = min(max_delay, base_delay * (2 ** (attempt - 1)) + random.uniform(0.3, 1.2))
            if on_retry:
                on_retry(
                    f"{provider_label} network timeout — retrying in {delay:.1f}s (attempt {attempt + 1}/{attempts})..."
                )
            await sleep_cancellable(delay, cancel_event=cancel_event)

    if last_exc:
        raise last_exc
    raise RuntimeError(f"{provider_label} request failed")
