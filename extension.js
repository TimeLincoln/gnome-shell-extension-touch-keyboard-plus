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
//   Keyboard.prototype._setCurrentLevelLatched locked capitals: Shift and Caps Lock in the accent color
//   Key.prototype._init / _makeKey     symbol hints, the long-press delay, long press types the symbol
//   KeyboardController.prototype.toggleDelete  Backspace as a real key press (GNOME's is ignored by some terminals)
//   KeyboardController.prototype.commit / keyvalPress / keyvalRelease  typing into the emoji search while it is open
//   Keyboard.prototype._setEmojiActive  ends the emoji search when the panels switch
//   Keyboard.prototype._updateCurrentPageVisible  the emoji panel over the letters only (blocks stay)
//   Main.keyboard._lastDeviceIsTouchscreen and ._seat (instance fields)
//                                      when the keyboard is available (the manager's signal handlers are bound
//                                      to the original _syncEnabled, so it is these it consults that change)
//   Keyboard._suggestions.add / clear / setVisible (instance) GNOME's suggestion strip, with the FUTO Swipe credit
// Swipe typing: a Clutter.PanGesture on the letter pages, and the optional touch-keyboard-plus-swipe program.
// Cursor movement: a horizontal Clutter.PanGesture on the space key.
// Main.inputMethod 'surrounding-text-set': the word at the cursor is looked up (Enchant, ranked by the helper).
// Key, KeyContainer, AspectContainer and KeyboardController are not exported; they are taken from a live keyboard's actors.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as KeyboardUI from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as InputSourceManager from 'resource:///org/gnome/shell/ui/status/keyboard.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

// Gboard's long-press symbols, by position in the three letter rows
const HINTS = [
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'],
    ['@', '#', '$', '_', '&', '-', '+', '(', ')'],
    ['*', '"', "'", ':', ';', '!', '?'],
];
// The number pad, top to bottom, as two sets of keys in the same places: Num Lock on, and Num Lock off (a PC
// keypad's navigation keys, arrows as an inverted T, and Fn: F1 to F12). Keys as in GNOME's layout files.
const NUMPAD_ON = [
    [{strings: ['7']}, {strings: ['8']}, {strings: ['9']}],
    [{strings: ['4']}, {strings: ['5']}, {strings: ['6']}],
    [{strings: ['1']}, {strings: ['2']}, {strings: ['3']}],
    [{strings: ['+']}, {strings: ['0']}, {strings: ['.']}],
];
const NUMPAD_OFF = [
    [{keyval: '0xff50', label: 'Home'}, {keyval: '0xff63', label: 'Ins'}, {keyval: '0xff55', label: 'PgUp'}],
    [{keyval: '0xff57', label: 'End'}, {keyval: '0xffff', label: 'Del'}, {keyval: '0xff56', label: 'PgDn'}],
    [{keyval: '0xff61', label: 'PrtSc'}, {keyval: '0xff52', iconName: 'go-up-symbolic'}, {action: 'functionKeys', label: 'Fn'}],
    [
        {keyval: '0xff51', iconName: 'go-previous-symbolic'},
        {keyval: '0xff54', iconName: 'go-down-symbolic'},
        {keyval: '0xff53', iconName: 'go-next-symbolic'},
    ],
];
// The Fn key's picker: F1 to F12, two rows of six
const FUNCTION_KEYS = Array.from({length: 12}, (_, i) => ({label: `F${i + 1}`, keyval: Clutter.KEY_F1 + i}));
let numLock = false;  // the number pad's Num Lock (the num-lock setting): digits when on, navigation keys when off
const numpadKeys = new Set();  // the number pad's keys (all levels), shown as Num Lock has it
const numLockToggles = new Set();  // the switches above the number pad (one per level)
let creditShown = false;  // "Powered by FUTO Swipe": swipe typing is available and the strip is empty

/** The switch was tapped: remembered in the num-lock setting, which shows it (_onSettingChanged). */
function toggleNumLock() {
    ext?._settings.set_boolean('num-lock', !numLock);
}

function syncNumLock() {
    numLock = ext?._settings.get_boolean('num-lock') ?? false;
    for (const key of numpadKeys)
        key.visible = key._tkp.numLockOn === numLock;
    for (const toggle of numLockToggles)
        toggle._tkpSwitch.state = numLock;
}

const stripEnds = new Set();  // each page's end of the suggestion strip (addStripEnd)
const swipeCredits = new Set();  // "Powered by FUTO Swipe" on each page, shown by syncSwipeCredit

/**
 * The end of GNOME's suggestion strip, for a page (placed by KeyGridLayout, in the strip's row): "Powered by FUTO
 * Swipe", and with a number pad the small Num Lock switch. In one box, so they line up.
 */
function addStripEnd(page, numpad) {
    const end = new St.BoxLayout({style_class: 'tkp-strip-end'});
    end._tkpStripEnd = true;
    end.visible = !Main.keyboard?.keyboardActor?._tkpSearch?.active;
    stripEnds.add(end);
    end.connect('destroy', () => stripEnds.delete(end));
    const credit = new St.Label({
        text: 'Powered by FUTO Swipe', style_class: 'tkp-swipe-credit', y_align: Clutter.ActorAlign.CENTER,
        visible: creditShown,
    });
    credit.connect('destroy', () => swipeCredits.delete(credit));
    swipeCredits.add(credit);
    end.add_child(credit);
    if (numpad) {
        const toggleSwitch = new PopupMenu.Switch(numLock);
        // Shown only: GNOME's switch takes touches itself (its handle is dragged), which the button must get
        toggleSwitch.reactive = false;
        const box = new St.BoxLayout({style_class: 'tkp-numlock-box'});
        box.add_child(new St.Label({text: 'Num Lock', y_align: Clutter.ActorAlign.CENTER}));
        box.add_child(toggleSwitch);
        const toggle = new St.Button({style_class: 'tkp-numlock-toggle', child: box, can_focus: false,
            y_align: Clutter.ActorAlign.CENTER});
        toggle._tkpSwitch = toggleSwitch;
        toggle.connect('clicked', () => toggleNumLock());
        toggle.connect('destroy', () => numLockToggles.delete(toggle));
        numLockToggles.add(toggle);
        end.add_child(toggle);
    }
    page.add_child(end);
}
// The extra keys, top to bottom: they work like a hardware keyboard's (down while touched, up when lifted)
const EXTRA_KEYS = [['0xff1b', 'Esc'], ['0xffe3', 'Ctrl'], ['0xffeb', 'Super'], ['0xffe9', 'Alt']];
const MODIFIER_KEYVALS = new Set([0xffe3, 0xffeb, 0xffe9]);
const heldModifiers = new Set();  // extra keys' Ctrl, Super, Alt that are down: other keys then send key presses
const searchKeysTaken = new Set();  // keys pressed into the emoji search: their release is not sent either

/** An extra key goes down (touched) or up (lifted), as on a hardware keyboard. */
function pressExtraKey(keyboard, keyval, down) {
    const controller = keyboard?._keyboardController;
    if (MODIFIER_KEYVALS.has(keyval)) {
        if (down)
            heldModifiers.add(keyval);
        else
            heldModifiers.delete(keyval);
    }
    if (down)
        controller?.keyvalPress(keyval);
    else
        controller?.keyvalRelease(keyval);
    if (keyval === Clutter.KEY_Super_L) {
        if (down) {
            superAlone = true;
        } else if (superAlone) {
            superAlone = false;
            overlayKeyIfMissed();
        }
    }
}

let superAlone = false;  // the extra keys' Super is down and no other key has been used with it

// Locking Ctrl, Super and Alt (the extra keys): held for the long-press delay with no other key used meanwhile, one
// stays down when let go, so that a mouse can click the rest of a combination; the next key releases it (as GNOME's
// Sticky Keys do), or clicking it again. Another key used while it is held makes a combination: it is let go then.
let keysUsed = 0;  // other keys sent so far
const lockedModifiers = new Set();  // the extra keys locked down: each has _tkpReleaseLock()

/** A key other than Ctrl, Super or Alt was let go: locked modifiers are let go after it. */
function releaseLockedModifiers(keyval) {
    if (MODIFIER_KEYVALS.has(keyval))
        return;
    for (const key of [...lockedModifiers])
        key._tkpReleaseLock();
}

/** Another key was used while Super was held: Super's release is not "Super alone" (the overview). */
function keyUsedWithSuper(keyval) {
    if (keyval !== Clutter.KEY_Super_L)
        superAlone = false;
}

/**
 * Super tapped alone: GNOME's overlay key action (the overview). GNOME does it itself only when nothing else
 * happens between Super's press and release, and lifting the finger off the key is something else; so if it has
 * not done it shortly after the release, it is asked to.
 */
function overlayKeyIfMissed() {
    cancelOverlayKeyWait();
    let done = false;
    overlayKeySignalId = global.display.connect('overlay-key', () => {
        done = true;
    });
    overlayKeyTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
        overlayKeyTimeoutId = 0;
        global.display.disconnect(overlayKeySignalId);
        overlayKeySignalId = 0;
        if (!done)
            global.display.emit('overlay-key');
        return GLib.SOURCE_REMOVE;
    });
}

let overlayKeySignalId = 0;  // overlayKeyIfMissed waiting for GNOME's own overlay key action
let overlayKeyTimeoutId = 0;

/** Stops overlayKeyIfMissed's wait (disable()). */
function cancelOverlayKeyWait() {
    if (overlayKeyTimeoutId)
        GLib.source_remove(overlayKeyTimeoutId);
    overlayKeyTimeoutId = 0;
    if (overlayKeySignalId)
        global.display.disconnect(overlayKeySignalId);
    overlayKeySignalId = 0;
}

/** The blocks beside the letters, with their settings: their keys are sized on their own. */
const BLOCKS = {
    'numpad': {width: 'numpad-key-width', gap: 'numpad-gap'},
    'extra-keys': {width: 'extra-keys-key-width', gap: 'extra-keys-gap'},
};
const DEFAULT_BLOCK_ORDER = ['extra-keys', 'letters', 'numpad'];

/** The blocks left to right: the setting, or the default if it does not list each block once. */
function blockOrder() {
    const order = ext?._settings.get_strv('block-order') ?? [];
    const known = [...Object.keys(BLOCKS), 'letters'];
    const valid = order.length === known.length && known.every(name => order.includes(name));
    return valid ? order : DEFAULT_BLOCK_ORDER;
}

/**
 * Places keys at fractional grid positions, rounding only each key's edges. Clutter.GridLayout (what the stock
 * KeyContainer uses) works in whole columns, so keys narrower or wider than half-key steps would need hundreds of
 * columns, and it gives the pixels left over to the first ones: the keys would grow narrower to the right.
 *
 * The blocks beside the letters (the number pad, the extra keys) are sized on their own: their keys are a
 * percentage of GNOME's key width (a key as wide as a row is tall), with a gap measured the same way on their side
 * towards the letters, in the order block-order gives. The letters take the rest of the width the page is given.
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
        this._cells.set(child, {left, top, width, height, block: child._tkp?.block ?? null});
        this._container.add_child(child);
        this.layout_changed();
    }

    /** The occupied grid (KeyContainer numbers its rows from 1, so it is measured from the first used one). */
    _extent(container) {
        let first = Infinity, last = 0, letters = 0, minHeight = 0;
        const blocks = {};
        for (const child of container.get_children()) {
            const cell = this._cells.get(child);
            if (!cell)
                continue;
            first = Math.min(first, cell.top);
            last = Math.max(last, cell.top + cell.height);
            if (cell.block) {
                const block = blocks[cell.block] ??= {start: Infinity, end: 0};
                block.start = Math.min(block.start, cell.left);
                block.end = Math.max(block.end, cell.left + cell.width);
            } else {
                letters = Math.max(letters, cell.left + cell.width);
            }
            minHeight = Math.max(minHeight, child.get_preferred_height(-1)[0] / cell.height);
        }
        if (first === Infinity)
            return {first: 0, rows: 0, letters: 0, blocks: {}, minHeight: 0};
        return {first, rows: last - first, letters, blocks, minHeight};
    }

    /**
     * The blocks in order, each with its pixels per grid unit and gap: [{name, start, columns, unit, gap}], the
     * letters as {name: 'letters'}; and GNOME's pixels per grid unit (from the height).
     */
    _parts(extent, height, evenGap = this._evenGap) {
        const gnome = height / extent.rows;
        const settings = ext?._settings;
        const parts = [];
        for (const name of blockOrder()) {
            if (name === 'letters') {
                parts.push({name});
                continue;
            }
            const block = extent.blocks[name];
            if (!block)
                continue;
            parts.push({
                name, start: block.start, columns: block.end - block.start,
                unit: gnome * (settings?.get_int(BLOCKS[name].width) ?? 100) / 100,
                // In keys: 2 grid units each. Even spacing (evenLayout) sets one gap for all blocks.
                gap: evenGap ?? gnome * 2 * (settings?.get_int(BLOCKS[name].gap) ?? 40) / 100,
            });
        }
        return {gnome, parts};
    }

    /** The page has blocks beside the letters (the number pad, the extra keys). */
    hasBlocks() {
        return Object.keys(this._extent(this._container).blocks).length > 0;
    }

    /** The letters' columns, in keys. */
    lettersColumns() {
        return this._extent(this._container).letters / 2;  // KeyContainer: 2 grid units per key
    }

    /** Hides (or shows again) the letters area's keys: the emoji panel takes their place. */
    setLettersHidden(hidden) {
        for (const child of this._container.get_children()) {
            const cell = this._cells.get(child);
            if (cell && !cell.block)
                child.visible = !hidden;
        }
    }

    /** Pixels taken by the blocks beside the letters, with their gaps. */
    _fixedWidth(parts) {
        return parts.reduce((sum, part) => sum + (part.name === 'letters' ? 0 : part.gap + part.columns * part.unit), 0);
    }

    /** The page's width for its height, with letter keys at `percent` of GNOME's key width. */
    /**
     * Even spacing: the width left beside the keys split so that the screen's edges and the gaps between the blocks
     * look the same, measured between the keys as drawn (each is inset by `padding`, its container's). The gap
     * settings are not used. Sets the gap used from now on (or clears it, given no total width) and returns
     * {width, edge}: the keys' width with the gaps, and the space left at each side; or null.
     */
    evenLayout(height, percent, totalWidth, padding) {
        const previous = this._evenGap ?? null;
        this._evenGap = null;
        const extent = this._extent(this._container);
        if (!extent.rows || !totalWidth) {
            if (previous !== null)
                this.layout_changed();
            return null;
        }
        const {gnome, parts} = this._parts(extent, height, null);
        const blocks = parts.filter(part => part.name !== 'letters');
        const content = extent.letters * gnome * percent / 100 +
            blocks.reduce((sum, part) => sum + part.columns * part.unit, 0);
        const spaces = parts.length + 1;  // the edges and the gaps
        const free = totalWidth - content;
        // Seen between key faces: an edge is edge + padding, a gap is gap + 2 × padding
        const seen = (free + 2 * padding * parts.length) / spaces;
        const gap = Math.max(0, seen - 2 * padding);
        const width = content + blocks.length * gap;
        if (width > totalWidth)
            return null;
        this._evenGap = gap;
        if (Math.abs(gap - (previous ?? -1)) > 0.5)
            this.layout_changed();
        return {width, edge: (totalWidth - width) / 2};
    }

    widthFor(height, percent) {
        const extent = this._extent(this._container);
        if (!extent.rows)
            return 0;
        const {gnome, parts} = this._parts(extent, height);
        return extent.letters * gnome * percent / 100 + this._fixedWidth(parts);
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
        const {parts} = this._parts(extent, box.get_height());
        const letter = Math.max(1, box.get_width() - this._fixedWidth(parts)) / extent.letters;
        // Left to right; a block's gap is on its side towards the letters
        const lettersAt = parts.findIndex(part => part.name === 'letters');
        const x = {};
        let at = 0;
        parts.forEach((part, index) => {
            if (part.name === 'letters') {
                x.letters = at;
                at += extent.letters * letter;
                return;
            }
            if (index > lettersAt)
                at += part.gap;
            x[part.name] = at;
            at += part.columns * part.unit;
            if (index < lettersAt)
                at += part.gap;
        });
        const byName = Object.fromEntries(parts.map(part => [part.name, part]));
        for (const child of container.get_children()) {
            if (child === container._tkpEmojiPanel) {  // over the letters, beside the other blocks
                const childBox = new Clutter.ActorBox();
                childBox.set_origin(Math.round(x.letters), 0);
                childBox.set_size(Math.round(extent.letters * letter), box.get_height());
                child.allocate(childBox);
                continue;
            }
            if (child._tkpStripEnd) {
                // In GNOME's suggestion strip, above the page: ending over the number pad's right edge, else the
                // page's
                const [, w] = child.get_preferred_width(-1);
                const [, h] = child.get_preferred_height(w);
                const right = byName.numpad ? Math.round(x.numpad + byName.numpad.columns * byName.numpad.unit)
                    : Math.round(at);
                const childBox = new Clutter.ActorBox();
                childBox.set_origin(right - w, Math.round(stripMiddle(container) - h / 2));
                childBox.set_size(w, h);
                child.allocate(childBox);
                continue;
            }
            const cell = this._cells.get(child);
            if (!cell)
                continue;
            const part = cell.block ? byName[cell.block] : null;
            const left = part ? x[part.name] + (cell.left - part.start) * part.unit : x.letters + cell.left * letter;
            const right = part ? left + cell.width * part.unit : x.letters + (cell.left + cell.width) * letter;
            const x1 = Math.round(left);
            const y1 = Math.round((cell.top - extent.first) * height);
            const childBox = new Clutter.ActorBox();
            childBox.set_origin(x1, y1);
            childBox.set_size(Math.round(right) - x1, Math.round((cell.top - extent.first + cell.height) * height) - y1);
            child._tkpBottomRow = cell.top + cell.height >= extent.first + extent.rows;  // KeyButton: reaches below
            child.allocate(childBox);
        }
    }
});

