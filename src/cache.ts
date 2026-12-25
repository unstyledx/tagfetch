import { abortable, after } from "./async.js"
import { assertPlainURL, type Endpoint } from "./endpoint.js"
import type { RequestInput, Send } from "./request.js"
import { buildURL, comparable, joinURL } from "./url.js"

export interface CacheOptions {
  baseURL: string
  freshFor: number
  keepFor: number
  maxEntries: number
}

export type Update = (data: any) => unknown
type SetData = (endpoint: Endpoint, input: RequestInput, update: Update) => void
export type Optimistic = (cache: { setData: SetData }, input: RequestInput) => void

export interface EntryState {
  readonly data: unknown
  readonly error: unknown
  readonly isLoading: boolean
}

interface Load {
  readonly promise: Promise<unknown>
  readonly controller: AbortController
  waiting: number
}

interface Entry {
  readonly key: string
  readonly url: string
  endpoint: Endpoint
  input: RequestInput
  tags: readonly string[]
  state: EntryState
  hasData: boolean
  serverData: unknown
  loadedAt: number
  stale: boolean
  changes: Update[]
  load: Load | undefined
  readonly listeners: Set<() => void>
  dropTimer: ReturnType<typeof setTimeout> | undefined
}

const loading: EntryState = { data: undefined, error: undefined, isLoading: true }

export function createCache(send: Send, options: CacheOptions) {
  // In order of use: the first entry is the one used longest ago.
  const entries = new Map<string, Entry>()

  function locate(endpoint: Endpoint, input: RequestInput): { key: string; url: string } {
    const extra = endpoint.options.key?.(input)
    let url = ""
    let key: string
    try {
      url = comparable(buildURL(options.baseURL, endpoint, input.path))
      key = buildURL(options.baseURL, endpoint, input.path, input.query).href
    } catch {
      // A schema can still turn these values into usable ones, such as a Date into text.
      key = `${endpoint.url} ${JSON.stringify(input)}`
    }
    return { key: extra === undefined ? key : `${key} ${extra}`, url }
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
            const entry = entries.get(locate(target, targetInput).key)
            if (settled || !entry?.hasData) return
            const data = update(entry.state.data)
            entry.changes.push(update)
            changed.push({ entry, update })
            markUsed(entry)
            setState(entry, { ...entry.state, data })
          },
        },
        input,
      )
      data = await send(endpoint, input, signal)
    } catch (error) {
      settle(false)
      finish()
      throw error
    }
    settle(true)
    const tags = tagsOf(endpoint.options.invalidates, input)
    invalidateWhere((entry) => entry.tags.some((tag) => tags.includes(tag)))
    finish()
    return data
  }

  function invalidateWhere(matches: (entry: Entry) => boolean): void {
    for (const entry of [...entries.values()].filter(matches)) {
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
      const url = comparable(joinURL(options.baseURL, target.url))
      invalidateWhere((entry) => entry.url === url)
    },

    clear(): void {
      for (const entry of [...entries.values()]) {
        ignoreLoad(entry)
        entry.changes = []
        entry.hasData = false
        entry.serverData = undefined
        setState(entry, loading)
        if (entry.listeners.size) load(entry)
        else drop(entry)
      }
    },

    keyOf: (endpoint: Endpoint, input: RequestInput): string => locate(endpoint, input).key,

    stateOf: (key: string): EntryState => entries.get(key)?.state ?? loading,

    subscribe(endpoint: Endpoint, input: RequestInput, listener: () => void): () => void {
      const entry = open(endpoint, input)
      clearTimeout(entry.dropTimer)
      entry.listeners.add(listener)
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

export type Cache = ReturnType<typeof createCache>

function tagsOf(tags: Endpoint["options"]["tags"], input: RequestInput): readonly string[] {
  return typeof tags === "function" ? tags(input) : (tags ?? [])
}

// A change may no longer fit the data once another save is undone.
function applyChange(data: unknown, update: Update): unknown {
  try {
    return update(data)
  } catch {
    return data
  }
}
