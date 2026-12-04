// Shape and size only. Authenticity and claims are verified exclusively on the server.
export const MAX_INTERACTION_TOKEN_LENGTH = 512;
export const MAX_FEEDBACK_BODY_BYTES = 640;

export function isInteractionTokenShape(token) {
  return (
    typeof token === "string" &&
    token.length <= MAX_INTERACTION_TOKEN_LENGTH &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}(?![\s\S])/.test(token)
  );
}
