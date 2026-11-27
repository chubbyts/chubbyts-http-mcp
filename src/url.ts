// whitespace, quotes, backslashes and control characters: not allowed within a quoted-string header parameter (a
// backslash within the query is the only one of them the url parser keeps as is, the others are covered by the
// canonical form check as well)
// oxlint-disable-next-line no-control-regex
const unsafeCharacterPattern = /[\s"\\\u0000-\u001f\u007f]/;

// the serialization of the url parser, the slash of an empty path may be omitted (`https://example.com`): a value
// without path equals the origin and the query
const isCanonical = (url: URL, value: string): boolean => {
  return url.href === value || `${url.origin}${url.search}` === value;
};

const isHttp = (url: URL): boolean => url.protocol === 'http:' || url.protocol === 'https:';

/**
 * Parses an absolute http(s) url without credentials and without fragment, written in its canonical form (the
 * serialization of the url parser: lowercase scheme and host, punycode host, no default port, no dot segments,
 * percent-encoded non-ascii characters), so the validated value is the one used, throws a `TypeError` otherwise.
 * Meant for urls given as configuration, which get published (metadata, `www-authenticate` header) as they are: the
 * value is ascii only. With `withoutQuery` a query (even an empty one) is rejected as well.
 *
 * @internal
 */
export const parsePlainHttpUrl = (value: string, name: string, withoutQuery = false): URL => {
  // URL.parse needs node 22.1
  const url =
    !unsafeCharacterPattern.test(value) && !value.includes('#') && URL.canParse(value) ? new URL(value) : undefined;

  if (
    !url ||
    !isHttp(url) ||
    url.username !== '' ||
    url.password !== '' ||
    !isCanonical(url, value) ||
    (withoutQuery && value.includes('?'))
  ) {
    throw new TypeError(
      `Invalid ${name} "${value}": an absolute http(s) url in canonical form without credentials${withoutQuery ? ', query' : ''} and fragment is required`,
    );
  }

  return url;
};
