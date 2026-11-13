<?php
/**
 * Description track storage: one WebVTT file per video and language.
 *
 * Files live in uploads/describewright/{attachment-id}-{lang}.vtt. Each cue is one
 * description, timed to a pause in the speech.
 *
 * @package Describewright
 */

namespace Describewright;

defined( 'ABSPATH' ) || exit;

const META = '_describewright_tracks';

// Folder in uploads. Kept in a constant so the build's text-domain rename cannot touch it.
const UPLOAD_DIR = 'describewright';

/**
 * Filesystem helper.
 *
 * @return \WP_Filesystem_Base|false
 */
function fs() {
	global $wp_filesystem;
	if ( ! function_exists( 'WP_Filesystem' ) ) {
		require_once ABSPATH . 'wp-admin/includes/file.php';
	}
	if ( ! $wp_filesystem && ! WP_Filesystem( false, false, true ) ) {
		return false;
	}
	return $wp_filesystem;
}

/**
 * Uploads sub-directory for description files.
 *
 * @return array{dir:string,url:string}
 */
function storage() {
	$up = wp_upload_dir( null, false );
	return array(
		'dir' => trailingslashit( $up['basedir'] ) . UPLOAD_DIR,
		'url' => trailingslashit( $up['baseurl'] ) . UPLOAD_DIR,
	);
}

/**
 * Whether a language code looks valid (en, sv, pt-br …).
 *
 * @param string $lang Code.
 * @return bool
 */
function valid_lang( $lang ) {
	return (bool) preg_match( '/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/', (string) $lang );
}

/**
 * Whether an attachment is a video we can describe.
 *
 * @param int $id Attachment ID.
 * @return bool
 */
function is_video( $id ) {
	$ok = 'attachment' === get_post_type( (int) $id ) && 0 === strpos( (string) get_post_mime_type( (int) $id ), 'video/' );
	/**
	 * Filters whether a post can hold description tracks.
	 *
	 * @param bool $ok Whether it is a video attachment.
	 * @param int  $id Post ID.
	 */
	return (bool) apply_filters( 'describewright_is_describable', $ok, (int) $id );
}

/**
 * Tracks saved for a video, keyed by language.
 *
 * @param int $id Attachment ID.
 * @return array<string, array{label:string,updated:int,cues:int,url:string}>
 */
function get_tracks( $id ) {
	$meta = get_post_meta( (int) $id, META, true );
	if ( ! is_array( $meta ) ) {
		return array();
	}
	$base = storage();
	$out  = array();
	foreach ( $meta as $lang => $t ) {
		if ( ! valid_lang( $lang ) || ! is_array( $t ) ) {
			continue;
		}
		$updated      = isset( $t['updated'] ) ? (int) $t['updated'] : 0;
		$out[ $lang ] = array(
			'label'   => isset( $t['label'] ) ? (string) $t['label'] : $lang,
			'updated' => $updated,
			'cues'    => isset( $t['cues'] ) ? (int) $t['cues'] : 0,
			'url'     => add_query_arg( 'ver', $updated, $base['url'] . '/' . (int) $id . '-' . $lang . '.vtt' ),
		);
	}
	return $out;
}

/**
 * Normalise and check WebVTT text from the browser.
 *
 * @param string $vtt Raw text.
 * @return string|\WP_Error
 */
function clean_vtt( $vtt ) {
	$vtt = str_replace( array( "\r\n", "\r" ), "\n", (string) $vtt );
	$vtt = preg_replace( '/^\xEF\xBB\xBF/', '', $vtt );
	if ( strlen( $vtt ) > MB_IN_BYTES ) {
		return new \WP_Error( 'describewright_too_big', __( 'The description file is larger than 1 MB.', 'describewright' ), array( 'status' => 400 ) );
	}
	if ( 0 !== strpos( ltrim( $vtt ), 'WEBVTT' ) ) {
		return new \WP_Error( 'describewright_not_vtt', __( 'Descriptions must be in WebVTT format and start with "WEBVTT".', 'describewright' ), array( 'status' => 400 ) );
	}
	$cues = parse_vtt( $vtt );
	if ( ! $cues ) {
		return new \WP_Error( 'describewright_empty', __( 'There are no descriptions to save.', 'describewright' ), array( 'status' => 400 ) );
	}
	// Rebuild the file from the parsed cues so only plain text and times are stored.
	return to_vtt( $cues );
}

