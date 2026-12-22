<?php
/**
 * Plugin Name:       Describewright – AI Audio Description for Accessible Video
 * Description:       Write audio descriptions for your WordPress videos with AI: it looks at the video, finds the pauses in the speech and describes what viewers who cannot see the screen would miss. Review and edit, then publish as a descriptions track with an audio-description button in the player.
 * Version:           1.0.14
 * Requires at least: 7.0
 * Requires PHP:      7.4
 * Author:            Karelia Labs
 * Author URI:        https://karelialabs.com
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       describewright
 *
 * @package Describewright
 */

defined( 'ABSPATH' ) || exit;

// Describewright Pro contains everything in this plugin; let it take over when active.
if ( defined( 'DESCRIBEWRIGHT_VERSION' )
	|| in_array( 'describewright-pro/describewright-pro.php', (array) get_option( 'active_plugins', array() ), true )
	|| ( is_multisite() && isset( get_site_option( 'active_sitewide_plugins', array() )['describewright-pro/describewright-pro.php'] ) ) ) {
	return;
}

define( 'DESCRIBEWRIGHT_VERSION', '1.0.14' );
define( 'DESCRIBEWRIGHT_FILE', __FILE__ );
define( 'DESCRIBEWRIGHT_DIR', plugin_dir_path( __FILE__ ) );
define( 'DESCRIBEWRIGHT_URL', plugin_dir_url( __FILE__ ) );

require_once DESCRIBEWRIGHT_DIR . 'includes/settings.php';
require_once DESCRIBEWRIGHT_DIR . 'includes/tracks.php';
require_once DESCRIBEWRIGHT_DIR . 'includes/ai.php';
require_once DESCRIBEWRIGHT_DIR . 'includes/rest.php';
require_once DESCRIBEWRIGHT_DIR . 'includes/frontend.php';

if ( is_admin() ) {
	require_once DESCRIBEWRIGHT_DIR . 'includes/admin.php';
}
