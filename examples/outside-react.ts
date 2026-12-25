import { HttpError } from "tagfetch"
import { addTodo, getTodo } from "./api.js"
import { client } from "./client.js"

export async function titleOf(id: number) {
  try {
    const todo = await client.fetch(getTodo, { path: { id } })
    return todo.title
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return "Not found"
    throw error
  }
}

export async function addAndRefresh(title: string) {
  await client.fetch(addTodo, { body: { title } }) // refetches what is on screen with the tag "todos"
  client.invalidate({ url: "/stats" }) // the same by hand, for every page of a URL
}

export function rename(id: number, title: string) {
  client.setData(getTodo, { path: { id } }, (todo) => ({ ...todo, title })) // changes the cache only
  return client.getData(getTodo, { path: { id } })
}
