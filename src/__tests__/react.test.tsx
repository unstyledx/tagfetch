import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react"
import { http, HttpResponse } from "msw/http"
import type { SetupServer } from "msw/node"
import { Component, StrictMode, useEffect, version, type ReactNode } from "react"
import { createClient, endpoint, HttpError, type, type Client } from "tagfetch"
import { TagfetchProvider, useMutation, useQuery } from "tagfetch/react"
import { afterEach, describe, expect, vi } from "vitest"
import { addTodo, getTodo, listTodos, updateTodo } from "./endpoints.js"
import { todos, type Todo } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { holdBack } from "./hold-back.js"
import { test } from "./test.js"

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
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(sent).toHaveLength(1)
  })

  test("a file that moves on the screen isn't loaded again, but one that comes back is", async ({ client, server, sent }) => {
    server.use(http.get(`${baseURL}/files/1`, () => HttpResponse.text("photo")))
    const file = endpoint("GET", "/files/1", { parse: "blob", tags: ["file"] })
    const Size = () => `${useQuery(file).data?.size ?? "Loading"}`
    const inside = (child: ReactNode) => (
      <StrictMode>
        <TagfetchProvider client={client}>{child}</TagfetchProvider>
      </StrictMode>
    )
    const view = render(inside(<Size />))
    await shows("5")
    view.rerender(inside(<p><Size /></p>))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(text()).toBe("5")
    expect(sent).toHaveLength(1)
    view.rerender(inside(null))
    await act(async () => {})
    view.rerender(inside(<Size />))
    expect(text()).toBe("Loading")
    await shows("5")
    expect(sent).toHaveLength(2)
  })

  test("an endpoint that is made inside a component doesn't cause a loop", async ({ client, sent }) => {
    function Inline() {
      const query = useQuery(endpoint("GET", "/todos", { tags: ["todos"], freshFor: 0 }))
      return query.isLoading ? "Loading" : "Done"
    }
    show(client, <Inline />)
    await shows("Done")
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(sent).toHaveLength(1)
  })

  test("another input with the same tags keeps the data without a request or a loop, and a reload uses it", async ({ client, sent }) => {
    const forgetful = endpoint("GET", "/todos/:id", { response: type<Todo>(), tags: ["todo"] })
    const renders = vi.fn()
    function Page({ id }: { id: number }) {
      renders()
      const todo = useQuery(forgetful, { path: { id } })
      return todo.data?.title ?? "No data"
    }
    const inside = (id: number) => (
      <TagfetchProvider client={client}>
        <Page id={id} />
      </TagfetchProvider>
    )
    const view = render(inside(1))
    await shows("Buy milk")
    renders.mockClear()
    view.rerender(inside(2))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(text()).toBe("Buy milk")
    expect(renders).toHaveBeenCalledTimes(1)
    expect(sent).toEqual(["GET /todos/1"])
    act(() => client.invalidate(["todo"]))
    await shows("Call mom")
    expect(sent).toEqual(["GET /todos/1", "GET /todos/2"])
  })

  test("reads with a POST too", async ({ client, server, sent }) => {
    server.use(http.post(`${baseURL}/search`, async ({ request }) => HttpResponse.json([await request.json()])))
    const search = endpoint("POST", "/search", {
      body: type<string>(),
      response: type<string[]>(),
      tags: ({ body }) => ["search", body],
    })
    function Results() {
      const found = useQuery(search, { body: "milk" })
      return found.data?.join() ?? "No data"
    }
    show(client, <Results />)
    await shows("milk")
    expect(sent).toEqual(["POST /search"])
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

  test("follows the provider when it gets another client", async ({ client }) => {
    const other = createClient({ baseURL, transport: async () => Response.json([{ id: 9, title: "Other" }]) })
    const inside = (current: Client) => (
      <TagfetchProvider client={current}>
        <List />
      </TagfetchProvider>
    )
    const view = render(inside(client))
    await shows("Buy milk,Call mom ")
    view.rerender(inside(other))
    await shows("Other ")
  })

  test("without a provider it says what is missing", () => {
    const quiet = (event: Event) => event.preventDefault()
    window.addEventListener("error", quiet)
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect(() => render(<List />)).toThrow("<TagfetchProvider client={client}>")
    vi.restoreAllMocks()
    window.removeEventListener("error", quiet)
  })
})

