# chubbyts-http-mcp

[![CI](https://github.com/chubbyts/chubbyts-http-mcp/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/chubbyts/chubbyts-http-mcp/actions/workflows/ci.yml)
[![Coverage Status](https://coveralls.io/repos/github/chubbyts/chubbyts-http-mcp/badge.svg?branch=master)](https://coveralls.io/github/chubbyts/chubbyts-http-mcp?branch=master)
[![Mutation testing badge](https://img.shields.io/endpoint?style=flat&url=https%3A%2F%2Fbadge-api.stryker-mutator.io%2Fgithub.com%2Fchubbyts%2Fchubbyts-http-mcp%2Fmaster)](https://dashboard.stryker-mutator.io/reports/github.com/chubbyts/chubbyts-http-mcp/master)
[![npm-version](https://img.shields.io/npm/v/@chubbyts/chubbyts-http-mcp.svg)](https://www.npmjs.com/package/@chubbyts/chubbyts-http-mcp)

[![bugs](https://sonarcloud.io/api/project_badges/measure?project=chubbyts_chubbyts-http-mcp&metric=bugs)](https://sonarcloud.io/dashboard?id=chubbyts_chubbyts-http-mcp)
[![code_smells](https://sonarcloud.io/api/project_badges/measure?project=chubbyts_chubbyts-http-mcp&metric=code_smells)](https://sonarcloud.io/dashboard?id=chubbyts_chubbyts-http-mcp)
[![coverage](https://sonarcloud.io/api/project_badges/measure?project=chubbyts_chubbyts-http-mcp&metric=coverage)](https://sonarcloud.io/dashboard?id=chubbyts_chubbyts-http-mcp)
[![duplicated_lines_density](https://sonarcloud.io/api/project_badges/measure?project=chubbyts_chubbyts-http-mcp&metric=duplicated_lines_density)](https://sonarcloud.io/dashboard?id=chubbyts_chubbyts-http-mcp)
[![ncloc](https://sonarcloud.io/api/project_badges/measure?project=chubbyts_chubbyts-http-mcp&metric=ncloc)](https://sonarcloud.io/dashboard?id=chubbyts_chubbyts-http-mcp)
[![sqale_rating](https://sonarcloud.io/api/project_badges/measure?project=chubbyts_chubbyts-http-mcp&metric=sqale_rating)](https://sonarcloud.io/dashboard?id=chubbyts_chubbyts-http-mcp)
[![alert_status](https://sonarcloud.io/api/project_badges/measure?project=chubbyts_chubbyts-http-mcp&metric=alert_status)](https://sonarcloud.io/dashboard?id=chubbyts_chubbyts-http-mcp)

## Description

A [MCP][3] (Model Context Protocol) server adapter for [@chubbyts/chubbyts-http-types][2]: it serves a MCP server of
the official [TypeScript SDK][4] (`@modelcontextprotocol/server`) as a `Handler`.

The server request gets converted into a fetch `Request` and the fetch `Response` back by
[@chubbyts/chubbyts-http-fetch][5] (it works with any implementation of the types, e.g. [@chubbyts/chubbyts-http][6]), in
between the web standard handler of the SDK (`createMcpHandler`) handles the request: the `2026-07-28` protocol
revision, the stateless fallback for `2025` clients, JSON or SSE responses (`responseMode`), `subscriptions/listen` and
the body limit (`maxRequestBodySize`) behave exactly like documented by the SDK.

On top of that it ships what an MCP server behind [@chubbyts/chubbyts-http-oidc][7] needs to follow the
[MCP authorization spec][8]:

 * `createOidcAuthInfoResolver`: the verified token and claims of the `oidc` attribute as the `AuthInfo` of the SDK
   (`ctx.http.authInfo` within tools, resources and prompts).
 * `createProtectedResourceMetadataHandler`: the [RFC 9728][9] protected resource metadata, through which MCP clients
   discover the authorization server.
 * `createResourceMetadataChallengeMiddleware`: adds the `resource_metadata` parameter to the `401` challenge of the
   oidc middleware.
 * `createHostHeaderValidationMiddleware` / `createOriginHeaderValidationMiddleware`: DNS rebinding protection like
   the framework adapters of the SDK (required by the [MCP transport spec][10]).

## Requirements

 * node: >=22
 * [@chubbyts/chubbyts-http-fetch][5]: ^1.0.1
 * [@chubbyts/chubbyts-http-types][2]: ^4.3.1
 * [@modelcontextprotocol/server][4]: ^2.4.0

## Installation

Through [NPM](https://www.npmjs.com) as [@chubbyts/chubbyts-http-mcp][1].

```sh
npm i @chubbyts/chubbyts-http-mcp@^1.0.0 @modelcontextprotocol/server@^2.4.0
```

The examples below use [@chubbyts/chubbyts-http][6] as implementation of the types and [zod][16] for the tool
schemas, install them as well (or use the implementation of your choice):

```sh
npm i @chubbyts/chubbyts-http@^3.2.1 @chubbyts/chubbyts-http-fetch@^1.0.1 zod@^4.0.0
```

The other sections need [@chubbyts/chubbyts-framework][12], [@chubbyts/chubbyts-framework-router-path-to-regexp][13],
[@chubbyts/chubbyts-http-oidc][7] and [@chubbyts/chubbyts-http-node][11].

## Usage

```ts
import * as z from 'zod';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { createResponseFactory } from '@chubbyts/chubbyts-http/message-factory';
import { createResponseHelpers, createUriHelpers } from '@chubbyts/chubbyts-http/message-helper';
import {
  createFetchResponseToResponseFactory,
  createRequestToFetchRequestFactory,
} from '@chubbyts/chubbyts-http-fetch/fetch';
import { createMcpRequestHandler } from '@chubbyts/chubbyts-http-mcp/handler';

const responseFactory = createResponseFactory();
const responseHelpers = createResponseHelpers();

// called per request: define the tools, resources and prompts once, they serve both protocol eras
const createMcpServer = (): McpServer => {
  const mcpServer = new McpServer({ name: 'petstore', version: '1.0.0' });

  mcpServer.registerTool(
    'add',
    { description: 'Adds two numbers', inputSchema: z.object({ a: z.number(), b: z.number() }) },
    async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] }),
  );

  return mcpServer;
};

// keep it: notify (list changed notifications) and close (graceful shutdown)
const mcpHttpHandler = createMcpHandler(createMcpServer, {
  // legacy: 'stateless', responseMode: 'auto', maxRequestBodySize: 4 * 1024 * 1024, onerror, ...
});

const mcpRequestHandler = createMcpRequestHandler(
  createRequestToFetchRequestFactory(createUriHelpers()),
  createFetchResponseToResponseFactory(responseFactory, responseHelpers),
  mcpHttpHandler,
  // optional, resolves the AuthInfo passed to the server factory and handlers, e.g. createOidcAuthInfoResolver()
  // (request) => ({ token: ..., clientId: ..., scopes: [...] }),
);
```

The uri of the server request has to be absolute (with scheme and host), like the ones created by
[@chubbyts/chubbyts-http-node][11]. The `signal` of the server request gets passed on: a client disconnecting aborts
the exchange (e.g. an open SSE stream).

### With a router

Register the handler for `POST` (the messages), `GET` and `DELETE` (the session operations of `2025` clients, which
the stateless SDK answers with a `405` in the format the clients expect).

With [@chubbyts/chubbyts-framework][12] and [@chubbyts/chubbyts-framework-router-path-to-regexp][13]:

```ts
import { createPathToRegexpMatch as createMatch }
  from '@chubbyts/chubbyts-framework-router-path-to-regexp/path-to-regexp-router';
import { createApplicationBuilder } from '@chubbyts/chubbyts-framework/facade';
import { createBodyFactory } from '@chubbyts/chubbyts-http/message-factory';

const app = createApplicationBuilder({ createMatch, responseFactory, bodyFactory: createBodyFactory() }, [])
  .post('/mcp', 'mcp_post', mcpRequestHandler)
  .get('/mcp', 'mcp_get', mcpRequestHandler)
  .delete('/mcp', 'mcp_delete', mcpRequestHandler)
  .build();
```

### Authorization with chubbyts-http-oidc

The MCP server is an OAuth resource server: [@chubbyts/chubbyts-http-oidc][7] verifies the access token, this library
passes it on to the SDK and tells the client where to get one.

```ts
import { createBodyFactory } from '@chubbyts/chubbyts-http/message-factory';
import { createServerRequestHelpers } from '@chubbyts/chubbyts-http/message-helper';
import { createOidcConfigurationResolver } from '@chubbyts/chubbyts-http-oidc/discovery';
import { createOidcAuthenticationMiddleware } from '@chubbyts/chubbyts-http-oidc/middleware';
import { createBearerTokenExtractor, createJwtTokenVerifier } from '@chubbyts/chubbyts-http-oidc/token';
import { createOidcAuthInfoResolver } from '@chubbyts/chubbyts-http-mcp/auth-info';
import { createResourceMetadataChallengeMiddleware } from '@chubbyts/chubbyts-http-mcp/middleware';
import {
  createProtectedResourceMetadataHandler,
  getProtectedResourceMetadataPath,
  getProtectedResourceMetadataUrl,
} from '@chubbyts/chubbyts-http-mcp/resource-metadata';

const bodyFactory = createBodyFactory();
const serverRequestHelpers = createServerRequestHelpers();

const issuer = 'https://issuer.example.com';
// the canonical url of the mcp server: the audience of its tokens (RFC 8707)
const resource = 'https://mcp.example.com/mcp';
// https://mcp.example.com/.well-known/oauth-protected-resource/mcp
const resourceMetadataUrl = getProtectedResourceMetadataUrl(resource);

const oidcAuthenticationMiddleware = createOidcAuthenticationMiddleware(
  responseFactory,
  responseHelpers,
  serverRequestHelpers,
  createBearerTokenExtractor(serverRequestHelpers),
  createJwtTokenVerifier(createOidcConfigurationResolver(issuer), { audience: resource }),
  'mcp',
);

const mcpRequestHandler = createMcpRequestHandler(
  createRequestToFetchRequestFactory(createUriHelpers()),
  createFetchResponseToResponseFactory(responseFactory, responseHelpers),
  mcpHttpHandler,
  createOidcAuthInfoResolver({ resource, resourceMetadataUrl }),
);

// first the challenge middleware, then the authentication: it changes the 401 of the oidc middleware
const mcpMiddlewares = [
  createResourceMetadataChallengeMiddleware(responseHelpers, resourceMetadataUrl),
  oidcAuthenticationMiddleware,
];

const app = createApplicationBuilder({ createMatch, responseFactory, bodyFactory }, [])
  // public: the client reads it before it has a token
  .get(
    getProtectedResourceMetadataPath(resource), // /.well-known/oauth-protected-resource/mcp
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
```

A request without a token gets a `401` with
`WWW-Authenticate: Bearer realm="mcp", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"`,
the client fetches the metadata, discovers the authorization server through `authorization_servers` and comes back with
a token. Within the tools the verified token is available as `ctx.http.authInfo`:

```ts
mcpServer.registerTool('whoami', { description: 'The authenticated client' }, async (ctx) => {
  const authInfo = ctx.http?.authInfo; // undefined if unauthenticated
  const claims = authInfo?.extra?.['claims'] as { sub?: string } | undefined;

  return {
    content: [{ type: 'text', text: JSON.stringify({ clientId: authInfo?.clientId, scopes: authInfo?.scopes, sub: claims?.sub }) }],
  };
});
```

 * **Audience:** Pass the canonical url of the MCP server as `audience` of the token verifier: the MCP authorization
   spec requires to only accept tokens issued for it (RFC 8707), never passing a token on to other apis.
 * **AuthInfo:** `createOidcAuthInfoResolver` maps the `oidc` attribute: `token`, `clientId` (`client_id` claim of
   RFC 9068, `azp` claim of OpenID Connect, e.g. Keycloak, an empty string if neither), `scopes` (`scope` claim as space
   separated string, `scp` claim as array or string, e.g. Entra ID, Okta), `expiresAt` (`exp` claim), the given
   `resource` and `resourceMetadataUrl`, and all claims as `extra.claims`. Without the attribute the request is
   unauthenticated (`authInfo` is `undefined`). Any other source of `AuthInfo` (an api key middleware, ...) is a plain
   `(request) => AuthInfo | undefined`.
 * **Scopes:** The oidc middleware checks the signature, issuer, audience and expiry, not the scopes: check
   `ctx.http.authInfo.scopes` within the tools (or with the `scopeChallenge` of `registerTool`).
 * **Challenge:** The challenge middleware changes the `www-authenticate` header of `401` and `403` responses only,
   each value of the header has to be a single challenge (like the ones of chubbyts-http-oidc). A Bearer challenge
   with a `resource_metadata` parameter already is kept as is, other schemes too.
 * **Challenge parsing:** The parameters of a Bearer challenge get parsed as auth-params (RFC 9110 11.2), quoted
   values included: a `resource_metadata=` within e.g. `error_description="..."` is no parameter. A challenge whose
   parameters are no list of auth-params (e.g. a token68) is kept as is.
 * **Urls:** `resource`, `authorization_servers`, the resource metadata url of the challenge middleware and the
   `resource` / `resourceMetadataUrl` of `createOidcAuthInfoResolver` have to be absolute http(s) urls without
   credentials and fragment, written in their canonical form, exactly like they are used (the serialization of the
   url parser: lowercase scheme and host, punycode host, no default port, no dot segments, percent-encoded non-ascii
   characters, no whitespace, quotes, backslashes or control characters; `https://mcp.example.com` without the
   trailing slash is fine), an authorization server (issuer identifier, RFC 8414 2) without query as well: otherwise
   the factories (and `getProtectedResourceMetadataPath` / `getProtectedResourceMetadataUrl`) throw. Use the same
   value as `audience` of the token verifier.
 * **Metadata url:** The well-known suffix gets inserted between the host and the path (RFC 9728 3.1), a trailing
   slash of the path is kept (`/mcp/` → `/.well-known/oauth-protected-resource/mcp/`). The query of the resource is
   kept by `getProtectedResourceMetadataUrl` (`/mcp?tenant=acme` →
   `/.well-known/oauth-protected-resource/mcp?tenant=acme`), it is no part of the route path of
   `getProtectedResourceMetadataPath`.
 * **Metadata:** `authorization_servers` needs at least one entry. It is served with
   `cache-control: public, max-age=3600`.

### DNS rebinding protection

A MCP server running locally has to validate the `host` header, the `origin` header of browser requests is to be
validated in any case ([MCP transport spec][10]): the middlewares use `validateHostHeader` and `validateOriginHeader`
of the SDK (port-agnostic hostnames) and answer a rejected request with a `403` and a JSON-RPC error, like the
framework adapters of the SDK. A `host` header which is no plain authority (`host[:port]`: userinfo, path, query,
fragment, percent-encoding or multiple values) gets rejected before, the url parser of the SDK helper would accept
e.g. `evil.com@localhost` as `localhost`.

```ts
import { localhostAllowedHostnames, localhostAllowedOrigins } from '@modelcontextprotocol/server';
import {
  createHostHeaderValidationMiddleware,
  createOriginHeaderValidationMiddleware,
} from '@chubbyts/chubbyts-http-mcp/middleware';

const app = createApplicationBuilder({ createMatch, responseFactory, bodyFactory }, [
  // ['localhost', '127.0.0.1', '[::1]'] or the hostname(s) of your deployment
  createHostHeaderValidationMiddleware(
    responseFactory,
    responseHelpers,
    bodyFactory,
    serverRequestHelpers,
    localhostAllowedHostnames(),
  ),
  // requests without origin header (non browser clients) pass
  createOriginHeaderValidationMiddleware(
    responseFactory,
    responseHelpers,
    bodyFactory,
    serverRequestHelpers,
    localhostAllowedOrigins(),
  ),
])
  // ...
  .build();
```

### With node and cors

Combined with [@chubbyts/chubbyts-http-node][11]. Keep `requestBodyMaxBytes` of the node bridge at least as large as
`maxRequestBodySize` of the SDK (4 MiB by default), otherwise the bridge cuts off bigger messages first.

```ts
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { ServerRequest } from '@chubbyts/chubbyts-http-types/message';
import { createServerRequestFactory, createUriFactory } from '@chubbyts/chubbyts-http/message-factory';
import {
  createNodeRequestToServerRequestFactory,
  createResponseToNodeResponseEmitter,
} from '@chubbyts/chubbyts-http-node/node';

const nodeRequestToServerRequest = createNodeRequestToServerRequestFactory(
  createUriFactory(),
  createServerRequestFactory(),
  serverRequestHelpers,
  undefined,
  10_000, // request body timeout ms
  4 * 1024 * 1024, // request body max bytes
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

// never let the async listener reject: node does not handle the rejection, an unhandled rejection terminates the
// process, which a single malformed request (e.g. multiple authorization headers) would otherwise be enough for
const server = createServer(async (req, res) => {
  const request = toServerRequest(req, res);

  // the conversion rejects malformed requests (e.g. multiple authorization headers, an absolute-form request target)
  if (!request) {
    sendJsonRpcError(res, 400, -32600, 'Invalid Request');

    return;
  }

  try {
    responseToNodeResponse(await app(request), res);
  } catch (error) {
    console.error(error);
    sendJsonRpcError(res, 500, -32603, 'Internal error');
  }
}).listen(3000);

process.on('SIGTERM', async () => {
  await mcpHttpHandler.close(); // aborts open exchanges (e.g. subscriptions/listen streams)
  server.close();
});
```

For browser based clients (e.g. the [MCP Inspector][14]) add [@chubbyts/chubbyts-http-cors][15]: allow the
request headers `authorization`, `content-type` and the `mcp-*` headers the clients send (e.g. `mcp-protocol-version`),
expose the response header `www-authenticate`, and serve the protected resource metadata with cors as well.

## Security checklist

`createMcpRequestHandler` on its own does neither authenticate nor protect against DNS rebinding: those are
composable middlewares, a secure deployment needs all of them in the right order.

 * [ ] `createHostHeaderValidationMiddleware` (servers running locally) and `createOriginHeaderValidationMiddleware`
   (always) in front of everything else.
 * [ ] The protected resource metadata route public, the `/mcp` routes (`POST`, `GET`, `DELETE`) behind
   `createResourceMetadataChallengeMiddleware` followed by the oidc authentication middleware.
 * [ ] The token verifier with `audience` set to the canonical url of the MCP server (the `resource`).
 * [ ] Scopes checked within the tools (`ctx.http.authInfo.scopes`), the oidc middleware does not check them.
 * [ ] The node request listener never rejecting (see [With node and cors](#with-node-and-cors)): a malformed request
   must get a `400`, not terminate the process.
 * [ ] `requestBodyMaxBytes` of the node bridge, `maxRequestBodySize` of the SDK and the timeouts set.
 * [ ] Cors (browser clients only) restricted to the origins of the clients.

## Copyright

2026 Dominik Zogg

[1]: https://www.npmjs.com/package/@chubbyts/chubbyts-http-mcp
[2]: https://www.npmjs.com/package/@chubbyts/chubbyts-http-types
[3]: https://modelcontextprotocol.io
[4]: https://www.npmjs.com/package/@modelcontextprotocol/server
[5]: https://www.npmjs.com/package/@chubbyts/chubbyts-http-fetch
[6]: https://www.npmjs.com/package/@chubbyts/chubbyts-http
[7]: https://www.npmjs.com/package/@chubbyts/chubbyts-http-oidc
[8]: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization
[9]: https://www.rfc-editor.org/rfc/rfc9728
[10]: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports
[11]: https://www.npmjs.com/package/@chubbyts/chubbyts-http-node
[12]: https://www.npmjs.com/package/@chubbyts/chubbyts-framework
[13]: https://www.npmjs.com/package/@chubbyts/chubbyts-framework-router-path-to-regexp
[14]: https://github.com/modelcontextprotocol/inspector
[15]: https://www.npmjs.com/package/@chubbyts/chubbyts-http-cors
[16]: https://www.npmjs.com/package/zod
