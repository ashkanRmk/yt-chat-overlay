# Read live chat the way YouTube's popup does

The live chat stream needs every message of a chat, given only its popup link. The server loads that popup page signed out and then polls the same internal endpoint the popup uses. This needs no API key, sign-in or quota, follows the chat within a few seconds, and returns messages in their original language.

The endpoint is undocumented, so YouTube can change it without notice. All knowledge of it stays in `YouTubeChatClient` and `YouTubeChatParser`, items the parser does not know are skipped, and the picker and overlay do not depend on it.

## Considered Options

- **YouTube Data API**: rejected because it needs a Google Cloud key, and its daily quota can run out during a long stream.
- **Send messages from the Chrome extension**: rejected because a chat popup must then stay open and visible for the whole stream, and it may be showing translated text.
- **Only custom CSS on YouTube's popup**: offered as an alternative (`public/assets/youtube-chat.css`), but CSS cannot stream words one by one, shape mixed-direction code terms, or slow down bursts, and it breaks when YouTube renames its elements.
