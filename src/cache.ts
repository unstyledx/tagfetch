import { abortable, after } from "./async.js"
import { nameOf, type Endpoint, type Invalidated, type Tag } from "./endpoint.js"
import { setHeaders, type HeaderValues, type RequestInput, type Send } from "./request.js"

type Update = (data: any) => unknown
type SetData = (endpoint: Endpoint, input: RequestInput, update: Update) => void
export type Optimistic = (cache: { setData: SetData }, input: RequestInput) => void

type EntryState = {
  readonly data: unknown
  readonly error: unknown
  readonly isLoading: boolean
}

type Load = {
  readonly promise: Promise<unknown>
  readonly controller: AbortController
  waiting: number
}

type Use = { readonly endpoint: Endpoint; readonly input: RequestInput }

type Entry = ReturnType<typeof newEntry>

const loading: EntryState = { data: undefined, error: undefined, isLoading: true }

function newEntry(key: string, endpoint: Endpoint, input: RequestInput) {
  return {
    key,
    endpoint,
    input,
    state: loading,
    hasData: false,
    serverData: undefined as unknown,
    headers: undefined as HeaderValues | undefined,
    loadedAt: 0,
    stale: false,
    changes: [] as Update[],
    load: undefined as Load | undefined,
    listeners: new Map<() => void, Use>(),
    dropTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  }
}

