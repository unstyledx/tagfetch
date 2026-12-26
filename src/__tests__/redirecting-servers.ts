import { createServer, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { test as base } from "vitest"

function listen(server: ReturnType<typeof createServer>): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  })
}

// Real servers, because a fake can't show which headers fetch keeps on a redirect.
export const test = base.extend<{
  otherSite: { url: string; received: IncomingHttpHeaders[] }
  api: { url: string }
}>({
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
