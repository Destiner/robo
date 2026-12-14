import { telemetry } from '@/core/telemetry';

import { dispatch, makeBus, subscribe } from '../bus';
import type { Trigger } from '../core';
import { SeenCache, timingSafeEqual } from '../shared';

interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

// The fragment the sender highlighted before replying, when they quoted part of
// the original rather than all of it. Entities are not modelled.
interface TextQuote {
  text: string;
  position: number;
  is_manual?: boolean;
}

// A rich message as received. Telegram sends no flat rendering: the content is
// a tree of blocks whose `text` is a run of plain strings and nested nodes, so
// `Message.text` is absent entirely on these. Only the shape we walk is modelled
// — block and inline types vary (paragraph, heading, list, table, code, …) and
// are left open rather than enumerated.
interface RichMessageContent {
  blocks?: unknown[];
}

interface TelegramFile {
  file_id: string;
  file_unique_id: string;
  file_size?: number;
}

interface TelegramMessage {
  message_id: number;
  message_thread_id?: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
  caption?: string;
  photo?: (TelegramFile & { width: number; height: number })[];
  document?: TelegramFile & { file_name?: string; mime_type?: string };
  // Present instead of `text` when the message was sent with sendRichMessage.
  rich_message?: RichMessageContent;
  // The replied-to message, delivered inline with the update. Telegram does not
  // nest further: this object never carries its own reply_to_message.
  reply_to_message?: TelegramMessage;
  quote?: TextQuote;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
}

type TelegramChatAction =
  | 'typing'
  | 'upload_photo'
  | 'record_video'
  | 'upload_video'
  | 'record_voice'
  | 'upload_voice'
  | 'upload_document'
  | 'choose_sticker'
  | 'find_location';

interface SendMessageOptions {
  parseMode?: 'MarkdownV2' | 'HTML';
  replyToMessageId?: number;
  disableNotification?: boolean;
  // The thread (topic) to send into, for forum supergroups. Match the
  // messageThreadId of an in-progress draft to finalize into the same topic.
  messageThreadId?: number;
  // Maps to link_preview_options.is_disabled when false.
  linkPreview?: boolean;
}

interface SendMessageDraftOptions {
  parseMode?: 'MarkdownV2' | 'HTML';
  // The thread (topic) to draft into, for forum supergroups.
  messageThreadId?: number;
}

// A Telegram rich message: exactly one of `markdown` (GFM-compatible) or `html`.
type RichMessage = (
  | { markdown: string; html?: never }
  | { html: string; markdown?: never }
) & {
  isRtl?: boolean;
  skipEntityDetection?: boolean;
};

interface SendRichMessageOptions {
  replyToMessageId?: number;
  disableNotification?: boolean;
  messageThreadId?: number;
}

interface SendRichMessageDraftOptions {
  messageThreadId?: number;
}

interface TelegramReceiverOptions {
  secretToken: string;
  updateCacheSize?: number;
}

const DEFAULT_UPDATE_CACHE_SIZE = 1024;
const TELEGRAM_API_BASE = 'https://api.telegram.org';
// Telegram caps message text at 4096 UTF-16 code units.
const MAX_MESSAGE_LENGTH = 4096;
// Rich messages allow far more: up to 32768 UTF-8 characters.
const MAX_RICH_MESSAGE_LENGTH = 32768;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Inline runs concatenate: ['a ', {type:'bold', text:'b'}] renders "a b".
function inlineText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(inlineText).join('');
  if (isRecord(node)) return inlineText(node.text);
  return '';
}

// Block containers stack, one line each. Container keys beyond `text` are
// best-effort: an absent key contributes nothing, so an unfamiliar block type
// degrades to less text rather than to a wrong reading.
function blockText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node))
    return node.map(blockText).filter(Boolean).join('\n');
  if (isRecord(node)) {
    if ('text' in node) return inlineText(node.text);
    for (const key of ['blocks', 'items', 'rows', 'cells', 'caption']) {
      if (key in node) return blockText(node[key]);
    }
  }
  return '';
}

