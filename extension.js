// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright 2026 TimeLincoln. Adapts code from GNOME Shell's ui/keyboard.js (GPL-2.0-or-later).
// Touch Keyboard Plus: improves GNOME Shell's own on-screen keyboard (ui/keyboard.js) instead of replacing it,
// so language switching, the emoji picker, suggestions and the shell's own text fields keep working.
//
// Hooks (all restored by disable()):
//   Keyboard.prototype._updateLayout   builds the key pages from the stock layout JSON, rearranged (Gboard tablet
//                                      layout, number pad, long-press symbols)
//   Keyboard.prototype._relayout       keyboard height
//   Keyboard.prototype._setActiveLevel the keyboard's width (fill, or letter key width) and position
//   Keyboard.prototype._shouldShowEmoji the emoji key, always shown (GNOME's varies by field)
//   Keyboard.prototype._setCurrentLevelLatched locked capitals: Shift and Caps Lock in the accent colour
//   Key.prototype._init / _makeKey     symbol hints, the long-press delay, long press types the symbol
//   KeyboardController.prototype.toggleDelete  Backspace as a real key press (GNOME's is ignored by some terminals)
//   KeyboardController.prototype.commit / keyvalPress / keyvalRelease  typing into the emoji search while it is open
//   Keyboard.prototype._setEmojiActive  ends the emoji search when the panels switch
//   Main.keyboard._lastDeviceIsTouchscreen and ._seat (instance fields)
//                                      when the keyboard is available (the manager's signal handlers are bound
//                                      to the original _syncEnabled, so it is these it consults that change)
// Key, KeyContainer, AspectContainer and KeyboardController are not exported; they are taken from a live keyboard's actors.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as KeyboardUI from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as InputSourceManager from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

// Gboard's long-press symbols, by position in the three letter rows
const HINTS = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['@', '#', '$', '_', '&', '-', '+', '(', ')'],
    ['*', '"', "'", ':', ';', '!', '?'],
];
const NUMPAD = [['7', '8', '9'], ['4', '5', '6'], ['1', '2', '3']];

/**
 * Places keys at fractional grid positions, rounding only each key's edges. Clutter.GridLayout (what the stock
 * KeyContainer uses) works in whole columns, so keys narrower or wider than half-key steps would need hundreds of
 * columns, and it gives the pixels left over to the first ones: the keys would grow narrower to the right.
 *
 * The number pad is sized on its own: its keys are a percentage of GNOME's key width (a key as wide as a row is
 * tall), after a gap measured the same way, and the letters take the rest of the width the page is given.
 */
const KeyGridLayout = GObject.registerClass(
class KeyGridLayout extends Clutter.LayoutManager {
    _init(container) {
        super._init();
        this._container = container;
        this._cells = new WeakMap();
    }

    /** As Clutter.GridLayout.attach(): adds the key to the page, in grid units (KeyContainer: 2 per key). */
    attach(child, left, top, width, height) {
        this._cells.set(child, {left, top, width, height, numpad: !!child._tkp?.numpad});
        this._container.add_child(child);
        this.layout_changed();
    }

    /** The occupied grid (KeyContainer numbers its rows from 1, so it is measured from the first used one). */
    _extent(container) {
        let first = Infinity, last = 0, letters = 0, padStart = Infinity, padEnd = 0, minHeight = 0;
        for (const child of container.get_children()) {
            const cell = this._cells.get(child);
            if (!cell)
                continue;
            first = Math.min(first, cell.top);
            last = Math.max(last, cell.top + cell.height);
            if (cell.numpad) {
                padStart = Math.min(padStart, cell.left);
                padEnd = Math.max(padEnd, cell.left + cell.width);
            } else {
                letters = Math.max(letters, cell.left + cell.width);
            }
            minHeight = Math.max(minHeight, child.get_preferred_height(-1)[0] / cell.height);
        }
        if (first === Infinity)
            return {first: 0, rows: 0, letters: 0, padStart: 0, padColumns: 0, minHeight: 0};
        return {first, rows: last - first, letters, padStart: padEnd ? padStart : 0,
            padColumns: padEnd ? padEnd - padStart : 0, minHeight};
    }

    /** Pixels per grid unit: GNOME's (from the height), the number pad's, and the gap before it. */
    _numpad(extent, height) {
        const gnome = height / extent.rows;
        if (!extent.padColumns)
            return {gnome, unit: 0, gap: 0};
        const settings = ext?._settings;
        const unit = gnome * (settings?.get_int('numpad-key-width') ?? 100) / 100;
        const gap = gnome * 2 * (settings?.get_int('numpad-gap') ?? 40) / 100;  // in keys: 2 grid units each
        return {gnome, unit, gap};
    }

    /** The page's width for its height, with letter keys at `percent` of GNOME's key width. */
    widthFor(height, percent) {
        const extent = this._extent(this._container);
        if (!extent.rows)
            return 0;
        const {gnome, unit, gap} = this._numpad(extent, height);
        return extent.letters * gnome * percent / 100 + gap + extent.padColumns * unit;
    }

    vfunc_get_preferred_width(container, _forHeight) {
        return [0, 0];
    }

    vfunc_get_preferred_height(container, _forWidth) {
        const {rows, minHeight} = this._extent(container);
        return [rows * minHeight, rows * minHeight];
    }

    vfunc_allocate(container, box) {
        const extent = this._extent(container);
        if (!extent.letters || !extent.rows)
            return;
        const height = box.get_height() / extent.rows;
        const {unit, gap} = this._numpad(extent, box.get_height());
        const padWidth = extent.padColumns * unit;
        const letter = Math.max(1, box.get_width() - gap - padWidth) / extent.letters;
        const padX = extent.letters * letter + gap;
        for (const child of container.get_children()) {
            const cell = this._cells.get(child);
            if (!cell)
                continue;
            const left = cell.numpad ? padX + (cell.left - extent.padStart) * unit : cell.left * letter;
            const right = cell.numpad ? left + cell.width * unit : (cell.left + cell.width) * letter;
            const x1 = Math.round(left);
            const y1 = Math.round((cell.top - extent.first) * height);
            const childBox = new Clutter.ActorBox();
            childBox.set_origin(x1, y1);
            childBox.set_size(Math.round(right) - x1, Math.round((cell.top - extent.first + cell.height) * height) - y1);
            child.allocate(childBox);
        }
    }
});

let ext = null;  // the enabled extension, read by the patched methods
let pendingTag = null;  // the tag of the Key being constructed (Key._init calls _makeKey for its own button)
let preview = null;  // the pressed-key bubble, shared by all keys

/** Shows the pressed-key bubble above `button` with `text` (Android's key preview). */
function showPreview(button, text) {
    if (!text || !ext?._settings.get_boolean('key-preview') || !button.mapped)
        return;
    cancelPreviewHide();
    if (!preview) {
        preview = new St.Bin({
            style_class: 'tkp-key-preview',
            child: new St.Label({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}),
        });
        addOverlay(preview);
    }
    const [x, y] = button.get_transformed_position();
    const [width, height] = button.get_transformed_size();
    const previewWidth = Math.max(width, height) * 1.1;
    const previewHeight = height * 1.4;
    preview.child.text = text;
    preview.set_size(previewWidth, previewHeight);
    preview.set_position(Math.round(x + (width - previewWidth) / 2), Math.round(Math.max(0, y - previewHeight - 6)));
    Main.layoutManager.uiGroup.set_child_above_sibling(preview, null);
    preview.show();
}

