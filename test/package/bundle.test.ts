import { build } from "esbuild"
import { expect, test } from "vitest"

/** Bundles a small app the way a bundler does, and lists the tagfetch files that ended up in it. */
async function bundle(code: string) {
  const result = await build({
    stdin: { contents: code, resolveDir: import.meta.dirname, loader: "ts" },
    bundle: true,
    minify: true,
    write: false,
    format: "esm",
    external: ["react"],
    metafile: true,
    tsconfigRaw: {}, // otherwise "tagfetch" would lead to src instead of dist
  })
  const [output] = Object.values(result.metafile.outputs)
  const files = Object.entries(output!.inputs)
    .filter(([path, { bytesInOutput }]) => /(^|\/)dist\//.test(path) && bytesInOutput > 0)
    .map(([path]) => path.replace(/^.*dist\//, ""))
  return { files, text: result.outputFiles[0]!.text }
}

const app = `
  import { createClient, endpoint } from "tagfetch"
  const client = createClient({ baseURL: "https://api.example.com" })
  client.fetch(endpoint("GET", "/todos"))
`

test("an app without plugins has no plugin code and no React code in it", async () => {
  const { files, text } = await bundle(app)
  expect(files).toContain("client.js")
  expect(files).not.toContain("auth-refresh.js")
  expect(files).not.toContain("retry.js")
  expect(files).not.toContain("react.js")
  expect(text).not.toMatch(/auth-refresh|Retry-After|Bearer/)
})

test("the hooks bring no plugin code either", async () => {
  const { files } = await bundle(`${app}; import { useQuery } from "tagfetch/react"; console.log(useQuery)`)
  expect(files).toContain("react.js")
  expect(files).not.toContain("auth-refresh.js")
  expect(files).not.toContain("retry.js")
})

// Proves that the checks above would notice plugin code.
test("a plugin is only there when it is imported", async () => {
  const { files, text } = await bundle(`${app}; import { retry } from "tagfetch/retry"; console.log(retry())`)
  expect(files).toContain("retry.js")
  expect(files).not.toContain("auth-refresh.js")
  expect(text).toMatch(/Retry-After/)
})
