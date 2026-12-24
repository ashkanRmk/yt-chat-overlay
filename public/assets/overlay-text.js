// Text and avatar helpers shared by the two OBS pages (overlay.js and chat.js).
// Also loaded by the Node tests, hence the dual-mode wrapper.
(function attachOverlayText(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  root.OverlayText = api;
})(typeof globalThis !== "undefined" ? globalThis : window, function createOverlayText() {
  // Inside Persian text, ".NET" and "C#" would otherwise render as "NET." and "#C":
  // a left-to-right mark ties the symbol to its word.
  function keepCodeSymbolsAttached(word) {
    return word
      .replace(/^(?=[.@#]+[A-Za-z])/, "\u200e")
      .replace(/([A-Za-z][#+]+)(?=\P{L}*$)/u, "$1\u200e");
  }

  function showAuthorName(element, name) {
    const value = String(name || "").trim();
    // Latin names stay left-to-right, so a long one is cut at its end.
    const latin = /^\P{L}*\p{Script=Latin}/u.test(value);
    element.dir = latin ? "ltr" : "rtl";
    element.textContent = latin ? value : displayAuthorName(value);
  }

  // In right-to-left text a trailing "@" is drawn on the left, next to the name's end.
  function displayAuthorName(value) {
    if (!value.startsWith("@") || value.length === 1) {
      return value;
    }

    const withoutAt = value.slice(1).trim();
    return `${withoutAt}@`;
  }

  function initialsFor(name) {
    const chars = Array.from(String(name || "?").trim()).filter((char) => char !== "@");
    return chars.slice(0, 2).join("").toUpperCase() || "?";
  }

  // Chat rows carry tiny avatars; YouTube serves the same image at any size.
  function largeAvatarUrl(url) {
    return /^https:\/\/[^/]+\.(ggpht|googleusercontent)\.com\//.test(url)
      ? url.replace(/=s\d+(?=-|$)/, "=s240")
      : url;
  }

  return { initialsFor, keepCodeSymbolsAttached, largeAvatarUrl, showAuthorName };
});
