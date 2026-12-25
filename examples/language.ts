import { createClient, endpoint, type } from "tagfetch"

export const settings = { language: "en" }

export const client = createClient({
  baseURL: "https://api.example.com",
  plugins: [
    {
      name: "language",
      handle(request, next) {
        const headers = new Headers(request.headers)
        headers.set("Accept-Language", settings.language)
        return next({ ...request, headers })
      },
    },
  ],
})

export const getHelp = endpoint("GET", "/help", {
  response: type<string>(),
  key: () => settings.language,
})
