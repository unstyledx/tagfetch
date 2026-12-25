import { http, HttpResponse } from "msw/http"
import { createClient, endpoint, type, type Client } from "tagfetch"
import { describe, expect, vi } from "vitest"
import { z } from "zod"
import { addTodo, getTodo, listTodos, updateTodo } from "./endpoints.js"
import { todos, type Todo } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { holdBack } from "./hold-back.js"
import { test } from "./test.js"
import { watch } from "./watch.js"

const item = endpoint("GET", "/items/:id")
const item1 = { path: { id: 1 } }
const anyItem = http.get(`${baseURL}/items/:id`, ({ params }) => HttpResponse.json(params.id))

const [milk] = todos as [Todo]

const save = (client: Client, change: Partial<Omit<Todo, "id">>) =>
  client.fetch(
    updateTodo,
    { ...item1, body: change },
    { optimistic: (cache, { path, body }) => cache.setData(getTodo, { path }, (todo) => ({ ...todo, ...body })) },
  )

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

  test("`key` keeps data apart even when its text says undefined", async ({ client, server, sent }) => {
    server.use(anyItem)
    await client.fetch(item, item1)
    await client.fetch(endpoint("GET", "/items/:id", { key: () => "undefined" }), item1)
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

  test("a screen that opens on fresh data sends nothing", async ({ client, sent }) => {
    await client.fetch(listTodos)
    watch(client, listTodos)
    await client.fetch(listTodos)
    expect(sent).toHaveLength(1)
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

  test("a call after a failure tries again, and the screen gets its answer", async ({ client, server }) => {
    server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500 }), { once: true }))
    const screen = watch(client, listTodos)
    await vi.waitFor(() => expect(screen.state.error).toMatchObject({ status: 500 }))
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
    expect(screen.state).toEqual({ data: todos, error: undefined, isLoading: false })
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

  test("one shared tag is enough, and data without tags is left alone", async ({ client, server, sent }) => {
    server.use(anyItem, http.patch(`${baseURL}/items/:id`, () => HttpResponse.json(null)))
    await client.fetch(getTodo, item1) // tagged "todos" and "todo:1"
    await client.fetch(item, item1)
    await client.fetch(addTodo, { body: { title: "a" } }) // invalidates only "todos"
    await client.fetch(endpoint("PATCH", "/items/:id"), item1) // invalidates nothing
    sent.length = 0
    await client.fetch(getTodo, item1)
    await client.fetch(item, item1)
    expect(sent).toEqual(["GET /todos/1"])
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
    expect(client.getData(listTodos)).toEqual(["data"])
    expect(list.count).toBe(1)
  })

  test("are cancelled after an invalidation too, once the last call that waits gives up", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const [first, second] = [new AbortController(), new AbortController()]
    const calls = [first, second].map(({ signal }) => client.fetch(listTodos, {}, { signal }).catch((error) => error))
    await list.arrived(1)
    client.invalidate({ tag: "todos" })
    first.abort()
    await calls[0]
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(list.signals[0]!.aborted).toBe(false)
    second.abort()
    await vi.waitFor(() => expect(list.signals[0]!.aborted).toBe(true))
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
    const update = vi.fn()
    client.setData(listTodos, {}, update)
    expect(update).not.toHaveBeenCalled()
    await list.answer(0, ["new user"])
    expect(screen.state.data).toEqual(["new user"])
  })

  test("cancels what is loading for a screen", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    watch(client, listTodos)
    await list.arrived(1)
    client.clear()
    await vi.waitFor(() => expect(list.signals[0]!.aborted).toBe(true))
  })

  test("leaves no timer that holds on to the old data", async ({ clock: _ }) => {
    const client = createClient({ baseURL, transport: async () => Response.json("data") })
    await client.fetch(listTodos)
    expect(vi.getTimerCount()).toBe(1)
    client.clear()
    expect(vi.getTimerCount()).toBe(0)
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

  test("a save of the old user doesn't touch one of the new user", async ({ client, server }) => {
    const screen = watch(client, getTodo, item1)
    await screen.shows(milk)
    const patch = holdBack(server, "/todos/1", "patch")
    const oldSave = save(client, { done: true })
    await patch.arrived(1)
    client.clear()
    await screen.shows(milk)
    const newSave = save(client, { title: "Oat milk" })
    await patch.arrived(2)
    await patch.answer(0, null)
    await oldSave
    expect(screen.state.data).toEqual({ ...milk, title: "Oat milk" })
    await patch.answer(1, null)
    await newSave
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

  test.for([
    ["fetch", (client) => client.fetch(getTodo, item1)],
    ["getData", (client) => client.getData(getTodo, item1)],
    ["setData", (client) => client.setData(getTodo, item1, (todo) => todo)],
    ["a save that changes it early", (client) => save(client, { done: true })],
    ["a screen", (client) => watch(client, getTodo, item1).stop()],
  ] satisfies [string, (client: Client) => unknown][])("%s counts as using it", async ([, use], { client, clock }) => {
    await client.fetch(getTodo, item1)
    await clock.tick(20_000)
    await use(client)
    await clock.tick(299_999)
    expect(client.getData(getTodo, item1)).toBeDefined()
  })

  test("data that a save changed early still goes when nobody uses it", async ({ client, clock }) => {
    await client.fetch(getTodo, item1)
    await save(client, { done: true })
    await clock.tick(300_000)
    expect(client.getData(getTodo, item1)).toBeUndefined()
  })

  test("data stays during a request or a save, also when its time ends", async ({ client, server, clock }) => {
    await client.fetch(getTodo, item1)
    await client.fetch(listTodos)
    await clock.tick(299_999)
    const list = holdBack(server, "/todos")
    const patch = holdBack(server, "/todos/1", "patch")
    const calls = [client.fetch(listTodos)]
    const saving = save(client, { done: true })
    await list.arrived(1)
    await patch.arrived(1)
    await clock.tick(10)
    expect(client.getData(getTodo, item1)).toEqual({ ...milk, done: true })
    calls.push(client.fetch(listTodos))
    await list.answer(0, ["new"])
    await expect(Promise.all(calls)).resolves.toEqual([["new"], ["new"]])
    expect(list.count).toBe(1)
    await patch.answer(0, null)
    await saving
  })

  test("an invalidation while unused data loads doesn't keep it forever", async ({ client, server, clock }) => {
    await client.fetch(listTodos)
    await clock.tick(30_000)
    const list = holdBack(server, "/todos")
    const call = client.fetch(listTodos)
    await list.arrived(1)
    client.invalidate({ tag: "todos" })
    await list.answer(0, ["old"])
    await call
    await clock.tick(300_000)
    expect(client.getData(listTodos)).toBeUndefined()
  })

  test("works where timers are numbers, as in browsers", async () => {
    vi.spyOn(globalThis, "setTimeout").mockReturnValue(1 as never)
    const client = createClient({ baseURL, transport: async () => Response.json("data") })
    const data = client.fetch(listTodos).finally(() => vi.restoreAllMocks())
    await expect(data).resolves.toBe("data")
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

  test.for([
    ["fetch", (client) => client.fetch(item, item1)],
    ["getData", (client) => client.getData(item, item1)],
    ["setData", (client) => client.setData(item, item1, (data) => data)],
    [
      "a save that changes it early",
      (client) =>
        client.fetch(endpoint("PATCH", "/items/:id"), item1, {
          optimistic: (cache) => cache.setData(item, item1, (data) => data),
        }),
    ],
    [
      "closing a screen",
      (client) => {
        const screen = watch(client, item, item1)
        cached(client, 2, 3)
        screen.stop()
      },
    ],
  ] satisfies [string, (client: Client) => unknown][])(
    "the entry used longest ago goes first, and %s counts as using it",
    async ([, use], { server }) => {
      server.use(anyItem, http.patch(`${baseURL}/items/1`, () => HttpResponse.json(null)))
      const client = createClient({ baseURL, maxEntries: 3 })
      await load(client, 1, 2, 3)
      await use(client) // now 2 is the oldest
      await load(client, 4)
      expect(cached(client, 1, 2, 3, 4)).toEqual([1, 3, 4])
    },
  )

  test("a call that fails doesn't push out good data", async ({ server }) => {
    server.use(http.get(`${baseURL}/items/2`, () => new HttpResponse(null, { status: 500 })), anyItem)
    const client = createClient({ baseURL, maxEntries: 1 })
    await load(client, 1)
    await expect(load(client, 2)).rejects.toMatchObject({ status: 500 })
    expect(cached(client, 1)).toEqual([1])
  })

  test("never drops data that a save has changed early", async ({ server }) => {
    server.use(anyItem)
    const client = createClient({ baseURL, maxEntries: 1 })
    await load(client, 1)
    const patch = holdBack(server, "/items/1", "patch")
    const saving = client.fetch(endpoint("PATCH", "/items/:id"), item1, {
      optimistic: (cache) => cache.setData(item, item1, () => "changed"),
    })
    await patch.arrived(1)
    await load(client, 2)
    expect(client.getData(item, item1)).toBe("changed")
    await patch.answer(0, null)
    await saving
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

const loadedScreen = async (client: Client) => {
  const screen = watch(client, getTodo, item1)
  await screen.shows(milk)
  return screen
}

describe("setData", () => {
  test("changes what is on screen and sends nothing", async ({ client, sent }) => {
    const screen = await loadedScreen(client)
    client.setData(getTodo, item1, (todo) => ({ ...todo, done: true }))
    expect(screen.state.data).toEqual({ ...milk, done: true })
    expect(client.getData(getTodo, item1)).toEqual({ ...milk, done: true })
    await expect(client.fetch(getTodo, item1)).resolves.toEqual({ ...milk, done: true })
    expect(sent).toEqual(["GET /todos/1"])
  })

  test("isn't called when the data isn't in the cache", async ({ client }) => {
    const update = vi.fn()
    client.setData(getTodo, item1, update)
    const loading = client.fetch(getTodo, item1)
    client.setData(getTodo, item1, update)
    expect(update).not.toHaveBeenCalled()
    expect(client.getData(getTodo, item1)).toBeUndefined()
    await loading
  })

  test("restarts a refetch that is on its way, so an old answer can't undo the change", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const todo = holdBack(server, "/todos/1")
    client.invalidate({ url: "/todos/1" })
    await todo.arrived(1)
    client.setData(getTodo, item1, () => ({ ...milk, title: "mine" }))
    await todo.answer(0, "old answer")
    expect(screen.state.data).toEqual({ ...milk, title: "mine" })
    await todo.answer(1, "new answer")
    expect(screen.state.data).toBe("new answer")
  })

  test("also restarts one that a call started", async ({ client, server, clock }) => {
    const screen = await loadedScreen(client)
    await clock.tick(30_000)
    const todo = holdBack(server, "/todos/1")
    const call = client.fetch(getTodo, item1)
    await todo.arrived(1)
    client.setData(getTodo, item1, () => ({ ...milk, title: "mine" }))
    await todo.answer(0, "old answer")
    await expect(call).resolves.toBe("old answer")
    expect(screen.state.data).toEqual({ ...milk, title: "mine" })
    await todo.answer(1, "new answer")
    expect(screen.state.data).toBe("new answer")
  })
})

describe("optimistic", () => {
  test("shows the change at once, then loads the real data", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const saving = save(client, { done: true })
    expect(screen.state.data).toEqual({ ...milk, done: true })

    const real = { ...milk, done: true, title: "Buy milk!" }
    server.use(http.get(`${baseURL}/todos/1`, () => HttpResponse.json(real)))
    await saving
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await screen.shows(real)
  })

  test("puts the old data back when the save fails, and refetches it", async ({ client, server, sent }) => {
    const screen = await loadedScreen(client)
    server.use(http.patch(`${baseURL}/todos/1`, () => new HttpResponse(null, { status: 500 })))
    const saving = save(client, { done: true })
    expect(screen.state.data).toEqual({ ...milk, done: true })

    await expect(saving).rejects.toMatchObject({ status: 500 })
    expect(screen.state.data).toEqual(milk)
    await vi.waitFor(() => expect(sent).toEqual(["GET /todos/1", "PATCH /todos/1", "GET /todos/1"]))
  })

  test("ignores an old answer that arrives during the save", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const todo = holdBack(server, "/todos/1")
    const patch = holdBack(server, "/todos/1", "patch")
    client.invalidate({ tag: "todos" })
    await todo.arrived(1)

    const saving = save(client, { done: true })
    await todo.answer(0, milk)
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await patch.answer(0, null)
    await saving
    await todo.answer(1, "real")
    expect(screen.state.data).toBe("real")
  })

  test("an invalidation during the save waits for the save", async ({ client, server, sent }) => {
    const screen = await loadedScreen(client)
    const patch = holdBack(server, "/todos/1", "patch")
    const saving = save(client, { done: true })
    await patch.arrived(1)
    client.invalidate({ tag: "todos" })
    expect(screen.state.data).toEqual({ ...milk, done: true })
    expect(sent).toEqual(["GET /todos/1", "PATCH /todos/1"])
    await patch.answer(0, null)
    await saving
    await vi.waitFor(() => expect(sent).toHaveLength(3))
  })

  test("a client.fetch during the save gets the server's data but doesn't change the screen", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const patch = holdBack(server, "/todos/1", "patch")
    const saving = save(client, { done: true })
    client.invalidate({ tag: "todos" })
    await expect(client.fetch(getTodo, item1)).resolves.toEqual(milk)
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await patch.answer(0, null)
    await saving
  })

  test("a request from during the save can't undo it afterwards", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const patch = holdBack(server, "/todos/1", "patch")
    const todo = holdBack(server, "/todos/1")
    const quietSave = endpoint("PATCH", "/todos/:id") // it invalidates nothing
    const saving = client.fetch(quietSave, item1, {
      optimistic: (cache) => cache.setData(getTodo, item1, (todo) => ({ ...todo, done: true })),
    })
    client.invalidate({ tag: "todos" })
    const call = client.fetch(getTodo, item1)
    await todo.arrived(1)
    await patch.answer(0, null)
    await saving
    await todo.answer(0, "from before the save")
    await expect(call).resolves.toBe("from before the save")
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await todo.answer(1, "real")
    expect(screen.state.data).toBe("real")
  })

  test("an answer that was ignored during the save is asked for again", async ({ client, server, clock }) => {
    const quietSave = endpoint("PATCH", "/todos/:id")
    await client.fetch(getTodo, item1)
    await clock.tick(30_000)
    const todo = holdBack(server, "/todos/1")
    const patch = holdBack(server, "/todos/1", "patch")
    const screen = watch(client, getTodo, item1)
    await todo.arrived(1)
    const saving = client.fetch(quietSave, item1, {
      optimistic: (cache) => cache.setData(getTodo, item1, (old) => ({ ...old, done: true })),
    })
    await todo.answer(0, "ignored")
    await patch.answer(0, null)
    await saving
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await todo.answer(1, "real")
    expect(screen.state.data).toBe("real")
  })

  test("a client.fetch that was ignored during the save is asked for again too", async ({ client, server, clock }) => {
    const screen = await loadedScreen(client)
    await clock.tick(30_000)
    const todo = holdBack(server, "/todos/1")
    const patch = holdBack(server, "/todos/1", "patch")
    const call = client.fetch(getTodo, item1)
    const saving = client.fetch(endpoint("PATCH", "/todos/:id"), item1, {
      optimistic: (cache) => cache.setData(getTodo, item1, (old) => ({ ...old, done: true })),
    })
    await todo.answer(0, "ignored")
    await expect(call).resolves.toBe("ignored")
    await patch.answer(0, null)
    await saving
    await todo.answer(1, "real")
    expect(screen.state.data).toBe("real")
  })

  test("a screen that opens on old data during the save loads it afterwards", async ({ client, server, clock }) => {
    const quietSave = endpoint("PATCH", "/todos/:id")
    await client.fetch(getTodo, item1)
    await clock.tick(30_000)
    const patch = holdBack(server, "/todos/1", "patch")
    const saving = client.fetch(quietSave, item1, {
      optimistic: (cache) => cache.setData(getTodo, item1, (old) => ({ ...old, done: true })),
    })
    const screen = watch(client, getTodo, item1)
    server.use(http.get(`${baseURL}/todos/1`, () => HttpResponse.json("real")))
    await patch.answer(0, null)
    await saving
    await screen.shows("real")
  })

  test("a change that comes after the save is ignored", async ({ client }) => {
    const screen = await loadedScreen(client)
    let late = () => {}
    await client.fetch(updateTodo, { ...item1, body: { done: true } }, {
      optimistic: (cache) => {
        late = () => cache.setData(getTodo, item1, (todo) => ({ ...todo, title: "late" }))
      },
    })
    late()
    expect(screen.state.data).toMatchObject({ title: "Buy milk" })
  })

  test("a change that no longer fits after another one is undone is skipped", async ({ client, server }) => {
    const screen = watch(client, listTodos)
    await screen.shows(todos)
    holdBack(server, "/todos")
    const patch = holdBack(server, "/todos/1", "patch")
    const change = (update: (all: Todo[]) => Todo[]) =>
      client
        .fetch(updateTodo, { ...item1, body: {} }, { optimistic: (cache) => cache.setData(listTodos, {}, update) })
        .catch(() => {})
    const adding = change((all) => [...all, { id: 3, title: "Read", done: false }])
    await patch.arrived(1)
    change((all) => all.map((todo) => ({ ...todo, done: all[2]!.done })))
    await patch.arrived(2)
    await patch.answer(0, null, 500)
    await adding
    expect(screen.state.data).toEqual(todos)
    await patch.answer(1, null)
  })

  test("undoing one of two saves keeps the other", async ({ client, server }) => {
    for (const failing of [0, 1]) {
      client.clear()
      server.resetHandlers()
      const screen = await loadedScreen(client)
      const patch = holdBack(server, "/todos/1", "patch")
      const todo = holdBack(server, "/todos/1")
      const one = save(client, { done: true })
      await patch.arrived(1)
      const two = save(client, { title: "Oat milk" })
      const settled = Promise.allSettled([one, two])
      expect(screen.state.data).toEqual({ id: 1, done: true, title: "Oat milk" })

      const kept = failing === 0 ? { ...milk, title: "Oat milk" } : { ...milk, done: true }
      await patch.answer(failing, null, 500)
      expect(screen.state.data).toEqual(kept)
      expect(todo.count).toBe(0) // the other save is still running
      await patch.answer(1 - failing, null)
      await settled
      expect(screen.state.data).toEqual(kept)
      await todo.answer(0, "real")
      expect(screen.state.data).toBe("real")
      screen.stop()
    }
  })

  test("isn't called for a save that is already cancelled", async ({ client }) => {
    const optimistic = vi.fn()
    const saving = client.fetch(updateTodo, { ...item1, body: {} }, { signal: AbortSignal.abort(), optimistic })
    await expect(saving).rejects.toMatchObject({ name: "AbortError" })
    expect(optimistic).not.toHaveBeenCalled()
  })

  test("undoes everything and sends nothing when your function throws", async ({ client, sent }) => {
    const screen = await loadedScreen(client)
    const saving = client.fetch(
      updateTodo,
      { ...item1, body: { done: true } },
      {
        optimistic(cache) {
          cache.setData(getTodo, item1, (todo) => ({ ...todo, done: true }))
          throw new Error("typo")
        },
      },
    )
    await expect(saving).rejects.toThrow("typo")
    expect(screen.state.data).toEqual(milk)
    expect(sent.filter((request) => request.startsWith("PATCH"))).toEqual([])
  })

  test("can change several entries, and skips those that aren't cached", async ({ client, server }) => {
    const todo = await loadedScreen(client)
    const list = watch(client, listTodos)
    await list.shows(todos)
    server.use(http.patch(`${baseURL}/todos/1`, () => new HttpResponse(null, { status: 500 })))
    const skipped = vi.fn()
    const saving = client.fetch(
      updateTodo,
      { ...item1, body: { done: true } },
      {
        optimistic(cache, { path, body }) {
          cache.setData(getTodo, { path }, (todo) => ({ ...todo, ...body }))
          cache.setData(listTodos, {}, (all) => all.map((t) => (t.id === path.id ? { ...t, ...body } : t)))
          cache.setData(listTodos, { query: { page: 2 } }, skipped)
        },
      },
    )
    expect(todo.state.data).toMatchObject({ done: true })
    expect((list.state.data as Todo[]).map(({ done }) => done)).toEqual([true, true])
    await saving.catch(() => {})
    expect(todo.state.data).toEqual(milk)
    expect(list.state.data).toEqual(todos)
    expect(skipped).not.toHaveBeenCalled()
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
