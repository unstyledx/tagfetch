import { http, HttpResponse } from "msw/http"
import { createClient, endpoint, type } from "tagfetch"
import { describe, expect, vi } from "vitest"
import { z } from "zod"
import { addTodo, getTodo, listTodos, updateTodo } from "./endpoints.js"
import { todos } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { test } from "./test.js"
import { holdBack, watch } from "./watch.js"

const item = endpoint("GET", "/items/:id")
const item1 = { path: { id: 1 } }
const anyItem = http.get(`${baseURL}/items/:id`, ({ params }) => HttpResponse.json(params.id))

describe("sharing", () => {
  test("calls for the same data at the same time send one request", async ({ client, sent }) => {
    const screen = watch(client, listTodos)
    const results = await Promise.all([client.fetch(listTodos), client.fetch(listTodos, { query: {} })])
    expect(results).toEqual([todos, todos])
    expect(screen.state).toEqual({ data: todos, error: undefined, isLoading: false })
    expect(sent).toEqual(["GET /todos"])
  })

  test("the order of query values doesn't matter, but the values do", async ({ client, server, sent }) => {
    server.use(http.get(`${baseURL}/search`, () => HttpResponse.json([])))
    const search = endpoint("GET", "/search", { query: type<{ a?: number; b?: number }>() })
    await client.fetch(search, { query: { a: 1, b: 2 } })
    await client.fetch(search, { query: { b: 2, a: 1 } })
    await client.fetch(search, { query: { a: 2, b: 1 } })
    expect(sent).toEqual(["GET /search?a=1&b=2", "GET /search?a=2&b=1"])
  })

  test("values that only a schema can turn into text are still told apart", async ({ client, server, sent }) => {
    server.use(http.get(`${baseURL}/report`, ({ request }) => HttpResponse.json(request.url)))
    const day = z.date().transform((date) => date.toISOString().slice(0, 10))
    const report = endpoint("GET", "/report", { query: z.object({ from: day }) })
    await client.fetch(report, { query: { from: new Date("2026-01-01") } })
    await client.fetch(report, { query: { from: new Date("2026-02-02") } })
    expect(sent).toEqual(["GET /report?from=2026-01-01", "GET /report?from=2026-02-02"])
    client.invalidate({ url: "/report" })
    await client.fetch(report, { query: { from: new Date("2026-02-02") } })
    expect(sent).toHaveLength(3)
  })

  test("`key` separates data that has the same URL", async ({ server, sent }) => {
    let language = "en"
    const client = createClient({
      baseURL,
      plugins: [
        {
          name: "language",
          handle(request, next) {
            const headers = new Headers(request.headers)
            headers.set("Accept-Language", language)
            return next({ ...request, headers })
          },
        },
      ],
    })
    const greeting = endpoint("GET", "/greeting", { key: () => language })
    server.use(
      http.get(`${baseURL}/greeting`, ({ request }) => HttpResponse.json(request.headers.get("Accept-Language"))),
    )
    await expect(client.fetch(greeting)).resolves.toBe("en")
    language = "hi"
    await expect(client.fetch(greeting)).resolves.toBe("hi")
    language = "en"
    await expect(client.fetch(greeting)).resolves.toBe("en")
    expect(sent).toHaveLength(2)
  })

  test("two clients share nothing", async ({ client, sent }) => {
    await client.fetch(listTodos)
    await createClient({ baseURL }).fetch(listTodos)
    expect(sent).toHaveLength(2)
  })

  test("saves are never cached or shared", async ({ client, sent }) => {
    await Promise.all([
      client.fetch(addTodo, { body: { title: "a" } }),
      client.fetch(addTodo, { body: { title: "a" } }),
    ])
    expect(sent).toHaveLength(2)
  })
})

