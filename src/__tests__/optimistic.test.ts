import { http, HttpResponse } from "msw/http"
import { endpoint, type Client } from "tagfetch"
import { describe, expect, vi } from "vitest"
import { getTodo, listTodos, updateTodo } from "./endpoints.js"
import { todos, type Todo } from "./fixtures/todos.js"
import { baseURL } from "./handlers.js"
import { test } from "./test.js"
import { holdBack, watch } from "./watch.js"

const first = { path: { id: 1 } }
const [milk] = todos as [Todo]

const save = (client: Client, change: Partial<Omit<Todo, "id">>) =>
  client.fetch(
    updateTodo,
    { ...first, body: change },
    { optimistic: (cache, { path, body }) => cache.setData(getTodo, { path }, (todo) => ({ ...todo, ...body })) },
  )

const loadedScreen = async (client: Client) => {
  const screen = watch(client, getTodo, first)
  await screen.shows(milk)
  return screen
}

describe("setData", () => {
  test("changes what is on screen and sends nothing", async ({ client, sent }) => {
    const screen = await loadedScreen(client)
    client.setData(getTodo, first, (todo) => ({ ...todo, done: true }))
    expect(screen.state.data).toEqual({ ...milk, done: true })
    expect(client.getData(getTodo, first)).toEqual({ ...milk, done: true })
    expect(sent).toEqual(["GET /todos/1"])
  })

  test("isn't called when the data isn't in the cache", ({ client }) => {
    const update = vi.fn()
    client.setData(getTodo, first, update)
    expect(update).not.toHaveBeenCalled()
    expect(client.getData(getTodo, first)).toBeUndefined()
  })

  test("restarts a refetch that is on its way, so an old answer can't undo the change", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const todo = holdBack(server, "/todos/1")
    client.invalidate({ url: "/todos/1" })
    await todo.arrived(1)
    client.setData(getTodo, first, () => ({ ...milk, title: "mine" }))
    await todo.answer(0, "old answer")
    expect(screen.state.data).toEqual({ ...milk, title: "mine" })
    await todo.answer(1, "new answer")
    expect(screen.state.data).toBe("new answer")
  })
})

