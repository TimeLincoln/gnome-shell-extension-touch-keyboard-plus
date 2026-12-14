# Touch Keyboard Plus

![Touch Keyboard Plus: Gboard's tablet layout with the extra keys (Esc, Ctrl, Super, Alt) and the number pad with its Num Lock switch, and the long-press symbol picker open on e](screenshot.png)

A GNOME Shell 51 extension that improves the built-in on-screen keyboard instead of replacing it, so language
switching, the emoji picker, word suggestions and the shell's own text fields keep working.

For now it changes only the **US English** layout. Other input sources, and US variants such as Dvorak, keep
GNOME's stock keyboard (they still get the long-press delay).

- **Long press for symbols and numbers.** Letter keys show a symbol in the corner, as on Gboard: q–p give 1–0, the
  middle row `@ # $ _ & - + ( )`, the bottom row `* " ' : ; ! ?`. Holding a key opens a row with its symbol first
  and then its accents, the first selected; sliding left or right selects another, and releasing types the
  selected one. The cells are GNOME's key size whatever the key width. The delay is configurable (50–1500 ms).
- **Gboard's tablet layout**, with Gboard's key widths: Tab and Backspace around the top letter row, Caps Lock
  and Enter (in the accent color) around the middle one, Shift on both sides of the bottom one with `,` and `.`
  after `m`, and `?123 emoji space ← → hide` below. Caps Lock latches, and tapping Shift twice also locks
  capitals; while they are locked, Shift and Caps Lock show in the accent color. `?123` opens Gboard's symbol pages
  (`=\<` for more), each with a hide key at the end of the bottom row. `1234` opens a number page: the digits as on
  a phone (1 2 3 at the top), and to their left the number pad's navigation keys (Home, Ins, PgUp, End, Del, PgDn,
  PrtSc, Fn and the arrows) and Gboard's symbols. The number pad and extra keys stay beside these pages, and beside the
  emoji panel.
- **Number pad**, in landscape only (default) or also in portrait, with its own key width and gap. A small Num Lock
  switch above it changes it to a PC keypad's navigation keys: Home, Ins, PgUp, End, Del, PgDn, Print Screen, the
  arrows, and Fn, where you slide to F1–F12 and lift to press it.
- **Extra keys** (on by default): a column of Esc, Ctrl, Super and Alt that work like a hardware keyboard's, down while
  touched and up when lifted. Hold Ctrl and tap C for Ctrl+C (any key works with them, arrows included); Super
  tapped alone opens the overview. Holding Ctrl, Alt or Super for the long-press delay without using another key
  locks it (in the accent color), so a mouse can click the rest of a combination: the next key releases it, as
  GNOME's Sticky Keys do, or clicking it again (lock Ctrl, then Alt, then click T for Ctrl+Alt+T). Shown in
  landscape and portrait (default) or in landscape only, with their own key width and gap.
- **HTPC mode** (optional, for a TV and a mouse): turns on GNOME's Screen Keyboard accessibility setting, so the
  keyboard is available without a touchscreen and opens when a text field is clicked, and turns it back off when
  HTPC mode is turned off. A button in the top panel opens or closes the keyboard; it stays open until hidden (the
  hide key or the panel button), however the focus moves; the key under the pointer is outlined in the accent
  color; holding Shift locks capitals.
- **Keyboard stays in the overview**: when the overview opens while the keyboard is shown (Super on the extra keys,
  or any other way), the keyboard stays open; typing starts the overview's search. The hide key still hides it.
- **Arrangement**: the order of the letters, the number pad and the extra keys, left to right (by default: extra
  keys, letters, number pad), set with up and down buttons in the preferences.
- **Size**: the letter keys have a key width as a percentage of GNOME's (default: GNOME's width), or fill the width
  beside the other blocks; height for landscape and portrait; space between keys. Not filling the width, the
  keyboard is placed with even spacing (default: the width left over is split so the screen's edges and the gaps
  between the letters, number pad and extra keys all look the same, on any screen and in either orientation), or
  centered, left or right with the gaps set in the preferences.
- **Look**: filled keys, borders only, or labels only (no border or background), and an Android-style bubble
  showing the key being pressed.
- **Emoji search**, as on Gboard. While searching, the letter keys type into the query (Ctrl+V pastes into it),
  results update as you type (by name, and by keyword from IBus's emoji dictionary when installed: "happy" finds
  😀), tapping one inserts it, Enter inserts the first, and ← returns to the emoji panel. The search row is taller
  than the suggestion strip, with large results; the keyboard grows by the difference, so the keys keep their size.
  The extra keys, the number pad's navigation keys, PrtSc and shortcuts keep working as usual.
