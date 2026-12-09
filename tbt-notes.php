<?php
/**
 * Plugin Name:       TBT Notes
 * Plugin URI:        https://thebluetree.example/
 * Description:       Per-class lesson notes for The Blue Tree. A teacher writes notes per class; each logged-in student sees only the notes for the class they are assigned to, in a slide-out side panel.
 * Version:           1.28.0
 * Requires at least: 6.0
 * Requires PHP:      8.0
 * Author:            The Blue Tree
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       tbt-notes
 * Domain Path:       /languages
 *
 * @package TBT_Notes
 */

// Exit if accessed directly.
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Plugin version. Bump on release.
 */
define( 'TBT_NOTES_VERSION', '1.28.0' );

/**
 * Database schema version. Bump when the table structure changes so that
 * activation/upgrade can run dbDelta again.
 */
define( 'TBT_NOTES_DB_VERSION', '8' );

/**
 * Capability that gates all teacher/admin functionality (creating classes,
 * assigning students, writing notes). Kept as a capability rather than a
 * hard-coded user ID so a future "teacher" role can be granted the same
 * rights without reworking the model.
 */
define( 'TBT_NOTES_CAP', 'manage_tbt_notes' );

define( 'TBT_NOTES_PLUGIN_FILE', __FILE__ );
define( 'TBT_NOTES_PLUGIN_DIR', plugin_dir_path( __FILE__ ) );
define( 'TBT_NOTES_PLUGIN_URL', plugin_dir_url( __FILE__ ) );
define( 'TBT_NOTES_REST_NAMESPACE', 'tbt-notes/v1' );

require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-db.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-capabilities.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-sanitizer.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-search.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-highlights.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-pronunciation.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-examples.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-expression-cards.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-ai-quick-note.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-rest.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-roster.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-api.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-activity-rest.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-progress-panel.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-frontend.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-admin.php';
require_once TBT_NOTES_PLUGIN_DIR . 'includes/class-tbt-notes-plugin.php';

/**
 * Activation: create tables and grant the capability to administrators.
 */
function tbt_notes_activate() {
	// Before install(): dbDelta() cannot change a primary key (DB 8).
	$multi = TBT_Notes_DB::migrate_membership_multi();
	TBT_Notes_DB::install();
	TBT_Notes_DB::migrate_single_to_membership();
	tbt_notes_backfill_orphan_class_owner();
	TBT_Notes_Capabilities::add_caps();
	// Stamp the version so we can detect upgrades on later loads — but only
	// once the membership key is confirmed, so a failed ALTER is retried.
	if ( $multi && TBT_Notes_DB::membership_key_is_multi() ) {
		update_option( 'tbt_notes_db_version', TBT_NOTES_DB_VERSION );
	}
}
register_activation_hook( __FILE__, 'tbt_notes_activate' );

/**
 * One-time backfill of class ownership.
 *
 * Classes created before per-class ownership existed have no owner
 * (teacher_id = 0). They are claimed once by the account that created them. The
 * owner defaults to user 45 (the historical author on this install) and is
 * filterable so the same code is safe to reuse elsewhere. Guarded by a dedicated
 * option flag so it runs exactly once, whatever future schema upgrades happen.
 */
function tbt_notes_backfill_orphan_class_owner() {
	if ( get_option( 'tbt_notes_orphan_owner_backfilled' ) ) {
		return;
	}

	/**
	 * Filter the user who should own classes that predate per-class ownership.
	 *
	 * @param int $owner_id Default owner user ID.
	 */
	$owner_id = (int) apply_filters( 'tbt_notes_orphan_class_owner', 45 );

	// Only claim classes for a real user; otherwise leave them for a later run.
	if ( $owner_id > 0 && get_userdata( $owner_id ) ) {
		TBT_Notes_DB::assign_orphan_classes_to_owner( $owner_id );
		update_option( 'tbt_notes_orphan_owner_backfilled', 1 );
	}
}

/**
 * Deactivation: intentionally non-destructive. We do not drop tables or
 * remove notes here — that only happens on uninstall.
 */
function tbt_notes_deactivate() {
	// Reserved for future cleanup (e.g. flushing rewrite rules). No-op for now.
}
register_deactivation_hook( __FILE__, 'tbt_notes_deactivate' );

/**
 * Boot the plugin once all plugins are loaded.
 */
