# Changesets

A pull request that changes the code, `README.md` or `AGENTS.md` needs a changeset: a small file in this folder that says what kind of release it is, with one line for the changelog.

Run `pnpm changeset add` and commit the file it makes, or write one yourself:

```md
---
"tagfetch": minor
---

Add `client.stream`
```

- `patch`: a fix.
- `minor`: something new. Until 1.0.0, also a change that breaks existing code. Say so in the line.
- `major`: only for 1.0.0, and after it for a change that breaks existing code.

No release needed, for example for a typo? Run `pnpm changeset add --empty`.

After the merge, a pull request called "Version Packages" collects the changesets into the next version and `CHANGELOG.md`. Merging that one publishes to npm.