export function createCache(send: Send, options: { freshFor: number; keepFor: number; maxEntries: number }) {
  // In order of use: the first entry is the one used longest ago.
  const entries = new Map<string, Entry>()

  function open(endpoint: Endpoint, input: RequestInput, key = keyOf(endpoint, input)): Entry {
    const entry = entries.get(key) ?? newEntry(key, endpoint, input)
    entry.endpoint = endpoint
    entry.input = input
    markUsed(entry)
    return entry
  }

  function isFresh(entry: Entry): boolean {
    const freshFor = entry.endpoint.options.freshFor ?? options.freshFor
    return entry.hasData && !entry.stale && Date.now() - entry.loadedAt < freshFor
  }

  function setState(entry: Entry, state: EntryState): void {
    entry.state = state
    for (const listener of entry.listeners.keys()) listener()
  }

  function load(entry: Entry): Load {
    const controller = new AbortController()
    const started: Load = {
      controller,
      waiting: 0,
      promise: send(entry.endpoint, entry.input, controller.signal, entry.headers),
    }
    entry.load = started
    clearTimeout(entry.dropTimer)
    started.promise.then(
      (data) => {
        if (entry.load !== started) return
        entry.load = undefined
        if (entry.changes.length) {
          entry.stale = true
        } else {
          entry.hasData = true
          entry.serverData = data
          entry.loadedAt = Date.now()
          entry.stale = false
          setState(entry, { data, error: undefined, isLoading: false })
        }
        dropIfUnused(entry)
      },
      (error: unknown) => {
        if (entry.load !== started) return
        entry.load = undefined
        setState(entry, { data: entry.state.data, error, isLoading: false })
      },
    )
    return started
  }

  function ignoreLoad(entry: Entry): boolean {
    const running = entry.load
    entry.load = undefined
    if (running?.waiting === 0) running.controller.abort()
    return running !== undefined
  }

  function reload(entry: Entry): void {
    const uses = [...entry.listeners.values()]
    if (!entry.stale || !uses.length || entry.load) return
    const fits = (use: Use) => fitsKey(entry.key, use)
    const use = [entry, ...uses].find(fits)
    if (use && !entry.changes.length) load(Object.assign(entry, { endpoint: use.endpoint, input: use.input }))
    // Renders the components, which then read their tags again and move to another entry.
    if (!uses.every(fits)) setState(entry, { ...entry.state })
  }

  async function read(
    endpoint: Endpoint,
    input: RequestInput,
    signal?: AbortSignal,
    headers?: HeaderValues,
  ): Promise<unknown> {
    signal?.throwIfAborted()
    // Fails now, because a wrong header would otherwise break later loads of the same data.
    setHeaders(new Headers(), nameOf(endpoint), headers)
    const entry = open(endpoint, input)
    if (headers) entry.headers = { ...headers }
    if (isFresh(entry)) {
      dropIfUnused(entry)
      return entry.state.data
    }
    const running = entry.load ?? load(entry)
    running.waiting++
    try {
      return await abortable(running.promise, signal)
    } finally {
      running.waiting--
      if (entry.load === running) stopIfUnused(entry)
      else if (!running.waiting) running.controller.abort()
    }
  }

  function inUse(entry: Entry): boolean {
    return entry.listeners.size > 0 || entry.load !== undefined || entry.changes.length > 0
  }

  function markUsed(entry: Entry): void {
    entries.delete(entry.key)
    entries.set(entry.key, entry)
  }

  function drop(entry: Entry): void {
    clearTimeout(entry.dropTimer)
    if (entries.get(entry.key) === entry) entries.delete(entry.key)
  }

  function dropIfUnused(entry: Entry): void {
    clearTimeout(entry.dropTimer)
    if (inUse(entry)) return
    if (!entry.hasData) return drop(entry)
    entry.dropTimer = after(entry.endpoint.options.keepFor ?? options.keepFor, () => drop(entry))
    // Otherwise a finished Node script keeps running until the timer ends.
    ;(entry.dropTimer as { unref?: () => void } | undefined)?.unref?.()
    makeRoom()
  }

  function stopIfUnused(entry: Entry): void {
    if (!entry.listeners.size && entry.load?.waiting === 0) ignoreLoad(entry)
    dropIfUnused(entry)
  }

  function makeRoom(): void {
    for (const entry of entries.values()) {
      if (entries.size <= options.maxEntries) return
      if (!inUse(entry)) drop(entry)
    }
  }

  function showChanges(entry: Entry): void {
    const data = entry.changes.reduce(applyChange, entry.serverData)
    setState(entry, { ...entry.state, data })
  }

  const setData: SetData = (endpoint, input, update) => {
    const entry = entries.get(keyOf(endpoint, input))
    if (!entry?.hasData) return
    entry.serverData = update(entry.serverData)
    markUsed(entry)
    const wasLoading = ignoreLoad(entry)
    showChanges(entry)
    if (wasLoading) {
      entry.stale = true
      reload(entry)
    }
    dropIfUnused(entry)
  }

  async function write(
    endpoint: Endpoint,
    input: RequestInput,
    signal = new AbortController().signal,
    headers?: HeaderValues,
    optimistic?: Optimistic,
  ): Promise<unknown> {
    const changed: { entry: Entry; update: Update }[] = []
    let settled = false

    function settle(succeeded: boolean): void {
      settled = true
      for (const { entry, update } of changed) {
        const position = entry.changes.indexOf(update)
        if (position < 0) continue
        entry.changes.splice(position, 1)
        if (succeeded) entry.serverData = applyChange(entry.serverData, update)
        // A load from before this moment may not know about the save.
        if (ignoreLoad(entry) || !succeeded) entry.stale = true
        showChanges(entry)
      }
    }

    function finish(): void {
      for (const { entry } of changed) {
        reload(entry)
        dropIfUnused(entry)
      }
    }

    let data: unknown
    try {
      signal.throwIfAborted()
      optimistic?.(
        {
          setData(target, targetInput, update) {
            const entry = entries.get(keyOf(target, targetInput))
            if (settled || !entry?.hasData) return
            const data = update(entry.state.data)
            entry.changes.push(update)
            changed.push({ entry, update })
            clearTimeout(entry.dropTimer)
            markUsed(entry)
            setState(entry, { ...entry.state, data })
          },
        },
        input,
      )
      data = await send(endpoint, input, signal, headers)
    } catch (error) {
      settle(false)
      finish()
      throw error
    }
    settle(true)
    const { invalidates = [] } = endpoint.options
    invalidate(typeof invalidates === "function" ? invalidates(input) : invalidates)
    finish()
    return data
  }

  function invalidate(items: Invalidated): void {
    const starts = items.map((item) => textOf([item].flat()))
    for (const entry of [...entries.values()].filter(({ key }) => starts.some((start) => key.startsWith(start)))) {
      entry.stale = true
      const wasLoading = ignoreLoad(entry)
      reload(entry)
      if (wasLoading) dropIfUnused(entry)
    }
  }

  return {
    read,
    write,
    setData,
    invalidate,
    keyOf,

    getData(endpoint: Endpoint, input: RequestInput): unknown {
      const entry = entries.get(keyOf(endpoint, input))
      if (!entry) return undefined
      markUsed(entry)
      dropIfUnused(entry)
      return entry.state.data
    },

    clear(): void {
      for (const entry of [...entries.values()]) {
        ignoreLoad(entry)
        entry.changes = []
        entry.hasData = false
        entry.serverData = undefined
        entry.headers = undefined
        entry.stale = true
        setState(entry, loading)
        if (entry.listeners.size) reload(entry)
        else drop(entry)
      }
    },

    stateOf: (key: string): EntryState => entries.get(key)?.state ?? loading,

    subscribe(key: string, endpoint: Endpoint, input: RequestInput, listener: () => void): () => void {
      const entry = open(endpoint, input, key)
      clearTimeout(entry.dropTimer)
      entry.listeners.set(listener, { endpoint, input })
      if (!isFresh(entry)) entry.stale = true
      reload(entry)
      makeRoom()
      return () => {
        entry.listeners.delete(listener)
        markUsed(entry)
        // A component that moves subscribes again at once and keeps its request.
        queueMicrotask(() => stopIfUnused(entry))
      }
    },
  }
}

function keyOf(endpoint: Endpoint, input: RequestInput): string {
  const { tags } = endpoint.options
  const list = typeof tags === "function" ? tags(input) : tags
  if (!list?.length) throw new Error(`${nameOf(endpoint)} needs at least one tag. Tags are its key in the cache.`)
  return textOf(list)
}

// Text, because a Map compares lists by identity. The comma keeps `5` from being the start of `50`.
function textOf(tags: readonly Tag[]): string {
  return tags.map((tag) => `${typeof tag === "number" ? tag : JSON.stringify(tag)},`).join("")
}

// Tags can depend on more than the input, such as the language, and that may have changed.
function fitsKey(key: string, { endpoint, input }: Use): boolean {
  try {
    return keyOf(endpoint, input) === key
  } catch {
    return false
  }
}

// A change may no longer fit the data once another save is undone.
function applyChange(data: unknown, update: Update): unknown {
  try {
    return update(data)
  } catch {
    return data
  }
}
