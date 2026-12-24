# Live Comment Overlay

A local tool that lets a streamer put one live chat message at a time on screen, over their video.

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

**Card**:
The on-screen presentation of the current **Comment** or **Manual message**.
_Avoid_: Popup, banner, toast

**Glyph**:
One of the code symbols (such as `{`, `}`, `=>`) that a **Card** is assembled from and breaks into. Glyphs are decoration and never part of the message text.
_Avoid_: Particle, icon, letter

**Compile**:
The entrance of a **Card**, in which **Glyphs** fly in and assemble into it.
_Avoid_: Intro, fade in

**Decompile**:
The exit of a **Card**, in which it breaks back into **Glyphs**.
_Avoid_: Outro, fade out

**Recompile**:
The replacement of one message by another while the **Card** stays up: the old text breaks into **Glyphs** that form the new text.
_Avoid_: Swap, transition, crossfade

**Idle**:
The state of an **Overlay** with no **Card**: nothing at all is visible.
_Avoid_: Empty state, standby
