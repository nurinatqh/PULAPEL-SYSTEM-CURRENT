import { createContext, useCallback, useContext, useMemo } from "react";
import { useSearchParams } from "react-router-dom";

const FilterContext = createContext(null);

// Every filter key any page's FilterBar can produce. Kept in one place so
// every page reads/writes the exact same set of URL query params — this is
// what makes filters carry over automatically when the user switches pages
// (e.g. pick "Kuantan" on the map, then jump to Analisis Aduan and it's
// already scoped to Kuantan).
const FILTER_KEYS = ["daerah", "kategori", "jenis_aduan", "start", "end", "carian"];

export function FilterProvider({ children }) {
  const [searchParams, setSearchParams] = useSearchParams();

  const filters = useMemo(() => {
    const f = {};
    for (const key of FILTER_KEYS) {
      const v = searchParams.get(key);
      if (v) f[key] = v;
    }
    return f;
  }, [searchParams]);

  // Mirrors useState's setter signature (accepts either a new object or an
  // updater function) so every existing page/component that calls
  // `setFilters({...})` or `setFilters((f) => ({...f, daerah: d}))` keeps
  // working unchanged, just now backed by the URL instead of local state.
  const setFilters = useCallback(
    (update) => {
      setSearchParams(
        (prev) => {
          const current = {};
          for (const key of FILTER_KEYS) {
            const v = prev.get(key);
            if (v) current[key] = v;
          }
          const next = typeof update === "function" ? update(current) : update;
          const params = new URLSearchParams(prev);
          for (const key of FILTER_KEYS) params.delete(key);
          Object.entries(next || {}).forEach(([k, v]) => {
            if (!FILTER_KEYS.includes(k)) return;
            if (v && v !== "Semua") params.set(k, v);
          });
          return params;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const value = useMemo(() => ({ filters, setFilters }), [filters, setFilters]);

  return <FilterContext.Provider value={value}>{children}</FilterContext.Provider>;
}

export function useFilters() {
  const ctx = useContext(FilterContext);
  if (!ctx) throw new Error("useFilters must be used within a FilterProvider");
  return ctx;
}
