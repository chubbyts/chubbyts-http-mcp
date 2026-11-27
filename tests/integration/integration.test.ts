import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect as connectSocket } from 'node:net';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import * as z from 'zod';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { JWK } from 'jose';
import { createMcpHandler, localhostAllowedHostnames, McpServer } from '@modelcontextprotocol/server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApplicationBuilder } from '@chubbyts/chubbyts-framework/facade';
import { createPathToRegexpMatch as createMatch } from '@chubbyts/chubbyts-framework-router-path-to-regexp/path-to-regexp-router';
import {
  createBodyFactory,
  createResponseFactory,
  createServerRequestFactory,
  createUriFactory,
} from '@chubbyts/chubbyts-http/message-factory';
import {
  createResponseHelpers,
  createServerRequestHelpers,
  createUriHelpers,
} from '@chubbyts/chubbyts-http/message-helper';
import {
  createFetchResponseToResponseFactory,
  createRequestToFetchRequestFactory,
} from '@chubbyts/chubbyts-http-fetch/fetch';
import {
  createNodeRequestToServerRequestFactory,
  createResponseToNodeResponseEmitter,
} from '@chubbyts/chubbyts-http-node/node';
import { createOidcConfigurationResolver } from '@chubbyts/chubbyts-http-oidc/discovery';
import { createOidcAuthenticationMiddleware } from '@chubbyts/chubbyts-http-oidc/middleware';
import { createBearerTokenExtractor, createJwtTokenVerifier } from '@chubbyts/chubbyts-http-oidc/token';
import type { Handler } from '@chubbyts/chubbyts-http-types/handler';
import type { ServerRequest } from '@chubbyts/chubbyts-http-types/message';
import { createOidcAuthInfoResolver } from '../../src/auth-info.js';
import { createMcpRequestHandler } from '../../src/handler.js';
import {
  createHostHeaderValidationMiddleware,
  createOriginHeaderValidationMiddleware,
  createResourceMetadataChallengeMiddleware,
} from '../../src/middleware.js';
import {
  createProtectedResourceMetadataHandler,
  getProtectedResourceMetadataPath,
  getProtectedResourceMetadataUrl,
} from '../../src/resource-metadata.js';

const issuer = 'https://issuer.example.com';
const jwksUri = `${issuer}/jwks`;

const bodyFactory = createBodyFactory();
const responseFactory = createResponseFactory();
const responseHelpers = createResponseHelpers();
const serverRequestHelpers = createServerRequestHelpers();

const nodeRequestToServerRequest = createNodeRequestToServerRequestFactory(
  createUriFactory(),
  createServerRequestFactory(),
  serverRequestHelpers,
  undefined,
  10_000,
  1024 * 1024,
);

const responseToNodeResponse = createResponseToNodeResponseEmitter();

const sendJsonRpcError = (res: ServerResponse, status: number, code: number, message: string): void => {
  // the response has been (partially) sent or the client is gone: nothing left to answer with
  if (res.headersSent || res.destroyed) {
    res.destroy();

    return;
  }

  const body = JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null });

  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
};

const toServerRequest = (req: IncomingMessage, res: ServerResponse): ServerRequest | undefined => {
  try {
    return nodeRequestToServerRequest(req, res);
  } catch {
    return undefined;
  }
};

// like the README: a throwing async request listener would be an unhandled rejection, terminating the process
const createRequestListener =
  (app: Handler, onError: (error: unknown) => void) =>
  async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const request = toServerRequest(req, res);

    // a malformed request (e.g. multiple authorization headers, an absolute-form request target)
    if (!request) {
      sendJsonRpcError(res, 400, -32600, 'Invalid Request');

      return;
    }

    try {
      responseToNodeResponse(await app(request), res);
    } catch (error) {
      onError(error);
      sendJsonRpcError(res, 500, -32603, 'Internal error');
    }
  };

const sendRawRequest = (port: number, rawRequest: string): Promise<string> => {
  return new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = [];
    const socket = connectSocket(port, '127.0.0.1', () => socket.end(rawRequest));

    // oxlint-disable-next-line functional/immutable-data
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString()));
    socket.on('error', reject);
  });
};

