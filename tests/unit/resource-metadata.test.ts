import { describe, expect, test } from 'vitest';
import {
  createBodyFactory,
  createResponseFactory,
  createServerRequestFactory,
} from '@chubbyts/chubbyts-http/message-factory';
import { createResponseHelpers } from '@chubbyts/chubbyts-http/message-helper';
import type { ProtectedResourceMetadata } from '../../src/resource-metadata.js';
import { bodyToString } from '../helper.js';
import {
  createProtectedResourceMetadataHandler,
  getProtectedResourceMetadataPath,
  getProtectedResourceMetadataUrl,
} from '../../src/resource-metadata.js';

const bodyFactory = createBodyFactory();
const responseFactory = createResponseFactory();
const responseHelpers = createResponseHelpers();
const serverRequestFactory = createServerRequestFactory();

const invalidResources = [
  { name: 'a relative resource', resource: '/mcp' },
  { name: 'a non http resource', resource: 'urn:mcp' },
  { name: 'a javascript resource', resource: 'javascript:alert(1)' },
  { name: 'a resource with fragment', resource: 'https://mcp.example.com/mcp#x' },
  { name: 'a resource with empty fragment', resource: 'https://mcp.example.com/mcp#' },
  { name: 'a resource with username', resource: 'https://user@mcp.example.com/mcp' },
  { name: 'a resource with password', resource: 'https://:secret@mcp.example.com/mcp' },
  { name: 'a resource with credentials', resource: 'https://user:secret@mcp.example.com/mcp' },
  { name: 'a resource with leading whitespace', resource: ' https://mcp.example.com/mcp' },
  { name: 'a resource with trailing whitespace', resource: 'https://mcp.example.com/mcp\n' },
  { name: 'a resource with non-ascii path', resource: 'https://mcp.example.com/é' },
  { name: 'a resource with non-ascii query', resource: 'https://mcp.example.com/mcp?tenant=é' },
  { name: 'a resource with non-ascii host', resource: 'https://bücher.example/mcp' },
  { name: 'a resource with uppercase scheme', resource: 'HTTPS://mcp.example.com/mcp' },
  { name: 'a resource with uppercase host', resource: 'https://MCP.example.com/mcp' },
  { name: 'a resource with dot segments', resource: 'https://mcp.example.com/a/../mcp' },
  { name: 'a resource with default port', resource: 'https://mcp.example.com:443/mcp' },
  { name: 'a resource with empty path and default port', resource: 'https://mcp.example.com:443' },
];

describe('getProtectedResourceMetadataPath', () => {
  test.each([
    { resource: 'https://mcp.example.com', path: '/.well-known/oauth-protected-resource' },
    { resource: 'https://mcp.example.com/', path: '/.well-known/oauth-protected-resource' },
    { resource: 'https://mcp.example.com/mcp', path: '/.well-known/oauth-protected-resource/mcp' },
    { resource: 'https://mcp.example.com/mcp/', path: '/.well-known/oauth-protected-resource/mcp/' },
    { resource: 'https://mcp.example.com/a/b//', path: '/.well-known/oauth-protected-resource/a/b//' },
    { resource: 'https://mcp.example.com/mcp?x=1', path: '/.well-known/oauth-protected-resource/mcp' },
    { resource: 'https://mcp.example.com/?x=1', path: '/.well-known/oauth-protected-resource' },
    { resource: 'https://mcp.example.com/%C3%A9', path: '/.well-known/oauth-protected-resource/%C3%A9' },
  ])('$resource', ({ resource, path }) => {
    expect(getProtectedResourceMetadataPath(resource)).toBe(path);
  });

  test.each(invalidResources)('throws for $name', ({ resource }) => {
    expect(() => getProtectedResourceMetadataPath(resource)).toThrow(
      new TypeError(
        `Invalid resource "${resource}": an absolute http(s) url in canonical form without credentials and fragment is required`,
      ),
    );
  });
});

