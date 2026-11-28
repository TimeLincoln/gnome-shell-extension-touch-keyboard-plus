# Touch Keyboard Plus

A GNOME Shell 51 extension that improves the built-in on-screen keyboard instead of replacing it, so language
switching, the emoji picker, word suggestions and the shell's own text fields keep working.

For now it changes only the **US English** layout. Other input sources, and US variants such as Dvorak, keep
GNOME's stock keyboard (they still get the long-press delay).

- **Long press for symbols and numbers.** Letter keys show a symbol in the corner, as on Gboard: q–p give 1–0, the
  middle row `@ # $ _ & - + ( )`, the bottom row `* " ' : ; ! ?`. Holding a key opens a row with its symbol first
  and then its accents, the first selected; sliding left or right selects another, and releasing types the
  selected one. The cells are GNOME's key size whatever the key width. The delay is configurable (50–1500 ms).
- **Gboard's tablet layout**, with Gboard's key widths: Tab and Backspace around the top letter row, Caps Lock and
  Enter (in the accent colour) around the middle one, Shift on both sides of the bottom one with `,` and `.` after `m`, and
  `?123 emoji space ← → hide` below. Caps Lock latches; tapping Shift twice also locks capitals.
- **Number pad** to the right of the letters, in landscape only (default) or also in portrait, with its own key
  width and gap.
- **Size**: the letter keys fill the width beside the number pad (default), or have a key width as a percentage of
  GNOME's, placed left, centre or right; height for landscape and portrait; space between keys.
- **Look**: filled keys, borders only, or labels only (no border or background), and an Android-style bubble showing the key being pressed.
- **One keyboard for every field.** GNOME switches to other layouts for number, phone, email, URL and terminal
  fields, and shows the emoji key only in some; here the same keys, emoji key included, serve every field, and
  moving between fields does not rebuild them.
- **When it shows**: in tablet mode (default), the keyboard opens whenever a text field gets focus, however it was
  tapped or reached; hiding it lasts until focus moves to another field. It can also show always, or behave like
  GNOME (only after touching the screen).

## Install

```bash
glib-compile-schemas schemas
ln -s "$PWD" ~/.local/share/gnome-shell/extensions/touch-keyboard-plus@timelincoln.github.io
```

Log out and back in (Wayland only picks up new extensions at login), then:

```bash
gnome-extensions enable touch-keyboard-plus@timelincoln.github.io
gnome-extensions prefs touch-keyboard-plus@timelincoln.github.io
```

## How it works

`extension.js` lists every hook at the top. In short: `Keyboard._updateLayout` is replaced to build the key pages
from GNOME's own layout JSON after rearranging it; `_relayout` sets the height; `_setActiveLevel` sets the letter key width and the keyboard's
position; the key pages use a small layout manager of their own so keys can have any fractional width;
`_shouldShowEmoji` works around GNOME 51 never showing the emoji key, and defers to GNOME once that is fixed; `Key._makeKey` adds the symbol label, the delay and the long-press behaviour; and the keyboard manager's
`_lastDeviceIsTouchscreen` and touch-mode check decide when the keyboard is available. The private classes are
taken from a live keyboard. Disabling the extension restores all of it.

It relies on GNOME Shell internals, so each GNOME release needs checking: `shell-version` lists only what has been
tested.

## Testing without touching your session

Run a headless shell with its own settings, data and runtime folders, and the extension linked into that data
folder:

```bash
T=$(mktemp -d /tmp/tkp.XXXX)  # short: a Wayland socket path must fit in 108 bytes
mkdir -p "$T/runtime" "$T/data/gnome-shell/extensions" && chmod 700 "$T/runtime"
ln -s "$PWD" "$T/data/gnome-shell/extensions/touch-keyboard-plus@timelincoln.github.io"
env -u WAYLAND_DISPLAY -u DISPLAY XDG_RUNTIME_DIR="$T/runtime" XDG_CONFIG_HOME="$T/config" \
    XDG_DATA_HOME="$T/data" XDG_CACHE_HOME="$T/cache" XDG_STATE_HOME="$T/state" dbus-run-session -- bash -c '
  gsettings set org.gnome.shell enabled-extensions "[\"touch-keyboard-plus@timelincoln.github.io\"]"
  gsettings set org.gnome.desktop.a11y.applications screen-keyboard-enabled true
  gnome-shell --headless --virtual-monitor 1920x1200 --wayland --no-x11'
```