const createMcpServer = (): McpServer => {
  const mcpServer = new McpServer({ name: 'integration', version: '1.0.0' });

  mcpServer.registerTool(
    'add',
    { description: 'Adds two numbers', inputSchema: z.object({ a: z.number(), b: z.number() }) },
    async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] }),
  );

  mcpServer.registerTool('whoami', { description: 'The authenticated client' }, async (ctx) => {
    const authInfo = ctx.http?.authInfo;

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            clientId: authInfo?.clientId,
            scopes: authInfo?.scopes,
            sub: (authInfo?.extra?.['claims'] as { sub?: string } | undefined)?.sub,
            resource: authInfo?.resource?.href,
          }),
        },
      ],
    };
  });

  mcpServer.registerTool(
    'countdown',
    { description: 'Reports progress before its result', inputSchema: z.object({ from: z.number() }) },
    async ({ from }, ctx) => {
      // oxlint-disable-next-line no-underscore-dangle
      const progressToken = ctx.mcpReq._meta?.progressToken;

      if (progressToken !== undefined) {
        for (const progress of Array.from({ length: from }, (_, index) => index + 1)) {
          await ctx.mcpReq.notify({
            method: 'notifications/progress',
            params: { progressToken, progress, total: from },
          });
        }
      }

      return { content: [{ type: 'text', text: 'liftoff' }] };
    },
  );

  return mcpServer;
};