/**
 * Build WebVTT from cues.
 *
 * @param array<int, array{start:float,end:float,text:string,id?:string}> $cues Cues.
 * @return string
 */
function to_vtt( $cues ) {
	$out = "WEBVTT\n";
	foreach ( $cues as $c ) {
		$id   = ! empty( $c['id'] ) && preg_match( '/^ext-[a-z0-9-]*$/', $c['id'] ) ? $c['id'] . "\n" : '';
		$out .= "\n" . $id . vtt_time( $c['start'] ) . ' --> '. vtt_time( max( $c['end'], $c['start'] + 0.5 ) ) . "\n" . str_replace( '-->', '->', $c['text'] ) . "\n";
	}
	return $out;
}

/**
 * Seconds to "hh:mm:ss.mmm".
 *
 * @param float $s Seconds.
 * @return string
 */
function vtt_time( $s ) {
	$ms = (int) round( max( 0, (float) $s ) * 1000 );
	return sprintf( '%02d:%02d:%02d.%03d', intdiv( $ms, 3600000 ), intdiv( $ms % 3600000, 60000 ), intdiv( $ms % 60000, 1000 ), $ms % 1000 );
}

// Track lock: how long a request waits for it, and after how many seconds a lock left by a request that
// died is taken over.
const LOCK_WAIT = 15;
const LOCK_TTL  = 60;

/**
 * Run $fn while holding this video's track lock, so saves, translations and deletions of one video happen
 * one at a time, also across requests. The lock is a row in the options table added with INSERT IGNORE,
 * which only one request can do (MySQL, MariaDB and SQLite), the way WordPress locks core updates. Inside
 * the lock the video's track list is read fresh, so every check and change sees the other requests' work.
 *
 * @param int      $id Attachment ID.
 * @param callable $fn Work to do; its return value is returned.
 * @return mixed|\WP_Error The callback's result, or an error when the lock stays taken.
 */
function with_track_lock( $id, $fn ) {
	global $wpdb;
	$name  = 'describewright_lock_' . (int) $id;
	$token = time() . '|' . wp_generate_uuid4();
	$until = microtime( true ) + LOCK_WAIT;
	// phpcs:disable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching -- an atomic lock row, as WP_Upgrader::create_lock() uses.
	while ( ! $wpdb->query( $wpdb->prepare( 'INSERT IGNORE INTO %i (option_name, option_value, autoload) VALUES (%s, %s, %s)', $wpdb->options, $name, $token, 'no' ) ) ) {
		$held = (string) $wpdb->get_var( $wpdb->prepare( 'SELECT option_value FROM %i WHERE option_name = %s', $wpdb->options, $name ) );
		if ( '' !== $held && (int) $held < time() - LOCK_TTL ) {
			// Left by a request that died: remove exactly that row, then try again.
			$wpdb->query( $wpdb->prepare( 'DELETE FROM %i WHERE option_name = %s AND option_value = %s', $wpdb->options, $name, $held ) );
			continue;
		}
		if ( microtime( true ) > $until ) {
			return new \WP_Error( 'describewright_busy', __( 'The descriptions of this video are being saved in another window. Try again in a moment.', 'describewright' ), array( 'status' => 409 ) );
		}
		usleep( 100000 );
	}
	try {
		wp_cache_delete( (int) $id, 'post_meta' );
		return $fn();
	} finally {
		$wpdb->query( $wpdb->prepare( 'DELETE FROM %i WHERE option_name = %s AND option_value = %s', $wpdb->options, $name, $token ) );
	}
	// phpcs:enable
}

/**
 * Save the track list of a video and confirm it was stored.
 *
 * @param int   $id   Attachment ID.
 * @param array $meta Tracks by language; empty removes the list.
 * @return bool
 */
function store_tracks( $id, $meta ) {
	if ( ! $meta ) {
		return delete_post_meta( (int) $id, META ) || ! metadata_exists( 'post', (int) $id, META );
	}
	if ( update_post_meta( (int) $id, META, $meta ) ) {
		return true;
	}
	// update_post_meta() also returns false when nothing changed: check what is stored.
	wp_cache_delete( (int) $id, 'post_meta' );
	return get_post_meta( (int) $id, META, true ) === $meta;
}

/**
 * Save a track for a video.
 *
 * @param int    $id         Attachment ID.
 * @param string $lang       Language code.
 * @param string $vtt        WebVTT text (already cleaned).
 * @param string $label      Label shown in the player.
 * @param bool   $if_missing Only save when the video has no track in this language yet (409 otherwise).
 * @param string $base_hash  Hash of the track the editor loaded (track_hash()); when the stored track is a
 *                           different one by now, nothing is saved (409 describewright_changed). Empty: no check.
 * @return true|\WP_Error
 */