function tbt_notes_bootstrap() {
	// Run a lightweight upgrade check in case the plugin files were updated
	// without a fresh activation (e.g. deployed over the top).
	if ( get_option( 'tbt_notes_db_version' ) !== TBT_NOTES_DB_VERSION ) {
		// Before install(): dbDelta() cannot change a primary key (DB 8).
		$multi = TBT_Notes_DB::migrate_membership_multi();
		TBT_Notes_DB::install();
		TBT_Notes_DB::migrate_single_to_membership();
		TBT_Notes_Capabilities::add_caps();
		// Not stamped until the (user_id, class_id) key is confirmed: a failed
		// ALTER is then retried on the next load instead of recorded as done.
		if ( $multi && TBT_Notes_DB::membership_key_is_multi() ) {
			update_option( 'tbt_notes_db_version', TBT_NOTES_DB_VERSION );
		}
	}

	// Runs once (self-gated) to claim pre-ownership classes for their author.
	tbt_notes_backfill_orphan_class_owner();

	TBT_Notes_Plugin::instance()->run();
}
add_action( 'plugins_loaded', 'tbt_notes_bootstrap' );

/**
 * Register this plugin on the TBT Hub Overview page.
 *
 * Loaded unconditionally from the main plugin file even though the menu
 * itself is registered inside includes/class-tbt-notes-admin.php.
 *
 * @param array $items Existing hub items.
 * @return array
 */
function tbt_notes_register_hub_item( $items ) {
	$items[] = array(
		'slug'        => 'tbt-notes',
		'title'       => 'TBT Notes',
		'description' => 'Per-class lesson notes shown to each student in a slide-out side panel.',
		'capability'  => 'manage_options',
	);
	return $items;
}
add_filter( 'tbt_hub_items', 'tbt_notes_register_hub_item' );

/* ------------------------------------------------------------------ Public API */

/*
 * The API other TBT plugins call. The work lives in TBT_Notes_API;
 * these file-level wrappers are the supported surface, so a caller needs no
 * class name and no knowledge of where Notes keeps anything. Each is guarded
 * with function_exists so a site that somehow loads two copies of Notes fails
 * on the duplicate plugin rather than on a fatal redeclaration.
 *
 * Three of them are read-only and none of those grants anything: lesson
 * context reports the flags, it does not enforce them. The fourth,
 * tbt_notes_record_activity(), is the single write, and it writes to the
 * activity log only. See docs/EXTENSION-API.md.
 */

if ( ! function_exists( 'tbt_notes_lesson_context' ) ) {
	/**
	 * Does this lesson exist, and what may this user do with it?
	 *
	 * @param int $lesson_id Lesson ID.
	 * @param int $user_id   User ID, or 0 for the current user.
	 * @return array|null Context array, or null when the lesson does not exist.
	 */
	function tbt_notes_lesson_context( int $lesson_id, int $user_id = 0 ): ?array {
		return TBT_Notes_API::lesson_context( $lesson_id, $user_id );
	}
}

if ( ! function_exists( 'tbt_notes_class_ids_for_manager' ) ) {
	/**
	 * The class ids this user manages. Empty for a student or a visitor.
	 *
	 * @param int $user_id User ID, or 0 for the current user.
	 * @return int[]
	 */
	function tbt_notes_class_ids_for_manager( int $user_id = 0 ): array {
		return TBT_Notes_API::class_ids_for_manager( $user_id );
	}
}

if ( ! function_exists( 'tbt_notes_lessons_brief' ) ) {
	/**
	 * Display titles in bulk. Ids the user may not view are omitted.
	 *
	 * @param int[] $lesson_ids Lesson IDs.
	 * @param int   $user_id    User ID, or 0 for the current user.
	 * @return array[] Keyed by lesson ID.
	 */
	function tbt_notes_lessons_brief( array $lesson_ids, int $user_id = 0 ): array {
		return TBT_Notes_API::lessons_brief( $lesson_ids, $user_id );
	}
}

if ( ! function_exists( 'tbt_notes_record_activity' ) ) {
	/**
	 * Record one piece of finished work in the activity log. Since 1.22.0.
	 *
	 * Never pass a user_id taken from a browser: there is no nonce or
	 * capability check here. See TBT_Notes_API::record_activity().
	 *
	 * The row goes under the student's home class (her earliest membership).
	 * Since 1.27.0 an optional class_id names the class the work belongs to;
	 * it is used only if she is a member of that class.
	 *
	 * @param array $args user_id, tool, object_ref required; class_id optional; see the docs.
	 * @return int|WP_Error Inserted row ID.
	 */
	function tbt_notes_record_activity( array $args ) {
		return TBT_Notes_API::record_activity( $args );
	}
}
