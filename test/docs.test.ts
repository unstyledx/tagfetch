import { readdirSync, readFileSync } from "node:fs"
import { expect, test } from "vitest"

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")

/** Finds every code block that names its file, such as "<!-- examples/api.ts -->". */
function examplesIn(document: string) {
  const blocks = read(document).matchAll(/<!-- (examples\/\S+) -->\n```\w+\n([\s\S]*?)```/g)
  return Array.from(blocks, ([, file, code]) => ({ file: file!, code: code! }))
}

test.for(["README.md", "AGENTS.md"])("the examples in %s are the files that the tests run", (document) => {
  const examples = examplesIn(document)
  expect(examples.length).toBeGreaterThan(3)
  for (const { file, code } of examples) expect(code, file).toBe(read(file))
})

test("every example file is shown in README.md", () => {
  const shown = examplesIn("README.md").map(({ file }) => file)
  expect(shown.sort()).toEqual(readdirSync(new URL("../examples", import.meta.url)).map((name) => `examples/${name}`).sort())
})
