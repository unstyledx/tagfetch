import { createClient, endpoint } from "tagfetch"
import { expect } from "vitest"
import { listTodos } from "./endpoints.js"
import { baseURL } from "./handlers.js"
import { test } from "./test.js"

test("two clients share nothing", async ({ client, sent }) => {
  await client.fetch(listTodos)
  await createClient({ baseURL }).fetch(listTodos)
  expect(sent).toHaveLength(2)
})

test("a client keeps 500 entries unless you change it", async () => {
  const client = createClient({ baseURL, transport: async () => Response.json("data") })
  const item = endpoint("GET", "/items/:id", { tags: ({ path }) => ["items", path.id] })
  const ids = Array.from({ length: 501 }, (_, index) => index + 1)
  for (const id of ids) await client.fetch(item, { path: { id } })
  expect(ids.filter((id) => client.getData(item, { path: { id } }) === undefined)).toEqual([1])
})
