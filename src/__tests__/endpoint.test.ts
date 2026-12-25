import { endpoint } from "tagfetch"
import { expect, test } from "vitest"

test("a mistake in the URL fails at once", () => {
  expect(() => endpoint("GET", "todos/:id")).toThrow('must start with "/"')
  expect(() => endpoint("GET", "/todos?page=1")).toThrow("Put query values in `query`")
  expect(() => endpoint("GET", "javascript:alert(1)")).toThrow('must start with "/"')
})
