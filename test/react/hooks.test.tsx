import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { http, HttpResponse } from "msw/http"
import { StrictMode, useState, version, type ReactNode } from "react"
import { endpoint, HttpError, type Client } from "tagfetch"
import { TagfetchProvider, useMutation, useQuery } from "tagfetch/react"
import { afterEach, describe, expect, vi } from "vitest"
import { addTodo, getTodo, listTodos, updateTodo } from "../endpoints.js"
import { todos } from "../fixtures/todos.js"
import { baseURL } from "../handlers.js"
import { test } from "../test.js"
import { holdBack } from "../watch.js"

afterEach(cleanup)

const show = (client: Client, children: ReactNode) =>
  render(
    <StrictMode>
      <TagfetchProvider client={client}>{children}</TagfetchProvider>
    </StrictMode>,
  )

const text = () => document.body.textContent
const shows = (expected: string) => vi.waitFor(() => expect(text()).toBe(expected))

function List({ page }: { page?: number }) {
  const list = useQuery(listTodos, { query: { page } })
  if (list.isLoading) return "Loading "
  if (list.error) return `${list.error.name} `
  return `${list.data.map((todo) => todo.title).join()} `
}

function Title({ id = 1 }: { id?: number }) {
  const todo = useQuery(getTodo, { path: { id } })
  if (todo.isLoading) return "Loading "
  if (todo.error) return `${todo.error.message} `
  return `${todo.data.title} `
}

test("this project runs the React version it is named after", ({ task }) => {
  expect(`react-${version.split(".")[0]}`).toBe(task.file.projectName)
})

describe("useQuery", () => {
  test("shows loading, then the data, with one request in Strict Mode", async ({ client, sent }) => {
    show(client, <List />)
    expect(text()).toBe("Loading ")
    await shows("Buy milk,Call mom ")
    expect(sent).toEqual(["GET /todos"])
  })

  test("components with the same data share one request", async ({ client, sent }) => {
    show(client, [<List key="a" />, <List key="b" />])
    await shows("Buy milk,Call mom Buy milk,Call mom ")
    expect(sent).toHaveLength(1)
  })

  test("shows errors", async ({ client }) => {
    show(client, <Title id={9} />)
    await shows("GET /todos/:id failed with status 404. ")
  })

  test("a wrong path value is an error on screen, not a crash", async ({ client, sent }) => {
    show(client, <Title id={null as never} />)
    await shows('Missing path value "id" for GET /todos/:id ')
    expect(sent).toEqual([])
  })

  test("follows its input and ignores the answer for the old one", async ({ client, server }) => {
    const one = holdBack(server, "/todos/1")
    const view = show(client, <Title id={1} />)
    await one.arrived(1)
    view.rerender(
      <StrictMode>
        <TagfetchProvider client={client}>
          <Title id={2} />
        </TagfetchProvider>
      </StrictMode>,
    )
    await shows("Call mom ")
    await vi.waitFor(() => expect(one.signals[0]!.aborted).toBe(true))
    expect(text()).toBe("Call mom ")
  })

  test("cancels the request when it leaves the screen", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const view = show(client, <List />)
    await list.arrived(1)
    view.unmount()
    await vi.waitFor(() => expect(list.signals[0]!.aborted).toBe(true))
  })

  test("a component that moves while it loads keeps its request", async ({ client, server }) => {
    const list = holdBack(server, "/todos")
    const inside = (child: ReactNode) => (
      <StrictMode>
        <TagfetchProvider client={client}>{child}</TagfetchProvider>
      </StrictMode>
    )
    const view = render(inside(<List />))
    await list.arrived(1)
    view.rerender(
      inside(
        <section>
          <List />
        </section>,
      ),
    )
    await act(() => list.answer(0, todos))
    expect(text()).toBe("Buy milk,Call mom ")
    expect(list.count).toBe(1)
  })

  test("a remount within 30 seconds shows the data at once and sends nothing", async ({ client, sent }) => {
    const view = show(client, <List />)
    await shows("Buy milk,Call mom ")
    view.unmount()
    show(client, <List />)
    expect(text()).toBe("Buy milk,Call mom ")
    expect(sent).toHaveLength(1)
  })

  test("an endpoint that is made inside a component doesn't cause a loop", async ({ client, sent }) => {
    function Inline() {
      const query = useQuery(endpoint("GET", "/todos", { freshFor: 0 }))
      return query.isLoading ? "Loading" : "Done"
    }
    show(client, <Inline />)
    await shows("Done")
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(sent).toHaveLength(1)
  })

  test("client.clear() removes the data from the screen and loads again", async ({ client, server }) => {
    show(client, <List />)
    await shows("Buy milk,Call mom ")
    server.use(http.get(`${baseURL}/todos`, () => HttpResponse.json([{ id: 7, title: "New user", done: false }])))
    act(() => client.clear())
    expect(text()).toBe("Loading ")
    await shows("New user ")
  })

  test("client.setData updates every component that shows the data", async ({ client }) => {
    show(client, [<Title key="a" />, <Title key="b" />])
    await shows("Buy milk Buy milk ")
    act(() => client.setData(getTodo, { path: { id: 1 } }, (todo) => ({ ...todo, title: "Tea" })))
    expect(text()).toBe("Tea Tea ")
  })

  test("without a provider it says what is missing", () => {
    const quiet = (event: Event) => event.preventDefault() // React 18 reports the error a second time
    window.addEventListener("error", quiet)
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(() => render(<List />)).toThrow("<TagfetchProvider client={client}>")
    vi.restoreAllMocks()
    window.removeEventListener("error", quiet)
  })
})

