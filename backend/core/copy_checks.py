"""Contrôles déterministes des textes du Copywriter (étape « textes ancrés dans les avis », 09/12/2026).

Aucun LLM ici. Le Copywriter réessaie une fois avec les problèmes trouvés ; s'ils persistent, le site est quand même
publié (le texte reste valide) et la version porte « titre à revoir » dans le QG.

- Points forts : chaque extrait doit figurer mot pour mot dans un avis, et l'idée revenir dans au moins 2 avis.
- Titre : au moins un mot distinctif (ni métier, ni ville, ni nom du commerce, ni mot passe-partout) présent dans les
  avis, la description ou les prestations ; s'il y a des points forts vérifiés, le titre ou le sous-titre en reprend un.
- Prénoms : un mot écrit avec une majuscule au milieu d'une phrase d'avis (souvent le prénom d'un salarié) n'apparaît
  jamais dans les textes générés (décision du fondateur du 09/12/2026).
- Doublons : un titre identique ou presque à celui d'une autre démo du même métier est refusé.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from typing import Any

MIN_QUOTE_CHARS = 6
MIN_HIGHLIGHT_REVIEWS = 2
DUPLICATE_SIMILARITY = 0.8

STOPWORDS = frozenset({
    "les", "des", "une", "aux", "avec", "pour", "par", "sur", "dans", "chez", "vous", "votre", "vos", "nous", "notre",
    "nos", "est", "sont", "qui", "que", "quoi", "dont", "mais", "plus", "tres", "tout", "tous", "toute", "toutes",
    "son", "ses", "leur", "leurs", "cette", "ces", "cet", "entre", "comme", "aussi", "bien", "chaque", "jour",
    "jours", "ici", "sans", "sous", "vers", "depuis", "encore", "faire", "fait", "avez", "etre", "the", "and",
})
# Mots qui ne distinguent aucun commerce d'un autre : jamais suffisants à eux seuls pour un titre.
GENERIC = frozenset({
    "salon", "coiffure", "coiffeur", "coiffeuse", "coiffeurs", "boulangerie", "boulanger", "boulangere", "patisserie",
    "patissier", "artisan", "artisanal", "artisanale", "artisans", "qualite", "equipe", "ecoute", "bienvenue",
    "service", "services", "professionnel", "professionnelle", "professionnels", "prestation", "prestations",
    "famille", "proximite", "quartier", "ville", "accueil", "chaleureux", "chaleureuse", "commerce", "boutique",
    "local", "locale", "beaute", "style", "envies", "envie", "besoins", "conseils", "conseil", "soin", "soins",
    "adresse", "experience", "savoir", "faire", "passion", "rendez", "nouveau", "nouvelle", "meilleur", "meilleure",
    "bon", "bonne", "bons", "bonnes", "beau", "belle", "simple", "simplement", "moment", "moments", "plaisir",
    "produit", "produits", "frais", "fraiche", "fraiches", "savoureux", "savoureuse", "delicieux", "delicieuse",
    "gourmand", "gourmande", "excellent", "excellente", "super", "top", "merci", "recommande", "parfait", "parfaite",
    "agreable", "sympathique", "gentil", "gentille", "accueillant", "accueillante", "rapide", "propre", "prix",
})
MIN_CORPUS_REVIEWS = 3  # en dessous (et sans description ni prestations), pas d'exigence de mot ancré


def fold(text: str) -> str:
    """Minuscules, sans accents, apostrophes droites, espaces normalisés."""
    text = text.replace("’", "'").replace("‘", "'")
    folded = "".join(c for c in unicodedata.normalize("NFKD", text.casefold()) if not unicodedata.combining(c))
    return " ".join(folded.split())


def tokens(text: str) -> list[str]:
    """Mots (lettres et chiffres) de 3 caractères ou plus, hors mots outils, sous forme repliée."""
    return [w for w in re.split(r"[^0-9a-z]+", fold(text)) if len(w) >= 3 and w not in STOPWORDS]


def stem(word: str) -> str:
    """Racine grossière : sans pluriel, 6 premiers caractères (« pains » ~ « pain », « croissants » ~ « croiss »)."""
    if len(word) > 3 and word[-1] in "sx":
        word = word[:-1]
    return word[:6]


def stems(texts: Iterable[str | None]) -> set[str]:
    return {stem(w) for text in texts if text for w in tokens(text)}


# --- Points forts -----------------------------------------------------------------------------------------------------


def verified_highlights(
    highlights: Iterable[tuple[str, list[int]]],
    reviews: dict[int, str],
    identity: set[str] = frozenset(),
    *,
    allow_generic: bool = False,
) -> list[str]:
    """Extraits gardés : présents mot pour mot (repliés) dans un des avis cités, et un même mot distinctif de
    l'extrait (ni passe-partout, ni métier, ville ou nom) présent dans au moins ``MIN_HIGHLIGHT_REVIEWS`` avis cités.

    ``allow_generic`` : les mots passe-partout (« accueil », « écoute », « prix ») comptent aussi. Pour les extraits
    affichés tels quels sur le site (une qualité que les clients répètent), pas pour ancrer le titre."""
    kept: list[str] = []
    for quote, review_ids in highlights:
        folded_quote = fold(quote)
        words = [w for w in tokens(quote) if stem(w) not in identity] if allow_generic else distinctive_words(quote, identity)
        quote_stems = {stem(w) for w in words}
        if len(folded_quote) < MIN_QUOTE_CHARS or not quote_stems:
            continue
        cited = [fold(reviews[i]) for i in dict.fromkeys(review_ids) if i in reviews]
        if not any(folded_quote in text for text in cited):
            continue
        cited_stems = [stems([text]) for text in cited]
        if any(sum(1 for s in cited_stems if q in s) >= MIN_HIGHLIGHT_REVIEWS for q in quote_stems) and quote not in kept:
            kept.append(quote)
    return kept


# --- Titre ------------------------------------------------------------------------------------------------------------


def distinctive_words(text: str, identity: set[str]) -> list[str]:
    """Mots qui ne sont ni outils, ni passe-partout, ni le métier, la ville ou le nom du commerce."""
    return [w for w in tokens(text) if w not in GENERIC and stem(w) not in identity]


GENERIC_HEADLINE = "generic_headline"
MISSING_HIGHLIGHT = "missing_highlight"
FIRST_NAME = "first_name"
DUPLICATE_HEADLINE = "duplicate_headline"
REVIEW_COPY = "review_copy"

COPIED_WORDS = 6  # mots consécutifs d'un avis au-delà desquels un texte du site est une recopie


def headline_issues(
    headline: str, subheadline: str, *, identity: set[str], corpus: set[str] | None, highlights: list[str]
) -> list[tuple[str, str]]:
    """``corpus`` : racines des avis, de la description et des prestations ; None = données trop pauvres (pas
    d'exigence de mot ancré). Renvoie des couples (code, message pour le LLM)."""
    issues: list[tuple[str, str]] = []
    distinctive = distinctive_words(headline, identity)
    if not distinctive or (corpus is not None and not any(stem(w) in corpus for w in distinctive)):
        issues.append((GENERIC_HEADLINE,
            "Titre trop générique : il ne contient aucun mot propre à ce commerce tiré des avis, de la description ou "
            "des prestations (évite « Votre salon à [ville] »)."))
    if highlights:
        highlight_stems = {stem(w) for h in highlights for w in distinctive_words(h, identity)}
        used = {stem(w) for text in (headline, subheadline) for w in distinctive_words(text, identity)}
        if not highlight_stems & used:
            issues.append((MISSING_HIGHLIGHT, "Le titre ou le sous-titre doit reprendre un des points forts vérifiés : "
                           + " ; ".join(f"« {h} »" for h in highlights[:5]) + "."))
    return issues


def similar(a: str, b: str) -> bool:
    """Titres identiques ou presque (mêmes mots à 80 %)."""
    ta, tb = set(tokens(a)), set(tokens(b))
    if fold(a) == fold(b):
        return True
    if not ta or not tb:
        return False
    return len(ta & tb) / len(ta | tb) >= DUPLICATE_SIMILARITY


# --- Prénoms ----------------------------------------------------------------------------------------------------------

_PIECE = re.compile(r"[^\W\d_]+|[.!?…\n]")


def capitalized_names(review_texts: Iterable[str], allowed: set[str]) -> set[str]:
    """Mots repliés qui ressemblent à un prénom ou un nom dans les avis : écrits avec une majuscule au milieu d'une
    phrase et jamais en minuscule dans les avis, hors mots outils, passe-partout et ``allowed`` (nom du commerce,
    ville, métier, catégories, adresse, prestations). Les noms composés (« Jean-Pierre ») et élidés (« d'Antoine »)
    sont découpés. Un prénom en tête de phrase n'est pas détecté (« Pain délicieux » ne doit pas être pris pour un
    prénom) : la règle du prompt reste le garde-fou principal, ce contrôle n'est qu'une aide."""
    texts = [t.replace("’", "'").replace("‘", "'") for t in review_texts]
    lowercase: set[str] = set()
    capitalized: set[str] = set()
    for text in texts:
        sentence_start = True
        for match in _PIECE.finditer(text):
            word = match.group(0)
            if word in ".!?…\n":
                sentence_start = True
                continue
            starts = sentence_start
            sentence_start = False
            if len(word) < 3:
                continue
            if word.islower():
                lowercase.add(fold(word))
            elif not starts and word[0].isupper() and word[1:].islower():
                capitalized.add(fold(word))
    return {w for w in capitalized - lowercase if w not in allowed and w not in STOPWORDS and w not in GENERIC}


def names_used(texts: Iterable[str | None], names: set[str]) -> list[str]:
    found: list[str] = []
    for text in texts:
        if not text:
            continue
        for word in re.split(r"[^0-9a-z]+", fold(text)):
            if word in names and word not in found:
                found.append(word)
    return found


# --- Ensemble ---------------------------------------------------------------------------------------------------------


def _words(text: str) -> list[str]:
    return re.findall(r"[0-9a-z]+", fold(text.replace("’", "'")))


def _meaningful(gram: tuple[str, ...]) -> bool:
    """Une tournure banale (« du lundi au samedi de 9h ») n'est pas une recopie : au moins 3 mots pleins."""
    return sum(1 for w in gram if len(w) >= 4 and w not in STOPWORDS and w not in _BANAL) >= 3


_BANAL = frozenset({"lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche", "ouvert", "ouverte",
                    "ferme", "fermee", "heures", "matin", "midi", "soir", "semaine"})


def copied_from_reviews(texts: Iterable[str | None], review_texts: Iterable[str]) -> list[str]:
    """Textes du site qui recopient au moins ``COPIED_WORDS`` mots consécutifs d'un avis (ex. une phrase de client à
    la première personne glissée dans le sous-titre). Les citations d'avis ont leur propre section, signée."""
    grams: set[tuple[str, ...]] = set()
    for review in review_texts:
        words = _words(review)
        grams.update(gram for i in range(len(words) - COPIED_WORDS + 1)
                     if _meaningful(gram := tuple(words[i:i + COPIED_WORDS])))
    if not grams:
        return []
    copied = []
    for text in texts:
        words = _words(text or "")
        if any(tuple(words[i:i + COPIED_WORDS]) in grams for i in range(len(words) - COPIED_WORDS + 1)):
            copied.append(text or "")
    return copied


def identity_stems(name: str, niche: str, city: str, categories: Iterable[str]) -> set[str]:
    return stems([name, niche, city, *categories])


def person_names(raw: Any) -> set[str]:
    """Mots repliés qui ressemblent à un prénom ou un nom de personne dans les avis de ``raw`` (``RawBusiness``), hors
    nom du commerce, ville, métier, catégories, adresse et prestations."""
    services = [f"{s.name} {s.description or ''}" for s in raw.services]
    if raw.material is not None:
        services += [f"{s.name} {s.description or ''}" for s in raw.material.services]
    allowed = {w for text in [raw.name, raw.city, raw.niche, raw.address, *raw.categories, *services]
               for w in re.split(r"[^0-9a-z]+", fold(text)) if w}
    return capitalized_names((r.text for r in raw.reviews), allowed)


_EDGE_QUOTES = " «»\"'\u201c\u201d\u2018\u2019"


def publishable_highlights(
    verified: Iterable[str], names: set[str], *, max_items: int, max_chars: int, max_words: int
) -> list[str]:
    """Extraits vérifiés prêts pour le site : guillemets de bord retirés, espaces normalisés, rejetés (jamais tronqués)
    s'ils dépassent ``max_chars`` caractères ou ``max_words`` mots ou contiennent un prénom ou un nom, sans doublon
    (comparaison repliée), au plus ``max_items``."""
    kept: list[str] = []
    seen: set[str] = set()
    for quote in verified:
        text = " ".join(quote.strip(_EDGE_QUOTES).split())
        key = fold(text)
        if (len(text) < 3 or len(text) > max_chars or len(text.split()) > max_words or key in seen
                or any(c in text for c in '«»"') or names_used([text], names)):
            continue
        seen.add(key)
        kept.append(text)
        if len(kept) == max_items:
            break
    return kept


def text_issues(
    *,
    headline: str,
    subheadline: str,
    other_texts: list[str],
    raw: Any,
    highlights: Iterable[tuple[str, list[int]]],
    reviews: dict[int, str],
    other_headlines: Iterable[str] = (),
) -> list[tuple[str, str]]:
    """Problèmes du texte généré, en couples (code, message). Le message ne sert qu'au LLM (il peut citer un avis ou
    un prénom) : seuls les codes sont journalisés ou enregistrés. ``raw`` : ``RawBusiness``."""
    identity = identity_stems(raw.name, raw.niche, raw.city, raw.categories)
    services = [f"{s.name} {s.description or ''}" for s in raw.services]
    if raw.material is not None:
        services += [f"{s.name} {s.description or ''}" for s in raw.material.services]
    poor = len(raw.reviews) < MIN_CORPUS_REVIEWS and not raw.description and not services
    corpus = None if poor else stems([*(r.text for r in raw.reviews), raw.description, *services])
    kept = verified_highlights(highlights, reviews, identity)
    issues = headline_issues(headline, subheadline, identity=identity, corpus=corpus, highlights=kept)

    names = person_names(raw)
    used = names_used([headline, subheadline, *other_texts], names)
    if used:
        issues.append((FIRST_NAME, "N'écris aucun prénom ni nom de personne tiré des avis : retire "
                       + ", ".join(f"« {w} »" for w in used[:5]) + "."))
    copied = copied_from_reviews([headline, subheadline, *other_texts], (r.text for r in raw.reviews))
    if copied:
        issues.append((REVIEW_COPY, "Ne recopie pas de phrase d'avis client dans les textes du site (les avis ont "
                       f"leur propre section) : réécris « {copied[0]} » avec tes mots, sans « je » ni citation."))
    twins = [h for h in other_headlines if h and similar(headline, h)]
    if twins:
        issues.append((DUPLICATE_HEADLINE, f"Ce titre est presque identique à celui d'un autre commerce "
                       f"(« {twins[0]} ») : écris-en un propre à celui-ci."))
    return issues