describe("freshness", () => {
  test("data is used for 30 seconds, then a new request is sent", async ({ client, sent, clock }) => {
    await client.fetch(listTodos)
    await clock.tick(29_999)
    await client.fetch(listTodos)
    expect(sent).toHaveLength(1)
    await clock.tick(1)
    await client.fetch(listTodos)
    expect(sent).toHaveLength(2)
  })

  test("a screen that opens later shows old data at once and refetches behind it", async ({ client, server, clock }) => {
    await client.fetch(listTodos)
    await clock.tick(30_000)
    const list = holdBack(server, "/todos")
    const screen = watch(client, listTodos)
    expect(screen.state).toEqual({ data: todos, error: undefined, isLoading: false })
    await list.arrived(1)
  })

  test("an endpoint can set its own time", async ({ client, server, sent }) => {
    server.use(http.get(`${baseURL}/price`, () => HttpResponse.json(1)))
    const price = endpoint("GET", "/price", { freshFor: 0 })
    await client.fetch(price)
    await client.fetch(price)
    expect(sent).toHaveLength(2)
  })

  test("failed calls and wrong data are never cached", async ({ client, server, sent }) => {
    server.use(http.get(`${baseURL}/items/1`, () => new HttpResponse(null, { status: 500 }), { once: true }), anyItem)
    await expect(client.fetch(item, item1)).rejects.toMatchObject({ status: 500 })
    expect(client.getData(item, item1)).toBeUndefined()
    await expect(client.fetch(item, item1)).resolves.toBe("1")

    const numeric = endpoint("GET", "/items/:id", {
      key: () => "numeric",
      response: {
        "~standard": { version: 1, vendor: "test", validate: () => ({ issues: [{ message: "not a number" }] }) },
      },
    })
    await expect(client.fetch(numeric, item1)).rejects.toMatchObject({ name: "ValidationError" })
    expect(client.getData(numeric, item1)).toBeUndefined()
    expect(sent).toHaveLength(3)
  })

  test("when a background refetch fails, the old data stays next to the error", async ({ client, server }) => {
    const screen = watch(client, listTodos)
    await screen.shows(todos)
    server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500 })))
    client.invalidate({ tag: "todos" })
    await vi.waitFor(() => expect(screen.state.error).toMatchObject({ status: 500 }))
    expect(screen.state).toMatchObject({ data: todos, isLoading: false })
  })
})

describe("invalidating", () => {
  test("by tag refetches what is on screen now, and the rest when it is needed", async ({ client, sent }) => {
    const screen = watch(client, listTodos)
    await client.fetch(getTodo, item1)
    await screen.shows(todos)
    sent.length = 0

    client.invalidate({ tag: "todos" })
    await vi.waitFor(() => expect(sent).toEqual(["GET /todos"]))
    await client.fetch(getTodo, item1)
    expect(sent).toEqual(["GET /todos", "GET /todos/1"])
  })

  test("by a tag made from the input only touches that entry", async ({ client, sent }) => {
    await client.fetch(getTodo, { path: { id: 1 } })
    await client.fetch(getTodo, { path: { id: 2 } })
    sent.length = 0
    client.invalidate({ tag: "todo:2" })
    await client.fetch(getTodo, { path: { id: 1 } })
    await client.fetch(getTodo, { path: { id: 2 } })
    expect(sent).toEqual(["GET /todos/2"])
  })

  test("by URL covers every page of it and nothing below it", async ({ client, sent }) => {
    await client.fetch(listTodos, { query: { page: 1 } })
    await client.fetch(listTodos, { query: { page: 2 } })
    await client.fetch(getTodo, item1)
    sent.length = 0
    client.invalidate({ url: "/todos" })
    await client.fetch(listTodos, { query: { page: 1 } })
    await client.fetch(listTodos, { query: { page: 2 } })
    await client.fetch(getTodo, item1)
    expect(sent).toEqual(["GET /todos?page=1", "GET /todos?page=2"])
  })

  test("by URL works with characters that path values encode", async ({ client, server, sent }) => {
    server.use(anyItem)
    await client.fetch(item, { path: { id: "a@b.test" } })
    client.invalidate({ url: "/items/a@b.test" })
    await client.fetch(item, { path: { id: "a@b.test" } })
    expect(sent).toHaveLength(2)
  })

  test("a URL with a query is a mistake, not a silent miss", ({ client }) => {
    expect(() => client.invalidate({ url: "/todos?page=1" })).toThrow('must not contain "?"')
  })

  test("a save invalidates its tags only when it works", async ({ client, server, sent }) => {
    const screen = watch(client, listTodos)
    await screen.shows(todos)
    server.use(http.post(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500 }), { once: true }))

    await expect(client.fetch(addTodo, { body: { title: "a" } })).rejects.toThrow()
    expect(sent).toEqual(["GET /todos", "POST /todos"])
    await client.fetch(addTodo, { body: { title: "a" } })
    await vi.waitFor(() => expect(sent).toEqual(["GET /todos", "POST /todos", "POST /todos", "GET /todos"]))
  })

  test("an answer from before the invalidation doesn't count", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const screen = watch(client, listTodos)
    await list.arrived(1)
    client.invalidate({ tag: "todos" })
    await list.answer(1, ["new"])
    await list.answer(0, ["old"])
    expect(screen.state.data).toEqual(["new"])
  })
})