describe("tags that depend on more than the input", () => {
  const setup = (server: SetupServer) => {
    const settings = { language: "en" }
    const client = createClient({ baseURL, headers: () => ({ "Accept-Language": settings.language }) })
    const help = endpoint("GET", "/help", { response: type<string>(), tags: () => ["help", settings.language] })
    server.use(http.get(`${baseURL}/help`, ({ request }) => HttpResponse.json(request.headers.get("Accept-Language"))))
    function Help({ onMount }: { onMount?: () => void }) {
      useEffect(() => onMount?.(), [])
      return useQuery(help).data ?? "Loading"
    }
    return { client, settings, help, Help }
  }

  test.for(["invalidate", "clear"] as const)("%s shows the new language", async (how, { server, sent }) => {
    const { client, settings, help, Help } = setup(server)
    show(client, <Help />)
    await shows("en")
    settings.language = "hi"
    act(() => (how === "clear" ? client.clear() : client.invalidate(["help"])))
    await shows("hi")
    expect(sent).toHaveLength(2)
    settings.language = "en"
    expect(client.getData(help)).toBe(how === "clear" ? undefined : "en")
    act(() => client.invalidate(["help"]))
    await shows("en")
  })

  test.for(["invalidate", "clear"] as const)("%s also does while the old one still loads", async (how, { server }) => {
    const { client, settings, Help } = setup(server)
    show(client, <Help />)
    settings.language = "hi"
    act(() => (how === "clear" ? client.clear() : client.invalidate(["help"])))
    await shows("hi")
  })

  test("also when the first answer arrives before `invalidate`", async ({ server }) => {
    const { client, settings, Help } = setup(server)
    const answer = holdBack(server, "/help")
    show(client, <Help />)
    await answer.arrived(1)
    settings.language = "hi"
    await act(() => answer.answer(0, "en"))
    expect(text()).toBe("Loading")
    await answer.arrived(2)
    await act(() => answer.answer(1, "hi"))
    expect(text()).toBe("hi")
  })

  test("also while a save with an early change is running", async ({ server }) => {
    const { client, settings, help, Help } = setup(server)
    const post = holdBack(server, "/todos", "post")
    show(client, <Help />)
    await shows("en")
    const optimistic = (cache: Pick<Client, "setData">) => cache.setData(help, {}, (data) => `${data}!`)
    const saving = client.fetch(addTodo, { body: { title: "Read" } }, { optimistic })
    await shows("en!")
    settings.language = "hi"
    act(() => client.invalidate(["help"]))
    await shows("hi")
    post.answer(0, {})
    await act(() => saving)
    settings.language = "en"
    act(() => client.invalidate(["help"]))
    await shows("en")
  })

  test.for(["invalidate", "clear"] as const)("%s loads all components that shared data and no longer do", async (how, { server }) => {
    const { client, settings } = setup(server)
    const page = endpoint("GET", "/help", {
      query: type<{ language?: string }>(),
      response: type<string>(),
      tags: ({ query }) => ["help", query?.language ?? settings.language],
      headers: ({ query }) => (query?.language ? { "Accept-Language": query.language } : {}),
    })
    const Page = ({ language }: { language?: string }) => `${useQuery(page, { query: { language } }).data ?? "Loading"} `
    show(client, [<Page key="1" />, <Page key="2" language="en" />, <Page key="3" />])
    await shows("en en en ")
    settings.language = "hi"
    act(() => (how === "clear" ? client.clear() : client.invalidate(["help"])))
    expect(text()).toBe(how === "clear" ? "Loading Loading Loading " : "Loading en Loading ")
    await shows("hi en hi ")
  })

  test.for(["invalidate", "clear"] as const)("%s uses the newest input of a component whose tags didn't change with it", async (how, { server, sent }) => {
    const { client, settings } = setup(server)
    const page = endpoint("GET", "/help", {
      query: type<{ language?: string }>(),
      response: type<string>(),
      tags: ({ query }) => ["help", query?.language ?? settings.language],
      headers: ({ query }) => (query?.language ? { "Accept-Language": query.language } : {}),
    })
    const Page = ({ language }: { language?: string }) => useQuery(page, { query: { language } }).data ?? "Loading"
    const inside = (language?: string) => (
      <TagfetchProvider client={client}>
        <Page language={language} />
      </TagfetchProvider>
    )
    const view = render(inside())
    await shows("en")
    view.rerender(inside("en"))
    settings.language = "hi"
    act(() => (how === "clear" ? client.clear() : client.invalidate(["help"])))
    await vi.waitFor(() => expect(sent).toEqual(["GET /help", "GET /help?language=en"]))
    await shows("en")
  })

  test("tags that throw reach the error boundary", async ({ server }) => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { client } = setup(server)
    let user: { name: string } | undefined = { name: "Mia" }
    const profile = endpoint("GET", "/help", { response: type<string>(), tags: () => ["profile", user!.name] })
    const Profile = () => useQuery(profile).data ?? "Loading"
    class Boundary extends Component<{ children: ReactNode }> {
      override state = { failed: false }
      static getDerivedStateFromError = () => ({ failed: true })
      override render = () => (this.state.failed ? "Failed" : this.props.children)
    }
    const view = show(client, <Boundary><Profile /></Boundary>)
    await shows("en")
    user = undefined
    act(() => client.invalidate(["profile"]))
    expect(text()).toBe("Failed")
    view.unmount()
    show(client, <Boundary><Profile /></Boundary>)
    expect(text()).toBe("Failed")
    vi.restoreAllMocks()
  })

  test("without a change, `invalidate` only renders for the new data", async ({ server }) => {
    const { client, help } = setup(server)
    const Counted = vi.fn(() => useQuery(help).data ?? "Loading")
    render(<TagfetchProvider client={client}><Counted /></TagfetchProvider>)
    await shows("en")
    Counted.mockClear()
    act(() => client.invalidate(["help"]))
    expect(Counted).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(Counted).toHaveBeenCalledTimes(1))
  })

  test("many changes in a row, each before the data is there, show the last one", async ({ server }) => {
    const { client, settings, Help } = setup(server)
    show(client, <Help />)
    for (const language of ["hi", "de", "fr", "es", "it", "pt", "ja"]) {
      settings.language = language
      act(() => client.invalidate(["help"]))
    }
    await shows("ja")
  })

  test("tags that differ every time are an error, not endless renders or requests", () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    let time = 0
    const transport = vi.fn(async () => Response.json("data"))
    const latest = endpoint("GET", "/latest", { tags: () => ["latest", ++time] })
    const Latest = () => String(useQuery(latest).data)
    expect(() => show(createClient({ baseURL, transport }), <Latest />)).toThrow("Maximum update depth exceeded")
    expect(transport).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  test("a change while the component mounts doesn't leave it loading", async ({ server }) => {
    const { client, settings, Help } = setup(server)
    show(client, <Help onMount={() => void (settings.language = "hi")} />)
    await vi.waitFor(() => expect(text()).not.toBe("Loading"))
    act(() => client.invalidate(["help"]))
    await shows("hi")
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

  test("headers go with that one call, and win over the client's", async ({ server }) => {
    const seen: (string | null)[] = []
    server.use(
      http.post(`${baseURL}/todos`, ({ request }) => {
        seen.push(request.headers.get("X-Who"))
        return HttpResponse.json({})
      }),
    )
    const client = createClient({ baseURL, headers: { "X-Who": "client" } })
    const wrapper = (props: { children: ReactNode }) => <TagfetchProvider client={client} {...props} />
    const { mutate } = renderHook(() => useMutation(addTodo), { wrapper }).result.current
    const input = { body: { title: "Read" } }
    await act(async () => mutate(input, { headers: { "X-Who": "call" } }))
    await act(async () => mutate(input))
    expect(seen).toEqual(["call", "client"])
  })

  test("`invalidates` that throws shows its error, and an early change never shows", async ({ client, sent }) => {
    const add = endpoint("POST", "/todos", {
      invalidates: () => {
        throw new Error("no list")
      },
    })
    function Save() {
      const save = useMutation(add, { optimistic: (cache) => cache.setData(listTodos, {}, () => []) })
      return <button onClick={() => save.mutate()}>{`${save.isPending} ${save.error?.message}`}</button>
    }
    show(client, [<List key="1" />, <Save key="2" />])
    await shows("Buy milk,Call mom false undefined")
    click()
    await shows("Buy milk,Call mom false no list")
    expect(sent).toEqual(["GET /todos"])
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
