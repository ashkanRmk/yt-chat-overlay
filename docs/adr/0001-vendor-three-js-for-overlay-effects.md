# Vendor three.js for overlay effects, and keep the card in HTML

The overlay's 3D braces, orbiting symbols and glyph effects use three.js, stored in the repo as a fixed copy and loaded directly by the overlay page. This is a deliberate exception to the zero-dependency client rule: it needs no package install or build step, works offline, and cannot change under a live stream. Everything else on the client stays dependency-free.

three.js draws only decoration. The card and its text remain ordinary HTML, so Persian shaping, mixed text direction and emoji keep working, text stays sharp, and messages still appear if WebGL is unavailable.

## Considered Options

- **Load from a CDN**: rejected because a network fault or upstream change could break the overlay mid-stream.
- **Install from npm with a bundler**: rejected because it adds a client build step for a single library.
- **Render the whole card in three.js**: rejected because it softens text and makes right-to-left text and emoji much harder.
