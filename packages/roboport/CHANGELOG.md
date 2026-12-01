# roboport

## 0.10.0

### Minor Changes

- [#87](https://github.com/Destiner/robo/pull/87) [`8e44524`](https://github.com/Destiner/robo/commit/8e44524714d70b2e22dddde981f2710f63bd28a5) Thanks [@Destiner](https://github.com/Destiner)! - Accept image parts in user messages and automatically pass Telegram photos and supported image documents to vision-capable models, with or without captions.

## 0.9.2

### Patch Changes

- [#85](https://github.com/Destiner/robo/pull/85) [`c53acb1`](https://github.com/Destiner/robo/commit/c53acb155495131d40d603858d82c2324f994458) Thanks [@Destiner](https://github.com/Destiner)! - Add `createTelegramUpdateProcessor` to await a queued Telegram turn, including reply delivery and history writes, without starting a transport. Existing webhook and polling behavior is unchanged.

## 0.9.1

### Patch Changes

- [#81](https://github.com/Destiner/roboport/pull/81) [`e2616b2`](https://github.com/Destiner/roboport/commit/e2616b2767dc7e78aa44ee4b868edef1716fa9e1) Thanks [@Destiner](https://github.com/Destiner)! - Resolve `claudeCode` file-tool paths against the session `cwd`. `Read`, `Edit`, and `Write` passed `file_path` straight to the filesystem, so a relative path resolved against `process.cwd()` and escaped the directory the session was scoped to — the `pi` harness already resolved against `ctx.cwd`. Their schemas demanded absolute paths, which masked the bug with models that reliably send them; models that send `./note.txt` wrote to the wrong directory. Absolute paths are unaffected.

## 0.9.0

### Minor Changes

- [#79](https://github.com/Destiner/roboport/pull/79) [`5152918`](https://github.com/Destiner/roboport/commit/51529187cf386d0e267d5b043f4e9e252c543f56) Thanks [@Destiner](https://github.com/Destiner)! - Add an `OpenRouter` model adapter (`roboport/models`), reaching OpenRouter's full catalogue behind one `OPENROUTER_API_KEY`. All six thinking levels map onto `reasoning.effort` without clamping, `searchWeb` uses the server-side `web` plugin, and `reasoning_details` are replayed verbatim on later turns so reasoning models stay coherent across tool calls.

  `OpenAICompatible` grows three protected seams for subclasses: `extraHeaders()`, `createReasoningAccumulator()` for providers that don't use `reasoning_content`, and an optional second `thinking` argument to `adaptAssistantWire()`.

## 0.8.1

### Patch Changes

- [#77](https://github.com/Destiner/roboport/pull/77) [`4573baf`](https://github.com/Destiner/roboport/commit/4573baf5930616530a8868437818d70f53531cd5) Thanks [@Destiner](https://github.com/Destiner)! - Recover the text of a replied-to rich message. A message sent with `sendRichMessage` carries no `text` — its content is a block tree under `rich_message` — so `replyTo.text` was empty whenever a user replied to one of the agent's own replies, which is the common case. `TelegramMessage` now models `rich_message`, and the new `richMessageText` helper (exported from `roboport/triggers`) flattens the block tree into plain text.

## 0.8.0

### Minor Changes

- [#75](https://github.com/Destiner/roboport/pull/75) [`9d33ca2`](https://github.com/Destiner/roboport/commit/9d33ca28600c76163433905c7dd2408383775dd2) Thanks [@Destiner](https://github.com/Destiner)! - Carry the replied-to message through to inbound channel messages. `InboundMessage.replyToId` is replaced by `replyTo`, a `ReplyContext` with the parent message's `id`, `text`, `user`, whether it was the agent's own message (`isBot`), and the fragment the sender highlighted (`quote`) — Telegram delivers the parent inline, so nothing is looked up. The Telegram channel now types its inbound messages as `TelegramInboundMessage`, narrowing `raw` to `TelegramMessage` across serve's seams. `serve`'s default prompt is still `message.text`; use the `prompt` seam to fold the reply into what the agent sees.

## 0.7.1

### Patch Changes

- [#71](https://github.com/Destiner/roboport/pull/71) [`e939e52`](https://github.com/Destiner/roboport/commit/e939e52ae688c10439ddec8f94d3934de5a0efdd) Thanks [@Destiner](https://github.com/Destiner)! - Add OpenTelemetry instrumentation. Emits GenAI-convention traces (`agent.turn`, `chat.model`, `tool.execute`, `mcp.connect`/`mcp.request`, `channel.receive`/`channel.send`, `trigger.receive`/`trigger.send`) and metrics (token counter, turn-duration histogram, tool-error counter) against the global `@opentelemetry/api`. Bring your own SDK and exporter; no-op when none is registered. Set `OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT=true` to attach prompt/completion and tool content to spans.

## 0.7.0

### Minor Changes

- [#69](https://github.com/Destiner/roboport/pull/69) [`dd90f29`](https://github.com/Destiner/roboport/commit/dd90f2966ffaac421a9c096e9f5fdbd80a47f68e) Thanks [@Destiner](https://github.com/Destiner)! - Rename the `gateways` concept to `channels`. The `roboport/gateways` subpath is now `roboport/channels`, `telegramGateway` is `telegramChannel`, and the `Gateway`/`Channel` pair is renamed to `Channel`/`Conversation` (`GatewayHandler` → `ChannelHandler`, `GatewayRuntime` → `ChannelRuntime`, `TelegramGateway` → `TelegramChannel`, `TelegramGatewayOptions` → `TelegramChannelOptions`, the per-conversation reply handle `TelegramChannel` → `TelegramConversation`).

## 0.6.0

### Minor Changes

- [#67](https://github.com/Destiner/roboport/pull/67) [`cbd913a`](https://github.com/Destiner/roboport/commit/cbd913a25bce0236637f991aa0b5f81d54ed64f3) Thanks [@Destiner](https://github.com/Destiner)! - Telegram replies are now sent as rich messages, rendering Markdown (headings, lists, tables, code, math) instead of plain text.

## 0.5.1

### Patch Changes

- [#65](https://github.com/Destiner/roboport/pull/65) [`807b464`](https://github.com/Destiner/roboport/commit/807b4646f5afce894691eb77a91418876edb1dff) Thanks [@Destiner](https://github.com/Destiner)! - Drop the hard Bun runtime dependency so the package runs on Node.js.

## 0.5.0

### Minor Changes

- [#63](https://github.com/Destiner/roboport/pull/63) [`b5b224a`](https://github.com/Destiner/roboport/commit/b5b224a826fc84d7c79dc0f1e7f241fcee08b4b4) Thanks [@Destiner](https://github.com/Destiner)! - Add `slack` and `webhook` triggers to `roboport/triggers`. `slack` is a Slack
  Events API receiver (signature + replay verification, url_verification
  challenge, event_id dedup) exposing `appMention`, `message`, and `reaction`
  subscriptions, plus a `SlackClient` for outbound replies. Slack Web API failures
  throw a typed `SlackApiError` carrying the stable `error` code, HTTP status, and
  `Retry-After` delay on throttling. `webhook` is a generic JSON receiver for
  sources without a dedicated preset, with optional HMAC signature verification
  and id-based dedup; `event<T>()` types the parsed `body`. Providing an empty
  `secret` to `webhook` throws so a missing env var fails fast instead of silently
  running unsigned.

## 0.4.0

### Minor Changes

- [#60](https://github.com/Destiner/roboport/pull/60) [`27df797`](https://github.com/Destiner/roboport/commit/27df7970e1fa598ce29ac19c9af96aa8a4c3b0aa) Thanks [@Destiner](https://github.com/Destiner)! - Add `Github` and `Slack` MCP client presets to `roboport/mcp`. `Github` wraps the hosted GitHub MCP server with a personal access token (with optional `toolsets` and `readOnly` scoping); `Slack` exposes a curated set of Slack Web API tools (post message, reply in thread, list channels, channel history, users, reactions) via a bot token.

## 0.3.0

### Minor Changes

- [#58](https://github.com/Destiner/roboport/pull/58) [`1cfae89`](https://github.com/Destiner/roboport/commit/1cfae89a2a0f8b9712741de8d0204edaf752e721) Thanks [@Destiner](https://github.com/Destiner)! - Rename model adapter classes to drop the `Model` suffix: `AnthropicModel` → `Anthropic`, `OpenAIModel` → `OpenAI`, `GeminiModel` → `Gemini`, `MoonshotModel` → `Moonshot`, and `OpenAICompatibleModel` → `OpenAICompatible`. Update imports from `roboport/models` accordingly.

## 0.2.0

### Minor Changes

- [#55](https://github.com/Destiner/roboport/pull/55) [`01368b0`](https://github.com/Destiner/roboport/commit/01368b0a5b4cb950b4eb5f0f5954ae33044c2826) Thanks [@Destiner](https://github.com/Destiner)! - Export the `Mcp` client, transport config types, and auth providers (`BearerAuth`, `OAuthAuth`, `AuthProvider`, plus OAuth storage helpers) from `roboport/mcp`, so consumers can connect MCP servers that don't have a built-in preset.

  `OAuthAuth` now accepts a pre-registered `clientId` for servers without dynamic client registration, and `Mcp` validates its `name` at construction (it becomes part of each tool name) instead of failing later at model-request time.

## 0.1.0

### Minor Changes

- [#52](https://github.com/Destiner/roboport/pull/52) [`9f1fbba`](https://github.com/Destiner/roboport/commit/9f1fbbad454ceb39b929637828128bc0f6ca4542) Thanks [@Destiner](https://github.com/Destiner)! - Add **gateways**: a bidirectional connection between a chat transport and an agent. Ships the `roboport/gateways` subpath with the `Gateway`/`Channel` primitive, `serve(agent, gateway, options)` (per-conversation sessions, serialization, presence, durable history), `telegramGateway` (webhook + long-polling) with a streaming `stream()` relay, and `memoryStore`/`fileStore`. Adds `agent.session({ systemExtension })` to append per-turn instructions to the system prompt.
