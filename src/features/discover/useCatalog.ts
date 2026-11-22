// The catalog's network state: the result list, the detail of the selected
// entry, and the text of one of its files. Each hook ignores answers that
// arrive after the question changed.

import { useCallback, useEffect, useRef, useState } from "react";
import {
  type CatalogCompanionFile,
  type CatalogDetail,
  type CatalogItem,
  type CatalogKind,
  errorText,
  fetchCatalogDetail,
  fetchCompanionPreview,
  popularCatalog,
  searchCatalog,
} from "../../lib/api";

const SEARCH_DELAY_MS = 350;
const MIN_QUERY = 2;
/** Previews kept in memory. Oldest out first, so browsing never grows without bound. */
const MAX_CACHED = 24;

function remember<V>(cache: Map<string, V>, key: string, value: V) {
  if (cache.size >= MAX_CACHED) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.set(key, value);
}

export interface CatalogResults {
  items: CatalogItem[];
  /** True while a request is out. */
  loading: boolean;
  /** What went wrong online. Results from the sources that did answer are still listed. */
  error: string | null;
  /** `popular` when nothing was typed, `search` otherwise. */
  mode: "popular" | "search";
  /** Ask again with the same question. */
  retry: () => void;
}

/**
 * Results for a query: the most installed entries while the query is empty,
 * search results once two characters are typed. Typing is debounced.
 */
export function useCatalogResults(kind: CatalogKind, query: string, includeGithub: boolean): CatalogResults {
  const trimmed = query.trim();
  const mode = trimmed.length >= MIN_QUERY ? "search" : "popular";
  const [state, setState] = useState<{ items: CatalogItem[]; loading: boolean; error: string | null }>({
    items: [],
    loading: true,
    error: null,
  });
  const [attempt, setAttempt] = useState(0);
  const sequence = useRef(0);

  useEffect(() => {
    const current = ++sequence.current;
    setState((before) => ({ ...before, loading: true, error: null }));
    const request = () =>
      (mode === "search" ? searchCatalog(kind, trimmed, includeGithub) : popularCatalog(kind))
        .then((result) => {
          if (current === sequence.current) {
            setState({ items: result.items, loading: false, error: result.onlineError });
          }
        })
        .catch((error: unknown) => {
          if (current === sequence.current) {
            setState({ items: [], loading: false, error: errorText(error) });
          }
        });
    // The popular list is one cached request: no need to wait for typing to settle.
    const timer = window.setTimeout(() => void request(), mode === "search" ? SEARCH_DELAY_MS : 0);
    return () => window.clearTimeout(timer);
  }, [kind, trimmed, includeGithub, mode, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { ...state, mode, retry };
}

export interface DetailState {
  detail: CatalogDetail | null;
  loading: boolean;
  error: string | null;
}

/** The full definition of the selected entry: its Markdown or hook, and the files beside it. */
export function useCatalogDetail(item: CatalogItem | null): DetailState {
  const cache = useRef(new Map<string, CatalogDetail>());
  const [state, setState] = useState<DetailState & { id: string | null }>({ id: null, detail: null, loading: false, error: null });

  useEffect(() => {
    if (!item) {
      return;
    }
    const cached = cache.current.get(item.id);
    if (cached) {
      setState({ id: item.id, detail: cached, loading: false, error: null });
      return;
    }
    let cancelled = false;
    setState({ id: item.id, detail: null, loading: true, error: null });
    fetchCatalogDetail(item)
      .then((detail) => {
        remember(cache.current, item.id, detail);
        if (!cancelled) {
          setState({ id: item.id, detail, loading: false, error: null });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ id: item.id, detail: null, loading: false, error: errorText(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [item]);

  // Between a new selection and its effect, the state still belongs to the previous entry.
  if (!item || state.id !== item.id) {
    return { detail: null, loading: item !== null, error: null };
  }
  return state;
}

export interface FileTexts {
  /** The text of the file being shown, or null while it loads or when the main file is shown. */
  text: string | null;
  loading: boolean;
  error: string | null;
  /** Fetch a file's text, from memory when it was fetched before. */
  load: (file: CatalogCompanionFile) => Promise<string>;
}

/** The text of the files that come with a skill, fetched when one is opened or installed. */
export function useCompanionText(file: CatalogCompanionFile | null): FileTexts {
  const cache = useRef(new Map<string, string>());
  const [state, setState] = useState<{ url: string | null; text: string | null; loading: boolean; error: string | null }>({
    url: null,
    text: null,
    loading: false,
    error: null,
  });

  const load = useCallback(async (wanted: CatalogCompanionFile): Promise<string> => {
    const cached = cache.current.get(wanted.downloadUrl);
    if (cached !== undefined) {
      return cached;
    }
    const text = await fetchCompanionPreview(wanted.downloadUrl);
    remember(cache.current, wanted.downloadUrl, text);
    return text;
  }, []);

  useEffect(() => {
    if (!file) {
      return;
    }
    let cancelled = false;
    setState({ url: file.downloadUrl, text: null, loading: true, error: null });
    load(file)
      .then((text) => {
        if (!cancelled) {
          setState({ url: file.downloadUrl, text, loading: false, error: null });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({ url: file.downloadUrl, text: null, loading: false, error: errorText(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [file, load]);

  if (!file || state.url !== file.downloadUrl) {
    return { text: null, loading: file !== null, error: null, load };
  }
  return { text: state.text, loading: state.loading, error: state.error, load };
}
