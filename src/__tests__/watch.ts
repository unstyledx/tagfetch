import type { Client, Endpoint } from "tagfetch"
import { vi } from "vitest"
import type { createCache } from "../cache.js"

export function watch(client: Client, endpoint: Endpoint, input = {}) {
  const cache = client as Client & ReturnType<typeof createCache>
  const key = cache.keyOf(endpoint, input)
  const stop = cache.subscribe(key, { endpoint, input }, () => {})
  return {
    stop,
    get state() {
      return cache.stateOf(key)
    },
    shows: (data: unknown) =>
      vi.waitFor(() => {
        const shown = cache.stateOf(key).data
        if (JSON.stringify(shown) !== JSON.stringify(data)) throw new Error(`Shows ${JSON.stringify(shown)}`)
      }),
  }
}
