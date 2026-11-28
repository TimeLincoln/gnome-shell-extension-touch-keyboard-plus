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
            150, 1500, 25));
        page.add(keys);

        const layout = new Adw.PreferencesGroup({title: 'Layout'});
        layout.add(switchRow(settings, 'android-layout', 'Android-style layout',
            'Shift and backspace beside the bottom letter row; ?123 , emoji space . enter below'));
        layout.add(choiceRow(settings, 'number-pad', 'Number pad', 'A number pad to the right of the letters', [
            ['off', 'Off'], ['landscape', 'In landscape'], ['always', 'Always'],
        ]));
        layout.add(switchRow(settings, 'full-width', 'Full-width keys',
            'Stretch the keys across the screen instead of leaving space at the sides'));
        page.add(layout);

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
