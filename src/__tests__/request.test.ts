import { getEventListeners } from "node:events"
import { http, HttpResponse } from "msw/http"
import type { SetupServer } from "msw/node"
import { delay } from "msw/utils/delay"
import { createClient, endpoint, HttpError, NetworkError, TimeoutError, type, type Plugin } from "tagfetch"
import { describe, expect, vi } from "vitest"
import { addTodo, getTodo, listTodos } from "./endpoints.js"
import { todos } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { test } from "./test.js"

const bytes = new Uint8Array([0xff, 0xd8, 0, 0x80]) // not valid as text

describe("sending", () => {
  test("returns the parsed response", async ({ client }) => {
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
    await expect(client.fetch(getTodo, { path: { id: 2 } })).resolves.toEqual(todos[1])
  })

  test("sends query values and a JSON body", async ({ client, sent }) => {
    await client.fetch(listTodos, { query: { page: 2 } })
    const added = await client.fetch(addTodo, { body: { title: "Read" } })

    expect(added).toEqual({ id: 3, title: "Read", done: false })
    expect(sent).toEqual(["GET /todos?page=2", "POST /todos"])
  })

  test("says that a body is JSON, and only when there is one", async ({ client, server }) => {
    const types: (string | null)[] = []
    server.events.on("request:start", ({ request }) => void types.push(request.headers.get("Content-Type")))
    await client.fetch(listTodos)
    await client.fetch(addTodo, { body: { title: "Read" } })
    expect(types).toEqual([null, "application/json"])
  })

  test("keeps the path of the base URL", async ({ server, sent }) => {
    server.use(http.get(`${baseURL}/v1/todos`, () => HttpResponse.json([])))
    for (const end of ["", "/", "//"]) await createClient({ baseURL: `${baseURL}/v1${end}` }).fetch(listTodos)
    expect(sent).toEqual(["GET /v1/todos", "GET /v1/todos", "GET /v1/todos"])
  })

  test("sends FormData as it is", async ({ client, server }) => {
    const upload = endpoint("POST", "/files", { body: type<FormData>(), response: type<string>() })
    server.use(
      http.post(`${baseURL}/files`, async ({ request }) =>
        HttpResponse.text(String((await request.formData()).get("name"))),
      ),
    )
    const body = new FormData()
    body.set("name", "photo")
    await expect(client.fetch(upload, { body })).resolves.toBe("photo")
  })

  test.for([
    ["a File", new File([bytes], "a.png", { type: "image/png" }), "image/png", [...bytes]],
    ["a Blob without a type", new Blob([bytes]), null, [...bytes]],
    ["URLSearchParams", new URLSearchParams({ q: "a b" }), "application/x-www-form-urlencoded;charset=UTF-8", [...Buffer.from("q=a+b")]],
  ] as const)("sends %s as it is, with its own Content-Type", async ([, body, contentType, sentBytes], { client, server }) => {
    const upload = endpoint("PUT", "/files/1", { body: type<typeof body>() })
    server.use(
      http.put(`${baseURL}/files/1`, async ({ request }) =>
        HttpResponse.json([request.headers.get("Content-Type"), [...new Uint8Array(await request.arrayBuffer())]]),
      ),
    )
    await expect(client.fetch(upload, { body })).resolves.toEqual([contentType, sentBytes])
  })

  test("sends an object as JSON, also with a file in it", async ({ client, server }) => {
    const upload = endpoint("POST", "/files", { body: type<{ photo: Blob }>() })
    server.use(http.post(`${baseURL}/files`, async ({ request }) => HttpResponse.text(await request.text())))
    await expect(client.fetch(upload, { body: { photo: new Blob([bytes]) } })).resolves.toBe('{"photo":{}}')
  })

  test("returns text as text and an empty body as undefined", async ({ client, server }) => {
    server.use(
      http.get(`${baseURL}/text`, () => HttpResponse.text("123")),
      http.delete(`${baseURL}/todos/1`, () => new HttpResponse(null, { status: 204 })),
    )
    await expect(client.fetch(endpoint("GET", "/text", { tags: ["text"] }))).resolves.toBe("123")
    await expect(client.fetch(endpoint("DELETE", "/todos/1"))).resolves.toBeUndefined()
  })

  test("returns text when the answer doesn't say what it is", async () => {
    const client = createClient({ baseURL, transport: async () => new Response(new Blob(["123"])) })
    await expect(client.fetch(endpoint("GET", "/text", { tags: ["text"] }))).resolves.toBe("123")
  })

  test("leaves no timer and no listener behind", async ({ clock: _ }) => {
    const client = createClient({ baseURL, transport: async () => Response.json("data") })
    const { signal } = new AbortController()
    await client.fetch(addTodo, { body: { title: "Read" } }, { signal })
    expect(vi.getTimerCount()).toBe(0)
    expect(getEventListeners(signal, "abort")).toEqual([])
  })
})

