# ADR-0004: Pin TypeScript to 6.0.x

**Status:** Accepted (2026-12-16)

**Context.** npm `latest` is TypeScript 7.0 (native port). `typescript-eslint` 8.x declares
`typescript >=4.8.4 <6.1.0`, and type-aware lint rules (`no-floating-promises`, exhaustive switch)
are important for this codebase.

**Decision.** Pin `typescript@~6.0.3`. Revisit once `typescript-eslint` supports 7.x.

**Consequences.** Slightly slower type-checking than TS 7, with full type-aware linting.
