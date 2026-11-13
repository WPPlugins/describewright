<?php
/**
 * Front end: add the descriptions track and the audio-description button to videos,
 * and render the described transcript.
 *
 * @package Describewright
 */

namespace Describewright;

defined( 'ABSPATH' ) || exit;

/**
 * Insert description tracks into a <video> element's HTML.
 *
 * @param string $html HTML containing a video element.
 * @param int    $id   Attachment ID.
 * @return string
 */
function inject_tracks( $html, $id ) {
	$tracks = get_tracks( $id );
	if ( ! $tracks || false === stripos( $html, '</video>' ) || false !== stripos( $html, 'kind="descriptions"' ) ) {
		return $html;
	}
	$add = '';
	foreach ( $tracks as $lang => $t ) {
		// data-describewright-media ties the player to its attachment, so a transcript finds its own video.
		$add .= sprintf(
			'<track kind="descriptions" src="%1$s" srclang="%2$s" label="%3$s" data-describewright-media="%4$d">',
			esc_url( $t['url'] ),
			esc_attr( $lang ),
			esc_attr( $t['label'] ),
			(int) $id
		);
	}
	enqueue_player();
	$pos = strripos( $html, '</video>' );
	return substr( $html, 0, $pos ) . $add . substr( $html, $pos );
}

/**
 * Load the player script once.
 */
function enqueue_player() {
	if ( wp_script_is( 'describewright-player', 'enqueued' ) ) {
		return;
	}
	$s = settings();
	wp_enqueue_style( 'describewright-player' );
	wp_enqueue_script( 'describewright-player' );
	wp_add_inline_script(
		'describewright-player',
		'window.describewrightPlayer = ' . wp_json_encode(
			array(
				'voiceMode' => $s['voice_mode'],
				'rate'      => (float) $s['rate'],
				'defaultOn' => (bool) $s['default_on'],
				'showText'  => (bool) $s['show_text'],
				'i18n'      => array(
					'button'      => __( 'Audio description', 'describewright' ),
					'on'          => __( 'On', 'describewright' ),
					'off'         => __( 'Off', 'describewright' ),
					'description' => __( 'Description:', 'describewright' ),
				),
			)
		) . ';',
		'before'
	);
}

add_filter(
	'render_block_core/video',
	function ( $html, $block ) {
		$id = isset( $block['attrs']['id'] ) ? (int) $block['attrs']['id'] : 0;
		if ( ! $id ) {
			return $html;
		}
		$html = inject_tracks( $html, $id );
		if ( settings()['auto_transcript'] && get_tracks( $id ) ) {
			$html .= render_transcript( array( 'attachmentId' => $id ) );
		}
		return $html;
	},
	20,
	2
);

add_filter(
	'wp_video_shortcode',
	function ( $output, $atts ) {
		foreach ( array( 'src', 'mp4', 'webm', 'm4v', 'ogv', 'mov' ) as $key ) {
			if ( ! empty( $atts[ $key ] ) ) {
				$id = attachment_url_to_postid( $atts[ $key ] );
				if ( $id ) {
					return inject_tracks( $output, $id );
				}
			}
		}
		return $output;
	},
	20,
	2
);

/**
 * Format seconds as m:ss or h:mm:ss.
 *
 * @param float $s Seconds.
 * @return string
 */
function clock( $s ) {
	$s = (int) floor( $s );
	return $s >= 3600
		? sprintf( '%d:%02d:%02d', intdiv( $s, 3600 ), intdiv( $s % 3600, 60 ), $s % 60 )
		: sprintf( '%d:%02d', intdiv( $s, 60 ), $s % 60 );
}

/**
 * Described transcript: the speech (from Captionwright, when it has captions) and the
 * descriptions in time order. A text alternative for WCAG 1.2.3 and 1.2.8.
 *
 * @param array<string, mixed> $atts attachmentId, lang, collapsed, showTimes.
 * @param string               $wrapper Extra wrapper attributes (from blocks).
 * @return string
 */
