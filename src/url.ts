import { nameOf, type Endpoint } from "./endpoint.js"
import { ValidationError } from "./errors.js"

type Values = Readonly<Record<string, unknown>>

export function parseBaseURL(baseURL: string): string {
  const url = new URL(baseURL, globalThis.location?.href)
  if (!/^https?:[^?#]*$/.test(url.href)) {
    throw new Error(`baseURL "${baseURL}" must be an http(s) URL without "?" or "#".`)
  }
  return url.href.replace(/\/+$/, "")
}

// Joined as text, so a URL that starts with "//" stays on the base host.
export function joinURL(baseURL: string, url: string): URL {
  return new URL(url.startsWith("/") ? baseURL + url : url)
}

// Path values are encoded more strictly than the URLs that people write, such as "/users/a@b.test".
export function comparable(url: URL): string {
  return url.origin + url.pathname.replace(/[^\w/%.~!*'()-]/g, encodeURIComponent)
}

export function buildURL(baseURL: string, endpoint: Endpoint, path: Values = {}, query: Values = {}): URL {
  const filled = endpoint.url
    .split("/")
    .map((segment) => (segment.startsWith(":") ? pathValue(endpoint, path, segment.slice(1)) : segment))
    .join("/")
  const url = joinURL(baseURL, filled)

  for (const [name, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item === undefined || item === null) continue
      if (!["string", "number", "boolean"].includes(typeof item)) {
        throw invalid(
          `Query value "${name}" for ${nameOf(endpoint)} must be text, a number, true or false, or a list of those`,
          name,
        )
      }
      url.searchParams.append(name, String(item))
    }
  }
  url.searchParams.sort()
  return url
}

function pathValue(endpoint: Endpoint, path: Values, name: string): string {
  const value = Object.hasOwn(path, name) ? path[name] : undefined
  if (value === undefined || value === null || value === "") {
    throw invalid(`Missing path value "${name}" for ${nameOf(endpoint)}`, name)
  }
  // URLs resolve "." and ".." even when they are encoded.
  if ((typeof value !== "string" && typeof value !== "number") || value === "." || value === "..") {
    throw invalid(`Path value "${name}" for ${nameOf(endpoint)} cannot be used in a URL`, name)
  }
  return encodeURIComponent(value)
}

function invalid(message: string, name: string): ValidationError {
  return new ValidationError(message, "request", [{ path: [name], message }])
}
