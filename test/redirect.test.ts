import { createServer, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { createClient } from "tagfetch"
import { authRefresh, type AuthRefreshOptions } from "tagfetch/auth-refresh"
import { expect, test as base } from "vitest"
import { listTodos } from "./endpoints.js"

// Real servers, because a fake can't show which headers fetch keeps on a redirect.
interface Fixtures {
  /** Another site. It keeps the headers of every request it gets. */
  otherSite: { url: string; received: IncomingHttpHeaders[] }
  /** The API. It redirects every request to the other site. */
  api: { url: string }
}

function listen(server: ReturnType<typeof createServer>): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  })
}

const test = base.extend<Fixtures>({
  otherSite: async ({}, use) => {
    const received: IncomingHttpHeaders[] = []
    const server = createServer((request, response) => {
      received.push(request.headers)
      response.setHeader("Content-Type", "application/json").end("[]")
    })
    await use({ url: await listen(server), received })
    server.closeAllConnections()
    server.close()
  },
  api: async ({ otherSite }, use) => {
    const server = createServer((_, response) => {
      response.writeHead(302, { Location: `${otherSite.url}/stolen` }).end()
    })
    await use({ url: await listen(server) })
    server.closeAllConnections()
    server.close()
  },
})

const connect = (baseURL: string, headers?: AuthRefreshOptions["headers"]) =>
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
