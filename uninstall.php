<?php
/**
 * Remove Describewright data: settings, notes, description files and their records.
 *
 * @package Describewright
 */

defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

// The free plugin and Pro share their data; keep it while the other one is still installed.
$describewright_other = 'describewright-pro/describewright-pro.php' === WP_UNINSTALL_PLUGIN ? 'describewright/describewright.php' : 'describewright-pro/describewright-pro.php';
if ( file_exists( WP_PLUGIN_DIR . '/' . $describewright_other ) ) {
	return;
}

/**
 * Remove the current site's settings, records and description files.
 */
function describewright_uninstall_site() {
	global $wp_filesystem;
	delete_option( 'describewright_settings' );
	delete_post_meta_by_key( '_describewright_tracks' );
	delete_post_meta_by_key( '_describewright_notes' );
	// The folder name is in a variable so the build's text-domain rename cannot change it.
	$describewright_folder = 'describewright';
	if ( $wp_filesystem ) {
		$up = wp_upload_dir( null, false );
		$wp_filesystem->rmdir( trailingslashit( $up['basedir'] ) . $describewright_folder, true );
	}
}

require_once ABSPATH . 'wp-admin/includes/file.php';
WP_Filesystem( false, false, true );
// On a network every site has its own settings (with its AI key), records and uploads folder.
if ( is_multisite() ) {
	$describewright_sites = get_sites(
		array(
			'fields' => 'ids',
			'number' => 0,
		)
	);
	foreach ( $describewright_sites as $describewright_site ) {
		switch_to_blog( $describewright_site );
		describewright_uninstall_site();
		restore_current_blog();
	}
} else {
	describewright_uninstall_site();
}