describe("optimistic", () => {
  test("shows the change at once, then loads the real data", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const saving = save(client, { done: true })
    expect(screen.state.data).toEqual({ ...milk, done: true })

    const real = { ...milk, done: true, title: "Buy milk!" }
    server.use(http.get(`${baseURL}/todos/1`, () => HttpResponse.json(real)))
    await saving
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await screen.shows(real)
  })

  test("puts the old data back when the save fails, and refetches it", async ({ client, server, sent }) => {
    const screen = await loadedScreen(client)
    server.use(http.patch(`${baseURL}/todos/1`, () => new HttpResponse(null, { status: 500 })))
    const saving = save(client, { done: true })
    expect(screen.state.data).toEqual({ ...milk, done: true })

    await expect(saving).rejects.toMatchObject({ status: 500 })
    expect(screen.state.data).toEqual(milk)
    await vi.waitFor(() => expect(sent).toEqual(["GET /todos/1", "PATCH /todos/1", "GET /todos/1"]))
  })

  test("ignores an old answer that arrives during the save", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const todo = holdBack(server, "/todos/1")
    const patch = holdBack(server, "/todos/1", "patch")
    client.invalidate({ tag: "todos" })
    await todo.arrived(1)

    const saving = save(client, { done: true })
    await todo.answer(0, milk)
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await patch.answer(0, null)
    await saving
    await todo.answer(1, "real")
    expect(screen.state.data).toBe("real")
  })

  test("an invalidation during the save waits for the save", async ({ client, server, sent }) => {
    const screen = await loadedScreen(client)
    const patch = holdBack(server, "/todos/1", "patch")
    const saving = save(client, { done: true })
    await patch.arrived(1)
    client.invalidate({ tag: "todos" })
    expect(screen.state.data).toEqual({ ...milk, done: true })
    expect(sent).toEqual(["GET /todos/1", "PATCH /todos/1"])
    await patch.answer(0, null)
    await saving
    await vi.waitFor(() => expect(sent).toHaveLength(3))
  })

  test("a client.fetch during the save gets the server's data but doesn't change the screen", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const patch = holdBack(server, "/todos/1", "patch")
    const saving = save(client, { done: true })
    client.invalidate({ tag: "todos" })
    await expect(client.fetch(getTodo, first)).resolves.toEqual(milk)
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await patch.answer(0, null)
    await saving
  })

  test("a request from during the save can't undo it afterwards", async ({ client, server }) => {
    const screen = await loadedScreen(client)
    const patch = holdBack(server, "/todos/1", "patch")
    const todo = holdBack(server, "/todos/1")
    const quietSave = endpoint("PATCH", "/todos/:id") // it invalidates nothing
    const saving = client.fetch(quietSave, first, {
      optimistic: (cache) => cache.setData(getTodo, first, (todo) => ({ ...todo, done: true })),
    })
    client.invalidate({ tag: "todos" })
    const call = client.fetch(getTodo, first)
    await todo.arrived(1)
    await patch.answer(0, null)
    await saving
    await todo.answer(0, "from before the save")
    await expect(call).resolves.toBe("from before the save")
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await todo.answer(1, "real")
    expect(screen.state.data).toBe("real")
  })

  test("an answer that was ignored during the save is asked for again", async ({ client, server, clock }) => {
    const quietSave = endpoint("PATCH", "/todos/:id")
    await client.fetch(getTodo, first)
    await clock.tick(30_000)
    const todo = holdBack(server, "/todos/1")
    const patch = holdBack(server, "/todos/1", "patch")
    const screen = watch(client, getTodo, first)
    await todo.arrived(1)
    const saving = client.fetch(quietSave, first, {
      optimistic: (cache) => cache.setData(getTodo, first, (old) => ({ ...old, done: true })),
    })
    await todo.answer(0, "ignored")
    await patch.answer(0, null)
    await saving
    expect(screen.state.data).toEqual({ ...milk, done: true })
    await todo.answer(1, "real")
    expect(screen.state.data).toBe("real")
  })

  test("a screen that opens on old data during the save loads it afterwards", async ({ client, server, clock }) => {
    const quietSave = endpoint("PATCH", "/todos/:id")
    await client.fetch(getTodo, first)
    await clock.tick(30_000)
    const patch = holdBack(server, "/todos/1", "patch")
    const saving = client.fetch(quietSave, first, {
      optimistic: (cache) => cache.setData(getTodo, first, (old) => ({ ...old, done: true })),
    })
    const screen = watch(client, getTodo, first)
    server.use(http.get(`${baseURL}/todos/1`, () => HttpResponse.json("real")))
    await patch.answer(0, null)
    await saving
    await screen.shows("real")
  })

  test("a change that comes after the save is ignored", async ({ client }) => {
    const screen = await loadedScreen(client)
    let late = () => {}
    await client.fetch(updateTodo, { ...first, body: { done: true } }, {
      optimistic: (cache) => {
        late = () => cache.setData(getTodo, first, (todo) => ({ ...todo, title: "late" }))
      },
    })
    late()
    expect(screen.state.data).toMatchObject({ title: "Buy milk" })
  })

  test("a change that no longer fits after another one is undone is skipped", async ({ client, server }) => {
    const screen = watch(client, listTodos)
    await screen.shows(todos)
    holdBack(server, "/todos")
    const patch = holdBack(server, "/todos/1", "patch")
    const change = (update: (all: Todo[]) => Todo[]) =>
      client
        .fetch(updateTodo, { ...first, body: {} }, { optimistic: (cache) => cache.setData(listTodos, {}, update) })
        .catch(() => {})
    const adding = change((all) => [...all, { id: 3, title: "Read", done: false }])
    await patch.arrived(1)
    change((all) => all.map((todo) => ({ ...todo, done: all[2]!.done })))
    await patch.arrived(2)
    await patch.answer(0, null, 500)
    await adding
    expect(screen.state.data).toEqual(todos)
    await patch.answer(1, null)
  })

  test("undoing one of two saves keeps the other", async ({ client, server }) => {
    for (const failing of [0, 1]) {
      client.clear()
      server.resetHandlers()
      const screen = await loadedScreen(client)
      const patch = holdBack(server, "/todos/1", "patch")
      const todo = holdBack(server, "/todos/1")
      const one = save(client, { done: true })
      await patch.arrived(1)
      const two = save(client, { title: "Oat milk" })
      const settled = Promise.allSettled([one, two])
      expect(screen.state.data).toEqual({ id: 1, done: true, title: "Oat milk" })

      const kept = failing === 0 ? { ...milk, title: "Oat milk" } : { ...milk, done: true }
      await patch.answer(failing, null, 500)
      expect(screen.state.data).toEqual(kept)
      expect(todo.count).toBe(0) // the other save is still running
      await patch.answer(1 - failing, null)
      await settled
      expect(screen.state.data).toEqual(kept)
      await todo.answer(0, "real")
      expect(screen.state.data).toBe("real")
      screen.stop()
    }
  })

  test("undoes everything and sends nothing when your function throws", async ({ client, sent }) => {
    const screen = await loadedScreen(client)
    const saving = client.fetch(
      updateTodo,
      { ...first, body: { done: true } },
      {
        optimistic(cache) {
          cache.setData(getTodo, first, (todo) => ({ ...todo, done: true }))
          throw new Error("typo")
        },
      },
    )
    await expect(saving).rejects.toThrow("typo")
    expect(screen.state.data).toEqual(milk)
    expect(sent.filter((request) => request.startsWith("PATCH"))).toEqual([])
  })

  test("can change several entries, and skips those that aren't cached", async ({ client, server }) => {
    const todo = await loadedScreen(client)
    const list = watch(client, listTodos)
    await list.shows(todos)
    server.use(http.patch(`${baseURL}/todos/1`, () => new HttpResponse(null, { status: 500 })))
    const skipped = vi.fn()
    const saving = client.fetch(
      updateTodo,
      { ...first, body: { done: true } },
      {
        optimistic(cache, { path, body }) {
          cache.setData(getTodo, { path }, (todo) => ({ ...todo, ...body }))
          cache.setData(listTodos, {}, (all) => all.map((t) => (t.id === path.id ? { ...t, ...body } : t)))
          cache.setData(listTodos, { query: { page: 2 } }, skipped)
        },
      },
    )
    expect(todo.state.data).toMatchObject({ done: true })
    expect((list.state.data as Todo[]).map(({ done }) => done)).toEqual([true, true])
    await saving.catch(() => {})
    expect(todo.state.data).toEqual(milk)
    expect(list.state.data).toEqual(todos)
    expect(skipped).not.toHaveBeenCalled()
  })
})
