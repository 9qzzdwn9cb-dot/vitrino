"""Configuration de test : aucune clé réelle n'est nécessaire, aucun appel réseau."""

import os

# Valeurs factices, posées avant tout import de core.config.
os.environ.setdefault("VITRO_SUPABASE_URL", "https://test.supabase.co")
os.environ.setdefault("VITRO_SUPABASE_SECRET_KEY", "sb_secret_test")
os.environ.setdefault("VITRO_GEMINI_API_KEY", "test")