describe("requests that nobody needs", () => {
  test("are cancelled when the last screen closes", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const first = watch(client, listTodos)
    const second = watch(client, listTodos)
    await list.arrived(1)
    first.stop()
    await Promise.resolve()
    expect(list.signals[0]!.aborted).toBe(false)
    second.stop()
    await vi.waitFor(() => expect(list.signals[0]!.aborted).toBe(true))

    const again = watch(client, listTodos)
    await list.answer(1, ["new"])
    expect(again.state.data).toEqual(["new"])
  })

  test("go on while a client.fetch still waits for them", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const screen = watch(client, listTodos)
    const result = client.fetch(listTodos)
    screen.stop()
    await list.answer(0, ["data"])
    await expect(result).resolves.toEqual(["data"])
    expect(list.count).toBe(1)
  })

  test("cancelling a call doesn't stop a request that a screen needs", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const screen = watch(client, listTodos)
    const controller = new AbortController()
    const call = client.fetch(listTodos, {}, { signal: controller.signal })
    await list.arrived(1)
    controller.abort()
    await expect(call).rejects.toMatchObject({ name: "AbortError" })
    await list.answer(0, ["data"])
    expect(screen.state.data).toEqual(["data"])
  })

  test("cancelling one call leaves the others alone", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const controller = new AbortController()
    const cancelled = client.fetch(listTodos, {}, { signal: controller.signal })
    const other = client.fetch(listTodos)
    await list.arrived(1)
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" })
    await list.answer(0, ["data"])
    await expect(other).resolves.toEqual(["data"])
  })
})

describe("clear", () => {
  test("a late answer from the old user can't fill the cache or reach a new call", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const oldCall = client.fetch(listTodos)
    await list.arrived(1)
    client.clear()
    const newCall = client.fetch(listTodos)
    await list.answer(1, ["new user"])
    await list.answer(0, ["old user"])
    await expect(newCall).resolves.toEqual(["new user"])
    await expect(oldCall).resolves.toEqual(["old user"])
    expect(client.getData(listTodos)).toEqual(["new user"])
  })

  test("what is on screen loses its data at once and loads again", async ({ client, server }) => {
    const screen = watch(client, listTodos)
    await screen.shows(todos)
    const list = holdBack(server, "/todos")
    client.clear()
    expect(screen.state).toEqual({ data: undefined, error: undefined, isLoading: true })
    await list.answer(0, ["new user"])
    expect(screen.state.data).toEqual(["new user"])
  })

  test("a late answer to a call can't reach the screen either", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const screen = watch(client, listTodos)
    const oldCall = client.fetch(listTodos) // this keeps the request alive after the clear
    await list.arrived(1)
    client.clear()
    await list.answer(0, ["old user"])
    await expect(oldCall).resolves.toEqual(["old user"])
    expect(screen.state).toEqual({ data: undefined, error: undefined, isLoading: true })
    await list.answer(1, ["new user"])
    expect(screen.state.data).toEqual(["new user"])
  })

  test("a failed save can't bring back the old user's data", async ({ client, server }) => {
    const screen = watch(client, getTodo, item1)
    await screen.shows(todos[0])
    const save = holdBack(server, "/todos/1", "patch")
    const saving = client
      .fetch(updateTodo, { path: { id: 1 }, body: { done: true } }, {
        optimistic: (cache) => cache.setData(getTodo, item1, (todo) => ({ ...todo, done: true })),
      })
      .catch((error) => error)
    await save.arrived(1)

    server.use(http.get(`${baseURL}/todos/1`, () => HttpResponse.json("new user")))
    client.clear()
    await screen.shows("new user")
    await save.answer(0, null, 500)
    await expect(saving).resolves.toMatchObject({ status: 500 })
    await screen.shows("new user")
  })
})

