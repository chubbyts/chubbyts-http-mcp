import type { AuthInfo } from '@modelcontextprotocol/server';
import type { ServerRequest } from '@chubbyts/chubbyts-http-types/message';
import type { AuthInfoResolver } from './handler.js';
import { parsePlainHttpUrl } from './url.js';

/**
 * The `oidc` attribute set by the authentication middleware of @chubbyts/chubbyts-http-oidc (`OidcAttributes`),
 * described by its shape: the verified bearer token and its claims.
 */
export type OidcAttributes = {
  readonly oidc: {
    readonly token: string;
    readonly claims: Readonly<Record<string, unknown>>;
  };
};

export type OidcAuthInfoResolverOptions = {
  /**
   * The canonical url of the MCP server (RFC 8707 resource indicator, e.g. `https://mcp.example.com/mcp`), set as
   * `resource`, without credentials and fragment. The audience of the token gets verified by the oidc middleware (its
   * `audience` option), not here.
   */
  readonly resource?: string | URL;
  /**
   * The url of the protected resource metadata document (RFC 9728, e.g. the one of `getProtectedResourceMetadataUrl`),
   * without credentials and fragment, set as `resourceMetadataUrl`.
   */
  readonly resourceMetadataUrl?: string;
};

const nonEmptyString = (value: unknown): string | undefined => {
  return typeof value === 'string' && value !== '' ? value : undefined;
};

// "client_id" (RFC 9068, RFC 8693), "azp" (OpenID Connect, e.g. Keycloak)
const resolveClientId = (claims: Readonly<Record<string, unknown>>): string => {
  return nonEmptyString(claims['client_id']) ?? nonEmptyString(claims['azp']) ?? '';
};

// "scope" as space separated string (RFC 9068, RFC 8693), "scp" as array or space separated string (e.g. Entra ID, Okta)
const resolveScopes = (claims: Readonly<Record<string, unknown>>): Array<string> => {
  const scope = claims['scope'] ?? claims['scp'];

  if (typeof scope === 'string') {
    return scope.split(' ').filter((value) => value !== '');
  }

  if (Array.isArray(scope)) {
    return scope.filter((value): value is string => typeof value === 'string' && value !== '');
  }

  return [];
};

const resolveExpiresAt = (claims: Readonly<Record<string, unknown>>): number | undefined => {
  const exp = claims['exp'];

  // Number.isFinite is false for anything but a finite number
  return Number.isFinite(exp) ? (exp as number) : undefined;
};

/**
 * Turns the `oidc` attribute set by the authentication middleware of @chubbyts/chubbyts-http-oidc into the
 * `AuthInfo` of the MCP server: `token`, `clientId` (`client_id` or `azp` claim, an empty string if missing), `scopes`
 * (`scope` or `scp` claim), `expiresAt` (`exp` claim) and the claims as `extra.claims`. Without the attribute (the
 * request did not pass the middleware) the request is unauthenticated. An invalid `resource` or `resourceMetadataUrl`
 * throws at construction time.
 */
export const createOidcAuthInfoResolver = (
  options: OidcAuthInfoResolverOptions = {},
): AuthInfoResolver<Partial<OidcAttributes>> => {
  const { resourceMetadataUrl } = options;

  // validated at construction time: an invalid url would otherwise throw with every request
  const resource = options.resource !== undefined ? parsePlainHttpUrl(String(options.resource), 'resource') : undefined;

  if (resourceMetadataUrl !== undefined) {
    parsePlainHttpUrl(resourceMetadataUrl, 'resource metadata url');
  }

  return (request: ServerRequest<Partial<OidcAttributes>>): AuthInfo | undefined => {
    const { oidc } = request.attributes;

    if (!oidc) {
      return undefined;
    }

    const { token, claims } = oidc;
    const expiresAt = resolveExpiresAt(claims);

    return {
      token,
      clientId: resolveClientId(claims),
      scopes: resolveScopes(claims),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      // a copy per request: the server may change it
      ...(resource ? { resource: new URL(resource) } : {}),
      ...(resourceMetadataUrl !== undefined ? { resourceMetadataUrl } : {}),
      extra: { claims },
    };
  };
};
