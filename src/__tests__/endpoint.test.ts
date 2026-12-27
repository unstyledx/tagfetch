import { endpoint } from "tagfetch"
import { expect, test } from "vitest"

test("a mistake in the URL fails at once", () => {
  expect(() => endpoint("GET", "todos/:id", { tags: ["x"] })).toThrow('must start with "/"')
  expect(() => endpoint("GET", "/todos?page=1", { tags: ["x"] })).toThrow("Put query values in `query`")
  expect(() => endpoint("GET", "javascript:alert(1)", { tags: ["x"] })).toThrow('must start with "/"')
})

test("a mistake in the tags fails at once", () => {
  const untyped = endpoint as (method: string, url: string, options?: object) => unknown
  expect(() => untyped("GET", "/todos")).toThrow("GET /todos needs `tags`. They are its key in the cache.")
  expect(() => untyped("GET", "/todos", { invalidates: ["todos"] })).toThrow("GET /todos needs `tags`")
  for (const method of ["GET", "POST", "DELETE"]) {
    expect(() => untyped(method, "/todos", { tags: ["todos"], invalidates: ["todos"] })).toThrow(
      `${method} /todos can't have both \`tags\`, for reading, and \`invalidates\`, for saving.`,
    )
  }
})