let previewHideId = 0;

function cancelPreviewHide() {
    if (previewHideId) {
        GLib.source_remove(previewHideId);
        previewHideId = 0;
    }
}

function hidePreview() {
    cancelPreviewHide();
    preview?.hide();
}

/** After the key is released: the bubble stays a moment (key-preview-delay), as on Android. */
function hidePreviewLater() {
    const delay = ext?._settings.get_int('key-preview-delay') ?? 0;
    if (!preview?.visible || delay <= 0) {
        hidePreview();
        return;
    }
    cancelPreviewHide();
    previewHideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        previewHideId = 0;
        preview?.hide();
        return GLib.SOURCE_REMOVE;
    });
}

function destroyPreview() {
    cancelPreviewHide();
    preview?.destroy();
    preview = null;
}

/**
 * Puts an overlay (the pressed-key bubble, the symbol picker) above everything. Not chrome: chrome is part of the
 * shell's input region, and these only show while a key is held, which already has the input.
 */
function addOverlay(actor) {
    Main.layoutManager.uiGroup.add_child(actor);
}

const DOUBLE_TAP_US = 400 * 1000;

function keyboardOf(key) {
    let keyboard = key.get_parent();
    while (keyboard && !(keyboard instanceof KeyboardUI.Keyboard))
        keyboard = keyboard.get_parent();
    return keyboard;
}

// One-off main loop sources, removed by disable() if they have not run yet
const pendingSources = new Set();

function addPendingIdle(callback) {
    const id = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        pendingSources.delete(id);
        callback();
        return GLib.SOURCE_REMOVE;
    });
    pendingSources.add(id);
}

function removePendingSources() {
    for (const id of pendingSources)
        GLib.source_remove(id);
    pendingSources.clear();
}

/** Latches (true) or releases (false) the shift level, after the keyboard's own handler for the key has run. */
function setCapsLock(keyboard, on) {
    addPendingIdle(() => {
        keyboard._setActiveLevel(on ? 'shift' : 'default');
        keyboard._setLatched(on);
    });
}

/** Caps Lock: latches the shift level, or releases it (GNOME's caps key shifts only once). */
function toggleCapsLock(key) {
    const keyboard = keyboardOf(key);
    if (keyboard)
        setCapsLock(keyboard, !keyboard._latched);
}

/** Shift: a second tap within DOUBLE_TAP_US latches it as Caps Lock, as on Android; a tap releases it again. */
function onShiftTap(key) {
    const keyboard = keyboardOf(key);
    if (!keyboard)
        return;
    const now = GLib.get_monotonic_time();
    if (keyboard._latched) {
        keyboard._tkpShiftTap = 0;  // the keyboard's own handler releases it
    } else if (now - (keyboard._tkpShiftTap ?? 0) < DOUBLE_TAP_US) {
        keyboard._tkpShiftTap = 0;
        setCapsLock(keyboard, true);
    } else {
        keyboard._tkpShiftTap = now;
    }
}

// ---- the long-press symbol picker (Android): the first symbol is selected, sliding selects another, releasing
// types the selected one

let picker = null;  // {actor, cells, strings, selected, key, destroyId}


function openPicker(key, button, strings, gesture) {
    closePicker();
    hidePreview();
    const page = key.get_parent();
    const [bx, by] = button.get_transformed_position();
    const [bw, bh] = button.get_transformed_size();
    // A cell is GNOME's key size (a key as wide as a row is tall), whatever the key width setting
    const cell = page?._nRows ? page.height / page._nRows : bh;
    const actor = new St.BoxLayout({style_class: 'tkp-picker'});
    const cells = strings.map(text => {
        const label = new St.Label({
            text, style_class: 'tkp-picker-cell',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        });
        const box = new St.Bin({style_class: 'tkp-picker-item', child: label, width: cell, height: bh});
        actor.add_child(box);
        return box;
    });
    addOverlay(actor);
    const [, width] = actor.get_preferred_width(-1);
    const [, height] = actor.get_preferred_height(-1);
    const monitor = Main.layoutManager.keyboardMonitor ?? Main.layoutManager.primaryMonitor;
    // The first cell above the key, the others to its right; to its left where the screen ends
    let x = bx + (bw - cell) / 2;
    if (x + width > monitor.x + monitor.width)
        x = bx + (bw + cell) / 2 - width;
    x = Math.max(monitor.x, Math.min(x, monitor.x + monitor.width - width));
    actor.set_position(Math.round(x), Math.round(Math.max(monitor.y, by - height - 6)));
    Main.layoutManager.uiGroup.set_child_above_sibling(actor, null);
    // The first symbol nearest the key: reversed when the row extends to the left
    const reversed = x + width / 2 < bx + bw / 2 && strings.length > 1;
    if (reversed) {
        for (const box of [...cells].reverse())
            actor.set_child_above_sibling(box, null);
    }
    // Sliding to another symbol must not cancel the press (its threshold is restored when the picker closes)
    picker = {actor, cells, strings, selected: -1, key, gesture, threshold: gesture.get_cancel_threshold()};
    gesture.set_cancel_threshold(-1);
    selectCell(0);
    picker.destroyId = key.connect('destroy', () => closePicker());
    // GNOME 51 gives the rest of the touch to the recognized long press only (not to the key or the stage, and a
    // gesture's per-point callbacks cannot be written in JavaScript), so its point is followed while it lasts
    picker.endIds = ['end', 'cancel'].map(name => gesture.connect(name, () => {
        if (name === 'end')
            commitPicker();
        else
            closePicker();
    }));
    picker.pollId = GLib.timeout_add(GLib.PRIORITY_HIGH, 16, () => {
        if (!picker)
            return GLib.SOURCE_REMOVE;
        if (gesture.get_n_points() === 0) {  // released, in case no signal said so
            commitPicker();
            return GLib.SOURCE_REMOVE;
        }
        // The point's latest event (its coordinates getters are not introspectable)
        const [x] = gesture.get_point_event(0)?.get_coords() ?? [];
        if (typeof x === 'number')
            selectCell(cellAt(x));
        return GLib.SOURCE_CONTINUE;
    });
}

function selectCell(index) {
    if (!picker || index === picker.selected)
        return;
    picker.cells[picker.selected]?.remove_style_pseudo_class('selected');
    picker.selected = index;
    picker.cells[index].add_style_pseudo_class('selected');
}

/** The cell under (or nearest to) the finger's x. */
function cellAt(x) {
    let nearest = 0, distance = Infinity;
    picker.cells.forEach((box, index) => {
        const [left] = box.get_transformed_position();
        const [width] = box.get_transformed_size();
        const d = x < left ? left - x : x > left + width ? x - left - width : 0;
        if (d < distance) {
            distance = d;
            nearest = index;
        }
    });
    return nearest;
}

