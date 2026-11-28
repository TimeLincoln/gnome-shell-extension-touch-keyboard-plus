# Touch Keyboard Plus

A GNOME Shell 51 extension that improves the built-in on-screen keyboard instead of replacing it, so language
switching, the emoji picker, word suggestions and the shell's own text fields keep working.

For now it changes only the **US English** layout. Other input sources, and US variants such as Dvorak, keep
GNOME's stock keyboard (they still get the long-press delay).

- **Long press for symbols and numbers.** Letter keys show a symbol in the corner, as on Gboard: q–p give 1–0, the
  middle row `@ # $ _ & - + ( )`, the bottom row `* " ' : ; ! ?`. Holding a key types its symbol; keys with accents
  open their popup with the symbol first. The delay is configurable (50–1500 ms).
- **Android-style layout**: ten-key rows, shift and backspace beside the bottom letter row, and a
  `?123 , emoji space . enter` bottom row.
- **Number pad** to the right of the letters: off, in landscape only (default), or always.
- **Size**: height for landscape and portrait; key width for landscape and portrait, either filling the width (the
  default) or a percentage of GNOME's (100% is GNOME's own proportions); a maximum keyboard width, placed left, centre or right; number pad key width and gap; and
  the space between keys.
- **Emoji key**: GNOME 51 never shows it (it reads the field type from a property the keyboard never sets); it is
  shown again for ordinary text fields, as GNOME intends.
- **Showing on focus**: in tablet mode (default), the keyboard opens when a text field gets focus, however it was
  tapped or reached. Hiding it lasts until focus moves to another field. It can also be limited to touch only
  (GNOME's default) or be available always.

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
from GNOME's own layout JSON after rearranging it; `_relayout` sets the height; `_setActiveLevel` sets the key width and the keyboard's
maximum width and position; the key pages use a small layout manager of their own so keys can have any fractional width;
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