/**
 * The emoji panel over the letters area only, when the page has a number pad or extra keys: they stay, as the
 * symbol key leaves them. Moved into the page (allocated by KeyGridLayout) while the panel is shown.
 */
function placeEmojiPanel(keyboard) {
    const page = keyboard._currentPage;
    const selection = keyboard._emojiSelection;
    if (!page || !selection)
        return false;
    const grid = page.layout_manager instanceof KeyGridLayout ? page.layout_manager : null;
    if (!grid?.hasBlocks()) {
        restoreEmojiPanel(keyboard);
        return false;
    }
    if (!keyboard._emojiActive) {
        restoreEmojiPanel(keyboard);
        page.visible = true;
        return true;
    }
    for (const other of Object.values(keyboard._layers ?? {})) {
        if (other !== page && other._tkpEmojiPanel)
            restoreEmojiPanel(keyboard);
    }
    if (selection.get_parent() !== page) {
        selection.get_parent()?.remove_child(selection);
        page.add_child(selection);
        page._tkpEmojiPanel = selection;
    }
    grid.setLettersHidden(true);
    page.visible = true;
    selection.setRatio(...page.getRatio());
    return true;
}

/** The emoji panel back where GNOME keeps it (over the whole keys area), and every page's letters shown. */
function restoreEmojiPanel(keyboard) {
    const selection = keyboard?._emojiSelection;
    const container = keyboard?._aspectContainer;
    for (const page of Object.values(keyboard?._layers ?? {})) {
        if (page.layout_manager instanceof KeyGridLayout)
            page.layout_manager.setLettersHidden(false);
        delete page._tkpEmojiPanel;
    }
    if (selection && container && selection.get_parent() !== container) {
        selection.get_parent()?.remove_child(selection);
        container.add_child(selection);
        if (keyboard._currentPage)
            selection.setRatio(...keyboard._currentPage.getRatio());
    }
}

/** The user asks to hide the keyboard (hide key, panel button): not one of the requests it ignores (close). */
function closeAsked(keyboard) {
    if (!keyboard)
        return;
    keyboard._tkpCloseAsked = true;
    delete keyboard._tkpOverviewKeep;
}

/** The middle of GNOME's suggestion strip, in `page`'s coordinates (above it: negative). */
function stripMiddle(page) {
    const keyboard = Main.keyboard?.keyboardActor;
    const strip = keyboard?._suggestions;
    if (!strip || !keyboard.contains(page))
        return -30;
    const top = page.apply_relative_transform_to_point(keyboard, new Graphene.Point3D({x: 0, y: 0, z: 0})).y;
    return strip.y + strip.height / 2 - top;
}

const BOTTOM_MARGIN = 12;  // logical pixels below the keys (scaled with the display)

/**
 * A key's button, touched (or clicked) in the space around it too: the space between keys belongs to the nearest
 * key, as on Gboard, while only the key itself is drawn. Its picking area reaches out by the padding of its key
 * container (half the space between two keys), so that neighbors meet halfway.
 */
