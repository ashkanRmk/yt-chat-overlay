const assert = require("node:assert/strict");
const { test } = require("node:test");

const {
  initialsFor,
  keepCodeSymbolsAttached,
  largeAvatarUrl,
  showAuthorName,
} = require("../public/assets/overlay-text");

const LRM = "\u200e";

test("ties code symbols to their word, and leaves ordinary words alone", () => {
  assert.equal(keepCodeSymbolsAttached(".NET"), `${LRM}.NET`);
  assert.equal(keepCodeSymbolsAttached("C#"), `C#${LRM}`);
  assert.equal(keepCodeSymbolsAttached("C++،"), `C++${LRM}،`);
  assert.equal(keepCodeSymbolsAttached("سلام."), "سلام.");
  assert.equal(keepCodeSymbolsAttached("done."), "done.");
});

test("shows Latin handles left-to-right and moves the @ of Persian ones", () => {
  const element = {};
  showAuthorName(element, " @HappyDeveloper ");
  assert.deepEqual(element, { dir: "ltr", textContent: "@HappyDeveloper" });
  showAuthorName(element, "@سارا");
  assert.deepEqual(element, { dir: "rtl", textContent: "سارا@" });
});

test("requests a larger avatar only from YouTube's image hosts", () => {
  assert.equal(
    largeAvatarUrl("https://yt4.ggpht.com/abc=s32-c-k-c0x00ffffff-no-rj"),
    "https://yt4.ggpht.com/abc=s240-c-k-c0x00ffffff-no-rj",
  );
  assert.equal(largeAvatarUrl("https://example.com/a=s32-c"), "https://example.com/a=s32-c");
});

test("builds initials without the @", () => {
  assert.equal(initialsFor("@sara"), "SA");
  assert.equal(initialsFor(""), "?");
});
