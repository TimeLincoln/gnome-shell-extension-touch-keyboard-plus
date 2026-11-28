import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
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

        const keys = new Adw.PreferencesGroup({title: 'Keys'});
        keys.add(switchRow(settings, 'symbol-hints', 'Long press for symbols and numbers',
            'Shows the symbol in the corner of each letter key; hold the key to type it'));
        keys.add(spinRow(settings, 'long-press-delay', 'Long-press delay',
            'Milliseconds before a held key types its symbol, shows accents, locks shift or repeats delete',
            50, 1500, 25));
        page.add(keys);

        const layout = new Adw.PreferencesGroup({title: 'Layout'});
        layout.add(switchRow(settings, 'android-layout', 'Android-style layout',
            'Shift and backspace beside the bottom letter row; ?123 , emoji space . enter below'));
        layout.add(choiceRow(settings, 'number-pad', 'Number pad', 'A number pad to the right of the letters', [
            ['off', 'Off'], ['landscape', 'In landscape'], ['always', 'Always'],
        ]));
        page.add(layout);

        const width = new Adw.PreferencesGroup({title: 'Width'});
        for (const [orientation, title] of [['landscape', 'Key width in landscape'], ['portrait', 'Key width in portrait']]) {
            const row = spinRow(settings, `key-width-${orientation}`, title,
                'Fill, or a percentage of GNOME\'s key width (100 is GNOME\'s proportions)', 0, 300, 5);
            row.connect('output', () => {
                if (row.value !== 0)
                    return false;
                row.text = 'Fill';
                return true;
            });
            width.add(row);
        }
        width.add(spinRow(settings, 'keyboard-width', 'Maximum keyboard width', 'Percentage of the screen width',
            40, 100, 5));
        width.add(choiceRow(settings, 'keyboard-position', 'Position',
            'Where the keys sit when they do not fill the screen\'s width', [
            ['center', 'Centre'], ['left', 'Left'], ['right', 'Right'],
        ]));
        width.add(spinRow(settings, 'numpad-key-width', 'Number pad key width', 'Percentage of a letter key',
            50, 200, 5));
        width.add(spinRow(settings, 'numpad-gap', 'Gap before the number pad', 'Percentage of a letter key',
            0, 200, 10));
        width.add(spinRow(settings, 'key-spacing', 'Space between keys', 'Pixels', 0, 16, 1));
        page.add(width);

        const size = new Adw.PreferencesGroup({title: 'Height', description: 'Percentage of the screen height'});
        size.add(spinRow(settings, 'height-landscape', 'Landscape', null, 15, 60, 1));
        size.add(spinRow(settings, 'height-portrait', 'Portrait', null, 15, 60, 1));
        page.add(size);

        const behaviour = new Adw.PreferencesGroup({title: 'When it shows'});
        behaviour.add(choiceRow(settings, 'show-mode', 'Keyboard available', null, [
            ['touch', 'After touching the screen (GNOME default)'],
            ['tablet', 'In tablet mode'],
            ['always', 'Always, also in laptop mode'],
        ]));
        behaviour.add(switchRow(settings, 'open-on-focus', 'Open when a text field gets focus',
            'Also when the app does not ask for it. Hiding the keyboard lasts until you move to another field'));
        page.add(behaviour);
    }
}
