import { http, HttpResponse } from "msw/http"
import type { SetupServer } from "msw/node"
import { createClient, endpoint, type, type Client, type Endpoint } from "tagfetch"
import { beforeEach, describe, expect, vi } from "vitest"
import { addTodo, getTodo, listTodos, updateTodo } from "./endpoints.js"
import { todos, type Todo } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { holdBack } from "./hold-back.js"
import { test } from "./test.js"
import { watch } from "./watch.js"

const item = endpoint("GET", "/items/:id", { tags: ({ path }) => ["items", path.id] })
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

  test("the tags alone decide what is shared, also between two endpoints", async ({ client, server, sent }) => {
    server.use(anyItem)
    await client.fetch(item, item1)
    const sameTags = endpoint("GET", "/other/:id", { tags: ({ path }) => ["items", path.id] })
    await expect(client.fetch(sameTags, item1)).resolves.toBe("1")
    const otherTags = endpoint("GET", "/items/:id", { tags: ["one item"] })
    await client.fetch(otherTags, item1)
    expect(sent).toEqual(["GET /items/1", "GET /items/1"])
  })

  test("tags with other values, another order or another type are other tags", async ({ client, server, sent }) => {
    server.use(anyItem)
    const lists = [
      ["a", 5], ["a", "5"], [5, "a"], ["a"], ["a", 5, 5], ["a,5"], ['a",5'], [NaN], [Infinity], [-Infinity],
      [true], ["true"], [false], [null], ["null"],
    ]
    for (const tags of [...lists, ...lists]) await client.fetch(endpoint("GET", "/items/:id", { tags: () => tags }), item1)
    expect(sent).toHaveLength(lists.length)
  })

  test("a POST with tags reads: it is cached by its body and never invalidates", async ({ client, server, sent }) => {
    server.use(http.post(`${baseURL}/search`, async ({ request }) => HttpResponse.json(await request.json())))
    const search = endpoint("POST", "/search", {
      body: type<{ text: string }>(),
      response: type<{ text: string }>(),
      tags: ({ body }) => ["search", body.text],
    })
    const milk = { body: { text: "milk" } }
    await client.fetch(search, milk)
    await expect(client.fetch(search, milk)).resolves.toEqual({ text: "milk" })
    await expect(client.fetch(search, { body: { text: "tea" } })).resolves.toEqual({ text: "tea" })
    expect(sent).toHaveLength(2)
    client.setData(search, milk, () => ({ text: "oat milk" }))
    expect(client.getData(search, milk)).toEqual({ text: "oat milk" })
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
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sent).toHaveLength(1)
  })

  test("an endpoint can set its own time", async ({ client, server, sent }) => {
    server.use(http.get(`${baseURL}/price`, () => HttpResponse.json(1)))
    const price = endpoint("GET", "/price", { tags: ["price"], freshFor: 0 })
    await client.fetch(price)
    await client.fetch(price)
    expect(sent).toHaveLength(2)
  })

  test("freshFor: 0 still shares a running request and shows old data while new data loads", async ({ client, server, sent }) => {
    const price = endpoint("GET", "/price", { tags: ["price"], freshFor: 0 })
    server.use(http.get(`${baseURL}/price`, () => HttpResponse.json(1)))
    await Promise.all([client.fetch(price), client.fetch(price)])
    expect(sent).toHaveLength(1)
    const next = holdBack(server, "/price")
    const screen = watch(client, price)
    expect(screen.state).toEqual({ data: 1, error: undefined, isLoading: false })
    await next.answer(0, 2)
    expect(screen.state.data).toBe(2)
  })

  test("a call that was cancelled before throws, also when the cache has the answer", async ({ client }) => {
    await client.fetch(listTodos)
    await expect(client.fetch(listTodos, {}, { signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" })
  })

  test("failed calls and wrong data are never cached", async ({ client, server, sent }) => {
    server.use(http.get(`${baseURL}/items/1`, () => new HttpResponse(null, { status: 500 }), { once: true }), anyItem)
    await expect(client.fetch(item, item1)).rejects.toMatchObject({ status: 500 })
    expect(client.getData(item, item1)).toBeUndefined()
    await expect(client.fetch(item, item1)).resolves.toBe("1")

    const numeric = endpoint("GET", "/items/:id", {
      tags: ["numeric"],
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
    client.invalidate(["todos"])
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

    client.invalidate(["todos"])
    await vi.waitFor(() => expect(sent).toEqual(["GET /todos"]))
    await client.fetch(getTodo, item1)
    expect(sent).toEqual(["GET /todos", "GET /todos/1"])
  })

  test("by a tag made from the input only touches that entry", async ({ client, sent }) => {
    await client.fetch(getTodo, { path: { id: 1 } })
    await client.fetch(getTodo, { path: { id: 2 } })
    sent.length = 0
    client.invalidate([["todos", 2]])
    await client.fetch(getTodo, { path: { id: 1 } })
    await client.fetch(getTodo, { path: { id: 2 } })
    expect(sent).toEqual(["GET /todos/2"])
  })

  describe("compares each item from the start of the tags", () => {
    const lists = [["todos"], ["todos", 5], ["todos", "5"], ["todos", 5, "notes"], ["done", "todos"], ["stats"], ["todos", 50], ["todos", true], [null]] as const
    const allTodos = lists.filter(([first]) => first === "todos")
    test.for([
      { items: ["todos"], reloads: allTodos },
      { items: [["todos"]], reloads: allTodos },
      { items: [["todos", 5]], reloads: [["todos", 5], ["todos", 5, "notes"]] },
      { items: ["todos", 5], reloads: allTodos },
      { items: ["stats", ["todos", 5, "notes"]], reloads: [["todos", 5, "notes"], ["stats"]] },
      { items: [["todos", true]], reloads: [["todos", true]] },
      { items: [null], reloads: [[null]] },
      { items: ["notes"], reloads: [] },
      { items: [], reloads: [] },
      { items: [[]], reloads: lists }, // every list of tags starts with nothing
    ] as const)("$items", async ({ items, reloads }, { client, server, sent }) => {
      server.use(anyItem, http.post(`${baseURL}/save`, () => HttpResponse.json(null)))
      const endpoints = lists.map((tags, id) => ({ read: endpoint("GET", "/items/:id", { tags }), input: { path: { id } } }))
      const loadAll = () => Promise.all(endpoints.map(({ read, input }) => client.fetch(read, input)))
      const reloaded = () => sent.filter((request) => request.startsWith("GET")).map((request) => lists[Number(request.at(-1))])
      for (const invalidate of [
        () => client.invalidate(items),
        () => client.fetch(endpoint("POST", "/save", { invalidates: items })),
        () => client.fetch(endpoint("POST", "/save", { invalidates: () => items })),
      ]) {
        await loadAll()
        sent.length = 0
        await invalidate()
        await loadAll()
        expect(reloaded()).toEqual(reloads)
      }
    })
  })

  test("a function that throws stops the save, before anything is sent or changed", async ({ client, sent }) => {
    const screen = watch(client, listTodos)
    await screen.shows(todos)
    const save = endpoint("POST", "/todos", {
      invalidates: () => {
        throw new Error("no list")
      },
    })
    const optimistic = vi.fn()
    await expect(client.fetch(save, {}, { optimistic })).rejects.toThrow("no list")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(optimistic).not.toHaveBeenCalled()
    expect(sent).toEqual(["GET /todos"])
  })

  test("a list that can't be used stops the save too", async ({ client, sent }) => {
    for (const list of [undefined, Promise.resolve(["todos"]), [["todos", 5n]]]) {
      const save = endpoint("POST", "/todos", { invalidates: () => list as never })
      await expect(client.fetch(save)).rejects.toThrow(TypeError)
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sent).toEqual([])
  })

  test("a call that was cancelled before doesn't run the function", async ({ client }) => {
    const invalidates = vi.fn(() => ["todos"])
    const cancelled = client.fetch(endpoint("POST", "/todos", { invalidates }), {}, { signal: AbortSignal.abort() })
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" })
    expect(invalidates).not.toHaveBeenCalled()
  })

  test("a function runs once, before the save is sent, and the list as it was then counts", async ({ client, server, sent }) => {
    await client.fetch(getTodo, item1)
    const post = holdBack(server, "/todos", "post")
    const list = [["todos", 1]]
    const invalidates = vi.fn(() => list)
    const saving = client.fetch(endpoint("POST", "/todos", { invalidates }))
    expect(invalidates).toHaveBeenCalledTimes(1)
    list[0]![1] = 2
    await post.answer(0, {})
    await saving
    await client.fetch(getTodo, item1)
    expect(invalidates).toHaveBeenCalledTimes(1)
    expect(sent).toEqual(["GET /todos/1", "POST /todos", "GET /todos/1"])
  })

  test("a save without `invalidates` reloads nothing", async ({ client, sent }) => {
    await client.fetch(listTodos)
    await client.fetch(endpoint("POST", "/todos", { body: type<{ title: string }>() }), { body: { title: "a" } })
    await client.fetch(listTodos)
    expect(sent).toEqual(["GET /todos", "POST /todos"])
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
    client.invalidate(["todos"])
    await list.answer(1, ["new"])
    await list.answer(0, ["old"])
    expect(screen.state.data).toEqual(["new"])
  })
})

describe("headers", () => {
  test("are not read when the cache answers, and don't tell entries apart", async ({ sent }) => {
    const [fromClient, fromEndpoint] = [vi.fn(() => ({})), vi.fn(() => ({}))]
    const client = createClient({ baseURL, headers: fromClient })
    const list = endpoint("GET", "/todos", { tags: ["todos"], headers: fromEndpoint })
    await client.fetch(list, {}, { headers: { "Accept-Language": "en" } })
    await client.fetch(list, {}, { headers: { "Accept-Language": "hi" } })
    expect(sent).toHaveLength(1)
    expect(fromClient).toHaveBeenCalledTimes(1)
    expect(fromEndpoint).toHaveBeenCalledTimes(1)
  })

  test("a function that throws fails the call with its own error, and undoes an early change", async ({ client, sent }) => {
    const headers = () => {
      throw new Error("no team")
    }
    await client.fetch(listTodos)
    const read = endpoint("GET", "/a", { tags: ["a"], headers })
    const save = endpoint("POST", "/a", { headers })
    await expect(client.fetch(read)).rejects.toThrow("no team")
    const saving = client.fetch(save, {}, { optimistic: (cache) => cache.setData(listTodos, {}, () => []) })
    expect(client.getData(listTodos)).toEqual([])
    await expect(saving).rejects.toThrow("no team")
    expect(client.getData(listTodos)).toEqual(todos)
    expect(sent).toEqual(["GET /todos"])
  })

  describe("of a call go with its one request, and the client's and the endpoint's with every request", () => {
    const team = { "X-Team": "red" }
    const get = endpoint("GET", "/todos/:id", { tags: ({ path }) => ["todos", path.id], headers: { "X-Endpoint": "endpoint" } })
    const setup = (server: SetupServer) => {
      const client = createClient({ baseURL, headers: { "X-Client": "client" } })
      const received: (string | null)[][] = []
      server.events.on("request:start", ({ request: { method, headers } }) => {
        if (method === "GET") received.push(["X-Client", "X-Endpoint", "X-Team"].map((name) => headers.get(name)))
      })
      return { client, received }
    }
    const [withTeam, without] = [["client", "endpoint", "red"], ["client", "endpoint", null]]

    test.for([
      ["invalidate", (client: Client) => client.invalidate(["todos"])],
      ["clear", (client: Client) => client.clear()],
      ["a save", (client: Client) => client.fetch(updateTodo, { path: { id: 1 }, body: {} })],
    ] as const)("on screen, after %s", async ([, reload], { server }) => {
      const { client, received } = setup(server)
      await client.fetch(get, item1, { headers: team })
      const screen = watch(client, get, item1)
      await reload(client)
      await vi.waitFor(() => expect(received).toHaveLength(2))
      await screen.shows(todos[0])
      expect(received).toEqual([withTeam, without])
    })

    test("when old data is used again", async ({ server, clock }) => {
      const { client, received } = setup(server)
      await client.fetch(get, item1, { headers: team })
      await clock.tick(30_000)
      await client.fetch(get, item1)
      await clock.tick(30_000)
      watch(client, get, item1)
      await vi.waitFor(() => expect(received).toEqual([withTeam, without, without]))
    })

    test.for([
      ["setData", (client: Client) => client.setData(get, item1, (todo) => todo)],
      ["invalidate", (client: Client) => client.invalidate(["todos"])],
      ["clear", (client: Client) => client.clear()],
    ] as const)("when %s restarts the request of the call for a screen", async ([, restart], { server }) => {
      const { client, received } = setup(server)
      const answer = holdBack(server, "/todos/1")
      const first = client.fetch(get, item1)
      await answer.answer(0, todos[0])
      await first
      client.invalidate(["todos"])
      client.fetch(get, item1, { headers: team }).catch(() => {})
      watch(client, get, item1)
      await answer.arrived(2)
      restart(client)
      await answer.arrived(3)
      expect(received).toEqual([without, withTeam, without])
    })

    test.for(["fails", "is cancelled"] as const)("when the call %s and another follows", async (how, { server }) => {
      const { client, received } = setup(server)
      const answer = holdBack(server, "/todos/1")
      const controller = new AbortController()
      const first = client.fetch(get, item1, { headers: team, signal: controller.signal }).catch(() => "ended")
      await answer.arrived(1)
      if (how === "fails") answer.answer(0, null, 500)
      else controller.abort()
      await expect(first).resolves.toBe("ended")
      const second = client.fetch(get, item1)
      await answer.answer(1, todos[0])
      await second
      expect(received).toEqual([withTeam, without])
    })

    test("when calls share one request, which has the headers of the first", async ({ server }) => {
      const { client, received } = setup(server)
      await Promise.all([client.fetch(get, item1, { headers: team }), client.fetch(get, item1, { headers: { "X-Team": "blue" } })])
      expect(received).toEqual([withTeam])
    })

    test("when a call joins the request of a screen, which stays without them", async ({ server }) => {
      const { client, received } = setup(server)
      watch(client, get, item1)
      await client.fetch(get, item1, { headers: team })
      expect(received).toEqual([without])
    })
  })

  describe("a wrong one on a call", () => {
    const wrong = { headers: { "X-Team": "a\nb" } }

    test("doesn't matter when the cache has the answer", async ({ client, sent }) => {
      const screen = watch(client, getTodo, item1)
      await screen.shows(todos[0])
      await expect(client.fetch(getTodo, item1, wrong)).resolves.toEqual(todos[0])
      screen.stop()
      await expect(client.fetch(getTodo, item1, wrong)).resolves.toEqual(todos[0])
      expect(sent).toEqual(["GET /todos/1"])
    })

    test("doesn't matter when the call joins a request, of a screen or of another call", async ({ client, sent }) => {
      const screen = watch(client, getTodo, item1)
      await expect(client.fetch(getTodo, item1, wrong)).resolves.toEqual(todos[0])
      expect(screen.state).toEqual({ data: todos[0], error: undefined, isLoading: false })
      const first = client.fetch(listTodos)
      await expect(client.fetch(listTodos, {}, wrong)).resolves.toEqual(todos)
      await first
      expect(sent).toEqual(["GET /todos/1", "GET /todos"])
    })

    test("fails the call that has to send a request, but not a screen with the same data", async ({ client, sent, clock }) => {
      const message = 'GET /todos/:id: the "X-Team" header has characters'
      await expect(client.fetch(getTodo, item1, wrong)).rejects.toThrow(message)
      const screen = watch(client, getTodo, item1)
      await screen.shows(todos[0])
      await clock.tick(30_000)
      await expect(client.fetch(getTodo, item1, wrong)).rejects.toThrow(message)
      expect(screen.state).toEqual({ data: todos[0], error: undefined, isLoading: false })
      expect(sent).toEqual(["GET /todos/1"])
      await client.fetch(getTodo, item1)
      expect(sent).toEqual(["GET /todos/1", "GET /todos/1"])
    })

    test("leaves the data as it is, also for another endpoint with the same tags", async ({ client, sent, clock }) => {
      const other = endpoint("GET", "/other", { tags: ["todos", 1], freshFor: 0, keepFor: 0 })
      const fails = () => expect(client.fetch(other, {}, wrong)).rejects.toThrow("header has characters")
      await client.fetch(getTodo, item1)
      await clock.tick(30_000)
      await fails()
      await clock.tick(269_999)
      expect(client.getData(getTodo, item1)).toEqual(todos[0]) // counts as a use
      await clock.tick(30_000)
      await fails()
      await clock.tick(270_000)
      expect(client.getData(getTodo, item1)).toBeUndefined()

      const screen = watch(client, getTodo, item1)
      await screen.shows(todos[0])
      await fails()
      client.invalidate(["todos"])
      await vi.waitFor(() => expect(sent).toEqual(["GET /todos/1", "GET /todos/1", "GET /todos/1"]))
    })

    test("doesn't replace the error of a screen", async ({ client, server }) => {
      server.use(http.get(`${baseURL}/todos/1`, () => new HttpResponse(null, { status: 500 })))
      const screen = watch(client, getTodo, item1)
      await vi.waitFor(() => expect(screen.state.error).toMatchObject({ status: 500 }))
      await expect(client.fetch(getTodo, item1, wrong)).rejects.toThrow("header has characters")
      expect(screen.state.error).toMatchObject({ status: 500 })
    })

    test("doesn't touch an early change of a save", async ({ client, server }) => {
      await client.fetch(getTodo, item1)
      const patch = holdBack(server, "/todos/1", "patch")
      const saving = save(client, { title: "Oat milk" })
      await patch.arrived(1)
      client.invalidate(["todos"])
      await expect(client.fetch(getTodo, item1, wrong)).rejects.toThrow("header has characters")
      const screen = watch(client, getTodo, item1)
      expect(screen.state).toEqual({ data: { ...milk, title: "Oat milk" }, error: undefined, isLoading: false })
      await patch.answer(0, {})
      await saving
    })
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
    client.invalidate(["todos"])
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
    client.invalidate(["todos"])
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
    client.invalidate(["todos"])
    await clock.tick(100_000)
    expect(client.getData(listTodos)).toBeUndefined()
  })

  test("keepFor: 0 drops data as soon as nobody uses it, and Infinity keeps it", async ({ client, server, clock }) => {
    server.use(anyItem)
    const once = endpoint("GET", "/items/:id", { tags: ["once"], keepFor: 0 })
    const always = endpoint("GET", "/items/:id", { tags: ["always"], keepFor: Infinity })
    await client.fetch(once, { path: { id: 1 } })
    await client.fetch(always, { path: { id: 2 } })
    await clock.tick(0)
    expect(client.getData(once, { path: { id: 1 } })).toBeUndefined()
    await clock.tick(10_000_000)
    expect(client.getData(always, { path: { id: 2 } })).toBe("2")
  })
})

describe("a file", () => {
  const file = endpoint("GET", "/files/:id", { parse: "blob", tags: ({ path }) => ["files", path.id] })
  const file1 = { path: { id: 1 } }
  const openFile = async (client: Client) => {
    const screen = watch(client, file, file1)
    await client.fetch(file, file1)
    return screen
  }

  beforeEach<{ server: SetupServer }>(({ server }) =>
    server.use(http.get(`${baseURL}/files/:id`, () => HttpResponse.text("file"))),
  )

  test("that no screen shows is shared while it loads, and never kept", async ({ client, sent, clock: _ }) => {
    const [one, two] = await Promise.all([client.fetch(file, file1), client.fetch(file, file1)])
    expect(one).toBe(two)
    expect(sent).toHaveLength(1)
    expect(client.getData(file, file1)).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
    await client.fetch(file, file1)
    expect(sent).toHaveLength(2)
  })

  test("on screen is used without a new download for 30 seconds", async ({ client, sent, clock }) => {
    const screen = await openFile(client)
    await clock.tick(29_999)
    const second = watch(client, file, file1)
    await expect(client.fetch(file, file1)).resolves.toBe(screen.state.data)
    expect(client.getData(file, file1)).toBe(screen.state.data)
    expect(second.state.data).toBe(screen.state.data)
    expect(sent).toHaveLength(1)
    await clock.tick(1)
    const again = await client.fetch(file, file1)
    expect(screen.state.data).toBe(again)
    expect(sent).toHaveLength(2)
  })

  test("is forgotten when the last screen closes", async ({ client }) => {
    const [first, last] = [await openFile(client), await openFile(client)]
    first.stop()
    await Promise.resolve()
    expect(client.getData(file, file1)).toBeInstanceOf(Blob)
    last.stop()
    await Promise.resolve()
    expect(client.getData(file, file1)).toBeUndefined()
    expect(last.state).toEqual({ data: undefined, error: undefined, isLoading: true })
  })

  test("whose screen closes during a load is forgotten after it", async ({ client }) => {
    const screen = await openFile(client)
    client.invalidate(["files"])
    const call = client.fetch(file, file1)
    screen.stop()
    await expect(call).resolves.toBeInstanceOf(Blob)
    expect(client.getData(file, file1)).toBeUndefined()
  })

  test.for([204, 500])("whose screen closes during a save that ends with %i is forgotten after it", async (status, { client, server }) => {
    server.use(http.put(`${baseURL}/files/1`, () => new HttpResponse(null, { status })))
    const screen = await openFile(client)
    const early = new Blob(["early"])
    const saving = client.fetch(endpoint("PUT", "/files/1"), {}, {
      optimistic: (cache) => cache.setData(file, file1, () => early),
    })
    screen.stop()
    await Promise.resolve()
    expect(client.getData(file, file1)).toBe(early)
    await saving.catch(() => {})
    expect(client.getData(file, file1)).toBeUndefined()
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

  test("a call with a wrong header leaves nothing behind that counts", async ({ server }) => {
    server.use(anyItem)
    const client = createClient({ baseURL, maxEntries: 2 })
    await load(client, 1)
    const wrong = client.fetch(item, { path: { id: 2 } }, { headers: { "X-Team": "a\nb" } })
    await expect(wrong).rejects.toThrow("header has characters")
    await load(client, 3)
    expect(cached(client, 1, 3)).toEqual([1, 3])
  })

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
    client.invalidate([["todos", 1]])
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
    client.invalidate(["todos"])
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
    client.invalidate(["todos"])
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
    client.invalidate(["todos"])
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
    client.invalidate(["todos"])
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

test("an empty list of tags is a mistake, also when a function returns it", async ({ client, sent }) => {
  for (const tags of [[] as never, () => []]) {
    await expect(client.fetch(endpoint("GET", "/items/:id", { tags }), item1)).rejects.toThrow(
      "GET /items/:id needs at least one tag. Tags are its key in the cache.",
    )
  }
  const save = endpoint("POST", "/items") as Endpoint<any>
  expect(() => client.getData(save)).toThrow("POST /items needs at least one tag")
  expect(sent).toEqual([])
})

describe("tags that depend on more than the input", () => {
  const setup = (server: SetupServer) => {
    const settings = { language: "en" as string | undefined }
    const headers = () => ({ "Accept-Language": settings.language ?? "none" })
    const client = createClient({ baseURL, headers })
    const help = endpoint("GET", "/help", {
      tags: () => {
        if (!settings.language) throw new Error("no language")
        return ["help", settings.language]
      },
    })
    server.use(http.get(`${baseURL}/help`, ({ request }) => HttpResponse.json(request.headers.get("Accept-Language"))))
    return { client, settings, help }
  }

  test("fit the headers of the request, also when the language changes right after the call", async ({ server }) => {
    const { client, settings, help } = setup(server)
    const call = client.fetch(help)
    settings.language = "hi"
    await expect(call).resolves.toBe("en")
    await expect(client.fetch(help)).resolves.toBe("hi")
    settings.language = "en"
    expect(client.getData(help)).toBe("en")
  })

  test.for(["invalidate", "clear"] as const)("%s never saves the new language under the old one", async (how, { server }) => {
    for (const language of ["hi", undefined]) {
      const { client, settings, help } = setup(server)
      const screen = watch(client, help)
      await screen.shows("en")
      settings.language = language
      if (how === "clear") client.clear()
      else client.invalidate(["help"])
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(screen.state.data).toBe(how === "clear" ? undefined : "en")
      settings.language = "en"
      await expect(client.fetch(help)).resolves.toBe("en")
      screen.stop()
    }
  })
})

test("a screen that opens after a failed call starts with Loading, not with the old error", async ({ client, server, sent }) => {
  server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500 }), { once: true }))
  await expect(client.fetch(listTodos)).rejects.toMatchObject({ status: 500 })
  const screen = watch(client, listTodos)
  expect(screen.state).toEqual({ data: undefined, error: undefined, isLoading: true })
  await screen.shows(todos)
  expect(sent).toEqual(["GET /todos", "GET /todos"])
})

test("old data that failed to load again is still dropped after its time", async ({ client, server, clock }) => {
  await client.fetch(listTodos)
  await clock.tick(30_000)
  server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500 })))
  await expect(client.fetch(listTodos)).rejects.toMatchObject({ status: 500 })
  await clock.tick(300_000)
  expect(client.getData(listTodos)).toBeUndefined()
})

test("a forgotten page shows the data that is there, and a reload uses the newest input", async ({ client, sent }) => {
  const forgetful = endpoint("GET", "/todos", { query: type<{ page: number }>(), tags: ["todos"] })
  const screen = watch(client, forgetful, { query: { page: 1 } })
  await screen.shows(todos)
  await client.fetch(forgetful, { query: { page: 2 } })
  expect(sent).toEqual(["GET /todos?page=1"])
  client.invalidate(["todos"])
  await vi.waitFor(() => expect(sent).toEqual(["GET /todos?page=1", "GET /todos?page=2"]))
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
