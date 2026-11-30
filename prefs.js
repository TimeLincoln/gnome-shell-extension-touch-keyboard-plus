// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright 2026 TimeLincoln
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function switchRow(settings, key, title, subtitle) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function spinRow(settings, key, title, subtitle, lower, upper, step) {
    const row = new Adw.SpinRow({
        title, subtitle,
        adjustment: new Gtk.Adjustment({lower, upper, step_increment: step, page_increment: step * 5}),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function choiceRow(settings, key, title, subtitle, choices) {
    const row = new Adw.ComboRow({
        title, subtitle,
        model: Gtk.StringList.new(choices.map(([, label]) => label)),
    });
    const sync = () => {
        row.selected = Math.max(0, choices.findIndex(([value]) => value === settings.get_string(key)));
    };
    sync();
    settings.connect(`changed::${key}`, sync);
    row.connect('notify::selected', () => settings.set_string(key, choices[row.selected][0]));
    return row;
}

const BLOCK_NAMES = {
    'extra-keys': ['Extra keys', 'Esc, Ctrl, Super, Alt'],
    'letters': ['Letters', 'The main keyboard'],
    'numpad': ['Number pad', null],
};
const DEFAULT_BLOCK_ORDER = ['extra-keys', 'letters', 'numpad'];

function blockOrder(settings) {
    const order = settings.get_strv('block-order');
    const known = Object.keys(BLOCK_NAMES);
    return order.length === known.length && known.every(name => order.includes(name)) ? order
        : DEFAULT_BLOCK_ORDER;
}

/** The blocks left to right, each moved with up and down buttons (easier than dragging on a touchscreen). */
function arrangementGroup(settings) {
    const group = new Adw.PreferencesGroup({
        title: 'Arrangement',
        description: 'The keyboard\'s blocks from left to right: the top one is leftmost. Blocks that are off, or ' +
            'hidden in portrait, drop out.',
    });
    let rows = [];
    const fill = () => {
        rows.forEach(row => group.remove(row));
        const order = blockOrder(settings);
        const enabled = {
            'extra-keys': settings.get_boolean('extra-keys-enabled'),
            'letters': true,
            'numpad': settings.get_boolean('numpad-enabled'),
        };
        rows = order.map((name, index) => {
            const [title, subtitle] = BLOCK_NAMES[name];
            const row = new Adw.ActionRow({title, subtitle: enabled[name] ? subtitle : 'Off'});
            const move = (iconName, tooltip, to) => {
                const button = new Gtk.Button({
                    icon_name: iconName, tooltip_text: tooltip, valign: Gtk.Align.CENTER,
                    sensitive: to >= 0 && to < order.length, css_classes: ['flat'],
                });
                button.connect('clicked', () => {
                    const next = [...order];
                    [next[index], next[to]] = [next[to], next[index]];
                    settings.set_strv('block-order', next);
                });
                return button;
            };
            row.add_suffix(move('go-up-symbolic', 'Move left', index - 1));
            row.add_suffix(move('go-down-symbolic', 'Move right', index + 1));
            group.add(row);
            return row;
        });
    };
    fill();
    for (const key of ['block-order', 'extra-keys-enabled', 'numpad-enabled'])
        settings.connect(`changed::${key}`, fill);
    return group;
}

/** A block beside the letters: shown or not, when, its key width and its gap. */
function blockGroup(settings, prefix, title, subtitle, enabledKey = `${prefix}-enabled`) {
    const group = new Adw.PreferencesGroup({title});
    const enabled = switchRow(settings, enabledKey, title, subtitle);
    group.add(enabled);
    const rows = [
        choiceRow(settings, `${prefix}-orientation`, 'Show in', null, [
            ['landscape', 'Landscape only'], ['both', 'Landscape and portrait'],
        ]),
        spinRow(settings, `${prefix}-key-width`, 'Key width', 'Percentage of GNOME\'s key width', 50,
            prefix === 'numpad' ? 200 : 300, 5),
    ];
    for (const row of rows) {
        group.add(row);
        enabled.bind_property('active', row, 'sensitive', GObject.BindingFlags.SYNC_CREATE);
    }
    // Not used with even spacing (the position setting's automatic mode): the gaps are calculated then
    const gap = spinRow(settings, `${prefix}-gap`, 'Gap',
        'On the side towards the letters, as a percentage of GNOME\'s key width; calculated with even spacing',
        0, 200, 10);
    group.add(gap);
    const syncGap = () => {
        gap.sensitive = settings.get_boolean(enabledKey) && (settings.get_boolean('fill-width') ||
            settings.get_string('keyboard-position') !== 'even');
    };
    for (const key of [enabledKey, 'fill-width', 'keyboard-position'])
        settings.connect(`changed::${key}`, syncGap);
    syncGap();
    return group;
}

const HELPER_URL = 'https://github.com/TimeLincoln/touch-keyboard-plus-swipe';

function findHelper() {
    const name = 'touch-keyboard-plus-swipe';
    return [
        GLib.build_filenamev([GLib.get_user_data_dir(), 'touch-keyboard-plus', name]),
        `/usr/local/bin/${name}`,
        `/usr/bin/${name}`,
    ].find(path => GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE)) ?? null;
}

function swipeGroup(settings) {
    const group = new Adw.PreferencesGroup({title: 'Swipe typing'});
    const row = switchRow(settings, 'swipe-typing', 'Swipe typing',
        'Slide across the letters of a word and lift to type it');
    group.add(row);
    const status = new Adw.ActionRow({title: 'Helper program'});
    const link = new Gtk.LinkButton({uri: HELPER_URL, label: 'Get it', valign: Gtk.Align.CENTER});
    status.add_suffix(link);
    group.add(status);
    const sync = () => {
        const path = findHelper();
        row.sensitive = !!path;
        status.subtitle = path
            ? `Installed: ${path}\nPowered by FUTO Swipe`
            : 'Not installed. Swipe typing needs touch-keyboard-plus-swipe, a separate download: put it in ' +
              '~/.local/share/touch-keyboard-plus/';
        link.visible = !path;
    };
    sync();
    // Noticed when the window is shown again, after installing it
    group.connect('map', sync);
    return group;
}

// ---- word suggestions while tapping: IBus Typing Booster and a dictionary (system packages) ---------------------

const BOOSTER_FILES = ['/usr/share/ibus/component/typing-booster.xml'];
const DICTIONARY_FILES = [
    '/usr/share/hunspell/en_US.dic', '/usr/share/hunspell/en_US-large.dic', '/usr/share/myspell/en_US.dic',
    '/usr/share/myspell/dicts/en_US.dic',
];

// Package names by distribution family: [typing booster, US English dictionary, spell checker, install command]
const PACKAGES = [
    [['arch', 'manjaro', 'endeavouros'], 'ibus-typing-booster', 'hunspell-en_us', 'enchant', 'sudo pacman -S --needed'],
    [['debian', 'ubuntu', 'linuxmint', 'pop'], 'ibus-typing-booster', 'hunspell-en-us', 'enchant-2', 'sudo apt install'],
    [['fedora', 'rhel', 'centos'], 'ibus-typing-booster', 'hunspell-en-US', 'enchant2', 'sudo dnf install'],
];

function exists(paths) {
    return paths.some(path => GLib.file_test(path, GLib.FileTest.EXISTS));
}

/** The distribution's IDs from /etc/os-release (ID and ID_LIKE). */
function distroIds() {
    try {
        const [, bytes] = GLib.file_get_contents('/etc/os-release');
        const text = new TextDecoder().decode(bytes);
        const value = key => text.match(new RegExp(`^${key}=["']?([^"'\\n]*)`, 'm'))?.[1] ?? '';
        return `${value('ID')} ${value('ID_LIKE')}`.toLowerCase().split(/\s+/).filter(Boolean);
    } catch {
        return [];
    }
}

function installCommand(needBooster, needDictionary, needChecker) {
    const ids = distroIds();
    const entry = PACKAGES.find(([family]) => family.some(id => ids.includes(id)));
    if (!entry)
        return null;
    const [, booster, dictionary, checker, command] = entry;
    const names = [needBooster && booster, needDictionary && dictionary, needChecker && checker].filter(Boolean);
    return names.length ? `${command} ${names.join(' ')}` : null;
}

function statusRow(title, ok, okText, missingText) {
    const row = new Adw.ActionRow({title, subtitle: ok ? okText : missingText});
    row.add_prefix(new Gtk.Image({
        icon_name: ok ? 'emblem-ok-symbolic' : 'dialog-warning-symbolic',
        css_classes: [ok ? 'success' : 'warning'],
    }));
    return row;
}

function suggestionsGroup() {
    const group = new Adw.PreferencesGroup({
        title: 'Word suggestions',
        description: 'Suggestions while tapping come from GNOME, with IBus Typing Booster; suggestions for a word ' +
            'you go back to, from the Enchant spell checker (ranked by your Typing Booster history when the swipe ' +
            'helper is installed). These are system packages, installed separately.',
    });
    const rows = [];
    const sync = () => {
        for (const row of rows.splice(0))
            group.remove(row);
        const booster = exists(BOOSTER_FILES);
        const dictionary = exists(DICTIONARY_FILES);
        const checker = GLib.find_program_in_path('enchant-2') !== null;
        rows.push(statusRow('IBus Typing Booster', booster, 'Installed',
            'Not installed: no suggestions while tapping'));
        rows.push(statusRow('English dictionary', dictionary, 'Installed',
            'Not installed: Typing Booster only suggests words you have typed before'));
        rows.push(statusRow('Spell checker (enchant-2)', checker, 'Installed',
            'Not installed: no suggestions for a word you go back to'));
        if (!booster || !dictionary || !checker) {
            const command = installCommand(!booster, !dictionary, !checker);
            const row = new Adw.ActionRow({
                title: 'To install',
                subtitle: command
                    ? `${command}\nThen log out and back in.`
                    : 'Install ibus-typing-booster, a US English Hunspell dictionary and the enchant-2 spell ' +
                      'checker with your package manager, then log out and back in.',
                subtitle_selectable: true,
            });
            if (command) {
                const copy = new Gtk.Button({
                    icon_name: 'edit-copy-symbolic', valign: Gtk.Align.CENTER,
                    tooltip_text: 'Copy the command', css_classes: ['flat'],
                });
                copy.connect('clicked', () => copy.get_clipboard().set(command));
                row.add_suffix(copy);
            }
            rows.push(row);
        }
        for (const row of rows)
            group.add(row);
    };
    sync();
    group.connect('map', sync);  // after installing, when the window is shown again
    return group;
}

export default class TouchKeyboardPlusPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);

        const general = new Adw.PreferencesGroup({title: 'Keyboard'});
        general.add(choiceRow(settings, 'show-mode', 'Show the keyboard',
            'Opens when a text field gets focus; hiding it lasts until you move to another field', [
                ['touch', 'Like GNOME: after touching the screen'],
                ['tablet', 'In tablet mode'],
                ['always', 'Always, also in laptop mode'],
            ]));
        general.add(switchRow(settings, 'htpc-mode', 'HTPC mode',
            'For a TV and a mouse: turns on the Screen Keyboard accessibility setting, adds a top panel button, ' +
            'keeps the keyboard open until hidden, highlights the key under the pointer, and holding Shift locks ' +
            'capitals'));
        general.add(spinRow(settings, 'height-landscape', 'Height in landscape', 'Percentage of the screen height',
            20, 60, 1));
        general.add(spinRow(settings, 'height-portrait', 'Height in portrait', 'Percentage of the screen height',
            20, 60, 1));
        const position = choiceRow(settings, 'keyboard-position', 'Position',
            'Where the keyboard sits when it does not fill the width', [
                ['even', 'Even spacing (automatic)'], ['center', 'Center'], ['left', 'Left'], ['right', 'Right'],
            ]);
        general.add(position);
        general.add(spinRow(settings, 'key-spacing', 'Space between keys', 'Pixels', 0, 16, 1));
        general.add(choiceRow(settings, 'key-style', 'Key style', null, [
            ['filled', 'Filled'], ['outline', 'Borders only'], ['plain', 'Labels only'],
        ]));
        const preview = switchRow(settings, 'key-preview', 'Show the pressed key',
            'A bubble above the key shows the character while you hold it');
        general.add(preview);
        const previewDelay = spinRow(settings, 'key-preview-delay', 'Keep it shown after release',
            'Milliseconds, as on Android; the next key replaces it at once', 0, 500, 25);
        preview.bind_property('active', previewDelay, 'sensitive', GObject.BindingFlags.SYNC_CREATE);
        general.add(previewDelay);
        page.add(general);

        const main = new Adw.PreferencesGroup({title: 'Main keyboard'});
        const fill = switchRow(settings, 'fill-width', 'Fill the width',
            'Letter keys spread across the screen beside the other blocks');
        main.add(fill);
        const keyWidth = spinRow(settings, 'key-width', 'Key width',
            'Percentage of GNOME\'s key width (100 is GNOME\'s size)', 50, 300, 5);
        main.add(keyWidth);
        for (const row of [keyWidth, position]) {
            fill.bind_property('active', row, 'sensitive',
                GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.INVERT_BOOLEAN);
        }
        main.add(switchRow(settings, 'symbol-hints', 'Long press for symbols and numbers',
            'Shows the symbol in the corner of each letter key; hold the key to type it'));
        main.add(spinRow(settings, 'long-press-delay', 'Long-press delay',
            'Milliseconds before a held key types its symbol, shows accents or repeats delete',
            50, 1500, 25));
        page.add(main);

        page.add(swipeGroup(settings));
        page.add(suggestionsGroup());

        page.add(arrangementGroup(settings));
        page.add(blockGroup(settings, 'numpad', 'Number pad', null));
        page.add(blockGroup(settings, 'extra-keys', 'Extra keys',
            'Esc, Ctrl, Super and Alt, working like a hardware keyboard\'s: hold Ctrl and tap C for Ctrl+C; ' +
            'Super alone opens the overview'));
    }
}
