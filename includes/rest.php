<?php
/**
 * REST routes used by the admin screen and the block editor.
 *
 * @package Describewright
 */

namespace Describewright;

defined( 'ABSPATH' ) || exit;

const NS         = 'describewright/v1';
const NOTES_META = '_describewright_notes';

add_action( 'rest_api_init', __NAMESPACE__ . '\\register_routes' );

/**
 * Register routes.
 */
function register_routes() {
	$can_upload = function () {
		return current_user_can( 'upload_files' );
	};
	$can_edit   = function ( \WP_REST_Request $req ) {
		$id = (int) $req['id'];
		return current_user_can( 'upload_files' ) && current_user_can( 'edit_post', $id );
	};
	$can_admin  = function () {
		return current_user_can( 'manage_options' );
	};

	register_rest_route(
		NS,
		'/media',
		array(
			'methods'             => 'GET',
			'callback'            => __NAMESPACE__ . '\\rest_list',
			'permission_callback' => $can_upload,
		)
	);
	register_rest_route(
		NS,
		'/media/(?P<id>\d+)/tracks',
		array(
			'methods'             => 'POST',
			'callback'            => __NAMESPACE__ . '\\rest_save',
			'permission_callback' => $can_edit,
			'args'                => array(
				'lang'  => array(
					'type'     => 'string',
					'required' => true,
				),
				'label'      => array( 'type' => 'string' ),
				'vtt'        => array(
					'type'     => 'string',
					'required' => true,
				),
				// A background save (such as a queue) sends if_missing: a track saved meanwhile (editor, another tab) is never replaced.
				'if_missing' => array(
					'type'    => 'boolean',
					'default' => false,
				),
				// The editor sends the hash of the track it loaded: a track changed elsewhere since then is not replaced.
				'base_hash'  => array(
					'type'    => 'string',
					'default' => '',
				),
			),
		)
	);
	register_rest_route(
		NS,
		'/media/(?P<id>\d+)/tracks/(?P<lang>[a-z0-9-]+)',
		array(
			array(
				'methods'             => 'GET',
				'callback'            => __NAMESPACE__ . '\\rest_read',
				'permission_callback' => $can_edit,
			),
			array(
				'methods'             => 'DELETE',
				'callback'            => __NAMESPACE__ . '\\rest_delete',
				'permission_callback' => $can_edit,
			),
		)
	);
	register_rest_route(
		NS,
		'/media/(?P<id>\d+)/notes',
		array(
			'methods'             => 'POST',
			'callback'            => __NAMESPACE__ . '\\rest_notes',
			'permission_callback' => $can_edit,
			'args'                => array( 'notes' => array( 'type' => 'string' ) ),
		)
	);
	register_rest_route(
		NS,
		'/media/(?P<id>\d+)/speech',
		array(
			'methods'             => 'GET',
			'callback'            => __NAMESPACE__ . '\\rest_speech',
			'permission_callback' => $can_edit,
		)
	);
	register_rest_route(
		NS,
		'/media/(?P<id>\d+)/describe',
		array(
			'methods'             => 'POST',
			'callback'            => __NAMESPACE__ . '\\rest_describe',
			'permission_callback' => $can_edit,
		)
	);
	register_rest_route(
		NS,
		'/test',
		array(
			'methods'             => 'POST',
			'callback'            => __NAMESPACE__ . '\\rest_test',
			'permission_callback' => $can_admin,
		)
	);
}

/**
 * One list row.
 *
 * @param \WP_Post $p Attachment.
 * @return array<string, mixed>
 */
function media_row( $p ) {
	$meta = wp_get_attachment_metadata( $p->ID );
	$caps = caption_cues( $p->ID );
	// Listing needs upload rights only; the notes and the work (describe) need this video's edit right.
	$edit = current_user_can( 'edit_post', $p->ID );
	return array(
		'id'       => $p->ID,
		'title'    => get_the_title( $p ),
		'mime'     => $p->post_mime_type,
		'url'      => wp_get_attachment_url( $p->ID ),
		'length'   => is_array( $meta ) && isset( $meta['length'] ) ? (float) $meta['length'] : 0,
		'tracks'   => get_tracks( $p->ID ),
		'captions' => '' !== $caps['lang'] ? $caps['lang'] : '',
		'notes'    => $edit ? (string) get_post_meta( $p->ID, NOTES_META, true ) : '',
		'can_edit' => $edit,
	);
}

