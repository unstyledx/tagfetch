import { TagfetchProvider } from "tagfetch/react"
import { client } from "./client.js"
import { Todos } from "./Todos.js"

export function App() {
  return (
    <TagfetchProvider client={client}>
      <Todos />
    </TagfetchProvider>
  )
}