// Recover a plain-text rendering of a rich message. Telegram ships no flat
// version — `Message.text` is absent on these — so anything that needs the words
// (quoting a reply, logging, search) has to walk the block tree itself.
function richMessageText(
  rich: RichMessageContent | undefined,
): string | undefined {
  const text = blockText(rich?.blocks).trim();
  return text.length > 0 ? text : undefined;
}

// Validate a rich message and build its `rich_message` payload, enforcing the
// API's "exactly one of markdown/html" rule and the rich length limit.
// Presence (not truthiness) is checked, so an empty markdown clears a draft.
// `limitNote` names the unit (message vs draft) in the over-limit error.
function toRichMessagePayload(
  method: string,
  content: RichMessage,
  limitNote: string,
): Record<string, unknown> {
  const hasMarkdown = content.markdown !== undefined;
  const hasHtml = content.html !== undefined;
  if (hasMarkdown === hasHtml) {
    throw new Error(
      'rich message requires exactly one of `markdown` or `html`',
    );
  }
  const length = (content.markdown ?? content.html ?? '').length;
  if (length > MAX_RICH_MESSAGE_LENGTH) {
    throw new Error(
      `${method}: content exceeds ${MAX_RICH_MESSAGE_LENGTH} chars; ${limitNote}`,
    );
  }
  return {
    ...(hasMarkdown ? { markdown: content.markdown } : { html: content.html }),
    ...(content.isRtl ? { is_rtl: true } : {}),
    ...(content.skipEntityDetection ? { skip_entity_detection: true } : {}),
  };
}

function matchesCommand(
  message: TelegramMessage,
  commands: string[],
  botUsername?: string,
): boolean {
  const text = message.text ?? message.caption;
  if (!text || !text.startsWith('/')) return false;
  // "/cmd@botname args" -> name="cmd", target="botname"
  const token = text.slice(1).split(/\s/, 1)[0] ?? '';
  const [name, target] = token.split('@');
  // A command addressed to a specific bot (/cmd@bot) only matches when it
  // targets us. Without a configured username we can't tell, so stay lenient.
  if (target && botUsername) {
    const normalized = botUsername.replace(/^@/, '').toLowerCase();
    if (target.toLowerCase() !== normalized) return false;
  }
  return commands.some(
    (command) =>
      (command.startsWith('/') ? command.slice(1) : command) === name,
  );
}

class TelegramReceiver {
  private messageBus = makeBus<TelegramMessage>();
  private editedMessageBus = makeBus<TelegramMessage>();
  private readonly secretToken: string;
  private readonly updates: SeenCache<number>;

  constructor(options: TelegramReceiverOptions) {
    if (!options.secretToken) {
      throw new Error('TelegramReceiver requires a non-empty secretToken');
    }
    this.secretToken = options.secretToken;
    this.updates = new SeenCache(
      options.updateCacheSize ?? DEFAULT_UPDATE_CACHE_SIZE,
    );
  }

  message(opts?: {
    commands?: string[];
    botUsername?: string;
  }): Trigger<TelegramMessage> {
    const bus = this.messageBus;
    const commands = opts?.commands;
    const botUsername = opts?.botUsername;
    return {
      name: 'telegram:message',
      start: (emit) =>
        subscribe(
          bus,
          emit,
          commands
            ? (m): boolean => matchesCommand(m, commands, botUsername)
            : undefined,
        ),
    };
  }

  editedMessage(): Trigger<TelegramMessage> {
    const bus = this.editedMessageBus;
    return {
      name: 'telegram:edited_message',
      start: (emit) => subscribe(bus, emit),
    };
  }

