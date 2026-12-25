import type { Plugin } from "tagfetch"

export const logger = (log: (line: string) => void = console.log): Plugin => ({
  name: "logger",
  async handle(request, next) {
    const started = Date.now()
    const response = await next(request)
    // `endpoint` holds no values and no token, unlike `url` and `headers`.
    log(`${request.endpoint} ${response.status} ${Date.now() - started} ms`)
    return response
  },
})
