<?php
/**
 * Admin: Media → Audio description screen, settings and media library links.
 *
 * @package Describewright
 */

namespace Describewright;

defined( 'ABSPATH' ) || exit;

const PAGE = 'describewright';

/**
 * Where people can read about and buy Pro.
 *
 * @return string
 */
function pro_url() {
	/**
	 * Filters the link to Describewright Pro.
	 *
	 * @param string $url URL.
	 */
	return (string) apply_filters( 'describewright_pro_url', 'https://karelialabs.com/tools/describewright' );
}

add_action(
	'admin_menu',
	function () {
		add_media_page(
			__( 'Audio description', 'describewright' ),
			__( 'Audio description', 'describewright' ),
			'upload_files',
			PAGE,
			__NAMESPACE__ . '\\render_page'
		);
	}
);

add_action(
	'admin_init',
	function () {
		register_setting(
			PAGE,
			OPTION,
			array(
				'type'              => 'array',
				'sanitize_callback' => 'Describewright\\sanitize_settings',
				'default'           => array(),
			)
		);
	}
);

add_filter(
	'plugin_action_links_' . plugin_basename( DESCRIBEWRIGHT_FILE ),
	function ( $links ) {
		array_unshift( $links, '<a href="' . esc_url( admin_url( 'upload.php?page=' . PAGE ) ) . '">' . esc_html__( 'Audio description', 'describewright' ) . '</a>' );
		return $links;
	}
);

add_filter(
	'media_row_actions',
	function ( $actions, $post ) {
		if ( is_video( $post->ID ) ) {
			$actions['describewright'] = '<a href="' . esc_url( admin_url( 'upload.php?page=' . PAGE . '&media=' . $post->ID ) ) . '">' . esc_html__( 'Audio description', 'describewright' ) . '</a>';
		}
		return $actions;
	},
	10,
	2
);

add_action(
	'admin_enqueue_scripts',
	function ( $hook ) {
		if ( 'media_page_' . PAGE !== $hook ) {
			return;
		}
		wp_enqueue_style( 'describewright-admin', DESCRIBEWRIGHT_URL . 'assets/admin.css', array(), DESCRIBEWRIGHT_VERSION . '.' . filemtime( DESCRIBEWRIGHT_DIR . 'assets/admin.css' ) );
		wp_enqueue_script( 'describewright-admin', DESCRIBEWRIGHT_URL . 'assets/admin.js', array( 'wp-api-fetch', 'wp-i18n', 'wp-hooks' ), DESCRIBEWRIGHT_VERSION . '.' . filemtime( DESCRIBEWRIGHT_DIR . 'assets/admin.js' ), true );
		wp_set_script_translations( 'describewright-admin', 'describewright' );
		wp_add_inline_script(
			'describewright-admin',
			'window.describewrightConfig = ' . wp_json_encode(
				array(
					'settings' => public_settings(),
					// Browser storage key part: this site (address and blog) and this user, so saved browser state never crosses them.
					'storageScope' => substr( md5( home_url( '/' ) . '|' . get_current_blog_id() ), 0, 12 ) . '-' . get_current_user_id(),
					'media'    => isset( $_GET['media'] ) ? absint( $_GET['media'] ) : 0, // phpcs:ignore WordPress.Security.NonceVerification.Recommended -- only preselects a row.
					'proUrl'   => pro_url(),
					'canAdmin' => current_user_can( 'manage_options' ),
				)
			) . ';',
			'before'
		);
		/**
		 * Lets Pro add its own scripts to the screen.
		 */
		do_action( 'describewright_admin_enqueue' );
	}
);

/**
 * The screen.
 */
