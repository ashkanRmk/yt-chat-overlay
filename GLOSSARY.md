# Live Comment Overlay

A local tool that lets a streamer put live chat on screen, over their video: one chosen message at a time, or the whole chat as it happens.

## Language

**Comment**:
A viewer's chat message, with its author's name and avatar, picked by the streamer to be shown.
_Avoid_: Chat, post

**Manual message**:
A message typed by the streamer. It has no author or avatar.
_Avoid_: Announcement, manual comment

**Overlay**:
The transparent layer placed over the stream video, holding at most one **Card**.
_Avoid_: Widget, screen

**Chat stream**:
A separate transparent layer that shows every message of a live chat as it arrives, drawn as a git history. Nobody picks its messages.
_Avoid_: Chat box, chat overlay, feed

**Commit**:
One chat message in the **Chat stream**, branching off the **Rail**.
_Avoid_: Row, bubble, card

**Rail**:
The glowing line that all **Commits** branch from.
_Avoid_: Timeline, main branch

**Card**:
The on-screen presentation of the current **Comment** or **Manual message**, styled as a code editor window.
_Avoid_: Popup, banner, toast

**Glyph**:
One of the small code symbols (such as `;`, `=>`, `&&`) that fly between the **Braces** and the message. Glyphs are decoration and never part of the message text.
_Avoid_: Particle, icon, letter

**Braces**:
The pair of large `{ }` that hold a **Card** between them, opening to reveal it and shutting to hide it.
_Avoid_: Brackets, frame, border

**Compile**:
The entrance of a **Card**: **Glyphs** gather into shut **Braces**, which open while the message is typed out.
_Avoid_: Intro, fade in

**Decompile**:
The exit of a **Card**: the **Braces** shut on it and burst into **Glyphs**.
_Avoid_: Outro, fade out

**Recompile**:
The replacement of one **Card** by another: the **Braces** shut on the old message and reopen on the new one.
_Avoid_: Swap, transition, crossfade

**Idle**:
The state of an **Overlay** with no **Card**: nothing at all is visible.
_Avoid_: Empty state, standby
