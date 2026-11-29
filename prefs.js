// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright 2026 TimeLincoln
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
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
        general.add(spinRow(settings, 'height-landscape', 'Height in landscape', 'Percentage of the screen height',
            15, 60, 1));
        general.add(spinRow(settings, 'height-portrait', 'Height in portrait', 'Percentage of the screen height',
            15, 60, 1));
        const position = choiceRow(settings, 'keyboard-position', 'Position',
            'Where the keyboard sits when it does not fill the width', [
                ['center', 'Centre'], ['left', 'Left'], ['right', 'Right'],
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
            'Letter keys spread across the screen beside the number pad');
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
            'Milliseconds before a held key types its symbol, shows accents, locks shift or repeats delete',
            50, 1500, 25));
        page.add(main);

        const numpad = new Adw.PreferencesGroup({title: 'Number pad'});
        const enabled = switchRow(settings, 'numpad-enabled', 'Number pad', 'To the right of the letters');
        numpad.add(enabled);
        const rows = [
            choiceRow(settings, 'numpad-orientation', 'Show in', null, [
                ['landscape', 'Landscape only'], ['both', 'Landscape and portrait'],
            ]),
            spinRow(settings, 'numpad-key-width', 'Key width', 'Percentage of GNOME\'s key width', 50, 200, 5),
            spinRow(settings, 'numpad-gap', 'Gap', 'Before the number pad, as a percentage of GNOME\'s key width',
                0, 200, 10),
        ];
        for (const row of rows) {
            numpad.add(row);
            enabled.bind_property('active', row, 'sensitive', GObject.BindingFlags.SYNC_CREATE);
        }
        page.add(numpad);
    }
}