/** Types the selected symbol (the key's own release types nothing: _tkpLongPressed). */
function commitPicker() {
    if (!picker)
        return;
    const {key, strings, selected} = picker;
    closePicker();
    key.emit('commit', strings[selected]);
}

function closePicker() {
    if (!picker)
        return;
    if (picker.pollId)
        GLib.source_remove(picker.pollId);
    picker.gesture.set_cancel_threshold(picker.threshold);
    picker.endIds.forEach(id => picker.gesture.disconnect(id));
    picker.key.disconnect(picker.destroyId);
    picker.actor.destroy();
    picker = null;
}

function loadModel(name) {
    try {
        const file = Gio.File.new_for_uri(`resource:///org/gnome/shell/osk-layouts/${name}.json`);
        const [, contents] = file.load_contents(null);
        return JSON.parse(new TextDecoder().decode(contents));
    } catch {
        return null;
    }
}

function rowWidth(row) {
    return row.reduce((sum, key) => sum + (key.leftOffset ?? 0) + (key.width ?? 1), 0);
}

/** Extra data for a Key, carried on its strings array (Keyboard._addRowKeys passes that array to Key). */
function tag(key, data) {
    key.strings ??= [];
    key.strings.tkp = {...key.strings.tkp, ...data};
}

function isCharacter(key) {
    return Array.isArray(key.strings) && key.strings.length > 0 && !key.action && !key.keyval;
}

function addHint(key, hint) {
    if (!hint || !isCharacter(key) || key.strings[0] === hint)
        return;
    const [first, ...rest] = key.strings;
    key.strings = [first, hint, ...rest.filter(s => s !== hint)];
    tag(key, {hint});
}

/**
 * Rearranges a letter level (default, shift) of GNOME's US layout into Gboard's tablet layout (Gboard 12.3+), with
 * its key widths measured from Gboard (every row 12.5 keys):
 *
 *   Tab  q w e r t y u i o p  Backspace
 *   Caps  a s d f g h j k l  Enter
 *   Shift  z x c v b n m , .  Shift
 *   ?123  emoji  space  [language]  left  right  hide
 *
 * Returns its width in key units, or 0 if the level is not the usual 4-row shape (it is then left as it is).
 */
function tabletLevel(level, multipleSources) {
    const rows = level.rows;
    if (rows.length !== 4)
        return 0;
    const all = rows.flat();
    const find = test => all.find(test);
    const shift = find(k => k.action === 'levelSwitch' && k.iconName === 'osk-shift-symbolic');
    const remove = find(k => k.action === 'delete');
    const enter = find(k => k.keyval === '0xff0d');
    const symbols = find(k => k.action === 'levelSwitch' && typeof k.level === 'string' && k.level.startsWith('opt'));
    const space = find(k => isCharacter(k) && k.strings[0] === ' ');
    const emoji = find(k => k.action === 'emoji');
    const hide = find(k => k.action === 'hide');
    const language = find(k => k.action === 'languageMenu');
    if (!shift || !remove || !enter || !symbols || !space)
        return 0;
    const isPunctuation = k => isCharacter(k) && (k.strings[0] === ',' || k.strings[0] === '.');
    const comma = find(k => isCharacter(k) && k.strings[0] === ',');
    const period = find(k => isCharacter(k) && k.strings[0] === '.');
    const letters = rows.slice(0, 3).map(row => row.filter(k => isCharacter(k) && !isPunctuation(k) &&
                                                         k.strings[0] !== ' '));
    const key = (k, width) => ({...k, width, leftOffset: 0});
    const width = Math.max(12.5, letters[0].length + 2.5, letters[1].length + 3.5, letters[2].length + 5.5);

    const tab = {keyval: '0xff09', label: '\u21e5', width: 1.25, leftOffset: 0};
    // Caps Lock latches the shift level (GNOME's own caps key only shifts once); tagged for _patchKey
    const caps = {action: 'levelSwitch', iconName: 'osk-caps-lock-symbolic', level: shift.level, width: 1.5,
        leftOffset: 0};
    tag(caps, {capsLock: true});
    const enterKey = key(enter, 0);
    tag(enterKey, {className: 'tkp-enter-key'});
    const row = (first, middle, last) => {
        last.width = width - first.width - middle.length;
        return [first, ...middle.map(k => key(k, 1)), last];
    };
    const punctuation = [comma, period].filter(Boolean);
    const bottom = [key(symbols, 1.5)];
    if (emoji)
        bottom.push(key(emoji, 1.5));
    const spaceKey = key(space, 0);
    bottom.push(spaceKey);
    if (language && multipleSources)
        bottom.push(key(language, 1));
    // The arrows are held like hardware keys: pressed on touch, released on lift, so apps repeat them
    const left = {keyval: '0xff51', iconName: 'go-previous-symbolic', width: 1, leftOffset: 0};
    const right = {keyval: '0xff53', iconName: 'go-next-symbolic', width: 1, leftOffset: 0};
    tag(left, {holdRepeat: true});
    tag(right, {holdRepeat: true});
    bottom.push(left, right);
    if (hide)
        bottom.push(key(hide, 1));
    spaceKey.width = Math.max(2, width - rowWidth(bottom.filter(k => k !== spaceKey)));

    level.rows = [
        row(tab, letters[0], key(remove, 0)),
        row(caps, letters[1], enterKey),
        row(key(shift, 2), [...letters[2], ...punctuation], key(shift, 0)),
        bottom,
    ];
    return width;
}

/** Changes a stock layout model as the settings ask. */
function transformModel(model, {hints, numpad, multipleSources}) {
    for (const level of model.levels) {
        if (level.level !== 'default' && level.level !== 'shift')
            continue;
        tabletLevel(level, multipleSources);
        if (hints) {
            level.rows.slice(0, 3).forEach((row, index) => {
                row.filter(isCharacter).filter(k => k.strings[0] !== ',' && k.strings[0] !== '.')
                    .forEach((key, position) => addHint(key, HINTS[index][position]));
            });
        }
        if (numpad && level.rows.length === 4) {
            const width = Math.max(...level.rows.map(rowWidth));
            level.rows.forEach((row, index) => {
                // Sized and spaced by KeyGridLayout, independently of the letter keys
                const digits = index < 3 ? NUMPAD[index].map(d => ({strings: [d]}))
                    : [{strings: ['0'], width: 2}, {strings: ['.']}];
                digits[0].leftOffset = width - rowWidth(row);
                digits.forEach(key => tag(key, {numpad: true}));
                row.push(...digits);
            });
        }
    }
    return model;
}

// ---- emoji search (Gboard-style): a search bar on the emoji panel; typing filters by name and keyword --------

const IBUS_EMOJI_DICT = '/usr/share/ibus/dicts/emoji-en.dict';
const MAX_RESULTS = 60;
let emojiIndex = null;  // [{char, name, keywords: [lowercase words], order}]

/**
 * The emoji the picker offers (GNOME's list, its order), with keywords from IBus's English emoji dictionary
 * (CLDR annotations: "happy" finds 😀) when it is installed. Skin-tone variants are left out.
 */