function render_page() {
	$s     = settings();
	$ready = ai_ready();
	?>
	<div class="wrap describewright-wrap">
		<h1><?php esc_html_e( 'Audio description', 'describewright' ); ?></h1>
		<?php settings_errors(); ?>
		<p class="describewright-lead"><?php esc_html_e( 'Audio description tells blind and low-vision viewers what happens on screen: people, actions, settings and on-screen text that the speech does not mention. Describewright looks at your video, finds the pauses in the speech and writes a description for each pause. You review and edit, then the descriptions are read out by an "Audio description" button in the player (WCAG 2.1, success criterion 1.2.5).', 'describewright' ); ?></p>

		<div class="notice notice-info inline"><p>
			<strong><?php esc_html_e( 'AI provider:', 'describewright' ); ?></strong>
			<?php esc_html_e( 'Describewright uses the AI provider set up under Settings → Connectors (WordPress AI). Choose a provider whose models can look at images, then click "Test the connection" in the settings below.', 'describewright' ); ?>
			<a href="<?php echo esc_url( admin_url( 'options-connectors.php' ) ); ?>"><?php esc_html_e( 'Open Connectors', 'describewright' ); ?></a>
		</p></div>

		<div id="describewright-app" class="describewright-app"></div>

		<?php if ( current_user_can( 'manage_options' ) ) : ?>
			<details class="describewright-settings" id="dw-settings" <?php echo $ready ? '' : 'open'; ?>>
				<summary><?php esc_html_e( 'Settings', 'describewright' ); ?></summary>
				<form method="post" action="options.php">
					<?php settings_fields( PAGE ); ?>
					<h2><?php esc_html_e( 'AI service', 'describewright' ); ?></h2>
					<p class="description"><?php esc_html_e( 'When you create descriptions, still frames from the video, its title, your notes, the pause times, the language and style, up to four earlier descriptions of the same video and the speech text (from Captionwright captions, if you have them) are sent from this site to the AI provider set up under Settings → Connectors (WordPress AI). Nothing is sent to Karelia Labs.', 'describewright' ); ?></p>
					<table class="form-table" role="presentation">
						<tr>
							<th scope="row"><?php esc_html_e( 'Provider', 'describewright' ); ?></th>
							<td>
								<p><?php esc_html_e( 'WordPress AI: the provider and API key you set up under Settings → Connectors. Its models must be able to look at images.', 'describewright' ); ?></p>
								<p><a href="<?php echo esc_url( admin_url( 'options-connectors.php' ) ); ?>"><?php esc_html_e( 'Open Connectors', 'describewright' ); ?></a></p>
							</td>
						</tr>
						<tr>
							<th scope="row"><?php esc_html_e( 'Check', 'describewright' ); ?></th>
							<td>
								<button type="button" class="button" id="dw-test"><?php esc_html_e( 'Test the connection', 'describewright' ); ?></button>
								<span id="dw-test-result" role="status"></span>
								<p class="description"><?php esc_html_e( 'Sends one small test image to the provider set up under Connectors.', 'describewright' ); ?></p>
							</td>
						</tr>
					</table>

					<h2><?php esc_html_e( 'Descriptions', 'describewright' ); ?></h2>
					<table class="form-table" role="presentation">
						<tr>
							<th scope="row"><label for="dw-lang"><?php esc_html_e( 'Default language', 'describewright' ); ?></label></th>
							<td><input type="text" id="dw-lang" class="small-text" name="<?php echo esc_attr( OPTION ); ?>[language]" value="<?php echo esc_attr( $s['language'] ); ?>"> <span class="description"><?php esc_html_e( 'Two-letter code, for example en, sv, de.', 'describewright' ); ?></span></td>
						</tr>
						<tr>
							<th scope="row"><label for="dw-style"><?php esc_html_e( 'Style', 'describewright' ); ?></label></th>
							<td>
								<select id="dw-style" name="<?php echo esc_attr( OPTION ); ?>[style]">
									<option value="concise" <?php selected( $s['style'], 'concise' ); ?>><?php esc_html_e( 'Concise – only what matters most', 'describewright' ); ?></option>
									<option value="detailed" <?php selected( $s['style'], 'detailed' ); ?>><?php esc_html_e( 'Detailed – use the whole pause', 'describewright' ); ?></option>
								</select>
							</td>
						</tr>
						<tr>
							<th scope="row"><label for="dw-pause"><?php esc_html_e( 'Shortest pause', 'describewright' ); ?></label></th>
							<td><input type="number" step="0.1" min="0.8" max="5" id="dw-pause" class="small-text" name="<?php echo esc_attr( OPTION ); ?>[min_pause]" value="<?php echo esc_attr( (string) $s['min_pause'] ); ?>"> <?php esc_html_e( 'seconds of silence before a description fits', 'describewright' ); ?></td>
						</tr>
					</table>

					<h2><?php esc_html_e( 'Player', 'describewright' ); ?></h2>
					<table class="form-table" role="presentation">
						<tr>
							<th scope="row"><?php esc_html_e( 'Reading', 'describewright' ); ?></th>
							<td>
								<label><input type="radio" name="<?php echo esc_attr( OPTION ); ?>[voice_mode]" value="speak" <?php checked( $s['voice_mode'], 'speak' ); ?>> <?php esc_html_e( 'Read aloud with the browser\'s voice (and announce to screen readers)', 'describewright' ); ?></label><br>
								<label><input type="radio" name="<?php echo esc_attr( OPTION ); ?>[voice_mode]" value="screenreader" <?php checked( $s['voice_mode'], 'screenreader' ); ?>> <?php esc_html_e( 'Only announce to screen readers', 'describewright' ); ?></label>
							</td>
						</tr>
						<tr>
							<th scope="row"><label for="dw-rate"><?php esc_html_e( 'Speaking rate', 'describewright' ); ?></label></th>
							<td><input type="number" step="0.05" min="0.7" max="1.6" id="dw-rate" class="small-text" name="<?php echo esc_attr( OPTION ); ?>[rate]" value="<?php echo esc_attr( (string) $s['rate'] ); ?>"></td>
						</tr>
						<tr>
							<th scope="row"><?php esc_html_e( 'Options', 'describewright' ); ?></th>
							<td>
								<label><input type="checkbox" name="<?php echo esc_attr( OPTION ); ?>[default_on]" value="1" <?php checked( $s['default_on'], 1 ); ?>> <?php esc_html_e( 'Turn audio description on by default', 'describewright' ); ?></label><br>
								<label><input type="checkbox" name="<?php echo esc_attr( OPTION ); ?>[show_text]" value="1" <?php checked( $s['show_text'], 1 ); ?>> <?php esc_html_e( 'Show each description as text under the video while it is read', 'describewright' ); ?></label><br>
								<label><input type="checkbox" name="<?php echo esc_attr( OPTION ); ?>[auto_transcript]" value="1" <?php checked( $s['auto_transcript'], 1 ); ?>> <?php esc_html_e( 'Add a described transcript below every described video block', 'describewright' ); ?></label>
							</td>
						</tr>
					</table>
					<?php submit_button( __( 'Save settings', 'describewright' ) ); ?>
				</form>
			</details>
			<?php
			/**
			 * Lets Pro add its own settings here.
			 */
			do_action( 'describewright_admin_after_settings' );
			?>
		<?php endif; ?>

		<div class="describewright-pro-box">
			<h2><?php esc_html_e( 'Describewright Pro', 'describewright' ); ?></h2>
			<ul>
				<li><?php esc_html_e( 'Describe the whole video library in one queue, with a list of files to retry.', 'describewright' ); ?></li>
				<li><?php esc_html_e( 'Extended description: the player waits while a long description is read.', 'describewright' ); ?></li>
				<li><?php esc_html_e( 'Translate descriptions into 30 languages, with the same timing.', 'describewright' ); ?></li>
			</ul>
			<p><a class="button" href="<?php echo esc_url( pro_url() ); ?>" target="_blank" rel="noopener"><?php esc_html_e( 'Read about Pro', 'describewright' ); ?></a></p>
		</div>
	</div>
	<?php
}
