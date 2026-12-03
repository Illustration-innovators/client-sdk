---
"@illustrata/client-sdk": minor
---

Move the generic client UI rules into the shared AGENTS.md section
(`docs/AGENTS_SHARED.md`): repository layouts (one tool at the root, or
`tools/<tool>/` with `shared/`), the import zone table including `shared`,
product module rules, more host contract detail (theme tokens, container
queries, `shadowPropertyFallback()`, head-writing style libraries, per-tool
Tailwind sources), delivery modes and saved cases, the placeholder contract
policy, UI review markers and state bridge, pull request rules and where to
read the SDK docs. A client repository's own AGENTS.md section can then hold
only client-specific facts. Run `npx illustrata-sdk sync` after upgrading;
documentation only, release bytes are unchanged.