function loadEmojiIndex() {
    if (emojiIndex)
        return emojiIndex;
    const order = new Map();
    const names = new Map();
    try {
        const file = Gio.File.new_for_uri('resource:///org/gnome/shell/osk-layouts/emoji.json');
        const [, contents] = file.load_contents(null);
        for (const entry of JSON.parse(new TextDecoder().decode(contents))) {
            if (entry.name.includes('skin tone'))
                continue;
            order.set(entry.char, order.size);
            names.set(entry.char, entry.name);
        }
    } catch (e) {
        console.warn(`Touch Keyboard Plus: no emoji list: ${e.message}`);
    }
    const keywords = new Map();
    try {
        const [, bytes] = Gio.File.new_for_path(IBUS_EMOJI_DICT).load_contents(null);
        const root = GLib.Variant.new_from_bytes(new GLib.VariantType('(sqv)'), new GLib.Bytes(bytes), false);
        const list = root.get_child_value(2).get_variant();
        for (let i = 0; i < list.n_children(); i++) {
            // ('IBusEmojiData', a{sv}, emoji, n, keyword 1 … keyword n, description, category)
            const fields = list.get_child_value(i).get_variant().deepUnpack();
            const count = fields[3];
            keywords.set(fields[2], fields.slice(4, 4 + count).map(k => `${k}`.toLowerCase()));
        }
    } catch (e) {
        console.debug(`Touch Keyboard Plus: no IBus emoji keywords (${e.message}); searching names only`);
    }
    emojiIndex = [...order.keys()].map(char => ({
        char,
        name: names.get(char).toLowerCase(),
        keywords: keywords.get(char) ?? [],
        order: order.get(char),
    }));
    return emojiIndex;
}

function searchEmoji(query) {
    const text = query.trim().toLowerCase();
    if (!text)
        return [];
    const tokens = text.split(/\s+/);
    const words = entry => [...entry.name.split(/[^\p{L}\p{N}]+/u), ...entry.keywords];
    const results = [];
    for (const entry of loadEmojiIndex()) {
        const all = words(entry);
        if (!tokens.every(token => all.some(word => word.startsWith(token))))
            continue;
        // exact keyword or name first, then names starting with the query, then the rest
        const score = entry.keywords.includes(text) || entry.name === text ? 0 : entry.name.startsWith(text) ? 1 : 2;
        results.push([score, entry.order, entry.char]);
    }
    results.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return results.slice(0, MAX_RESULTS).map(r => withEmojiPresentation(r[2]));
}

let realCommit = null;  // the keyboard controller's own commit (set by _patchController)

/**
 * As GNOME's emoji panel does: emoji are shown and typed with the emoji presentation selector (U+FE0F), so that
 * characters such as ❤ ☺ ✈ appear in colour rather than as text symbols.
 */
function withEmojiPresentation(emoji) {
    return emoji.endsWith('\uFE0F') ? emoji : `${emoji}\uFE0F`;
}

/** The search bar on a keyboard's emoji panel, and the search strip shown above the letter keys while searching. */
class EmojiSearch {
    constructor(keyboard) {
        this._keyboard = keyboard;
        this.active = false;
        this._query = '';

        // Gboard's layout: a top bar with back (to the letters), the search bar, a tab per category and hide;
        // GNOME's bottom row of keys is not shown, and the emoji grid takes its row
        const selection = keyboard._emojiSelection;
        this._topBar = new St.BoxLayout({style_class: 'tkp-emoji-topbar', x_expand: true});
        const toLetters = new St.Button({
            style_class: 'tkp-emoji-topbar-button', can_focus: false,
            child: new St.Icon({icon_name: 'go-previous-symbolic'}),
        });
        toLetters.connect('clicked', () => selection?.emit('toggle'));
        this._bar = new St.Button({
            style_class: 'tkp-emoji-search-bar', can_focus: false,
            child: new St.Label({text: '\u{1F50D}  Search emoji', x_align: Clutter.ActorAlign.START}),
        });
        this._bar.connect('clicked', () => this.enter());
        this._tabs = new St.BoxLayout({style_class: 'tkp-emoji-tabs', x_expand: true});
        const hide = new St.Button({
            style_class: 'tkp-emoji-topbar-button', can_focus: false,
            child: new St.Icon({icon_name: 'osk-hide-symbolic'}),
        });
        hide.connect('clicked', () => selection?.emit('close-request'));
        this._topBar.add_child(toLetters);
        this._topBar.add_child(this._bar);
        this._topBar.add_child(this._tabs);
        this._topBar.add_child(hide);
        selection?._pagerBox?.insert_child_at_index(this._topBar, 0);
        if (selection) {
            // The pager's rows span the whole panel: the bottom row is left out
            selection.setRatio = function (nCols, nRows) {
                this._emojiPager.setRatio(Math.floor(nCols), Math.floor(nRows) - 1);
                this._bottomRow.setRatio(nCols, 1);
                for (const child of [this._pagerBox, this._bottomRow]) {
                    if (child.get_parent())
                        this.remove_child(child);
                }
                this._gridLayout.attach(this._pagerBox, 0, 0, 1, Math.floor(nRows));
            };
            const ratio = keyboard._currentPage?.getRatio();
            if (ratio)
                selection.setRatio(...ratio);
        }
        this._rebuildTabs();

        this._strip = new St.BoxLayout({style_class: 'tkp-emoji-search-strip', visible: false, x_expand: true});
        const back = new St.Button({
            style_class: 'tkp-emoji-search-back', can_focus: false,
            child: new St.Icon({icon_name: 'go-previous-symbolic'}),
        });
        back.connect('clicked', () => this.exit(true));
        this._field = new St.Label({style_class: 'tkp-emoji-search-field', y_align: Clutter.ActorAlign.CENTER});
        this._results = new St.BoxLayout({style_class: 'tkp-emoji-search-results'});
        // AUTOMATIC (not EXTERNAL, which sizes the row to the view and squeezed the emoji down to "…"): the row
        // keeps its natural width and scrolls
        const scroll = new St.ScrollView({
            x_expand: true,
            hscrollbar_policy: St.PolicyType.AUTOMATIC,
            vscrollbar_policy: St.PolicyType.NEVER,
            overlay_scrollbars: true,
            child: this._results,
        });
        this._scroll = scroll;
        // Touch scrolling: a horizontal drag scrolls the results (St.ScrollView only scrolls with a wheel or
        // touchpad). Once the drag is recognized it takes the touch, so the result under the finger is not picked.
        const pan = new Clutter.PanGesture({pan_axis: Clutter.PanAxis.X});
        let start = 0;
        pan.connect('recognize', () => {
            start = this._adjustment()?.value ?? 0;
        });
        pan.connect('pan-update', () => {
            const adjustment = this._adjustment();
            if (!adjustment)
                return;
            const delta = pan.get_accumulated_delta();
            const dx = delta?.get_x?.() ?? delta?.x ?? 0;
            adjustment.value = Math.clamp(start - dx, adjustment.lower,
                Math.max(adjustment.lower, adjustment.upper - adjustment.page_size));
        });
        scroll.add_action(pan);
        this._strip.add_child(back);
        this._strip.add_child(this._field);
        this._strip.add_child(scroll);
        if (keyboard._suggestions)
            keyboard.insert_child_above(this._strip, keyboard._suggestions);
        else
            keyboard.insert_child_at_index(this._strip, 0);

        keyboard.connectObject('visibility-changed', () => {
            if (!keyboard.visible)
                this.exit(false);
        }, this);

        // GNOME marks the current category's tab from the 'page-changed' signal, whose first argument is
        // declared as an integer but given the category's label (a string), so it never matches: take the
        // category from the pager instead.
        if (selection) {
            const search = this;
            selection._onPageChanged = function (_sectionLabel, page, nPages) {
                const pager = this._emojiPager;
                const current = pager._pages?.[pager._curPage]?.section;
                this._curPage = page;
                this._pageIndicator.setNPages(nPages);
                this._updateIndicatorPosition();
                for (const section of this._sections)
                    section.button?.setLatched(section === current);
                search._markTab(current);
            };
        }

        // Recently used: every emoji inserted from the panel (variants too) or from the search
        this._recentSection = null;
        keyboard._emojiSelection?.connectObject('emoji-selected', (_selection, emoji) => recordRecentEmoji(emoji), this);
    }