function render_transcript( $atts, $wrapper = '' ) {
	$id     = isset( $atts['attachmentId'] ) ? (int) $atts['attachmentId'] : 0;
	$tracks = $id ? get_tracks( $id ) : array();
	if ( ! $tracks ) {
		return '';
	}
	$lang  = isset( $atts['lang'] ) && isset( $tracks[ $atts['lang'] ] ) ? $atts['lang'] : (string) array_key_first( $tracks );
	$items = array();
	foreach ( parse_vtt( read_track( $id, $lang ) ) as $c ) {
		$items[] = $c + array( 'kind' => 'description' );
	}
	$speech = caption_cues( $id, $lang );
	foreach ( $speech['cues'] as $c ) {
		$items[] = $c + array( 'kind' => 'speech' );
	}
	if ( ! $items ) {
		return '';
	}
	usort(
		$items,
		function ( $a, $b ) {
			return $a['start'] <=> $b['start'];
		}
	);
	$times     = ! isset( $atts['showTimes'] ) || (bool) $atts['showTimes'];
	$collapsed = ! isset( $atts['collapsed'] ) || (bool) $atts['collapsed'];
	wp_enqueue_style( 'describewright-transcript' );
	wp_enqueue_script( 'describewright-transcript-view' );

	$body = '';
	foreach ( $items as $it ) {
		$time = $times ? sprintf(
			'<button type="button" class="describewright-transcript__time" data-start="%1$s" aria-label="%2$s">%3$s</button> ',
			esc_attr( (string) $it['start'] ),
			/* translators: %s: timestamp such as 1:05 */
			esc_attr( sprintf( __( 'Play from %s', 'describewright' ), clock( $it['start'] ) ) ),
			esc_html( clock( $it['start'] ) )
		) : '';
		if ( 'description' === $it['kind'] ) {
			$body .= sprintf(
				'<p class="describewright-transcript__description">%1$s<strong>%2$s</strong> %3$s</p>',
				$time,
				esc_html__( 'Description:', 'describewright' ),
				esc_html( $it['text'] )
			);
		} else {
			$body .= sprintf( '<p>%1$s%2$s</p>', $time, esc_html( $it['text'] ) );
		}
	}
	$title = sprintf(
		/* translators: %s: video title */
		__( 'Described transcript: %s', 'describewright' ),
		get_the_title( $id )
	);
	$note = $speech['cues'] ? '' : '<p class="describewright-transcript__note">' . esc_html__( 'This transcript lists the visual descriptions only.', 'describewright' ) . '</p>';

	return sprintf(
		'<div %1$s data-media="%2$s" data-attachment="%8$d" lang="%3$s"><details%4$s><summary>%5$s</summary><div class="describewright-transcript__body">%6$s%7$s</div></details></div>',
		'' !== $wrapper ? $wrapper : 'class="describewright-transcript"',
		esc_url( (string) wp_get_attachment_url( $id ) ),
		esc_attr( $lang ),
		$collapsed ? '' : ' open',
		esc_html( $title ),
		$note,
		$body,
		(int) $id
	);
}

add_action(
	'init',
	function () {
		wp_register_style( 'describewright-player', DESCRIBEWRIGHT_URL . 'assets/player.css', array(), DESCRIBEWRIGHT_VERSION . '.' . filemtime( DESCRIBEWRIGHT_DIR . 'assets/player.css' ) );
		wp_register_script(
			'describewright-player',
			DESCRIBEWRIGHT_URL . 'assets/player.js',
			array(),
			DESCRIBEWRIGHT_VERSION . '.' . filemtime( DESCRIBEWRIGHT_DIR . 'assets/player.js' ),
			array(
				'in_footer' => true,
				'strategy'  => 'defer',
			)
		);
		wp_register_style( 'describewright-transcript', DESCRIBEWRIGHT_URL . 'blocks/described-transcript/style.css', array(), DESCRIBEWRIGHT_VERSION . '.' . filemtime( DESCRIBEWRIGHT_DIR . 'blocks/described-transcript/style.css' ) );
		wp_register_script(
			'describewright-transcript-view',
			DESCRIBEWRIGHT_URL . 'blocks/described-transcript/view.js',
			array(),
			DESCRIBEWRIGHT_VERSION . '.' . filemtime( DESCRIBEWRIGHT_DIR . 'blocks/described-transcript/view.js' ),
			array(
				'in_footer' => true,
				'strategy'  => 'defer',
			)
		);
		register_block_type( DESCRIBEWRIGHT_DIR . 'blocks/described-transcript' );
		add_shortcode(
			'describewright_transcript',
			function ( $atts ) {
				$atts = shortcode_atts(
					array(
						'id'        => 0,
						'lang'      => '',
						'collapsed' => 'yes',
						'times'     => 'yes',
					),
					$atts,
					'describewright_transcript'
				);
				return render_transcript(
					array(
						'attachmentId' => (int) $atts['id'],
						'lang'         => sanitize_key( $atts['lang'] ),
						'collapsed'    => 'no' !== $atts['collapsed'],
						'showTimes'    => 'no' !== $atts['times'],
					)
				);
			}
		);
	}
);
