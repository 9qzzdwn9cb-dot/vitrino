"""Détection d'accents manquants dans un SMS (fonction pure, sans appel externe).

Un modèle de langage à qui l'on interdit ê/â/î/ô/û/ç (hors GSM-7) a tendance à retirer l'accent au lieu de
reformuler (« pret », « a tester »). Ce module repère ces fautes pour déclencher une correction.

Principe : liste FERMÉE de formes sans accent qui ne sont jamais des mots français valides, plus une règle étroite
pour la préposition « à ». En cas de doute, on ne signale rien (aucun faux positif plutôt qu'une correction fausse).

À appliquer sur le texte tel qu'il sera envoyé (``to_gsm7(body)``) : la translittération ê -> e produit « pret ».
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable

# Forme sans accent -> forme correcte. Chaque entrée est un mot entier qui N'EXISTE PAS tel quel en français
# (comparaison insensible à la casse). Exclus volontairement car valides sans accent : a, ou, la, cote, marche,
# prepare (non listé par prudence), presente, modifier, elegant, present, propose, pres, eleve, ca.
MISSING_ACCENT_WORDS: dict[str, str] = {
    # Mots-outils
    "tres": "très", "deja": "déjà", "apres": "après", "voila": "voilà", "etre": "être", "ete": "été", "etes": "êtes", "acces": "accès",
    # Prêt / créé / préparé
    "pret": "prêt", "prete": "prête", "prets": "prêts", "pretes": "prêtes",
    "cree": "créé", "creee": "créée", "crees": "créés", "creees": "créées",
    "preparee": "préparée", "preparees": "préparées",
    # Verbes
    "decouvrir": "découvrir", "decouvrez": "découvrez", "decouvert": "découvert",
    "reserver": "réserver", "reservez": "réservez", "presenter": "présenter",
    "reussir": "réussir", "repondre": "répondre", "repondez": "répondez",
    "deplacer": "déplacer", "deplacez": "déplacez", "ameliorer": "améliorer",
    # Noms fréquents dans la prospection locale
    "telephone": "téléphone", "telephones": "téléphones",
    "reservation": "réservation", "reservations": "réservations",
    "realisation": "réalisation", "realisations": "réalisations",
    "creation": "création", "creations": "créations",
    "presentation": "présentation", "reponse": "réponse",
    "qualite": "qualité", "activite": "activité", "activites": "activités",
    "specialite": "spécialité", "specialites": "spécialités",
    "beaute": "beauté", "securite": "sécurité", "proximite": "proximité",
    "visibilite": "visibilité", "disponibilite": "disponibilité",
    "etablissement": "établissement", "equipe": "équipe", "clientele": "clientèle",
    "numero": "numéro", "numeros": "numéros", "metier": "métier", "metiers": "métiers",
    "systeme": "système", "probleme": "problème", "problemes": "problèmes",
    "gerant": "gérant", "gerante": "gérante",
    # Adjectifs / participes
    "interesse": "intéressé", "interessee": "intéressée", "interesses": "intéressés", "interessees": "intéressées",
    "premiere": "première", "derniere": "dernière", "genial": "génial",
    "francais": "français", "francaise": "française",
    # Locution
    "bientot": "bientôt",
}

# Infinitifs fréquents qui suivent la préposition « à » (« à tester ») : « a » + infinitif n'existe jamais.
_INFINITIVES = frozenset({
    "tester", "decouvrir", "voir", "consulter", "essayer", "regarder", "visiter", "lire", "utiliser",
    "contacter", "appeler", "choisir", "reserver", "commander", "prendre", "parcourir", "jeter",
})
# Suites qui ne se lisent comme « à » que sans sujet juste avant (« il a domicile » n'existe pas dans un SMS).
_LOCUTIONS = frozenset({"partir", "domicile", "bientot"})
# Déterminants : « A votre disposition » en début de phrase seulement (« le site a votre nom » reste valide).
_DETERMINERS = frozenset({"votre", "vos", "la", "l", "tout", "toute", "deux", "chaque"})
# Mot précédant « a » qui en fait le verbe avoir (« il a », « vous a préparé », « qui a »).
_SUBJECTS = frozenset({
    "il", "elle", "on", "qui", "nous", "vous", "ce", "cela", "ca", "lui", "leur", "me", "m", "te", "t",
    "y", "en", "que", "qu", "ils", "elles", "tout", "rien", "ne",
})
# Expressions figées à valeur de préposition quel que soit le contexte.
_PHRASES = frozenset({("votre", "disposition"), ("votre", "service"), ("votre", "ecoute")})

_WORD_RE = re.compile(r"[^\W\d_]+")
_CLAUSE_BREAK_RE = re.compile(r"[.!?,:;\n\-–(]")


def _fold(word: str) -> str:
    """Minuscules et sans accents (pour comparer sans tenir compte de la casse ni des accents)."""
    return unicodedata.normalize("NFKD", word.lower()).encode("ascii", "ignore").decode()


def _ignored_tokens(ignore: Iterable[str]) -> frozenset[str]:
    return frozenset(_fold(w) for phrase in ignore for w in _WORD_RE.findall(phrase))


def missing_accents(text: str, ignore: Iterable[str] = ()) -> list[str]:
    """Corrections lisibles (« pret → prêt »), dédoublonnées, dans l'ordre d'apparition.

    ``ignore`` : mots (ou noms entiers) du commerce et de la ville à ne jamais signaler."""
    skip = _ignored_tokens(ignore)
    matches = list(_WORD_RE.finditer(text))
    found: list[str] = []

    def add(item: str) -> None:
        if item not in found:
            found.append(item)

    def clause_start(i: int) -> bool:
        if i == 0:
            return True
        return bool(_CLAUSE_BREAK_RE.search(text[matches[i - 1].end():matches[i].start()]))

    i = 0
    while i < len(matches):
        raw = matches[i].group()
        word = raw.lower()
        folded = _fold(raw)
        nxt_raw = matches[i + 1].group() if i + 1 < len(matches) else ""
        nxt = _fold(nxt_raw)
        # Le mot suivant doit suivre directement (pas de ponctuation entre les deux).
        adjacent = bool(nxt) and not re.search(r"[^\s']", text[matches[i].end():matches[i + 1].start()])
        if word == "a" and adjacent and nxt not in skip:
            start = clause_start(i)
            prev = "" if start else _fold(matches[i - 1].group())
            after = _fold(matches[i + 2].group()) if i + 2 < len(matches) else ""
            if nxt in _INFINITIVES:
                is_prep = True  # « A tester » : jamais le verbe avoir, même en capitales
            elif raw == "A" and not start:
                is_prep = False  # « A » majuscule au milieu d'une phrase : sigle ou nom, on ne tranche pas
            elif nxt in _LOCUTIONS or (nxt, after) in _PHRASES:
                is_prep = prev not in _SUBJECTS
            else:
                is_prep = start and nxt in _DETERMINERS
            if is_prep:
                fixed = MISSING_ACCENT_WORDS.get(nxt, nxt_raw.lower())
                add(f"a {nxt_raw.lower()} → à {fixed}")
                i += 2  # le mot suivant est déjà traité (« a bientot » ne produit qu'une correction)
                continue
        if word in MISSING_ACCENT_WORDS and folded not in skip:
            add(f"{word} → {MISSING_ACCENT_WORDS[word]}")
        i += 1
    return found