    /**
     * Shows the recently used emoji as the panel's first section (🕘), updated when the panel opens rather than
     * while it is shown, so emoji do not move under the finger. Absent until an emoji has been used.
     */
    refreshRecents() {
        const selection = this._keyboard._emojiSelection;
        const pager = selection?._emojiPager;
        if (!selection || !pager || !selection._sections)
            return;
        const recent = ext?._settings.get_strv('recent-emoji') ?? [];
        const present = this._recentSection && selection._sections[0] === this._recentSection;
        if (!recent.length && !present)
            return;
        if (!recent.length) {
            selection._sections.shift();
            this._recentSection = null;
        } else {
            this._recentSection ??= {first: null, label: '\u{1F558}'};
            this._recentSection.keys = recent.map(emoji => ({label: withEmojiPresentation(emoji), variants: []}));
            if (!present)
                selection._sections.unshift(this._recentSection);
        }
        if (!present || !recent.length)
            this._rebuildTabs();
        if (pager._nCols)
            pager._initPagingInfo();
        pager._curPage = null;  // so the page is drawn again, from the first section
    }

    /** A tab per section in the top bar: built again when the recent section comes or goes. */
    _rebuildTabs() {
        this._tabs.destroy_all_children();
        this._tabButtons = new Map();
        const selection = this._keyboard._emojiSelection;
        for (const section of selection?._sections ?? []) {
            const tab = new St.Button({style_class: 'tkp-emoji-tab', label: section.label, can_focus: false,
                x_expand: true});
            tab.connect('clicked', () => selection._emojiPager.setCurrentSection(section, 0));
            this._tabs.add_child(tab);
            this._tabButtons.set(section, tab);
        }
    }

    _markTab(current) {
        for (const [section, tab] of this._tabButtons ?? []) {
            if (section === current)
                tab.add_style_pseudo_class('checked');
            else
                tab.remove_style_pseudo_class('checked');
        }
    }

    _removeRecents() {
        const selection = this._keyboard._emojiSelection;
        if (!this._recentSection || selection?._sections?.[0] !== this._recentSection)
            return;
        selection._sections.shift();
        this._recentSection = null;
        this._rebuildTabs();
        if (selection._emojiPager._nCols)
            selection._emojiPager._initPagingInfo();
        selection._emojiPager._curPage = null;
    }

    _adjustment() {
        return this._scroll.hadjustment ?? this._scroll.get_hscroll_bar?.()?.get_adjustment?.() ?? null;
    }

    get stripHeight() {
        return this._strip.visible ? this._strip.get_preferred_height(-1)[1] : 0;
    }

    enter() {
        this.active = true;
        this._query = '';
        this._switching(() => this._keyboard._setEmojiActive(false));
        this._keyboard._setActiveLevel('default');
        this._strip.show();
        this._update();
    }

    exit(toEmojiPanel) {
        if (!this.active)
            return;
        this.active = false;
        this._strip.hide();
        if (toEmojiPanel)
            this._switching(() => this._keyboard._setEmojiActive(true));
    }

    _switching(callback) {
        this._keyboard._tkpSearchSwitching = true;
        try {
            callback();
        } finally {
            this._keyboard._tkpSearchSwitching = false;
        }
    }

    type(text) {
        this._query += text;
        this._update();
    }

    backspace() {
        this._query = [...this._query].slice(0, -1).join('');
        this._update();
    }

    pickFirst() {
        const first = this._results.get_first_child();
        if (first)
            this._pick(first.label);
    }

    _pick(emoji) {
        realCommit?.call(this._keyboard._keyboardController, emoji, null)?.catch?.(console.error);
        recordRecentEmoji(emoji);
    }

    _update() {
        if (this._query) {
            this._field.text = `${this._query}▏`;
            this._field.remove_style_pseudo_class('empty');
        } else {
            this._field.text = 'Search emoji';
            this._field.add_style_pseudo_class('empty');
        }
        this._results.destroy_all_children();
        const adjustment = this._adjustment();
        if (adjustment)
            adjustment.value = adjustment.lower;  // new results start at the beginning
        const found = searchEmoji(this._query);
        for (const emoji of found) {
            const button = new St.Button({style_class: 'tkp-emoji-result', label: emoji, can_focus: false});
            button.get_child()?.clutter_text?.set_ellipsize(Pango.EllipsizeMode.NONE);
            button.connect('clicked', () => this._pick(emoji));
            this._results.add_child(button);
        }
        if (this._query && !found.length)
            this._results.add_child(new St.Label({style_class: 'tkp-emoji-search-none', text: 'No emoji found',
                y_align: Clutter.ActorAlign.CENTER}));
    }

    destroy() {
        this.exit(false);
        this._keyboard.disconnectObject(this);
        this._keyboard._emojiSelection?.disconnectObject(this);
        this._removeRecents();
        const selection = this._keyboard._emojiSelection;
        if (selection) {
            delete selection._onPageChanged;  // GNOME's own again
            delete selection.setRatio;
            const ratio = this._keyboard._currentPage?.getRatio();
            if (ratio)
                selection.setRatio(...ratio);  // the bottom row back
        }
        this._topBar.destroy();
        this._strip.destroy();
    }
}

const MAX_RECENT_EMOJI = 32;

function recordRecentEmoji(emoji) {
    // Kept without the emoji presentation selector (U+FE0F), so that the same emoji is never listed twice; it is
    // added again when shown
    emoji = emoji?.replace(/\uFE0F$/, '');
    if (!ext || !emoji)
        return;
    const recent = ext._settings.get_strv('recent-emoji').filter(e => e !== emoji);
    ext._settings.set_strv('recent-emoji', [emoji, ...recent].slice(0, MAX_RECENT_EMOJI));
}

function ensureEmojiSearch(keyboard) {
    if (!keyboard._tkpSearch && keyboard._emojiSelection) {
        keyboard._tkpSearch = new EmojiSearch(keyboard);
        if (keyboard._keyboardController)
            keyboard._keyboardController._tkpSearch = keyboard._tkpSearch;
    }
}

