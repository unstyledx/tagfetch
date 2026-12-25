import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import type { Cache } from "./cache.js"
import type { Client, OptimisticUpdate } from "./client.js"
import type { Endpoint, InputArgs, WriteMethod } from "./endpoint.js"

const ClientContext = createContext<Client | undefined>(undefined)

/** Gives the hooks below it their client. */
export function TagfetchProvider(props: { client: Client; children?: ReactNode }) {
  return createElement(ClientContext.Provider, { value: props.client }, props.children)
}

function useClient(): Client & Cache {
  const client = useContext(ClientContext)
  if (!client) throw new Error("useQuery and useMutation only work inside <TagfetchProvider client={client}>.")
  return client as Client & Cache
}

/** After you handle `isLoading` and `error`, TypeScript knows that `data` is there. */
export type QueryResult<Output> =
  | { readonly isLoading: true; readonly data: undefined; readonly error: undefined }
  | { readonly isLoading: false; readonly data: Output; readonly error: undefined }
  /** `data` is still there when only a background refetch failed. */
  | { readonly isLoading: false; readonly data: Output | undefined; readonly error: Error }

/** Shows an endpoint's data, loads it when needed and updates when it changes. */
export function useQuery<Input, Output>(
  endpoint: Endpoint<"GET", Input, Output>,
  ...args: InputArgs<Input>
): QueryResult<Output> {
  const client = useClient()
  const input = args[0] ?? {}
  const key = client.keyOf(endpoint, input)
  // The key stands for the endpoint and its input, so a new object with the same values changes nothing.
  const subscribe = useCallback(
    (listener: () => void) => client.subscribe(endpoint, input, listener),
    [client, key],
  )
  return useSyncExternalStore(subscribe, () => client.stateOf(key)) as QueryResult<Output>
}

export interface MutationResult<Input, Output> {
  /** Saves. You can ignore the promise and show `error`, or await it, and then it throws. */
  mutate: (...args: InputArgs<Input>) => Promise<Output>
  /** True while a save from this component is running. */
  isPending: boolean
  /** Why the last save failed. A new save resets it. */
  error: Error | undefined
}

/** Saves data with an endpoint that isn't a GET. */
export function useMutation<M extends WriteMethod, Input, Output>(
  endpoint: Endpoint<M, Input, Output>,
  options: { optimistic?: OptimisticUpdate<Input> } = {},
): MutationResult<Input, Output> {
  const client = useClient()
  const lastCall = useRef(0)
  const [{ running, error }, setState] = useState<{ running: number; error?: Error }>({ running: 0 })

  function mutate(...args: InputArgs<Input>): Promise<Output> {
    const call = ++lastCall.current
    setState(({ running }) => ({ running: running + 1 }))
    const finish = (error?: Error) =>
      setState((state) => ({
        running: state.running - 1,
        error: call === lastCall.current ? error : state.error,
      }))
    const saved = (client as { fetch: (...all: unknown[]) => Promise<Output> }).fetch(endpoint, args[0], options)
    // This also handles the failure, so ignoring the returned promise is safe.
    saved.then(() => finish(), finish)
    return saved
  }

  return { mutate, isPending: running > 0, error }
}
