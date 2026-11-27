import type { Body } from '@chubbyts/chubbyts-http-types/message';

export const bodyToString = async (body: Body): Promise<string> => {
  const decoder = new TextDecoder();

  // oxlint-disable-next-line functional/no-let
  let content = '';

  for await (const chunk of body) {
    content += decoder.decode(chunk, { stream: true });
  }

  return content + decoder.decode();
};