export default class TouchKeyboardPlus extends Extension {
    enable() {
        ext = this;
        this._settings = this.getSettings();
        this._injections = new InjectionManager();
        this._keyClass = null;
        this._containerClass = null;
        this._patchKeyboard();
        this._applyShowMode();
        this._settings.connectObject('changed', (_settings, key) => this._onSettingChanged(key), this);
        this._focusIdle = 0;
        this._watchingFocus = false;
        this._lastFocus = null;
        this._lastFocused = false;
        this._syncFocusWatch();
        this._rebuild();
    }

    disable() {
        this._settings.disconnectObject(this);
        this._stopFocusWatch();
        removePendingSources();
        this._restoreShowMode();
        this._injections.clear();
        this._injections = null;
        this._keyClass = null;
        this._containerClass = null;
        Main.keyboard?.keyboardActor?._aspectContainer?.set_style(null);
        closePicker();
        destroyPreview();
        const keyboardActor = Main.keyboard?.keyboardActor;
        if (keyboardActor?._tkpSearch) {
            keyboardActor._tkpSearch.destroy();
            delete keyboardActor._tkpSearch;
            if (keyboardActor._keyboardController)
                delete keyboardActor._keyboardController._tkpSearch;
        }
        realCommit = null;
        Main.keyboard?.keyboardActor?.remove_style_class_name('tkp-outline');
        Main.keyboard?.keyboardActor?.remove_style_class_name('tkp-plain');
        this._rebuild();  // the stock keys again
        this._settings = null;
        ext = null;
    }

    get delay() {
        return this._settings.get_int('long-press-delay');
    }

    get hints() {
        return this._settings.get_boolean('symbol-hints');
    }

    _onSettingChanged(key) {
        if (key === 'show-mode') {
            this._applyShowMode();
            this._syncFocusWatch();
        } else if (key === 'key-preview' || key === 'key-preview-delay') {
            hidePreview();
        } else if (key === 'key-style') {
            const keyboard = Main.keyboard?.keyboardActor;
            if (keyboard)
                this._applyKeyStyle(keyboard);
        } else if (['height-landscape', 'height-portrait', 'fill-width', 'key-width',
            'keyboard-position'].includes(key)) {
            const keyboard = Main.keyboard?.keyboardActor;
            if (keyboard) {
                keyboard._relayout();
                if (keyboard._currentPage)
                    keyboard._aspectContainer.setRatio(...keyboard._currentPage.getRatio());
                this._stretch(keyboard);
            }
        } else {
            this._rebuild();
        }
    }

    _rebuild() {
        const keyboard = Main.keyboard?.keyboardActor;
        if (!keyboard)
            return;
        keyboard._tkpLayoutKey = null;  // settings changed: build the keys again
        keyboard._updateKeys();
        keyboard._relayout();
    }

    // ---- the keyboard's pages, size and keys ----------------------------------------------------------------

    _patchKeyboard() {
        const proto = KeyboardUI.Keyboard.prototype;
        const self = this;

        this._injections.overrideMethod(proto, '_updateLayout', original => function (groupName, purpose) {
            if (!self._keyClass) {
                // The first time: let the stock code build its layout, and take the private classes from it
                original.call(this, groupName, purpose);
                self._capture(this);
                if (!self._keyClass)
                    return;
            }
            self._buildLayout(this, groupName, purpose, original);
            ensureEmojiSearch(this);
        });

        // The emoji key (or anything else) switching panels while searching ends the search
        this._injections.overrideMethod(proto, '_setEmojiActive', original => function (active) {
            if (this._tkpSearch?.active && !this._tkpSearchSwitching)
                this._tkpSearch.exit(false);
            if (active && !this._emojiActive)
                this._tkpSearch?.refreshRecents();  // before the panel is shown (it opens on its first page)
            original.call(this, active);
        });

        this._injections.overrideMethod(proto, '_relayout', original => function () {
            const monitor = Main.layoutManager.keyboardMonitor;
            if (!monitor)
                return;
            // A rotation changes whether a landscape-only number pad is shown
            const landscape = monitor.width > monitor.height;
            if (this._tkpLandscape !== undefined && this._tkpLandscape !== landscape &&
                self._settings.get_boolean('numpad-enabled') &&
                self._settings.get_string('numpad-orientation') === 'landscape')
                this._updateKeys();
            const [minHeight] = this.get_preferred_height(-1);
            const percent = monitor.width > monitor.height
                ? self._settings.get_int('height-landscape') : self._settings.get_int('height-portrait');
            this.width = monitor.width;
            this.height = Math.clamp(monitor.height * percent / 100, Math.min(minHeight, monitor.height * 0.6),
                monitor.height * 0.6);
            self._stretch(this);
        });

        // The emoji key is always shown: GNOME shows it only for some field types (and GNOME 51 never, reading the
        // type from a property the keyboard does not set), which rebuilt the keyboard from field to field
        this._injections.overrideMethod(proto, '_shouldShowEmoji', () => function () {
            return true;
        });

        // Locked capitals: the Shift keys and the Caps Lock key fill with the accent colour; the Shift icon stays
        // (GNOME also swaps it for its caps-lock icon, the same as the Caps Lock key's)
        this._injections.overrideMethod(proto, '_setCurrentLevelLatched', () => function (layout, latched) {
            for (const key of layout?.shiftKeys ?? []) {
                key.setLatched(latched);
                key.iconName = 'osk-shift-symbolic';
            }
            for (const key of layout?.get_children() ?? []) {
                if (key._tkp?.capsLock)
                    key.setLatched(latched);
            }
        });

        this._injections.overrideMethod(proto, '_setActiveLevel', original => function (...args) {
            original.call(this, ...args);
            self._stretch(this);
        });
    }

    /**
     * The keyboard's width. Filling: the screen's, the letters taking what the number pad and its gap (their own
     * widths) leave. Otherwise letter keys at a percentage of GNOME's key width (GNOME keeps the page's
     * columns:rows, so a key is as wide as a row is tall), never past the screen, placed by margins. The keys'
     * container's own proportions are switched off.
     */
    _stretch(keyboard) {
        const container = keyboard._aspectContainer;
        const monitor = Main.layoutManager.keyboardMonitor;
        const page = keyboard._currentPage;
        if (!container || !monitor || !page)
            return;
        const suggestions = keyboard._suggestions;
        const barHeight = (suggestions?.visible ? suggestions.get_preferred_height(-1)[1] : 0) +
            (keyboard._tkpSearch?.stripHeight ?? 0);
        const keysHeight = Math.max(1, keyboard.height - barHeight);
        let width = monitor.width;  // fill: the letters take what the number pad and its gap leave
        if (!this._settings.get_boolean('fill-width')) {
            const percent = this._settings.get_int('key-width');
            const [columns, rows] = page.getRatio();
            const natural = page.layout_manager instanceof KeyGridLayout
                ? page.layout_manager.widthFor(keysHeight, percent) : keysHeight / rows * columns * percent / 100;
            width = Math.min(monitor.width, natural);
        }
        const spare = monitor.width - width;
        const position = this._settings.get_string('keyboard-position');
        const left = position === 'right' ? spare : position === 'left' ? 0 : spare / 2;
        // As inline style: St sets an actor's margins from its style whenever the style is recalculated (a key
        // press can cause that), so margins set directly were reset to 0 and the keys went full width
        container.set_style(`margin-left: ${Math.round(left)}px; margin-right: ${Math.round(spare - left)}px;`);
        container._ratio = 1e4;
        container.queue_relayout();
    }

