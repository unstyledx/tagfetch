import { abortable, after } from "./async.js"
import { assertPlainURL, type Endpoint } from "./endpoint.js"
import type { RequestInput, Send } from "./request.js"
import { buildURL, joinURL } from "./url.js"

export interface CacheOptions {
  baseURL: string
  freshFor: number
  keepFor: number
  maxEntries: number
}

export type Update = (data: any) => unknown
type SetData = (endpoint: Endpoint, input: RequestInput, update: Update) => void
export type Optimistic = (cache: { setData: SetData }, input: RequestInput) => void

/** What the hooks show. A new object is made for every change, so React can compare them. */
export interface EntryState {
  readonly data: unknown
  readonly error: unknown
  readonly isLoading: boolean
}

/** One request that fills an entry. Everyone who needs the entry shares it. */
interface Load {
  readonly promise: Promise<unknown>
  readonly controller: AbortController
  /** How many `client.fetch` calls are waiting for it. */
  waiting: number
}

/** One URL with its values, and the response that came back. */
interface Entry {
  readonly key: string
  /** The URL without its query, for `invalidate({ url })`. */
  readonly url: string
  endpoint: Endpoint
  input: RequestInput
  tags: readonly string[]
  state: EntryState
  hasData: boolean
  /** The data without optimistic changes. Undoing a change starts from here. */
  serverData: unknown
  loadedAt: number
  /** True after an invalidation: the data is old, whatever its age. */
  stale: boolean
  /** Optimistic changes whose save is still running, oldest first. */
  changes: Update[]
  load: Load | undefined
  readonly listeners: Set<() => void>
  dropTimer: ReturnType<typeof setTimeout> | undefined
}

const loading: EntryState = { data: undefined, error: undefined, isLoading: true }

