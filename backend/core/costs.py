"""Estimations prudentes (USD) pour le contrôle de budget avant lancement d'une mission."""

from __future__ import annotations

EST_COST_PER_PLACE = 0.03  # Apify : lieu + 30 avis + 12 photos avec auteurs + filtre (~0,0261 $, + marge)
EST_COST_PER_SITE = 0.05  # Gemini : photos (vision) + produits + texte, 30 avis et 2 tentatives possibles (à remesurer)
EST_COST_PER_MESSAGE = 0.004  # Gemini : un brouillon Outreach, 2 tentatives possibles
EST_COST_PER_EDIT = 0.005  # Gemini : une demande de modification du Concierge (2 tentatives possibles)
EST_COST_PER_PHOTO = 0.002  # Gemini : notation vision d'une photo ajoutée
EST_COST_PER_CALL_SUMMARY = 0.005  # Gemini : résumé d'un appel (notes ≤ 4000 caractères)
EST_COST_SANDBOX: dict[str, float] = {"OUTREACH": 0.01, "COPYWRITER": 0.08, "CONCIERGE": 0.012}  # 2 exécutions
EST_COST_PLACE_SEARCH = 0.03  # Apify : recherche synchrone de 5 fiches au plus, sans avis ni photos (~0,025 $)
