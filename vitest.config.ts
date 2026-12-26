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
    replacement: root("./src/__tests__/react-18/node_modules/$1$2"),
  },
]

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: source },
        test: { name: "node", include: ["{src,examples}/__tests__/*.test.ts"] },
      },
      {
        resolve: { alias: source },
        test: { name: "react-19", include: ["{src,examples}/__tests__/*.test.tsx"], environment: "jsdom" },
      },
      {
        resolve: { alias: [...source, ...react18] },
        test: { name: "react-18", include: ["{src,examples}/__tests__/*.test.tsx"], environment: "jsdom" },
      },
      {
        // These run against the built files in dist, so run `pnpm build` first.
        test: { name: "package", include: ["src/__tests__/package/*.test.ts"], testTimeout: 60_000 },
      },
    ],
  },
})
