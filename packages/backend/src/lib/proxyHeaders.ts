const browserHeaders = [
  "accept",
  "accept-language",
  "content-type",
  "range",
  "if-range",
  "user-agent",
];

export function proxyHeaders(browser: Headers, encoded: string | null): Headers {
  // Same-origin requests also carry local credentials and reverse proxy headers.
  const headers = new Headers();
  for (const name of browserHeaders) {
    const value = browser.get(name);
    if (value !== null) headers.set(name, value);
  }

  // Fetch defaults string bodies to text/plain even when YouTube.js specified JSON.
  if (encoded) {
    const upstream = new Headers(JSON.parse(encoded));
    upstream.forEach((value, name) => headers.set(name, value));
  }
  return headers;
}
