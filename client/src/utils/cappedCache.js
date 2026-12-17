// Insert/refresh key, then evict oldest entries (Map keeps insertion order) beyond max.
export function setCapped(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
  return map;
}

// Share one in-flight/finished fetch per url. Failures (null/throw) are dropped so a retry works.
export function cachedFetchJson(cache, url, fetcher, max = 50) {
  const hit = cache.get(url);
  if (hit) return hit;
  const p = Promise.resolve()
    .then(() => fetcher(url))
    .then((json) => {
      if (json == null) cache.delete(url);
      return json ?? null;
    })
    .catch(() => {
      cache.delete(url);
      return null;
    });
  setCapped(cache, url, p, max);
  return p;
}
