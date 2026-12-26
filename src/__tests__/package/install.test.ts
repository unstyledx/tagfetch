import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, expect, test } from "vitest"

const root = join(import.meta.dirname, "../../..")
const app = mkdtempSync(join(tmpdir(), "tagfetch-app-"))

const run = (command: string, args: string[], cwd: string) => execFileSync(command, args, { cwd, encoding: "utf8", timeout: 60_000 })

beforeAll(() => {
  run("pnpm", ["pack", "--pack-destination", app], root)
  const tarball = readdirSync(app).find((name) => name.endsWith(".tgz"))!
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({ type: "module", dependencies: { tagfetch: `file:./${tarball}`, react: "19.3.1" } }),
  )
  run("pnpm", ["install", "--ignore-workspace", "--prefer-offline"], app)
}, 120_000)

afterAll(() => rmSync(app, { recursive: true, force: true }))

test("the package holds the built files, the guide, the readme and the license, and nothing else", () => {
  const files = readdirSync(join(app, "node_modules/tagfetch")).filter((name) => name !== "node_modules")
  expect(files.sort()).toEqual(["AGENTS.md", "LICENSE", "README.md", "dist", "package.json"])
  const built = readdirSync(join(app, "node_modules/tagfetch/dist"))
  expect(built.filter((name) => !/^[a-z-]+\.(js|d\.ts)$/.test(name))).toEqual([])
})

test("it depends on no other package", () => {
  const installed = JSON.parse(readFileSync(join(app, "node_modules/tagfetch/package.json"), "utf8"))
  expect(installed.name).toBe("tagfetch")
  expect(installed.dependencies).toBeUndefined()
})

test("all four imports work", () => {
  writeFileSync(
    join(app, "imports.js"),
    `
      const names = ["tagfetch", "tagfetch/react", "tagfetch/auth-refresh", "tagfetch/retry"]
      const modules = await Promise.all(names.map((name) => import(name)))
      console.log(JSON.stringify(modules.map((module) => Object.keys(module).sort())))
    `,
  )
  expect(JSON.parse(run("node", ["imports.js"], app))).toEqual([
    ["HttpError", "NetworkError", "TimeoutError", "ValidationError", "createClient", "endpoint", "type"],
    ["TagfetchProvider", "useMutation", "useQuery"],
    ["authRefresh"],
    ["retry"],
  ])
})

test("a script ends when its work is done, although data stays cached for 5 minutes", () => {
  writeFileSync(
    join(app, "script.js"),
    `
      import { createClient, endpoint } from "tagfetch"
      const transport = async () => Response.json("hello")
      const client = createClient({ baseURL: "https://api.example.com", transport })
      console.log(await client.fetch(endpoint("GET", "/", { tags: ["hello"] })))
    `,
  )
  const started = Date.now()
  expect(run("node", ["script.js"], app).trim()).toBe("hello")
  expect(Date.now() - started).toBeLessThan(10_000)
})
