<?php
defined( 'ABSPATH' ) || exit;

return array(
	'dependencies' => array( 'wp-api-fetch', 'wp-block-editor', 'wp-blocks', 'wp-components', 'wp-element', 'wp-i18n', 'wp-server-side-render' ),
	// The plugin's version, so the editor script is fetched again after every update.
	'version'      => defined( 'DESCRIBEWRIGHT_VERSION' ) ? DESCRIBEWRIGHT_VERSION : '1',
);
