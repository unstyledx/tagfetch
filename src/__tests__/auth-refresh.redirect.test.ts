import { createClient } from "tagfetch"
import { authRefresh } from "tagfetch/auth-refresh"
import { expect } from "vitest"
import { listTodos } from "./endpoints.js"
import { test } from "./redirecting-servers.js"

const connect = (baseURL: string, headers?: Parameters<typeof authRefresh>[0]["headers"]) =>
  createClient({
    baseURL,
    plugins: [authRefresh({ getToken: () => "secret", refresh: () => null, ...(headers && { headers }) })],
  })

test("fetch follows the redirect without the Authorization header", async ({ api, otherSite }) => {
  await expect(connect(api.url).fetch(listTodos)).resolves.toEqual([])
  expect(otherSite.received).toHaveLength(1)
  expect(JSON.stringify(otherSite.received)).not.toContain("secret")
})

test("with a custom token header the request fails and never reaches the other site", async ({ api, otherSite }) => {
  const client = connect(api.url, (token) => ({ "X-Auth-Token": token }))
  await expect(client.fetch(listTodos)).rejects.toMatchObject({
    name: "NetworkError",
    message: "GET /todos got no answer, or a redirect that was not followed.",
  })
  expect(otherSite.received).toEqual([])
})