describe('parse: "blob"', () => {
  const file = endpoint("GET", "/files/1", { parse: "blob", tags: ["file"] })

  test("gives the file as a Blob with its type", async ({ client, server }) => {
    server.use(
      http.get(`${baseURL}/files/1`, () => new HttpResponse(bytes, { headers: { "Content-Type": "image/png" } })),
    )
    const blob = await client.fetch(file)
    expect(blob).toBeInstanceOf(Blob)
    expect(blob.type).toBe("image/png")
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([...bytes])
  })

  test("gives a Blob for JSON and for an empty answer too", async ({ client, server }) => {
    server.use(http.get(`${baseURL}/files/1`, () => HttpResponse.json({ a: 1 }), { once: true }))
    await expect((await client.fetch(file)).text()).resolves.toBe('{"a":1}')
    server.use(http.get(`${baseURL}/files/1`, () => new HttpResponse(null, { status: 204 })))
    const empty = await client.fetch(file)
    expect(empty).toBeInstanceOf(Blob)
    expect(empty.size).toBe(0)
  })

  test("leaves the body of an error readable", async ({ client, server }) => {
    server.use(http.get(`${baseURL}/files/1`, () => HttpResponse.json({ reason: "no such file" }, { status: 404 })))
    await expect(client.fetch(file)).rejects.toMatchObject({ status: 404, body: { reason: "no such file" } })
  })

  test("works for a POST that reads", async ({ client, server }) => {
    server.use(http.post(`${baseURL}/reports`, async ({ request }) => HttpResponse.text(await request.text())))
    const report = endpoint("POST", "/reports", {
      body: type<{ year: number }>(),
      parse: "blob",
      tags: ({ body }) => ["report", body.year],
    })
    const blob = await client.fetch(report, { body: { year: 2026 } })
    await expect(blob.text()).resolves.toBe('{"year":2026}')
  })
})