/** Layer 2: keeps responses and shares requests. It knows nothing about React. */
export function createCache(send: Send, options: CacheOptions) {
  // A Map keeps its order. Used entries move to the end, so the first is the one used longest ago.
  const entries = new Map<string, Entry>()

  // ---- Finding entries ----

  function locate(endpoint: Endpoint, input: RequestInput): { key: string; url: string } {
    const extra = endpoint.options.key?.(input)
    try {
      const url = buildURL(options.baseURL, endpoint, input.path, input.query)
      return { key: extra === undefined ? url.href : `${url.href} ${extra}`, url: url.origin + url.pathname }
    } catch (error) {
      // An unusable value has no URL. Loading this entry fails with the same error.
      return { key: String(error), url: "" }
    }
  }

  function open(endpoint: Endpoint, input: RequestInput): Entry {
    const { key, url } = locate(endpoint, input)
    const entry: Entry = entries.get(key) ?? {
      key,
      url,
      endpoint,
      input,
      tags: [],
      state: loading,
      hasData: false,
      serverData: undefined,
      loadedAt: 0,
      stale: false,
      changes: [],
      load: undefined,
      listeners: new Set(),
      dropTimer: undefined,
    }
    entry.endpoint = endpoint
    entry.input = input
    entry.tags = tagsOf(endpoint.options.tags, input)
    entries.set(key, entry)
    markUsed(entry)
    return entry
  }

  function isFresh(entry: Entry): boolean {
    const freshFor = entry.endpoint.options.freshFor ?? options.freshFor
    return entry.hasData && !entry.stale && Date.now() - entry.loadedAt < freshFor
  }

  function setState(entry: Entry, state: EntryState): void {
    entry.state = state
    for (const listener of entry.listeners) listener()
  }

  // ---- Loading ----

  function load(entry: Entry): Load {
    const controller = new AbortController()
    const started: Load = {
      controller,
      waiting: 0,
      promise: send(entry.endpoint, entry.input, controller.signal),
    }
    entry.load = started
    clearTimeout(entry.dropTimer)
    started.promise.then(
      (data) => {
        if (entry.load !== started) return // replaced or no longer wanted, so ignore the answer
        entry.load = undefined
        if (entry.changes.length) {
          entry.stale = true // an optimistic change is on screen, so load again after its save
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

  /** Makes the cache ignore a running load. It is cancelled too, unless a caller waits for it. */
  function ignoreLoad(entry: Entry): boolean {
    const running = entry.load
    entry.load = undefined
    if (running?.waiting === 0) running.controller.abort()
    return running !== undefined
  }

  /** Loads old data again if it is on screen. Otherwise that waits until someone needs it. */
  function reload(entry: Entry): void {
    if (entry.stale && entry.listeners.size && !entry.changes.length && !entry.load) load(entry)
  }

  async function read(endpoint: Endpoint, input: RequestInput, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    const entry = open(endpoint, input)
    if (isFresh(entry)) {
      dropIfUnused(entry)
      return entry.state.data
    }
    const running = entry.load ?? load(entry)
    makeRoom()
    running.waiting++
    try {
      return await abortable(running.promise, signal)
    } finally {
      running.waiting--
      if (entry.load === running) stopIfUnused(entry)
      else if (!running.waiting) running.controller.abort()
    }
  }

  // ---- Dropping what nobody uses ----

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
    // In Node, don't keep a finished script running just to clean up.
    ;(entry.dropTimer as { unref?: () => void } | undefined)?.unref?.()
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

  // ---- Changing data by hand ----

  /** Shows the server's data with every running optimistic change on top. */
  function showChanges(entry: Entry): void {
    const data = entry.changes.reduce(applyChange, entry.serverData)
    setState(entry, { ...entry.state, data })
  }

  const setData: SetData = (endpoint, input, update) => {
    const entry = entries.get(locate(endpoint, input).key)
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
    optimistic?: Optimistic,
  ): Promise<unknown> {
    const changed: { entry: Entry; update: Update }[] = []

    /** Takes this save's changes off the entries: kept for good, or undone. */
    function settle(succeeded: boolean): void {
      for (const { entry, update } of changed) {
        const position = entry.changes.indexOf(update)
        if (position < 0) continue // client.clear() ran in the meantime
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

    try {
      signal.throwIfAborted()
      optimistic?.(
        {
          setData(target, targetInput, update) {
            const entry = entries.get(locate(target, targetInput).key)
            if (!entry?.hasData) return
            const data = update(entry.state.data)
            const own: Update = (old) => update(old) // unique, even if the same function is used twice
            entry.changes.push(own)
            changed.push({ entry, update: own })
            markUsed(entry)
            setState(entry, { ...entry.state, data })
          },
        },
        input,
      )
      const data = await send(endpoint, input, signal)
      settle(true)
      const tags = new Set(tagsOf(endpoint.options.invalidates, input))
      invalidateWhere((entry) => entry.tags.some((tag) => tags.has(tag)))
      finish()
      return data
    } catch (error) {
      settle(false)
      finish()
      throw error
    }
  }

  // ---- Invalidating ----

  function invalidateWhere(matches: (entry: Entry) => boolean): void {
    for (const entry of [...entries.values()].filter(matches)) {
      entry.stale = true
      ignoreLoad(entry)
      reload(entry)
      dropIfUnused(entry)
    }
  }

  return {
    read,
    write,
    setData,

    getData(endpoint: Endpoint, input: RequestInput): unknown {
      const entry = entries.get(locate(endpoint, input).key)
      if (!entry) return undefined
      markUsed(entry)
      dropIfUnused(entry)
      return entry.state.data
    },

    invalidate(target: { tag: string } | { url: string }): void {
      if ("tag" in target) return invalidateWhere((entry) => entry.tags.includes(target.tag))
      assertPlainURL(target.url)
      const { origin, pathname } = joinURL(options.baseURL, target.url)
      invalidateWhere((entry) => entry.url === origin + pathname)
    },

    clear(): void {
      const all = [...entries.values()]
      entries.clear()
      for (const entry of all) {
        ignoreLoad(entry)
        clearTimeout(entry.dropTimer)
        entry.changes = []
        entry.hasData = false
        entry.serverData = undefined
        if (entry.listeners.size) entries.set(entry.key, entry)
      }
      for (const entry of entries.values()) {
        setState(entry, loading)
        load(entry)
      }
    },

    // ---- For the hooks ----

    keyOf: (endpoint: Endpoint, input: RequestInput): string => locate(endpoint, input).key,

    stateOf: (key: string): EntryState => entries.get(key)?.state ?? loading,

    /** Keeps an entry loaded while it is on screen. Returns the function that ends that. */
    subscribe(endpoint: Endpoint, input: RequestInput, listener: () => void): () => void {
      const entry = open(endpoint, input)
      clearTimeout(entry.dropTimer)
      entry.listeners.add(listener)
      if (!isFresh(entry) && !entry.load && !entry.changes.length) load(entry)
      makeRoom()
      return () => {
        entry.listeners.delete(listener)
        markUsed(entry)
        // Wait a moment: when a component moves or Strict Mode checks it, it subscribes again at once.
        queueMicrotask(() => stopIfUnused(entry))
      }
    },
  }
}

export type Cache = ReturnType<typeof createCache>

function tagsOf(tags: Endpoint["options"]["tags"], input: RequestInput): readonly string[] {
  return typeof tags === "function" ? tags(input) : (tags ?? [])
}

/** Changes run again when another save is undone. One that no longer fits is skipped. */
function applyChange(data: unknown, update: Update): unknown {
  try {
    return update(data)
  } catch {
    return data
  }
}
