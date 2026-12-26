import { createClient } from "tagfetch"
import { expect } from "vitest"
import { listTodos } from "./endpoints.js"
import { test } from "./redirecting-servers.js"

test("your own headers go along on a redirect, except Authorization", async ({ api, otherSite }) => {
  const client = createClient({ baseURL: api.url, headers: { "X-Client": "1", Authorization: "Bearer secret" } })
  await expect(client.fetch(listTodos, {}, { headers: { "X-Call": "1" } })).resolves.toEqual([])
  expect(otherSite.received).toMatchObject([{ "x-client": "1", "x-call": "1" }])
  expect(otherSite.received[0]).not.toHaveProperty("authorization")
})