describe('getProtectedResourceMetadataUrl', () => {
  // RFC 9728 3.1 (and its examples in 3.1 and 5.2)
  test.each([
    { resource: 'https://mcp.example.com', url: 'https://mcp.example.com/.well-known/oauth-protected-resource' },
    { resource: 'https://mcp.example.com/', url: 'https://mcp.example.com/.well-known/oauth-protected-resource' },
    {
      resource: 'https://resource.example.com/resource1',
      url: 'https://resource.example.com/.well-known/oauth-protected-resource/resource1',
    },
    {
      resource: 'http://127.0.0.1:3000/mcp',
      url: 'http://127.0.0.1:3000/.well-known/oauth-protected-resource/mcp',
    },
    {
      resource: 'https://mcp.example.com/mcp/',
      url: 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp/',
    },
    {
      resource: 'https://mcp.example.com/mcp?tenant=acme',
      url: 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp?tenant=acme',
    },
    {
      resource: 'https://mcp.example.com/?tenant=acme',
      url: 'https://mcp.example.com/.well-known/oauth-protected-resource?tenant=acme',
    },
    {
      resource: 'https://mcp.example.com?tenant=acme',
      url: 'https://mcp.example.com/.well-known/oauth-protected-resource?tenant=acme',
    },
  ])('$resource', ({ resource, url }) => {
    expect(getProtectedResourceMetadataUrl(resource)).toBe(url);
  });

  test.each(invalidResources)('throws for $name', ({ resource }) => {
    expect(() => getProtectedResourceMetadataUrl(resource)).toThrow(
      new TypeError(
        `Invalid resource "${resource}": an absolute http(s) url in canonical form without credentials and fragment is required`,
      ),
    );
  });
});

describe('createProtectedResourceMetadataHandler', () => {
  test('serves the metadata as json', async () => {
    const metadata: ProtectedResourceMetadata = {
      resource: 'https://mcp.example.com/mcp',
      authorization_servers: ['https://issuer.example.com'],
      scopes_supported: ['mcp:tools'],
      bearer_methods_supported: ['header'],
      custom: { key: 'value' },
    };

    const handler = createProtectedResourceMetadataHandler(responseFactory, responseHelpers, bodyFactory, metadata);

    const response = await handler(
      serverRequestFactory('GET', 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp'),
    );

    expect(response.status).toBe(200);
    expect(responseHelpers.getHeaderLine(response, 'content-type')).toBe('application/json');
    expect(responseHelpers.getHeaderLine(response, 'cache-control')).toBe('public, max-age=3600');
    expect(JSON.parse(await bodyToString(response.body))).toStrictEqual(metadata);

    // a new body per request: a body can only be read once
    const secondResponse = await handler(
      serverRequestFactory('GET', 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp'),
    );

    expect(JSON.parse(await bodyToString(secondResponse.body))).toStrictEqual(metadata);
  });

  test.each(invalidResources)('throws for $name', ({ resource }) => {
    expect(() =>
      createProtectedResourceMetadataHandler(responseFactory, responseHelpers, bodyFactory, {
        resource,
        authorization_servers: ['https://issuer.example.com'],
      }),
    ).toThrow(
      new TypeError(
        `Invalid resource "${resource}": an absolute http(s) url in canonical form without credentials and fragment is required`,
      ),
    );
  });

  test('throws for no authorization server', () => {
    expect(() =>
      createProtectedResourceMetadataHandler(responseFactory, responseHelpers, bodyFactory, {
        resource: 'https://mcp.example.com/mcp',
        authorization_servers: [],
      }),
    ).toThrow(new TypeError('Invalid authorization_servers: at least one authorization server is required'));
  });

  test.each([
    { name: 'a relative authorization server', authorizationServer: 'issuer' },
    { name: 'a non http authorization server', authorizationServer: 'javascript:alert(1)' },
    { name: 'an authorization server with query', authorizationServer: 'https://issuer.example.com/?tenant=1' },
    { name: 'an authorization server with empty query', authorizationServer: 'https://issuer.example.com/?' },
    { name: 'an authorization server with fragment', authorizationServer: 'https://issuer.example.com/#x' },
    { name: 'an authorization server with credentials', authorizationServer: 'https://user:secret@issuer.example.com' },
    { name: 'an authorization server with whitespace', authorizationServer: 'https://issuer.example.com ' },
  ])('throws for $name', ({ authorizationServer }) => {
    expect(() =>
      createProtectedResourceMetadataHandler(responseFactory, responseHelpers, bodyFactory, {
        resource: 'https://mcp.example.com/mcp',
        authorization_servers: ['https://ok.example.com', authorizationServer],
      }),
    ).toThrow(
      new TypeError(
        `Invalid authorization server "${authorizationServer}": an absolute http(s) url in canonical form without credentials, query and fragment is required`,
      ),
    );
  });

  test('accepts a resource with query', () => {
    expect(() =>
      createProtectedResourceMetadataHandler(responseFactory, responseHelpers, bodyFactory, {
        resource: 'https://mcp.example.com/mcp?tenant=1',
        authorization_servers: ['https://issuer.example.com/realms/test'],
      }),
    ).not.toThrow();
  });

  test('accepts a plain http resource and authorization server (local development)', () => {
    expect(() =>
      createProtectedResourceMetadataHandler(responseFactory, responseHelpers, bodyFactory, {
        resource: 'http://127.0.0.1:3000/mcp',
        authorization_servers: ['http://localhost:8080/realms/test'],
      }),
    ).not.toThrow();
  });
});
