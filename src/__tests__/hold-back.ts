import { http, HttpResponse } from "msw/http"
import type { SetupServer } from "msw/node"
import { vi } from "vitest"
import { baseURL } from "./handlers.js"

export function holdBack(server: SetupServer, path: string, method: "get" | "post" | "patch" = "get") {
  const waiting: ((response: Response) => void)[] = []
  const signals: AbortSignal[] = []
  const delivered = new Set<string>()
  const realFetch = globalThis.fetch
  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    const response = await realFetch(...args)
    const name = response.headers.get("X-Answer")
    if (!name) return response
    const body = await response.arrayBuffer()
    delivered.add(name)
    return new Response(body, response)
  })
  server.use(
    http[method](`${baseURL}${path}`, ({ request }) => {
      signals.push(request.signal)
      return new Promise<Response>((resolve) => waiting.push(resolve)) as Promise<HttpResponse<any>>
    }),
  )
  const arrived = (count: number) =>
    vi.waitFor(() => {
      if (waiting.length < count) throw new Error(`${waiting.length} of ${count} requests arrived`)
    })
  return {
    arrived,
    async answer(index: number, data: unknown, status = 200) {
      await arrived(index + 1)
      const name = `${method} ${path} ${index}`
      waiting[index]!(Response.json(data, { status, headers: { "X-Answer": name } }))
      await vi.waitFor(() => {
        if (!delivered.has(name) && !signals[index]!.aborted) throw new Error(`${name} did not arrive`)
      })
    },
    get count() {
      return waiting.length
    },
    signals,
  }
}
