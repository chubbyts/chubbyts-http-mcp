import type { AuthInfo, McpHttpHandler } from '@modelcontextprotocol/server';
import type { FetchResponseToResponse, RequestToFetchRequest } from '@chubbyts/chubbyts-http-fetch/fetch';
import type { Handler } from '@chubbyts/chubbyts-http-types/handler';
import type { Attributes, Response, ServerRequest } from '@chubbyts/chubbyts-http-types/message';

/**
 * Resolves the validated authentication information of a server request (e.g. out of the attributes set by an
 * authentication middleware), `undefined` for an unauthenticated one. It is passed to the server factory and the
 * request handlers (`ctx.http.authInfo`) of the MCP server as is.
 */
export type AuthInfoResolver<A extends Attributes = Attributes> = (request: ServerRequest<A>) => AuthInfo | undefined;

/**
 * The part of the handler created by `createMcpHandler` of `@modelcontextprotocol/server` this adapter uses: its web
 * standard face.
 */
export type McpFetchHandler = Pick<McpHttpHandler, 'fetch'>;

// on error the body (if any) gets cancelled, so no unread stream (and its connection) is left behind: best effort,
// the original error must not be masked (a locked body, being read, rejects the cancellation)
const cancelBodyOnError = async <T>(body: ReadableStream | null, callback: () => T | Promise<T>): Promise<T> => {
  try {
    return await callback();
  } catch (error) {
    body?.cancel().catch(() => undefined);
    throw error;
  }
};

/**
 * Serves a MCP server through the web standard handler of `@modelcontextprotocol/server` (`createMcpHandler`), the
 * server request and the response get converted by the given functions of @chubbyts/chubbyts-http-fetch.
 */
export const createMcpRequestHandler = <A extends Attributes = Attributes>(
  requestToFetchRequest: RequestToFetchRequest,
  fetchResponseToResponse: FetchResponseToResponse,
  mcpFetchHandler: McpFetchHandler,
  authInfoResolver?: AuthInfoResolver<A>,
): Handler<A> => {
  return async (request: ServerRequest<A>): Promise<Response> => {
    // resolved before the conversion: a throwing resolver must not leave a fetch request with an unread body behind
    const authInfo = authInfoResolver?.(request);

    const fetchRequest = requestToFetchRequest(request);

    const fetchResponse = await cancelBodyOnError(fetchRequest.body, () =>
      mcpFetchHandler.fetch(fetchRequest, authInfo ? { authInfo } : undefined),
    );

    return cancelBodyOnError(fetchResponse.body, () => fetchResponseToResponse(fetchResponse));
  };
};