    _applyKeyStyle(keyboard) {
        const style = this._settings.get_string('key-style');
        for (const [name, className] of [['outline', 'tkp-outline'], ['plain', 'tkp-plain']]) {
            if (style === name)
                keyboard.add_style_class_name(className);
            else
                keyboard.remove_style_class_name(className);
        }
    }

    _capture(keyboard) {
        const page = keyboard._currentLayout?.get_first_child();
        const key = page?.get_children().find(child => child.keyButton);
        if (!page || !key) {
            console.warn('Touch Keyboard Plus: the stock keyboard has no keys to learn from; leaving it unchanged');
            return;
        }
        this._containerClass = page.constructor;
        this._keyClass = key.constructor;
        this._patchKey(this._keyClass.prototype);
        if (keyboard._keyboardController)
            this._patchController(keyboard._keyboardController.constructor.prototype);
    }

    /**
     * Backspace sends a real BackSpace key press (held: repeated like a hardware key). GNOME instead asks the
     * focused field to delete the text before the cursor, falling back to a key press only for fields that say they
     * are terminals; terminals that do not (GNOME Console, for one) ignore that request.
     */
    _patchController(proto) {
        // While the emoji search is active, typing edits its query instead of going to the application
        this._injections.overrideMethod(proto, 'commit', original => {
            realCommit = original;
            return function (text, modifiers) {
                if (this._tkpSearch?.active) {
                    this._tkpSearch.type(text);
                    return Promise.resolve();
                }
                return original.call(this, text, modifiers);
            };
        });
        this._injections.overrideMethod(proto, 'keyvalPress', original => function (keyval) {
            if (this._tkpSearch?.active) {
                if (keyval === Clutter.KEY_Return || keyval === Clutter.KEY_KP_Enter)
                    this._tkpSearch.pickFirst();
                return;  // arrows, Tab: nothing to do in the query
            }
            original.call(this, keyval);
        });
        this._injections.overrideMethod(proto, 'keyvalRelease', original => function (keyval) {
            if (this._tkpSearch?.active)
                return;
            original.call(this, keyval);
        });

        this._injections.overrideMethod(proto, 'toggleDelete', () => function (enabled) {
            if (this._tkpSearch?.active) {
                if (enabled)
                    this._tkpSearch.backspace();
                return;
            }
            if (this._deleteEnabled === enabled)
                return;
            this._deleteEnabled = enabled;
            this._timesDeleted = 0;
            if (enabled) {
                this.keyvalPress(Clutter.KEY_BackSpace);
                this._backspacePressed = true;
            } else if (this._backspacePressed) {
                this.keyvalRelease(Clutter.KEY_BackSpace);
                delete this._backspacePressed;
            }
        });
    }

    _buildLayout(keyboard, groupName, purpose, original) {
        // Only US English is in scope for now: other layouts (and US variants such as Dvorak) stay stock. The same
        // keyboard serves every field: GNOME's number, phone, email, URL and terminal layouts are not used.
        if (groupName !== 'us') {
            keyboard._tkpLayoutKey = null;
            original.call(keyboard, groupName, purpose);
            return;
        }
        let multipleSources = false;
        try {
            multipleSources = Object.keys(InputSourceManager.getInputSourceManager().inputSources).length > 1;
        } catch {}
        const monitor = Main.layoutManager.keyboardMonitor;
        keyboard._tkpLandscape = !monitor || monitor.width > monitor.height;
        this._applyKeyStyle(keyboard);
        const options = {
            hints: this.hints,
            numpad: this._settings.get_boolean('numpad-enabled') &&
                (keyboard._tkpLandscape || this._settings.get_string('numpad-orientation') === 'both'),
            multipleSources,
        };
        // Moving to another field asks for the keys again; they are only rebuilt when something changed
        const layoutKey = JSON.stringify(options);
        if (keyboard._tkpLayoutKey === layoutKey && keyboard._currentLayout && keyboard._layers)
            return;
        const model = loadModel('us');
        if (!model) {
            original.call(keyboard, groupName, purpose);
            return;
        }
        transformModel(model, options);
        keyboard._tkpLayoutKey = layoutKey;

        // The rest is Keyboard._updateLayout as GNOME Shell 51 has it, with this model
        const layers = {};
        const layout = new Clutter.Actor({
            layout_manager: new Clutter.BinLayout(),
            x_expand: true,
            y_expand: true,
        });
        keyboard._emojiVisible = keyboard._shouldShowEmoji();
        keyboard._modifiers.clear();
        keyboard._modifierKeys.clear();
        for (const level of model.levels) {
            const levelLayout = new this._containerClass();
            levelLayout.shiftKeys = [];
            levelLayout.mode = level.mode;
            // KeyContainer.appendKey places keys through its _gridLayout.attach(); ours takes any fraction
            const grid = new KeyGridLayout(levelLayout);
            levelLayout.layout_manager = grid;
            levelLayout._gridLayout = grid;
            for (const row of level.rows) {
                levelLayout.appendRow();
                keyboard._addRowKeys(row, levelLayout, keyboard._emojiVisible);
            }
            layers[level.level] = levelLayout;
            layout.add_child(levelLayout);
            levelLayout.hide();
        }
        keyboard._aspectContainer.add_child(layout);
        keyboard._currentLayout?.destroy();
        keyboard._currentLayout = layout;
        keyboard._layers = layers;
    }

