"""Avis Google affichables sur le site : même règle pour le Copywriter et pour le choix du fondateur dans le QG.

Miroir côté QG : ``dashboard/src/lib/reviews-choice.ts`` (à garder identique).
"""

from __future__ import annotations

from typing import Final

from schemas.raw_business import RawReview

MIN_RATING: Final = 4
MIN_TEXT: Final = 20
MAX_TEXT: Final = 600
MAX_AUTHOR: Final = 80
MAX_CHOSEN_REVIEWS: Final = 6  # SocialProof.featured_reviews


def selectable_review(review: RawReview) -> bool:
    """Positif (ou sans note) et de longueur affichable (limites de ``schemas.site_config.Review``)."""
    return (
        (review.rating is None or review.rating >= MIN_RATING)
        and MIN_TEXT <= len(review.text) <= MAX_TEXT
        and len(review.author) <= MAX_AUTHOR
    )
