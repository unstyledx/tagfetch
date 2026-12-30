import { http, HttpResponse } from "msw/http"
import { delay } from "msw/utils/delay"
import { createClient, endpoint, HttpError, TimeoutError, type, type Client, type TagfetchRequest } from "tagfetch"
import { authRefresh } from "tagfetch/auth-refresh"
import { retry } from "tagfetch/retry"
import { beforeEach, describe, expect, vi } from "vitest"
import { addTodo, getTodo, listTodos } from "./endpoints.js"
import { todos } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { holdBack } from "./hold-back.js"
import { test } from "./test.js"

const good = "good-token"

function setup(options: { token?: string | null } & Partial<Parameters<typeof authRefresh>[0]> = {}) {
  const session = { token: options.token === undefined ? "old-token" : options.token }
  const refresh = vi.fn(async (): Promise<string | null> => (session.token = good))
  const onExpired = vi.fn()
  const client = createClient({
    baseURL,
    allowedOrigins: ["https://files.test", "https://api.test:8443"],
    plugins: [authRefresh({ getToken: () => session.token, refresh, onExpired, ...options })],
  })
  return { client, session, refresh, onExpired }
}

const callThree = (client: Client) =>
  Promise.allSettled([
    client.fetch(listTodos),
    client.fetch(getTodo, { path: { id: 1 } }),
    client.fetch(getTodo, { path: { id: 2 } }),
  ])

const statusesOf = (results: PromiseSettledResult<unknown>[]) =>
  results.map((result) => (result.status === "rejected" ? result.reason.status : "ok"))

let received: Request[]

beforeEach<{ server: import("msw/node").SetupServer }>(({ server }) => {
  received = []
  server.use(
    http.all(`${baseURL}/*`, ({ request }) => {
      received.push(request)
      if (request.headers.get("Authorization") === `Bearer ${good}`) return // the usual handlers answer
      return HttpResponse.json({ reason: "bad token" }, { status: 401 })
    }),
  )
})