describe("dropping", () => {
  test("unused data goes after 5 minutes, and using it starts the time again", async ({ client, clock }) => {
    await client.fetch(listTodos)
    await clock.tick(299_999)
    expect(client.getData(listTodos)).toEqual(todos)
    await clock.tick(299_999)
    expect(client.getData(listTodos)).toEqual(todos)
    await clock.tick(300_000)
    expect(client.getData(listTodos)).toBeUndefined()
  })

  test("data on screen stays however long that takes", async ({ client, clock }) => {
    const screen = watch(client, listTodos)
    await client.fetch(listTodos)
    await clock.tick(3_600_000)
    expect(screen.state.data).toEqual(todos)
    screen.stop()
    await clock.tick(300_000)
    expect(client.getData(listTodos)).toBeUndefined()
  })

  test("a screen that opens on cached data keeps it", async ({ client, clock }) => {
    await client.fetch(listTodos)
    await clock.tick(20_000)
    const screen = watch(client, listTodos)
    await clock.tick(300_000)
    expect(screen.state.data).toEqual(todos)
  })

  test("invalidating unused data doesn't keep it longer", async ({ client, clock }) => {
    await client.fetch(listTodos)
    await clock.tick(200_000)
    client.invalidate({ tag: "todos" })
    await clock.tick(100_000)
    expect(client.getData(listTodos)).toBeUndefined()
  })

  test("keepFor: 0 drops data as soon as nobody uses it, and Infinity keeps it", async ({ client, server, clock }) => {
    server.use(anyItem)
    const once = endpoint("GET", "/items/:id", { keepFor: 0 })
    const always = endpoint("GET", "/items/:id", { keepFor: Infinity })
    await client.fetch(once, { path: { id: 1 } })
    await client.fetch(always, { path: { id: 2 } })
    await clock.tick(0)
    expect(client.getData(once, { path: { id: 1 } })).toBeUndefined()
    await clock.tick(10_000_000)
    expect(client.getData(always, { path: { id: 2 } })).toBe("2")
  })
})

describe("maxEntries", () => {
  const load = async (client: ReturnType<typeof createClient>, ...ids: number[]) => {
    for (const id of ids) await client.fetch(item, { path: { id } })
  }
  const cached = (client: ReturnType<typeof createClient>, ...ids: number[]) =>
    ids.filter((id) => client.getData(item, { path: { id } }) !== undefined)

  test("the entry used longest ago goes first", async ({ server }) => {
    server.use(anyItem)
    const client = createClient({ baseURL, maxEntries: 3 })
    await load(client, 1, 2, 3)
    client.getData(item, { path: { id: 1 } }) // now 2 is the oldest
    await load(client, 4)
    expect(cached(client, 1, 2, 3, 4)).toEqual([1, 3, 4])
  })

  test("also counts data that screens loaded, and data that was loaded together", async ({ server }) => {
    server.use(anyItem)
    const client = createClient({ baseURL, maxEntries: 2 })
    await Promise.all([1, 2, 3, 4].map((id) => client.fetch(item, { path: { id } })))
    expect(cached(client, 1, 2, 3, 4)).toHaveLength(2)

    const screens = [5, 6].map((id) => watch(client, item, { path: { id } }))
    await screens[0]!.shows("5")
    await screens[1]!.shows("6")
    expect(cached(client, 1, 2, 3, 4, 5, 6)).toEqual([5, 6])
  })

  test("is 500 unless you change it", async ({ server }) => {
    server.use(anyItem)
    const client = createClient({ baseURL, transport: async () => Response.json(1) })
    const ids = Array.from({ length: 501 }, (_, id) => id + 1)
    await load(client, ...ids)
    expect(cached(client, ...ids)).toEqual(ids.slice(1))
  })

  test("never drops what is on screen or loading, and goes over the limit instead", async ({ server }) => {
    server.use(anyItem)
    const client = createClient({ baseURL, maxEntries: 1 })
    const screens = [1, 2].map((id) => watch(client, item, { path: { id } }))
    await screens[0]!.shows("1")
    await screens[1]!.shows("2")
    const running = holdBack(server, "/items/3")
    const third = client.fetch(item, { path: { id: 3 } })
    await running.arrived(1)
    await load(client, 4)
    const shared = client.fetch(item, { path: { id: 3 } })
    await running.answer(0, "3")
    await expect(Promise.all([third, shared])).resolves.toEqual(["3", "3"])
    expect(running.count).toBe(1)
    expect(cached(client, 1, 2)).toEqual([1, 2])
    expect(screens.map((screen) => screen.state.data)).toEqual(["1", "2"])
  })
})

test("a wrong path value is an error of that call only", async ({ client, sent }) => {
  const screen = watch(client, getTodo, { path: { id: undefined } })
  await vi.waitFor(() =>
    expect(screen.state).toMatchObject({
      isLoading: false,
      error: { name: "ValidationError", message: 'Missing path value "id" for GET /todos/:id' },
    }),
  )
  expect(sent).toEqual([])
})