/**
 * List video attachments, newest first, one page at a time (at most 100 per page).
 * Optional: described=1 (only videos with descriptions), search (title text), include (comma-separated IDs).
 * The X-WP-Total and X-WP-TotalPages headers give the totals. per_page above 100 is refused, not cut.
 *
 * @param \WP_REST_Request $req Request.
 * @return \WP_REST_Response|\WP_Error
 */
function rest_list( \WP_REST_Request $req ) {
	$per_page = (int) $req->get_param( 'per_page' );
	if ( $per_page > 100 ) {
		return new \WP_Error( 'describewright_per_page', __( 'per_page can be at most 100. Use page to fetch the rest.', 'describewright' ), array( 'status' => 400 ) );
	}
	$args = array(
		'post_type'      => 'attachment',
		'post_status'    => 'inherit',
		'post_mime_type' => 'video',
		'posts_per_page' => $per_page > 0 ? $per_page : 100,
		'paged'          => max( 1, (int) $req->get_param( 'page' ) ),
		// The ID breaks ties between videos with the same date, so pages never repeat or skip a video.
		'orderby'        => array(
			'date' => 'DESC',
			'ID'   => 'DESC',
		),
	);
	if ( $req->get_param( 'described' ) ) {
		$args['meta_key'] = META; // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_key -- small, admin-only list.
	}
	$search = trim( (string) $req->get_param( 'search' ) );
	if ( '' !== $search ) {
		$args['s'] = $search;
	}
	$include = array_filter( array_map( 'absint', wp_parse_list( (string) $req->get_param( 'include' ) ) ) );
	if ( $include ) {
		$args['post__in'] = $include;
		$args['orderby']  = 'post__in';
	}
	$query = new \WP_Query( $args );
	$out   = array_map( __NAMESPACE__ . '\\media_row', $query->posts );
	/**
	 * Filters the video list.
	 *
	 * @param array            $out List.
	 * @param \WP_REST_Request $req Request.
	 */
	$response = rest_ensure_response( apply_filters( 'describewright_media_list', $out, $req ) );
	$response->header( 'X-WP-Total', (string) $query->found_posts );
	$response->header( 'X-WP-TotalPages', (string) $query->max_num_pages );
	return $response;
}

/**
 * Save a description track.
 *
 * @param \WP_REST_Request $req Request.
 * @return \WP_REST_Response|\WP_Error
 */
function rest_save( \WP_REST_Request $req ) {
	$id   = (int) $req['id'];
	$lang = strtolower( (string) $req['lang'] );
	if ( ! is_video( $id ) ) {
		return new \WP_Error( 'describewright_not_video', __( 'That file is not a video.', 'describewright' ), array( 'status' => 404 ) );
	}
	if ( ! valid_lang( $lang ) ) {
		return new \WP_Error( 'describewright_lang', __( 'Invalid language code.', 'describewright' ), array( 'status' => 400 ) );
	}
	$vtt = clean_vtt( (string) $req['vtt'] );
	if ( is_wp_error( $vtt ) ) {
		return $vtt;
	}
	$label = sanitize_text_field( (string) $req['label'] );
	// if_missing is checked inside the video's track lock, so a track saved meanwhile is never replaced.
	$saved = save_track( $id, $lang, $vtt, '' !== $label ? $label : lang_name( $lang ), (bool) $req['if_missing'], (string) $req['base_hash'] );
	if ( is_wp_error( $saved ) ) {
		return $saved;
	}
	return rest_ensure_response(
		array(
			'tracks' => get_tracks( $id ),
			'hash'   => track_hash( $vtt ),
		)
	);
}

