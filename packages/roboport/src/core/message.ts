type TextPart = { type: 'text'; text: string };

// Raw base64, without a data URL prefix. Safe to round-trip in JSON history.
type ImagePart = {
  type: 'image';
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
  data: string;
};

type UserContent = string | (TextPart | ImagePart)[];

// Models that emit extended reasoning return thinking blocks alongside text and
// tool calls. Anthropic requires these to be echoed back verbatim when the
// turn that produced them used a tool, so we keep the opaque signature/redacted
// payload on the part itself. Other providers drop it when serialising.
type ThinkingPart = {
  type: 'thinking';
  text: string;
  signature?: string;
  redactedData?: string;
};

type ToolCallPart = {
  type: 'tool-call';
  toolCallId: string;
  toolName: string;
  input: unknown;
};

type ToolResultPart = {
  type: 'tool-result';
  toolCallId: string;
  toolName: string;
  output: unknown;
};

type Message =
  | { role: 'system'; content: string }
  | { role: 'user'; content: UserContent }
  | { role: 'assistant'; content: (TextPart | ThinkingPart | ToolCallPart)[] }
  | { role: 'tool'; content: ToolResultPart[] };

export type {
  ImagePart,
  UserContent,
  TextPart,
  ThinkingPart,
  ToolCallPart,
  ToolResultPart,
  Message,
};
