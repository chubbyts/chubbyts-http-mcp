import { validateHostHeader, validateOriginHeader } from '@modelcontextprotocol/server';
import type { Handler } from '@chubbyts/chubbyts-http-types/handler';
import type { Response, ServerRequest } from '@chubbyts/chubbyts-http-types/message';
import type { BodyFactory, ResponseFactory } from '@chubbyts/chubbyts-http-types/message-factory';
import type { MessageHelpers, ResponseHelpers } from '@chubbyts/chubbyts-http-types/message-helper';
import type { Middleware } from '@chubbyts/chubbyts-http-types/middleware';
import { parsePlainHttpUrl } from './url.js';

// a single Bearer challenge (like the ones of @chubbyts/chubbyts-http-oidc): the scheme, optionally followed by its
// parameters, the scheme is case-insensitive (RFC 9110 11.1)
const bearerChallengePattern = /^bearer(?:\s|$)/i;
const bearerSchemeLength = 'bearer'.length;

// an auth-param (RFC 9110 11.2), `token BWS "=" BWS ( token / quoted-string )`, the first one preceded by the space
// after the scheme, the others by a comma (empty list elements are allowed, RFC 9110 5.6.1): matched one after the
// other from the start (sticky), the quoted-string as a whole, so a quoted value never gets mistaken for a parameter
const authParamPattern =
  /(?:^[ \t]|[ \t]*,)[ \t,]*([\w!#$%&'*+.^`|~-]+)[ \t]*=[ \t]*(?:[\w!#$%&'*+.^`|~-]+|"(?:[^"\\]|\\[\s\S])*")/gy;
const listSeparatorsPattern = /^[ \t,]*$/;

type AuthParams = { readonly names: ReadonlyArray<string>; readonly end: number };

// the (lowercase) names of the auth-params following the scheme and the index right after the last one, undefined if
// the parameters are no list of auth-params (e.g. a token68 or an unterminated quoted-string)
const parseAuthParams = (parameters: string): AuthParams | undefined => {
  const matches = [...parameters.matchAll(authParamPattern)];
  const lastMatch = matches.at(-1);
  const end = lastMatch ? lastMatch.index + lastMatch[0].length : 0;

  if (!listSeparatorsPattern.test(parameters.slice(end))) {
    return undefined;
  }

  return { names: matches.map((match) => (match[1] as string).toLowerCase()), end };
};

const withResourceMetadataParameter = (challenge: string, parameter: string): string => {
  if (!bearerChallengePattern.test(challenge)) {
    return challenge;
  }

  const authParams = parseAuthParams(challenge.slice(bearerSchemeLength));

  if (!authParams || authParams.names.includes('resource_metadata')) {
    return challenge;
  }

  // "Bearer" without parameters gets a space, "Bearer realm=..." a comma before the parameter, trailing separators
  // get dropped
  return authParams.names.length === 0
    ? `${challenge.slice(0, bearerSchemeLength)} ${parameter}`
    : `${challenge.slice(0, bearerSchemeLength + authParams.end)}, ${parameter}`;
};

/**
 * Adds the `resource_metadata` parameter (RFC 9728 5.1) to the Bearer challenges of the `www-authenticate` header of
 * `401` and `403` responses, which the MCP authorization spec requires so that the client finds the protected resource
 * metadata. Put it in front of the authentication middleware (e.g. the one of @chubbyts/chubbyts-http-oidc), each value
 * of the header has to be a single challenge, a challenge having the parameter already is kept as is, as well as one
 * which parameters are no list of auth-params (RFC 9110 11.2). The url has to be an absolute http(s) url without
 * credentials and fragment (e.g. the one of `getProtectedResourceMetadataUrl`), otherwise the factory throws.
 */
export const createResourceMetadataChallengeMiddleware = (
  responseHelpers: ResponseHelpers,
  resourceMetadataUrl: string,
): Middleware => {
  parsePlainHttpUrl(resourceMetadataUrl, 'resource metadata url');

  // validated: no quotes, backslashes or whitespace, it can be put into a quoted-string as is
  const parameter = `resource_metadata="${resourceMetadataUrl}"`;

  return async (request: ServerRequest, handler: Handler): Promise<Response> => {
    const response = await handler(request);

    if (response.status !== 401 && response.status !== 403) {
      return response;
    }

    const challenges = responseHelpers.getHeader(response, 'www-authenticate');
    const changedChallenges = challenges.map((challenge) => withResourceMetadataParameter(challenge, parameter));

    // no (bearer) challenge without the parameter: the response is kept as is
    if (changedChallenges.every((challenge, index) => challenge === challenges[index])) {
      return response;
    }

    return responseHelpers.withHeader(response, 'www-authenticate', changedChallenges);
  };
};

const createForbiddenResponseFactory = (
  responseFactory: ResponseFactory,
  responseHelpers: ResponseHelpers,
  bodyFactory: BodyFactory,
): ((message: string) => Response) => {
  // the json-rpc error the transports of @modelcontextprotocol/server answer a rejected request with
  return (message: string): Response =>
    responseHelpers.withBody(
      responseHelpers.withHeader(responseFactory(403), 'content-type', 'application/json'),
      bodyFactory(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null })),
    );
};