const KeyButton = GObject.registerClass(class TkpKeyButton extends St.Button {
    /**
     * The button's box with its container's padding around it, in its own coordinates; in the bottom row, the
     * margin below the keys too (a thumb hitting low, the space bar most of all).
     */
    _reach() {
        const box = this.get_allocation_box();
        const container = this.get_parent();
        const node = container?.get_theme_node ? container.get_theme_node() : null;
        const pad = side => node ? node.get_padding(side) : 0;
        const below = container?._tkpBottomRow
            ? BOTTOM_MARGIN * St.ThemeContext.get_for_stage(global.stage).scale_factor : 0;
        return new Clutter.ActorBox({
            x1: -pad(St.Side.LEFT), y1: -pad(St.Side.TOP),
            x2: box.get_width() + pad(St.Side.RIGHT), y2: box.get_height() + pad(St.Side.BOTTOM) + below,
        });
    }

    vfunc_pick(context) {
        super.vfunc_pick(context);
        if (this.reactive && this.mapped)
            this.pick_box(context, this._reach());
    }

    // Picking skips actors whose paint volume misses the point: it covers the reach too
    vfunc_get_paint_volume(volume) {
        if (!super.vfunc_get_paint_volume(volume))
            return false;
        const reach = this._reach();
        const origin = volume.get_origin();
        const x1 = Math.min(origin.x, reach.x1), y1 = Math.min(origin.y, reach.y1);
        const x2 = Math.max(origin.x + volume.get_width(), reach.x2);
        const y2 = Math.max(origin.y + volume.get_height(), reach.y2);
        volume.set_origin(new Graphene.Point3D({x: x1, y: y1, z: origin.z}));
        volume.set_width(x2 - x1);
        volume.set_height(y2 - y1);
        return true;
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
// types the selected one. The number pad's Fn key opens one as a grid (F1 to F12): nothing is selected until the
// finger reaches it, and releasing elsewhere sends nothing.

let picker = null;  // {actor, cells, strings, keyvals, selected, key, destroyId}


/**
 * Opens the picker over `key`: `strings` to type, in a row; or with `keyvals`, keys to press, in rows of
 * `columns`, labeled with `strings`.
 */
function openPicker(key, button, strings, gesture, {keyvals = null, columns = strings.length} = {}) {
    closePicker();
    hidePreview();
    const page = key.get_parent();
    const [bx, by] = button.get_transformed_position();
    const [bw, bh] = button.get_transformed_size();
    // A cell is GNOME's key size (a key as wide as a row is tall), whatever the key width setting
    const cell = page?._nRows ? page.height / page._nRows : bh;
    const grid = !!keyvals;
    const actor = new St.BoxLayout({style_class: 'tkp-picker', orientation: Clutter.Orientation.VERTICAL});
    let row = null;
    const cells = strings.map((text, index) => {
        if (index % columns === 0) {
            row = new St.BoxLayout();
            actor.add_child(row);
        }
        const label = new St.Label({
            text, style_class: grid ? 'tkp-picker-cell tkp-picker-key' : 'tkp-picker-cell',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER,
        });
        const box = new St.Bin({style_class: 'tkp-picker-item', child: label, width: cell,
            height: grid ? Math.round(bh * 0.75) : bh});
        row.add_child(box);
        return box;
    });
    addOverlay(actor);
    const [, width] = actor.get_preferred_width(-1);
    const [, height] = actor.get_preferred_height(-1);
    const monitor = Main.layoutManager.keyboardMonitor ?? Main.layoutManager.primaryMonitor;
    // The first cell above the key, the others to its right; to its left where the screen ends. A grid: centered.
    let x = grid ? bx + (bw - width) / 2 : bx + (bw - cell) / 2;
    if (!grid && x + width > monitor.x + monitor.width)
        x = bx + (bw + cell) / 2 - width;
    x = Math.max(monitor.x, Math.min(x, monitor.x + monitor.width - width));
    actor.set_position(Math.round(x), Math.round(Math.max(monitor.y, by - height - 6)));
    Main.layoutManager.uiGroup.set_child_above_sibling(actor, null);
    // The first symbol nearest the key: reversed when the row extends to the left
    const reversed = !grid && x + width / 2 < bx + bw / 2 && strings.length > 1;
    if (reversed) {
        for (const box of [...cells].reverse())
            row.set_child_above_sibling(box, null);
    }
    // Sliding to another symbol must not cancel the press (its threshold is restored when the picker closes)
    picker = {actor, cells, strings, keyvals, selected: -1, key, gesture, threshold: gesture.get_cancel_threshold()};
    gesture.set_cancel_threshold(-1);
    if (!grid)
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
        const [px, py] = gesture.get_point_event(0)?.get_coords() ?? [];
        if (typeof px === 'number')
            selectCell(grid ? cellUnder(px, py) : cellAt(px));
        return GLib.SOURCE_CONTINUE;
    });
}

function selectCell(index) {
    if (!picker || index === picker.selected)
        return;
    picker.cells[picker.selected]?.remove_style_pseudo_class('selected');
    picker.selected = index;
    picker.cells[index]?.add_style_pseudo_class('selected');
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

/** The grid cell under the finger, or -1 (off the picker: nothing is sent). */
function cellUnder(x, y) {
    return picker.cells.findIndex(box => {
        const [left, top] = box.get_transformed_position();
        const [width, height] = box.get_transformed_size();
        return x >= left && x < left + width && y >= top && y < top + height;
    });
}

/** Types the selected symbol or presses the selected key (the key's own release does nothing: _tkpLongPressed). */
function commitPicker() {
    if (!picker)
        return;
    const {key, strings, keyvals, selected} = picker;
    closePicker();
    if (selected < 0)
        return;
    if (keyvals) {
        const controller = keyboardOf(key)?._keyboardController;
        keyUsedWithSuper(keyvals[selected]);
        controller?.keyvalPress(keyvals[selected]);
        controller?.keyvalRelease(keyvals[selected]);
    } else {
        key.emit('commit', strings[selected]);
    }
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

/** GNOME Shell's own JSON resource (an OSK layout, the emoji list): from memory, no file access. */
function shellResourceJson(path) {
    const bytes = Gio.resources_lookup_data(`/org/gnome/shell/${path}`, Gio.ResourceLookupFlags.NONE);
    return JSON.parse(new TextDecoder().decode(bytes.toArray()));
}

function loadModel(name) {
    try {
        return shellResourceJson(`osk-layouts/${name}.json`);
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

/**
 * Gboard's tablet symbol pages (?123, and =\< for more) and its number page (1234), from GNOME's US symbol levels:
 * the same key widths as the letters (12.5 keys), a key to the other symbol page where the letters have Caps Lock,
 * ABC on both sides of the bottom row and hide at its end. The number page also has the number pad's navigation keys
 * (as with Num Lock off), whether or not the number pad is shown. Each symbol keeps GNOME's long-press alternatives
 * where it has them.
 */
function gboardSymbolLevels(model) {
    const opt = model.levels.find(level => level.level === 'opt');
    const more = model.levels.find(level => level.level === 'opt+shift');
    if (!opt || !more || model.levels.some(level => level.level === 'numbers'))
        return;
    const stock = [...opt.rows.flat(), ...more.rows.flat()];
    const find = test => stock.find(test);
    const remove = find(k => k.action === 'delete');
    const enter = find(k => k.keyval === '0xff0d');
    const space = find(k => isCharacter(k) && k.strings[0] === ' ');
    const hide = find(k => k.action === 'hide');
    if (!remove || !enter || !space || !hide)
        return;
    const alternatives = new Map();
    for (const k of stock.filter(isCharacter))
        alternatives.set(k.strings[0], alternatives.get(k.strings[0]) ?? k.strings);
    const copy = (k, width) => ({...k, strings: k.strings && [...k.strings], width, leftOffset: 0});
    const character = (c, width = 1) => ({strings: [...(alternatives.get(c) ?? [c])], width, leftOffset: 0});
    const toLevel = (label, level, width) => ({action: 'levelSwitch', label, level, width, leftOffset: 0});
    const arrow = (keyval, iconName) => {
        const k = {keyval, iconName, width: 1, leftOffset: 0};
        tag(k, {holdRepeat: true});
        return k;
    };
    // Where the letters have Caps Lock: Gboard switches to the other symbol page there
    const otherPage = level => ({action: 'levelSwitch', iconName: 'osk-caps-lock-symbolic', level, width: 1.5,
        leftOffset: 0});
    const enterKey = width => {
        const k = copy(enter, width);
        tag(k, {className: 'tkp-enter-key'});
        return k;
    };
    const bottom = (middle, toggle) => [
        toLevel('ABC', 'default', 1.5), toggle, ...middle,
        arrow('0xff51', 'go-previous-symbolic'), arrow('0xff53', 'go-next-symbolic'), toLevel('ABC', 'default', 1),
        copy(hide, 1),
    ];
    const tab = () => ({keyval: '0xff09', label: '\u21e5', width: 1.25, leftOffset: 0});
    const symbols = (top, middle, third, toggle, other) => [
        [tab(), ...[...top].map(c => character(c)), copy(remove, 1.25)],
        [otherPage(other), ...[...middle].map(c => character(c)), enterKey(2)],
        [toggle, ...[...third].map(c => character(c))],
        bottom([copy(space, 5.5)], toLevel('1234', 'numbers', 1.5)),
    ];
    opt.rows = symbols('1234567890', '@#$_&-+()', '*"\':;!?,./', toLevel('=\\<', 'opt+shift', 2), 'opt+shift');
    more.rows = symbols('~`|•√π÷×§Δ', '£¢€¥^°={}', '%©®™✓[]<>\\', toLevel('?123', 'opt', 2), 'opt');
    // The number page: Gboard's symbols, the number pad's Num Lock off keys (in its arrangement), then the digits
    // as on a phone (1 2 3 at the top), all one key wide
    const nav = NUMPAD_OFF.map(keys => keys.map(key => {
        const k = {...key, width: 1, leftOffset: 0};
        tag(k, {holdRepeat: !!k.keyval && k.keyval !== '0xff61', functionKeys: k.action === 'functionKeys'});
        return k;
    }));
    const chars = text => [...text].map(c => character(c));
    model.levels.push({level: 'numbers', mode: 'locked', rows: [
        [...chars('():'), ...nav[0], ...chars('123+-'), copy(remove, 1.5)],
        [...chars('!?;'), ...nav[1], ...chars('456*/'), enterKey(1.5)],
        [...chars('#$%'), ...nav[2], ...chars('789=&'), {...tab(), width: 1.5}],
        [toLevel('ABC', 'default', 1.5), toLevel('!?#', 'opt', 1.5), ...nav[3], ...chars(',0.'),
            copy(space, 2.5), copy(hide, 1)],
    ]});
}

/** Changes a stock layout model as the settings ask. */
function transformModel(model, {hints, numpad, extraKeys, multipleSources}) {
    gboardSymbolLevels(model);
    for (const level of model.levels) {
        if (level.level === 'default' || level.level === 'shift') {
            tabletLevel(level, multipleSources);
            if (hints) {
                level.rows.slice(0, 3).forEach((row, index) => {
                    row.filter(isCharacter).filter(k => k.strings[0] !== ',' && k.strings[0] !== '.')
                        .forEach((key, position) => addHint(key, HINTS[index][position]));
                });
            }
        }
        // The number pad and the extra keys on every level (the symbols too): only the letters area changes
        if (numpad && level.rows.length === 4) {
            const width = Math.max(...level.rows.map(rowWidth));
            level.rows.forEach((row, index) => {
                // Sized and spaced by KeyGridLayout, independently of the letter keys
                // Both sets in the same places: the second steps back over the first
                const on = NUMPAD_ON[index].map(key => ({...key, strings: key.strings && [...key.strings]}));
                const off = NUMPAD_OFF[index].map(key => ({...key, strings: key.strings && [...key.strings]}));
                on[0].leftOffset = width - rowWidth(row);
                off[0].leftOffset = -rowWidth(on) + on[0].leftOffset;
                on.forEach(key => tag(key, {numpad: true, numLockOn: true, block: 'numpad'}));
                off.forEach(key => tag(key, {numpad: true, numLockOn: false, block: 'numpad',
                    // Held like the arrows (repeated by the app), except Print Screen; Fn opens its picker
                    holdRepeat: !!key.keyval && key.keyval !== '0xff61', functionKeys: key.action === 'functionKeys'}));
                const digits = [...on, ...off];
                row.push(...digits);
            });
        }
        if (extraKeys && level.rows.length === 4) {
            // After the other keys in the model; KeyGridLayout places the block where block-order says
            const width = Math.max(...level.rows.map(rowWidth));
            level.rows.forEach((row, index) => {
                const [keyval, label] = EXTRA_KEYS[index];
                const key = {keyval, label, width: 1, leftOffset: width - rowWidth(row)};
                tag(key, {block: 'extra-keys', physical: true, className: 'tkp-extra-key'});
                row.push(key);
            });
        }
    }
    return model;
}

// ---- emoji search (Gboard-style): a search bar on the emoji panel; typing filters by name and keyword --------

const IBUS_EMOJI_DICT = '/usr/share/ibus/dicts/emoji-en.dict';
const MAX_RESULTS = 60;
let emojiIndex = null;  // [{char, name, keywords: [lowercase words], order}]
let emojiKeywords = null;  // char -> keywords, once IBus's dictionary has been read
let emojiKeywordsCancellable = null;  // reading it

/**
 * Reads IBus's English emoji dictionary (CLDR annotations: "happy" finds 😀) in the background, once; when it is
 * read, the index gets its keywords and an open search is updated. Until then, or without it, names are searched.
 */
function loadEmojiKeywords() {
    if (emojiKeywords || emojiKeywordsCancellable)
        return;
    const cancellable = emojiKeywordsCancellable = new Gio.Cancellable();
    Gio.File.new_for_path(IBUS_EMOJI_DICT).load_contents_async(cancellable, (file, result) => {
        const keywords = new Map();
        try {
            const [, bytes] = file.load_contents_finish(result);
            const root = GLib.Variant.new_from_bytes(new GLib.VariantType('(sqv)'), new GLib.Bytes(bytes), false);
            const list = root.get_child_value(2).get_variant();
            for (let i = 0; i < list.n_children(); i++) {
                // ('IBusEmojiData', a{sv}, emoji, n, keyword 1 … keyword n, description, category)
                const fields = list.get_child_value(i).get_variant().deepUnpack();
                const count = fields[3];
                keywords.set(fields[2], fields.slice(4, 4 + count).map(k => `${k}`.toLowerCase()));
            }
        } catch (e) {
            if (cancellable.is_cancelled())
                return;
            console.debug(`Touch Keyboard Plus: no IBus emoji keywords (${e.message}); searching names only`);
        }
        if (cancellable.is_cancelled())
            return;
        emojiKeywords = keywords;
        for (const entry of emojiIndex ?? [])
            entry.keywords = keywords.get(entry.char) ?? [];
        Main.keyboard?.keyboardActor?._tkpSearch?.refresh();
    });
}

function cancelEmojiKeywords() {
    emojiKeywordsCancellable?.cancel();
    emojiKeywordsCancellable = null;
    emojiKeywords = null;
}

/**
 * The emoji the picker offers (GNOME's list, its order), with keywords from IBus's English emoji dictionary when
 * it has been read (loadEmojiKeywords). Skin-tone variants are left out.
 */
function loadEmojiIndex() {
    loadEmojiKeywords();
    if (emojiIndex)
        return emojiIndex;
    const order = new Map();
    const names = new Map();
    try {
        for (const entry of shellResourceJson('osk-layouts/emoji.json')) {
            if (entry.name.includes('skin tone'))
                continue;
            order.set(entry.char, order.size);
            names.set(entry.char, entry.name);
        }
    } catch (e) {
        console.warn(`Touch Keyboard Plus: no emoji list: ${e.message}`);
    }
    emojiIndex = [...order.keys()].map(char => ({
        char,
        name: names.get(char).toLowerCase(),
        keywords: emojiKeywords?.get(char) ?? [],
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
 * characters such as ❤ ☺ ✈ appear in color rather than as text symbols.
 */
function withEmojiPresentation(emoji) {
    return emoji.endsWith('\uFE0F') ? emoji : `${emoji}\uFE0F`;
}

/** The search bar's hint, "Search emoji" (no icon, as on Gboard's tablets). */
function searchBarContent() {
    return new St.Label({text: 'Search emoji', style_class: 'tkp-emoji-search-bar-content',
        x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER});
}

/** A scroll view's adjustment along one axis. */
function scrollAdjustment(scroll, vertical) {
    if (vertical)
        return scroll.vadjustment ?? scroll.vscroll?.adjustment ?? scroll.get_vscroll_bar?.()?.get_adjustment?.() ?? null;
    return scroll.hadjustment ?? scroll.hscroll?.adjustment ?? scroll.get_hscroll_bar?.()?.get_adjustment?.() ?? null;
}

/**
 * Touch scrolling with momentum: a drag along the axis scrolls, and lifting the finger while moving lets it glide on
 * and slow down smoothly, as on a phone. Once the drag is
 * recognized it takes the touch, so the button under the finger is not pressed. Returns {stop}, which ends a glide
 * (also on destroy).
 */
const GLIDE_SAMPLE_US = 100000;  // the finger's speed at lift: over its last 100 ms of movement
const GLIDE_REST_US = 60000;  // the finger still this long before lifting: no glide
const GLIDE_TIME_CONSTANT_MS = 325;  // the glide slows exponentially, as Android and iOS lists do
const GLIDE_MIN_SPEED = 0.1;  // pixels per millisecond: slower flicks do not glide

function addTouchPan(scroll, vertical, onStart = null) {
    // St's own touch drag (GNOME 51) scrolls without any glide and wins over this one: it is turned off
    if ('enable_touch_scrolling' in scroll)
        scroll.enable_touch_scrolling = false;
    const pan = new Clutter.PanGesture({pan_axis: vertical ? Clutter.PanAxis.Y : Clutter.PanAxis.X});
    let start = 0, samples = [], source = 0, active = false;
    const range = adjustment => [adjustment.lower, Math.max(adjustment.lower, adjustment.upper - adjustment.page_size)];
    const stop = () => {
        if (source)
            GLib.source_remove(source);
        source = 0;
    };
    const delta = () => {
        const d = pan.get_accumulated_delta();
        return vertical ? d?.get_y?.() ?? d?.y ?? 0 : d?.get_x?.() ?? d?.x ?? 0;
    };
    /** The scroll speed at lift (pixels per millisecond, in scroll direction), from the last samples. */
    const liftSpeed = () => {
        const now = GLib.get_monotonic_time();
        const last = samples.at(-1);
        if (!last || now - last.time > GLIDE_REST_US)
            return 0;
        const first = samples.find(sample => last.time - sample.time <= GLIDE_SAMPLE_US) ?? last;
        const dt = (last.time - first.time) / 1000;
        return dt > 0 ? -(last.d - first.d) / dt : 0;
    };
    const glide = speed => {
        if (Math.abs(speed) < GLIDE_MIN_SPEED)
            return;
        const adjustment = scrollAdjustment(scroll, vertical);
        if (!adjustment)
            return;
        // Position along v0·τ·(1 − e^(−t/τ)): the distance a phone's list covers for the same flick
        const from = adjustment.value;
        const began = GLib.get_monotonic_time();
        source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
            const t = (GLib.get_monotonic_time() - began) / 1000;
            const [min, max] = range(adjustment);
            const value = Math.clamp(from + speed * GLIDE_TIME_CONSTANT_MS * (1 - Math.exp(-t / GLIDE_TIME_CONSTANT_MS)),
                min, max);
            adjustment.value = value;
            const remaining = Math.abs(speed) * Math.exp(-t / GLIDE_TIME_CONSTANT_MS);
            if (remaining < 0.01 || value === min || value === max) {
                source = 0;
                return GLib.SOURCE_REMOVE;
            }
            return GLib.SOURCE_CONTINUE;
        });
    };
    const end = () => {
        if (!active)
            return;
        active = false;
        const speed = liftSpeed();
        samples = [];
        glide(speed);
    };
    pan.connect('recognize', () => {
        stop();
        active = true;
        start = scrollAdjustment(scroll, vertical)?.value ?? 0;
        samples = [{time: GLib.get_monotonic_time(), d: delta()}];
        onStart?.();
    });
    pan.connect('pan-update', () => {
        const adjustment = scrollAdjustment(scroll, vertical);
        if (!adjustment)
            return;
        const d = delta();
        const [min, max] = range(adjustment);
        adjustment.value = Math.clamp(start - d, min, max);
        const time = GLib.get_monotonic_time();
        samples.push({time, d});
        while (samples.length > 2 && time - samples[0].time > 2 * GLIDE_SAMPLE_US)
            samples.shift();
    });
    // However the gesture ends: its end signal, else its state leaving "recognizing"
    pan.connect('end', end);
    pan.connect('notify::state', () => {
        const recognizing = Clutter.GestureState?.RECOGNIZING;
        if (recognizing !== undefined && pan.state !== recognizing)
            end();
    });
    scroll.add_action(pan);
    // A touch while it glides stops the glide (as on a phone)
    scroll.connect('captured-event', (_actor, event) => {
        const type = event.type();
        if (source && (type === Clutter.EventType.TOUCH_BEGIN || type === Clutter.EventType.BUTTON_PRESS))
            stop();
        return Clutter.EVENT_PROPAGATE;
    });
    scroll.connect('destroy', stop);
    return {stop};
}

// GNOME's emoji sections (named by their first emoji) as Gboard names them, with a symbolic icon
const EMOJI_CATEGORIES = new Map([
    ['grinning face', {name: 'Smileys & Emotions', icon: 'face-smile-symbolic'}],
    ['selfie', {name: 'People', icon: 'emoji-people-symbolic'}],
    ['monkey face', {name: 'Animals & Nature', icon: 'emoji-nature-symbolic'}],
    ['grapes', {name: 'Food & Drink', icon: 'emoji-food-symbolic'}],
    ['globe showing Europe-Africa', {name: 'Travel & Places', icon: 'emoji-travel-symbolic'}],
    ['jack-o-lantern', {name: 'Activities & Events', icon: 'emoji-activities-symbolic'}],
    ['muted speaker', {name: 'Objects', icon: 'emoji-objects-symbolic'}],
    ['ATM sign', {name: 'Symbols', icon: 'emoji-symbols-symbolic'}],
    ['chequered flag', {name: 'Flags', icon: 'emoji-flags-symbolic'}],
]);
const EMOJI_RECENTS = {name: 'Recents', icon: 'emoji-recent-symbolic'};

function emojiCategory(section) {
    return section?.first ? EMOJI_CATEGORIES.get(section.first) ?? {name: '', icon: 'face-smile-symbolic'}
        : EMOJI_RECENTS;
}

/**
 * The emoji as one scrolling grid with a title for each category, as on Gboard (GNOME's panel pages sideways).
 * Rows are only filled with keys while they are near the view: there are some 1,800 emoji.
 */
class EmojiScroller {
    constructor(selection, onSection) {
        this._selection = selection;
        this._onSection = onSection;
        // GNOME's Key is not exported: the bottom row's buttons are made from it
        this._Key = selection._sections.find(section => section.button)?.button.constructor;
        this._nCols = 0;
        this._width = 0;
        this._items = [];
        this._headers = new Map();
        this._current = null;
        this._jumping = null;
        this._box = new St.BoxLayout({style_class: 'tkp-emoji-scroller', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this.actor = new St.ScrollView({
            x_expand: true, y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            child: this._box,
        });
        this._pan = addTouchPan(this.actor, true, () => {
            this._jumping = null;
        });
        this.actor.connectObject('notify::allocation', () => this._onAllocation(), this);
        this._watchAdjustment();
    }

    _adjustment() {
        return scrollAdjustment(this.actor, true);
    }

    _watchAdjustment() {
        const adjustment = this._adjustment();
        if (!adjustment || this._watched === adjustment)
            return;
        this._watched = adjustment;
        adjustment.connectObject('notify::value', () => this._update(), 'changed', () => this._update(), this);
    }

    /** The grid's columns (its rows are sized from their width, see _applySizes). */
    setRatio(nCols) {
        nCols = Math.max(1, nCols);
        if (nCols !== this._nCols) {
            this._nCols = nCols;
            this.rebuild();
        }
    }

    /** Every category's title and rows again (the recents changed, or the columns). Scrolls back to the top. */
    rebuild() {
        for (const item of this._items)
            this._empty(item);
        this._box.destroy_all_children();
        this._items = [];
        this._headers = new Map();
        this._current = null;
        if (!this._nCols)
            return;
        for (const section of this._selection._sections) {
            if (!section.keys?.length)
                continue;
            const header = new St.Label({style_class: 'tkp-emoji-section', text: emojiCategory(section).name,
                y_align: Clutter.ActorAlign.END});
            this._box.add_child(header);
            const item = {actor: header, section, header: true, top: 0, height: 0};
            this._items.push(item);
            this._headers.set(section, item);
            for (let i = 0; i < section.keys.length; i += this._nCols) {
                const row = new St.Widget({
                    style_class: 'emoji-page', x_expand: true,
                    layout_manager: new Clutter.GridLayout({orientation: Clutter.Orientation.HORIZONTAL,
                        column_homogeneous: true, row_homogeneous: true}),
                });
                // Every row has all the columns, so the keys of a short last row are as wide as the others
                row.layout_manager.attach(new Clutter.Actor(), 0, 0, this._nCols, 1);
                this._box.add_child(row);
                this._items.push({actor: row, section, keys: section.keys.slice(i, i + this._nCols), cells: null,
                    top: 0, height: 0});
            }
        }
        this._applySizes();
        const adjustment = this._adjustment();
        if (adjustment)
            adjustment.value = adjustment.lower;
    }

    _onAllocation() {
        this._watchAdjustment();
        // The width given to the grid, never its preferred size: a scroll view prefers its content's height, so
        // sizing rows from that grew them without end (rows thousands of pixels tall)
        const width = this.actor.allocation.get_width();
        if (width > 0 && width !== this._width) {
            this._width = width;
            this._applySizes();
        }
    }

    /** Each row about two thirds as high as a column is wide, as on Gboard; a category title under half that. */
    _applySizes() {
        if (!this._width || !this._nCols || !this._items.length)
            return;
        const rowHeight = Math.round(this._width / this._nCols * 0.62);
        const headerHeight = Math.round(rowHeight * 0.4);
        let top = 0;
        for (const item of this._items) {
            item.height = item.header ? headerHeight : rowHeight;
            item.top = top;
            item.actor.set_height(item.height);
            top += item.height;
        }
        this._update();
    }

    _fill(item) {
        item.cells = [];
        const layout = item.actor.layout_manager;
        item.keys.forEach((modelKey, column) => {
            const key = new this._Key({commitString: modelKey.label}, modelKey.variants);
            key.connect('commit', (_actor, str) => this._selection.emit('emoji-selected', str));
            layout.attach(key, column, 0, 1, 1);
            item.cells.push(key);
        });
    }

    _empty(item) {
        for (const key of item.cells ?? [])
            key.destroy();
        item.cells = null;
    }

    /** Keys for the rows near the view, none for the far ones; and the category at the top of the view. */
    _update() {
        const adjustment = this._adjustment();
        if (!adjustment || !this._items.length || !this._Key)
            return;
        const view = adjustment.page_size || this.actor.allocation.get_height();
        const value = adjustment.value;
        let current = null;
        for (const item of this._items) {
            if (item.header) {
                if (item.top <= value + item.height * 0.5 || !current)
                    current = item.section;
                continue;
            }
            const bottom = item.top + item.height;
            if (!item.cells && bottom > value - view && item.top < value + 2 * view)
                this._fill(item);
            else if (item.cells && (bottom < value - 3 * view || item.top > value + 4 * view))
                this._empty(item);
        }
        if (this._jumping || current === this._current)
            return;
        this._current = current;
        this._onSection(current);
    }

    /** A category's tab: scrolls so that its title is at the top (as far as the end of the list allows). */
    jumpTo(section) {
        const header = this._headers.get(section);
        const adjustment = this._adjustment();
        if (!header || !adjustment)
            return;
        this._pan.stop();
        this._jumping = section;
        this._current = section;
        this._onSection(section);
        const target = Math.clamp(header.top, adjustment.lower, Math.max(adjustment.lower,
            adjustment.upper - adjustment.page_size));
        const done = () => {
            if (this._jumping === section)
                this._jumping = null;
            this._update();
        };
        if (adjustment.ease) {
            adjustment.ease(target, {duration: 300, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: done});
        } else {
            adjustment.value = target;
            done();
        }
    }

    destroy() {
        this._pan.stop();
        this._watched?.disconnectObject(this);
        this._watched = null;
        this.actor.disconnectObject(this);
        this._items = [];
        this.actor.destroy();
        this.actor = null;
        this._box = null;
    }
}

/** The search bar on a keyboard's emoji panel, and the search strip shown above the letter keys while searching. */
class EmojiSearch {
    constructor(keyboard) {
        this._keyboard = keyboard;
        this.active = false;
        this._query = '';

        // Gboard's tablet layout: a rail (the emoji mode, ABC back to the letters, hide), a column with back, the
        // search bar and the categories, and the grid with its section title beside them. GNOME's bottom row of
        // keys is not shown, and the panel takes its row.
        const selection = keyboard._emojiSelection;
        const toLetters = () => selection?.emit('toggle');
        const hideKeyboard = () => {
            closeAsked(keyboard);
            selection?.emit('close-request');
        };

        this._rail = new St.BoxLayout({style_class: 'tkp-emoji-rail', orientation: Clutter.Orientation.VERTICAL, y_expand: true});
        const mode = new St.Button({
            style_class: 'tkp-emoji-rail-button tkp-emoji-rail-current', can_focus: false, reactive: false,
            child: new St.Icon({icon_name: 'osk-emoji-picker-symbolic', style_class: 'tkp-emoji-rail-icon'}),
        });
        const abc = new St.Button({style_class: 'tkp-emoji-rail-button', label: 'ABC', can_focus: false});
        abc.connect('clicked', toLetters);
        const hide = new St.Button({
            style_class: 'tkp-emoji-rail-button', can_focus: false,
            child: new St.Icon({icon_name: 'osk-hide-symbolic', style_class: 'tkp-emoji-rail-icon'}),
        });
        hide.connect('clicked', hideKeyboard);
        this._rail.add_child(mode);
        this._rail.add_child(new St.Widget({y_expand: true}));
        this._rail.add_child(abc);
        this._rail.add_child(hide);

        this._head = new St.BoxLayout({style_class: 'tkp-emoji-head'});
        const lettersButton = new St.Button({
            style_class: 'tkp-emoji-topbar-button', can_focus: false,
            child: new St.Icon({icon_name: 'go-previous-symbolic'}),
        });
        lettersButton.connect('clicked', toLetters);
        this._bar = new St.Button({
            style_class: 'tkp-emoji-search-bar', can_focus: false, x_expand: true,
            child: searchBarContent(),
        });
        this._barClickedId = this._bar.connect('clicked', () => this.enter());
        this._head.add_child(lettersButton);
        this._head.add_child(this._bar);

        this._tabs = new St.BoxLayout({style_class: 'tkp-emoji-categories', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        this._tabScroll = new St.ScrollView({
            y_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            child: this._tabs,
        });
        addTouchPan(this._tabScroll, true);
        this._side = new St.BoxLayout({style_class: 'tkp-emoji-side', orientation: Clutter.Orientation.VERTICAL});
        this._side.add_child(this._head);
        this._side.add_child(this._tabScroll);

        this._content = new St.BoxLayout({style_class: 'tkp-emoji-content', orientation: Clutter.Orientation.VERTICAL});
        this._bodyLayout = new Clutter.GridLayout({orientation: Clutter.Orientation.HORIZONTAL,
            column_homogeneous: true});
        this._body = new St.Widget({style_class: 'tkp-emoji-body', layout_manager: this._bodyLayout,
            x_expand: true, y_expand: true});
        if (selection) {
            // GNOME's paged grid stays (hidden, never paged: the scrolling grid replaces it)
            const {_pagerBox: box, _emojiPager: pager, _pageIndicator: indicator} = selection;
            pager.hide();
            indicator.hide();
            pager.setCurrentPage = () => {};
            this._scroller = new EmojiScroller(selection, current => this._markTab(current));
            this._content.add_child(this._scroller.actor);
            box.insert_child_at_index(this._body, 0);

            const search = this;
            // The pager's rows span the whole panel: the bottom row is left out
            selection.setRatio = function (nCols, nRows) {
                // Over the letters only (placeEmojiPanel): as many columns as they have
                const page = keyboard._currentPage;
                if (page?._tkpEmojiPanel === this)
                    nCols = page.layout_manager.lettersColumns();
                nCols = Math.floor(nCols);
                nRows = Math.floor(nRows);
                const side = search._sideColumns(nCols);
                this._emojiPager.setRatio(Math.max(1, nCols - side), nRows - 1);
                search._scroller.setRatio(Math.max(1, nCols - side));
                this._bottomRow.setRatio(nCols, 1);
                for (const child of [this._pagerBox, this._bottomRow]) {
                    if (child.get_parent())
                        this.remove_child(child);
                }
                this._gridLayout.attach(this._pagerBox, 0, 0, 1, nRows);
                search._layoutBody(nCols, side);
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
        // The field the row's full height (a bin around the text: a label alone is as high as its text)
        this._field = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        this._fieldBox = new St.Bin({style_class: 'tkp-emoji-search-field', child: this._field,
            x_align: Clutter.ActorAlign.START});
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
        // Touch scrolling: a horizontal drag scrolls the results
        addTouchPan(scroll, false);
        this._strip.add_child(back);
        this._strip.add_child(this._fieldBox);
        this._strip.add_child(scroll);
        if (keyboard._suggestions)
            keyboard.insert_child_above(this._strip, keyboard._suggestions);
        else
            keyboard.insert_child_at_index(this._strip, 0);

        keyboard.connectObject('visibility-changed', () => {
            if (!keyboard.visible)
                this.exit(false);
        }, this);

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
        this._scroller.rebuild();  // from the first section
    }

    /** The columns the rail (one) and the category list take, of the panel's: about a third. */
    _sideColumns(nCols) {
        return Math.min(5, Math.max(3, Math.round(nCols / 3)));
    }

    /** The rail (one column), the category column and the grid, side by side in the panel's columns. */
    _layoutBody(nCols, side) {
        for (const child of this._body.get_children())
            this._body.remove_child(child);
        this._bodyLayout.attach(this._rail, 0, 0, 1, 1);
        this._bodyLayout.attach(this._side, 1, 0, side - 1, 1);
        this._bodyLayout.attach(this._content, side, 0, Math.max(1, nCols - side), 1);
    }

    /** A row per section in the category column: built again when the recent section comes or goes. */
    _rebuildTabs() {
        this._tabs.destroy_all_children();
        this._tabButtons = new Map();
        const selection = this._keyboard._emojiSelection;
        for (const section of selection?._sections ?? []) {
            const category = emojiCategory(section);
            const row = new St.BoxLayout({style_class: 'tkp-emoji-category-content'});
            row.add_child(new St.Icon({icon_name: category.icon, style_class: 'tkp-emoji-category-icon',
                y_align: Clutter.ActorAlign.CENTER}));
            const label = new St.Label({text: category.name, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
            label.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
            row.add_child(label);
            const tab = new St.Button({style_class: 'tkp-emoji-category', child: row, can_focus: false,
                x_expand: true});
            tab.connect('clicked', () => this._scroller.jumpTo(section));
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
        this._scroller.rebuild();
    }

    _adjustment() {
        return scrollAdjustment(this._scroll, false);
    }

    get stripHeight() {
        return this._strip.visible ? this._strip.get_preferred_height(-1)[1] : 0;
    }

    /** How much taller the search row is than the suggestion strip it replaces: the keyboard grows by that. */
    get extraHeight() {
        return this.active ? Math.max(0, this.stripHeight - (this._replacedHeight ?? 0)) : 0;
    }

    enter() {
        loadEmojiKeywords();  // usually read already
        this.active = true;
        this._query = '';
        this._switching(() => this._keyboard._setEmojiActive(false));
        this._keyboard._setActiveLevel('default');
        this._showInSuggestionsRow(true);
        this._update();
    }

    exit(toEmojiPanel) {
        if (!this.active)
            return;
        this.active = false;
        this._showInSuggestionsRow(false);
        if (toEmojiPanel)
            this._switching(() => this._keyboard._setEmojiActive(true));
    }

    /**
     * The search takes the suggestion strip's row while it is open: GNOME's strip, with "Powered by FUTO Swipe" and
     * the Num Lock switch, is hidden, and kept hidden if suggestions arrive meanwhile. The search row is taller (larger
     * field and emoji): the keyboard grows by the difference (_relayout), so the keys keep their size.
     */
    _showInSuggestionsRow(searching) {
        const suggestions = this._keyboard._suggestions;
        suggestions?.disconnectObject(this);
        if (searching) {
            this._replacedHeight = suggestions?.visible ? suggestions.height : 0;
            suggestions?.hide();
            suggestions?.connectObject('notify::visible', () => {
                if (this.active && suggestions.visible)
                    suggestions.hide();
            }, this);
            this._strip.show();
        } else {
            this._strip.hide();
            suggestions?.show();
        }
        for (const end of stripEnds)
            end.visible = !searching;
        this._keyboard._relayout();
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

    /** Ctrl+V: the clipboard's text into the query (on one line). */
    paste() {
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => {
            if (this.active && text)
                this.type(text.replace(/\s+/g, ' '));
        });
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

    /** The results again (the emoji keywords have been read). */
    refresh() {
        if (this.active)
            this._update();
    }

    _update() {
        if (this._query) {
            this._field.text = `${this._query}▏`;
            this._fieldBox.remove_style_pseudo_class('empty');
        } else {
            this._field.text = 'Search emoji';
            this._fieldBox.add_style_pseudo_class('empty');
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
            // GNOME's paged grid again
            delete selection._emojiPager.setCurrentPage;
            selection._emojiPager.show();
            selection._pageIndicator.show();
            delete selection.setRatio;
            const ratio = this._keyboard._currentPage?.getRatio();
            if (ratio)
                selection.setRatio(...ratio);  // the bottom row back
        }
        this._bar.disconnect(this._barClickedId);
        this._tabButtons = null;
        // Children first, each on its own (destroying a container destroys its children too)
        this._scroller.destroy();
        this._scroller = null;
        for (const name of ['_bar', '_tabs', '_tabScroll', '_head', '_side', '_content', '_rail', '_body']) {
            this[name].destroy();
            this[name] = null;
        }
        this._results.destroy();
        this._results = null;
        this._field.destroy();
        this._field = null;
        this._fieldBox.destroy();
        this._fieldBox = null;
        this._scroll.destroy();
        this._scroll = null;
        this._strip.destroy();
        this._strip = null;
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
        loadEmojiKeywords();  // in the background, ready by the first search
        keyboard._tkpSearch = new EmojiSearch(keyboard);
        if (keyboard._keyboardController)
            keyboard._keyboardController._tkpSearch = keyboard._tkpSearch;
    }
}

// ---- swipe typing, with the optional helper program --------------------------------------------------------
//
// Swipe typing needs touch-keyboard-plus-swipe (github.com/TimeLincoln/touch-keyboard-plus-swipe), a separate program
// built on FUTO's swipe library: extensions.gnome.org does not accept compiled code. When it is installed, a swipe
// across the letters is sent to it and the word it returns is typed, with the alternatives in GNOME's suggestion
// strip. The strip shows "Powered by FUTO Swipe" (required by the model license) while it has no suggestions.

const HELPER_NAME = 'touch-keyboard-plus-swipe';
const HELPER_IDLE_S = 600;  // the helper quits after 10 minutes without a swipe
const HELPER_TIMEOUT_MS = 3000;
const MAX_SWIPE_POINTS = 600;
const SUGGESTIONS_SHOWN = 3;

function helperPaths() {
    return [
        GLib.build_filenamev([GLib.get_user_data_dir(), 'touch-keyboard-plus', HELPER_NAME]),
        `/usr/local/bin/${HELPER_NAME}`,
        `/usr/bin/${HELPER_NAME}`,
    ];
}

let helperPathCache = null;  // {path, checked}: the helper's path, looked up at most every 5 seconds

/** The helper's path, or null. Checked at most every 5 seconds, so installing or removing it is noticed. */
function findHelper() {
    const now = GLib.get_monotonic_time();
    if (!helperPathCache || now - helperPathCache.checked > 5 * 1000 * 1000) {
        helperPathCache = {
            path: helperPaths().find(path => GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE)) ?? null,
            checked: now,
        };
    }
    return helperPathCache.path;
}

function swipeEnabled() {
    return !!ext?._settings.get_boolean('swipe-typing') && !!findHelper();
}

/** The helper process: started on demand, one request per line over stdin/stdout (see the helper's README). */
class SwipeHelper {
    constructor() {
        this._proc = null;
        this._queue = [];  // {line, callback, timeoutId}; the first ones are written and await their answer
        this._ready = false;
        this._idleId = 0;
        this._failures = [];  // times of recent crashes; it is not restarted more than 3 times a minute
        this._layout = null;
    }

    get usable() {
        const now = GLib.get_monotonic_time();
        this._failures = this._failures.filter(t => now - t < 60 * 1000 * 1000);
        return this._failures.length < 3;
    }

    start() {
        if (this._proc || !this.usable)
            return;
        const path = findHelper();
        if (!path)
            return;
        try {
            this._proc = Gio.Subprocess.new([path],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            console.warn(`Touch Keyboard Plus: cannot start ${path}: ${e.message}`);
            this._failures.push(GLib.get_monotonic_time());
            return;
        }
        const proc = this._proc;
        this._ready = false;
        this._layout = null;
        this._cancellable = new Gio.Cancellable();
        this._stdin = proc.get_stdin_pipe();
        this._stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe(), close_base_stream: true});
        this._readLine(proc);
        proc.wait_async(null, () => {
            if (this._proc !== proc)
                return;
            if (!proc.get_successful() && !this._quitting)
                this._failures.push(GLib.get_monotonic_time());
            this._stopped();
        });
        this._touch();
    }

    _readLine(proc) {
        this._stdout.read_line_async(GLib.PRIORITY_DEFAULT, this._cancellable, (stream, result) => {
            let line;
            try {
                [line] = stream.read_line_finish_utf8(result);
            } catch {
                return;
            }
            if (line === null || this._proc !== proc)
                return;
            if (!this._ready) {
                if (line.startsWith('READY\t')) {
                    this._ready = true;
                    for (const request of this._queue)
                        this._write(request.line);
                } else if (line.startsWith('ERROR')) {
                    console.debug(`Touch Keyboard Plus: ${HELPER_NAME}: ${line}`);
                }
            } else {
                const request = this._queue.shift();
                if (request) {
                    if (request.timeoutId)
                        GLib.source_remove(request.timeoutId);
                    request.callback?.(line);
                }
            }
            this._readLine(proc);
        });
    }

    _write(line) {
        try {
            this._stdin.write_all(new TextEncoder().encode(`${line}\n`), null);
        } catch (e) {
            console.warn(`Touch Keyboard Plus: ${HELPER_NAME}: ${e.message}`);
            this._proc?.force_exit();
        }
    }

    /** Sends a request; `callback` gets the answer line, or null if there is none. */
    request(line, callback) {
        this.start();
        if (!this._proc) {
            callback?.(null);
            return;
        }
        const request = {line, callback, timeoutId: 0};
        request.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HELPER_TIMEOUT_MS, () => {
            request.timeoutId = 0;
            console.debug(`Touch Keyboard Plus: ${HELPER_NAME} did not answer; restarting it`);
            this._failures.push(GLib.get_monotonic_time());
            this._proc?.force_exit();
            return GLib.SOURCE_REMOVE;
        });
        this._queue.push(request);
        if (this._ready)
            this._write(line);
        this._touch();
    }

    /** Sends the key layout if it changed since the last one. */
    setLayout(layoutLine) {
        if (layoutLine === this._layout && this._proc)
            return;
        this._layout = layoutLine;
        this.request(layoutLine, null);
    }

    _touch() {
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._idleId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, HELPER_IDLE_S, () => {
            this._idleId = 0;
            this.stop();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopped() {
        this._cancellable?.cancel();
        this._proc = null;
        this._ready = false;
        this._quitting = false;
        for (const request of this._queue.splice(0)) {
            if (request.timeoutId)
                GLib.source_remove(request.timeoutId);
            request.callback?.(null);
        }
    }

    stop() {
        if (this._idleId) {
            GLib.source_remove(this._idleId);
            this._idleId = 0;
        }
        const proc = this._proc;
        if (!proc)
            return;
        this._quitting = true;
        if (this._ready)
            this._write('QUIT');
        else
            proc.force_exit();
        this._stopped();
        // In case it does not quit by itself
        GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 2, () => {
            if (!proc.get_if_exited() && !proc.get_if_signaled())
                proc.force_exit();
            return GLib.SOURCE_REMOVE;
        });
    }
}

let swipeHelper = null;
let swipeInternal = false;  // set while the swipe code types, so that it is not taken for other input
let swipeTrail = null;
let swipeStripOwn = false;  // set while the swipe code fills or clears the suggestion strip

function helper() {
    swipeHelper ??= new SwipeHelper();
    return swipeHelper;
}

/** The letter keys (a-z) of a level, with their boxes on the stage. */
function letterKeys(level) {
    const keys = [];
    for (const child of level.get_children()) {
        if (!child._tkpLetter || !child.keyButton?.mapped)
            continue;
        // The key's whole cell, the space around it included (KeyButton: touches there go to it too)
        const [x, y] = child.get_transformed_position();
        const [width, height] = child.get_transformed_size();
        keys.push({key: child, letter: child._tkpLetter, x, y, width, height});
    }
    return keys;
}

function letterArea(keys) {
    const x1 = Math.min(...keys.map(k => k.x)), y1 = Math.min(...keys.map(k => k.y));
    const x2 = Math.max(...keys.map(k => k.x + k.width)), y2 = Math.max(...keys.map(k => k.y + k.height));
    return {x: x1, y: y1, width: Math.max(1, x2 - x1), height: Math.max(1, y2 - y1)};
}

/** The text before the cursor (when the field tells it): the previous words, and whether a space is needed. */
function swipeContext(keyboard) {
    const state = keyboard._tkpSwipe;
    let before = null;
    try {
        const [text, cursor] = Main.inputMethod.getSurroundingText();
        if (text !== null && cursor !== null)
            before = GLib.utf8_substring(text, 0, cursor);
    } catch {}
    const words = (before ?? state.typed ?? '').slice(-120).match(/[\p{L}']+/gu)?.slice(-3)
        .map(w => w.toLowerCase()) ?? [];
    let space;
    if (state.last)
        space = true;  // after a swiped word, as on Android (the field may not have reported it yet)
    else if (before !== null)
        space = before.length > 0 && !/[\s([{"'“‘/-]$/u.test(before);
    else
        space = false;
    return {words, space};
}

/** As the level was when the swipe started: capitals with Caps Lock, a capital first letter with Shift. */
function shapeWord(word, shape) {
    if (shape === 'upper')
        return word.toUpperCase();
    if (shape === 'capital')
        return word.charAt(0).toUpperCase() + word.slice(1);
    return word === 'i' || word.startsWith("i'") ? `I${word.slice(1)}` : word;
}

/**
 * True when GNOME routes typing through IBus Typing Booster (its word completion for the on-screen keyboard). Swiped
 * words then go to the field directly: through Typing Booster they would become its unfinished word, and its
 * suggestions would replace the swipe's.
 */
function completionActive(keyboard) {
    return !!keyboard._keyboardController?._oskCompletionEnabled && !!Main.inputMethod.currentFocus;
}

/**
 * Takes Typing Booster's unfinished word (the letters tapped so far) out of the field and returns it, or '', for
 * the caller to type together with the swiped word: two commits in a row reach the application as one update, in
 * which only the last text counts.
 */
function takePreedit() {
    const im = Main.inputMethod;
    if (!im.currentFocus || !im.hasPreedit())
        return '';
    const text = im._preeditStr ?? '';
    im.set_preedit_text(null, 0, 0, Clutter.PreeditResetMode.CLEAR);
    im._context?.reset();  // Typing Booster forgets the word
    im._preeditStr = null;
    im._preeditVisible = false;
    return text;
}

function typeText(keyboard, text) {
    if (completionActive(keyboard)) {
        Main.inputMethod.commit(text);
        keyboard._disableAllModifiers?.();
        keyboard._updateLevelFromHints(true);
        return;
    }
    swipeInternal = true;
    try {
        keyboard._keyboardController.commit(text, keyboard._modifiers).then(() => {
            keyboard._disableAllModifiers?.();
            keyboard._updateLevelFromHints(true);
        }).catch(console.error);
    } finally {
        swipeInternal = false;
    }
}

/** Deletes `n` characters before the cursor, then calls `then` (in order with the text typed after it). */
function deleteBefore(keyboard, n, then) {
    const controller = keyboard._keyboardController;
    swipeInternal = true;
    try {
        if (Main.inputMethod.currentFocus && controller._purpose !== Clutter.InputContentPurpose.TERMINAL &&
            !Main.inputMethod.hasPreedit()) {
            // Through the input method, like the text typed after it, so the two stay in order
            Main.inputMethod.delete_surrounding(-n, n);
            then();
            return;
        }
        for (let i = 0; i < n; i++) {
            controller.keyvalPress(Clutter.KEY_BackSpace);
            controller.keyvalRelease(Clutter.KEY_BackSpace);
        }
    } finally {
        swipeInternal = false;
    }
    // Key presses and typed text take different routes: let the key presses arrive first
    addPendingIdle(then);
}

/** The swipe's alternatives in GNOME's suggestion strip: tapping one replaces the swiped word. */
function showSwipeSuggestions(keyboard) {
    const last = keyboard._tkpSwipe.last;
    swipeStripOwn = true;
    try {
        keyboard.resetSuggestions();
        if (last)
            addSwipeSuggestions(keyboard, last);
    } finally {
        swipeStripOwn = false;
    }
    syncSwipeCredit(keyboard);
}

function addSwipeSuggestions(keyboard, last) {
    // As on Gboard: the typed word in the middle, the next best on either side
    const others = last.words.filter(w => w !== last.word);
    const shown = [others[0], last.word, others[1]].filter(Boolean).slice(0, SUGGESTIONS_SHOWN);
    for (const word of shown) {
        keyboard.addSuggestion(word, () => {
            const current = keyboard._tkpSwipe.last;
            if (!current || word === current.word)
                return;
            deleteBefore(keyboard, GLib.utf8_strlen(current.word, -1), () => {
                typeText(keyboard, word);
                current.word = word;
                keyboard._tkpSwipe.typed = (keyboard._tkpSwipe.typed ?? '') + word;
                showSwipeSuggestions(keyboard);
            });
        });
    }
    markSwipeSuggestion(keyboard, last.word);
}

function markSwipeSuggestion(keyboard, word) {
    for (const button of keyboard._suggestions?.get_children() ?? []) {
        if (button instanceof St.Button)
            button[button.label === word ? 'add_style_class_name' : 'remove_style_class_name']('tkp-swipe-typed');
    }
}

/**
 * Any other input ends the swipe's suggestions. Returns the text to type before `text`: a space when a letter or
 * digit follows a swiped word directly, as on Gboard (punctuation attaches to the word).
 */
function swipeInputHappened(text = '') {
    if (swipeInternal)
        return '';
    const keyboard = Main.keyboard?.keyboardActor;
    const state = keyboard?._tkpSwipe;
    if (!state?.last)
        return '';
    const prefix = /^[\p{L}\p{N}]/u.test(text) ? ' ' : '';
    state.last = null;
    state.typed = '';
    swipeStripOwn = true;
    try {
        keyboard.resetSuggestions();
    } finally {
        swipeStripOwn = false;
    }
    return prefix;
}

function finishSwipe(keyboard, level, swipe) {
    const keys = letterKeys(level);
    if (keys.length < 20 || swipe.points.length < 2)
        return;
    const area = letterArea(keys);
    const nx = x => (x - area.x) / area.width;
    const ny = y => (y - area.y) / area.height;
    helper().setLayout(`LAYOUT\t${keys.map(k =>
        `${k.letter} ${nx(k.x + k.width / 2).toFixed(4)} ${ny(k.y + k.height / 2).toFixed(4)}`).join('\t')}`);

    // At most MAX_SWIPE_POINTS points, evenly picked
    const step = Math.max(1, swipe.points.length / MAX_SWIPE_POINTS);
    const points = [];
    for (let i = 0; i < swipe.points.length; i += step)
        points.push(swipe.points[Math.floor(i)]);
    if (points.at(-1) !== swipe.points.at(-1))
        points.push(swipe.points.at(-1));
    const pointText = points.map(([x, y, t]) => `${nx(x).toFixed(4)},${ny(y).toFixed(4)},${Math.round(t)}`)
        .join(' ');

    const context = swipeContext(keyboard);
    helper().request(`SWIPE\t${context.words.join(' ')}\t${pointText}`, line => {
        if (!line?.startsWith('WORDS\t') || !keyboard._keyboardController)
            return;
        const words = [...new Set(line.split('\t').slice(1).filter(Boolean).map(w => shapeWord(w, swipe.shape)))];
        if (words.length === 0)
            return;
        const state = keyboard._tkpSwipe;
        // Letters tapped just before (Typing Booster's unfinished word) are kept, with a space after them
        const kept = completionActive(keyboard) ? takePreedit() : '';
        const space = kept ? !/\s$/u.test(kept) : context.space;
        const text = kept + (space ? ' ' : '') + words[0];
        typeText(keyboard, text);
        state.typed = `${(state.typed ?? '').slice(-200)}${text}`;
        state.last = {word: words[0], words};
        showSwipeSuggestions(keyboard);
    });
}

/** The line the finger draws while swiping. */
class SwipeTrail {
    constructor() {
        this._area = new St.DrawingArea({style_class: 'tkp-swipe-trail', reactive: false});
        this._points = [];
        this._repaintId = this._area.connect('repaint', () => this._repaint());
        addOverlay(this._area);
        this._area.hide();
    }

    begin(level) {
        const [x, y] = level.get_transformed_position();
        const [width, height] = level.get_transformed_size();
        this._origin = [x, y];
        this._points = [];
        this._area.remove_transition('opacity');
        this._area.opacity = 255;
        this._area.set_position(x, y);
        this._area.set_size(width, height);
        Main.layoutManager.uiGroup.set_child_above_sibling(this._area, null);
        this._area.show();
    }

    add(x, y) {
        this._points.push([x - this._origin[0], y - this._origin[1]]);
        this._area.queue_repaint();
    }

    end() {
        this._area.ease({
            opacity: 0,
            duration: 200,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this._area.hide(),
        });
    }

    _repaint() {
        const cr = this._area.get_context();
        const points = this._points;
        if (points.length > 1) {
            const color = this._area.get_theme_node().get_foreground_color();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, 0.85);
            cr.setLineWidth(12 * scale);
            cr.setLineCap(1);  // round
            cr.setLineJoin(1);
            cr.moveTo(...points[0]);
            for (const point of points.slice(1))
                cr.lineTo(...point);
            cr.stroke();
        }
        cr.$dispose();
    }

    destroy() {
        this._area.disconnect(this._repaintId);
        this._area.destroy();
        this._area = null;
    }
}

/** Swiping across the letters of a level (the lowercase and capitals pages). */
function attachSwipe(keyboard, level) {
    const pan = new Clutter.PanGesture({max_n_points: 1});
    let swipe = null;
    pan.connect('should-handle-sequence', (gesture, event) => {
        swipe = null;
        if (!swipeEnabled() || keyboard._tkpSearch?.active || picker || heldModifiers.size > 0)
            return false;
        const [x, y] = event.get_coords();
        const start = letterKeys(level).find(k => x >= k.x && x < k.x + k.width && y >= k.y && y < k.y + k.height);
        if (!start)
            return false;
        helper().start();  // usually running already; if not, it loads while the finger moves
        gesture.set_begin_threshold(Math.max(10, Math.round(start.width * 0.4)));
        const shape = keyboard._latched ? 'upper' : level === keyboard._layers?.shift ? 'capital' : 'lower';
        swipe = {start: GLib.get_monotonic_time(), points: [], shape};
        return true;
    });
    const add = point => {
        swipe.points.push([point.x, point.y, (GLib.get_monotonic_time() - swipe.start) / 1000]);
        swipeTrail?.add(point.x, point.y);
    };
    pan.connect('recognize', gesture => {
        if (!swipe)
            return;
        hidePreview();
        swipeTrail ??= new SwipeTrail();
        swipeTrail.begin(level);
        const begin = gesture.get_begin_centroid_abs();
        swipe.points.push([begin.x, begin.y, 0]);
        swipeTrail.add(begin.x, begin.y);
        add(gesture.get_centroid_abs());
    });
    pan.connect('pan-update', gesture => {
        if (swipe && swipe.points.length < MAX_SWIPE_POINTS * 4)
            add(gesture.get_centroid_abs());
    });
    pan.connect('end', () => {
        swipeTrail?.end();
        if (swipe)
            finishSwipe(keyboard, level, swipe);
        swipe = null;
    });
    pan.connect('cancel', () => {
        swipeTrail?.end();
        swipe = null;
    });
    level.reactive = true;  // gestures only get touches on reactive actors
    level.add_action(pan);
}

// ---- suggestions for the word at the cursor ------------------------------------------------------------------
//
// When the cursor stops in or at the end of a word (arrow keys, the spacebar, touching the field), or a word is
// edited in the middle, the word is looked up without touching the field: Enchant's spell checker (the Hunspell
// dictionary Typing Booster uses) gives the candidates, and the swipe helper, when installed, ranks them by the
// user's own Typing Booster history (read-only: past corrections, words used often) and by how common they are.
// They show in the suggestion strip; picking one replaces the word in one edit. Letters typed inside an existing
// word go straight to the field, so Typing Booster does not start a separate word there. Not in terminals, which do
// not report their text.

/** Cursor keys and the extension's own edits run one after another, in order. */
let cursorQueue = Promise.resolve();

function queueCursorWork(work) {
    cursorQueue = cursorQueue.then(work).catch(console.error);
}

const LOOKUP_AFTER_RELEASE_MS = 250;  // after letting go of the spacebar
let ownCursorUntil = 0;  // cursor moves made here (after splitting a word) are not the user moving the cursor
let lookupId = 0;
const cursorHolders = new Set();  // the spacebar or arrow keys held: the word is looked up when they are let go
let lastSurrounding = null;
let cursorMovedByUser = false;  // since the last typing: the next letters may be an edit inside a word
let editingWord = false;  // letters are going straight into an existing word

/** Runs cursor moves made by the extension itself, which are not taken as the user moving the cursor. */
function queueOwnCursorMoves(work) {
    ownCursorUntil = Number.MAX_SAFE_INTEGER;
    cancelLookup();
    queueCursorWork(async () => {
        try {
            await work();
        } finally {
            ownCursorUntil = GLib.get_monotonic_time() + 500 * 1000;  // their surrounding-text updates still arrive
        }
    });
}

/**
 * Types `text` at the cursor within Typing Booster's word: the word's two parts with `text` between, the cursor
 * after `text`. Returns false when the cursor is at the word's end (nothing to split).
 */
function splitPreedit(keyboard, text) {
    const im = Main.inputMethod;
    const chars = [...(im._preeditStr ?? '')];
    const pos = im._preeditPos ?? chars.length;
    if (pos <= 0 || pos >= chars.length)
        return false;
    const before = chars.slice(0, pos).join('');
    const after = chars.slice(pos).join('');
    takePreedit();
    im.commit(before + text + after);
    queueOwnCursorMoves(async () => {
        for (let i = 0; i < [...after].length; i++) {
            // eslint-disable-next-line no-await-in-loop
            if (!await im.handleVirtualKey(Clutter.KEY_Left)) {
                keyboard._keyboardController.keyvalPress(Clutter.KEY_Left);
                keyboard._keyboardController.keyvalRelease(Clutter.KEY_Left);
            }
        }
    });
    keyboard._updateLevelFromHints(true);
    return true;
}

/** After the cursor stops: longer than the key repeat delay, so repeated arrow taps do not look up every word. */
function lookupDelay() {
    let delay = 500, interval = 30;
    try {
        const settings = keyboardSettings();
        delay = settings.get_uint('delay');
        interval = settings.get_uint('repeat-interval');
    } catch {}
    return Math.max(400, delay + 4 * interval);
}

function scheduleLookup(delay = lookupDelay()) {
    cancelLookup();
    lookupId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        lookupId = 0;
        if (cursorHolders.size === 0)
            queueCursorWork(() => lookupWordAtCursor());
        return GLib.SOURCE_REMOVE;
    });
}

function cancelLookup() {
    if (lookupId) {
        GLib.source_remove(lookupId);
        lookupId = 0;
    }
}

/**
 * The spacebar slide or an arrow key started (true) or ended (false). Let go of the spacebar, the word is looked up
 * shortly after; let go of an arrow key, after the longer delay (it may be tapped again).
 */
function holdCursor(holder, held, delay = lookupDelay()) {
    if (held === cursorHolders.has(holder))
        return;  // already so (a press or release reported twice)
    if (held)
        cursorHolders.add(holder);
    else
        cursorHolders.delete(holder);
    if (held) {
        cancelLookup();
        cursorMovedByUser = true;
        editingWord = false;
        clearWordFix();
    } else if (cursorHolders.size === 0) {
        scheduleLookup(delay);
    }
}

/**
 * The cursor was moved (a tap or click in the text, the arrows), not just carried along by typing. With the text
 * unchanged, any move; with it changed, a cursor that is not where the change leaves it: typing and deleting leave it
 * at the end of what changed. Tapping into a word just typed is both at once: the tap ends Typing Booster's word,
 * which goes into the text, and the cursor lands inside it.
 */
function cursorMoved(previous, current) {
    if (previous.text === current.text)
        return previous.cursor !== current.cursor;
    // The changed part: what the two texts share at the start and at the end is unchanged (in characters, as the
    // cursor is counted). With a repeated letter at the edit it can be placed two ways: either will do.
    const before = [...previous.text], after = [...current.text];
    const fits = shareStartFirst => {
        let start = 0, end = 0;
        const sameStart = () => start < before.length - end && start < after.length - end &&
            before[start] === after[start];
        const sameEnd = () => end < before.length - start && end < after.length - start &&
            before[before.length - 1 - end] === after[after.length - 1 - end];
        if (shareStartFirst) {
            while (sameStart())
                start++;
            while (sameEnd())
                end++;
        } else {
            while (sameEnd())
                end++;
            while (sameStart())
                start++;
        }
        // Typing leaves the cursor after the new text; deleting, where the text was taken out. A change elsewhere
        // (a word corrected before the cursor, text added after it) carries the cursor along
        return current.cursor === after.length - end || current.cursor === start ||
            (current.cursor >= after.length - end &&
             after.length - current.cursor === before.length - previous.cursor) ||
            (current.cursor <= start && current.cursor === previous.cursor);
    };
    return !fits(true) && !fits(false);
}

function onSurroundingText() {
    let text, cursor, anchor;
    try {
        [text, cursor, anchor] = Main.inputMethod.getSurroundingText();
    } catch {
        return;
    }
    const previous = lastSurrounding;
    lastSurrounding = {text, cursor};
    if (text === null || !previous || previous.text === null || !cursorMoved(previous, {text, cursor}))
        return;  // typing, not the cursor moving
    if (GLib.get_monotonic_time() < ownCursorUntil)
        return;
    cancelLookup();
    cursorMovedByUser = true;
    editingWord = false;
    clearWordFix();
    if (anchor !== cursor || cursorHolders.size > 0)
        return;  // a selection; or still moving (looked up when let go)
    scheduleLookup();
}

/** The word around the cursor, from the field's text: {left, right, word}, or null. */
function wordAtCursor() {
    let text, cursor, anchor;
    try {
        [text, cursor, anchor] = Main.inputMethod.getSurroundingText();
    } catch {
        return null;
    }
    if (text === null || cursor !== anchor)
        return null;
    const chars = [...text];
    const left = chars.slice(0, cursor).join('').match(/[\p{L}\p{M}']*$/u)[0].replace(/^'+/, '');
    const right = chars.slice(cursor).join('').match(/^[\p{L}\p{M}']*/u)[0].replace(/'+$/, '');
    const word = left + right;
    return /\p{L}/u.test(word) ? {left, right, word} : null;
}

/** Whether the cursor is in or right after a word in the field (typing there edits that word). */
function cursorInWord() {
    const at = wordAtCursor();
    return !!at && (at.left.length > 0 || at.right.length > 0);
}

function lookupAllowed(keyboard) {
    return !!keyboard && Main.keyboard.visible && !!Main.inputMethod.currentFocus && !Main.inputMethod.hasPreedit() &&
        keyboard._keyboardController?._purpose !== Clutter.InputContentPurpose.TERMINAL && !keyboard._tkpSearch?.active;
}

/** As the word is written: capitals, or a capital first letter. */
function shapeLike(word, candidate) {
    if ([...word].length > 1 && word === word.toUpperCase() && word !== word.toLowerCase())
        return candidate.toUpperCase();
    if (/^\p{Lu}/u.test(word))
        return candidate.charAt(0).toUpperCase() + candidate.slice(1);
    return candidate;
}

function rankWithHelper(word, candidates) {
    return new Promise(resolve => {
        helper().request(`RANK\t${word}\t${candidates.join('\t')}`, line => {
            resolve(line?.startsWith('WORDS\t') ? line.split('\t').slice(1).filter(Boolean) : null);
        });
    });
}

async function lookupWordAtCursor() {
    const keyboard = Main.keyboard?.keyboardActor;
    if (cursorHolders.size > 0 || !lookupAllowed(keyboard))
        return;
    const at = wordAtCursor();
    if (!at || [...at.word].length < 2)
        return;
    const checked = await spellChecker().check(at.word);
    // Hyphen splits (quai-ck) only for hyphenated words
    let candidates = checked.suggestions.filter(w => !w.includes('-') || at.word.includes('-'));
    // A correctly spelled word: the helper offers its other forms and similar common words
    let words = findHelper() ? await rankWithHelper(at.word, candidates) : null;
    if (checked.correct && !words?.length)  // without the helper (or an older one): the word's other forms
        candidates = await wordForms(at.word);
    if (!words?.length) {
        // Without the helper: the contraction first, then the spell checker's order
        const contraction = contractionFor(at.word);
        words = [contraction, ...candidates].filter(Boolean);
    }
    words = [...new Set(words.map(w => shapeLike(at.word, w)))].filter(w => w !== at.word).slice(0, SUGGESTIONS_SHOWN);
    // The cursor may have moved on meanwhile
    const now = wordAtCursor();
    if (cursorHolders.size > 0 || !lookupAllowed(keyboard) || now?.word !== at.word || words.length === 0)
        return;
    showWordFix(keyboard, at.word, words);
}

/**
 * Other forms of a correctly spelled word that the spell checker knows (jump: jumps, jumped, jumping; tries: try,
 * tried), for when the swipe helper is not there to offer them.
 */
async function wordForms(typed) {
    const w = typed.toLowerCase();
    const forms = [];
    const add = f => {
        if ([...f].length > 1 && f !== w && !forms.includes(f))
            forms.push(f);
    };
    const bases = [w];
    for (const suffix of ['iest', 'ies', 'ied', 'ier', 'ing', 'est', 'ed', 'er', 'es', 'ly', 's', 'd']) {
        if (w.length <= suffix.length + 1 || !w.endsWith(suffix))
            continue;
        const stem = w.slice(0, -suffix.length);
        if (suffix.startsWith('i') && suffix !== 'ing') {
            bases.push(`${stem}y`);
            continue;
        }
        bases.push(stem, `${stem}e`);
        if (stem.length > 2 && stem.at(-1) === stem.at(-2))
            bases.push(stem.slice(0, -1));  // stopped: stop
    }
    for (const base of bases) {
        add(base);
        for (const suffix of ['s', 'es', 'ed', 'd', 'ing', 'er', 'est', 'ly'])
            add(base + suffix);
        if (base.length > 3 && base.endsWith('e'))  // make: making (not the: thing)
            ['ing', 'ed', 'er', 'est'].forEach(suffix => add(base.slice(0, -1) + suffix));
        if (base.length > 2 && base.endsWith('y'))
            ['ies', 'ied', 'ier', 'iest', 'ily'].forEach(suffix => add(base.slice(0, -1) + suffix));
        if (base.length > 2 && !'aeiouwxy'.includes(base.at(-1)))
            ['ed', 'ing', 'er', 'est'].forEach(suffix => add(base + base.at(-1) + suffix));  // stop: stopped
    }
    const checked = await Promise.all(forms.map(f => spellChecker().check(f)));
    return forms.filter((f, i) => checked[i].correct);
}

/** The suggestions for the word at the cursor, in the strip: the best in the middle, as with swipes. */
function showWordFix(keyboard, word, words) {
    const state = keyboard._tkpSwipe ??= {last: null, typed: ''};
    state.last = null;
    state.fix = {word, words};
    swipeStripOwn = true;
    try {
        keyboard.resetSuggestions();
        const shown = [words[1], words[0], words[2]].filter(Boolean);
        for (const candidate of shown)
            keyboard.addSuggestion(candidate, () => replaceWordAtCursor(keyboard, word, candidate));
    } finally {
        swipeStripOwn = false;
    }
    markSwipeSuggestion(keyboard, words[0]);
    syncSwipeCredit(keyboard);
}

function clearWordFix() {
    const keyboard = Main.keyboard?.keyboardActor;
    const state = keyboard?._tkpSwipe;
    if (!state?.fix)
        return;
    state.fix = null;
    swipeStripOwn = true;
    try {
        keyboard.resetSuggestions();
    } finally {
        swipeStripOwn = false;
    }
}

/** Replaces the word at the cursor (if it is still `word`) with `replacement`, in one edit. */
function replaceWordAtCursor(keyboard, word, replacement) {
    const at = wordAtCursor();
    clearWordFix();
    if (!at || at.word !== word || Main.inputMethod.hasPreedit())
        return;
    Main.inputMethod.delete_surrounding(-[...at.left].length, [...at.word].length);
    Main.inputMethod.commit(replacement);
    editingWord = false;
    cursorMovedByUser = false;
    keyboard._updateLevelFromHints(true);
}

/**
 * Enchant's spell checker (`enchant-2 -a`, the ispell pipe protocol), with the US English dictionary: one word per
 * line in, its suggestions out. Started when first needed.
 */
class SpellChecker {
    constructor() {
        this._proc = null;
        this._queue = [];
    }

    _start() {
        const path = GLib.find_program_in_path('enchant-2');
        if (!path)
            return false;
        try {
            this._proc = Gio.Subprocess.new([path, '-d', 'en_US', '-a'],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) {
            console.warn(`Touch Keyboard Plus: cannot start enchant-2: ${e.message}`);
            return false;
        }
        const proc = this._proc;
        this._cancellable = new Gio.Cancellable();
        this._stdin = proc.get_stdin_pipe();
        this._stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe(), close_base_stream: true});
        this._header = true;
        this._read(proc);
        proc.wait_async(null, () => {
            if (this._proc === proc)
                this._stopped();
        });
        return true;
    }

    _read(proc) {
        this._stdout.read_line_async(GLib.PRIORITY_DEFAULT, this._cancellable, (stream, result) => {
            let line;
            try {
                [line] = stream.read_line_finish_utf8(result);
            } catch {
                return;
            }
            if (line === null || this._proc !== proc)
                return;
            if (this._header) {
                this._header = false;  // "@(#) International Ispell Version ..."
            } else if (line !== '') {
                // "*" or "+ root" or "-": correct; "& word n offset: a, b": suggestions; "# word offset": none
                const request = this._queue.shift();
                if (request) {
                    GLib.source_remove(request.timeoutId);
                    request.resolve({
                        correct: /^[*+-]/.test(line),
                        suggestions: line.startsWith('&') ? line.slice(line.indexOf(':') + 1).split(',')
                            .map(w => w.trim()).filter(w => w && !w.includes(' ')) : [],
                    });
                }
            }
            this._read(proc);
        });
    }

    /**
     * Checks `word`: {correct, suggestions}. Without the checker installed, or when it fails: not correct, no
     * suggestions.
     */
    check(word) {
        const none = {correct: false, suggestions: []};
        if (!this._proc && !this._start())
            return Promise.resolve(none);
        return new Promise(resolve => {
            const request = {resolve, timeoutId: 0};
            request.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                const i = this._queue.indexOf(request);
                if (i >= 0)
                    this._queue.splice(i, 1);
                resolve(none);
                this.stop();  // out of step: start again next time
                return GLib.SOURCE_REMOVE;
            });
            this._queue.push(request);
            try {
                // "^" makes the line a word to check, whatever it starts with
                this._stdin.write_all(new TextEncoder().encode(`^${word}\n`), null);
            } catch {
                this.stop();
            }
        });
    }

    _stopped() {
        this._cancellable?.cancel();
        this._proc = null;
        for (const request of this._queue.splice(0)) {
            GLib.source_remove(request.timeoutId);
            request.resolve({correct: false, suggestions: []});
        }
    }

    stop() {
        const proc = this._proc;
        this._stopped();
        proc?.force_exit();
    }
}

let spellCheckerInstance = null;

function spellChecker() {
    spellCheckerInstance ??= new SpellChecker();
    return spellCheckerInstance;
}

// ---- moving the cursor along the spacebar --------------------------------------------------------------------

/**
 * Sends a cursor key (Left, Right). With Typing Booster it goes to IBus first, as GNOME's own typing does, so that
 * Typing Booster sees the cursor move (and, with its "arrow keys reopen preedit" option, reopens the word the cursor
 * reaches, with its suggestions); keys it does not take go to the application. In order, one after the other.
 */
function sendCursorKey(keyboard, keyval) {
    const controller = keyboard?._keyboardController;
    if (!controller)
        return;
    queueCursorWork(async () => {
        if (!completionActive(keyboard) || !await Main.inputMethod.handleVirtualKey(keyval)) {
            controller.keyvalPress(keyval);
            controller.keyvalRelease(keyval);
        }
    });
}

const keyboardSettings = () => new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.keyboard'});

/** A held cursor key with Typing Booster: repeated here at the keyboard repeat settings. Returns a stop function. */
function repeatCursorKey(keyboard, keyval) {
    sendCursorKey(keyboard, keyval);
    let settings = null;
    try {
        settings = keyboardSettings();
    } catch {}
    if (settings && !settings.get_boolean('repeat'))
        return () => {};
    const delay = settings?.get_uint('delay') ?? 500;
    const interval = Math.max(10, settings?.get_uint('repeat-interval') ?? 30);
    let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, interval, () => {
            sendCursorKey(keyboard, keyval);
            return GLib.SOURCE_CONTINUE;
        });
        return GLib.SOURCE_REMOVE;
    });
    return () => {
        if (id)
            GLib.source_remove(id);
        id = 0;
    };
}

const CURSOR_STEP = 0.3;  // finger travel per character, as a fraction of the key's height

/**
 * Sliding along the spacebar moves the cursor, a character per step, as on Gboard. A horizontal pan on the key
 * takes over from its tap once the finger has moved a step; a tap still types a space.
 */
function attachSpaceCursor(key) {
    const pan = new Clutter.PanGesture({pan_axis: Clutter.PanAxis.X, max_n_points: 1});
    let moved = 0;
    const step = () => Math.max(8, key.keyButton.height * CURSOR_STEP);
    pan.connect('should-handle-sequence', () => {
        if (keyboardOf(key)?._tkpSearch?.active)
            return false;
        pan.set_begin_threshold(Math.round(step()));
        return true;
    });
    let held = false;
    const letGo = () => {
        if (held) {
            held = false;
            holdCursor(key, false, LOOKUP_AFTER_RELEASE_MS);
        }
    };
    pan.connect('recognize', () => {
        moved = 0;
        held = true;
        holdCursor(key, true);
        hidePreview();
        // As Gboard does, moving the cursor finishes the word being typed (Typing Booster's unfinished word)
        const keyboard = keyboardOf(key);
        queueCursorWork(async () => {
            if (!keyboard || !completionActive(keyboard))
                return;
            // Where the cursor is within the word
            const length = [...(Main.inputMethod._preeditStr ?? '')].length;
            const back = Math.max(0, length - (Main.inputMethod._preeditPos ?? length));
            const kept = takePreedit();
            if (!kept)
                return;
            Main.inputMethod.commit(kept);
            for (let i = 0; i < back; i++) {
                // eslint-disable-next-line no-await-in-loop
                if (!await Main.inputMethod.handleVirtualKey(Clutter.KEY_Left)) {
                    keyboard._keyboardController.keyvalPress(Clutter.KEY_Left);
                    keyboard._keyboardController.keyvalRelease(Clutter.KEY_Left);
                }
            }
        });
    });
    pan.connect('pan-update', () => {
        const keyboard = keyboardOf(key);
        if (!keyboard?._keyboardController)
            return;
        const delta = pan.get_accumulated_delta();
        const dx = delta?.get_x?.() ?? delta?.x ?? 0;
        const target = Math.trunc(dx / step());
        while (moved !== target) {
            sendCursorKey(keyboard, target > moved ? Clutter.KEY_Right : Clutter.KEY_Left);
            moved += target > moved ? 1 : -1;
        }
    });
    pan.connect('end', letGo);
    pan.connect('cancel', letGo);
    key.reactive = true;  // gestures only get touches on reactive actors
    key.add_action(pan);
}

// ---- contractions among Typing Booster's suggestions ----------------------------------------------------------
//
// Typed without the apostrophe (the keyboard has none on its letter page), Typing Booster ranks contractions low or
// not at all ("dont" gives font, dint, don, dot, donut, don't; "im" no I'm). The contraction is added in front; where
// the word without the apostrophe is a word too (its, were, ill), right after it.

const CONTRACTIONS = Object.fromEntries([
    "I'm", "I'll", "I've", "I'd", "you're", "you'll", "you've", "you'd", "he's", "he'll", "he'd", "she's", "she'll",
    "she'd", "it's", "it'll", "it'd", "we're", "we'll", "we've", "we'd", "they're", "they'll", "they've", "they'd",
    "that's", "that'll", "that'd", "there's", "there'll", "there'd", "here's", "what's", "what'll", "what'd",
    "who's", "who'll", "who'd", "where's", "where'd", "when's", "why's", "how's", "how'd", "let's", "isn't", "aren't",
    "wasn't", "weren't", "don't", "doesn't", "didn't", "haven't", "hasn't", "hadn't", "won't", "wouldn't", "can't",
    "couldn't", "shouldn't", "mustn't", "needn't", "mightn't", "ain't", "y'all", "o'clock", "ma'am",
].map(c => [c.replace(/'/g, '').toLowerCase(), c]));
// Words in their own right: the contraction goes second
const CONTRACTION_WORDS = new Set(['ill', 'id', 'its', 'were', 'well', 'wed', 'hell', 'shell', 'shed', 'hed',
    'lets', 'cant', 'wont', 'whos', 'wholl', 'whatd', 'hows', 'whys', 'thered', 'theyd', 'youd', 'itd']);

function contractionFor(word) {
    const contraction = CONTRACTIONS[word.toLowerCase()];
    if (!contraction)
        return null;
    // A capital first letter carries over (Dont: Don't); I'm and I'll keep theirs
    return /^\p{Lu}/u.test(word) ? contraction.charAt(0).toUpperCase() + contraction.slice(1) : contraction;
}

let contractionIdle = 0;

/** After Typing Booster fills the strip: its unfinished word's contraction, if it has one. */
function queueContraction(keyboard) {
    if (contractionIdle)
        return;
    contractionIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
        contractionIdle = 0;
        addContraction(keyboard);
        return GLib.SOURCE_REMOVE;
    });
}

function addContraction(keyboard) {
    const strip = keyboard._suggestions;
    if (!strip?._tkpPatched)
        return;
    for (const child of strip.get_children().filter(c => c._tkpContraction))
        child.destroy();
    const word = Main.inputMethod.hasPreedit() ? Main.inputMethod._preeditStr ?? '' : '';
    const contraction = contractionFor(word);
    const booster = strip.get_children().filter(c => !c._tkpSwipe && c.visible);
    if (!contraction || booster.length === 0)
        return;
    const clean = label => (label ?? '').replace(/[\u202a-\u202e]/g, '');
    for (const child of booster.filter(c => clean(c.label) === contraction))
        child.destroy();  // Typing Booster's own, further back
    const button = new St.Button({label: contraction, style_class: 'tkp-swipe-suggestion'});
    button._tkpContraction = true;
    button.connect('clicked', () => {
        // As Typing Booster does with its suggestions: the word, then a space
        takePreedit();
        Main.inputMethod.commit(`${contraction} `);
        keyboard.resetSuggestions();
        keyboard._updateLevelFromHints(true);
    });
    const remaining = strip.get_children().filter(c => !c._tkpSwipe && c.visible);
    const asWord = CONTRACTION_WORDS.has(word.toLowerCase());
    const sameWord = remaining.find(c => clean(c.label).toLowerCase() === word.toLowerCase());
    if (asWord && sameWord)
        strip.insert_child_above(button, sameWord);
    else if (remaining.length)
        strip.insert_child_below(button, remaining[0]);
    else
        strip.add_child(button);
    syncSwipeCredit(keyboard);
}

/**
 * GNOME's suggestion strip: "Powered by FUTO Swipe" (addStripEnd) shows at its right while it is empty and the helper
 * is installed (the model license asks for the notice; it also shows that swipe typing is available).
 */
function ensureSwipeStrip(keyboard) {
    const strip = keyboard._suggestions;
    if (!strip || strip._tkpPatched)
        return;
    strip._tkpPatched = true;
    // The swipe's suggestions are cleared and hidden only by the swipe code (any key tap clears them): IBus
    // (Typing Booster) clears and hides the strip whenever its own list changes, which came after a swipe
    const ours = child => swipeStripOwn || !child._tkpSwipe;
    strip.add = function (word, callback) {
        const button = new St.Button({label: word, style_class: 'tkp-swipe-suggestion'});
        button._tkpSwipe = swipeStripOwn;
        button.connect('clicked', () => callback());
        this.add_child(button);
        if (!button._tkpSwipe)
            queueContraction(keyboard);
        syncSwipeCredit(keyboard);
    };
    strip.clear = function () {
        for (const child of this.get_children().filter(ours))
            child.destroy();
        syncSwipeCredit(keyboard);
    };
    strip.setVisible = function (visible) {
        for (const child of this.get_children().filter(ours))
            child.visible = visible;
        syncSwipeCredit(keyboard);
    };
    syncSwipeCredit(keyboard);
}

function syncSwipeCredit(keyboard) {
    const strip = keyboard._suggestions;
    creditShown = !!strip?._tkpPatched && swipeEnabled() && !strip.get_children().some(child => child.visible);
    for (const credit of swipeCredits)
        credit.visible = creditShown;
}

function removeSwipeStrip(keyboard) {
    const strip = keyboard?._suggestions;
    if (!strip?._tkpPatched)
        return;
    delete strip._tkpPatched;
    delete strip.add;
    delete strip.clear;
    delete strip.setVisible;
    syncSwipeCredit(keyboard);
}

function stopSwipe() {
    swipeHelper?.stop();
    swipeHelper = null;
    swipeTrail?.destroy();
    swipeTrail = null;
    helperPathCache = null;
}

export default class TouchKeyboardPlus extends Extension {
    enable() {
        ext = this;
        this._settings = this.getSettings();
        this._injections = new InjectionManager();
        this._keyClass = null;
        this._containerClass = null;
        numLock = this._settings.get_boolean('num-lock');
        this._patchKeyboard();
        this._applyShowMode();
        this._settings.connectObject('changed', (_settings, key) => this._onSettingChanged(key), this);
        Main.inputMethod.connectObject('surrounding-text-set', () => onSurroundingText(), this);
        this._panelButton = null;
        this._syncPanelButton();
        this._syncScreenKeyboard(this._settings.get_boolean('htpc-mode'));
        Main.overview.connectObject(
            'showing', () => this._overviewShowing(),
            'hidden', () => delete Main.keyboard?.keyboardActor?._tkpOverviewKeep, this);
        this._focusIdle = 0;
        this._watchingFocus = false;
        this._lastFocus = null;
        this._lastFocused = false;
        this._syncFocusWatch();
        this._rebuild();
    }

    disable() {
        this._settings.disconnectObject(this);
        Main.inputMethod.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._panelButton?.destroy();
        this._panelButton = null;
        this._syncScreenKeyboard(false);
        cancelLookup();
        lastSurrounding = null;
        spellCheckerInstance?.stop();
        spellCheckerInstance = null;
        cancelEmojiKeywords();
        if (contractionIdle) {
            GLib.source_remove(contractionIdle);
            contractionIdle = 0;
        }
        this._stopFocusWatch();
        removePendingSources();
        cancelOverlayKeyWait();
        this._restoreShowMode();
        this._injections.clear();
        this._injections = null;
        this._keyClass = null;
        this._containerClass = null;
        Main.keyboard?.keyboardActor?._aspectContainer?.set_style(null);
        restoreEmojiPanel(Main.keyboard?.keyboardActor);
        closePicker();
        destroyPreview();
        stopSwipe();
        removeSwipeStrip(Main.keyboard?.keyboardActor);
        if (Main.keyboard?.keyboardActor)
            delete Main.keyboard.keyboardActor._tkpSwipe;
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
        Main.keyboard?.keyboardActor?.remove_style_class_name('tkp-htpc');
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
        } else if (key === 'htpc-mode') {
            this._syncPanelButton();
            this._syncScreenKeyboard(this._settings.get_boolean('htpc-mode'));
            this._rebuild();  // the hover style
        } else if (key === 'swipe-typing') {
            helperPathCache = null;
            if (!swipeEnabled())
                swipeHelper?.stop();
            const keyboard = Main.keyboard?.keyboardActor;
            if (keyboard)
                syncSwipeCredit(keyboard);
        } else if (key === 'num-lock') {
            syncNumLock();  // the keys are there already: shown or hidden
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

    /**
     * The overview opening (Super on the extra keys, or any other way) takes the focus from the window's text field,
     * and GNOME hides the keyboard after a moment: a shown keyboard stays while the overview is open (typing starts
     * its search), unless its hide key is used. Asking it to open again cancels the pending hide; close() below
     * ignores later requests.
     */
    _overviewShowing() {
        const keyboard = Main.keyboard?.keyboardActor;
        if (!keyboard?._keyboardVisible)
            return;
        keyboard._tkpOverviewKeep = true;  // until the overview hides, or the hide key is used
        keyboard.open(true);
    }

    /**
     * HTPC mode turns GNOME's Screen Keyboard accessibility setting on (the keyboard is then available with a mouse,
     * and opens when a text field is clicked); turning it off, or disabling the extension, turns that back off if
     * HTPC mode was what turned it on (htpc-restore-screen-keyboard).
     */
    _syncScreenKeyboard(on) {
        const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.applications'});
        if (on) {
            if (!a11y.get_boolean('screen-keyboard-enabled')) {
                this._settings.set_boolean('htpc-restore-screen-keyboard', true);
                a11y.set_boolean('screen-keyboard-enabled', true);
            }
        } else if (this._settings.get_boolean('htpc-restore-screen-keyboard')) {
            this._settings.set_boolean('htpc-restore-screen-keyboard', false);
            a11y.set_boolean('screen-keyboard-enabled', false);
        }
    }

    /** HTPC mode: a button in the top panel opens the keyboard, or closes it when it is shown. */
    _syncPanelButton() {
        const wanted = this._settings.get_boolean('htpc-mode');
        if (!wanted) {
            this._panelButton?.destroy();
            this._panelButton = null;
            return;
        }
        if (this._panelButton)
            return;
        const button = new PanelMenu.Button(0.0, 'Touch Keyboard Plus', true);
        button.can_focus = false;  // the text field keeps the focus, so the keys type into it
        button.add_child(new St.Icon({icon_name: 'input-keyboard-symbolic', style_class: 'system-status-icon'}));
        const click = new Clutter.ClickGesture();
        click.connect('recognize', () => {
            const keyboard = Main.keyboard?.keyboardActor;
            if (!keyboard)
                return;
            if (keyboard._keyboardVisible) {
                closeAsked(keyboard);
                keyboard.close(true);
            } else {
                keyboard.open(true);
            }
        });
        button.add_action(click);
        Main.panel.addToStatusArea(this.uuid, button);
        this._panelButton = button;
    }

    _patchKeyboard() {
        const proto = KeyboardUI.Keyboard.prototype;
        const self = this;

        // Kept in the overview (_overviewShowing), and in HTPC mode (a mouse click elsewhere takes the focus from
        // the text field): only the hide key, the emoji panel's hide or the panel button (closeAsked) hide it then
        this._injections.overrideMethod(proto, 'close', original => function (...args) {
            const asked = this._tkpCloseAsked;
            delete this._tkpCloseAsked;
            if (!asked && this._keyboardVisible &&
                ((this._tkpOverviewKeep && Main.overview.visibleTarget) || self._settings.get_boolean('htpc-mode')))
                return;
            original.call(this, ...args);
        });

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
            ensureSwipeStrip(this);
        });

        // The emoji panel takes the letters area only: the number pad and the extra keys stay
        this._injections.overrideMethod(proto, '_updateCurrentPageVisible', original => function () {
            if (!placeEmojiPanel(this))
                original.call(this);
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
                ((self._settings.get_boolean('numpad-enabled') &&
                  self._settings.get_string('numpad-orientation') === 'landscape') ||
                 (self._settings.get_boolean('extra-keys-enabled') &&
                  self._settings.get_string('extra-keys-orientation') === 'landscape')))
                this._updateKeys();
            // The keys' own minimum: a height set earlier is reported as the minimum too (Clutter fixes both), so
            // it is unset first, or the keyboard could grow but never shrink again
            this.height = -1;
            const [minHeight] = this.get_preferred_height(-1);
            const percent = monitor.width > monitor.height
                ? self._settings.get_int('height-landscape') : self._settings.get_int('height-portrait');
            this.width = monitor.width;
            this.height = Math.clamp(monitor.height * percent / 100, Math.min(minHeight, monitor.height * 0.6),
                monitor.height * 0.6) + (this._tkpSearch?.extraHeight ?? 0);
            self._stretch(this);
        });

        // The emoji key is always shown: GNOME shows it only for some field types (and GNOME 51 never, reading the
        // type from a property the keyboard does not set), which rebuilt the keyboard from field to field
        this._injections.overrideMethod(proto, '_shouldShowEmoji', () => function () {
            return true;
        });

        // Locked capitals: the Shift keys and the Caps Lock key fill with the accent color; the Shift icon stays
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
        const position = this._settings.get_string('keyboard-position');
        const grid = page.layout_manager instanceof KeyGridLayout ? page.layout_manager : null;
        const fill = this._settings.get_boolean('fill-width');
        const even = !fill && position === 'even' && grid
            ? grid.evenLayout(keysHeight, this._settings.get_int('key-width'), monitor.width,
                this._settings.get_int('key-spacing') / 2)
            : grid?.evenLayout(0, 0, 0, 0);  // the gap settings again
        if (even) {
            width = even.width;
        } else if (!fill) {
            const percent = this._settings.get_int('key-width');
            const [columns, rows] = page.getRatio();
            const natural = page.layout_manager instanceof KeyGridLayout
                ? page.layout_manager.widthFor(keysHeight, percent) : keysHeight / rows * columns * percent / 100;
            width = Math.min(monitor.width, natural);
        }
        const spare = monitor.width - width;
        const left = position === 'right' ? spare : position === 'left' ? 0 : spare / 2;
        // As inline style: St sets an actor's margins from its style whenever the style is recalculated (a key
        // press can cause that), so margins set directly were reset to 0 and the keys went full width. Below the
        // keys, a margin clear of the screen's edge.
        container.set_style(`margin-left: ${Math.round(left)}px; margin-right: ${Math.round(spare - left)}px; ` +
            `margin-bottom: ${BOTTOM_MARGIN}px;`);
        container._ratio = 1e4;
        container.queue_relayout();
    }

    _applyKeyStyle(keyboard) {
        // HTPC mode: the key under the pointer is highlighted
        if (this._settings.get_boolean('htpc-mode'))
            keyboard.add_style_class_name('tkp-htpc');
        else
            keyboard.remove_style_class_name('tkp-htpc');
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
            console.debug('Touch Keyboard Plus: the stock keyboard has no keys to learn from; leaving it unchanged');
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
                // Ctrl+V while searching: pastes into the query
                if (this._tkpSearch?.active && heldModifiers.size === 1 && heldModifiers.has(Clutter.KEY_Control_L) &&
                    text.toLowerCase() === 'v') {
                    this._tkpSearch.paste();
                    releaseLockedModifiers(Clutter.KEY_v);
                    return Promise.resolve();
                }
                // Ctrl, Super or Alt held on the extra keys: key presses, so the app gets the shortcut (Ctrl+C);
                // also while searching, which takes only what is typed
                if (heldModifiers.size > 0) {
                    superAlone = false;
                    for (const keyval of this._getKeyvalsFromString(text)) {
                        this.keyvalPress(keyval);
                        this.keyvalRelease(keyval);
                    }
                    return Promise.resolve();
                }
                text = swipeInputHappened(text) + text;
                const keyboard = Main.keyboard?.keyboardActor;
                // Letters typed inside an existing word, after moving the cursor there: straight into the field
                // (Typing Booster would start a separate word), then the whole word is looked up
                if (keyboard && !this._tkpSearch?.active && !modifiers?.size && Main.inputMethod.currentFocus &&
                    !Main.inputMethod.hasPreedit() && /^[\p{L}\p{M}']+$/u.test(text) &&
                    (editingWord || (cursorMovedByUser && cursorInWord())) && lookupAllowed(keyboard)) {
                    editingWord = true;
                    cursorMovedByUser = false;
                    clearWordFix();
                    Main.inputMethod.commit(text);
                    keyboard._updateLevelFromHints(true);
                    scheduleLookup();
                    return Promise.resolve();
                }
                editingWord = false;
                cursorMovedByUser = false;
                clearWordFix();
                // A space, punctuation or a digit with the cursor inside Typing Booster's word: it goes in at the
                // cursor, splitting the word; Typing Booster would put it after the whole word
                if (keyboard && !this._tkpSearch?.active && !modifiers?.size && completionActive(keyboard) &&
                    Main.inputMethod.hasPreedit() && !/^[\p{L}\p{M}']/u.test(text) && splitPreedit(keyboard, text))
                    return Promise.resolve();
                // Space ends the word: what was tapped is typed as it is, with the space, past Typing Booster (which
                // sometimes kept the space when it took the word as unfinished)
                if (text === ' ' && !this._tkpSearch?.active && !modifiers?.size && keyboard &&
                    completionActive(keyboard)) {
                    Main.inputMethod.commit(`${takePreedit()} `);
                    keyboard._updateLevelFromHints(true);
                    return Promise.resolve();
                }
                if (this._tkpSearch?.active) {
                    this._tkpSearch.type(text);
                    return Promise.resolve();
                }
                return original.call(this, text, modifiers);
            };
        });
        this._injections.overrideMethod(proto, 'keyvalPress', original => function (keyval) {
            keyUsedWithSuper(keyval);
            if (!MODIFIER_KEYVALS.has(keyval))
                keysUsed++;
            swipeInputHappened();
            clearWordFix();
            // Backspace in a word the cursor was moved to: the word is looked up again afterwards
            if (keyval === Clutter.KEY_BackSpace && (editingWord || cursorMovedByUser) && !Main.inputMethod.hasPreedit()) {
                editingWord = true;
                scheduleLookup();
            }
            // While searching, Enter picks the first result; every other key (the extra keys, the number pad's
            // navigation keys, PrtSc, shortcuts) goes on as usual: only typing goes into the query
            if (this._tkpSearch?.active && heldModifiers.size === 0 &&
                (keyval === Clutter.KEY_Return || keyval === Clutter.KEY_KP_Enter)) {
                this._tkpSearch.pickFirst();
                searchKeysTaken.add(keyval);
                return;
            }
            original.call(this, keyval);
        });
        this._injections.overrideMethod(proto, 'keyvalRelease', original => function (keyval) {
            if (searchKeysTaken.delete(keyval))
                return;
            original.call(this, keyval);
            releaseLockedModifiers(keyval);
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
            restoreEmojiPanel(keyboard);  // not destroyed with our pages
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
            extraKeys: this._settings.get_boolean('extra-keys-enabled') &&
                (keyboard._tkpLandscape || this._settings.get_string('extra-keys-orientation') === 'both'),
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
            addStripEnd(levelLayout, levelLayout.get_children().some(child => child._tkp?.block === 'numpad'));
            layers[level.level] = levelLayout;
            layout.add_child(levelLayout);
            levelLayout.hide();
            if (level.level === 'default' || level.level === 'shift')
                attachSwipe(keyboard, levelLayout);
        }
        keyboard._tkpSwipe ??= {last: null, typed: ''};
        if (swipeEnabled())
            helper().start();  // ready before the first swipe
        keyboard._aspectContainer.add_child(layout);
        restoreEmojiPanel(keyboard);  // not destroyed with the old pages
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
            // A long press only on keys that do something with it: symbols or accents to pick, an action
            // (Backspace repeating, Shift, Caps Lock), a held key (the arrows), Fn. On the others (space, Enter,
            // Tab, a digit without alternatives) a recognized long press only cancels the tap: a tap held a little
            // longer than the delay typed nothing.
            if (this._tkpLongPress && !(extendedKeys?.length > 0 || params?.hasAction || this._tkp?.holdRepeat ||
                    this._tkp?.functionKeys)) {
                this.keyButton.remove_action(this._tkpLongPress);
                this._tkpLongPress = null;
            }
            if (/^[a-z]$/i.test(params?.commitString ?? '') && !this._tkp?.numpad)
                this._tkpLetter = params.commitString.toLowerCase();  // swipe typing's keys
            if (this._tkp?.numpad) {
                this.keyButton.add_style_class_name('tkp-numpad-key');
                numpadKeys.add(this);
                this.connect('destroy', () => numpadKeys.delete(this));
                this.visible = this._tkp.numLockOn === numLock;
            }
            if (params?.commitString === ' ' && !this._tkp?.numpad)
                attachSpaceCursor(this);  // slide along it to move the cursor
            if (this._tkp?.className)
                this.keyButton.add_style_class_name(this._tkp.className);
            if (params?.iconName === 'osk-hide-symbolic') {
                // Before the keyboard's own handler: hiding it in the overview is asked for
                this.connect('released', () => closeAsked(keyboardOf(this)));
            }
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
            const button = new KeyButton({style_class: 'keyboard-key', x_expand: true});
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
            // Fn: its picker opens at once
            longPress.set_long_press_duration_ms(main && this._tkp?.functionKeys ? 1 : ext?.delay ?? -1);
            longPress.connect('recognize', () => {
                if (main && icon === 'osk-shift-symbolic') {
                    // HTPC mode: Shift held locks capitals, as Caps Lock does (GNOME's own long press waits for
                    // a release from this key, which the capitals page hides); the next click on Shift unlocks
                    this._tkpLongPressed = true;
                    const keyboard = keyboardOf(this);
                    if (keyboard)
                        setCapsLock(keyboard, true);
                    return;
                }
                this.emit('long-press');
                if (!main)
                    return;
                if (this._tkp?.functionKeys) {
                    this._tkpLongPressed = true;
                    openPicker(this, button, FUNCTION_KEYS.map(k => k.label), longPress,
                        {keyvals: FUNCTION_KEYS.map(k => k.keyval), columns: 6});
                    return;
                }
                if (this._tkp?.holdRepeat || this._tkp?.physical) {
                    this._tkpLongHeld = true;
                    return;  // a held arrow or extra key: released when the long press ends (releaseHeld)
                }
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
            if (main) {
                this._tkpReleaseLock = () => {  // lockedModifiers: the next key was used
                    this._tkpUnlock = true;
                    releaseHeld();
                };
            }
            const releaseHeld = (force = false) => {
                if (this._tkpLockTimer) {
                    GLib.source_remove(this._tkpLockTimer);
                    this._tkpLockTimer = 0;
                }
                if (!this._tkpHeldKeyval)
                    return;
                if (this._tkpLocked && !this._tkpUnlock && !force)
                    return;  // locked down: let go by the next key, or clicking it again
                if (!this._tkpLocked && this._tkpLockReady && keysUsed === this._tkpKeysAtPress && !force) {
                    // Held long enough, and no combination made meanwhile: it stays down
                    this._tkpLockReady = false;
                    this._tkpLocked = true;
                    lockedModifiers.add(this);
                    return;
                }
                this._tkpLockReady = false;
                if (this._tkpLocked || this.keyButton?.has_style_pseudo_class('latched')) {
                    this._tkpLocked = this._tkpUnlock = false;
                    lockedModifiers.delete(this);
                    this.setLatched(false);
                }
                if (this._tkp?.physical) {
                    pressExtraKey(keyboardOf(this), this._tkpHeldKeyval, false);
                } else if (this._tkpStopRepeat) {
                    this._tkpStopRepeat();
                    this._tkpStopRepeat = null;
                } else {
                    keyboardOf(this)?._keyboardController?.keyvalRelease(this._tkpHeldKeyval);
                }
                this._tkpHeldKeyval = 0;
                holdCursor(this, false);
            };
            longPress.connect('end', () => releaseHeld());
            longPress.connect('cancel', () => releaseHeld());
            // Not on the extra keys: they are held while other keys are tapped (Ctrl+C), and a recognized long
            // press would end their hold and cancel the other key's tap. Not on Shift: holding it does not lock
            // capitals (a double tap or Caps Lock does); it is a tap however long it is held. Except in HTPC
            // mode, where holding Shift with the mouse locks capitals (GNOME's own long press on Shift).
            const shiftLongPress = !!ext?._settings.get_boolean('htpc-mode');
            if (!(main && (this._tkp?.physical || (icon === 'osk-shift-symbolic' && !shiftLongPress)))) {
                button.add_action(longPress);
                if (main)
                    this._tkpLongPress = longPress;  // taken off again by _init if the key has no use for it
            }

            if (main) {
                button.connect('notify::pressed', () => {
                    if (button.pressed) {
                        this._tkpLongPressed = false;
                        this._tkpActionReleased = false;
                        this._tkpLongHeld = false;
                        if (this._tkp?.holdRepeat && this._keyval && !this._tkpHeldKeyval) {
                            holdCursor(this, true);
                            const keyboard = keyboardOf(this);
                            if (keyboard && completionActive(keyboard) && heldModifiers.size === 0) {
                                // Through Typing Booster (it sees the cursor move), repeated here while held
                                this._tkpStopRepeat = repeatCursorKey(keyboard, this._keyval);
                            } else {
                                // Held keys: down now, up on lift; the app repeats it in between
                                keyboard?._keyboardController?.keyvalPress(this._keyval);
                            }
                            this._tkpHeldKeyval = this._keyval;
                        }
                        if (this._tkp?.physical && this._tkpLocked) {
                            this._tkpUnlock = true;  // a locked modifier: released when this click ends
                        } else if (this._tkp?.physical && this._keyval && !this._tkpHeldKeyval) {
                            pressExtraKey(keyboardOf(this), this._keyval, true);  // up again on lift
                            this._tkpHeldKeyval = this._keyval;
                            // Ctrl, Super or Alt held for the long-press delay: shown locked, and locks when let go
                            // unless a combination was made meanwhile (see lockedModifiers)
                            if (MODIFIER_KEYVALS.has(this._keyval)) {
                                this._tkpKeysAtPress = keysUsed;
                                this._tkpLockTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ext?.delay ?? 500, () => {
                                    this._tkpLockTimer = 0;
                                    if (keysUsed === this._tkpKeysAtPress) {
                                        this._tkpLockReady = true;
                                        this.setLatched(true);
                                    }
                                    return GLib.SOURCE_REMOVE;
                                });
                            }
                        }
                        if (!this._hasAction && !this._keyval)  // characters only, as on Android
                            showPreview(button, text);
                    } else {
                        hidePreviewLater();
                        // A held arrow is released when the button stops being pressed, unless a long press took
                        // over (GNOME 51 reports "not pressed" when one is recognized; it ends with the gesture).
                        // Checked after the gesture's signals, so that a lost click cannot leave it repeating.
                        if ((this._tkp?.holdRepeat || this._tkp?.physical) && this._tkpHeldKeyval) {
                            addPendingIdle(() => {
                                if (!button.pressed && !this._tkpLongHeld)
                                    releaseHeld();
                            });
                        }
                        // Not released here: in GNOME 51 the button reports "not pressed" as soon as a long
                        // press is recognized. The lift releases it: the click (tap) or the long press's end.
                        if (picker?.key === this)  // released: the selected symbol, if no event said so first
                            commitPicker();
                    }
                });
                button.connect('destroy', () => {
                    hidePreview();
                    releaseHeld(true);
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
                if (main && (this._tkp?.holdRepeat || this._tkp?.physical)) {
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
                    console.debug('Touch Keyboard Plus: a key with no keyval, commitString or action');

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