function save_track( $id, $lang, $vtt, $label, $if_missing = false, $base_hash = '' ) {
	$fs = fs();
	$st = storage();
	if ( ! $fs ) {
		return new \WP_Error( 'describewright_fs', __( 'Could not access the uploads folder.', 'describewright' ), array( 'status' => 500 ) );
	}
	if ( ! $fs->is_dir( $st['dir'] ) && ! wp_mkdir_p( $st['dir'] ) ) {
		return new \WP_Error( 'describewright_mkdir', __( 'Could not create the descriptions folder in uploads.', 'describewright' ), array( 'status' => 500 ) );
	}
	if ( ! $fs->exists( $st['dir'] . '/.htaccess' ) ) {
		$fs->put_contents( $st['dir'] . '/.htaccess', "AddType text/vtt .vtt\nAddCharset utf-8 .vtt\n", FS_CHMOD_FILE );
	}
	return with_track_lock(
		$id,
		function () use ( $fs, $st, $id, $lang, $vtt, $label, $if_missing, $base_hash ) {
			// Checked inside the lock: a video deleted while the AI was working gets no orphan track.
			if ( ! is_video( $id ) ) {
				return new \WP_Error( 'describewright_not_video', __( 'That video no longer exists.', 'describewright' ), array( 'status' => 404 ) );
			}
			$meta = get_post_meta( (int) $id, META, true );
			$meta = is_array( $meta ) ? $meta : array();
			if ( $if_missing && isset( $meta[ $lang ] ) ) {
				return new \WP_Error( 'describewright_exists', __( 'This video already has descriptions in that language. They were kept.', 'describewright' ), array( 'status' => 409 ) );
			}
			$file = $st['dir'] . '/' . (int) $id . '-' . $lang . '.vtt';
			$old  = $fs->exists( $file ) ? $fs->get_contents( $file ) : null;
			// Saved in another window or by another person since this editor loaded it: never overwritten unasked.
			if ( '' !== $base_hash && isset( $meta[ $lang ] ) && null !== $old && ! hash_equals( track_hash( (string) $old ), $base_hash ) ) {
				return new \WP_Error( 'describewright_changed', __( 'These descriptions were changed in another window since you opened them.', 'describewright' ), array( 'status' => 409 ) );
			}
			if ( ! $fs->put_contents( $file, $vtt, FS_CHMOD_FILE ) ) {
				return new \WP_Error( 'describewright_write', __( 'Could not write the description file.', 'describewright' ), array( 'status' => 500 ) );
			}
			$meta[ $lang ] = array(
				'label'   => $label,
				'updated' => time(),
				'cues'    => count( parse_vtt( $vtt ) ),
			);
			if ( ! store_tracks( $id, $meta ) ) {
				// The file and the track list must agree: put the previous file back.
				if ( null === $old ) {
					$fs->delete( $file );
				} else {
					$fs->put_contents( $file, $old, FS_CHMOD_FILE );
				}
				return new \WP_Error( 'describewright_meta', __( 'Could not save the list of description tracks.', 'describewright' ), array( 'status' => 500 ) );
			}
			return true;
		}
	);
}

/**
 * Delete one track (or all tracks when $lang is null).
 *
 * @param int         $id   Attachment ID.
 * @param string|null $lang Language code.
 * @return true|\WP_Error
 */
function delete_track( $id, $lang = null ) {
	$fs = fs();
	$st = storage();
	return with_track_lock(
		$id,
		function () use ( $fs, $st, $id, $lang ) {
			$meta = get_post_meta( (int) $id, META, true );
			$meta = is_array( $meta ) ? $meta : array();
			$gone = null === $lang ? array_keys( $meta ) : array( $lang );
			$fail = null;
			foreach ( $gone as $l ) {
				$file = $st['dir'] . '/' . (int) $id . '-' . $l . '.vtt';
				if ( valid_lang( $l ) && $fs && $fs->exists( $file ) && ! $fs->delete( $file ) ) {
					// Keep this language listed: its file is still there.
					$fail = new \WP_Error( 'describewright_delete', __( 'Could not delete the description file.', 'describewright' ), array( 'status' => 500 ) );
					continue;
				}
				unset( $meta[ $l ] );
			}
			if ( ! store_tracks( $id, $meta ) ) {
				return new \WP_Error( 'describewright_meta', __( 'Could not save the list of description tracks.', 'describewright' ), array( 'status' => 500 ) );
			}
			return $fail ? $fail : true;
		}
	);
}
add_action(
	'delete_attachment',
	function ( $id ) {
		delete_track( $id );
		// The video is gone, so every description file of it goes, also one missing from the track list.
		$fs = fs();
		if ( $fs ) {
			foreach ( (array) glob( storage()['dir'] . '/' . (int) $id . '-*.vtt' ) as $file ) {
				$fs->delete( $file );
			}
		}
	}
);