describe("headers", () => {
  const received = (server: SetupServer) => {
    const all: Headers[] = []
    server.events.on("request:start", ({ request }) => void all.push(request.headers))
    return all
  }

  test("a call wins over its endpoint, and an endpoint over the client, whatever the case", async ({ server }) => {
    const all = received(server)
    const client = createClient({ baseURL, headers: { "X-Who": "client", "X-Client": "1", "X-Both": "client" } })
    const headers = { "x-who": "endpoint", "X-Endpoint": "1", "x-both": "endpoint" }
    const add = endpoint("POST", "/todos", { body: type<{ title: string }>(), headers })
    await client.fetch(add, { body: { title: "a" } }, { headers: { "X-WHO": "call", "X-Call": "1" } })
    await client.fetch(endpoint("GET", "/todos", { tags: ["todos"] }), {}, { headers: { "X-Who": "call" } })
    await client.fetch(getTodo, { path: { id: 1 } })
    const names = ["X-Who", "X-Both", "X-Client", "X-Endpoint", "X-Call", "Content-Type"]
    expect(all.map((headers) => names.map((name) => headers.get(name)))).toEqual([
      ["call", "endpoint", "1", "1", "1", "application/json"],
      ["call", "client", "1", null, null, null],
      ["client", "client", "1", null, null, null],
    ])
  })

  test("an endpoint's function gets the input as you passed it, and the client's gets nothing", async ({ server }) => {
    const all = received(server)
    const fromClient = vi.fn((..._: unknown[]) => ({}))
    const client = createClient({ baseURL, headers: fromClient })
    const headers = ({ path, body }: { path: { id: unknown }; body?: object }) => ({ "X-Input": `${path.id} ${body && "body"}` })
    const get = endpoint("GET", "/todos/:id", { tags: ["todo"], headers })
    const save = endpoint("PATCH", "/todos/:id", { body: type<object>(), headers })
    await client.fetch(get, { path: { id: 1 } })
    await client.fetch(save, { path: { id: 2 }, body: {} })
    expect(all.map((headers) => headers.get("X-Input"))).toEqual(["1 undefined", "2 body"])
    expect(fromClient.mock.calls).toEqual([[undefined], [undefined]])
  })

  test("a function is read again for each call, and a repeat sends the same values", async ({ server }) => {
    const all = received(server)
    let count = 0
    const twice: Plugin = { name: "twice", handle: (request, next) => next(request).then(() => next(request)) }
    const client = createClient({ baseURL, plugins: [twice], headers: () => ({ "X-Client": `${++count}` }) })
    const save = endpoint("PATCH", "/todos/1", { body: type<object>(), headers: () => ({ "X-Endpoint": `${count}` }) })
    await client.fetch(save, { body: {} }, { headers: { "X-Call": "a" } })
    await client.fetch(save, { body: {} })
    expect(all.map((headers) => ["X-Client", "X-Endpoint", "X-Call"].map((name) => headers.get(name)))).toEqual([
      ["1", "1", "a"], ["1", "1", "a"], ["2", "2", null], ["2", "2", null],
    ])
  })

  test("a change of the objects right after the call doesn't count", async ({ server }) => {
    const all = received(server)
    const [fromClient, fromEndpoint, fromCall] = [{ "X-Client": "1" }, { "X-Endpoint": "1" }, { "X-Call": "1" }]
    const client = createClient({ baseURL, headers: fromClient })
    const reading = client.fetch(endpoint("GET", "/todos", { tags: ["todos"], headers: fromEndpoint }), {}, { headers: fromCall })
    const saving = client.fetch(endpoint("PATCH", "/todos/1", { body: type<object>(), headers: fromEndpoint }), { body: {} }, { headers: fromCall })
    fromClient["X-Client"] = fromEndpoint["X-Endpoint"] = fromCall["X-Call"] = "2"
    await Promise.all([reading, saving])
    expect(all.map((headers) => ["X-Client", "X-Endpoint", "X-Call"].map((name) => headers.get(name)))).toEqual([
      ["1", "1", "1"], ["1", "1", "1"],
    ])
  })

  test("can replace the Content-Type, and a plugin has the last word", async ({ server }) => {
    const all = received(server)
    const last: Plugin = {
      name: "last",
      handle(request, next) {
        const headers = new Headers(request.headers)
        headers.set("X-Seen", headers.get("X-Who")!)
        headers.set("X-Who", "plugin")
        return next({ ...request, headers })
      },
    }
    const client = createClient({ baseURL, plugins: [last] })
    const headers = { "X-Who": "call", "Content-Type": "application/vnd.api+json" }
    await client.fetch(addTodo, { body: { title: "a" } }, { headers })
    expect(["X-Seen", "X-Who", "Content-Type"].map((name) => all[0]!.get(name))).toEqual([
      "call",
      "plugin",
      "application/vnd.api+json",
    ])
  })

  test.for(["https://files.test/a", "https://api.test:8443/a"] as const)(
    "the client's don't go to %s, but the endpoint's and the call's do",
    async (url, { server }) => {
      const all = received(server)
      server.use(http.get(url, () => HttpResponse.json(null)))
      const headers = { "X-API-Key": "secret" }
      const client = createClient({ baseURL, headers, allowedOrigins: [url] })
      const file = endpoint("GET", url, { tags: ["file"], headers: { "X-Endpoint": "1" } })
      await client.fetch(file, {}, { headers: { "X-Call": "1" } })
      expect(["X-API-Key", "X-Endpoint", "X-Call"].map((name) => all[0]!.get(name))).toEqual([null, "1", "1"])
    },
  )

  test("the client's go along when a plugin sends the request to another allowed domain", async ({ server }) => {
    const all = received(server)
    const url = "https://backup.test/todos"
    server.use(http.get(url, () => HttpResponse.json([])))
    const backup: Plugin = { name: "backup", handle: (request, next) => next({ ...request, url }) }
    const client = createClient({ baseURL, allowedOrigins: [url], headers: { "X-API-Key": "key" }, plugins: [backup] })
    await expect(client.fetch(listTodos)).resolves.toEqual([])
    expect(all.map((headers) => headers.get("X-API-Key"))).toEqual(["key"])
  })

  test("an undefined value is left out and an empty one is sent", async ({ server }) => {
    const all = received(server)
    const client = createClient({ baseURL, headers: { "X-Client": "1", "X-Empty": "1" } })
    await client.fetch(listTodos, {}, { headers: { "X-Tenant": undefined, "X-Client": undefined, "X-Empty": "" } })
    expect(["X-Tenant", "X-Client", "X-Empty"].map((name) => all[0]!.get(name))).toEqual([null, "1", ""])
  })

  test("a value that headers can't hold isn't repeated in the error", async ({ client, sent }) => {
    const error: Error = await client.fetch(listTodos, {}, { headers: { "X-API-Key": "secret\nx" } }).catch((e) => e)
    expect(error.message).toBe(
      `GET /todos: the "X-API-Key" header has characters in its name or value that headers can't hold.`,
    )
    expect(error.cause).toBeUndefined()
    expect(sent).toEqual([])
  })
})