describe("the usual way", () => {
  test("sends the token", async () => {
    const { client, refresh } = setup({ token: good })
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
    expect(refresh).not.toHaveBeenCalled()
  })

  test("many 401s cause one refresh, and every request is sent again", async ({ sent }) => {
    const { client, refresh, onExpired } = setup()
    expect(statusesOf(await callThree(client))).toEqual(["ok", "ok", "ok"])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(onExpired).not.toHaveBeenCalled()
    expect(sent).toHaveLength(6)
  })

  test("a file is sent whole again", async ({ server }) => {
    const { client } = setup()
    server.use(
      http.put(`${baseURL}/files/1`, async ({ request }) => {
        const text = await request.text()
        return request.headers.get("Authorization") === `Bearer ${good}`
          ? HttpResponse.text(text)
          : new HttpResponse(null, { status: 401 })
      }),
    )
    const upload = endpoint("PUT", "/files/1", { body: type<File>() })
    await expect(client.fetch(upload, { body: new File(["photo"], "a.txt") })).resolves.toBe("photo")
  })

  test("a 401 that arrives after the refresh uses the new token", async ({ server }) => {
    const { client, refresh } = setup()
    server.use(
      http.get(`${baseURL}/todos/2`, async ({ request }) => {
        if (request.headers.get("Authorization") === `Bearer ${good}`) return
        await delay(50)
        return new HttpResponse(null, { status: 401 })
      }),
    )
    expect(statusesOf(await callThree(client))).toEqual(["ok", "ok", "ok"])
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  test("a token that getToken doesn't know yet is used too, and the next refresh still works", async () => {
    const refresh = vi.fn(async () => good)
    const { client, onExpired } = setup({ refresh })
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
    await expect(client.fetch(getTodo, { path: { id: 1 } })).resolves.toEqual(todos[0])
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(onExpired).not.toHaveBeenCalled()
  })

  test("a 401 that arrives after such a refresh starts another one", async ({ server }) => {
    const refresh = vi.fn(async () => good)
    refresh.mockRejectedValueOnce(new Error("offline"))
    const { client } = setup({ refresh })
    await expect(client.fetch(listTodos)).rejects.toThrow("offline")
    const late = holdBack(server, "/todos/2")
    const slowCall = client.fetch(getTodo, { path: { id: 2 } })
    await late.arrived(1)
    await client.fetch(listTodos)
    await late.answer(0, null, 401)
    await late.answer(1, "data")
    await expect(slowCall).resolves.toBe("data")
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  test("getToken can be async", async () => {
    let token = good
    const getToken = async () => token
    const refresh = vi.fn(async (): Promise<string | null> => (token = good))
    const { client, onExpired } = setup({ getToken, refresh })
    await client.fetch(listTodos)
    expect(refresh).not.toHaveBeenCalled()

    token = "old-token"
    await expect(client.fetch(getTodo, { path: { id: 1 } })).resolves.toEqual(todos[0])
    expect(refresh).toHaveBeenCalledTimes(1)

    token = "older-token"
    refresh.mockResolvedValue(null)
    await expect(client.fetch(getTodo, { path: { id: 2 } })).rejects.toMatchObject({ status: 401 })
    expect(onExpired).toHaveBeenCalledTimes(1)
  })

  test("a refresh leaves no timer behind", async ({ clock: _ }) => {
    const transport = async (request: TagfetchRequest) =>
      new Response(null, { status: request.headers.get("Authorization") === `Bearer ${good}` ? 204 : 401 })
    const plugins = [authRefresh({ getToken: () => "old", refresh: () => good })]
    await createClient({ baseURL, plugins, transport }).fetch(addTodo, { body: { title: "Read" } })
    expect(vi.getTimerCount()).toBe(0)
  })

  test("a save is sent again with its body", async () => {
    const { client } = setup()
    await expect(client.fetch(addTodo, { body: { title: "Read" } })).resolves.toMatchObject({ title: "Read" })
  })
})

describe("a refresh can't loop", () => {
  test("a second 401 throws", async ({ sent }) => {
    const refresh = vi.fn(async () => "still-bad")
    const { client } = setup({ refresh })
    await expect(client.fetch(listTodos)).rejects.toMatchObject({ name: "HttpError", status: 401 })
    expect(sent).toHaveLength(2)
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  test("when the session is over, onExpired runs once, also for later calls", async ({ sent }) => {
    const refresh = vi.fn(async () => null)
    const { client, onExpired } = setup({ refresh })

    expect(statusesOf(await callThree(client))).toEqual([401, 401, 401])
    expect(statusesOf(await callThree(client))).toEqual([401, 401, 401])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(onExpired).toHaveBeenCalledTimes(1)
    expect(sent).toHaveLength(6)
  })

  test("onExpired can be left out", async () => {
    const { client } = setup({ refresh: async () => null, onExpired: undefined })
    await expect(client.fetch(listTodos)).rejects.toMatchObject({ name: "HttpError", status: 401 })
  })

  test("a new login after that works and can refresh again", async () => {
    const refresh = vi.fn(async (): Promise<string | null> => null)
    const { client, session } = setup({ refresh })
    await callThree(client)

    session.token = "second-session"
    refresh.mockResolvedValue(good)
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
  })
})

describe("the user changes during a refresh", () => {
  test("a new login isn't ended by the old session", async () => {
    let end = (_token: null) => {}
    const refresh = vi.fn(() => new Promise<null>((resolve) => (end = resolve)))
    const { client, session, onExpired } = setup({ refresh })
    const oldCall = client.fetch(listTodos).catch((error) => error)
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())
    session.token = good
    end(null)
    await expect(oldCall).resolves.toMatchObject({ status: 401 })
    expect(onExpired).not.toHaveBeenCalled()
  })

  test("a refresh that removes the old token itself still ends the session", async () => {
    const { client, session, onExpired } = setup({
      refresh: async () => {
        session.token = null
        return null
      },
    })
    await expect(client.fetch(listTodos)).rejects.toMatchObject({ status: 401 })
    expect(onExpired).toHaveBeenCalledTimes(1)
  })
})

describe("a refresh that fails", () => {
  test("throws your own error in every waiting call and doesn't end the session", async () => {
    const failure = new Error("offline")
    const refresh = vi.fn(async (): Promise<string> => {
      throw failure
    })
    const { client, onExpired } = setup({ refresh })
    const results = await callThree(client)

    expect(results.map((result) => (result as PromiseRejectedResult).reason)).toEqual([failure, failure, failure])
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(onExpired).not.toHaveBeenCalled()

    refresh.mockResolvedValue(good) // back online
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
  })

  test("isn't started again by a 401 that arrives after it failed", async ({ server }) => {
    const refresh = vi.fn(async (): Promise<string> => {
      throw new Error("offline")
    })
    const { client } = setup({ refresh })
    server.use(
      http.get(`${baseURL}/todos/2`, async () => {
        await delay(50)
        return new HttpResponse(null, { status: 401 })
      }),
    )
    const results = await callThree(client)
    expect(results.map((result) => (result as PromiseRejectedResult).reason?.message)).toEqual(Array(3).fill("offline"))
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  test("doesn't matter to an older call once the next refresh runs", async ({ server }) => {
    let finish = (_token: string) => {}
    const refresh = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)))
    refresh.mockRejectedValueOnce(new Error("offline"))
    const { client } = setup({ refresh })
    const late = holdBack(server, "/todos/2")
    const slowCall = client.fetch(getTodo, { path: { id: 2 } })
    await late.arrived(1)
    await expect(client.fetch(listTodos)).rejects.toThrow("offline")

    const nextCall = client.fetch(listTodos)
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2))
    await late.answer(0, null, 401)
    finish(good)
    await late.answer(1, "data")
    await expect(slowCall).resolves.toBe("data")
    await expect(nextCall).resolves.toEqual(todos)
  })

  test("can be tried again when it threw before its first await", async () => {
    const refresh = vi.fn((): string => {
      throw new Error("typo")
    })
    const { client } = setup({ refresh })
    await expect(client.fetch(listTodos)).rejects.toThrow("typo")
    refresh.mockReturnValue(good)
    await expect(client.fetch(listTodos)).resolves.toEqual(todos)
  })

  test("gives up after 30 seconds and doesn't end the session", async ({ clock }) => {
    const { client, onExpired } = setup({ refresh: () => new Promise(() => {}) })
    const result = client.fetch(listTodos).catch((error) => error)
    await vi.waitFor(() => expect(received).toHaveLength(1))

    await clock.tick(30_000)
    const error = await result
    expect(error).toBeInstanceOf(TimeoutError)
    expect((error as Error).message).toBe("The token refresh took longer than 30000 ms.")
    expect(onExpired).not.toHaveBeenCalled()
  })

  test("a call can be cancelled while it waits, and the others go on", async () => {
    let finish = (_token: string) => {}
    const refresh = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)))
    const { client } = setup({ refresh })
    const controller = new AbortController()
    const cancelled = client.fetch(listTodos, {}, { signal: controller.signal })
    const other = client.fetch(getTodo, { path: { id: 1 } })
    await vi.waitFor(() => expect(received).toHaveLength(2))
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled())

    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" })
    finish(good)
    await expect(other).resolves.toEqual(todos[0])
  })
})