    _patchKey(proto) {
        this._injections.overrideMethod(proto, '_init', original => function (params, extendedKeys = []) {
            pendingTag = extendedKeys?.tkp ?? null;
            try {
                original.call(this, params, extendedKeys);
            } finally {
                pendingTag = null;
            }
            if (this._tkp?.numpad)
                this.keyButton.add_style_class_name('tkp-numpad-key');
            if (this._tkp?.className)
                this.keyButton.add_style_class_name(this._tkp.className);
            if (this._tkp?.capsLock)
                this.connect('released', () => toggleCapsLock(this));
            else if (params?.iconName === 'osk-shift-symbolic' && params?.hasAction)
                this.connect('released', () => onShiftTap(this));
            if (ext)
                this.set_style(`padding: ${ext._settings.get_int('key-spacing') / 2}px;`);
        });

        // Key._makeKey as GNOME Shell 51 has it, plus the hint label, the delay, and long press typing the symbol
        this._injections.overrideMethod(proto, '_makeKey', () => function (commitString, label, icon) {
            const main = !this.keyButton;  // the key itself, not one of its long-press popup keys
            if (main)
                this._tkp = pendingTag;
            const hint = main && ext?.hints ? this._tkp?.hint : null;
            const button = new St.Button({style_class: 'keyboard-key', x_expand: true});
            const text = label || commitString;

            if (icon) {
                const child = new St.Icon({icon_name: icon});
                button.set_child(child);
                this._icon = child;
            } else if (hint && text) {
                const box = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
                box.add_child(new St.Label({
                    text, x_expand: true, y_expand: true,
                    x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
                }));
                box.add_child(new St.Label({
                    text: hint, style_class: 'tkp-hint', x_expand: true, y_expand: true,
                    x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START,
                }));
                button.set_child(box);
            } else if (text) {
                button.set_label(text);
            }

            const longPress = new Clutter.LongPressGesture();
            longPress.set_long_press_duration_ms(ext?.delay ?? -1);
            longPress.connect('recognize', () => {
                this.emit('long-press');
                if (!main)
                    return;
                if (this._tkp?.holdRepeat)
                    return;  // a held arrow: released when the long press ends (releaseHeld)
                if (this._extendedKeys.length > 0 && !this._hasAction && !this._keyval) {
                    // A character with symbols or accents: the picker types one on release, the key nothing
                    this._tkpLongPressed = true;
                    openPicker(this, button, this._extendedKeys, longPress);
                } else if (this._extendedKeys.length > 0) {
                    this._ensureExtendedKeysPopup();
                    this._showSubkeys();
                } else if (this._hasAction) {
                    // Backspace repeating, Shift locking: the keyboard ends these on the key's 'released', which
                    // comes from the click, and in GNOME 51 a recognized long press cancels the click
                    this._tkpActionHeld = true;
                }
            });
            const endAction = () => {
                if (!this._tkpActionHeld)
                    return;
                this._tkpActionHeld = false;
                this._tkpActionReleased = true;  // in case a click still follows: it must not release again
                this.emit('released');
            };
            longPress.connect('end', endAction);
            longPress.connect('cancel', endAction);
            const releaseHeld = () => {
                if (!this._tkpHeldKeyval)
                    return;
                keyboardOf(this)?._keyboardController?.keyvalRelease(this._tkpHeldKeyval);
                this._tkpHeldKeyval = 0;
            };
            longPress.connect('end', releaseHeld);
            longPress.connect('cancel', releaseHeld);
            button.add_action(longPress);

            if (main) {
                button.connect('notify::pressed', () => {
                    if (button.pressed) {
                        this._tkpLongPressed = false;
                        this._tkpActionReleased = false;
                        if (this._tkp?.holdRepeat && this._keyval && !this._tkpHeldKeyval) {
                            // Held keys: down now, up on lift; the app repeats it in between
                            keyboardOf(this)?._keyboardController?.keyvalPress(this._keyval);
                            this._tkpHeldKeyval = this._keyval;
                        }
                        if (!this._hasAction && !this._keyval)  // characters only, as on Android
                            showPreview(button, text);
                    } else {
                        hidePreviewLater();
                        // Not released here: in GNOME 51 the button reports "not pressed" as soon as a long
                        // press is recognized. The lift releases it: the click (tap) or the long press's end.
                        if (picker?.key === this)  // released: the selected symbol, if no event said so first
                            commitPicker();
                    }
                });
                button.connect('destroy', () => {
                    hidePreview();
                    releaseHeld();
                });
            }

            button.connect('clicked', () => {
                if (main && this._tkpLongPressed) {
                    this._tkpLongPressed = false;
                    return;
                }
                if (main && (this._tkpActionHeld || this._tkpActionReleased)) {
                    this._tkpActionReleased = false;
                    endAction();  // released by the long press's end (or here, if the click comes first)
                    return;
                }
                if (main && this._tkp?.holdRepeat) {
                    releaseHeld();  // pressed and released already (the key is not sent again)
                    this.emit('released');
                    this._hideSubkeys();
                    return;
                }
                if (this._keyval && button === this.keyButton)
                    this.emit('keyval', this._keyval);
                else if (commitString)
                    this.emit('commit', commitString);
                else if (!this._hasAction)
                    console.error('Need keyval, commitString or an action');

                this.emit('released');
                this._hideSubkeys();
            });

            return button;
        });
    }

    // ---- when the keyboard is available, and opening it on focus ---------------------------------------------

    _applyShowMode() {
        const manager = Main.keyboard;
        if (!manager)
            return;
        const mode = this._settings.get_string('show-mode');
        if (!this._realSeat) {
            this._realSeat = manager._seat;
            const seat = this._realSeat;
            const extension = this;
            manager._lastDeviceIsTouchscreen = function () {
                return extension._settings?.get_string('show-mode') !== 'touch' ||
                    KeyboardUI.KeyboardManager.prototype._lastDeviceIsTouchscreen.call(this);
            };
            manager._seat = {
                get_touch_mode: () => extension._settings?.get_string('show-mode') === 'always' ||
                    seat.get_touch_mode(),
            };
        }
        console.debug(`Touch Keyboard Plus: show mode ${mode}`);
        manager._syncEnabled();
        this._rebuild();
    }

    _restoreShowMode() {
        const manager = Main.keyboard;
        if (!manager || !this._realSeat)
            return;
        delete manager._lastDeviceIsTouchscreen;
        manager._seat = this._realSeat;
        this._realSeat = null;
        manager._syncEnabled();
    }

    /**
     * Opening on focus is part of the tablet and always modes (GNOME's own, touch, is left as it is). GNOME's input
     * method records the focused text field in its _currentFocus property on every focus in and out (its signals
     * depend on IBus running); the property is watched, and each change checks the focus once, when idle.
     */
    _syncFocusWatch() {
        const wanted = this._settings.get_string('show-mode') !== 'touch';
        const method = Main.inputMethod;
        if (wanted && !this._watchingFocus && method) {
            let value = method._currentFocus;
            Object.defineProperty(method, '_currentFocus', {
                configurable: true,
                enumerable: true,
                get: () => value,
                set: focus => {
                    value = focus;
                    this._queueFocusCheck();
                },
            });
            this._watchingFocus = true;
        } else if (!wanted && this._watchingFocus) {
            this._stopFocusWatch();
        }
    }

    _stopFocusWatch() {
        const method = Main.inputMethod;
        if (this._watchingFocus && method) {
            const value = method._currentFocus;
            delete method._currentFocus;
            method._currentFocus = value;
        }
        this._watchingFocus = false;
        if (this._focusIdle) {
            GLib.source_remove(this._focusIdle);
            this._focusIdle = 0;
        }
    }

    _queueFocusCheck() {
        if (this._focusIdle)
            return;
        this._focusIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._focusIdle = 0;
            this._checkFocus();
            return GLib.SOURCE_REMOVE;
        });
        GLib.Source.set_name_by_id(this._focusIdle, '[touch-keyboard-plus] focus');
    }

    /** Opens the keyboard when an application's text field gains focus; hiding it lasts until the focus moves. */
    _checkFocus() {
        const focus = Main.inputMethod?.currentFocus ?? null;
        let focused = false;
        try {
            focused = !!focus?.is_focused();
        } catch {}
        const gained = focused && (focus !== this._lastFocus || !this._lastFocused);
        this._lastFocus = focus;
        this._lastFocused = focused;

        const keyboard = Main.keyboard?.keyboardActor;  // only there while the keyboard is available
        if (!gained || !keyboard || keyboard.visible || Main.overview.visible)
            return;
        if ((Main.inputMethod.content_hints & Clutter.InputContentHintFlags.INHIBIT_OSK) !== 0)
            return;
        keyboard.open(Main.layoutManager.focusIndex);
    }
}
