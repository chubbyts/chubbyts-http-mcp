import { describe, expect, test } from 'vitest';
import { localhostAllowedHostnames, localhostAllowedOrigins } from '@modelcontextprotocol/server';
import { useFunctionMock } from '@chubbyts/chubbyts-function-mock/function-mock';
import {
  createBodyFactory,
  createResponseFactory,
  createServerRequestFactory,
} from '@chubbyts/chubbyts-http/message-factory';
import { createResponseHelpers, createServerRequestHelpers } from '@chubbyts/chubbyts-http/message-helper';
import type { Handler } from '@chubbyts/chubbyts-http-types/handler';
import type { Response, ServerRequest } from '@chubbyts/chubbyts-http-types/message';
import {
  createHostHeaderValidationMiddleware,
  createOriginHeaderValidationMiddleware,
  createResourceMetadataChallengeMiddleware,
} from '../../src/middleware.js';
import { bodyToString } from '../helper.js';

const bodyFactory = createBodyFactory();
const responseFactory = createResponseFactory();
const responseHelpers = createResponseHelpers();
const serverRequestFactory = createServerRequestFactory();
const serverRequestHelpers = createServerRequestHelpers();

const resourceMetadataUrl = 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp';

describe('createResourceMetadataChallengeMiddleware', () => {
  const runWithResponse = async (
    status: number,
    challenges?: Array<string>,
  ): Promise<{ response: Response; result: Response }> => {
    const request = serverRequestFactory('POST', 'https://mcp.example.com/mcp');
    const response = challenges
      ? responseHelpers.withHeader(responseFactory(status), 'www-authenticate', challenges)
      : responseFactory(status);

    const [handler, handlerMocks] = useFunctionMock<Handler>([
      { parameters: [request], return: Promise.resolve(response) },
    ]);

    const middleware = createResourceMetadataChallengeMiddleware(responseHelpers, resourceMetadataUrl);

    const result = await middleware(request, handler);

    expect(handlerMocks).toHaveLength(0);

    return { response, result };
  };

  const run = async (status: number, challenges?: Array<string>): Promise<ReadonlyArray<string>> => {
    const { response, result } = await runWithResponse(status, challenges);

    expect(result).not.toBe(response);

    return responseHelpers.getHeader(result, 'www-authenticate');
  };

  const expectKept = async (status: number, challenges?: Array<string>): Promise<void> => {
    const { response, result } = await runWithResponse(status, challenges);

    expect(result).toBe(response);
  };

  test.each([
    { challenge: 'Bearer', expected: `Bearer resource_metadata="${resourceMetadataUrl}"` },
    { challenge: 'bearer  ', expected: `bearer resource_metadata="${resourceMetadataUrl}"` },
    { challenge: 'Bearer realm="mcp"', expected: `Bearer realm="mcp", resource_metadata="${resourceMetadataUrl}"` },
    {
      challenge: 'Bearer realm="mcp", error="invalid_token", error_description="The access token is invalid"',
      expected: `Bearer realm="mcp", error="invalid_token", error_description="The access token is invalid", resource_metadata="${resourceMetadataUrl}"`,
    },
    {
      challenge: 'BEARER error="insufficient_scope", scope="mcp:tools"',
      expected: `BEARER error="insufficient_scope", scope="mcp:tools", resource_metadata="${resourceMetadataUrl}"`,
    },
  ])('adds the parameter to $challenge', async ({ challenge, expected }) => {
    expect(await run(401, [challenge])).toStrictEqual([expected]);
    expect(await run(403, [challenge])).toStrictEqual([expected]);
  });

  test.each([
    'Bearer resource_metadata="https://other.example.com"',
    'Bearer realm="mcp", resource_metadata="https://other.example.com"',
    'Bearer realm="mcp",RESOURCE_METADATA = "https://other.example.com"',
    'Basic realm="mcp"',
    'Bearerx realm="mcp"',
    'DPoP algs="ES256"',
    'Bearer  resource_metadata="https://other.example.com"',
    'Basic realm="Bearer api"',
    'Digest realm="mcp"',
    'Digest realm="bearer api"',
  ])('keeps %s', async (challenge) => {
    await expectKept(401, [challenge]);
  });

  test.each(['Bearer realm="resource_metadata="', 'Bearer realm="bearer resource_metadata="'])(
    'a realm containing resource_metadata within its value gets the parameter: %s',
    async (challenge) => {
      expect(await run(401, [challenge])).toStrictEqual([`${challenge}, resource_metadata="${resourceMetadataUrl}"`]);
    },
  );

  test.each([
    'Bearer realm="mcp", error_description="problem, resource_metadata=not-a-real-parameter"',
    'Bearer realm="mcp", error_description="problem, resource_metadata=\\"https://other.example.com\\""',
    'Bearer realm="a\\", resource_metadata=\\"https://other.example.com"',
    'Bearer realm="a\\ b, resource_metadata=x"',
    'Bearer error="invalid_token", scope="mcp:tools, resource_metadata=x"',
    'Bearer realm="", error=invalid_token',
    'Bearer realm = "mcp" ,\terror\t=\tinvalid_token',
    'Bearer realm="mcp",, ,error="invalid_token"',
    'Bearer ,realm="mcp"',
    'Bearer \t realm="mcp"',
    "Bearer x!#$%&'*+.^_`|~-1=y!#$%&'*+.^_`|~-1",
    'Bearer realm="m\tc p\u0080"',
  ])('a resource_metadata within a quoted value or a value is no parameter: %s', async (challenge) => {
    expect(await run(401, [challenge])).toStrictEqual([`${challenge}, resource_metadata="${resourceMetadataUrl}"`]);
  });

  test.each([
    { challenge: 'Bearer realm="mcp", ', expected: `Bearer realm="mcp", resource_metadata="${resourceMetadataUrl}"` },
    { challenge: 'Bearer realm="mcp" ,,', expected: `Bearer realm="mcp", resource_metadata="${resourceMetadataUrl}"` },
    { challenge: 'Bearer ,', expected: `Bearer resource_metadata="${resourceMetadataUrl}"` },
    { challenge: 'Bearer\t', expected: `Bearer resource_metadata="${resourceMetadataUrl}"` },
  ])('trailing separators of $challenge get dropped', async ({ challenge, expected }) => {
    expect(await run(401, [challenge])).toStrictEqual([expected]);
  });

  test.each([
    'Bearer realm="mcp", resource_metadata=https://other.example.com',
    'Bearer realm="mcp",resource_metadata="https://other.example.com"',
    'Bearer realm="mcp", resource_metadata="https://other.example.com", error="invalid_token"',
    'Bearer abc123==',
    'Bearer realm',
    'Bearer realm=',
    'Bearer =mcp',
    'Bearer realm="unterminated',
    'Bearer realm="unterminated\\"',
    'Bearer realm="mcp" error="invalid_token"',
    'Bearer realm="mcp", error',
    'Bearer realm=m"cp',
    'Bearer realm="mcp"x',
    'Bearer\vrealm="mcp"',
    'Bearer realm="mcp",\verror="invalid_token"',
    'Bearer re(alm="mcp"',
  ])('keeps the challenge %s having the parameter or no list of auth-params', async (challenge) => {
    await expectKept(401, [challenge]);
  });

  test('multiple header values', async () => {
    expect(await run(401, ['Basic realm="mcp"', 'Bearer realm="mcp"'])).toStrictEqual([
      'Basic realm="mcp"',
      `Bearer realm="mcp", resource_metadata="${resourceMetadataUrl}"`,
    ]);
  });

  test('a 401 without www-authenticate header is kept', async () => {
    await expectKept(401);
  });

  test.each([200, 400, 404, 500])('a %s response is kept', async (status) => {
    await expectKept(status, ['Bearer']);
  });

  test.each([
    'not a url',
    'https://mcp.example.com/"',
    'https://mcp.example.com/\\',
    'https://mcp.example.com/?\\',
    'javascript:alert(1)',
    ' https://mcp.example.com/.well-known/oauth-protected-resource/mcp',
    'https://mcp.example.com/.well-known/oauth-protected-resource/mcp\t',
    'https://user:secret@mcp.example.com/.well-known/oauth-protected-resource/mcp',
    'https://mcp.example.com/.well-known/oauth-protected-resource/mcp#x',
    'https://mcp.example.com/.well-known/oauth-protected-resource/Ā',
    'https://mcp.example.com/.well-known/oauth-protected-resource/é',
    'https://mcp.example.com/.well-known/oauth-protected-resource/mcp?é',
    'https://bücher.example/.well-known/oauth-protected-resource/mcp',
    'HTTPS://MCP.EXAMPLE.COM/.well-known/oauth-protected-resource/mcp',
    'https://mcp.example.com/.well-known/oauth-protected-resource/a/../mcp',
    'https://mcp.example.com:443/.well-known/oauth-protected-resource/mcp',
  ])('throws for the invalid url %s', (url) => {
    expect(() => createResourceMetadataChallengeMiddleware(responseHelpers, url)).toThrow(
      new TypeError(
        `Invalid resource metadata url "${url}": an absolute http(s) url in canonical form without credentials and fragment is required`,
      ),
    );
  });

  test.each([
    'https://mcp.example.com',
    'https://mcp.example.com?tenant=acme',
    'https://mcp.example.com/.well-known/oauth-protected-resource/%C3%A9',
    'https://xn--bcher-kva.example/.well-known/oauth-protected-resource/mcp',
    'http://[::1]:3000/.well-known/oauth-protected-resource/mcp',
  ])('accepts the canonical url %s', (url) => {
    expect(() => createResourceMetadataChallengeMiddleware(responseHelpers, url)).not.toThrow();
  });
});

