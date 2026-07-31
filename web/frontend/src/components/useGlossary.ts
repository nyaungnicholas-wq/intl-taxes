import { useEffect, useState } from "react";
import { getGlossary, type GlossaryTerm } from "../lib/api";

// Module-level memo of the resolved list so every hook instance shares the same
// array reference once it has loaded (and re-mounts get it synchronously).
let _loaded: GlossaryTerm[] | null = null;

export interface UseGlossaryResult {
  terms: GlossaryTerm[];
  loading: boolean;
}

/**
 * Load the tax glossary exactly once (the underlying `getGlossary()` caches the
 * request). Returns the term list and a loading flag. Failures resolve to an
 * empty list so the UI degrades to plain text — glossary hovercards are an
 * enhancement, never a blocker.
 */
export function useGlossary(): UseGlossaryResult {
  const [terms, setTerms] = useState<GlossaryTerm[]>(() => _loaded ?? []);
  const [loading, setLoading] = useState(_loaded === null);

  useEffect(() => {
    if (_loaded !== null) return; // already resolved this session
    let alive = true;
    void getGlossary()
      .then((list) => {
        _loaded = list;
        if (alive) {
          setTerms(list);
          setLoading(false);
        }
      })
      .catch(() => {
        // Degrade gracefully: no glossary → render plain text.
        _loaded = [];
        if (alive) {
          setTerms([]);
          setLoading(false);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  return { terms, loading };
}
