// Used by the popup and the service worker. Validate stored settings on
// every read, including values saved before HTTPS became mandatory.
function secureEndpoint(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return "";
    return (url.origin + url.pathname).replace(/\/+$/, "");
  } catch {
    return "";
  }
}

const endpointError = "Set an HTTPS ARTEX URL without credentials, query or fragment, and a token.";