// an authority without userinfo (RFC 9110 7.2: `uri-host [ ":" port ]`), the host an ip-literal (without zone or
// IPvFuture) or a name out of unreserved characters (no percent-encoding, the url parser would decode it): anything
// else (userinfo, path, query, fragment, backslash, whitespace, multiple values joined with a comma) gets rejected
// before the hostname gets parsed out of it by the url parser (which would accept e.g. `evil.com@localhost`)
const hostHeaderPattern = /^(?:\[[\dA-Fa-f:.]+\]|[\w.~-]+)(?::\d*)?$/;

const getOptionalHeaderLine = (messageHelpers: MessageHelpers, request: ServerRequest, name: string) => {
  return messageHelpers.hasHeader(request, name) ? messageHelpers.getHeaderLine(request, name) : undefined;
};

/**
 * DNS rebinding protection (required by the MCP transport spec for servers running locally): the hostname of the
 * `host` header (port-agnostic) has to be one of the allowed hostnames (e.g. `localhostAllowedHostnames()` of
 * `@modelcontextprotocol/server`), otherwise the request gets answered with a `403`. A `host` header which is no plain
 * authority (`host[:port]`, e.g. with userinfo, path or query) gets answered with a `403` as well.
 */
export const createHostHeaderValidationMiddleware = (
  responseFactory: ResponseFactory,
  responseHelpers: ResponseHelpers,
  bodyFactory: BodyFactory,
  messageHelpers: MessageHelpers,
  allowedHostnames: ReadonlyArray<string>,
): Middleware => {
  const createForbiddenResponse = createForbiddenResponseFactory(responseFactory, responseHelpers, bodyFactory);
  const hostnames = [...allowedHostnames];

  return async (request: ServerRequest, handler: Handler): Promise<Response> => {
    const host = getOptionalHeaderLine(messageHelpers, request, 'host');

    // a missing (or empty) header is left to the sdk helper
    if (host && !hostHeaderPattern.test(host)) {
      return createForbiddenResponse(`Invalid Host header: ${host}`);
    }

    const result = validateHostHeader(host, hostnames);

    if (!result.ok) {
      return createForbiddenResponse(result.message);
    }

    return handler(request);
  };
};

/**
 * DNS rebinding and cross site request protection (required by the MCP transport spec): a request with an `origin`
 * header is only allowed if the hostname of the origin (port-agnostic) is one of the allowed hostnames (e.g.
 * `localhostAllowedOrigins()` of `@modelcontextprotocol/server`), otherwise it gets answered with a `403`. A request
 * without an `origin` header passes (non browser clients do not send one).
 */
export const createOriginHeaderValidationMiddleware = (
  responseFactory: ResponseFactory,
  responseHelpers: ResponseHelpers,
  bodyFactory: BodyFactory,
  messageHelpers: MessageHelpers,
  allowedOriginHostnames: ReadonlyArray<string>,
): Middleware => {
  const createForbiddenResponse = createForbiddenResponseFactory(responseFactory, responseHelpers, bodyFactory);
  const hostnames = [...allowedOriginHostnames];

  return async (request: ServerRequest, handler: Handler): Promise<Response> => {
    const result = validateOriginHeader(getOptionalHeaderLine(messageHelpers, request, 'origin'), hostnames);

    if (!result.ok) {
      return createForbiddenResponse(result.message);
    }

    return handler(request);
  };
};