describe("logged out", () => {
  test("a 401 throws without a refresh, such as a wrong password", async () => {
    const { client, refresh, onExpired } = setup({ token: null })
    await expect(client.fetch(addTodo, { body: { title: "login" } })).rejects.toBeInstanceOf(HttpError)
    expect(received[0]!.headers.has("Authorization")).toBe(false)
    expect(refresh).not.toHaveBeenCalled()
    expect(onExpired).not.toHaveBeenCalled()
  })

  test("logging out while a request runs doesn't start a refresh", async ({ server }) => {
    const { client, session, refresh } = setup()
    server.use(
      http.get(`${baseURL}/todos`, () => {
        session.token = null
        return new HttpResponse(null, { status: 401 })
      }),
    )
    const result = client.fetch(listTodos).catch((error) => error)
    await expect(result).resolves.toMatchObject({ status: 401 })
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe("custom headers and signs", () => {
  test("a repeat, also one by `retry`, sends the client's and the call's headers as they were", async ({ server }) => {
    const busy = () => new HttpResponse(null, { status: 503, headers: { "Retry-After": "0" } })
    let count = 0
    const plugins = [authRefresh({ getToken: () => "old", refresh: async () => good }), retry()]
    const client = createClient({ baseURL, plugins, headers: () => ({ "X-Client": `${++count}` }) })
    const [first, last] = [["Bearer old", "1", "a"], [`Bearer ${good}`, "1", "a"]]
    const answers = [() => new HttpResponse(null, { status: 401 }), busy, () => HttpResponse.json([])]
    const sent: (string | null)[][] = []
    server.use(
      http.get(`${baseURL}/todos`, ({ request: { headers } }) => {
        sent.push(["Authorization", "X-Client", "X-Call"].map((name) => headers.get(name)))
        return answers.shift()!()
      }),
    )
    await client.fetch(listTodos, {}, { headers: { "X-Call": "a" } })
    expect(sent).toEqual([first, last, last])
  })

  test("headers replaces Authorization, and shouldRefresh replaces the 401 check", async ({ server }) => {
    server.use(
      http.get(`${baseURL}/todos`, ({ request }) => {
        expect(request.headers.has("Authorization")).toBe(false)
        return request.headers.get("X-Auth-Token") === good
          ? HttpResponse.json(request.headers.get("X-Tenant"))
          : new HttpResponse(null, { status: 419 })
      }),
    )
    const { client, refresh } = setup({
      headers: (token) => ({ "X-Auth-Token": token, "X-Tenant": "7" }),
      shouldRefresh: (response) => response.status === 419,
    })
    await expect(client.fetch(listTodos)).resolves.toBe("7")
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  test("shouldRefresh can read the body, and so can the call", async ({ server }) => {
    server.use(http.get(`${baseURL}/todos`, () => HttpResponse.json({ code: "OTHER" }, { status: 400 })))
    const { client, refresh } = setup({
      shouldRefresh: async (response) =>
        response.status === 400 && (await response.json()).code === "TOKEN_EXPIRED",
    })
    await expect(client.fetch(listTodos)).rejects.toMatchObject({ status: 400, body: { code: "OTHER" } })
    expect(refresh).not.toHaveBeenCalled()
  })

  test("a refused answer with status 200 is never taken for data", async ({ server }) => {
    server.use(http.get(`${baseURL}/todos`, () => HttpResponse.json({ code: "TOKEN_EXPIRED" })))
    const { client, refresh } = setup({
      shouldRefresh: async (response) => (await response.json()).code === "TOKEN_EXPIRED",
    })
    await expect(client.fetch(listTodos)).rejects.toMatchObject({
      name: "HttpError",
      status: 200,
      body: { code: "TOKEN_EXPIRED" },
    })
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})

describe("the token stays private", () => {
  test.for(["https://files.test/a", "https://api.test:8443/a"] as const)("it isn't sent to %s", async (url, { server }) => {
    let headers: Headers | undefined
    server.use(
      http.get(url, ({ request }) => {
        headers = request.headers
        return new HttpResponse(null, { status: 401 })
      }),
    )
    const { client, refresh } = setup({ token: good })
    await expect(client.fetch(endpoint("GET", url, { tags: ["x"] }))).rejects.toMatchObject({ status: 401 })
    expect([...headers!.values()].join()).not.toContain(good)
    expect(refresh).not.toHaveBeenCalled()
  })

  test("no error shows it", async ({ server }) => {
    const secret = "secret-token"
    const errors: unknown[] = []
    const collect = async (call: Promise<unknown>) => errors.push(await call.catch((error) => error))

    const { client } = setup({ token: secret, refresh: async () => null })
    await collect(client.fetch(listTodos))
    server.use(http.get(`${baseURL}/todos`, () => HttpResponse.error()))
    await collect(client.fetch(listTodos))
    await collect(setup({ token: `${secret}\nx` }).client.fetch(listTodos))
    const leaky = createClient({
      baseURL,
      plugins: [authRefresh({ getToken: () => secret, refresh: () => null })],
      transport: async (request) => {
        throw Object.assign(new Error("failed"), { headers: [...request.headers] })
      },
    })
    await collect(leaky.fetch(listTodos))

    expect(errors.map((error) => (error as Error).name)).toEqual([
      "HttpError",
      "NetworkError",
      "Error",
      "NetworkError",
    ])
    expect((errors[2] as Error).message).toContain('authRefresh: the "Authorization" header has characters')
    for (const error of errors) {
      const { message, stack, cause } = error as Error
      expect(JSON.stringify([message, stack, cause, error])).not.toContain(secret)
    }
  })
})

test("the plugin has a name", () => {
  expect(authRefresh({ getToken: () => null, refresh: () => null }).name).toBe("auth-refresh")
})