describe("useMutation", () => {
  function Add({ onDone }: { onDone?: (result: unknown) => void }) {
    const add = useMutation(addTodo)
    const save = () => {
      const saving = add.mutate({ body: { title: "Read" } })
      if (onDone) saving.then(onDone, onDone)
    }
    return (
      <button disabled={add.isPending} onClick={save}>
        {add.error ? add.error.name : "Add"}
      </button>
    )
  }
  const click = () => fireEvent.click(screen.getByRole("button"))
  const isPending = () => (screen.getByRole("button") as HTMLButtonElement).disabled

  test("saves, shows that it is busy, and refreshes the list", async ({ client, server, sent }) => {
    const post = holdBack(server, "/todos", "post")
    show(client, [<List key="a" />, <Add key="b" />])
    await shows("Buy milk,Call mom Add")
    click()
    expect(isPending()).toBe(true)

    server.use(http.get(`${baseURL}/todos`, () => HttpResponse.json([...todos, { id: 3, title: "Read" }])))
    await act(() => post.answer(0, {}))
    await vi.waitFor(() => expect(isPending()).toBe(false))
    await shows("Buy milk,Call mom,Read Add")
    expect(sent).toEqual(["GET /todos", "POST /todos", "GET /todos"])
  })

  test("a failed save shows its error without an unhandled rejection, and the next save resets it", async ({ client, server }) => {
    server.use(http.post(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500 }), { once: true }))
    show(client, <Add />)
    click()
    await shows("HttpError")
    expect(isPending()).toBe(false)
    click()
    expect(text()).toBe("Add")
    await vi.waitFor(() => expect(isPending()).toBe(false))
    expect(text()).toBe("Add")
  })

  test("mutate can be awaited", async ({ client, server }) => {
    const onDone = vi.fn()
    show(client, <Add onDone={onDone} />)
    click()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledWith({ id: 3, title: "Read", done: false }))
    await vi.waitFor(() => expect(isPending()).toBe(false))

    server.use(http.post(`${baseURL}/todos`, () => new HttpResponse(null, { status: 500 })))
    click()
    await vi.waitFor(() => expect(onDone).toHaveBeenLastCalledWith(expect.any(HttpError)))
  })

  test("isPending stays true until every save is done, and error belongs to the last one", async ({ client, server }) => {
    const patch = holdBack(server, "/todos/1", "patch")
    let mutate = (_done: boolean): unknown => undefined
    function Saves() {
      const update = useMutation(updateTodo)
      mutate = (done) => update.mutate({ path: { id: 1 }, body: { done } })
      return `${update.isPending} ${update.error?.name}`
    }
    show(client, <Saves />)
    act(() => void mutate(true))
    await patch.arrived(1)
    act(() => void mutate(false))
    await act(() => patch.answer(1, {}))
    expect(text()).toBe("true undefined")
    await act(() => patch.answer(0, null, 500))
    expect(text()).toBe("false undefined")
  })

  test("a save goes on when its component leaves the screen", async ({ client, server }) => {
    const post = holdBack(server, "/todos", "post")
    const onDone = vi.fn()
    const view = show(client, <Add onDone={onDone} />)
    click()
    await post.arrived(1)
    view.unmount()
    await post.answer(0, "saved")
    expect(onDone).toHaveBeenCalledWith("saved")
    expect(post.signals[0]!.aborted).toBe(false)
  })

  test("optimistic shows the change at once and undoes it on failure", async ({ client, server }) => {
    const patch = holdBack(server, "/todos/1", "patch")
    function Rename() {
      const update = useMutation(updateTodo, {
        optimistic: (cache, { path, body }) =>
          cache.setData(getTodo, { path }, (todo) => ({ ...todo, ...body })),
      })
      return (
        <button onClick={() => update.mutate({ path: { id: 1 }, body: { title: "Tea" } })}>
          {update.error?.name}
        </button>
      )
    }
    show(client, [<Title key="a" />, <Rename key="b" />])
    await shows("Buy milk ")
    click()
    expect(text()).toBe("Tea ")
    await act(() => patch.answer(0, null, 500))
    await shows("Buy milk HttpError")
  })
})

test("typing a search quickly shows only the last answer", async ({ client, server }) => {
  const search = endpoint("GET", "/search/:text")
  server.use(http.get(`${baseURL}/search/:text`, ({ params }) => HttpResponse.json(params.text)))
  const slow = holdBack(server, "/search/a")
  function Search() {
    const [value, setValue] = useState("a")
    const result = useQuery(search, { path: { text: value } })
    return (
      <>
        <input value={value} onChange={(event) => setValue(event.target.value)} />
        {result.isLoading ? "Loading" : String(result.data)}
      </>
    )
  }
  show(client, <Search />)
  await slow.arrived(1)
  for (const value of ["ab", "abc"]) fireEvent.change(screen.getByRole("textbox"), { target: { value } })
  await shows("abc")
  await vi.waitFor(() => expect(slow.signals[0]!.aborted).toBe(true))
  expect(text()).toBe("abc")
})
