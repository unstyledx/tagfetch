import { http, HttpResponse } from "msw/http"
import { delay } from "msw/utils/delay"
import { createClient, endpoint, type Endpoint, type Plugin } from "tagfetch"
import { retry } from "tagfetch/retry"
import { beforeEach, describe, expect, vi } from "vitest"
import { addTodo, listTodos } from "./endpoints.js"
import { baseURL } from "./handlers.js"
import { test } from "./test.js"

beforeEach(() => {
  vi.spyOn(Math, "random").mockReturnValue(0.5) // no randomness: exactly 1 and 2 seconds
  return () => vi.restoreAllMocks()
})

describe("what is tried again", () => {
  async function callUntilDone(
    endpoint: Endpoint,
    input: object,
    options: Parameters<typeof retry>[0],
    clock: { tick: (ms: number) => Promise<unknown> },
    before: Plugin[] = [],
  ) {
    const client = createClient({ baseURL, plugins: [...before, retry(options)] })
    const result = client.fetch(endpoint, input).catch((error) => error)
    let done = false
    result.then(() => (done = true))
    while (!done) {
      await clock.tick(50)
      await new Promise((resolve) => setImmediate(resolve)) // lets the fake server answer
    }
    return result
  }

  test.for([429, 500, 503])("a GET with status %i", async (status, { server, sent, clock }) => {
    server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status })))
    await expect(callUntilDone(listTodos, {}, {}, clock)).resolves.toMatchObject({ name: "HttpError", status })
    expect(sent).toHaveLength(3)
  })

  test("a GET with a network error", async ({ server, sent, clock }) => {
    server.use(http.get(`${baseURL}/todos`, () => HttpResponse.error()))
    await expect(callUntilDone(listTodos, {}, {}, clock)).resolves.toMatchObject({ name: "NetworkError" })
    expect(sent).toHaveLength(3)
  })

  test.for([400, 401, 404, 409, 499])("not a GET with status %i", async (status, { server, sent, clock }) => {
    server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status })))
    await expect(callUntilDone(listTodos, {}, {}, clock)).resolves.toMatchObject({ status })
    expect(sent).toHaveLength(1)
  })

  test("not a GET that timed out", async ({ server, sent }) => {
    server.use(http.get(`${baseURL}/todos`, () => delay("infinite")))
    const client = createClient({ baseURL, timeout: 20, plugins: [retry()] })
    await expect(client.fetch(listTodos)).rejects.toMatchObject({ name: "TimeoutError" })
    expect(sent).toHaveLength(1)
  })

  test("any method that reads, but never a save", async ({ server, sent, clock }) => {
    server.use(http.all(`${baseURL}/*`, () => new HttpResponse(null, { status: 500 })))
    await callUntilDone(addTodo, { body: { title: "x" } }, {}, clock)
    expect(sent).toEqual(["POST /todos"])
    for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      sent.length = 0
      await callUntilDone(endpoint(method, "/search", { tags: ["search"] }), {}, { times: 1 }, clock)
      expect(sent).toEqual([`${method} /search`, `${method} /search`])
    }
  })

  test("inside a plugin of your own", async ({ server, sent }) => {
    server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500, headers: { "Retry-After": "0" } })))
    const own: Plugin = { name: "own", handle: (request, next) => retry({ times: 1 }).handle(request, next) }
    await expect(createClient({ baseURL, plugins: [own] }).fetch(listTodos)).rejects.toMatchObject({ status: 500 })
    expect(sent).toHaveLength(2)
  })

  test("a request that a plugin before it has built anew", async ({ server, sent, clock }) => {
    server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500 })))
    const rebuilds: Plugin = {
      name: "rebuilds",
      handle: ({ url, method, headers, signal, endpoint, baseURL }, next) =>
        next({ url, method, headers, signal, endpoint, baseURL }),
    }
    await callUntilDone(listTodos, {}, { times: 1 }, clock, [rebuilds])
    expect(sent).toHaveLength(2)
  })
})

// Millisecond checks need a transport that answers at once. A real fetch takes a few event loop turns.
describe("how long it waits", () => {
  const setup = (headers?: Record<string, string>, options?: Parameters<typeof retry>[0]) => {
    const transport = vi.fn(async () => new Response(null, { status: 503, headers }))
    const client = createClient({ baseURL, transport, plugins: [retry(options)] })
    return { client, transport }
  }

  test("about 1 second, then 2, then 4", async ({ clock }) => {
    const { client, transport } = setup({}, { times: 3 })
    const result = client.fetch(listTodos).catch((error) => error)
    for (const [index, wait] of [1000, 2000, 4000].entries()) {
      await clock.tick(wait - 1)
      expect(transport).toHaveBeenCalledTimes(index + 1)
      await clock.tick(1)
      expect(transport).toHaveBeenCalledTimes(index + 2)
    }
    await expect(result).resolves.toMatchObject({ status: 503 })
  })

  test.for([
    [0, 800],
    [0.9999, 1200],
  ] as const)("random %d gives %i ms", async ([random, wait], { clock }) => {
    vi.mocked(Math.random).mockReturnValue(random)
    const { client, transport } = setup()
    client.fetch(listTodos).catch(() => {})
    await clock.tick(wait - 2)
    expect(transport).toHaveBeenCalledTimes(1)
    await clock.tick(2)
    expect(transport).toHaveBeenCalledTimes(2)
  })

  test("what Retry-After says, in seconds or as a date", async ({ clock }) => {
    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"))
    const dates = [
      "Fri, 01 Jan 2027 00:00:20 GMT",
      "01 Jan 2027 00:00:30 GMT",
      "Fri, 01 Jan 2027 00:00:40 +0000",
    ]
    for (const value of ["10", ...dates]) {
      const { client, transport } = setup({ "Retry-After": value }, { times: 1 })
      client.fetch(listTodos).catch(() => {})
      await clock.tick(9999)
      expect(transport).toHaveBeenCalledTimes(1)
      await clock.tick(1)
      expect(transport).toHaveBeenCalledTimes(2)
    }
  })

  test("the usual time when Retry-After makes no sense", async ({ clock }) => {
    const { client, transport } = setup({ "Retry-After": "soon" })
    client.fetch(listTodos).catch(() => {})
    await clock.tick(1000)
    expect(transport).toHaveBeenCalledTimes(2)
  })

  test("no longer than until you cancel", async ({ clock }) => {
    const { client, transport } = setup()
    const controller = new AbortController()
    const result = client.fetch(listTodos, {}, { signal: controller.signal }).catch((error) => error)
    await clock.tick(500)
    controller.abort()
    await expect(result).resolves.toMatchObject({ name: "AbortError" })
    expect(vi.getTimerCount()).toBe(0)
    expect(transport).toHaveBeenCalledTimes(1)
  })
})

test("the plugin has a name", () => {
  expect(retry().name).toBe("retry")
})
