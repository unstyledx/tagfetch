import { HttpError, NetworkError, TimeoutError, ValidationError } from "tagfetch"
import { expect, test } from "vitest"

test("every error is a real Error with its own name", () => {
  const errors = [
    new HttpError("a", 404, { reason: "gone" }),
    new NetworkError("b"),
    new TimeoutError("c"),
    new ValidationError("d", "request", []),
  ]

  expect(errors.map((error) => error.name)).toEqual([
    "HttpError",
    "NetworkError",
    "TimeoutError",
    "ValidationError",
  ])
  expect(errors.every((error) => error instanceof Error)).toBe(true)
  expect(errors[0]).toMatchObject({ status: 404, body: { reason: "gone" } })
})
