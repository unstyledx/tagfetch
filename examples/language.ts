import { createClient, endpoint, type } from "tagfetch"

const settings = { language: "en" }

export const client = createClient({
  baseURL: "https://api.example.com",
  headers: () => ({ "Accept-Language": settings.language }),
})

export const getHelp = endpoint("GET", "/help", {
  response: type<string>(),
  tags: () => ["help", settings.language],
})

export function setLanguage(language: string) {
  settings.language = language
  client.invalidate(["help"]) // components on screen read their tags again and load the new language
}
