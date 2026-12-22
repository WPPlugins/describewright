<?php
/**
 * The AI describer. The browser sends still frames and the pauses in the speech;
 * the site asks WordPress' AI client (Settings → Connectors) to write one
 * description per pause.
 *
 * @package Describewright
 */

namespace Describewright;

defined( 'ABSPATH' ) || exit;

// A 32×32 red JPEG: the connection test, and the image that makes WordPress AI count only models that can see.
const TEST_IMAGE = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgQEBMQExYWFhYWFhoYGhsbGxoaGhobGxsdHR0iIiIdHR0bGx0dICAiIiUmJSMjIiMmJigoKDAwLi44ODpFRVP/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAYHEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgAIAAgAwEiAAIRAAMRAP/aAAwDAQACEQMRAD8AiwEo38AAAAAB/9k=';

/**
 * Whether WordPress' own AI client (7.0+, Settings → Connectors) exists. This is all a page load asks. Whether a
 * provider is set up is checked by wp_ai_ready() when an action starts, because that check can make the provider
 * list its models.
 *
 * @return bool
 */
function wp_ai_available() {
	return function_exists( 'wp_ai_client_prompt' );
}

/**
 * Whether WordPress' AI client has a provider with a model that reads images and writes text. The prompt builder
 * passes its snake_case methods on through __call(), so method_exists() cannot see them: they are called, and a
 * failure counts as "no".
 *
 * @return bool
 */
function wp_ai_ready() {
	if ( ! wp_ai_available() ) {
		return false;
	}
	try {
		// With an image attached, only models that accept images count.
		$builder = wp_ai_client_prompt( 'test' )->with_file( TEST_IMAGE, 'image/jpeg' );
		return is_object( $builder ) && true === $builder->is_supported_for_text_generation();
	} catch ( \Throwable $e ) {
		return false;
	}
}

/**
 * Whether WordPress' AI client is there. The provider itself is checked when an action starts (wp_ai_ready()).
 *
 * @return bool
 */
function ai_ready() {
	return wp_ai_available();
}

/**
 * Ask the AI with text and images through WordPress' AI client (Settings → Connectors).
 *
 * @param string   $system System instructions.
 * @param string   $text   User text.
 * @param string[] $images JPEG data URIs, in order, each preceded by its caption in $labels.
 * @param string[] $labels One label per image ("Frame at 12.5 s").
 * @return string|\WP_Error
 */
function ask( $system, $text, $images = array(), $labels = array() ) {
	return ask_wp( $system, $text, $images, $labels );
}

/**
 * Ask WordPress' AI client (7.0+). The images are attached as files.
 *
 * @param string   $system System instructions.
 * @param string   $text   User text.
 * @param string[] $images JPEG data URIs.
 * @param string[] $labels Labels.
 * @return string|\WP_Error
 */
function ask_wp( $system, $text, $images, $labels ) {
	if ( ! wp_ai_ready() ) {
		return new \WP_Error( 'describewright_no_ai', __( 'WordPress AI is not set up. Add a provider whose models can look at images under Settings → Connectors.', 'describewright' ), array( 'status' => 400 ) );
	}
	// WordPress' AI client gives up after 30 seconds by default. That is short for up to 14 pictures and 8
	// descriptions, or for a model that thinks before it answers, so this one request gets 180 seconds.
	$timeout = function () {
		return 180;
	};
	add_filter( 'wp_ai_client_default_request_timeout', $timeout );
	try {
		$prompt = $text;
		foreach ( $labels as $i => $label ) {
			$prompt .= "\n" . $label . ' = image ' . ( $i + 1 );
		}
		// The builder keeps a step that fails and generate_text() then returns it as a WP_Error.
		$b = wp_ai_client_prompt( $prompt )->using_system_instruction( $system );
		foreach ( $images as $uri ) {
			$b = $b->with_file( $uri, 'image/jpeg' );
		}
		$out = $b->generate_text();
	} catch ( \Throwable $e ) {
		$out = new \WP_Error( 'describewright_ai', $e->getMessage(), array( 'status' => 502 ) );
	}
	remove_filter( 'wp_ai_client_default_request_timeout', $timeout );
	return is_wp_error( $out ) ? $out : (string) $out;
}

/**
 * English name of a language code, for the prompt.
 *
 * @param string $code Code.
 * @return string
 */
