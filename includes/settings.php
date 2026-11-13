<?php
/**
 * Settings: AI service, description style and the player.
 *
 * @package Describewright
 */

namespace Describewright;

defined( 'ABSPATH' ) || exit;

const OPTION = 'describewright_settings';

/**
 * Saved settings with defaults filled in.
 *
 * @return array<string, mixed>
 */
function settings() {
	$s = get_option( OPTION, array() );
	$s = array_merge(
		array(
			'provider'        => 'wp',
			'language'        => site_lang(),
			'style'           => 'concise',
			'min_pause'       => 1.5,
			'default_on'      => 0,
			'show_text'       => 1,
			'voice_mode'      => 'speak',
			'rate'            => 1.0,
			'auto_transcript' => 0,
		),
		is_array( $s ) ? $s : array()
	);
	// The free plugin uses only WordPress' AI client; values another edition saved for other services are left out.
	$s             = array_intersect_key( $s, array_flip( array( 'provider', 'language', 'style', 'min_pause', 'default_on', 'show_text', 'voice_mode', 'rate', 'auto_transcript' ) ) );
	$s['provider'] = 'wp';
	return $s;
}

/**
 * Two-letter language of the site (en, sv, de …).
 *
 * @return string
 */
function site_lang() {
	$l = strtolower( substr( (string) get_locale(), 0, 2 ) );
	return preg_match( '/^[a-z]{2}$/', $l ) ? $l : 'en';
}

/**
 * A notice on the settings page about a value that was not saved as entered. Settings saved outside the
 * settings page (WP-CLI, code) have no page to show it on.
 *
 * @param string $code    Notice code.
 * @param string $message Text.
 * @param string $type    error or warning.
 */
function settings_notice( $code, $message, $type = 'error' ) {
	if ( function_exists( 'add_settings_error' ) ) {
		add_settings_error( OPTION, $code, $message, $type );
	}
}

/**
 * Sanitize the settings form.
 *
 * @param mixed $in Raw input.
 * @return array<string, mixed>
 */
function sanitize_settings( $in ) {
	$in  = is_array( $in ) ? $in : array();
	$out = array();

	// The free plugin uses only WordPress' AI client (Settings → Connectors).
	$out['provider'] = 'wp';
	$saved           = get_option( OPTION, array() );
	$saved           = is_array( $saved ) ? $saved : array();

	$lang = strtolower( sanitize_text_field( (string) ( $in['language'] ?? '' ) ) );
	if ( valid_lang( $lang ) ) {
		$out['language'] = $lang;
	} else {
		// Not replaced silently: the saved language stays and the settings page says why.
		$out['language'] = valid_lang( (string) ( $saved['language'] ?? '' ) ) ? $saved['language'] : site_lang();
		settings_notice( 'describewright_language', sprintf( /* translators: %s: the language code that was kept */ __( 'Enter a language code such as en, sv or de. The language stays %s.', 'describewright' ), $out['language'] ) );
	}
	$out['style'] = in_array( $in['style'] ?? '', array( 'concise', 'detailed' ), true ) ? $in['style'] : 'concise';
	$pause        = (float) ( $in['min_pause'] ?? 1.5 );
	$out['min_pause'] = min( 5.0, max( 0.8, $pause ) );
	if ( abs( $out['min_pause'] - $pause ) > 0.001 ) {
		settings_notice( 'describewright_min_pause', sprintf( /* translators: %s: seconds that were saved */ __( 'The shortest pause can be 0.8 to 5 seconds, so %s seconds was saved.', 'describewright' ), number_format_i18n( $out['min_pause'], 1 ) ), 'warning' );
	}

	$out['default_on']      = empty( $in['default_on'] ) ? 0 : 1;
	$out['show_text']       = empty( $in['show_text'] ) ? 0 : 1;
	$out['voice_mode']      = in_array( $in['voice_mode'] ?? '', array( 'speak', 'screenreader' ), true ) ? $in['voice_mode'] : 'speak';
	$rate                   = (float) ( $in['rate'] ?? 1.0 );
	$out['rate']            = min( 1.6, max( 0.7, $rate ) );
	if ( abs( $out['rate'] - $rate ) > 0.001 ) {
		settings_notice( 'describewright_rate', sprintf( /* translators: %s: speed that was saved */ __( 'The reading speed can be 0.7 to 1.6, so %s was saved.', 'describewright' ), number_format_i18n( $out['rate'], 1 ) ), 'warning' );
	}
	$out['auto_transcript'] = empty( $in['auto_transcript'] ) ? 0 : 1;
	return $out;
}

/**
 * Settings that are safe to send to the browser (no key).
 *
 * @return array<string, mixed>
 */
function public_settings() {
	$s = settings();
	$s['wp_ai']     = wp_ai_available();
	$s['ai_ready']  = ai_ready();
	return $s;
}