  // Verify the secret token, dedup on update_id, dispatch, and return 200 fast.
  // Handlers run fire-and-forget (Agent.start), so the HTTP response never waits
  // on agent work — Telegram would otherwise retry on the timeout.
  handle = async (req: Request): Promise<Response> => {
    const provided = req.headers.get('x-telegram-bot-api-secret-token');
    if (!provided || !timingSafeEqual(provided, this.secretToken)) {
      return new Response('invalid secret token', { status: 401 });
    }

    let update: TelegramUpdate;
    try {
      update = (await req.json()) as TelegramUpdate;
    } catch {
      return new Response('invalid json', { status: 400 });
    }

    if (typeof update.update_id !== 'number') {
      return new Response('missing update_id', { status: 400 });
    }
    if (this.updates.has(update.update_id)) {
      return new Response('duplicate', { status: 200 });
    }

    // Ingress span linked to any upstream trace the webhook carries. Dispatch
    // is fire-and-forget (the HTTP response must not wait on agent work), so
    // this span marks receipt rather than wrapping the agent turn, and stays a
    // root of roboport's own trace — linked to, not parented by, the caller.
    const inbound = update.message ?? update.edited_message;
    if (inbound) {
      const bus = update.message ? this.messageBus : this.editedMessageBus;
      const upstream = telemetry.linkFromCarrier(
        Object.fromEntries(req.headers),
      );
      telemetry.ingress(
        'trigger.receive',
        {
          attributes: {
            'trigger.source': 'telegram',
            'trigger.update.id': update.update_id,
          },
          ...(upstream ? { links: [upstream] } : {}),
        },
        () => dispatch(bus, inbound),
      );
    }

    this.updates.add(update.update_id);
    return new Response('ok', { status: 200 });
  };
}

// Splits text on the 4096-unit limit, preferring the last newline within the
// window and never cutting a surrogate pair.
function splitMessage(text: string, max = MAX_MESSAGE_LENGTH): string[] {
  if (max < 1) throw new Error('splitMessage requires max >= 1');
  if (text.length <= max) return [text];
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > max) {
    let cut = remaining.lastIndexOf('\n', max);
    if (cut <= 0) {
      cut = max;
      // Don't split a surrogate pair on a hard cut.
      const code = remaining.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    }
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n/, '');
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

interface TelegramApiResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
}

// Outbound Bot API client. Colocated with the receiver because Telegram has no
// CLI equivalent to `gh`; an app needs this to reply.
class TelegramClient {
  private readonly token: string;
  private readonly baseUrl: string;

  constructor(token: string, opts?: { baseUrl?: string }) {
    if (!token) throw new Error('TelegramClient requires a bot token');
    this.token = token;
    this.baseUrl = (opts?.baseUrl ?? TELEGRAM_API_BASE).replace(/\/+$/, '');
  }

