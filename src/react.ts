import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import type { createCache, Use } from "./cache.js"
import type { Client, FetchOptions } from "./client.js"
import type { Endpoint, InputArgs } from "./endpoint.js"

const ClientContext = createContext<Client | undefined>(undefined)

export function TagfetchProvider(props: { client: Client; children?: ReactNode }) {
  return createElement(ClientContext.Provider, { value: props.client }, props.children)
}

function useClient() {
  const client = useContext(ClientContext)
  if (!client) throw new Error("useQuery and useMutation only work inside <TagfetchProvider client={client}>.")
  return client as Client & ReturnType<typeof createCache>
}

export type QueryResult<Output> =
  | { readonly isLoading: true; readonly data: undefined; readonly error: undefined }
  | { readonly isLoading: false; readonly data: Output; readonly error: undefined }
  | { readonly isLoading: false; readonly data: Output | undefined; readonly error: Error }

export function useQuery<Input, Output>(
  endpoint: Endpoint<"read", Input, Output>,
  ...args: InputArgs<Input>
): QueryResult<Output> {
  const client = useClient()
  const input = args[0] ?? {}
  const key = client.keyOf(endpoint, input)
  // `key` stands for the endpoint and input, which are often new objects on every render.
  const { use, subscribe, getSnapshot } = useMemo(() => {
    const use: Use = { endpoint, input }
    let shown = { state: client.stateOf(key) }
    return {
      use,
      subscribe: (listener: () => void) => client.subscribe(key, use, listener),
      // A new object for every key. React would skip a move between two entries that are both still loading.
      getSnapshot() {
        const state = client.stateOf(key)
        if (state !== shown.state) shown = { state }
        return shown
      },
    }
  }, [client, key])
  // The input can change without the key, and the next load needs the newest one.
  useEffect(() => void Object.assign(use, { endpoint, input }))
  return useSyncExternalStore(subscribe, getSnapshot).state as QueryResult<Output>
}

export function useMutation<Input, Output>(
  endpoint: Endpoint<"save", Input, Output>,
  options: Pick<FetchOptions<"save", Input>, "optimistic"> = {},
) {
  const client = useClient()
  const lastCall = useRef(0)
  const [{ running, error }, setState] = useState<{ running: number; error?: Error }>({ running: 0 })

  function mutate(...args: InputArgs<Input, Pick<FetchOptions<"save">, "headers">>): Promise<Output> {
    const call = ++lastCall.current
    setState(({ running }) => ({ running: running + 1 }))
    const finish = (error?: Error) =>
      setState((state) => ({
        running: state.running - 1,
        error: call === lastCall.current ? error : state.error,
      }))
    const { fetch: send } = client as { fetch: (...all: unknown[]) => Promise<Output> }
    const saved = send(endpoint, args[0], { ...options, ...args[1] })
    // Also handles the rejection, so ignoring the returned promise is safe.
    saved.then(() => finish(), finish)
    return saved
  }

  return { mutate, isPending: running > 0, error }
}
