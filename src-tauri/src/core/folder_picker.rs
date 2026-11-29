// core/folder_picker.rs
//
// Collider's folder chooser (an existing prefix, a Windows install, an offline package, a plugin or
// icon folder): GTK's own folder dialog, as tauri-plugin-dialog shows it, with one change.
//
// Typing a path works in GTK's chooser (type "~" or "/" and the location bar opens), but GTK's location
// bar inline-completes: after "~/Neutron-Prefixes/Adobe/" it inserts the common start of that folder's
// children ("d", for dosdevices and drive_c) as selected text, and Enter accepts it. The dialog then
// returned .../Adobe/d, Collider said "not a wine prefix (no drive_c)", and GTK had created an empty
// folder "d" inside the prefix (Fedora 45 and Ubuntu 26.04 VMs, 2026-11-29). GtkFileChooserEntry turns
// inline completion back on each time a folder loads, so it cannot simply be switched off; instead the
// completion's "insert-prefix" signal, which is only emitted for that inline insert, is stopped. The
// popup list of matches and Tab completion stay as GTK has them. Measured on Ubuntu 26.04's GTK 3 with
// a PyGObject twin of this dialog: typed ~/Neutron-Prefixes/Adobe/ + Enter returned .../Adobe/d and
// created "d"; with insert-prefix stopped it returned .../Adobe and created nothing.

use gtk::prelude::*;

/// Stop the location bar's inline completion: called with the widget that just took the focus, which is
/// the location bar when it opens.
fn stop_inline_completion(focused: Option<&gtk::Widget>) {
    let Some(w) = focused else { return };
    if w.type_().name() != "GtkFileChooserEntry" {
        return;
    }
    if let Some(completion) = w.downcast_ref::<gtk::Entry>().and_then(|e| e.completion()) {
        // Once per completion object: the location bar can take the focus more than once.
        if unsafe { completion.data::<bool>("collider-no-inline") }.is_none() {
            unsafe { completion.set_data("collider-no-inline", true) };
            completion.connect_insert_prefix(|_, _| gtk::glib::Propagation::Stop);
        }
    }
}

/// Show the folder chooser over `window` and return the chosen folder, or None when cancelled.
/// Runs on the main thread (a synchronous Tauri command), as GTK needs.
pub fn choose_folder(window: &tauri::WebviewWindow, title: &str) -> Option<String> {
    let parent = window.gtk_window().ok();
    let dialog = gtk::FileChooserDialog::with_buttons(
        Some(title),
        parent.as_ref(),
        gtk::FileChooserAction::SelectFolder,
        &[("_Cancel", gtk::ResponseType::Cancel), ("_Open", gtk::ResponseType::Accept)],
    );
    dialog.set_modal(true);
    dialog.connect_set_focus(|_, focused| stop_inline_completion(focused));
    let chosen = if dialog.run() == gtk::ResponseType::Accept {
        dialog.filename().map(|p| p.to_string_lossy().into_owned())
    } else {
        None
    };
    unsafe { dialog.destroy() };
    chosen
}
