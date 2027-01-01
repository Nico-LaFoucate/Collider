// lib.rs — the Tauri application entry. Registers state + IPC commands.

mod core;
mod neutron;
mod mudhut;
mod commands;

use commands::AppState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::prefix_info,
            commands::working_prefix,
            commands::open_link,
            commands::choose_folder,
            commands::list_prefixes,
            commands::discover_prefixes,
            commands::install_target,
            commands::add_prefix,
            commands::remove_prefix,
            commands::rename_prefix,
            commands::select_prefix,
            commands::provision_prefix,
            commands::programs_prefix_target,
            commands::create_programs_prefix,
            commands::open_prefix_tool,
            commands::trash_prefix,
            commands::forget_missing_prefix,
            commands::doctor,
            commands::report,
            commands::plugins_list,
            commands::plugins_folders,
            commands::plugins_install,
            commands::plugins_remove,
            commands::programs_install,
            commands::programs_dotnet,
            commands::open_prefix_folder,
            commands::apply_display_fix,
            commands::fonts_check,
            commands::fonts_repair,
            commands::close_prefix,
            // generic per-app surface (multi-app widgets)
            commands::list_apps,
            commands::launch_app,
            commands::adopt_app,
            commands::launch_app_with_log,
            commands::save_text_file,
            commands::is_app_alive,
            commands::clean_exit_app,
            commands::force_quit_app,
            commands::current_step_app,
            commands::get_settings,
            commands::settings_location,
            commands::set_settings,
            commands::detect_scale,
            commands::get_theme_presets,
            commands::get_icon_sets,
            commands::import_icon_set,
            // Neutron itself
            commands::neutron_setup,
            commands::appimage_path,
            commands::neutron_uninstall_plan,
            commands::neutron_uninstall,
            commands::versions,
            // Mud Hut installer — app catalog + streaming install
            commands::mudhut_apps,
            commands::install_app,
            // Adobe app updates (Mud Hut check-updates / update)
            commands::check_adobe_updates,
            commands::update_adobe_apps,
            commands::rollback_adobe_app,
            commands::remove_adobe_app,
            commands::speech_packs_supported,
            commands::speech_packs,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Collider");
}