describe("errors", () => {
  test("a 404 throws HttpError with the status and body", async ({ client }) => {
    const error = await client.fetch(getTodo, { path: { id: 9 } }).catch((error) => error)

    expect(error).toBeInstanceOf(HttpError)
    expect(error).toMatchObject({
      status: 404,
      body: { reason: "no such todo" },
      message: "GET /todos/:id failed with status 404.",
    })
  })

  test("a JSON type with a prefix is parsed too", async ({ client, server }) => {
    server.use(
      http.get(`${baseURL}/todos`, () =>
        new HttpResponse('{"title":"Nope"}', {
          status: 400,
          headers: { "Content-Type": "application/problem+json" },
        }),
      ),
    )
    await expect(client.fetch(listTodos)).rejects.toMatchObject({ status: 400, body: { title: "Nope" } })
  })

  test("an error page that claims to be JSON still gives an HttpError", async ({ client, server }) => {
    server.use(
      http.get(`${baseURL}/todos`, () =>
        new HttpResponse("<h1>Bad gateway</h1>", {
          status: 502,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    )
    await expect(client.fetch(listTodos)).rejects.toMatchObject({
      name: "HttpError",
      body: "<h1>Bad gateway</h1>",
    })
  })

  test("no answer throws NetworkError", async ({ client, server }) => {
    server.use(http.get(`${baseURL}/todos`, () => HttpResponse.error()))
    const error = await client.fetch(listTodos).catch((error) => error)
    expect(error).toBeInstanceOf(NetworkError)
    expect(error.message).toBe("GET /todos got no answer.")
  })

  test("a slow answer throws TimeoutError after 30 seconds", async ({ client, server, clock }) => {
    server.use(http.get(`${baseURL}/todos`, () => delay("infinite")))
    const result = client.fetch(listTodos).catch((error) => error)

    await clock.tick(29_999)
    await expect(Promise.race([result, "still waiting"])).resolves.toBe("still waiting")
    await clock.tick(1)
    const error = await result
    expect(error).toBeInstanceOf(TimeoutError)
    expect((error as Error).message).toBe("GET /todos took longer than 30000 ms.")
  })

  test("the timeout also covers a body that gets stuck", async () => {
    const client = createClient({
      baseURL,
      timeout: 20,
      transport: async () => new Response(new ReadableStream()),
    })
    await expect(client.fetch(listTodos)).rejects.toBeInstanceOf(TimeoutError)
  })

  test("an endpoint can have its own timeout, and Infinity means none", async ({ server }) => {
    server.use(http.get(`${baseURL}/report`, async () => (await delay(60), HttpResponse.json("ok"))))
    const client = createClient({ baseURL, timeout: 20 })

    await expect(client.fetch(endpoint("GET", "/report", { tags: ["report"] }))).rejects.toBeInstanceOf(TimeoutError)
    await expect(client.fetch(endpoint("GET", "/report", { tags: ["report"], timeout: Infinity }))).resolves.toBe("ok")
  })

  test("a call you cancel throws AbortError", async ({ client, server }) => {
    server.use(http.get(`${baseURL}/todos`, () => delay("infinite")))
    const controller = new AbortController()
    const result = client.fetch(listTodos, {}, { signal: controller.signal })
    controller.abort()
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
  })

  test("a save you cancel throws AbortError", async ({ client, server }) => {
    server.use(http.post(`${baseURL}/todos`, () => delay("infinite")))
    const controller = new AbortController()
    const result = client.fetch(addTodo, { body: { title: "x" } }, { signal: controller.signal })
    setTimeout(() => controller.abort())
    await expect(result).rejects.toMatchObject({ name: "AbortError" })
  })

  test("a call that is cancelled before it starts sends nothing", async ({ client, sent }) => {
    const signal = AbortSignal.abort()
    await expect(client.fetch(listTodos, {}, { signal })).rejects.toMatchObject({ name: "AbortError" })
    await expect(client.fetch(addTodo, { body: { title: "x" } }, { signal })).rejects.toMatchObject({
      name: "AbortError",
    })
    expect(sent).toEqual([])
  })

  test("a call that is cancelled while a plugin works sends nothing", async ({ sent }) => {
    const controller = new AbortController()
    const slow: Plugin = {
      name: "slow",
      async handle(request, next) {
        controller.abort()
        return next(request)
      },
    }
    const client = createClient({ baseURL, plugins: [slow] })
    const saving = client.fetch(addTodo, { body: { title: "x" } }, { signal: controller.signal })
    await expect(saving).rejects.toMatchObject({ name: "AbortError" })
    expect(sent).toEqual([])
  })
})

describe("plugins", () => {
  test("run in the order of the list and can change request and response", async ({ server }) => {
    const steps: string[] = []
    const step = (name: string): Plugin => ({
      name,
      async handle(request, next) {
        steps.push(`${name} before`)
        const headers = new Headers(request.headers)
        headers.append("X-Steps", name)
        const response = await next({ ...request, headers })
        steps.push(`${name} after ${response.status}`)
        return response
      },
    })
    server.use(
      http.get(`${baseURL}/todos`, ({ request }) => HttpResponse.json(request.headers.get("X-Steps"))),
    )
    const client = createClient({ baseURL, plugins: [step("a"), step("b")] })

    await expect(client.fetch(listTodos)).resolves.toBe("a, b")
    expect(steps).toEqual(["a before", "b before", "b after 200", "a after 200"])
  })

  test("see error statuses as responses, and can send again", async ({ server }) => {
    server.use(http.get(`${baseURL}/todos`, () => new HttpResponse(null, { status: 503 }), { once: true }))
    const again: Plugin = {
      name: "again",
      async handle(request, next) {
        const response = await next(request)
        return response.status === 503 ? next(request) : response
      },
    }
    const client = createClient({ baseURL, plugins: [again] })
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
  })
})

test("the transport can be replaced", async ({ sent }) => {
  const client = createClient({
    baseURL,
    transport: async (request) => Response.json({ sentTo: request.url }),
  })
  await expect(client.fetch(getTodo, { path: { id: 1 } })).resolves.toEqual({
    sentTo: `${baseURL}/todos/1`,
  })
  expect(sent).toEqual([])
})