/**
 * Return a track's WebVTT text and cues for editing.
 *
 * @param \WP_REST_Request $req Request.
 * @return \WP_REST_Response|\WP_Error
 */
function rest_read( \WP_REST_Request $req ) {
	$vtt = read_track( (int) $req['id'], (string) $req['lang'] );
	if ( '' === $vtt ) {
		return new \WP_Error( 'describewright_missing', __( 'No descriptions saved in that language.', 'describewright' ), array( 'status' => 404 ) );
	}
	return rest_ensure_response(
		array(
			'vtt'  => $vtt,
			'cues' => parse_vtt( $vtt ),
			'hash' => track_hash( $vtt ),
		)
	);
}

/**
 * Delete a description track.
 *
 * @param \WP_REST_Request $req Request.
 * @return \WP_REST_Response|\WP_Error
 */
function rest_delete( \WP_REST_Request $req ) {
	$deleted = delete_track( (int) $req['id'], (string) $req['lang'] );
	if ( is_wp_error( $deleted ) ) {
		return $deleted;
	}
	return rest_ensure_response( array( 'tracks' => get_tracks( (int) $req['id'] ) ) );
}

/**
 * Save the editor's notes for a video (names, context for the AI).
 *
 * @param \WP_REST_Request $req Request.
 * @return \WP_REST_Response
 */
function rest_notes( \WP_REST_Request $req ) {
	$notes = sanitize_textarea_field( (string) $req['notes'] );
	// Refused, not cut: the AI must get exactly what the editor shows.
	if ( mb_strlen( $notes ) > 2000 ) {
		return new \WP_Error( 'describewright_notes', __( 'Notes for the AI can be at most 2,000 characters.', 'describewright' ), array( 'status' => 400 ) );
	}
	if ( '' === $notes ) {
		delete_post_meta( (int) $req['id'], NOTES_META );
	} else {
		update_post_meta( (int) $req['id'], NOTES_META, $notes );
	}
	return rest_ensure_response( array( 'notes' => $notes ) );
}

/**
 * Speech cues from Captionwright, if it has captions for the video.
 *
 * @param \WP_REST_Request $req Request.
 * @return \WP_REST_Response
 */
function rest_speech( \WP_REST_Request $req ) {
	return rest_ensure_response( caption_cues( (int) $req['id'], sanitize_key( (string) $req->get_param( 'lang' ) ) ) );
}

/**
 * Describe the pauses of one stretch of a video.
 *
 * @param \WP_REST_Request $req Request.
 * @return \WP_REST_Response|\WP_Error
 */
