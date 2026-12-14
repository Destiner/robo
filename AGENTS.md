# robo

Minimal TypeScript framework for building LLM agents.

## Commands

- `bun install` - Install dependencies
- `bun run check` - Oxlint + Oxfmt (zero warnings)
- `bun run lint:fix` / `bun run format` - Fix lint / formatting
- `bun run typecheck`
- `bun --filter roboport build` - Build the framework package into `dist`
- `bun --filter roboport test` - Run the framework package unit tests
- `bun run docs` - Start the docs site
- `bun run changeset` - Add a Changesets entry for user-facing package changes
- `bun run release` - Build and publish `packages/roboport/dist` (Release workflow)

## Stack

- TypeScript 6
- Schemas: Zod 4
- Lint: standalone Oxlint; formatting: Oxfmt
- Oxlint preserves explicit return types, declaration-style functions, and supported import restrictions. Oxlint has no equivalents for import-x/no-unused-modules (unused exports), import-x/order, or import-x/no-extraneous-dependencies; dependency declarations and import grouping/order require review. TypeScript still checks import resolution and exported names.

## Structure

Bun workspaces monorepo. `packages/*` hold libraries; `apps/*` hold runnable services.

- `packages/roboport/` - the framework package (`name: "roboport"`); workspace consumers import `src` directly, `bun --filter roboport dist:pack` builds and tarballs `dist/` with its own manifest (the standard `bun pm pack` from this directory packs `src` and is not the supported flow); subpath exports for `channels`, `harness`, `mcp`, `models`, `skills`, `triggers`
  - `src/core/` - Agent loop and `Tool` / `Skill` / `Agent` / `Session` primitives, plus provider-agnostic message and stream event types; `telemetry.ts` is the internal OpenTelemetry wrapper (span/metric helpers over the global `@opentelemetry/api`)
  - `src/models/` - `Model` adapters; OpenAI Codex auth lives in `openai-codex-auth.ts`, and `openrouter.ts` reaches the whole OpenRouter catalogue behind one key
  - `src/mcp/` - MCP client; transports in `core.ts`, auth in `auth.ts` / `oauth.ts`, server presets in `clients/`
  - `src/channels/` - Channel primitive and `serve` runtime for bidirectional chat transports; includes Telegram polling/webhook support and memory/file conversation stores
  - `src/harness/` - `Harness` bundle, presets, and reusable tools in `tools.ts` (file and shell tools delegate to the `shared.ts` helpers)
  - `src/skills/` - Opt-in skill bundle; each skill is a `<name>/SKILL.md` with YAML frontmatter (`name`, `description`); `src/skills/index.ts` imports the raw text and parses each into a `Skill` instance
  - `src/triggers/` - Trigger primitives, webhook receivers, and provider clients
  - `examples/` - Standalone usage examples
- `apps/docs/` - Vocs docs site (`name: "@roboport/docs"`).

## Patterns

- Tools accept either a Zod `inputSchema` or a raw `jsonSchema`; the `Tool` constructor has overloads for both (`packages/roboport/src/core/tool.ts`).
- `roboport` keeps Zod as a peer dependency, so workspace consumers that define Zod-backed tools list `zod` in their own dependencies (`packages/roboport/package.json`).
- Deferred tools (`deferred: true`) are surfaced to the model via a `ToolSearch`-style flow; the loop reads them from the registry in `packages/roboport/src/core/tool.ts`.
- Agents and sessions can set `cwd` to scope a run to a workspace, and `agent.session({ systemExtension })` appends per-session instructions to the system prompt; built-in harness shell/search tools default to `ToolContext.cwd` (`packages/roboport/src/core/agent.ts`, `packages/roboport/src/core/tool.ts`).
- Trigger handlers registered with `Agent.on` receive the event and call `agent.session().send(...)` when they want to run the agent (`packages/roboport/src/core/agent.ts`).
- Telegram channel replies/drafts use rich Markdown messages; `TelegramClient.sendRichMessage(...)` and `sendRichMessageDraft(...)` do not auto-split and must stay within `MAX_RICH_MESSAGE_LENGTH` (`packages/roboport/src/triggers/sources/telegram.ts`).
- The root `roboport` export re-exports core primitives and message/session/tool registry types from `packages/roboport/src/core/` (`packages/roboport/src/index.ts`).
- The `roboport/mcp` subpath exports server presets plus the generic `Mcp` client, transport config types, auth providers, and OAuth storage helpers (`packages/roboport/src/mcp/index.ts`).
- Every `Model` adapter export uses a `*Model` class name, extends the abstract class in `packages/roboport/src/core/model.ts`, implements `streamMessage(...)`, and converts to/from the wire format internally, including provider-specific `ThinkingLevel` mappings; Anthropic Opus 4.7 and later use adaptive thinking instead of budget tokens.
- OpenTelemetry is emitted against the global `@opentelemetry/api` (a direct dependency, externalized in the build like `zod`); roboport never registers an SDK, so it is a no-op until the consumer brings one. All instrumentation goes through the `telemetry` helper in `packages/roboport/src/core/telemetry.ts` (spans `agent.turn`/`chat.model`/`tool.execute`/`mcp.*`/`channel.*`/`trigger.*`); content capture is gated by `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT`.

## Conventions

- Conventional commits (`feat:`, `fix:`, `chore:`, `docs:`, `refactor:`).
- Add a changeset for user-facing changes to `roboport`; `.changeset/config.json` ignores `@roboport/docs`.
- Run `bun run check && bun run typecheck` before committing.
