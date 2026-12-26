import { endpoint, ValidationError } from "tagfetch"
import { z } from "zod"
import { client } from "./client.js"

const Todo = z.object({ id: z.number(), title: z.string(), done: z.boolean() })

const addCheckedTodo = endpoint("POST", "/todos", {
  body: z.object({ title: z.string().min(1) }),
  response: Todo,
  invalidates: ["todos"],
})

export async function add(title: string) {
  try {
    return await client.fetch(addCheckedTodo, { body: { title } })
  } catch (error) {
    if (error instanceof ValidationError && error.stage === "request") {
      return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    }
    throw error
  }
}
