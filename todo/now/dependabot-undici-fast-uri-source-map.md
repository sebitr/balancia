# Clear the open Dependabot alerts: undici, fast-uri, source-map-js, and semver under serwist

Branch: `fix/dependabot-undici-fast-uri-source-map`

Ten alerts were open on 20 December 2026. undici 8.11.2 (through jsdom) and
source-map-js 1.2.1 (through css-tree) were within their dependents' ranges and
only needed the lockfile refreshed. fast-uri 3.1.8 (through ajv, at runtime)
sat under the override floor of 3.1.7 and four new advisories, so the floor
moves to 3.1.9. `pnpm audit` also named semver 7.8.5, which @serwist/next pins
exactly; it gets an override held to that one path.