function rest_describe( \WP_REST_Request $req ) {
	$id = (int) $req['id'];
	if ( ! is_video( $id ) ) {
		return new \WP_Error( 'describewright_not_video', __( 'That file is not a video.', 'describewright' ), array( 'status' => 404 ) );
	}
	if ( ! ai_ready() ) {
		return new \WP_Error( 'describewright_no_ai', __( 'WordPress AI is not available. Describewright needs WordPress 7.0 or later and a provider under Settings → Connectors.', 'describewright' ), array( 'status' => 400 ) );
	}
	// Request limits are enforced by refusing, never by cutting: the browser sends at most 14 frames, 8 pauses and
	// the speech around those pauses per request.
	$frames = (array) $req->get_param( 'frames' );
	$limits = array(
		'frames'   => 24,
		'pauses'   => 60,
		'speech'   => 400,
		'previous' => 4,
	);
	foreach ( $limits as $param => $max ) {
		if ( count( (array) $req->get_param( $param ) ) > $max ) {
			return new \WP_Error(
				'describewright_too_many',
				/* translators: 1: request field, 2: maximum count */
				sprintf( __( 'Too many %1$s in one request (at most %2$d). Nothing was sent to the AI service.', 'describewright' ), $param, $max ),
				array( 'status' => 400 )
			);
		}
	}
	// Malformed input is refused as a whole, never filtered: the browser maps the replies to its own pauses.
	foreach ( $frames as $f ) {
		if ( ! is_array( $f ) || ! isset( $f['t'] ) || ! is_numeric( $f['t'] ) || 0 !== strpos( (string) ( $f['image'] ?? '' ), 'data:image/jpeg;base64,' ) || strlen( (string) $f['image'] ) > 800000 ) {
			return new \WP_Error( 'describewright_frame', __( 'A frame was missing, too large or not a JPEG still. Nothing was sent to the AI service.', 'describewright' ), array( 'status' => 400 ) );
		}
	}
	$pauses = array();
	foreach ( (array) $req->get_param( 'pauses' ) as $p ) {
		if ( ! is_array( $p ) || ! isset( $p['start'], $p['end'] ) || ! is_numeric( $p['start'] ) || ! is_numeric( $p['end'] ) || (float) $p['end'] <= (float) $p['start'] ) {
			return new \WP_Error( 'describewright_pause', __( 'A pause has no valid start and end time. Nothing was sent to the AI service.', 'describewright' ), array( 'status' => 400 ) );
		}
		$pauses[] = array(
			'start' => (float) $p['start'],
			'end'   => (float) $p['end'],
			'words' => (int) ( $p['words'] ?? 8 ),
		);
	}
	if ( $pauses && ! $frames ) {
		return new \WP_Error( 'describewright_frame', __( 'Pauses were sent without any frames to describe. Nothing was sent to the AI service.', 'describewright' ), array( 'status' => 400 ) );
	}
	$speech = array();
	foreach ( (array) $req->get_param( 'speech' ) as $c ) {
		if ( ! is_array( $c ) || ! isset( $c['start'], $c['text'] ) || ! is_numeric( $c['start'] ) ) {
			return new \WP_Error( 'describewright_speech', __( 'A caption line has no start time or text. Nothing was sent to the AI service.', 'describewright' ), array( 'status' => 400 ) );
		}
		$text = sanitize_text_field( (string) $c['text'] );
		if ( mb_strlen( $text ) > 2000 ) {
			return new \WP_Error( 'describewright_speech', __( 'A caption line is longer than 2,000 characters. Nothing was sent to the AI service.', 'describewright' ), array( 'status' => 400 ) );
		}
		$speech[] = array(
			'start' => (float) $c['start'],
			'end'   => (float) ( $c['end'] ?? $c['start'] ),
			'text'  => $text,
		);
	}
	// A missing language uses the default; a wrong one is refused before any AI request.
	$lang = strtolower( (string) $req->get_param( 'lang' ) );
	if ( '' === $lang ) {
		$lang = settings()['language'];
	} elseif ( ! valid_lang( $lang ) ) {
		return new \WP_Error( 'describewright_lang', __( 'Invalid language code. Nothing was sent to the AI service.', 'describewright' ), array( 'status' => 400 ) );
	}
	$style = (string) $req->get_param( 'style' );
	$out   = describe(
		array(
			'title'    => get_the_title( $id ),
			'notes'    => (string) get_post_meta( $id, NOTES_META, true ),
			'lang'     => $lang,
			// The style chosen in the editor wins; the saved default only fills in a missing or unknown value.
			'style'    => in_array( $style, array( 'concise', 'detailed' ), true ) ? $style : settings()['style'],
			'pauses'   => $pauses,
			'frames'   => $frames,
			'speech'   => $speech,
			'previous' => array_map( 'sanitize_text_field', (array) $req->get_param( 'previous' ) ),
		)
	);
	if ( is_wp_error( $out ) ) {
		return $out;
	}
	return rest_ensure_response( array( 'descriptions' => $out ) );
}

/**
 * Test the AI connection.
 *
 * @return \WP_REST_Response|\WP_Error
 */
function rest_test() {
	if ( ! ai_ready() ) {
		return new \WP_Error( 'describewright_no_ai', __( 'WordPress AI is not available. Describewright needs WordPress 7.0 or later and a provider under Settings → Connectors.', 'describewright' ), array( 'status' => 400 ) );
	}
	$ok = test_connection();
	return is_wp_error( $ok ) ? $ok : rest_ensure_response( array( 'ok' => true ) );
}
