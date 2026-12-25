import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const root = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// Tests and examples import "tagfetch" like an app does, but get the source files.
const source = [
  { find: /^tagfetch$/, replacement: root("./src/index.ts") },
  { find: /^tagfetch\/(.+)$/, replacement: root("./src/$1.ts") },
]
const react18 = [
  {
    find: /^(react|react-dom|@testing-library\/react)(\/.*)?$/,
    replacement: root("./test/react-18/node_modules/$1$2"),
  },
]

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        resolve: { alias: source },
        test: { name: "node", include: ["test/*.test.ts"] },
      },
      {
        resolve: { alias: source },
        test: { name: "react-19", include: ["test/react/*.test.tsx"], environment: "jsdom" },
      },
      {
        resolve: { alias: [...source, ...react18] },
        test: { name: "react-18", include: ["test/react/*.test.tsx"], environment: "jsdom" },
      },
      {
        // These run against the built files in dist, so run `pnpm build` first.
        test: { name: "package", include: ["test/package/*.test.ts"], testTimeout: 60_000 },
      },
    ],
  },
})