describe('createHostHeaderValidationMiddleware', () => {
  const middleware = createHostHeaderValidationMiddleware(
    responseFactory,
    responseHelpers,
    bodyFactory,
    serverRequestHelpers,
    localhostAllowedHostnames(),
  );

  test.each(['localhost', 'localhost:3000', 'localhost:', '127.0.0.1:3000', '[::1]', '[::1]:3000'])(
    'allows %s',
    async (host) => {
      const request = serverRequestHelpers.withHeader(
        serverRequestFactory('POST', 'http://localhost/mcp'),
        'host',
        host,
      );
      const response = responseFactory(200);

      const [handler, handlerMocks] = useFunctionMock<Handler>([
        { parameters: [request], return: Promise.resolve(response) },
      ]);

      expect(await middleware(request, handler)).toBe(response);
      expect(handlerMocks).toHaveLength(0);
    },
  );

  const expectForbidden = async (request: ServerRequest, message: string): Promise<void> => {
    const [handler, handlerMocks] = useFunctionMock<Handler>([]);

    const response = await middleware(request, handler);

    expect(response.status).toBe(403);
    expect(responseHelpers.getHeaderLine(response, 'content-type')).toBe('application/json');
    expect(JSON.parse(await bodyToString(response.body))).toStrictEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message },
      id: null,
    });
    expect(handlerMocks).toHaveLength(0);
  };

  test('rejects a not allowed host', async () => {
    await expectForbidden(
      serverRequestHelpers.withHeader(serverRequestFactory('POST', 'http://localhost/mcp'), 'host', 'evil.com'),
      'Invalid Host: evil.com',
    );
  });

  test.each([
    { name: 'a missing host', request: (r: ServerRequest) => serverRequestHelpers.withoutHeader(r, 'host') },
    { name: 'an empty host', request: (r: ServerRequest) => serverRequestHelpers.withHeader(r, 'host', '') },
  ])('rejects $name', async ({ request: createRequest }) => {
    await expectForbidden(createRequest(serverRequestFactory('POST', 'http://localhost/mcp')), 'Missing Host header');
  });

  test.each([
    { name: 'userinfo', host: 'evil.com@localhost' },
    { name: 'userinfo with port', host: 'user:pass@localhost:3000' },
    { name: 'a path', host: 'localhost/path' },
    { name: 'a query', host: 'localhost?x' },
    { name: 'a fragment', host: 'localhost#x' },
    { name: 'a backslash', host: 'localhost\\evil.com' },
    { name: 'whitespace', host: 'local host' },
    { name: 'percent-encoding', host: 'local%68ost' },
    { name: 'a non numeric port', host: 'localhost:x' },
    { name: 'an ip-literal with zone', host: '[fe80::1%25eth0]' },
    { name: 'an unterminated ip-literal', host: '[::1' },
    { name: 'multiple values', host: ['localhost', 'evil.com'] },
  ])('rejects a host with $name', async ({ host }) => {
    const request = serverRequestHelpers.withHeader(serverRequestFactory('POST', 'http://localhost/mcp'), 'host', host);

    await expectForbidden(request, `Invalid Host header: ${serverRequestHelpers.getHeaderLine(request, 'host')}`);
  });
});