/**
 * The version of a stored track, so a save can tell whether it is still replacing what the editor loaded.
 *
 * @param string $vtt WebVTT text.
 * @return string
 */
function track_hash( $vtt ) {
	return md5( (string) $vtt );
}

/**
 * Read a saved track's WebVTT text.
 *
 * @param int    $id   Attachment ID.
 * @param string $lang Language code.
 * @return string
 */
function read_track( $id, $lang ) {
	$fs = fs();
	if ( ! $fs || ! valid_lang( $lang ) ) {
		return '';
	}
	$file = storage()['dir'] . '/' . (int) $id . '-' . $lang . '.vtt';
	return $fs->exists( $file ) ? (string) $fs->get_contents( $file ) : '';
}

/**
 * Turn "01:02:03.456" or "02:03.456" into seconds.
 *
 * @param string $t Timestamp.
 * @return float
 */
function vtt_seconds( $t ) {
	$parts = array_reverse( explode( ':', trim( str_replace( ',', '.', $t ) ) ) );
	$secs  = 0.0;
	foreach ( $parts as $i => $p ) {
		$secs += (float) $p * pow( 60, $i );
	}
	return $secs;
}

/**
 * Parse WebVTT (or SRT-style) text into cues.
 *
 * @param string $vtt Text.
 * @return array<int, array{start:float,end:float,text:string}>
 */
function parse_vtt( $vtt ) {
	$cues   = array();
	$blocks = preg_split( "/\n\s*\n/", str_replace( array( "\r\n", "\r" ), "\n", (string) $vtt ) );
	foreach ( $blocks as $block ) {
		$lines = explode( "\n", trim( $block ) );
		foreach ( $lines as $i => $line ) {
			if ( ! preg_match( '/^\s*([\d:.,]+)\s+-->\s+([\d:.,]+)/', $line, $m ) ) {
				continue;
			}
			$text = trim( preg_replace( '/\s+/', ' ', wp_strip_all_tags( implode( ' ', array_slice( $lines, $i + 1 ) ) ) ) );
			if ( '' !== $text ) {
				$cue = array(
					'start' => vtt_seconds( $m[1] ),
					'end'   => vtt_seconds( $m[2] ),
					'text'  => $text,
				);
				// "ext-…" before the times marks an extended description (the player pauses the video).
				if ( $i > 0 && preg_match( '/^ext-[a-z0-9-]*$/', trim( $lines[ $i - 1 ] ) ) ) {
					$cue['id'] = trim( $lines[ $i - 1 ] );
				}
				$cues[] = $cue;
			}
			break;
		}
	}
	usort(
		$cues,
		function ( $a, $b ) {
			return $a['start'] <=> $b['start'];
		}
	);
	return $cues;
}

/**
 * Speech cues for a video from Captionwright, when that plugin has captions for it.
 * Used to find the pauses and to give the AI the spoken context.
 *
 * @param int    $id   Attachment ID.
 * @param string $lang Preferred language.
 * @return array{lang:string,cues:array<int, array{start:float,end:float,text:string}>}
 */
function caption_cues( $id, $lang = '' ) {
	$none = array(
		'lang' => '',
		'cues' => array(),
	);
	if ( ! function_exists( '\Captionwright\get_tracks' ) || ! function_exists( '\Captionwright\read_track' ) || ! function_exists( '\Captionwright\parse_vtt' ) ) {
		return $none;
	}
	$tracks = \Captionwright\get_tracks( (int) $id );
	if ( ! $tracks ) {
		return $none;
	}
	$pick = isset( $tracks[ $lang ] ) ? $lang : (string) array_key_first( $tracks );
	return array(
		'lang' => $pick,
		'cues' => \Captionwright\parse_vtt( \Captionwright\read_track( (int) $id, $pick ) ),
	);
}
