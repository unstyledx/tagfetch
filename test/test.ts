import { setupServer, type SetupServer } from "msw/node"
import { createClient, type Client } from "tagfetch"
import { expect, test as base, vi } from "vitest"
import { baseURL, handlers } from "./handlers.js"

interface Fixtures {
  /** The fake server. A request without a handler fails the test. */
  server: SetupServer
  /** Every request that reached the server, such as "GET /todos?page=1". */
  sent: string[]
  /** A new client for every test. */
  client: Client
  /** A clock that only moves when the test says so: `await clock.tick(30_000)`. */
  clock: { tick: (ms: number) => Promise<unknown> }
}

export const test = base.extend<Fixtures>({
  sent: async ({}, use) => use([]),

  server: [
    async ({ sent }, use) => {
      const unhandled: string[] = []
      const server = setupServer(...handlers)
      server.events.on("request:start", ({ request }) => {
        const { pathname, search } = new URL(request.url)
        sent.push(`${request.method} ${pathname}${search}`)
      })
      server.events.on("request:unhandled", ({ request }) => {
        unhandled.push(`${request.method} ${request.url}`)
      })
      server.listen({ onUnhandledFrame: "error" })
      await use(server)
      server.close()
      expect(unhandled, "requests without a handler").toEqual([])
    },
    { auto: true },
  ],

  client: async ({}, use) => {
    const client = createClient({ baseURL })
    await use(client)
    client.clear()
  },

  clock: async ({}, use) => {
    // The fake server needs the rest of the timers to be real.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
    await use({ tick: (ms) => vi.advanceTimersByTimeAsync(ms) })
    vi.useRealTimers()
  },
})
