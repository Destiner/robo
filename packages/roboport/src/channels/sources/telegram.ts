import type { Agent, ImagePart } from '@/core';
import type { MaybePromise, Unsub } from '@/triggers/core';
import {
  matchesCommand,
  MAX_RICH_MESSAGE_LENGTH,
  richMessageText,
  TelegramClient,
  TelegramReceiver,
  type SendRichMessageOptions,
  type TelegramMessage,
  type TelegramUpdate,
} from '@/triggers/sources/telegram';

import type {
  Channel,
  ChannelHandler,
  Conversation,
  InboundMessage,
  Relay,
  ReplyContext,
} from '../core';
import { createTurnHandler, type ServeOptions } from '../serve';

// Narrows `raw` to the Telegram message, so serve's seams (prompt, authorize,
// context, relay, onError) see the transport payload without casting.
interface TelegramInboundMessage extends InboundMessage {
  raw: TelegramMessage;
}

interface TelegramConversation extends Conversation {
  chatId: number;
  client: TelegramClient;
  send(text: string, opts?: SendRichMessageOptions): Promise<void>;
  draft(text: string): Promise<void>;
}

type TelegramTransport =
  | { mode: 'polling' }
  | { mode: 'webhook'; secretToken: string };

interface TelegramChannelOptions {
  token: string;
  // Defaults to long-polling (no public URL needed). Webhook mode exposes
  // `handle` to mount in your HTTP server.
  transport?: TelegramTransport;
  // Only forward these slash-commands (applies to both transports).
  commands?: string[];
  botUsername?: string;
}

interface TelegramChannel extends Channel<
  TelegramInboundMessage,
  TelegramConversation