  private call<T>(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    return telemetry.span(
      'trigger.send',
      {
        kind: telemetry.SpanKind.CLIENT,
        attributes: { 'trigger.source': 'telegram', 'rpc.method': method },
      },
      async (): Promise<T> => {
        const response = await fetch(
          `${this.baseUrl}/bot${this.token}/${method}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(params),
            ...(signal ? { signal } : {}),
          },
        ).catch(() => {
          signal?.throwIfAborted();
          // Network errors can include the URL, which contains the bot token.
          throw new Error(`Telegram ${method} request failed`);
        });
        const data = (await response.json()) as TelegramApiResponse<T>;
        if (!data.ok) {
          throw new Error(
            `Telegram ${method} failed (${response.status}): ${data.description ?? 'unknown error'}`,
          );
        }
        return data.result as T;
      },
    );
  }

  async downloadFile(fileId: string, maxBytes: number): Promise<Buffer> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
      throw new Error('Invalid Telegram download size limit');
    const file = await this.call<{ file_path?: string; file_size?: number }>(
      'getFile',
      {
        file_id: fileId,
      },
    );
    if (!file.file_path)
      throw new Error('Telegram getFile returned no file path');
    function tooLarge(): Error {
      return new Error(`Telegram file exceeds the ${maxBytes}-byte limit`);
    }
    if ((file.file_size ?? 0) > maxBytes) throw tooLarge();
    const response = await fetch(
      `${this.baseUrl}/file/bot${this.token}/${file.file_path}`,
      {
        redirect: 'error',
      },
    ).catch(() => {
      throw new Error('Telegram file download failed');
    });
    if (!response.ok || !response.body)
      throw new Error(`Telegram file download failed (${response.status})`);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read().catch(() => {
          throw new Error('Telegram file download interrupted');
        });
        if (done) break;
        size += value.length;
        if (size > maxBytes) {
          await reader.cancel();
          throw tooLarge();
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (!size) throw new Error('Telegram file is empty');
    return Buffer.concat(chunks, size);
  }

  getMe(): Promise<TelegramUser> {
    return this.call<TelegramUser>('getMe', {});
  }

  sendChatAction(
    chatId: number | string,
    action: TelegramChatAction = 'typing',
  ): Promise<boolean> {
    return this.call<boolean>('sendChatAction', { chat_id: chatId, action });
  }

  // Sends text as one or more messages. Plain text is split at the 4096-unit
  // limit; when parseMode is set we refuse to auto-split, since chunking could
  // break Markdown/HTML entities — split formatted text yourself.
  async sendMessage(
    chatId: number | string,
    text: string,
    opts?: SendMessageOptions,
  ): Promise<TelegramMessage[]> {
    if (opts?.parseMode && text.length > MAX_MESSAGE_LENGTH) {
      throw new Error(
        `sendMessage: text exceeds ${MAX_MESSAGE_LENGTH} chars with parse_mode ${opts.parseMode}; auto-splitting could break entities. Split it yourself.`,
      );
    }
    const sent: TelegramMessage[] = [];
    for (const chunk of splitMessage(text)) {
      sent.push(
        await this.call<TelegramMessage>('sendMessage', {
          chat_id: chatId,
          text: chunk,
          ...(opts?.parseMode ? { parse_mode: opts.parseMode } : {}),
          ...(opts?.messageThreadId !== undefined
            ? { message_thread_id: opts.messageThreadId }
            : {}),
          ...(opts?.replyToMessageId
            ? { reply_parameters: { message_id: opts.replyToMessageId } }
            : {}),
          ...(opts?.disableNotification ? { disable_notification: true } : {}),
          ...(opts?.linkPreview === false
            ? { link_preview_options: { is_disabled: true } }
            : {}),
        }),
      );
    }
    return sent;
  }

  editMessageText(
    chatId: number | string,
    messageId: number,
    text: string,
    opts?: { parseMode?: 'MarkdownV2' | 'HTML' },
  ): Promise<TelegramMessage | boolean> {
    return this.call<TelegramMessage | boolean>('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      ...(opts?.parseMode ? { parse_mode: opts.parseMode } : {}),
    });
  }

  // Streams a partial message as an ephemeral draft bubble while the reply is
  // still being generated (Bot API 9.3+). Successive calls with the same
  // non-zero draftId animate in place; the draft auto-expires after ~30s, so
  // the caller must persist the result with sendMessage once generation ends.
  // An empty text clears the draft (Bot API 10.0+). A draft is a single bubble
  // and can't be split, so text must fit the 4096-unit limit — keep the draft
  // within bounds and let the final sendMessage handle chunking.
  async sendMessageDraft(
    chatId: number,
    draftId: number,
    text: string,
    opts?: SendMessageDraftOptions,
  ): Promise<boolean> {
    if (!Number.isInteger(draftId) || draftId === 0) {
      throw new Error('sendMessageDraft: draftId must be a non-zero integer');
    }
    if (text.length > MAX_MESSAGE_LENGTH) {
      throw new Error(
        `sendMessageDraft: text exceeds ${MAX_MESSAGE_LENGTH} chars; a draft is a single bubble and can't be split. Truncate it and persist the full reply via sendMessage.`,
      );
    }
    return this.call<boolean>('sendMessageDraft', {
      chat_id: chatId,
      draft_id: draftId,
      text,
      ...(opts?.parseMode ? { parse_mode: opts.parseMode } : {}),
      ...(opts?.messageThreadId !== undefined
        ? { message_thread_id: opts.messageThreadId }
        : {}),
    });
  }

  // Sends a rich message (GFM-compatible Markdown or HTML) that clients render
  // with headings, lists, tables, blockquotes, code blocks, math, collapsible
  // blocks, and media. Unlike plain text we never auto-split: a rich message is
  // a single structured document and chunking would break its blocks/tables, so
  // keep it within the 32768-char limit.
  async sendRichMessage(
    chatId: number | string,
    content: RichMessage,
    opts?: SendRichMessageOptions,
  ): Promise<TelegramMessage> {
    const richMessage = toRichMessagePayload(
      'sendRichMessage',
      content,
      "a rich message is a single document and can't be split.",
    );
    return this.call<TelegramMessage>('sendRichMessage', {
      chat_id: chatId,
      rich_message: richMessage,
      ...(opts?.messageThreadId !== undefined
        ? { message_thread_id: opts.messageThreadId }
        : {}),
      ...(opts?.replyToMessageId
        ? { reply_parameters: { message_id: opts.replyToMessageId } }
        : {}),
      ...(opts?.disableNotification ? { disable_notification: true } : {}),
    });
  }

  // Streams a partial rich message as an ephemeral draft bubble (private chats
  // only). Like sendMessageDraft, successive calls with the same non-zero
  // draftId animate in place and the draft expires after ~30s, so the caller
  // must persist the result with sendRichMessage once generation ends. A draft
  // is a single bubble and can't be split, so content must fit the 32768-char
  // limit.
  async sendRichMessageDraft(
    chatId: number,
    draftId: number,
    content: RichMessage,
    opts?: SendRichMessageDraftOptions,
  ): Promise<boolean> {
    if (!Number.isInteger(draftId) || draftId === 0) {
      throw new Error(
        'sendRichMessageDraft: draftId must be a non-zero integer',
      );
    }
    const richMessage = toRichMessagePayload(
      'sendRichMessageDraft',
      content,
      "a draft is a single bubble and can't be split.",
    );
    return this.call<boolean>('sendRichMessageDraft', {
      chat_id: chatId,
      draft_id: draftId,
      rich_message: richMessage,
      ...(opts?.messageThreadId !== undefined
        ? { message_thread_id: opts.messageThreadId }
        : {}),
    });
  }

  setWebhook(
    url: string,
    opts?: { secretToken?: string; allowedUpdates?: string[] },
  ): Promise<boolean> {
    return this.call<boolean>('setWebhook', {
      url,
      ...(opts?.secretToken ? { secret_token: opts.secretToken } : {}),
      ...(opts?.allowedUpdates ? { allowed_updates: opts.allowedUpdates } : {}),
    });
  }

  deleteWebhook(opts?: { dropPendingUpdates?: boolean }): Promise<boolean> {
    return this.call<boolean>('deleteWebhook', {
      ...(opts?.dropPendingUpdates ? { drop_pending_updates: true } : {}),
    });
  }

  // Long polling.
  getUpdates(opts?: {
    offset?: number;
    timeout?: number;
    allowedUpdates?: string[];
    signal?: AbortSignal;
  }): Promise<TelegramUpdate[]> {
    return this.call<TelegramUpdate[]>(
      'getUpdates',
      {
        ...(opts?.offset !== undefined ? { offset: opts.offset } : {}),
        ...(opts?.timeout !== undefined ? { timeout: opts.timeout } : {}),
        ...(opts?.allowedUpdates
          ? { allowed_updates: opts.allowedUpdates }
          : {}),
      },
      opts?.signal,
    );
  }
}

function telegram(options: TelegramReceiverOptions): TelegramReceiver {
  return new TelegramReceiver(options);
}

export {
  matchesCommand,
  richMessageText,
  telegram,
  TelegramClient,
  TelegramReceiver,
  splitMessage,
  MAX_RICH_MESSAGE_LENGTH,
  type RichMessage,
  type RichMessageContent,
  type SendMessageDraftOptions,
  type SendMessageOptions,
  type SendRichMessageDraftOptions,
  type SendRichMessageOptions,
  type TelegramChat,
  type TelegramChatAction,
  type TelegramMessage,
  type TelegramReceiverOptions,
  type TelegramUpdate,
  type TelegramUser,
  type TextQuote,
};
