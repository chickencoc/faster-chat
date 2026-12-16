/**
 * Security headers middleware — applied to all responses
 */
export function securityHeaders() {
  return async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-XSS-Protection", "0");
    c.header("Referrer-Policy", "strict-origin-when-cross-origin");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (process.env.NODE_ENV === "production") {
      c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    const hosted = c.get("hostedSite");
    if (hosted || c.get("htmlPreview")) {
      c.header("X-Frame-Options", hosted ? "DENY" : "SAMEORIGIN");
      if (hosted) {
        c.header("Cross-Origin-Opener-Policy", "same-origin");
      }
      c.header("Referrer-Policy", "no-referrer");
      c.header("Cache-Control", "no-store");
      c.header(
        "Content-Security-Policy",
        `sandbox allow-scripts; frame-ancestors ${hosted ? "'none'" : "'self'"}; default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; base-uri 'none'; form-action 'none'`
      );
      return;
    }
    c.header("X-Frame-Options", "DENY");
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'"
    );
  };
}
