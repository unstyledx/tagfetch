import { createClient, endpoint, type } from "tagfetch"

export const settings = { language: "en" }

export const client = createClient({
  baseURL: "https://api.example.com",
  headers: () => ({ "Accept-Language": settings.language }),
})

export const getHelp = endpoint("GET", "/help", {
  response: type<string>(),
  tags: () => ["help", settings.language],
})
