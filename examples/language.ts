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
        return next({ ...request, headers, credentials: "include" }) // any fetch option works here
      },
    },
  ],
})

export const getHelp = endpoint("GET", "/help", {
  response: type<string>(),
  key: () => settings.language, // the URL is the same, so the key has to tell the languages apart
})