describe('integration: framework, node, oidc and the mcp sdk', () => {
  // oxlint-disable-next-line functional/no-let
  let server: Server;

  // oxlint-disable-next-line functional/no-let
  let baseUrl: string;

  // oxlint-disable-next-line functional/no-let
  let createToken: (claims: Record<string, unknown>, audience?: string) => Promise<string>;

  // oxlint-disable-next-line functional/no-let
  let closeMcpHandler: () => Promise<void>;

  const appErrors: Array<unknown> = [];

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'key', alg: 'RS256', use: 'sig' };

    // the issuer: discovery and jwks without network
    const issuerFetch: typeof fetch = async (input) => {
      const url = String(input instanceof Request ? input.url : input);

      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ issuer, jwks_uri: jwksUri });
      }

      if (url === jwksUri) {
        return Response.json({ keys: [jwk] });
      }

      return new Response(null, { status: 404 });
    };

    server = createServer();

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const resource = `${baseUrl}/mcp`;

    createToken = (claims, audience = resource) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: 'key' })
        .setIssuer(issuer)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(privateKey);

    const oidcAuthenticationMiddleware = createOidcAuthenticationMiddleware(
      responseFactory,
      responseHelpers,
      serverRequestHelpers,
      createBearerTokenExtractor(serverRequestHelpers),
      createJwtTokenVerifier(createOidcConfigurationResolver(issuer, { fetch: issuerFetch }), {
        audience: resource,
        fetch: issuerFetch,
      }),
      'mcp',
    );

    const mcpHttpHandler = createMcpHandler(createMcpServer);

    closeMcpHandler = mcpHttpHandler.close;

    const mcpRequestHandler = createMcpRequestHandler(
      createRequestToFetchRequestFactory(createUriHelpers()),
      createFetchResponseToResponseFactory(responseFactory, responseHelpers),
      mcpHttpHandler,
      createOidcAuthInfoResolver({ resource, resourceMetadataUrl: getProtectedResourceMetadataUrl(resource) }),
    );

    const mcpMiddlewares = [
      createResourceMetadataChallengeMiddleware(responseHelpers, getProtectedResourceMetadataUrl(resource)),
      oidcAuthenticationMiddleware,
    ];

    const app = createApplicationBuilder({ createMatch, responseFactory, bodyFactory }, [
      createHostHeaderValidationMiddleware(
        responseFactory,
        responseHelpers,
        bodyFactory,
        serverRequestHelpers,
        localhostAllowedHostnames(),
      ),
      createOriginHeaderValidationMiddleware(responseFactory, responseHelpers, bodyFactory, serverRequestHelpers, [
        'app.example.com',
      ]),
    ])
      .get(
        getProtectedResourceMetadataPath(resource),
        'mcp_resource_metadata',
        createProtectedResourceMetadataHandler(responseFactory, responseHelpers, bodyFactory, {
          resource,
          authorization_servers: [issuer],
          scopes_supported: ['mcp:tools'],
          bearer_methods_supported: ['header'],
        }),
      )
      .post('/mcp', 'mcp_post', mcpMiddlewares, mcpRequestHandler)
      .get('/mcp', 'mcp_get', mcpMiddlewares, mcpRequestHandler)
      .delete('/mcp', 'mcp_delete', mcpMiddlewares, mcpRequestHandler)
      .build();

    server.on(
      'request',
      // oxlint-disable-next-line functional/immutable-data
      createRequestListener(app, (error) => appErrors.push(error)),
    );
  });

  afterAll(async () => {
    await closeMcpHandler();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  const connect = async (token: string): Promise<Client> => {
    const client = new Client({ name: 'integration-client', version: '1.0.0' });

    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }),
    );

    return client;
  };

  test('protected resource metadata', async () => {
    const response = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({
      resource: `${baseUrl}/mcp`,
      authorization_servers: [issuer],
      scopes_supported: ['mcp:tools'],
      bearer_methods_supported: ['header'],
    });
  });

  test('without a token: 401 with a challenge pointing to the protected resource metadata', async () => {
    const response = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(
      `Bearer realm="mcp", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  test('with a token for another audience: 401 with invalid_token', async () => {
    const token = await createToken({ sub: 'user' }, 'https://other.example.com');

    const response = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(
      `Bearer realm="mcp", error="invalid_token", error_description="The access token is invalid or expired", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  test('list and call tools through the mcp client', async () => {
    const client = await connect(await createToken({ sub: 'user', azp: 'claude', scope: 'mcp:tools openid' }));

    try {
      const { tools } = await client.listTools();

      expect(tools.map(({ name }) => name).toSorted()).toEqual(['add', 'countdown', 'whoami']);

      expect(await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } })).toMatchObject({
        content: [{ type: 'text', text: '3' }],
      });

      const whoami = await client.callTool({ name: 'whoami', arguments: {} });

      const [{ text }] = whoami.content as unknown as [{ text: string }];

      expect(JSON.parse(text)).toEqual({
        clientId: 'claude',
        scopes: ['mcp:tools', 'openid'],
        sub: 'user',
        resource: `${baseUrl}/mcp`,
      });
    } finally {
      await client.close();
    }
  });

  test('streams progress notifications before the result (sse)', async () => {
    const client = await connect(await createToken({ sub: 'user', client_id: 'claude' }));

    try {
      const onprogress = vi.fn<(progress: { progress: number }) => void>();

      const result = await client.callTool({ name: 'countdown', arguments: { from: 3 } }, { onprogress });

      expect(result).toMatchObject({ content: [{ type: 'text', text: 'liftoff' }] });
      expect(onprogress.mock.calls.map(([{ progress }]) => progress)).toEqual([1, 2, 3]);
    } finally {
      await client.close();
    }
  });

  test('legacy (2025) client: stateless fallback', async () => {
    const token = await createToken({ sub: 'user', client_id: 'claude' });

    const post = (body: unknown) =>
      fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2025-06-18',
        },
        body: JSON.stringify(body),
      });

    const initialize = await post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'legacy', version: '1.0.0' } },
    });

    expect(initialize.status).toBe(200);
    expect(await initialize.text()).toContain('"serverInfo":{"name":"integration","version":"1.0.0"}');

    const call = await post({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'add', arguments: { a: 2, b: 3 } },
    });

    expect(call.status).toBe(200);
    expect(await call.text()).toContain('"text":"5"');
  });

  test.each(['GET', 'DELETE'])('%s (2025 session operation): 405 of the sdk', async (method) => {
    const token = await createToken({ sub: 'user', client_id: 'claude' });

    const response = await fetch(`${baseUrl}/mcp`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
    });

    expect(response.status).toBe(405);
    expect(await response.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32000 } });
  });

  test('a not allowed host: 403 (dns rebinding protection)', async () => {
    const { request } = await import('node:http');

    const status = await new Promise<number | undefined>((resolve, reject) => {
      request(`${baseUrl}/mcp`, { method: 'POST', headers: { host: 'evil.example.com' } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
        .on('error', reject)
        .end();
    });

    expect(status).toBe(403);
  });

  test('a not allowed origin: 403', async () => {
    const response = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { origin: 'https://evil.example.com' } });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32000 }, id: null });
  });

  test.each([
    {
      name: 'multiple authorization headers',
      rawRequest:
        'POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer one\r\nAuthorization: Bearer two\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
    },
    {
      name: 'an absolute-form request target',
      rawRequest: 'GET http://evil.example.com/mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n',
    },
  ])('a malformed request ($name): 400, the server keeps running', async ({ rawRequest }) => {
    const rawResponse = await sendRawRequest(Number(new URL(baseUrl).port), rawRequest);

    expect(rawResponse).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/);
    expect(JSON.parse(rawResponse.slice(rawResponse.indexOf('\r\n\r\n') + 4))).toStrictEqual({
      jsonrpc: '2.0',
      error: { code: -32600, message: 'Invalid Request' },
      id: null,
    });
    expect(appErrors).toStrictEqual([]);

    // still serving
    expect((await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`)).status).toBe(200);
  });
});
