import type { Handler } from '@chubbyts/chubbyts-http-types/handler';
import type { Response } from '@chubbyts/chubbyts-http-types/message';
import type { BodyFactory, ResponseFactory } from '@chubbyts/chubbyts-http-types/message-factory';
import type { ResponseHelpers } from '@chubbyts/chubbyts-http-types/message-helper';
import { parsePlainHttpUrl } from './url.js';

/**
 * The OAuth 2.0 Protected Resource Metadata (RFC 9728 2) of the MCP server, which the MCP authorization spec requires:
 * the client discovers the authorization server(s) through it.
 */
export type ProtectedResourceMetadata = {
  /** The canonical url of the MCP server (e.g. `https://mcp.example.com/mcp`), without credentials and fragment. */
  readonly resource: string;
  /**
   * The issuer(s) of the access tokens (e.g. the `issuer` of @chubbyts/chubbyts-http-oidc), without credentials,
   * query and fragment.
   */
  readonly authorization_servers: ReadonlyArray<string>;
  readonly jwks_uri?: string;
  readonly scopes_supported?: ReadonlyArray<string>;
  readonly bearer_methods_supported?: ReadonlyArray<string>;
  readonly resource_signing_alg_values_supported?: ReadonlyArray<string>;
  readonly resource_name?: string;
  readonly resource_documentation?: string;
  readonly resource_policy_uri?: string;
  readonly resource_tos_uri?: string;
  readonly tls_client_certificate_bound_access_tokens?: boolean;
  readonly authorization_details_types_supported?: ReadonlyArray<string>;
  readonly dpop_signing_alg_values_supported?: ReadonlyArray<string>;
  readonly dpop_bound_access_tokens_required?: boolean;
  /** Additional metadata parameters (RFC 9728 2: unknown ones are ignored by the clients). */
  readonly [key: string]: unknown;
};

const validateMetadata = (metadata: ProtectedResourceMetadata): void => {
  parsePlainHttpUrl(metadata.resource, 'resource');

  if (metadata.authorization_servers.length === 0) {
    throw new TypeError('Invalid authorization_servers: at least one authorization server is required');
  }

  // an issuer identifier has no query and no fragment (RFC 8414 2)
  for (const authorizationServer of metadata.authorization_servers) {
    parsePlainHttpUrl(authorizationServer, 'authorization server', true);
  }
};

const toMetadataPath = ({ pathname }: URL): string => {
  return `/.well-known/oauth-protected-resource${pathname === '/' ? '' : pathname}`;
};

/**
 * The path the protected resource metadata of a resource is served at (RFC 9728 3.1): the well-known suffix gets
 * inserted between the host and the path of the resource, e.g. `/.well-known/oauth-protected-resource/mcp` for
 * `https://mcp.example.com/mcp`. Only the slash of an empty path gets removed, any other path (a trailing slash
 * included) is kept as is. The query of the resource is no part of the path (it is part of the url, see
 * `getProtectedResourceMetadataUrl`). The resource has to be an absolute http(s) url in canonical form without
 * credentials and fragment, otherwise it throws.
 */
export const getProtectedResourceMetadataPath = (resource: string): string => {
  return toMetadataPath(parsePlainHttpUrl(resource, 'resource'));
};

/**
 * The url the protected resource metadata of a resource is served at (RFC 9728 3.1), e.g.
 * `https://mcp.example.com/.well-known/oauth-protected-resource/mcp` for `https://mcp.example.com/mcp`, the query of
 * the resource is kept (`https://mcp.example.com/.well-known/oauth-protected-resource/mcp?tenant=acme` for
 * `https://mcp.example.com/mcp?tenant=acme`): the value for `resource_metadata` within the `WWW-Authenticate`
 * challenge. The resource has to be an absolute http(s) url in canonical form without credentials and fragment,
 * otherwise it throws.
 */
export const getProtectedResourceMetadataUrl = (resource: string): string => {
  const url = parsePlainHttpUrl(resource, 'resource');

  return `${url.origin}${toMetadataPath(url)}${url.search}`;
};

/**
 * Serves the protected resource metadata as JSON. Register it with a `GET` route at the path of
 * `getProtectedResourceMetadataPath`. Invalid metadata (`resource` or an authorization server not being an absolute
 * http(s) url without credentials and fragment, an authorization server with query) throws at construction time.
 */
export const createProtectedResourceMetadataHandler = (
  responseFactory: ResponseFactory,
  responseHelpers: ResponseHelpers,
  bodyFactory: BodyFactory,
  metadata: ProtectedResourceMetadata,
): Handler => {
  validateMetadata(metadata);

  // serialized once: the metadata does not change between requests
  const content = JSON.stringify(metadata);

  return async (): Promise<Response> => {
    return responseHelpers.withBody(
      responseHelpers.withHeader(
        responseHelpers.withHeader(responseFactory(200), 'content-type', 'application/json'),
        'cache-control',
        'public, max-age=3600',
      ),
      bodyFactory(content),
    );
  };
};
