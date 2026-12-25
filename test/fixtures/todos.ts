export interface Todo {
  id: number
  title: string
  done: boolean
}

/** Shared sample data. */
export const todos: Todo[] = [
  { id: 1, title: "Buy milk", done: false },
  { id: 2, title: "Call mom", done: true },
]
