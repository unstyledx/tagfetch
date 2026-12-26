import { http, HttpResponse } from "msw/http"
import { createClient, endpoint, type } from "tagfetch"
import { describe, expect } from "vitest"
import { getTodo } from "./endpoints.js"
import { baseURL } from "./handlers.js"
import { test } from "./test.js"

const search = endpoint("GET", "/search", { query: type<Record<string, unknown>>(), tags: ["search"] })

describe("path values", () => {
  test("a missing one is named and nothing is sent", async ({ client, sent }) => {
    for (const id of [undefined, null, ""]) {
      await expect(client.fetch(getTodo, { path: { id: id as never } })).rejects.toMatchObject({
        name: "ValidationError",
        stage: "request",
        issues: [{ path: ["id"] }],
        message: 'Missing path value "id" for GET /todos/:id',
      })
    }
    expect(sent).toEqual([])
  })

  test("a name that every object has is still missing", async ({ client }) => {
    const odd = endpoint("GET", "/x/:constructor", { tags: ["x"] })
    await expect(client.fetch(odd, { path: {} as never })).rejects.toThrow('Missing path value "constructor"')
  })

  test.for([
    "../admin",
    "..%2fadmin",
    "a/b",
    "a\\b",
    "?admin=true",
    "#top",
    "//evil.test",
    "@evil.test",
    "https://evil.test",
    "a b\r\nHost: evil.test",
    "नमस्ते",
  ])("%j stays one piece of the path", async (id, { client, server }) => {
    let received: string | undefined
    server.use(
      http.get(`${baseURL}/todos/*`, ({ request }) => {
        received = request.url
        return HttpResponse.json({})
      }),
    )
    await client.fetch(getTodo, { path: { id } })

    const url = new URL(received!)
    expect(url.origin).toBe(baseURL)
    expect(url.search).toBe("")
    expect(url.pathname.split("/")).toHaveLength(3)
    expect(decodeURIComponent(url.pathname.split("/")[2]!)).toBe(id)
  })

  test.for([".", "..", {}, ["a"], true])("%j is refused", async (id, { client, sent }) => {
    await expect(client.fetch(getTodo, { path: { id: id as never } })).rejects.toMatchObject({
      name: "ValidationError",
      stage: "request",
      message: 'Path value "id" for GET /todos/:id cannot be used in a URL',
    })
    expect(sent).toEqual([])
  })
})

describe("query values", () => {
  test("are encoded and sorted, lists repeat, and empty ones are left out", async ({ client, server, sent }) => {
    server.use(http.get(`${baseURL}/search`, () => HttpResponse.json([])))
    await client.fetch(search, {
      query: { q: "a&admin=true#x", b: [2, 1], a: false, no: undefined, none: null },
    })
    expect(sent).toEqual(["GET /search?a=false&b=2&b=1&q=a%26admin%3Dtrue%23x"])
  })

  test("an object is refused, because servers disagree on how to write it", async ({ client, sent }) => {
    await expect(client.fetch(search, { query: { filter: { a: 1 } } })).rejects.toMatchObject({
      name: "ValidationError",
      issues: [{ path: ["filter"] }],
      message:
        'Query value "filter" for GET /search must be text, a number, true or false, or a list of those',
    })
    expect(sent).toEqual([])
  })
})

describe("other origins", () => {
  const file = endpoint("GET", "https://files.test/:name", { tags: ["x"] })

  test("are refused unless they are allowed", async ({ client, server, sent }) => {
    server.use(http.get("https://files.test/a", () => HttpResponse.json("file")))
    await expect(client.fetch(file, { path: { name: "a" } })).rejects.toThrow(
      "GET https://files.test/:name was not sent, because https://files.test is not in allowedOrigins.",
    )
    expect(sent).toEqual([])

    const open = createClient({ baseURL, allowedOrigins: ["https://files.test"] })
    await expect(open.fetch(file, { path: { name: "a" } })).resolves.toBe("file")
  })

  test("a different port or http instead of https is another origin", async ({ client }) => {
    for (const url of ["http://api.test/todos", "https://api.test:8443/todos", "https://api.test.evil.test/"]) {
      await expect(client.fetch(endpoint("GET", url, { tags: ["x"] }))).rejects.toThrow("not in allowedOrigins")
    }
  })

  test("a path value can't choose the host", async ({ client }) => {
    const odd = endpoint("GET", "https://:host/todos", { tags: ["x"] })
    await expect(client.fetch(odd, { path: { host: "evil.test" } })).rejects.toThrow("not in allowedOrigins")
  })

  test("a plugin can't send a request to an origin that isn't allowed", async () => {
    const client = createClient({
      baseURL,
      plugins: [{ name: "x", handle: (request, next) => next({ ...request, url: "https://evil.test/" }) }],
    })
    await expect(client.fetch(search)).rejects.toThrow("https://evil.test is not in allowedOrigins")
  })

  test('a URL that starts with "//" stays on the base host', async ({ client, server, sent }) => {
    server.use(http.get(/api\.test/, () => HttpResponse.json("ok")))
    await client.fetch(endpoint("GET", "//evil.test/todos", { tags: ["x"] }))
    expect(sent).toEqual(["GET //evil.test/todos"])
  })
})

test("a mistake in the base URL fails at once", () => {
  expect(() => createClient({ baseURL: "/api" })).toThrow() // Node has no page to be relative to
  for (const end of ["?a=1", "?", "#"]) {
    expect(() => createClient({ baseURL: `https://api.test/${end}` })).toThrow("baseURL")
  }
  for (const baseURL of ["file:///etc", "blob:https://api.test/1"]) {
    expect(() => createClient({ baseURL })).toThrow("baseURL")
  }
})

test('a "__proto__" in the JSON changes no other object', async ({ client, server }) => {
  server.use(
    http.get(`${baseURL}/search`, () =>
      new HttpResponse('{"__proto__": {"admin": true}, "constructor": {"prototype": {"admin": true}}}', {
        headers: { "Content-Type": "application/json" },
      }),
    ),
  )
  await client.fetch(search)
  expect(({} as { admin?: boolean }).admin).toBeUndefined()
})
