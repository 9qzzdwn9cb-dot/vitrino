/** Même règle que le backend (agents/outreach.py OPT_OUT_RE) : détection LARGE de l'opposition (CLAUDE.md §7). */
export const OPT_OUT_RE =
  /\bstop\b|\barr[eê]te[zr]?\b|d[ée]sinscri|d[ée]sabonn|ne\s+(plus|pas)\s+(me\s+|nous\s+)?(contacter|[ée]crire|d[ée]ranger)|ne\s+(m'|me\s+|nous\s+)\s*\w+\s+plus|pas\s+int[ée]ress[ée]/i;
