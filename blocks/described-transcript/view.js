/* Described transcript: clicking a time plays this transcript's own video from there. */
( function () {
	// The same file always gives the same key: host and full path, without protocol, query or hash.
	// Two uploads named video.mp4 in different folders therefore never match each other.
	function key( url ) {
		try {
			const u = new URL( url, document.baseURI );
			return u.host + decodeURIComponent( u.pathname );
		} catch ( e ) {
			return '';
		}
	}
	function sources( v ) {
		return [ v.currentSrc, v.src, v.getAttribute( 'src' ) ]
			.concat( Array.from( v.querySelectorAll( 'source' ) ).map( ( s ) => s.src || s.getAttribute( 'src' ) ) )
			.filter( Boolean );
	}
	// Of several players for the same file, the one closest before the transcript, else the first after it.
	function nearest( box, list ) {
		let before = null;
		for ( const v of list ) {
			if ( v.compareDocumentPosition( box ) & Node.DOCUMENT_POSITION_FOLLOWING ) {
				before = v;
			} else {
				return before || v;
			}
		}
		return before;
	}
	function findVideo( box ) {
		const videos = Array.from( document.querySelectorAll( 'video' ) );
		// 1. The player Describewright marked with this transcript's attachment.
		const id = box.getAttribute( 'data-attachment' );
		if ( id ) {
			const own = videos.filter( ( v ) => v.querySelector( 'track[data-describewright-media="' + id + '"]' ) );
			if ( own.length ) {
				return nearest( box, own );
			}
		}
		// 2. A player of exactly the same file (complete URL), for videos without Describewright's tracks.
		const want = key( box.getAttribute( 'data-media' ) || '' );
		if ( ! want ) {
			return null;
		}
		const same = videos.filter( ( v ) => sources( v ).some( ( s ) => key( s ) === want ) );
		return same.length ? nearest( box, same ) : null;
	}
	document.addEventListener( 'click', ( e ) => {
		const btn = e.target.closest( '.describewright-transcript__time' );
		if ( ! btn ) {
			return;
		}
		const box = btn.closest( '[data-media]' );
		const video = box && findVideo( box );
		if ( ! video ) {
			return;
		}
		video.currentTime = parseFloat( btn.getAttribute( 'data-start' ) ) || 0;
		video.play();
		video.focus();
	} );
} )();
