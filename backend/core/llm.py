"""Client LLM (Gemini) partagé par les agents.

- Sortie JSON structurée contrainte par un JSON Schema.
- Timeout par appel ; retries avec backoff gérés par le SDK sur 408/429/5xx.
- Usage (tokens) et coût estimé renvoyés avec chaque réponse (suivi financier).

Les agents dépendent du protocole ``LlmClient`` : les tests injectent un faux client.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from collections.abc import Sequence
from typing import Any, Protocol

from google import genai
from google.genai import errors, types

from core.config import get_settings


class LlmError(RuntimeError):
    """Échec d'appel LLM après retries (quota, panne, réponse vide…)."""


@dataclass(frozen=True, slots=True)
class LlmUsage:
    model: str
    input_tokens: int
    output_tokens: int
    thinking_tokens: int

    @property
    def cost_usd(self) -> float:
        settings = get_settings()
        billed_output = self.output_tokens + self.thinking_tokens
        return round(
            self.input_tokens * settings.gemini_input_usd_per_m / 1e6
            + billed_output * settings.gemini_output_usd_per_m / 1e6,
            6,
        )

    def __add__(self, other: LlmUsage) -> LlmUsage:
        return LlmUsage(
            model=self.model,
            input_tokens=self.input_tokens + other.input_tokens,
            output_tokens=self.output_tokens + other.output_tokens,
            thinking_tokens=self.thinking_tokens + other.thinking_tokens,
        )

    def as_dict(self) -> dict[str, Any]:
        return {
            "model": self.model,
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "thinking_tokens": self.thinking_tokens,
            "cost_usd": self.cost_usd,
        }


@dataclass(frozen=True, slots=True)
class LlmResult:
    text: str
    usage: LlmUsage


class LlmClient(Protocol):
    async def generate_json(
        self,
        *,
        system: str,
        prompt: str,
        json_schema: dict[str, Any],
        model: str | None = None,
        max_output_tokens: int = 4096,
        images: Sequence[bytes] = (),
    ) -> LlmResult: ...


class GeminiClient:
    """Implémentation Gemini de ``LlmClient``."""

    def __init__(self, api_key: str, default_model: str, timeout_s: float = 60.0) -> None:
        self._default_model = default_model
        self._client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(
                timeout=int(timeout_s * 1000),
                retry_options=types.HttpRetryOptions(attempts=4, initial_delay=2.0, max_delay=30.0),
            ),
        )

    async def generate_json(
        self,
        *,
        system: str,
        prompt: str,
        json_schema: dict[str, Any],
        model: str | None = None,
        max_output_tokens: int = 4096,
        images: Sequence[bytes] = (),
    ) -> LlmResult:
        model_name = model or self._default_model
        contents: str | list[types.Part] = prompt
        if images:  # JPEG, résolution de jeton basse (vignettes de notation)
            contents = [
                types.Part.from_bytes(
                    data=data,
                    mime_type="image/jpeg",
                    media_resolution=types.PartMediaResolutionLevel.MEDIA_RESOLUTION_LOW,
                )
                for data in images
            ]
            contents.append(types.Part.from_text(text=prompt))
        try:
            response = await self._client.aio.models.generate_content(
                model=model_name,
                contents=contents,
                config=types.GenerateContentConfig(
                    system_instruction=system,
                    response_mime_type="application/json",
                    response_json_schema=json_schema,
                    # LOW : bon compromis qualité/coût pour de la rédaction (MINIMAL non supporté).
                    thinking_config=types.ThinkingConfig(thinking_level=types.ThinkingLevel.LOW),
                    max_output_tokens=max_output_tokens,
                ),
            )
        except errors.APIError as exc:  # après épuisement des retries du SDK
            raise LlmError(f"Gemini {exc.code} {exc.status}: {exc.message}") from exc

        meta = response.usage_metadata
        usage = LlmUsage(
            model=model_name,
            input_tokens=(meta.prompt_token_count or 0) if meta else 0,
            output_tokens=(meta.candidates_token_count or 0) if meta else 0,
            thinking_tokens=(meta.thoughts_token_count or 0) if meta else 0,
        )
        if not response.text:
            reason = response.candidates[0].finish_reason if response.candidates else "aucun candidat"
            raise LlmError(f"Réponse Gemini vide (finish_reason={reason})")
        return LlmResult(text=response.text, usage=usage)


@lru_cache(maxsize=1)
def get_llm() -> GeminiClient:
    settings = get_settings()
    return GeminiClient(settings.gemini_api_key.get_secret_value(), settings.gemini_model)