function lang_name( $code ) {
	$names = array(
		'ar' => 'Arabic',
		'bg' => 'Bulgarian',
		'cs' => 'Czech',
		'da' => 'Danish',
		'de' => 'German',
		'el' => 'Greek',
		'en' => 'English',
		'es' => 'Spanish',
		'et' => 'Estonian',
		'fi' => 'Finnish',
		'fr' => 'French',
		'he' => 'Hebrew',
		'hi' => 'Hindi',
		'hu' => 'Hungarian',
		'id' => 'Indonesian',
		'it' => 'Italian',
		'ja' => 'Japanese',
		'ko' => 'Korean',
		'lt' => 'Lithuanian',
		'lv' => 'Latvian',
		'nb' => 'Norwegian Bokmål',
		'nl' => 'Dutch',
		'no' => 'Norwegian',
		'pl' => 'Polish',
		'pt' => 'Portuguese',
		'ro' => 'Romanian',
		'ru' => 'Russian',
		'sk' => 'Slovak',
		'sv' => 'Swedish',
		'tr' => 'Turkish',
		'uk' => 'Ukrainian',
		'zh' => 'Chinese',
	);
	$base = substr( (string) $code, 0, 2 );
	return $names[ $code ] ?? ( $names[ $base ] ?? $code );
}

/**
 * Instructions for the describer, based on the DCMP Description Key and WCAG 1.2.5.
 *
 * @param string $lang  Language code.
 * @param string $style concise|detailed.
 * @return string
 */
function system_prompt( $lang, $style ) {
	$detail = 'detailed' === $style
		? 'Use the full word budget when the picture has a lot to tell.'
		: 'Be brief: describe only what matters most. Use fewer words than the budget when you can.';
	return 'You are a professional audio describer. You write audio description for blind and low-vision viewers, '
		. 'following the DCMP Description Key and WCAG 2.1 success criterion 1.2.5 (Audio Description, Prerecorded).' . "\n"
		. 'Rules:' . "\n"
		. '- Describe only what is visible and important for understanding the video, and is NOT already clear from the speech.' . "\n"
		. '- Write in the present tense, third person, plain and objective. Say what you see, not what it means. No "we see", no camera talk unless it matters.' . "\n"
		. '- Read out important on-screen text (titles, names, captions on slides, signs, numbers) word for word, e.g. "Text: Budget 2027."' . "\n"
		. '- Name people only when their name is shown or spoken. Otherwise describe neutrally ("a woman in a blue jacket"). Do not guess age, ethnicity, gender identity or emotions you cannot see; describe visible expressions ("smiles").' . "\n"
		. '- Describe the setting at the start and whenever the scene changes.' . "\n"
		. '- Never describe sound, music or what is said.' . "\n"
		. '- Each description must fit its pause: never exceed the "max_words" of that pause. Short plain sentences.' . "\n"
		. '- If nothing important is new in a pause, return an empty text for it. Do not repeat earlier descriptions.' . "\n"
		. '- ' . $detail . "\n"
		. '- Write in ' . lang_name( $lang ) . '.' . "\n"
		. 'Reply with ONLY JSON in this form, no comments: {"descriptions":[{"pause":0,"text":"..."}]}';
}

/**
 * Describe the pauses of one stretch of video.
 *
 * @param array<string, mixed> $args {
 *     @type string $title    Video title.
 *     @type string $notes    Notes from the editor (names, context).
 *     @type string $lang     Language code.
 *     @type string $style    concise|detailed.
 *     @type array  $pauses   [{start, end, words}].
 *     @type array  $frames   [{t, image}] with JPEG data URIs.
 *     @type array  $speech   [{start, end, text}] spoken lines around this stretch.
 *     @type array  $previous Earlier descriptions, for continuity.
 * }
 * @return array<int, array{pause:int,text:string}>|\WP_Error
 */
