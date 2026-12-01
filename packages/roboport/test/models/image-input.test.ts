import { describe, expect, spyOn, test } from 'bun:test';

import type { Message, Model } from '@/core';
import { Anthropic } from '@/models/anthropic';
import { OpenAI } from '@/models/openai';

const messages: Message[] = [
  {
    role: 'user',
    content: [
      { type: 'text', text: 'before' },
      { type: 'image', mimeType: 'image/png', data: 'iVBORw==' },
      { type: 'text', text: 'after' },
    ],
  },
];

async function requestBody(model: Model): Promise<Record<string, unknown>> {
  const stop = new Error('captured request');
  const fetch = spyOn(globalThis, 'fetch').mockRejectedValue(stop);
  try {
    await expect(model.createMessage({ messages })).rejects.toBe(stop);
    return JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as Record<
      string,
      unknown
    >;
  } finally {
    fetch.mockRestore();
  }
}

describe('user image input', () => {
  test('Anthropic Messages uses inline base64 source blocks', async () => {
    const body = await requestBody(
      new Anthropic('claude-sonnet-4-6', { apiKey: 'test-key' }),
    );
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'before' },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'iVBORw==',
            },
          },
          { type: 'text', text: 'after' },
        ],
      },
    ]);
  });

  const auth = { type: 'apiKey', apiKey: 'test-key' } as const;
  test('Chat Completions uses image_url blocks', async () => {
    const body = await requestBody(new OpenAI('gpt-5.4', { auth }));
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'before' },
          {
            type: 'image_url',
            image_url: { url: 'data:image/png;base64,iVBORw==' },
          },
          { type: 'text', text: 'after' },
        ],
      },
    ]);
  });

  test('Responses uses input_image blocks', async () => {
    const body = await requestBody(new OpenAI('gpt-5.3-codex', { auth }));
    expect(body.input).toEqual([
      {
        role: 'user',
        content: [
          { type: 'input_text', text: 'before' },
          {
            type: 'input_image',
            image_url: 'data:image/png;base64,iVBORw==',
            detail: 'auto',
          },
          { type: 'input_text', text: 'after' },
        ],
      },
    ]);
  });
});