describe('createOriginHeaderValidationMiddleware', () => {
  const middleware = createOriginHeaderValidationMiddleware(
    responseFactory,
    responseHelpers,
    bodyFactory,
    serverRequestHelpers,
    localhostAllowedOrigins(),
  );

  test.each([
    { name: 'no origin', origin: undefined },
    { name: 'a localhost origin', origin: 'http://localhost:6274' },
    { name: 'a 127.0.0.1 origin', origin: 'http://127.0.0.1:6274' },
  ])('allows $name', async ({ origin }) => {
    const baseRequest = serverRequestFactory('POST', 'http://localhost/mcp');
    const request = origin ? serverRequestHelpers.withHeader(baseRequest, 'origin', origin) : baseRequest;
    const response = responseFactory(200);

    const [handler, handlerMocks] = useFunctionMock<Handler>([
      { parameters: [request], return: Promise.resolve(response) },
    ]);

    expect(await middleware(request, handler)).toBe(response);
    expect(handlerMocks).toHaveLength(0);
  });

  test.each(['https://evil.example.com', 'null', 'not an origin'])('rejects %s', async (origin) => {
    const request = serverRequestHelpers.withHeader(
      serverRequestFactory('POST', 'http://localhost/mcp'),
      'origin',
      origin,
    );

    const [handler, handlerMocks] = useFunctionMock<Handler>([]);

    const response = await middleware(request, handler);

    expect(response.status).toBe(403);
    expect(JSON.parse(await bodyToString(response.body))).toMatchObject({
      jsonrpc: '2.0',
      error: { code: -32000 },
      id: null,
    });
    expect(handlerMocks).toHaveLength(0);
  });
});