function describe( $args ) {
	$pauses = array_values( (array) ( $args['pauses'] ?? array() ) );
	if ( ! $pauses ) {
		return array();
	}
	$list = array();
	foreach ( $pauses as $i => $p ) {
		$list[] = array(
			'pause'     => $i,
			'start'     => round( (float) $p['start'], 1 ),
			'end'       => round( (float) $p['end'], 1 ),
			'max_words' => max( 2, (int) $p['words'] ),
		);
	}
	$speech = array();
	foreach ( (array) ( $args['speech'] ?? array() ) as $c ) {
		$speech[] = '[' . round( (float) $c['start'], 1 ) . 's] ' . wp_strip_all_tags( (string) $c['text'] );
	}
	$text = 'Video title: ' . wp_strip_all_tags( (string) ( $args['title'] ?? '' ) ) . "\n";
	if ( '' !== trim( (string) ( $args['notes'] ?? '' ) ) ) {
		$text .= 'Notes from the editor (names and context you may use): ' . wp_strip_all_tags( (string) $args['notes'] ) . "\n";
	}
	if ( ! empty( $args['previous'] ) ) {
		$text .= 'Already described earlier (do not repeat): ' . implode( ' | ', array_map( 'wp_strip_all_tags', array_slice( (array) $args['previous'], -4 ) ) ) . "\n";
	}
	$text .= "\nSpeech in this part of the video (with start times):\n" . ( $speech ? implode( "\n", $speech ) : '(no speech)' ) . "\n";
	$text .= "\nPauses to fill (times in seconds):\n" . wp_json_encode( $list ) . "\n";
	$text .= "\nThe frames below are stills from the video, each labelled with its time. Use the frames at or just before each pause.";

	$images = array();
	$labels = array();
	foreach ( (array) ( $args['frames'] ?? array() ) as $f ) {
		$uri = (string) ( $f['image'] ?? '' );
		if ( 0 !== strpos( $uri, 'data:image/jpeg;base64,' ) ) {
			continue;
		}
		$images[] = $uri;
		$labels[] = 'Frame at ' . round( (float) $f['t'], 1 ) . ' s:';
	}

	$system = system_prompt( (string) ( $args['lang'] ?? 'en' ), (string) ( $args['style'] ?? 'concise' ) );
	for ( $try = 0; $try < 2; $try++ ) {
		$reply = ask( $system, $text, $images, $labels );
		if ( is_wp_error( $reply ) ) {
			return $reply;
		}
		$out = parse_descriptions( $reply, count( $pauses ) );
		if ( null !== $out ) {
			return $out;
		}
	}
	return new \WP_Error( 'describewright_format', __( 'The AI service did not answer in the expected format. Try again, or choose a different model.', 'describewright' ), array( 'status' => 502 ) );
}

/**
 * Read {"descriptions":[{"pause":n,"text":"…"}]} from an AI reply (tolerates code fences and extra text).
 *
 * @param string $reply  Reply text.
 * @param int    $pauses Number of pauses asked for.
 * @return array<int, array{pause:int,text:string}>|null Null when unreadable.
 */
function parse_descriptions( $reply, $pauses ) {
	$start = strpos( $reply, '{' );
	$end   = strrpos( $reply, '}' );
	$data  = false !== $start && false !== $end ? json_decode( substr( $reply, $start, $end - $start + 1 ), true ) : null;
	$items = is_array( $data ) ? ( $data['descriptions'] ?? null ) : null;
	if ( null === $items ) {
		// Some models reply with a bare array.
		$s     = strpos( $reply, '[' );
		$e     = strrpos( $reply, ']' );
		$items = false !== $s && false !== $e ? json_decode( substr( $reply, $s, $e - $s + 1 ), true ) : null;
	}
	if ( ! is_array( $items ) ) {
		return null;
	}
	$out = array();
	foreach ( $items as $it ) {
		if ( ! is_array( $it ) || ! isset( $it['pause'] ) ) {
			continue;
		}
		$n    = (int) $it['pause'];
		$text = trim( preg_replace( '/\s+/', ' ', wp_strip_all_tags( (string) ( $it['text'] ?? '' ) ) ) );
		if ( $n >= 0 && $n < $pauses && '' !== $text ) {
			$out[] = array(
				'pause' => $n,
				'text'  => $text,
			);
		}
	}
	return $out;
}

/**
 * Check that the AI service answers and can read an image.
 *
 * @return true|\WP_Error
 */
function test_connection() {
	$reply = ask( 'Answer with one word.', 'What is the main colour of this image?', array( TEST_IMAGE ), array( 'Image:' ) );
	if ( is_wp_error( $reply ) ) {
		return $reply;
	}
	// A text-only model can answer without seeing the image; the test image is plain red.
	if ( ! preg_match( '/\b(red|crimson|scarlet)\b/i', (string) $reply ) ) {
		return new \WP_Error(
			'describewright_no_vision',
			sprintf(
				/* translators: %s: the model's answer */
				__( 'The model answered, but it does not seem to see images (asked for the colour of a red test image, it said: "%s"). Set up a provider whose models accept images under Settings → Connectors.', 'describewright' ),
				mb_substr( wp_strip_all_tags( (string) $reply ), 0, 60 )
			),
			array( 'status' => 400 )
		);
	}
	return true;
}