> {
  client: TelegramClient;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const TYPING_INTERVAL_MS = 4000;
const POLL_TIMEOUT_SECONDS = 25;
const POLL_BACKOFF_MS = 1000;
const DRAFT_THROTTLE_MS = 500;
const DRAFT_MAX_LENGTH = MAX_RICH_MESSAGE_LENGTH;

// Key per forum topic when present, so each topic is an independent session;
// otherwise per chat. Drafts/replies are routed back to the same topic.
function conversationKey(message: TelegramMessage): string {
  return message.message_thread_id !== undefined
    ? `${message.chat.id}:${message.message_thread_id}`
    : String(message.chat.id);
}

// Telegram delivers the replied-to message inline, so the parent's text and
// author come free with the update — no id lookup against past history.
function toReplyContext(message: TelegramMessage): ReplyContext | undefined {
  const parent = message.reply_to_message;
  if (!parent) return undefined;
  return {
    id: String(parent.message_id),
    // The agent's own replies go out as rich messages, which carry no `text` —
    // the common case here is a user replying to one of those.
    text: parent.text ?? parent.caption ?? richMessageText(parent.rich_message),
    user: parent.from
      ? {
          id: String(parent.from.id),
          name: parent.from.username ?? parent.from.first_name,
        }
      : undefined,
    isBot: parent.from?.is_bot,
    quote: message.quote?.text,
  };
}

function toInbound(message: TelegramMessage): TelegramInboundMessage {
  return {
    id: String(message.message_id),
    conversationId: conversationKey(message),
    text: message.text ?? message.caption ?? '',
    user: message.from
      ? {
          id: String(message.from.id),
          name: message.from.username ?? message.from.first_name,
        }
      : undefined,
    replyTo: toReplyContext(message),
    raw: message,
  };
}

// Telegram's typing indicator expires after ~5s, so re-send it while the turn
// runs. Returns a stop().
function startTyping(client: TelegramClient, chatId: number): () => void {
  let stopped = false;
  function tick(): void {
    if (!stopped) void client.sendChatAction(chatId, 'typing').catch(() => {});
  }
  tick();
  const interval = setInterval(tick, TYPING_INTERVAL_MS);
  return (): void => {
    stopped = true;
    clearInterval(interval);
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function imageLoader(
  client: TelegramClient,
  message: TelegramMessage,
): Conversation['loadImages'] {
  // Photo sizes are alternate renditions of the same image, not an album.
  const photo = message.photo
    ?.filter((p) => (p.file_size ?? 0) <= MAX_IMAGE_BYTES)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const file = photo ?? message.photo?.[0] ?? message.document;
  const mimeType = message.photo?.length
    ? 'image/jpeg'
    : message.document?.mime_type;
  if (!file || !mimeType?.startsWith('image/')) return undefined;
  return async (): Promise<ImagePart[]> => {
    if (
      mimeType !== 'image/jpeg' &&
      mimeType !== 'image/png' &&
      mimeType !== 'image/webp' &&
      mimeType !== 'image/gif'
    ) {
      throw new Error('Unsupported Telegram image format');
    }
    if ((file.file_size ?? 0) > MAX_IMAGE_BYTES)
      throw new Error('Telegram image exceeds 5 MiB');
    const data = await client.downloadFile(file.file_id, MAX_IMAGE_BYTES);
    return [{ type: 'image', mimeType, data: data.toString('base64') }];
  };
}

function conversationFor(
  client: TelegramClient,
  message: TelegramMessage,
): TelegramConversation {
  const chatId = message.chat.id;
  const threadId = message.message_thread_id;
  return {
    conversationId: conversationKey(message),
    chatId,
    client,
    loadImages: imageLoader(client, message),
    // Default replies/drafts to the originating topic; caller opts win.
    send: async (
      text: string,
      opts?: SendRichMessageOptions,
    ): Promise<void> => {
      await client.sendRichMessage(
        chatId,
        { markdown: text },
        { messageThreadId: threadId, ...opts },
      );
    },
    draft: async (text: string): Promise<void> => {
      await client.sendRichMessageDraft(
        chatId,
        message.message_id,
        { markdown: text },
        { messageThreadId: threadId },
      );
    },
    thinking: (): (() => void) => startTyping(client, chatId),
  };
}

function forwards(
  options: Omit<TelegramChannelOptions, 'transport'>,
  message: TelegramMessage,
): boolean {
  return (
    !options.commands ||
    matchesCommand(message, options.commands, options.botUsername)
  );
}

// Process an authenticated update from a durable queue without opening a transport.
function createTelegramUpdateProcessor(
  agent: Agent,
  channelOptions: Omit<TelegramChannelOptions, 'transport'>,
  options?: ServeOptions<TelegramInboundMessage, TelegramConversation>,
): (update: TelegramUpdate) => Promise<void> {
  const client = new TelegramClient(channelOptions.token);
  const handle = createTurnHandler(agent, { name: 'telegram' }, options);
  return async (update): Promise<void> => {
    const message = update.message;
    if (!message || !forwards(channelOptions, message)) return;
    await handle(toInbound(message), conversationFor(client, message));
  };
}

function telegramChannel(options: TelegramChannelOptions): TelegramChannel {
  const client = new TelegramClient(options.token);
  const transport: TelegramTransport = options.transport ?? { mode: 'polling' };

  function deliver(
    handler: ChannelHandler<TelegramInboundMessage, TelegramConversation>,
    message: TelegramMessage,
  ): void {
    void Promise.resolve(
      handler(toInbound(message), conversationFor(client, message)),
    ).catch((error: unknown) => {
      console.error('[channels] telegram handler error:', error);
    });
  }

  if (transport.mode === 'webhook') {
    const receiver = new TelegramReceiver({
      secretToken: transport.secretToken,
    });
    return {
      name: 'telegram',
      client,
      handle: receiver.handle,
      open(
        handler: ChannelHandler<TelegramInboundMessage, TelegramConversation>,
      ): MaybePromise<Unsub> {
        const trigger = receiver.message(
          options.commands
            ? { commands: options.commands, botUsername: options.botUsername }
            : undefined,
        );
        return trigger.start((message) => deliver(handler, message));
      },
    };
  }

  return {
    name: 'telegram',
    client,
    open(
      handler: ChannelHandler<TelegramInboundMessage, TelegramConversation>,
    ): MaybePromise<Unsub> {
      const controller = new AbortController();
      void (async (): Promise<void> => {
        // Long-polling and webhooks are mutually exclusive on a bot token.
        await client.deleteWebhook().catch(() => {});
        let offset: number | undefined;
        while (!controller.signal.aborted) {
          try {
            const updates = await client.getUpdates({
              offset,
              timeout: POLL_TIMEOUT_SECONDS,
              allowedUpdates: ['message'],
              signal: controller.signal,
            });
            for (const update of updates) {
              offset = update.update_id + 1;
              const message = update.message;
              if (message && forwards(options, message))
                deliver(handler, message);
            }
          } catch (error) {
            if (controller.signal.aborted) break;
            // Surface failures (e.g. a bad token) instead of silently retrying
            // forever, then back off before the next poll.
            console.error('[channels] telegram polling error:', error);
            await sleep(POLL_BACKOFF_MS);
          }
        }
      })();
      return (): void => controller.abort();
    },
  };
}

// Streaming relay for Telegram: refresh an ephemeral rich draft bubble as
// tokens arrive (throttled), then commit the final reply with sendRichMessage.
function stream(
  options: { throttleMs?: number } = {},
): Relay<TelegramInboundMessage, TelegramConversation> {
  const throttleMs = options.throttleMs ?? DRAFT_THROTTLE_MS;
  return async (turn, conversation): Promise<void> => {
    const blocks: string[] = [];
    let current = '';
    let failure: Error | null = null;
    let inFlight = false;
    let lastSentAt = 0;
    let lastSentText = '';

    function preview(): string {
      return [blocks.join('\n\n'), current]
        .filter((part) => part.length > 0)
        .join('\n\n');
    }
    function refresh(): void {
      const body = preview();
      if (!body || body === lastSentText || body.length > DRAFT_MAX_LENGTH) {
        return;
      }
      if (inFlight || Date.now() - lastSentAt < throttleMs) return;
      inFlight = true;
      lastSentAt = Date.now();
      lastSentText = body;
      void conversation
        .draft(body)
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    }

    for await (const event of turn) {
      if (event.type === 'text-delta') {
        current += event.text;
        refresh();
      } else if (event.type === 'text') {
        blocks.push(event.text);
        current = '';
        refresh();
      } else if (event.type === 'error') {
        failure = event.error;
      }
    }
    const reply = blocks.join('\n\n').trim();
    if (failure && !reply) throw failure;
    await conversation.send(reply || '(no response)');
  };
}

export {
  createTelegramUpdateProcessor,
  stream,
  telegramChannel,
  type TelegramChannel,
  type TelegramChannelOptions,
  type TelegramConversation,
  type TelegramInboundMessage,
  type TelegramTransport,
};
