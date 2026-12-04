// Only portfolio-relative or credential-free HTTPS links are rendered.
export function safeGuideSourceUrl(value) {
  if (typeof value !== "string" || /[\u0000-\u0020\u007f\\]/.test(value))
    return null;
  if (/^\/(?!\/)[a-zA-Z0-9/_#.-]*$/.test(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
