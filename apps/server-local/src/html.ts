/** The value `index.html` carries in `<meta name="caztor-token">` until the server substitutes the launch token. */
export const TOKEN_PLACEHOLDER = "__CAZTOR_TOKEN__";

const ATTRIBUTE_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  '"': "&quot;",
  "<": "&lt;",
  ">": "&gt;",
};

function escapeAttribute(value: string): string {
  return value.replace(/[&"<>]/g, (character) => ATTRIBUTE_ESCAPES[character] ?? character);
}

/** Puts the launch token into the page. The token is escaped for an attribute and inserted literally. */
export function injectToken(html: string, token: string): string {
  const safe = escapeAttribute(token);
  return html.replaceAll(TOKEN_PLACEHOLDER, () => safe);
}
