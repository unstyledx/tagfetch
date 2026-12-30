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

export type Use = { endpoint: Endpoint; input: RequestInput }

type Entry = ReturnType<typeof newEntry>

const loading: EntryState = { data: undefined, error: undefined, isLoading: true }

function newEntry(key: string, use: Use) {
  return {
    key,
    use,
    state: loading,
    hasData: false,
    serverData: undefined as unknown,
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

  function open(use: Use, key = keyOf(use.endpoint, use.input)): Entry {
    const entry = entries.get(key) ?? newEntry(key, use)
    entry.use = use
    markUsed(entry)
    return entry
  }

  function isFresh(entry: Entry, endpoint = entry.use.endpoint): boolean {
    const freshFor = endpoint.options.freshFor ?? options.freshFor
    return entry.hasData && !entry.stale && Date.now() - entry.loadedAt < freshFor
  }

  function setState(entry: Entry, state: EntryState): void {
    entry.state = state
    for (const listener of entry.listeners.keys()) listener()
  }

  function load(entry: Entry, headers?: HeaderValues): Load {
    const controller = new AbortController()
    const started: Load = {
      controller,
      waiting: 0,
      promise: send(entry.use.endpoint, entry.use.input, controller.signal, headers),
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
        dropIfUnused(entry)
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
    // Tags can depend on more than the input, such as the language, and that may have changed.
    const fits = ({ endpoint, input }: Use) => {
      try {
        return keyOf(endpoint, input) === entry.key
      } catch {
        return false
      }
    }
    const use = [entry.use, ...uses].find(fits)
    if (use && !entry.changes.length) {
      entry.use = use
      load(entry)
    }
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
    const key = keyOf(endpoint, input)
    const known = entries.get(key)
    const fresh = known !== undefined && isFresh(known, endpoint)
    // Before the request and before the entry changes, because other calls and screens use that entry too.
    if (!fresh && !known?.load) setHeaders(new Headers(), nameOf(endpoint), headers)
    const entry = open({ endpoint, input }, key)
    if (fresh) {
      dropIfUnused(entry)
      return entry.state.data
    }
    const running = entry.load ?? load(entry, headers)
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
    if (!entry.hasData || entry.use.endpoint.options.parse) return drop(entry)
    entry.dropTimer = after(entry.use.endpoint.options.keepFor ?? options.keepFor, () => drop(entry))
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
    signal.throwIfAborted()
    // Before the save, because a mistake in `invalidates` would otherwise report a save that worked as failed.
    const { invalidates = [] } = endpoint.options
    const starts = startsOf(typeof invalidates === "function" ? invalidates(input) : invalidates)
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
    invalidate(starts)
    finish()
    return data
  }

  function invalidate(starts: string[]): void {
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
    invalidate: (items: Invalidated) => invalidate(startsOf(items)),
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
        entry.stale = true
        setState(entry, loading)
        if (entry.listeners.size) reload(entry)
        else drop(entry)
      }
    },

    stateOf: (key: string): EntryState => entries.get(key)?.state ?? loading,

    subscribe(key: string, use: Use, listener: () => void): () => void {
      const entry = open(use, key)
      clearTimeout(entry.dropTimer)
      entry.listeners.set(listener, use)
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

function startsOf(items: Invalidated): string[] {
  return items.map((item) => textOf([item].flat()))
}

// A change may no longer fit the data once another save is undone.
function applyChange(data: unknown, update: Update): unknown {
  try {
    return update(data)
  } catch {
    return data
  }
}
