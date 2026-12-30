import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { http, HttpResponse } from "msw/http"
import { createClient, type TagfetchRequest } from "tagfetch"
import { TagfetchProvider } from "tagfetch/react"
import { afterEach, beforeEach, describe, expect, vi } from "vitest"
import type { SetupServer } from "msw/node"
import { getTodo, listTodos } from "../api.js"
import { App } from "../App.js"
import { add } from "../checked.js"
import { client, logOut } from "../client.js"
import { DoneButton } from "../DoneButton.js"
import { client as languageClient, getHelp, setLanguage } from "../language.js"
import { logger } from "../logger.js"
import { addAndRefresh, rename, titleOf } from "../outside-react.js"
import { Photo } from "../Photo.js"
import { session } from "../session.js"
import { oneRefreshForAllTabs } from "../two-tabs.js"
import type { Todo } from "../../src/__tests__/fixtures/todos.js"
import { test } from "../../src/__tests__/test.js"
import { watch } from "../../src/__tests__/watch.js"

const api = "https://api.example.com"
let list: Todo[]
let refreshes: number
let tokens = 0

beforeEach<{ server: SetupServer }>(({ server }) => {
  list = [{ id: 1, title: "Call mom", done: false }]
  refreshes = 0
  session.accessToken = `old-${++tokens}` // a new login for every test
  const loggedIn = (request: Request) => request.headers.get("Authorization") === "Bearer new"
  const refused = () => new HttpResponse(null, { status: 401 })
  server.use(
    http.post(`${api}/auth/refresh`, () => (refreshes++, HttpResponse.json({ accessToken: "new" }))),
    http.get(`${api}/todos`, ({ request }) => (loggedIn(request) ? HttpResponse.json(list) : refused())),
    http.get(`${api}/todos/:id`, ({ request, params }) => {
      if (!loggedIn(request)) return refused()
      const todo = list.find(({ id }) => id === Number(params.id))
      return todo ? HttpResponse.json(todo) : new HttpResponse(null, { status: 404 })
    }),
    http.post(`${api}/todos`, async ({ request }) => {
      if (!loggedIn(request)) return refused()
      const { title } = (await request.json()) as Todo
      const todo = { id: list.length + 1, title, done: false }
      list = [...list, todo]
      return HttpResponse.json(todo)
    }),
  )
})

afterEach(() => {
  cleanup()
  logOut()
})

describe("the example app", () => {
  test("refreshes the token, shows the list and adds to it", async () => {
    render(<App />)
    expect(document.body.textContent).toBe("Loading")
    await screen.findByText("Call mom")
    fireEvent.click(screen.getByText("Add"))
    await screen.findByText("Buy milk")
    expect(refreshes).toBe(1)
  })

  test("logs out by itself when the session is over", async ({ server }) => {
    server.use(http.post(`${api}/auth/refresh`, () => new HttpResponse(null, { status: 401 })))
    render(<App />)
    await screen.findByText("GET /todos failed with status 401.")
    expect(session.accessToken).toBeNull()
  })

  test("stays logged out when the refresh ends after the logout", async ({ server }) => {
    server.use(
      http.post(`${api}/auth/refresh`, () => {
        logOut()
        return HttpResponse.json({ accessToken: "new" })
      }),
    )
    await expect(titleOf(1)).rejects.toMatchObject({ status: 401 })
    expect(session.accessToken).toBeNull()
  })

  test("stays logged in when the refresh fails for another reason", async ({ server }) => {
    server.use(http.post(`${api}/auth/refresh`, () => new HttpResponse(null, { status: 503 })))
    render(<App />)
    await screen.findByText("The token refresh failed")
    expect(session.accessToken).toBe(`old-${tokens}`)
  })

  test("DoneButton shows the change at once and undoes it when the save fails", async ({ server }) => {
    const todo = watch(client, getTodo, { path: { id: 1 } })
    const page = watch(client, listTodos, { query: { page: 1 } })
    await todo.shows(list[0])
    await page.shows(list)
    server.use(http.patch(`${api}/todos/1`, () => new HttpResponse(null, { status: 500 })))
    render(
      <TagfetchProvider client={client}>
        <DoneButton id={1} />
      </TagfetchProvider>,
    )
    fireEvent.click(screen.getByText("Done"))
    expect(todo.state.data).toMatchObject({ done: true })
    expect(page.state.data).toMatchObject([{ done: true }])
    await todo.shows(list[0])
    await page.shows(list)
    todo.stop()
    page.stop()
  })
})

