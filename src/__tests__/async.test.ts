import { getEventListeners } from "node:events"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { abortable, after } from "../async.js"

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

test("a wait that setTimeout can't hold never ends, instead of ending at once", () => {
  const longest = vi.fn()
  const tooLong = vi.fn()
  after(2 ** 31 - 1, longest)
  after(2 ** 31, tooLong)
  vi.advanceTimersByTime(2 ** 31 - 1)
  expect(longest).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(2 ** 31)
  expect(tooLong).not.toHaveBeenCalled()
})

test("a signal that is already aborted stops the wait at once", async () => {
  await expect(abortable(new Promise(() => {}), AbortSignal.abort("stopped"))).rejects.toBe("stopped")
})

test("nothing stays behind on a signal that lives longer", async () => {
  const { signal } = new AbortController()
  await abortable(Promise.resolve(), signal)
  await vi.waitFor(() => expect(getEventListeners(signal, "abort")).toEqual([]))
})
