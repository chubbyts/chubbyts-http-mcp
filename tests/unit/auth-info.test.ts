import { describe, expect, test } from 'vitest';
import { createServerRequestFactory } from '@chubbyts/chubbyts-http/message-factory';
import { createServerRequestHelpers } from '@chubbyts/chubbyts-http/message-helper';
import type { ServerRequest } from '@chubbyts/chubbyts-http-types/message';
import type { OidcAttributes } from '../../src/auth-info.js';
import { createOidcAuthInfoResolver } from '../../src/auth-info.js';

const serverRequestFactory = createServerRequestFactory();
const serverRequestHelpers = createServerRequestHelpers();

const createRequest = (claims: Record<string, unknown>): ServerRequest<OidcAttributes> =>
  serverRequestHelpers.withAttribute(serverRequestFactory('POST', 'https://mcp.example.com/mcp'), 'oidc', {
    token: 'token',
    claims,
  });

describe('createOidcAuthInfoResolver', () => {
  test('without oidc attribute', () => {
    expect(createOidcAuthInfoResolver()(serverRequestFactory('POST', 'https://mcp.example.com/mcp'))).toBeUndefined();
  });

  test('with minimal claims', () => {
    const claims = { sub: 'user' };

    expect(createOidcAuthInfoResolver()(createRequest(claims))).toStrictEqual({
      token: 'token',
      clientId: '',
      scopes: [],
      extra: { claims },
    });
  });

  test('with client_id, scope and exp claims, resource and resource metadata url', () => {
    const claims = { sub: 'user', client_id: 'client', azp: 'other', scope: ' mcp:tools  openid ', exp: 1_700_000_000 };

    const authInfo = createOidcAuthInfoResolver({
      resource: 'https://mcp.example.com/mcp',
      resourceMetadataUrl: 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp',
    })(createRequest(claims));

    expect(authInfo).toStrictEqual({
      token: 'token',
      clientId: 'client',
      scopes: ['mcp:tools', 'openid'],
      expiresAt: 1_700_000_000,
      resource: new URL('https://mcp.example.com/mcp'),
      resourceMetadataUrl: 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp',
      extra: { claims },
    });
  });

  test('resource gets copied per request', () => {
    const resource = new URL('https://mcp.example.com/mcp');
    const resolver = createOidcAuthInfoResolver({ resource });

    const first = resolver(createRequest({}));
    const second = resolver(createRequest({}));

    expect(first?.resource).toStrictEqual(resource);
    expect(first?.resource).not.toBe(resource);
    expect(first?.resource).not.toBe(second?.resource);
  });

  test.each([
    'not a url',
    'urn:mcp',
    'https://mcp.example.com/mcp#x',
    'https://user:secret@mcp.example.com/mcp',
    ' https://mcp.example.com/mcp',
    'https://mcp.example.com/é',
    'HTTPS://MCP.EXAMPLE.COM/mcp',
    'https://mcp.example.com/a/../mcp',
    new URL('https://user:secret@mcp.example.com/mcp'),
    new URL('https://mcp.example.com/mcp#x'),
  ])('invalid resource %s throws at construction time', (resource) => {
    expect(() => createOidcAuthInfoResolver({ resource })).toThrow(
      new TypeError(
        `Invalid resource "${String(resource)}": an absolute http(s) url in canonical form without credentials and fragment is required`,
      ),
    );
  });

  test.each([
    'not a url',
    'javascript:alert(1)',
    'https://mcp.example.com/.well-known/oauth-protected-resource/mcp#x',
    'https://user:secret@mcp.example.com/.well-known/oauth-protected-resource/mcp',
    'https://mcp.example.com/.well-known/oauth-protected-resource/mcp ',
    'https://mcp.example.com/.well-known/oauth-protected-resource/"mcp',
    'https://mcp.example.com/.well-known/oauth-protected-resource/Ā',
    'https://MCP.example.com/.well-known/oauth-protected-resource/mcp',
  ])('invalid resource metadata url %s throws at construction time', (resourceMetadataUrl) => {
    expect(() => createOidcAuthInfoResolver({ resourceMetadataUrl })).toThrow(
      new TypeError(
        `Invalid resource metadata url "${resourceMetadataUrl}": an absolute http(s) url in canonical form without credentials and fragment is required`,
      ),
    );
  });

  test('with azp claim (e.g. keycloak)', () => {
    expect(createOidcAuthInfoResolver()(createRequest({ client_id: '', azp: 'client' }))?.clientId).toBe('client');
  });

  test.each([
    { name: 'non string client_id and azp', claims: { client_id: 1, azp: ['client'] }, clientId: '' },
    { name: 'empty azp', claims: { azp: '' }, clientId: '' },
  ])('clientId: $name', ({ claims, clientId }) => {
    expect(createOidcAuthInfoResolver()(createRequest(claims))?.clientId).toBe(clientId);
  });

  test.each([
    { name: 'scp as array', claims: { scp: ['mcp:tools', '', 1, 'openid'] }, scopes: ['mcp:tools', 'openid'] },
    { name: 'scp as string', claims: { scp: 'mcp:tools openid' }, scopes: ['mcp:tools', 'openid'] },
    { name: 'scope wins over scp', claims: { scope: 'mcp:tools', scp: ['openid'] }, scopes: ['mcp:tools'] },
    { name: 'non string scope', claims: { scope: 1 }, scopes: [] },
    { name: 'empty scope', claims: { scope: '' }, scopes: [] },
  ])('scopes: $name', ({ claims, scopes }) => {
    expect(createOidcAuthInfoResolver()(createRequest(claims))?.scopes).toStrictEqual(scopes);
  });

  test.each([
    { name: 'string exp', claims: { exp: '1700000000' } },
    { name: 'infinite exp', claims: { exp: Infinity } },
    { name: 'NaN exp', claims: { exp: NaN } },
  ])('expiresAt: $name', ({ claims }) => {
    expect(createOidcAuthInfoResolver()(createRequest(claims))).not.toHaveProperty('expiresAt');
  });
});
