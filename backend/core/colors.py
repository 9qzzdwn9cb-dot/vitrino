"""Couleur d'accent tirée des vraies photos du commerce (étape 3 du 09/12/2026).

La couleur vive dominante d'une photo (teinte la plus présente parmi les pixels assez saturés, ni trop sombres ni
trop clairs). Le template ajuste ensuite cette couleur pour qu'elle reste lisible (``ensureContrast``). Fonctions
pures, sans réseau."""

from __future__ import annotations

import colorsys
from collections.abc import Iterable

from PIL import Image

SAMPLE_SIZE = 48
MIN_SATURATION = 0.35
MIN_VALUE = 0.20
MAX_VALUE = 0.92
HUE_BINS = 12
MIN_VIVID_SHARE = 0.06  # sous 6 % de pixels vifs, la photo est jugée neutre : pas de couleur


def vivid_color(rgb: Image.Image) -> str | None:
    """Couleur vive dominante (``#rrggbb``) d'une image RGB, ou ``None`` si elle est neutre (gris, noir, blanc)."""
    small = rgb.convert("RGB").resize((SAMPLE_SIZE, SAMPLE_SIZE), Image.Resampling.BILINEAR)
    data = small.tobytes()
    pixels = [(data[i], data[i + 1], data[i + 2]) for i in range(0, len(data), 3)]
    weights = [0.0] * HUE_BINS
    members: list[list[tuple[int, int, int]]] = [[] for _ in range(HUE_BINS)]
    for r, g, b in pixels:
        h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
        if s < MIN_SATURATION or not MIN_VALUE <= v <= MAX_VALUE:
            continue
        index = min(int(h * HUE_BINS), HUE_BINS - 1)
        weights[index] += s
        members[index].append((r, g, b))
    vivid = sum(len(m) for m in members)
    if vivid < MIN_VIVID_SHARE * len(pixels):
        return None
    best = members[max(range(HUE_BINS), key=lambda i: weights[i])]
    r, g, b = (round(sum(p[c] for p in best) / len(best)) for c in range(3))
    return f"#{r:02x}{g:02x}{b:02x}"


def accent_from_photos(colors: Iterable[str | None]) -> str | None:
    """Accent du site : couleur de la 1ʳᵉ photo qui en a une (la couverture d'abord, puis la galerie)."""
    return next((c for c in colors if c), None)
