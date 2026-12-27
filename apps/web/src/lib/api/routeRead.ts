// Owner- and parameter-keyed presentation reads may complete after an observer
// unmounts. React Query reuses that promise across StrictMode remounts and route
// navigation. Explicit invalidation still overrides the short freshness window.
// Do not use for mutation previews, execution authority, or revision validation.
export const routeRead = <T>(read: () => Promise<T>) => ({
  queryFn: read,
  staleTime: 30_000,
  retry: false as const,
});
