import { describe, expect, test } from 'vitest';
import type { AuthInfo, McpHandlerRequestOptions } from '@modelcontextprotocol/server';
import { useFunctionMock } from '@chubbyts/chubbyts-function-mock/function-mock';
import { createResponseFactory, createServerRequestFactory } from '@chubbyts/chubbyts-http/message-factory';
import { createServerRequestHelpers } from '@chubbyts/chubbyts-http/message-helper';
import type { FetchResponseToResponse, RequestToFetchRequest } from '@chubbyts/chubbyts-http-fetch/fetch';
import type { ServerRequest } from '@chubbyts/chubbyts-http-types/message';
import type { AuthInfoResolver, McpFetchHandler } from '../../src/handler.js';
import { createMcpRequestHandler } from '../../src/handler.js';

const serverRequestFactory = createServerRequestFactory();
const serverRequestHelpers = createServerRequestHelpers();
const responseFactory = createResponseFactory();

const authInfo: AuthInfo = { token: 'token', clientId: 'client', scopes: ['mcp'] };

const createTrackedBody = (): { body: ReadableStream<Uint8Array>; cancelled: () => boolean } => {
  // oxlint-disable-next-line functional/no-let
  let cancelled = false;

  const body = new ReadableStream<Uint8Array>({
    cancel: () => {
      cancelled = true;
    },
  });

  return { body, cancelled: () => cancelled };
};

// node needs `duplex` for a stream body, which is not part of the RequestInit type (yet)
const createStreamRequest = (body: ReadableStream<Uint8Array>): Request =>
  new Request('https://example.com/mcp', { method: 'POST', body, duplex: 'half' } as RequestInit);