- **Gboard's tablet emoji panel**: a rail with the emoji mode, ABC and hide; a column with back, the search bar and
  the categories (the current one highlighted); and one scrolling grid of large emoji with a title per category,
  the recently used emoji (32, kept across restarts) first.
- **Touch scrolling with momentum** in the emoji grid, the categories and the search results: drag to scroll, flick
  and it glides on and slows down as on a phone; a touch stops it.
- **Swipe typing** (optional, powered by FUTO Swipe): slide across the letters of a word and lift to type it,
  with the alternatives in GNOME's suggestion strip above the keys; tapping one replaces the word. Needs the
  separate [touch-keyboard-plus-swipe](https://github.com/TimeLincoln/touch-keyboard-plus-swipe) helper (one
  file, see below). While it is installed, the strip shows "Powered by FUTO Swipe" when it has no suggestions.
- **Word suggestions while tapping**: GNOME's own, which appear in the same strip when IBus Typing Booster is
  installed (`ibus-typing-booster`; GNOME switches to it while the keyboard is open). It also needs a spelling
  dictionary (`hunspell-en_us` on Arch and Manjaro), or it only suggests words you have typed before. Both are
  system packages; the preferences show whether they are installed and the command to install them.
- **Suggestions for a word you go back to**: when the cursor stops in or at the end of a word (arrow keys, the
  spacebar, or touching the field), or you edit a word in the middle, suggestions for the whole word appear; picking
  one replaces it in one edit. The field is not touched otherwise (no undo steps, no lost formatting). They come from
  the Enchant spell checker (`enchant-2`, the same Hunspell dictionary), with contractions first ("dont": don't).
  A correctly spelled word gets its other forms ("jump": jumps, jumped, jumping); with the swipe helper, also
  common words one letter away ("pump").
  With the swipe helper installed, they are ranked by your own Typing Booster history, read-only (words you
  corrected before, words you use often), and by how common they are. Swiped words
  and spaces go to the field directly, so Typing Booster cannot hold them back.
- **Slide along the spacebar to move the cursor**, as on Gboard: a character per step, left or right, in text
  fields and terminals alike (it sends arrow key presses). A tap still types a space.
- **Arrow keys repeat when held**, like hardware keys: pressed on touch, released on lift, so apps repeat them at
  your keyboard repeat settings.
- **Backspace works in terminals.** It sends a real Backspace key press (held, it repeats). GNOME's asks the field
  to delete text instead, which terminals such as GNOME Console ignore.
- **One keyboard for every field.** GNOME switches to other layouts for number, phone, email, URL and terminal
  fields, and shows the emoji key only in some; here the same keys, emoji key included, serve every field, and
  moving between fields does not rebuild them.
- **When it shows**: in tablet mode (default), the keyboard opens whenever a text field gets focus, however it was
  tapped or reached; hiding it lasts until focus moves to another field. It can also show always, or behave like
  GNOME (only after touching the screen).

## Screenshots

The number pad with Num Lock off: navigation keys, and Fn held open with F5 selected.

![The number pad with Num Lock off: Home, Ins, PgUp, End, Del, PgDn, PrtSc, the arrows and Fn, with the F1–F12 picker open and F5 selected](screenshot-numlock-off.png)

The number page (1234 on the symbol pages): Gboard's symbols, the number pad's navigation keys, then the digits as
on a phone (1 2 3 at the top), with hide at the end of the bottom row.

![The number page: symbols, then Home, Ins, PgUp, End, Del, PgDn, PrtSc, Fn and the arrows, then the digits 1 to 9 and 0 in a phone layout with math symbols, Backspace, Enter, Tab, space and hide, between the extra keys and the number pad](screenshot-numbers.png)

The emoji panel, in Gboard's tablet layout: the emoji mode, ABC and hide on the left; back, the search bar and the
categories; then the emoji, the recently used first. It takes the letters' place; the number pad and the extra keys
stay beside it. (The screenshots show the earlier layout.)

![The emoji panel: back button, search bar and category tabs along the top, recently used emoji shown, between the extra keys and the number pad](screenshot-emoji.png)

Searching for emoji: the search takes the suggestion strip's row (taller), the letter keys type into it, and results
update as you type.

![Emoji search: the query "happy" with matching emoji in the row above the letter keys](screenshot-emoji-search.png)

## Install

Requires GNOME Shell 51.

Download `touch-keyboard-plus@timelincoln.github.io.shell-extension.zip` from the
[latest release](https://github.com/TimeLincoln/gnome-shell-extension-touch-keyboard-plus/releases/latest) and run:

```bash
gnome-extensions install --force touch-keyboard-plus@timelincoln.github.io.shell-extension.zip
```

Or build it from the source:

```bash
git clone https://github.com/TimeLincoln/gnome-shell-extension-touch-keyboard-plus.git
cd gnome-shell-extension-touch-keyboard-plus
gnome-extensions pack . --force
gnome-extensions install --force touch-keyboard-plus@timelincoln.github.io.shell-extension.zip
```

This installs a copy. While developing you can link the clone into `~/.local/share/gnome-shell/extensions/`
instead (after `glib-compile-schemas schemas`), but then **uninstalling the extension deletes the clone's files**:
GNOME removes the extension's folder recursively, through the link.

Log out and back in (on Wayland, GNOME picks up new extensions and new versions of them only at login), then:

```bash
gnome-extensions enable touch-keyboard-plus@timelincoln.github.io
gnome-extensions prefs touch-keyboard-plus@timelincoln.github.io
```

To update: install the newer release's zip (or `git pull`, pack and install again), then log out and back in.

## Swipe typing

extensions.gnome.org does not accept extensions with compiled code, and the swipe decoder is C++, so it is a
separate download: get the file for your processor from the
[helper's releases](https://github.com/TimeLincoln/touch-keyboard-plus-swipe/releases)
(`touch-keyboard-plus-swipe-x86_64` for most PCs, `touch-keyboard-plus-swipe-aarch64` for 64-bit ARM devices;
`uname -m` prints which one you have) and run

```bash
install -Dm755 touch-keyboard-plus-swipe-$(uname -m) ~/.local/share/touch-keyboard-plus/touch-keyboard-plus-swipe
```

The extension notices it within seconds (no log out needed): "Powered by FUTO Swipe" appears above the keys, and
**Swipe typing** can be switched off in the preferences. The extension starts the helper when the keyboard opens
and it quits after 10 minutes without a swipe. It also looks in `/usr/local/bin` and `/usr/bin`.

## How it works

It patches GNOME Shell's own keyboard (`js/ui/keyboard.js`); `extension.js` lists every hook at the top. In short:

- `Keyboard._updateLayout` builds the key pages from GNOME's US layout JSON, rearranged into Gboard's tablet
  layout with the symbols and number pad added, and rebuilds them only when something they depend on changed.
- The key pages use a small layout manager of their own, so keys can have any fractional width.
- `_relayout` sets the height, `_setActiveLevel` the width and position (as inline style margins, which St keeps
  when it recalculates styles), and `_setCurrentLevelLatched` how locked capitals look.
- `_shouldShowEmoji` always shows the emoji key (GNOME's varies by field, and GNOME 51's never shows it).
- `KeyboardController.toggleDelete` makes Backspace a real key press.
- `Key._makeKey` adds the symbol label, the long-press delay, the pressed-key bubble and the symbol picker. The
  picker follows the recognized long press's latest point event: in GNOME 51 the rest of the touch goes to that
  gesture only.
- The keyboard manager's `_lastDeviceIsTouchscreen` and touch-mode check decide when the keyboard is available,
  and a watch on the input method's focused field (set on every focus in and out, IBus or not) opens it when a
  field gains focus. It sees the fields GNOME's own keyboard sees: apps that do not use Wayland's text input
  (X11 apps, some Electron apps) are not covered.

- Swipe typing: a `Clutter.PanGesture` on the letter pages takes over from the key's tap and long press once the
  finger moves 40% of a key away; the path, normalized to the letter area, goes to the helper over its
  stdin/stdout. The word goes through the keyboard's normal commit path, and the suggestion strip's `add`, `clear`
  and `setVisible` are replaced on the instance to place the FUTO Swipe credit.

The private classes (`Key`, `KeyContainer`, `AspectContainer`) are taken from a live keyboard. Disabling the
extension restores all of it. It relies on GNOME Shell internals, so each GNOME release needs checking:
`shell-version` lists only what has been tested.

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

## License

GPL-2.0-or-later (see [LICENSE](LICENSE), the GNU General Public License version 2). Parts of `extension.js` are
adapted from GNOME Shell's `js/ui/keyboard.js`, which is licensed the same way.