test("Photo shows a photo, and the new one once it is saved", async () => {
  const createObjectURL = vi.fn((file: Blob) => `blob:${file.size}`)
  const revokeObjectURL = vi.fn()
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }))
  const sent: unknown[] = []
  const transport = async ({ method, body }: TagfetchRequest) => {
    if (method === "PUT" && sent.push(body) === 1) return new Response(null, { status: 500 })
    return new Response(sent.length ? "newer" : "old")
  }
  const view = render(
    <TagfetchProvider client={createClient({ baseURL: api, transport })}>
      <Photo id={1} />
    </TagfetchProvider>,
  )
  const shows = (address: string) =>
    vi.waitFor(() => expect(document.querySelector("img")?.getAttribute("src")).toBe(address))
  await shows("blob:3")
  const photo = new File(["newer"], "a.png")
  const pick = () => fireEvent.change(screen.getByLabelText("New photo"), { target: { files: [photo] } })
  pick()
  await screen.findByText("PUT /photos/:id failed with status 500.")
  await shows("blob:3")
  pick()
  await shows("blob:5")
  expect(sent.map((body) => body === photo)).toEqual([true, true])
  view.unmount()
  expect(revokeObjectURL.mock.calls).toEqual([["blob:3"], ["blob:5"]])
  vi.unstubAllGlobals()
})

test("outside React", async () => {
  await expect(titleOf(1)).resolves.toBe("Call mom")
  await expect(titleOf(9)).resolves.toBe("Not found")
  await addAndRefresh("Read")
  await expect(titleOf(2)).resolves.toBe("Read")
  expect(rename(2, "Write")).toMatchObject({ id: 2, title: "Write" })
})

test("a checked body", async () => {
  await expect(add("Read")).resolves.toMatchObject({ title: "Read" })
  await expect(add("")).resolves.toEqual([expect.stringMatching(/^title: /)])
  expect(list).toHaveLength(2)
})

test("the logger writes the endpoint without its values", async () => {
  const log = vi.fn()
  const transport = async () => Response.json({})
  await createClient({ baseURL: api, transport, plugins: [logger(log)] }).fetch(getTodo, { path: { id: 5 } })
  expect(log).toHaveBeenCalledWith(expect.stringMatching(/^GET \/todos\/:id 200 \d+ ms$/))
})

test("the language is sent and kept apart in the cache", async ({ server }) => {
  server.use(http.get(`${api}/help`, ({ request }) => HttpResponse.json(request.headers.get("Accept-Language"))))
  await expect(languageClient.fetch(getHelp)).resolves.toBe("en")
  setLanguage("hi")
  await expect(languageClient.fetch(getHelp)).resolves.toBe("hi")
})

test("two tabs refresh once", async () => {
  let queue: Promise<unknown> = Promise.resolve()
  const request = (_: string, run: () => Promise<unknown>) => (queue = queue.then(run))
  vi.stubGlobal("navigator", { ...navigator, locks: { request } })
  localStorage.setItem("token", "old")

  const { oneRefreshForAllTabs: secondTab } = await vi.importActual<typeof import("../two-tabs.js")>(
    "../two-tabs.js?second",
  )
  const open = (plugin: typeof secondTab) => createClient({ baseURL: api, plugins: [plugin] })
  await Promise.all([open(oneRefreshForAllTabs).fetch(listTodos), open(secondTab).fetch(listTodos)])

  expect(secondTab).not.toBe(oneRefreshForAllTabs)
  expect(refreshes).toBe(1)
  vi.unstubAllGlobals()
  localStorage.clear()
})