describe('createMcpRequestHandler', () => {
  test('converts through the given functions, without auth info resolver', async () => {
    const request = serverRequestFactory('POST', 'https://example.com/mcp');
    const fetchRequest = new Request('https://example.com/mcp', { method: 'POST' });
    const fetchResponse = new Response('{}', { status: 200 });
    const response = responseFactory(200);

    const [requestToFetchRequest, requestToFetchRequestMocks] = useFunctionMock<RequestToFetchRequest>([
      { parameters: [request], return: fetchRequest },
    ]);

    const [fetchResponseToResponse, fetchResponseToResponseMocks] = useFunctionMock<FetchResponseToResponse>([
      { parameters: [fetchResponse], return: response },
    ]);

    const [fetch, fetchMocks] = useFunctionMock<McpFetchHandler['fetch']>([
      { parameters: [fetchRequest, undefined], return: Promise.resolve(fetchResponse) },
    ]);

    const handler = createMcpRequestHandler(requestToFetchRequest, fetchResponseToResponse, { fetch });

    expect(await handler(request)).toBe(response);

    expect(requestToFetchRequestMocks).toHaveLength(0);
    expect(fetchResponseToResponseMocks).toHaveLength(0);
    expect(fetchMocks).toHaveLength(0);
  });

  test('passes the resolved auth info', async () => {
    const request = serverRequestHelpers.withAttribute(
      serverRequestFactory('POST', 'https://example.com/mcp'),
      'user',
      'john',
    );
    const fetchRequest = new Request('https://example.com/mcp', { method: 'POST' });
    const fetchResponse = new Response('{}', { status: 200 });
    const response = responseFactory(200);

    const [requestToFetchRequest, requestToFetchRequestMocks] = useFunctionMock<RequestToFetchRequest>([
      { parameters: [request], return: fetchRequest },
    ]);

    const [fetchResponseToResponse, fetchResponseToResponseMocks] = useFunctionMock<FetchResponseToResponse>([
      { parameters: [fetchResponse], return: response },
    ]);

    const [fetch, fetchMocks] = useFunctionMock<McpFetchHandler['fetch']>([
      {
        parameters: [fetchRequest, { authInfo } satisfies McpHandlerRequestOptions],
        return: Promise.resolve(fetchResponse),
      },
    ]);

    const [authInfoResolver, authInfoResolverMocks] = useFunctionMock<AuthInfoResolver<{ user: string }>>([
      { parameters: [request], return: authInfo },
    ]);

    const handler = createMcpRequestHandler(
      requestToFetchRequest,
      fetchResponseToResponse,
      { fetch },
      authInfoResolver,
    );

    expect(await handler(request)).toBe(response);

    expect(requestToFetchRequestMocks).toHaveLength(0);
    expect(fetchResponseToResponseMocks).toHaveLength(0);
    expect(fetchMocks).toHaveLength(0);
    expect(authInfoResolverMocks).toHaveLength(0);
  });

  test('passes no options for an unauthenticated request', async () => {
    const request = serverRequestFactory('POST', 'https://example.com/mcp');
    const fetchRequest = new Request('https://example.com/mcp', { method: 'POST' });
    const fetchResponse = new Response('{}', { status: 200 });
    const response = responseFactory(200);

    const [requestToFetchRequest, requestToFetchRequestMocks] = useFunctionMock<RequestToFetchRequest>([
      { parameters: [request], return: fetchRequest },
    ]);

    const [fetchResponseToResponse, fetchResponseToResponseMocks] = useFunctionMock<FetchResponseToResponse>([
      { parameters: [fetchResponse], return: response },
    ]);

    const [fetch, fetchMocks] = useFunctionMock<McpFetchHandler['fetch']>([
      { parameters: [fetchRequest, undefined], return: Promise.resolve(fetchResponse) },
    ]);

    const [authInfoResolver, authInfoResolverMocks] = useFunctionMock<AuthInfoResolver>([
      { parameters: [request], return: undefined },
    ]);

    const handler = createMcpRequestHandler(
      requestToFetchRequest,
      fetchResponseToResponse,
      { fetch },
      authInfoResolver,
    );

    expect(await handler(request)).toBe(response);

    expect(requestToFetchRequestMocks).toHaveLength(0);
    expect(fetchResponseToResponseMocks).toHaveLength(0);
    expect(fetchMocks).toHaveLength(0);
    expect(authInfoResolverMocks).toHaveLength(0);
  });

  test('a throwing auth info resolver: no conversion', async () => {
    const request: ServerRequest = serverRequestFactory('POST', 'https://example.com/mcp');
    const error = new Error('resolver failed');

    const [requestToFetchRequest, requestToFetchRequestMocks] = useFunctionMock<RequestToFetchRequest>([]);
    const [fetchResponseToResponse, fetchResponseToResponseMocks] = useFunctionMock<FetchResponseToResponse>([]);
    const [fetch, fetchMocks] = useFunctionMock<McpFetchHandler['fetch']>([]);
    const [authInfoResolver, authInfoResolverMocks] = useFunctionMock<AuthInfoResolver>([
      { parameters: [request], error },
    ]);

    const handler = createMcpRequestHandler(
      requestToFetchRequest,
      fetchResponseToResponse,
      { fetch },
      authInfoResolver,
    );

    await expect(handler(request)).rejects.toBe(error);

    expect(requestToFetchRequestMocks).toHaveLength(0);
    expect(fetchResponseToResponseMocks).toHaveLength(0);
    expect(fetchMocks).toHaveLength(0);
    expect(authInfoResolverMocks).toHaveLength(0);
  });

  test.each([
    { name: 'a rejecting mcp handler', fetch: (error: Error) => Promise.reject(error) },
    {
      name: 'a throwing mcp handler',
      fetch: (error: Error) => {
        throw error;
      },
    },
  ])('$name: the request body gets cancelled, the error rethrown', async ({ fetch }) => {
    const request = serverRequestFactory('POST', 'https://example.com/mcp');
    const { body, cancelled } = createTrackedBody();
    const fetchRequest = createStreamRequest(body);
    const error = new Error('handler failed');

    const [requestToFetchRequest, requestToFetchRequestMocks] = useFunctionMock<RequestToFetchRequest>([
      { parameters: [request], return: fetchRequest },
    ]);
    const [fetchResponseToResponse, fetchResponseToResponseMocks] = useFunctionMock<FetchResponseToResponse>([]);

    const handler = createMcpRequestHandler(requestToFetchRequest, fetchResponseToResponse, {
      fetch: () => fetch(error),
    });

    await expect(handler(request)).rejects.toBe(error);

    expect(cancelled()).toBe(true);
    expect(requestToFetchRequestMocks).toHaveLength(0);
    expect(fetchResponseToResponseMocks).toHaveLength(0);
  });

  test('a rejecting mcp handler with a locked request body: the original error is rethrown', async () => {
    const request = serverRequestFactory('POST', 'https://example.com/mcp');
    const { body, cancelled } = createTrackedBody();
    const fetchRequest = createStreamRequest(body);
    const error = new Error('handler failed');

    const [requestToFetchRequest, requestToFetchRequestMocks] = useFunctionMock<RequestToFetchRequest>([
      { parameters: [request], return: fetchRequest },
    ]);
    const [fetchResponseToResponse, fetchResponseToResponseMocks] = useFunctionMock<FetchResponseToResponse>([]);

    const handler = createMcpRequestHandler(requestToFetchRequest, fetchResponseToResponse, {
      fetch: async (givenFetchRequest) => {
        // the body is being read: its cancellation rejects
        givenFetchRequest.body?.getReader();

        throw error;
      },
    });

    await expect(handler(request)).rejects.toBe(error);

    expect(cancelled()).toBe(false);
    expect(requestToFetchRequestMocks).toHaveLength(0);
    expect(fetchResponseToResponseMocks).toHaveLength(0);
  });

  test('a rejecting mcp handler without request body: the error is rethrown', async () => {
    const request = serverRequestFactory('GET', 'https://example.com/mcp');
    const fetchRequest = new Request('https://example.com/mcp', { method: 'GET' });
    const error = new Error('handler failed');

    const [requestToFetchRequest, requestToFetchRequestMocks] = useFunctionMock<RequestToFetchRequest>([
      { parameters: [request], return: fetchRequest },
    ]);
    const [fetchResponseToResponse, fetchResponseToResponseMocks] = useFunctionMock<FetchResponseToResponse>([]);
    const [fetch, fetchMocks] = useFunctionMock<McpFetchHandler['fetch']>([
      { parameters: [fetchRequest, undefined], return: Promise.reject(error) },
    ]);

    const handler = createMcpRequestHandler(requestToFetchRequest, fetchResponseToResponse, { fetch });

    await expect(handler(request)).rejects.toBe(error);

    expect(requestToFetchRequestMocks).toHaveLength(0);
    expect(fetchResponseToResponseMocks).toHaveLength(0);
    expect(fetchMocks).toHaveLength(0);
  });

  test('a throwing response conversion: the response body gets cancelled, the error rethrown', async () => {
    const request = serverRequestFactory('POST', 'https://example.com/mcp');
    const fetchRequest = new Request('https://example.com/mcp', { method: 'POST' });
    const { body, cancelled } = createTrackedBody();
    const fetchResponse = new Response(body, { status: 200 });
    const error = new Error('conversion failed');

    const [requestToFetchRequest, requestToFetchRequestMocks] = useFunctionMock<RequestToFetchRequest>([
      { parameters: [request], return: fetchRequest },
    ]);
    const [fetchResponseToResponse, fetchResponseToResponseMocks] = useFunctionMock<FetchResponseToResponse>([
      { parameters: [fetchResponse], error },
    ]);
    const [fetch, fetchMocks] = useFunctionMock<McpFetchHandler['fetch']>([
      { parameters: [fetchRequest, undefined], return: Promise.resolve(fetchResponse) },
    ]);

    const handler = createMcpRequestHandler(requestToFetchRequest, fetchResponseToResponse, { fetch });

    await expect(handler(request)).rejects.toBe(error);

    expect(cancelled()).toBe(true);
    expect(requestToFetchRequestMocks).toHaveLength(0);
    expect(fetchResponseToResponseMocks).toHaveLength(0);
    expect(fetchMocks).toHaveLength(0);
  });
});
