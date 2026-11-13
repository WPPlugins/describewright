( function ( wp ) {
	const el = wp.element.createElement;
	const { useEffect, useRef, useState } = wp.element;
	const { __ } = wp.i18n;
	const { InspectorControls, useBlockProps } = wp.blockEditor;
	const { Button, PanelBody, SelectControl, TextControl, ToggleControl, Placeholder, Spinner } = wp.components;
	const ServerSideRender = wp.serverSideRender;
	const PER_PAGE = 20;

	// Described videos one page at a time, newest first, filtered by the search text.
	function useDescribedVideos( search ) {
		const [ state, setState ] = useState( { items: null, page: 0, pages: 0, error: '', retry: null } );
		const request = useRef( 0 );

		function load( page, replace ) {
			const id = ++request.current;
			let path = '/describewright/v1/media?described=1&per_page=' + PER_PAGE + '&page=' + page;
			if ( search ) {
				path += '&search=' + encodeURIComponent( search );
			}
			return wp.apiFetch( { path, parse: false } )
				.then( ( res ) => res.json().then( ( rows ) => ( { rows, pages: parseInt( res.headers.get( 'X-WP-TotalPages' ) || '1', 10 ) } ) ) )
				.then( ( { rows, pages } ) => {
					if ( id === request.current ) {
						setState( ( s ) => ( { items: replace ? rows : ( s.items || [] ).concat( rows ), page, pages, error: '', retry: null } ) );
					}
				} )
				.catch( ( e ) => {
					if ( id !== request.current ) {
						return;
					}
					// A failed request is shown as an error with Retry, never as an empty or complete list.
					const show = ( msg ) =>
						setState( ( s ) => ( {
							items: replace ? [] : s.items || [],
							page: s.page,
							pages: s.pages,
							error: msg || __( 'The described videos could not be loaded.', 'describewright' ),
							retry: () => load( page, replace ),
						} ) );
					if ( e && 'function' === typeof e.json ) {
						e.json().then( ( b ) => show( b && b.message ), () => show( '' ) );
					} else {
						show( e && e.message );
					}
				} );
		}

		useEffect( () => {
			setState( { items: null, page: 0, pages: 0, error: '', retry: null } );
			const timer = window.setTimeout( () => load( 1, true ), search ? 300 : 0 );
			return () => window.clearTimeout( timer );
		}, [ search ] );

		return [ state, () => load( state.page + 1, false ) ];
	}

	// The chosen video, fetched by its ID so it works however far down the list it is. A failed request is
	// shown with Retry ({ error, retry }) instead of looking like a video without languages.
	function useSelectedVideo( id ) {
		const [ item, setItem ] = useState( null );
		const [ attempt, setAttempt ] = useState( 0 );
		useEffect( () => {
			setItem( null );
			if ( ! id ) {
				return;
			}
			let live = true;
			wp.apiFetch( { path: '/describewright/v1/media?include=' + id } )
				.then( ( rows ) => live && setItem( rows.find( ( m ) => m.id === id ) || false ) )
				.catch( ( e ) => live && setItem( { error: ( e && e.message ) || String( e ), retry: () => setAttempt( ( n ) => n + 1 ) } ) );
			return () => {
				live = false;
			};
		}, [ id, attempt ] );
		return item;
	}

	function MediaPicker( { value, selected, onChange } ) {
		const [ search, setSearch ] = useState( '' );
		const [ list, more ] = useDescribedVideos( search );
		const items = list.items || [];
		const options = [ { label: __( '— Choose a described video —', 'describewright' ), value: 0 } ];
		if ( selected && ! items.some( ( m ) => m.id === selected.id ) ) {
			options.push( { label: selected.title + ' (#' + selected.id + ')', value: selected.id } );
		}
		items.forEach( ( m ) => options.push( { label: m.title + ' (#' + m.id + ')', value: m.id } ) );

		let empty = null;
		if ( list.error ) {
			empty = el(
				'p',
				{ className: 'describewright-transcript-picker__error', role: 'alert' },
				list.error,
				' ',
				el( Button, { variant: 'link', onClick: list.retry }, __( 'Retry', 'describewright' ) )
			);
		} else if ( list.items && ! list.items.length ) {
			empty = el(
				'p',
				{ className: 'describewright-transcript-picker__empty' },
				search
					? __( 'No described videos match that search.', 'describewright' )
					: __( 'No described videos yet. Create audio descriptions under Media → Audio description first.', 'describewright' )
			);
		}

		return el(
			'div',
			{ className: 'describewright-transcript-picker' },
			el( TextControl, {
				label: __( 'Find a video', 'describewright' ),
				type: 'search',
				value: search,
				onChange: setSearch,
				__nextHasNoMarginBottom: true,
			} ),
			list.items === null
				? el( Spinner )
				: el( SelectControl, {
					label: __( 'Video', 'describewright' ),
					value,
					options,
					onChange: ( v ) => onChange( parseInt( v, 10 ) || 0 ),
					__nextHasNoMarginBottom: true,
				} ),
			empty,
			list.items && ! list.error && list.page < list.pages &&
				el( Button, { variant: 'secondary', onClick: more }, __( 'Load more videos', 'describewright' ) )
		);
	}

	wp.blocks.registerBlockType( 'describewright/described-transcript', {
		edit( { attributes, setAttributes } ) {
			const blockProps = useBlockProps();
			const found = useSelectedVideo( attributes.attachmentId );
			const failed = found && found.error ? found : null;
			const current = failed ? null : found;
			const langs = current ? Object.keys( current.tracks ) : [];

			const inspector = el(
				InspectorControls,
				null,
				el(
					PanelBody,
					{ title: __( 'Described transcript', 'describewright' ) },
					el( MediaPicker, { value: attributes.attachmentId, selected: current, onChange: ( id ) => setAttributes( { attachmentId: id, lang: '' } ) } ),
					failed &&
						el(
							'p',
							{ className: 'describewright-transcript-picker__error', role: 'alert' },
							__( 'The chosen video could not be loaded:', 'describewright' ) + ' ' + failed.error,
							' ',
							el( Button, { variant: 'link', onClick: failed.retry }, __( 'Retry', 'describewright' ) )
						),
					langs.length > 1 &&
						el( SelectControl, {
							label: __( 'Language', 'describewright' ),
							value: attributes.lang || langs[ 0 ],
							options: langs.map( ( l ) => ( { label: current.tracks[ l ].label, value: l } ) ),
							onChange: ( lang ) => setAttributes( { lang } ),
							__nextHasNoMarginBottom: true,
						} ),
					el( ToggleControl, {
						label: __( 'Start collapsed', 'describewright' ),
						checked: attributes.collapsed,
						onChange: ( collapsed ) => setAttributes( { collapsed } ),
						__nextHasNoMarginBottom: true,
					} ),
					el( ToggleControl, {
						label: __( 'Show clickable times', 'describewright' ),
						checked: attributes.showTimes,
						onChange: ( showTimes ) => setAttributes( { showTimes } ),
						__nextHasNoMarginBottom: true,
					} )
				)
			);

			if ( ! attributes.attachmentId ) {
				return el(
					'div',
					blockProps,
					inspector,
					el(
						Placeholder,
						{
							icon: 'visibility',
							label: __( 'Described transcript', 'describewright' ),
							instructions: __( 'Pick the video whose described transcript you want to show.', 'describewright' ),
						},
						el( MediaPicker, { value: 0, selected: null, onChange: ( id ) => setAttributes( { attachmentId: id } ) } )
					)
				);
			}

			return el(
				'div',
				blockProps,
				inspector,
				el( ServerSideRender, { block: 'describewright/described-transcript', attributes: Object.assign( {}, attributes, { collapsed: false } ) } )
			);
		},
		save: () => null,
	} );
} )( window.wp );
