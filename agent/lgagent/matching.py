"""Turn a question like "where's the new folder button?" into a ranked list
of on-screen elements. Pure Python, no AI, so it's fast, free and testable.

Tune it from customize/settings.jsonc (agent.matching), or edit SYNONYMS
below when an app uses words people don't.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import Iterable

from .platform.base import Element

# Words that carry no meaning about WHICH control the user wants.
STOPWORDS = frozenset(
    """
    a an the is are am be i me my we you your it its this that these those to of in on at for
    with and or by from into onto up do does did can could would should will how where wheres
    what whats which who show find tell help please click press tap hit select choose open use
    using want need get go here there now just thing button btn icon option options menu tab
    item link field box area panel bar app window screen little guy hey ok okay so then
    """.split()
)

# Words that hint at the kind of control. Maps to UI Automation role names.
ROLE_HINTS: dict[str, tuple[str, ...]] = {
    "button": ("ButtonControl", "SplitButtonControl"),
    "btn": ("ButtonControl", "SplitButtonControl"),
    "menu": ("MenuItemControl", "MenuBarItemControl", "MenuControl"),
    "tab": ("TabItemControl",),
    "checkbox": ("CheckBoxControl",),
    "check": ("CheckBoxControl",),
    "field": ("EditControl", "ComboBoxControl"),
    "box": ("EditControl", "ComboBoxControl", "CheckBoxControl"),
    "search": ("EditControl",),
    "link": ("HyperlinkControl",),
    "dropdown": ("ComboBoxControl", "SplitButtonControl"),
    "slider": ("SliderControl",),
    "folder": ("ListItemControl", "TreeItemControl"),
    "file": ("ListItemControl",),
}

ACTIONABLE = frozenset(
    {
        "ButtonControl", "SplitButtonControl", "MenuItemControl", "MenuBarItemControl", "TabItemControl",
        "HyperlinkControl", "CheckBoxControl", "RadioButtonControl", "ComboBoxControl", "EditControl",
        "ListItemControl", "TreeItemControl", "HeaderItemControl", "SliderControl",
    }
)
PASSIVE = frozenset({"TextControl", "PaneControl", "GroupControl", "WindowControl", "DocumentControl",
                     "ToolBarControl", "ImageControl", "TitleBarControl", "StatusBarControl"})

# Verbs people say -> words that appear on the control. Add your own.
SYNONYMS: dict[str, tuple[str, ...]] = {
    "create": ("new", "add"),
    "make": ("new", "add", "create"),
    "add": ("new", "insert", "create"),
    "remove": ("delete", "trash"),
    "erase": ("delete",),
    "trash": ("delete",),
    "save": ("save",),
    "download": ("export", "save", "download"),
    "export": ("export", "download"),
    "settings": ("settings", "options", "preferences"),
    "preferences": ("settings", "options", "preferences"),
    "options": ("settings", "options", "more"),
    "more": ("more", "see more"),
    "undo": ("undo",),
    "redo": ("redo",),
    "find": ("search", "find"),
    "look": ("search", "find"),
    "rename": ("rename",),
    "duplicate": ("copy", "duplicate"),
    "close": ("close", "exit"),
    "quit": ("close", "exit", "quit"),
    "print": ("print",),
    "share": ("share",),
    "zoom": ("zoom",),
    "bold": ("bold",),
    "italic": ("italic",),
    "picture": ("image", "picture", "photo"),
    "photo": ("image", "picture", "photo"),
    "sort": ("sort",),
    "order": ("sort",),
    "arrange": ("sort", "arrange"),
    "layout": ("view", "layout"),
}

_WORD = re.compile(r"[a-z0-9]+")
_QUOTED = re.compile(r"[\"“”'‘’]([^\"“”'‘’]{1,60})[\"“”'‘’]")


def normalize(text: str) -> str:
    return " ".join(_WORD.findall(text.lower()))


def _stem(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def tokens(text: str, drop_stopwords: bool = True) -> list[str]:
    words = [_stem(w) for w in _WORD.findall(text.lower())]
    if drop_stopwords:
        words = [w for w in words if w not in STOPWORDS]
    return words


@dataclass
class Query:
    raw: str
    phrase: str  # normalized key phrase, e.g. "new folder"
    words: list[str]
    quoted: str | None = None
    role_hints: set[str] = field(default_factory=set)


@dataclass
class Candidate:
    element: Element
    score: float


def parse_query(question: str, role: str | None = None) -> Query:
    quoted_match = _QUOTED.search(question)
    quoted = normalize(quoted_match.group(1)) if quoted_match else None

    all_words = [_stem(w) for w in _WORD.findall(question.lower())]
    hints: set[str] = set()
    for w in all_words:
        hints.update(ROLE_HINTS.get(w, ()))
    if role:
        hints.add(role if role.endswith("Control") else f"{role}Control")

    words = quoted.split() if quoted else tokens(question)
    phrase = quoted or " ".join(words)
    return Query(question, phrase, words, quoted, hints)


def _expand(word: str) -> set[str]:
    out = {word}
    for syn in SYNONYMS.get(word, ()):
        out.update(tokens(syn, drop_stopwords=False))
    return out


def _word_match(qword: str, label_words: set[str]) -> bool:
    if _expand(qword) & label_words:
        return True
    # Forgive small typos and prefixes ("expor" ~ "export").
    for lw in label_words:
        if len(qword) >= 4 and len(lw) >= 4 and (lw.startswith(qword) or qword.startswith(lw)):
            return True
        if len(qword) >= 5 and SequenceMatcher(None, qword, lw).ratio() >= 0.85:
            return True
    return False


def score(query: Query, element: Element) -> float:
    label_norm = normalize(element.name)
    if not label_norm or not query.phrase:
        return 0.0

    if label_norm == query.phrase:
        base = 1.0
    else:
        label_words = tokens(element.name) or tokens(element.name, drop_stopwords=False)
        label_set = set(label_words)
        if not label_set:
            return 0.0
        matched_query = sum(1 for w in query.words if _word_match(w, label_set))
        query_cov = matched_query / len(query.words) if query.words else 0.0
        expanded_query: set[str] = set()
        for w in query.words:
            expanded_query |= _expand(w)
        covered_label = sum(1 for lw in label_words if lw in expanded_query or _word_match(lw, set(query.words)))
        label_cov = covered_label / len(label_words)
        fuzzy = SequenceMatcher(None, query.phrase, label_norm).ratio()
        base = 0.45 * label_cov + 0.35 * query_cov + 0.20 * fuzzy
        if matched_query == 0:
            base *= 0.5
        if query.quoted:
            base *= 0.85  # the user told us the exact words; reward only exact hits fully

    role = element.role
    if query.role_hints and role in query.role_hints:
        base += 0.08
    elif role in ACTIONABLE:
        base += 0.03
    elif role in PASSIVE:
        base -= 0.10
    if not element.enabled:
        base -= 0.05
    if len(label_norm) > 60:
        base -= 0.10  # long text is usually content, not a control
    return max(0.0, min(1.0, base))


def rank(query: Query, elements: Iterable[Element], limit: int = 50) -> list[Candidate]:
    scored = [Candidate(e, score(query, e)) for e in elements]
    scored = [c for c in scored if c.score > 0]
    # Higher score first; among ties prefer actionable, then larger hit areas.
    scored.sort(
        key=lambda c: (round(c.score, 3), c.element.role in ACTIONABLE, c.element.rect.width * c.element.rect.height),
        reverse=True,
    )
    return scored[:limit]
