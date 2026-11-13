<?php
/**
 * Server render for the Described transcript block.
 *
 * @package Describewright
 *
 * @var array $attributes Block attributes.
 */

defined( 'ABSPATH' ) || exit;

echo \Describewright\render_transcript( $attributes, get_block_wrapper_attributes( array( 'class' => 'describewright-transcript' ) ) ); // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- escaped in render_transcript().
