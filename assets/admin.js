/* Describewright admin: the video list, the describer (pauses, scenes, frames, AI) and the editor. */
( function () {
	const cfg = window.describewrightConfig || {};
	const S = cfg.settings || {};
	const { __, _n, sprintf } = wp.i18n;
	const WORDS_PER_SECOND = 2.6;

	/* ---------- helpers ---------- */

	function h( tag, attrs, ...kids ) {
		const el = document.createElement( tag );
		Object.entries( attrs || {} ).forEach( ( [ k, v ] ) => {
			if ( v === false || v === null || v === undefined ) {
				return;
			}
			if ( k === 'class' ) {
				el.className = v;
			} else if ( k.startsWith( 'on' ) ) {
				el.addEventListener( k.slice( 2 ), v );
			} else if ( k === 'text' ) {
				el.textContent = v;
			} else {
				el.setAttribute( k, v === true ? '' : v );
			}
		} );
		kids.flat().forEach( ( k ) => k !== null && k !== undefined && k !== false && el.append( k ) );
		return el;
	}
	function api( path, opts ) {
		return wp.apiFetch( Object.assign( { path: '/describewright/v1' + path }, opts || {} ) );
	}
	function errorText( e ) {
		if ( e && e.name === 'SecurityError' ) {
			return __( 'The browser may not read frames from this video because it is on another domain. Allow cross-origin requests (CORS) from this site on that storage.', 'describewright' );
		}
		return ( e && e.message ) || String( e );
	}
	function clock( s ) {
		s = Math.max( 0, s );
		const m = Math.floor( s / 60 );
		const sec = s - m * 60;
		return m + ':' + sec.toFixed( 1 ).padStart( 4, '0' );
	}
	function parseClock( v ) {
		const p = String( v ).trim().split( ':' ).map( parseFloat );
		if ( p.some( isNaN ) ) {
			return NaN;
		}
		return p.reduce( ( a, x ) => a * 60 + x, 0 );
	}
	function words( text ) {
		return ( String( text ).trim().match( /\S+/g ) || [] ).length;
	}
	// The voice reads WORDS_PER_SECOND at rate 1; the "Speaking rate" setting changes that here as in the player.
	const SPEED = WORDS_PER_SECOND * ( parseFloat( S.rate ) || 1 );
	function budget( start, end ) {
		return Math.max( 2, Math.floor( ( end - start - 0.4 ) * SPEED ) );
	}
	// Where a description goes in a pause: a moment after the speech stops, and ending just before it starts again.
	// The word limit sent to the AI is the budget of exactly this window, so a new description always fits it.
	function cueWindow( p ) {
		return { start: Math.min( p.start + 0.2, p.end - 0.5 ), end: p.end - 0.05 };
	}
	function vttTime( s ) {
		const ms = Math.round( Math.max( 0, s ) * 1000 );
		const hh = Math.floor( ms / 3600000 );
		const mm = Math.floor( ( ms % 3600000 ) / 60000 );
		const ss = Math.floor( ( ms % 60000 ) / 1000 );
		return String( hh ).padStart( 2, '0' ) + ':' + String( mm ).padStart( 2, '0' ) + ':' + String( ss ).padStart( 2, '0' ) + '.' + String( ms % 1000 ).padStart( 3, '0' );
	}
	function toVtt( cues ) {
		return 'WEBVTT\n' + cues
			.filter( ( c ) => c.text.trim() )
			.sort( ( a, b ) => a.start - b.start )
			.map( ( c, i ) => '\n' + ( c.extended ? 'ext-' + ( i + 1 ) + '\n' : '' ) + vttTime( c.start ) + ' --> ' + vttTime( Math.max( c.end, c.start + 0.5 ) ) + '\n' + c.text.trim().replace( /-->/g, '->' ) + '\n' )
			.join( '' );
	}
	function parseVtt( vtt ) {
		const out = [];
		String( vtt ).replace( /\r/g, '' ).split( /\n\s*\n/ ).forEach( ( block ) => {
			const lines = block.trim().split( '\n' );
			const i = lines.findIndex( ( l ) => /-->/.test( l ) );
			if ( i < 0 ) {
				return;
			}
			const m = lines[ i ].match( /([\d:.,]+)\s+-->\s+([\d:.,]+)/ );
			const text = lines.slice( i + 1 ).join( ' ' ).replace( /<[^>]+>/g, '' ).trim();
			if ( m && text ) {
				out.push( { start: parseClock( m[ 1 ].replace( ',', '.' ) ), end: parseClock( m[ 2 ].replace( ',', '.' ) ), text, extended: i > 0 && /^ext-/.test( lines[ i - 1 ].trim() ) } );
			}
		} );
		return out;
	}
	function download( name, text ) {
		const a = h( 'a', { href: URL.createObjectURL( new Blob( [ text ], { type: 'text/vtt' } ) ), download: name } );
		document.body.append( a );
		a.click();
		a.remove();
	}

	/* ---------- the describer ---------- */

	// Does the file have a sound track at all? Read from the container itself: MP4/MOV list a "soun" handler per
	// audio track, WebM/Matroska name each audio codec "A_…" in the track header. null when the format is unknown.
	function hasSoundTrack( buf ) {
		const b = new Uint8Array( buf );
		const at = ( i, s ) => {
			for ( let k = 0; k < s.length; k++ ) {
				if ( b[ i + k ] !== s.charCodeAt( k ) ) {
					return false;
				}
			}
			return true;
		};
		if ( b.length > 12 && at( 4, 'ftyp' ) ) {
			for ( let i = 0; i < b.length - 16; i++ ) {
				if ( b[ i ] === 0x68 && at( i, 'hdlr' ) && at( i + 12, 'soun' ) ) {
					return true;
				}
			}
			return false;
		}
		if ( b.length > 4 && b[ 0 ] === 0x1a && b[ 1 ] === 0x45 && b[ 2 ] === 0xdf && b[ 3 ] === 0xa3 ) {
			// CodecID element (0x86, one-byte size) holding "A_…". The track list sits at the start of the file.
			const end = Math.min( b.length - 4, 4 * 1024 * 1024 );
			for ( let i = 0; i < end; i++ ) {
				if ( b[ i ] === 0x86 && b[ i + 1 ] > 0x80 && b[ i + 2 ] === 0x41 && b[ i + 3 ] === 0x5f ) {
					return true;
				}
			}
			return false;
		}
		return null;
	}

	// Loudness in 50 ms steps (decoded at 8 kHz mono to keep memory low).
	// { silent: true } only for a file that has no sound track at all. A sound track the browser cannot decode
	// is an error (code "audio"): silence is never assumed, because that would put descriptions over speech.
	// The whole file, read in chunks; it fails when no chunk has arrived for VIDEO_IDLE_MS and stops when the
	// signal is aborted, so a held-open response cannot block generation or the queue.
	async function fetchBytes( url, signal ) {
		const ctl = new AbortController();
		const stop = () => ctl.abort();
		let stalled = false;
		let idle = 0;
		const poke = () => {
			window.clearTimeout( idle );
			idle = window.setTimeout( () => {
				stalled = true;
				ctl.abort();
			}, VIDEO_IDLE_MS );
		};
		if ( signal ) {
			if ( signal.aborted ) {
				throw cancelledError();
			}
			signal.addEventListener( 'abort', stop );
		}
		poke();
		try {
			const res = await fetch( url, { credentials: 'same-origin', signal: ctl.signal } );
			poke();
			if ( ! res.ok ) {
				throw new Error( __( 'The video file could not be downloaded from the Media Library.', 'describewright' ) );
			}
			if ( ! res.body || ! res.body.getReader ) {
				return await res.arrayBuffer();
			}
			// With a known length the chunks are written straight into one buffer (no second copy of the file);
			// otherwise, or when the length was wrong, they are collected and joined at the end.
			const length = parseInt( res.headers.get( 'Content-Length' ) || '', 10 ) || 0;
			let whole = length > 0 ? new Uint8Array( length ) : null;
			let size = 0;
			let parts = [];
			const reader = res.body.getReader();
			for ( ;; ) {
				const { done, value } = await reader.read();
				if ( done ) {
					break;
				}
				poke();
				if ( whole && size + value.length <= whole.length ) {
					whole.set( value, size );
				} else {
					if ( whole ) {
						parts = [ whole.subarray( 0, size ) ];
						whole = null;
					}
					parts.push( value );
				}
				size += value.length;
			}
			if ( whole ) {
				return size === whole.length ? whole.buffer : whole.slice( 0, size ).buffer;
			}
			const out = new Uint8Array( size );
			let at = 0;
			parts.forEach( ( part ) => {
				out.set( part, at );
				at += part.length;
			} );
			return out.buffer;
		} catch ( e ) {
			if ( stalled ) {
				throw stalledError();
			}
			if ( signal && signal.aborted ) {
				throw cancelledError();
			}
			throw e;
		} finally {
			window.clearTimeout( idle );
			if ( signal ) {
				signal.removeEventListener( 'abort', stop );
			}
		}
	}

	async function loudness( url, signal ) {
		const buf = await fetchBytes( url, signal );
		// Checked before decoding: decodeAudioData takes the buffer over, and a file without sound needs no decoding.
		if ( hasSoundTrack( buf ) === false ) {
			return { silent: true };
		}
		const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
		const ctx = new Ctx( 1, 1, 8000 );
		let audio;
		try {
			audio = await ctx.decodeAudioData( buf );
		} catch ( e ) {
			const err = new Error( __( 'The sound of this video could not be analysed in this browser, so Describewright cannot tell where people speak. Add captions with Captionwright, try another browser, or choose "Describe without speech timing" if the video has no speech.', 'describewright' ) );
			err.code = 'audio';
			throw err;
		}
		const data = audio.getChannelData( 0 );
		const step = Math.round( audio.sampleRate * 0.05 );
		const db = new Float32Array( Math.floor( data.length / step ) );
		for ( let i = 0; i < db.length; i++ ) {
			let sum = 0;
			for ( let j = i * step; j < ( i + 1 ) * step; j++ ) {
				sum += data[ j ] * data[ j ];
			}
			db[ i ] = 20 * Math.log10( Math.sqrt( sum / step ) + 1e-9 );
		}
		return { db, step: 0.05, duration: audio.duration };
	}

	// Speech stretches from loudness: adaptive threshold, 300 ms hangover, short gaps bridged.
	function speechFromLoudness( l ) {
		const sorted = Array.from( l.db ).sort( ( a, b ) => a - b );
		const floor = sorted[ Math.floor( sorted.length * 0.15 ) ] || -90;
		const thr = Math.max( floor + 12, -50 );
		const active = Array.from( l.db, ( v ) => v > thr );
		const hang = 6;
		for ( let i = 0, last = -1e9; i < active.length; i++ ) {
			if ( active[ i ] ) {
				last = i;
			} else if ( i - last <= hang ) {
				active[ i ] = true;
			}
		}
		const out = [];
		let start = -1;
		active.forEach( ( a, i ) => {
			if ( a && start < 0 ) {
				start = i;
			}
			if ( ( ! a || i === active.length - 1 ) && start >= 0 ) {
				out.push( { start: start * l.step, end: ( a ? i + 1 : i ) * l.step } );
				start = -1;
			}
		} );
		return out;
	}

	// Pauses between speech stretches, at least minPause long. Long pauses are split.
	function pausesFrom( speech, duration, minPause ) {
		const sorted = speech.slice().sort( ( a, b ) => a.start - b.start );
		const gaps = [];
		let t = 0;
		sorted.forEach( ( s ) => {
			if ( s.start - t >= minPause ) {
				gaps.push( { start: t, end: s.start } );
			}
			t = Math.max( t, s.end );
		} );
		if ( duration - t >= minPause ) {
			gaps.push( { start: t, end: duration } );
		}
		const out = [];
		gaps.forEach( ( g ) => {
			const len = g.end - g.start;
			const parts = len > 14 ? Math.ceil( len / 9 ) : 1;
			for ( let i = 0; i < parts; i++ ) {
				out.push( { start: g.start + ( len * i ) / parts, end: g.start + ( len * ( i + 1 ) ) / parts } );
			}
		} );
		return out.map( ( p ) => Object.assign( p, { words: budget( cueWindow( p ).start, cueWindow( p ).end ) } ) );
	}

	// Loading a video or its sound never waits forever: it fails when no data has arrived for VIDEO_IDLE_MS (a
	// server that holds the response open) and after VIDEO_MAX_MS in any case, and it stops at once when the
	// signal is aborted (the editor was left). The error reaches the caller, so generation reports it and the
	// queue records the video as failed and goes on to the next one.
	const VIDEO_IDLE_MS = 30000;
	const VIDEO_MAX_MS = 180000;
	function cancelledError() {
		const e = new Error( __( 'Stopped.', 'describewright' ) );
		e.code = 'cancelled';
		return e;
	}
	function stalledError() {
		const e = new Error( sprintf( __( 'The video stopped loading: no data arrived for %d seconds. Check the connection and try again.', 'describewright' ), VIDEO_IDLE_MS / 1000 ) );
		e.code = 'video_stalled';
		return e;
	}
	function slowError() {
		const e = new Error( sprintf( __( 'The video did not show its first picture within %d minutes. Try again, or upload a smaller MP4 (H.264) version.', 'describewright' ), VIDEO_MAX_MS / 60000 ) );
		e.code = 'video_slow';
		return e;
	}
	// Ends a hidden video's download and frees its decoder.
	function releaseVideo( v ) {
		if ( v ) {
			v.removeAttribute( 'src' );
			v.load();
		}
	}
	function makeVideo( url, signal ) {
		return new Promise( ( resolve, reject ) => {
			const v = document.createElement( 'video' );
			v.muted = true;
			v.preload = 'auto';
			v.playsInline = true;
			v.crossOrigin = 'anonymous';
			// Browsers do not start loading a video in a hidden tab (another tab in front, a covered window)
			// until it is shown again, so both time limits only run while the tab is visible.
			let idle = 0;
			let cap = 0;
			let capLeft = VIDEO_MAX_MS;
			let capFrom = 0;
			const hidden = () => 'hidden' === document.visibilityState;
			const pause = () => {
				window.clearTimeout( idle );
				if ( capFrom ) {
					window.clearTimeout( cap );
					capLeft -= Date.now() - capFrom;
					capFrom = 0;
				}
			};
			const run = () => {
				poke();
				if ( ! capFrom ) {
					capFrom = Date.now();
					cap = window.setTimeout( () => fail( slowError() ), Math.max( 0, capLeft ) );
				}
			};
			const visibility = () => ( hidden() ? pause() : run() );
			const cleanup = () => {
				pause();
				v.removeEventListener( 'loadeddata', ok );
				v.removeEventListener( 'error', bad );
				v.removeEventListener( 'progress', poke );
				document.removeEventListener( 'visibilitychange', visibility );
				if ( signal ) {
					signal.removeEventListener( 'abort', aborted );
				}
			};
			const fail = ( e ) => {
				cleanup();
				releaseVideo( v );
				reject( e );
			};
			const poke = () => {
				window.clearTimeout( idle );
				if ( ! hidden() ) {
					idle = window.setTimeout( () => fail( stalledError() ), VIDEO_IDLE_MS );
				}
			};
			const ok = () => {
				cleanup();
				resolve( v );
			};
			const bad = () => fail( new Error( __( 'This browser could not open the video. Try an MP4 (H.264) or WebM version.', 'describewright' ) ) );
			const aborted = () => fail( cancelledError() );
			if ( signal && signal.aborted ) {
				reject( cancelledError() );
				return;
			}
			v.addEventListener( 'loadeddata', ok );
			v.addEventListener( 'error', bad );
			v.addEventListener( 'progress', poke );
			if ( signal ) {
				signal.addEventListener( 'abort', aborted );
			}
			document.addEventListener( 'visibilitychange', visibility );
			if ( ! hidden() ) {
				run();
			}
			v.src = url;
		} );
	}

	// Seek and wait until the frame is ready. A seek to the current time fires no
	// "seeked" event, and some browsers drop events, so there is always a time limit.
	// Seek and confirm. Resolves true only when the video has really shown the requested position: a "seeked"
	// event of this seek, after which it is not seeking, has a decoded picture and its current time is within
	// SEEK_TOLERANCE of the target. Resolves false when SEEK_LIMIT_MS runs out first, and 'unseekable' when the
	// browser cannot jump to that time at all. An earlier decoded frame (readyState) never counts as success,
	// and neither does a current time that only echoes the value this code wrote. The listener, frame callback
	// and timers of the seek are removed however it ends.
	const SEEK_LIMIT_MS = 3000;
	const SEEK_TOLERANCE = 0.25;
	// The position each hidden video last really showed: recorded by a "seeked" listener (and at the first
	// picture), cleared whenever a seek starts. Only this record allows answering "already there" at once.
	const shownAt = new WeakMap();
	function track( v ) {
		if ( shownAt.has( v ) ) {
			return;
		}
		shownAt.set( v, ! v.seeking && v.readyState >= 2 ? v.currentTime : null );
		v.addEventListener( 'seeked', () => {
			if ( ! v.seeking && v.readyState >= 2 ) {
				shownAt.set( v, v.currentTime );
			}
		} );
	}
	// Whether the browser can jump to time t (a server without range requests only allows the start).
	function seekableAt( v, t ) {
		const r = v.seekable;
		if ( ! r || ! r.length ) {
			return true;
		}
		for ( let i = 0; i < r.length; i++ ) {
			if ( t >= r.start( i ) - 0.05 && t <= r.end( i ) + 0.05 ) {
				return true;
			}
		}
		return false;
	}
	function seek( v, t ) {
		track( v );
		const target = Math.min( Math.max( 0, t ), Math.max( 0, v.duration - 0.05 ) );
		const was = shownAt.get( v );
		if ( ! v.seeking && v.readyState >= 2 && null !== was && Math.abs( was - target ) < 0.02 ) {
			return Promise.resolve( true );
		}
		if ( ! seekableAt( v, target ) ) {
			return Promise.resolve( 'unseekable' );
		}
		const shows = () => ! v.seeking && v.readyState >= 2 && Math.abs( v.currentTime - target ) <= SEEK_TOLERANCE;
		return new Promise( ( resolve ) => {
			let done = false;
			let limit = 0;
			let grace = 0;
			let callback = 0;
			const end = ( ok ) => {
				if ( done ) {
					return;
				}
				done = true;
				window.clearTimeout( limit );
				window.clearTimeout( grace );
				v.removeEventListener( 'seeked', onSeeked );
				if ( callback && v.cancelVideoFrameCallback ) {
					v.cancelVideoFrameCallback( callback );
				}
				resolve( ok );
			};
			const onSeeked = () => {
				if ( ! shows() || callback || grace ) {
					// A "seeked" for another position (an earlier seek finishing late): keep waiting for ours.
					return;
				}
				// A short wait for the new picture to be painted before it is drawn; the position decides.
				if ( v.requestVideoFrameCallback ) {
					callback = v.requestVideoFrameCallback( () => {
						callback = 0;
						end( shows() );
					} );
					grace = window.setTimeout( () => end( shows() ), 250 );
				} else {
					grace = window.setTimeout( () => end( shows() ), 60 );
				}
			};
			limit = window.setTimeout( () => end( false ), SEEK_LIMIT_MS );
			v.addEventListener( 'seeked', onSeeked );
			shownAt.set( v, null );
			v.currentTime = target;
		} );
	}

	function unseekableError() {
		const e = new Error( __( 'The browser cannot jump within this video because the server does not allow range requests for it, so frames at the pauses cannot be read. Ask your host to allow range requests for media files.', 'describewright' ) );
		e.code = 'video_not_seekable';
		return e;
	}

	// Resolves when the tab is visible (at once if it is).
	function whenShown() {
		return new Promise( ( resolve ) => {
			const check = () => {
				if ( 'hidden' !== document.visibilityState ) {
					document.removeEventListener( 'visibilitychange', check );
					resolve();
				}
			};
			document.addEventListener( 'visibilitychange', check );
			check();
		} );
	}

	// A seek for the describer and the thumbnails. It is tried again until the requested position is
	// confirmed, and no frame is taken before that. Failed seeks add up; after VIDEO_IDLE_MS of them in a row
	// the video counts as stalled and the error ends the description (generation shows it, the queue records
	// the video as failed and goes on). While the tab is hidden the browser may hold the video, so the guard
	// waits for the tab to be shown instead of counting. halt() stops it when the editor is left.
	function stallGuard( halt ) {
		let lost = 0;
		return async ( v, t ) => {
			for ( ;; ) {
				if ( halt ) {
					halt();
				}
				if ( 'hidden' === document.visibilityState ) {
					await whenShown();
					continue;
				}
				const result = await seek( v, t );
				if ( 'unseekable' === result ) {
					throw unseekableError();
				}
				if ( true === result ) {
					lost = 0;
					return;
				}
				lost += SEEK_LIMIT_MS;
				if ( lost >= VIDEO_IDLE_MS ) {
					throw stalledError();
				}
			}
		};
	}

	function frame( v, width, quality ) {
		const w = Math.min( width, v.videoWidth || width );
		const hgt = Math.round( ( w * ( v.videoHeight || 9 ) ) / ( v.videoWidth || 16 ) );
		const c = h( 'canvas', { width: w, height: hgt } );
		c.getContext( '2d' ).drawImage( v, 0, 0, w, hgt );
		return quality ? c.toDataURL( 'image/jpeg', quality ) : c.getContext( '2d' ).getImageData( 0, 0, w, hgt ).data;
	}

	// Times where the picture changes a lot (scene cuts, new slides). halt() throws once the editor is left.
	async function sceneChanges( v, duration, onStep, halt, seekTo ) {
		const step = duration <= 600 ? 1 : duration <= 1800 ? 2 : 3;
		const out = [ 0 ];
		let prev = null;
		for ( let t = 0.2; t < duration; t += step ) {
			halt();
			await seekTo( v, t );
			const px = frame( v, 64 );
			if ( prev ) {
				let diff = 0;
				for ( let i = 0; i < px.length; i += 4 ) {
					diff += Math.abs( px[ i ] - prev[ i ] ) + Math.abs( px[ i + 1 ] - prev[ i + 1 ] ) + Math.abs( px[ i + 2 ] - prev[ i + 2 ] );
				}
				if ( diff / ( px.length * 0.75 ) > 18 ) {
					out.push( t );
				}
			}
			prev = px;
			onStep( t / duration );
		}
		return out;
	}

	// Group pauses into requests of up to 8 pauses and 14 frames each.
	function plan( pauses, scenes, duration ) {
		const windows = [];
		let cur = null;
		let lastEnd = 0;
		pauses.forEach( ( p, i ) => {
			const times = [ Math.min( p.start + 0.3, ( p.start + p.end ) / 2 ) ];
			// The most recent scene change since the previous pause shows what changed.
			const change = scenes.filter( ( s ) => s > lastEnd + 0.5 && s < p.start - 0.3 ).pop();
			if ( change !== undefined ) {
				times.unshift( change + 0.3 );
			}
			if ( i === 0 && p.start > 2 ) {
				times.unshift( 0.5 );
			}
			if ( p.end - p.start > 6 ) {
				times.push( ( p.start + p.end ) / 2 );
			}
			lastEnd = p.end;
			if ( ! cur || cur.pauses.length >= 8 || cur.times.length + times.length > 14 ) {
				cur = { pauses: [], times: [], start: p.start, end: p.end };
				windows.push( cur );
			}
			cur.pauses.push( p );
			cur.times.push( ...times.map( ( t ) => Math.min( Math.max( 0, t ), duration - 0.1 ) ) );
			cur.end = p.end;
		} );
		return windows;
	}

	/**
	 * Describe a video. Returns { cues, pauses }; each cue has start, end, text and a thumbnail.
	 *
	 * @param {Object}   m          Media row.
	 * @param {Object}   opts       { lang, style, notes }.
	 * @param {Function} onProgress ( message, fraction ).
	 */
	async function describeVideo( m, opts, onProgress ) {
		const report = onProgress || ( () => {} );
		const minPause = parseFloat( S.min_pause ) || 1.5;

		report( __( 'Opening the video…', 'describewright' ), 0.02 );
		const v = await makeVideo( m.url, opts.signal );
		// The hidden video is released however the description ends: done, failed or stopped, and at once when
		// the editor is left (not only at the next step).
		const drop = () => releaseVideo( v );
		if ( opts.signal ) {
			opts.signal.addEventListener( 'abort', drop );
		}
		try {
			return await describeOpened( m, opts, report, v, minPause );
		} finally {
			if ( opts.signal ) {
				opts.signal.removeEventListener( 'abort', drop );
			}
			releaseVideo( v );
		}
	}

	async function describeOpened( m, opts, report, v, minPause ) {
		const duration = v.duration && isFinite( v.duration ) ? v.duration : m.length;
		// The editor was left: stop at the next step (sound analysis, scene search, AI request) instead of
		// working for nobody.
		const halt = () => {
			if ( opts.cancelled && opts.cancelled() ) {
				v.removeAttribute( 'src' );
				v.load();
				const e = new Error( __( 'Stopped.', 'describewright' ) );
				e.code = 'cancelled';
				throw e;
			}
		};

		// 1. Where is there room to speak? Use captions when Captionwright has them.
		let speech = [];
		let spoken = [];
		if ( m.captions ) {
			const s = await api( '/media/' + m.id + '/speech?lang=' + encodeURIComponent( opts.lang ), { signal: opts.signal } );
			spoken = ( s && s.cues ) || [];
			speech = spoken.map( ( c ) => ( { start: c.start, end: c.end } ) );
		}
		// Without captions, listen to the sound track. Treating the whole video as one pause happens only for a
		// file without a sound track, or when the editor explicitly chose "Describe without speech timing".
		if ( ! speech.length && ! opts.noSpeechTiming ) {
			halt();
			report( __( 'Listening for the pauses in the speech…', 'describewright' ), 0.05 );
			let l;
			try {
				l = await loudness( m.url, opts.signal );
			} catch ( e ) {
				halt();
				throw e;
			}
			halt();
			speech = l.silent ? [] : speechFromLoudness( l );
		}
		const pauses = pausesFrom( speech, duration, minPause );
		if ( ! pauses.length ) {
			throw new Error( __( 'There are no pauses in the speech long enough for a description. Lower "Shortest pause" in the settings.', 'describewright' ) );
		}

		// 2. Where does the picture change?
		report( __( 'Looking for scene changes…', 'describewright' ), 0.1 );
		const seekTo = stallGuard( halt );
		const scenes = await sceneChanges( v, duration, ( f ) => report( __( 'Looking for scene changes…', 'describewright' ), 0.1 + f * 0.3 ), halt, seekTo );

		if ( ! pauses.length ) {
			throw new Error( __( 'There are no pauses in the speech long enough for a description. Lower "Shortest pause" in the settings.', 'describewright' ) );
		}

		// 3. Describe the pauses, a stretch at a time.
		const windows = plan( pauses, scenes, duration );
		const cues = [];
		const previous = [];
		for ( let w = 0; w < windows.length; w++ ) {
			halt();
			const win = windows[ w ];
			report( sprintf( __( 'Describing part %1$d of %2$d…', 'describewright' ), w + 1, windows.length ), 0.4 + ( 0.6 * w ) / windows.length );
			const frames = [];
			for ( const t of win.times ) {
				halt();
				await seekTo( v, t );
				frames.push( { t, image: frame( v, 512, 0.72 ) } );
			}
			halt();
			const res = await api( '/media/' + m.id + '/describe', {
				method: 'POST',
				signal: opts.signal,
				data: {
					lang: opts.lang,
					style: opts.style,
					pauses: win.pauses.map( ( p ) => ( { start: p.start, end: p.end, words: p.words } ) ),
					frames,
					// The speech around each pause in this stretch: 20 s before it and 5 s after.
					speech: spoken.filter( ( c ) => win.pauses.some( ( p ) => c.end > p.start - 20 && c.start < p.end + 5 ) ),
					previous: previous.slice( -4 ),
				},
			} );
			( res.descriptions || [] ).forEach( ( d ) => {
				const p = win.pauses[ d.pause ];
				if ( ! p ) {
					return;
				}
				const need = words( d.text ) / SPEED + 0.6;
				const near = frames.filter( ( f ) => f.t <= p.end ).pop() || frames[ 0 ];
				// pauseEnd: where the speech starts again (less a margin). It stays with the description as an
				// explicit limit: an end moved past it does not make more words fit.
				const slot = cueWindow( p );
				cues.push( { start: slot.start, end: Math.min( slot.end, slot.start + Math.max( 1.2, need ) ), text: d.text, pauseEnd: slot.end, thumb: near && near.image } );
				previous.push( d.text );
			} );
		}
		v.removeAttribute( 'src' );
		v.load();
		report( sprintf( _n( 'Done: %d description.', 'Done: %d descriptions.', cues.length, 'describewright' ), cues.length ), 1 );
		return { cues: cues.sort( ( a, b ) => a.start - b.start ), pauses };
	}

	// ifMissing: refuse (409) instead of replacing a track that exists by now (used by the library queue).
	// baseHash: refuse (409) when the stored track is no longer the version the editor loaded.
	function saveTrack( id, lang, label, cues, ifMissing, baseHash ) {
		return api( '/media/' + id + '/tracks', { method: 'POST', data: { lang, label, vtt: toVtt( cues ), if_missing: !! ifMissing, base_hash: baseHash || '' } } );
	}

	/* ---------- the screen ---------- */

	const root = document.getElementById( 'describewright-app' );
	const state = { media: [], view: 'list', current: null, editor: null };
	// Videos whose track deletion is still running.
	const deleting = new Set();
	// The same rule as the server's valid_lang(): checked before any AI work starts, not after.
	const LANG_RE = /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/;
	const validLang = ( code ) => LANG_RE.test( code );

	// Reloading, closing the tab or following a WordPress menu link would drop unsaved editor work or a
	// running generation: ask first, like the editor's own "All videos" link does.
	window.addEventListener( 'beforeunload', ( e ) => {
		const ed = state.editor;
		if ( 'editor' === state.view && ed && ( ed.busy || ed.dirty || ed.notesChanged() ) ) {
			e.preventDefault();
			e.returnValue = '';
		}
	} );

	function langLabel( code ) {
		try {
			return new Intl.DisplayNames( [ document.documentElement.lang || 'en' ], { type: 'language' } ).of( code );
		} catch ( e ) {
			return code;
		}
	}

	async function load() {
		root.textContent = '';
		root.append( h( 'p', { class: 'describewright-status', text: __( 'Loading videos…', 'describewright' ) } ) );
		// Every page the server reports (X-WP-TotalPages), so a short page never ends the list early;
		// a video seen twice (the list changed while loading) is kept once.
		const seen = new Set();
		const all = [];
		for ( let page = 1, pages = 1; page <= pages; page++ ) {
			const res = await api( '/media?page=' + page, { parse: false } );
			pages = Number( res.headers.get( 'X-WP-TotalPages' ) ) || 1;
			( await res.json() ).forEach( ( m ) => {
				if ( ! seen.has( m.id ) ) {
					seen.add( m.id );
					all.push( m );
				}
			} );
		}
		state.media = all;
		const pre = cfg.media && all.find( ( m ) => m.id === cfg.media );
		if ( pre ) {
			openEditor( pre );
		} else {
			renderList();
		}
	}

	function trackChips( m ) {
		const langs = Object.keys( m.tracks || {} );
		if ( ! langs.length ) {
			return h( 'span', { class: 'describewright-none', text: __( 'None yet', 'describewright' ) } );
		}
		return h(
			'span',
			{ class: 'describewright-chips' },
			langs.map( ( l ) =>
				h(
					'span',
					{ class: 'describewright-chip' },
					h( 'span', { text: m.tracks[ l ].label + ' (' + m.tracks[ l ].cues + ')' } ),
					h( 'button', { type: 'button', class: 'button-link', text: __( 'Edit', 'describewright' ), onclick: () => openEditor( m, l ) } ),
					h( 'button', {
						type: 'button',
						class: 'button-link describewright-delete',
						text: __( 'Delete', 'describewright' ),
						// One deletion per video at a time, so an older answer never brings back a deleted language.
						disabled: deleting.has( m.id ),
						onclick: async () => {
							// eslint-disable-next-line no-alert
							if ( deleting.has( m.id ) || ! window.confirm( sprintf( __( 'Delete the %s descriptions of this video?', 'describewright' ), m.tracks[ l ].label ) ) ) {
								return;
							}
							deleting.add( m.id );
							if ( 'list' === state.view ) {
								renderList();
							}
							try {
								const res = await api( '/media/' + m.id + '/tracks/' + l, { method: 'DELETE' } );
								m.tracks = res.tracks;
							} catch ( e ) {
								// eslint-disable-next-line no-alert
								window.alert( sprintf( __( 'The descriptions were not deleted: %s', 'describewright' ), errorText( e ) ) );
							} finally {
								deleting.delete( m.id );
								// An editor opened meanwhile stays open: only the list is redrawn.
								if ( 'list' === state.view ) {
									renderList();
								}
							}
						},
					} )
				)
			)
		);
	}

	function renderList() {
		state.view = 'list';
		root.textContent = '';
		if ( ! state.media.length ) {
			root.append( h( 'p', { text: __( 'No videos in the Media Library yet. Upload a video, then come back here.', 'describewright' ) } ) );
			return;
		}
		// The Captions column only matters once Captionwright has captioned a video.
		const hasCaptions = state.media.some( ( m ) => m.captions );
		const rows = state.media.map( ( m ) =>
			h(
				'tr',
				{ 'data-id': String( m.id ) },
				h( 'td', null, h( 'strong', { text: m.title || '#' + m.id } ), h( 'div', { class: 'describewright-sub', text: m.mime } ) ),
				h( 'td', { text: m.length ? clock( m.length ).replace( /\.\d$/, '' ) : '–' } ),
				hasCaptions && h( 'td', { text: m.captions ? langLabel( m.captions ) : '–' } ),
				h( 'td', { class: 'describewright-tracks' }, trackChips( m ) ),
				h( 'td', { class: 'describewright-actions' }, h( 'button', { type: 'button', class: 'button button-primary', text: __( 'Describe', 'describewright' ), onclick: () => openEditor( m ) } ) )
			)
		);
		root.append(
			h(
				'table',
				{ class: 'widefat striped describewright-table' },
				h(
					'thead',
					null,
					h(
						'tr',
						null,
						h( 'th', { text: __( 'Video', 'describewright' ) } ),
						h( 'th', { text: __( 'Length', 'describewright' ) } ),
						hasCaptions && h( 'th', { text: __( 'Captions', 'describewright' ) } ),
						h( 'th', { text: __( 'Audio description', 'describewright' ) } ),
						h( 'th', { text: '' } )
					)
				),
				h( 'tbody', null, rows )
			)
		);
		wp.hooks.doAction( 'describewright.list', root, state.media, API );
	}

	/* ---------- the editor ---------- */

	function openEditor( m, lang ) {
		state.view = 'editor';
		state.current = m;
		root.textContent = '';
		// rev counts edits, so a save that finishes knows whether the editor changed after it was sent.
		// savedLang is the language whose saved track the editor holds (loaded or saved here) and savedHash that
		// track's version; saving never replaces another language, or a version saved elsewhere, without asking.
		// media: aborted when the editor is left, so hidden videos it is still loading (thumbnails) stop.
		const ed = { cues: [], chips: new Set(), media: new AbortController(), lang: lang || S.language || 'en', dirty: false, busy: false, saving: false, loading: false, rev: 0, savedLang: null, savedHash: '', abort: null, left: false, notesChanged: () => notes.value !== ( m.notes || '' ) };
		state.editor = ed;

		const status = h( 'p', { class: 'describewright-status', role: 'status' } );
		const bar = h( 'progress', { max: 100, value: 0, hidden: true } );
		const langInput = h( 'input', { type: 'text', class: 'small-text', value: ed.lang, id: 'dw-ed-lang', 'aria-describedby': 'dw-ed-lang-help' } );
		const labelInput = h( 'input', { type: 'text', class: 'regular-text', id: 'dw-ed-label', value: ( m.tracks[ ed.lang ] && m.tracks[ ed.lang ].label ) || langLabel( ed.lang ) } );
		const styleSel = h(
			'select',
			{ id: 'dw-ed-style' },
			h( 'option', { value: 'concise', text: __( 'Concise', 'describewright' ) } ),
			h( 'option', { value: 'detailed', text: __( 'Detailed', 'describewright' ) } )
		);
		styleSel.value = S.style || 'concise';
		const notes = h( 'textarea', { id: 'dw-ed-notes', rows: 2, class: 'large-text', maxlength: 2000, placeholder: __( 'Names and context for the AI, for example: Mayor Ana Ruiz speaks at the podium. The slides show the 2027 budget.', 'describewright' ) } );
		notes.value = m.notes || '';
		// The label follows the language until someone types their own label.
		let ownLabel = false;
		// The label and the language are saved with the descriptions, so changing them is an unsaved edit too.
		labelInput.addEventListener( 'input', () => {
			ownLabel = true;
			if ( ed.cues.length ) {
				markDirty();
			}
		} );
		langInput.addEventListener( 'input', () => {
			const code = langInput.value.trim().toLowerCase();
			if ( ! ownLabel && validLang( code ) ) {
				labelInput.value = ( m.tracks[ code ] && m.tracks[ code ].label ) || langLabel( code );
			}
			if ( ed.cues.length ) {
				markDirty();
			}
		} );
		// One notes request at a time (generating and saving both save the notes), so an older value never lands
		// after a newer one.
		let notesChain = Promise.resolve();
		function saveNotes() {
			const run = notesChain.then( async () => {
				const value = notes.value;
				if ( value !== ( m.notes || '' ) ) {
					const res = await api( '/media/' + m.id + '/notes', { method: 'POST', data: { notes: value } } );
					m.notes = res.notes;
					// The field shows what was stored (and so what the AI gets) unless it was edited meanwhile.
					if ( notes.value === value ) {
						notes.value = res.notes;
					}
				}
			} );
			notesChain = run.catch( () => {} );
			return run;
		}

		const video = h( 'video', { controls: true, src: m.url, preload: 'metadata', class: 'describewright-video', crossorigin: 'anonymous' } );
		const preview = h( 'input', { type: 'checkbox', id: 'dw-preview', checked: true } );
		const list = h( 'ol', { class: 'describewright-cues', 'aria-label': __( 'Descriptions', 'describewright' ) } );

		const genBtn = h( 'button', { type: 'button', class: 'button button-primary button-hero', text: __( 'Create audio description', 'describewright' ) } );
		const noTimingBtn = h( 'button', { type: 'button', class: 'button', hidden: true, text: __( 'Describe without speech timing', 'describewright' ) } );
		const saveBtn = h( 'button', { type: 'button', class: 'button button-primary', text: __( 'Save descriptions', 'describewright' ), disabled: true } );
		const dlBtn = h( 'button', { type: 'button', class: 'button', text: __( 'Download .vtt', 'describewright' ), disabled: true } );
		const addBtn = h( 'button', { type: 'button', class: 'button', text: __( 'Add a description here', 'describewright' ) } );
		const back = h( 'button', { type: 'button', class: 'button-link', text: '← ' + __( 'All videos', 'describewright' ) } );

		// Save stays off while a save runs (a second request could land before the first) and until the saved
		// descriptions have loaded (saving then would replace a track nobody has seen). While the AI generates,
		// the descriptions, the language and the name are locked: the result replaces them when it arrives.
		function syncButtons() {
			const any = ed.cues.some( ( c ) => c.text.trim() );
			saveBtn.disabled = ! any || ed.saving || ed.loading || ed.busy;
			dlBtn.disabled = ! any;
			genBtn.disabled = ed.busy || ed.loading;
			addBtn.disabled = ed.loading || ed.busy;
			langInput.disabled = ed.busy;
			labelInput.disabled = ed.busy;
			list.querySelectorAll( 'input, textarea, .button-link-delete' ).forEach( ( el ) => {
				el.disabled = ed.busy;
			} );
		}
		function markDirty() {
			ed.dirty = true;
			ed.rev++;
			if ( status.dataset.saved ) {
				delete status.dataset.saved;
				status.textContent = __( 'Changed since the last save.', 'describewright' );
			}
			syncButtons();
		}
		// A timing change can change the budget of the description before it too (its next start moved), so
		// every chip is worked out again.
		function refreshChips() {
			ed.chips.forEach( ( f ) => f() );
		}
		// A time inside the video: never below 0 and never past the end once the length is known.
		function clampTime( v ) {
			return Math.max( 0, Number.isFinite( video.duration ) && video.duration > 0 ? Math.min( v, video.duration ) : v );
		}

		function card( c ) {
			const thumb = c.thumb;
			const startIn = h( 'input', { type: 'text', class: 'describewright-time', value: clock( c.start ), 'aria-label': __( 'Start time', 'describewright' ) } );
			const endIn = h( 'input', { type: 'text', class: 'describewright-time', value: clock( c.end ), 'aria-label': __( 'End time', 'describewright' ) } );
			const text = h( 'textarea', { rows: 2, class: 'describewright-text', 'aria-label': __( 'Description', 'describewright' ) } );
			text.value = c.text;
			const chip = h( 'span', { class: 'describewright-budget' } );
			// The timing as it stands, also while a time is being typed: a valid value in the box counts at once.
			function now( input, key ) {
				const v = parseClock( input.value );
				return isNaN( v ) ? c[ key ] : clampTime( v );
			}
			// The word budget is worked out from the current timing every time, never kept: from the start to the
			// end, but never past where the speech starts again (pauseEnd, known for generated descriptions) or
			// where the next description starts, because the player stops this one there.
			function updateChip() {
				const n = words( c.text );
				chip.classList.remove( 'is-over' );
				const start = now( startIn, 'start' );
				let lim = Math.max( start, now( endIn, 'end' ) );
				let why = '';
				if ( c.pauseEnd && c.pauseEnd > start && c.pauseEnd < lim ) {
					lim = c.pauseEnd;
					why = sprintf( __( 'The speech starts again at %s.', 'describewright' ), clock( c.pauseEnd ) );
				}
				const next = ed.cues.reduce( ( a, x ) => ( x !== c && x.start > start && ( ! a || x.start < a.start ) ? x : a ), null );
				if ( next && next.start < lim ) {
					lim = next.start;
					why = sprintf( __( 'The next description starts at %s.', 'describewright' ), clock( next.start ) );
				}
				const max = budget( start, lim );
				chip.textContent = sprintf( __( '%1$d / %2$d words', 'describewright' ), n, max );
				chip.classList.toggle( 'is-over', n > max );
				const notes = [];
				if ( n > max ) {
					notes.push( why || __( 'Longer than its time.', 'describewright' ) );
					notes.push( __( 'Shorten it or give it more time.', 'describewright' ) );
				}
				chip.title = notes.join( ' ' );
			}
			ed.chips.add( updateChip );
			updateChip();
			text.addEventListener( 'input', () => {
				c.text = text.value;
				updateChip();
				markDirty();
			} );
			function time( input, key ) {
				input.addEventListener( 'input', updateChip );
				input.addEventListener( 'change', () => {
					const v = parseClock( input.value );
					if ( isNaN( v ) ) {
						input.value = clock( c[ key ] );
						updateChip();
						return;
					}
					const moved = 'start' === key && clampTime( v ) !== c.start;
					c[ key ] = clampTime( v );
					input.value = clock( c[ key ] );
					if ( c.end <= c.start ) {
						c.end = c.start + 1;
						endIn.value = clock( c.end );
					}
					// Moved out of its pause: that pause's boundary no longer applies.
					if ( c.pauseEnd && c.start >= c.pauseEnd ) {
						delete c.pauseEnd;
					}
					if ( moved ) {
						// The picture at the new time.
						c.thumb = null;
						fillThumbs();
					}
					refreshChips();
					markDirty();
				} );
			}
			time( startIn, 'start' );
			time( endIn, 'end' );
			const li = h(
				'li',
				{ class: 'describewright-cue' },
				( c.thumbEl = thumb ? h( 'img', { src: thumb, alt: '', class: 'describewright-thumb', width: 160 } ) : h( 'div', { class: 'describewright-thumb is-empty' } ) ),
				h(
					'div',
					{ class: 'describewright-cue__body' },
					h( 'div', { class: 'describewright-cue__times' }, startIn, h( 'span', { text: '–' } ), endIn, chip ),
					text,
					h(
						'div',
						{ class: 'describewright-cue__actions' },
						h( 'button', { type: 'button', class: 'button button-small', text: '▶ ' + __( 'Play from here', 'describewright' ), onclick: () => {
							video.currentTime = Math.max( 0, c.start - 2 );
							video.play();
						} } ),
						h( 'button', { type: 'button', class: 'button button-small button-link-delete', text: __( 'Remove', 'describewright' ), onclick: () => {
							ed.cues.splice( ed.cues.indexOf( c ), 1 );
							ed.chips.delete( updateChip );
							li.remove();
							refreshChips();
							markDirty();
						} } )
					)
				)
			);
			return li;
		}

		function renderCues() {
			list.textContent = '';
			ed.chips.clear();
			ed.cues.sort( ( a, b ) => a.start - b.start ).forEach( ( c ) => list.append( card( c ) ) );
			syncButtons();
		}

		// Preview: read each description at its time with the browser's voice.
		const spoken = new Set();
		video.addEventListener( 'timeupdate', () => {
			if ( ! preview.checked || video.paused || ! window.speechSynthesis ) {
				return;
			}
			ed.cues.forEach( ( c ) => {
				if ( ! spoken.has( c ) && video.currentTime >= c.start && video.currentTime < c.start + 0.6 && c.text.trim() ) {
					spoken.add( c );
					const u = new window.SpeechSynthesisUtterance( c.text );
					const typed = langInput.value.trim().toLowerCase();
					u.lang = validLang( typed ) ? typed : ed.lang;
					u.rate = parseFloat( S.rate ) || 1;
					window.speechSynthesis.cancel();
					window.speechSynthesis.speak( u );
				}
			} );
		} );
		video.addEventListener( 'seeking', () => {
			spoken.clear();
			if ( window.speechSynthesis ) {
				window.speechSynthesis.cancel();
			}
		} );

		async function generate( extra ) {
			ed.busy = true;
			noTimingBtn.hidden = true;
			bar.hidden = false;
			// Leaving the editor aborts the download of the video for the sound analysis too.
			ed.abort = new AbortController();
			syncButtons();
			try {
				await saveNotes();
				const out = await describeVideo( m, Object.assign( { lang: ed.lang, style: styleSel.value, cancelled: () => ed.left, signal: ed.abort.signal }, extra ), ( msg, f ) => {
					status.textContent = msg;
					bar.value = Math.round( f * 100 );
				} );
				ed.cues = out.cues;
				renderCues();
				markDirty();
				status.textContent += ' ' + __( 'Check each description, then save.', 'describewright' );
			} catch ( e ) {
				status.textContent = errorText( e );
				// The sound could not be analysed: offer the explicit choice instead of guessing that the video is silent.
				noTimingBtn.hidden = ! ( e && e.code === 'audio' );
			}
			ed.busy = false;
			syncButtons();
			bar.hidden = true;
		}

		// Both generate buttons read the language field at the moment they are clicked.
		function startGenerate( extra ) {
			if ( ! S.ai_ready ) {
				status.textContent = __( 'WordPress AI is not available. Describewright needs WordPress 7.0 or later and a provider under Settings → Connectors.', 'describewright' );
				return;
			}
			const code = langInput.value.trim().toLowerCase() || S.language;
			if ( ! validLang( code ) ) {
				status.textContent = __( 'Enter a language code such as en, sv or de.', 'describewright' );
				langInput.focus();
				return;
			}
			// eslint-disable-next-line no-alert
			if ( ed.cues.length && ! window.confirm( __( 'Replace the descriptions in the editor with new ones?', 'describewright' ) ) ) {
				return;
			}
			ed.lang = code;
			return generate( extra );
		}
		genBtn.addEventListener( 'click', () => startGenerate( {} ) );
		noTimingBtn.addEventListener( 'click', () => startGenerate( { noSpeechTiming: true } ) );

		addBtn.addEventListener( 'click', () => {
			const t = video.currentTime || 0;
			const c = { start: t, end: t + 3, text: '' };
			ed.cues.push( c );
			renderCues();
			markDirty();
			const li = Array.from( list.children )[ ed.cues.indexOf( c ) ];
			if ( li ) {
				li.querySelector( 'textarea' ).focus();
			}
		} );

		saveBtn.addEventListener( 'click', async () => {
			const lang = langInput.value.trim().toLowerCase();
			if ( ! validLang( lang ) ) {
				status.textContent = __( 'Enter a language code such as en, sv or de.', 'describewright' );
				langInput.focus();
				return;
			}
			// What is saved is what the editor holds right now. Edits made while the request runs are newer than
			// the saved track, so they stay marked unsaved.
			const rev = ed.rev;
			const label = labelInput.value.trim() || langLabel( lang );
			const cues = ed.cues.map( ( c ) => ( { start: c.start, end: c.end, text: c.text, extended: c.extended } ) );
			ed.saving = true;
			syncButtons();
			status.textContent = __( 'Saving…', 'describewright' );
			try {
				await saveNotes();
				// A language the editor did not load is saved only if it has no track yet; the loaded language only
				// if its track is still the one loaded here (not saved meanwhile in another window). Either way the
				// editor asks before replacing.
				const same = lang === ed.savedLang;
				let res;
				try {
					res = await saveTrack( m.id, lang, label, cues, ! same, same ? ed.savedHash : '' );
				} catch ( e ) {
					if ( ! e || ( 'describewright_exists' !== e.code && 'describewright_changed' !== e.code ) ) {
						throw e;
					}
					const ask = 'describewright_changed' === e.code
						? __( 'These descriptions were changed in another window since you opened them. Replace them with the ones in this editor?', 'describewright' )
						: sprintf( __( 'This video already has descriptions in %s. Replace them with the ones in the editor?', 'describewright' ), langLabel( lang ) );
					// eslint-disable-next-line no-alert
					if ( ! window.confirm( ask ) ) {
						status.textContent = __( 'Not saved. The existing descriptions were kept.', 'describewright' );
						return;
					}
					res = await saveTrack( m.id, lang, label, cues, false );
				}
				m.tracks = res.tracks;
				wp.hooks.doAction( 'describewright.saved', m );
				ed.lang = lang;
				ed.savedLang = lang;
				ed.savedHash = res.hash || '';
				if ( ed.rev === rev ) {
					ed.dirty = false;
					status.textContent = __( 'Saved. Videos with these descriptions now have an "Audio description" button.', 'describewright' );
					status.dataset.saved = '1';
				} else {
					status.textContent = __( 'Saved the descriptions as they were when you clicked Save. You changed them while saving, so save again to keep those changes.', 'describewright' );
				}
			} catch ( e ) {
				status.textContent = errorText( e );
			} finally {
				ed.saving = false;
				syncButtons();
			}
		} );

		dlBtn.addEventListener( 'click', () => download( ( m.title || 'video-' + m.id ).replace( /[^\w-]+/g, '-' ) + '.' + ( langInput.value || 'en' ) + '.descriptions.vtt', toVtt( ed.cues ) ) );
		back.addEventListener( 'click', () => {
			if ( ed.busy ) {
				// eslint-disable-next-line no-alert
				if ( ! window.confirm( __( 'The AI is still describing this video. Leave and stop it? Nothing is saved.', 'describewright' ) ) ) {
					return;
				}
				// eslint-disable-next-line no-alert
			} else if ( ( ed.dirty || ed.notesChanged() ) && ! window.confirm( __( 'Leave without saving the changes?', 'describewright' ) ) ) {
				return;
			}
			ed.left = true;
			if ( ed.abort ) {
				ed.abort.abort();
			}
			ed.media.abort();
			// The editor's own player stops downloading too; the element leaves the page with the editor.
			video.pause();
			releaseVideo( video );
			state.editor = null;
			window.speechSynthesis && window.speechSynthesis.cancel();
			renderList();
		} );

		root.append(
			h( 'p', null, back ),
			h( 'h2', { class: 'describewright-title', text: m.title || '#' + m.id } ),
			h(
				'div',
				{ class: 'describewright-editor' },
				h(
					'div',
					{ class: 'describewright-editor__media' },
					video,
					h( 'label', { class: 'describewright-preview' }, preview, ' ', __( 'Read the descriptions aloud while the video plays', 'describewright' ) ),
					h(
						'div',
						{ class: 'describewright-fields' },
						h( 'label', { for: 'dw-ed-notes', text: __( 'Notes for the AI (optional)', 'describewright' ) } ),
						notes,
						h( 'div', { class: 'describewright-row' },
							h( 'span', null, h( 'label', { for: 'dw-ed-lang', text: __( 'Language', 'describewright' ) } ), ' ', langInput ),
							h( 'span', null, h( 'label', { for: 'dw-ed-style', text: __( 'Style', 'describewright' ) } ), ' ', styleSel )
						),
						h( 'p', { class: 'description', id: 'dw-ed-lang-help', text: m.captions ? __( 'Uses the captions from Captionwright to find the pauses and to tell the AI what is said.', 'describewright' ) : __( 'Finds the pauses by listening to the sound track. With Captionwright captions the AI also knows what is said.', 'describewright' ) } ),
						genBtn,
						noTimingBtn,
						bar,
						status
					)
				),
				h(
					'div',
					{ class: 'describewright-editor__cues' },
					h( 'div', { class: 'describewright-toolbar' }, saveBtn, dlBtn, addBtn ),
					h( 'p', { class: 'describewright-row' }, h( 'label', { for: 'dw-ed-label', text: __( 'Name in the player', 'describewright' ) } ), ' ', labelInput ),
					list
				)
			)
		);

		// Saved descriptions have no thumbnails: take them from a hidden copy of the video, so playback is not disturbed.
		async function fillThumbs() {
			const todo = ed.cues.filter( ( c ) => ! c.thumb );
			if ( ! todo.length ) {
				return;
			}
			let v;
			try {
				v = await makeVideo( m.url, ed.media.signal );
			} catch ( e ) {
				// No thumbnails: the descriptions stay usable, and the status line says why (unless the editor was left).
				if ( ! ed.left && ( ! e || 'cancelled' !== e.code ) ) {
					status.textContent = sprintf( __( 'The thumbnails could not be made: %s', 'describewright' ), errorText( e ) );
				}
				return;
			}
			// Each thumbnail only after its position is confirmed; a stalled video ends the thumbnails with a note.
			const left = () => {
				if ( ed.left || state.current !== m || state.view !== 'editor' ) {
					throw cancelledError();
				}
			};
			const seekTo = stallGuard( left );
			try {
				for ( const c of todo ) {
					if ( ed.left || state.current !== m || state.view !== 'editor' ) {
						break;
					}
					const at = Math.min( c.start + 0.3, ( c.start + c.end ) / 2 );
					await seekTo( v, at );
					// The description was moved (or got its picture elsewhere) meanwhile: this frame is not its picture.
					if ( c.thumb || at !== Math.min( c.start + 0.3, ( c.start + c.end ) / 2 ) ) {
						continue;
					}
					c.thumb = frame( v, 320, 0.7 );
					if ( c.thumbEl && c.thumbEl.isConnected ) {
						const img = h( 'img', { src: c.thumb, alt: '', class: 'describewright-thumb', width: 160 } );
						c.thumbEl.replaceWith( img );
						c.thumbEl = img;
					}
				}
			} catch ( e ) {
				// A stalled video ends the thumbnails; the descriptions stay usable and the status line says why.
				if ( ! ed.left && ( ! e || 'cancelled' !== e.code ) ) {
					status.textContent = sprintf( __( 'The thumbnails could not be made: %s', 'describewright' ), errorText( e ) );
				}
			} finally {
				releaseVideo( v );
			}
		}

		// Load saved descriptions for editing. An "ext-" cue id marks an extended description. Until they are
		// loaded nothing can be added, generated or saved; a failed load offers Retry instead of an empty editor
		// whose save would replace the track.
		function loadSaved() {
			const from = ed.lang;
			ed.loading = true;
			syncButtons();
			status.textContent = __( 'Loading the saved descriptions…', 'describewright' );
			api( '/media/' + m.id + '/tracks/' + from ).then( ( res ) => {
				if ( state.editor !== ed ) {
					return;
				}
				ed.cues = ( res.cues || [] ).map( ( c ) => Object.assign( c, { extended: /^ext-/.test( c.id || '' ) } ) );
				ed.savedLang = from;
				ed.savedHash = res.hash || '';
				ed.loading = false;
				status.textContent = '';
				renderCues();
				fillThumbs();
			} ).catch( ( e ) => {
				if ( state.editor !== ed ) {
					return;
				}
				// Deleted meanwhile (another window) or its file is gone: there is nothing to replace, start empty.
				if ( e && 'describewright_missing' === e.code ) {
					delete m.tracks[ from ];
					ed.loading = false;
					status.textContent = __( 'These descriptions no longer exist (deleted in another window, or their file is missing). Create or add new ones.', 'describewright' );
					syncButtons();
					return;
				}
				status.textContent = sprintf( __( 'The saved descriptions could not be loaded: %s', 'describewright' ), errorText( e ) ) + ' ';
				status.append( h( 'button', { type: 'button', class: 'button button-small', text: __( 'Retry', 'describewright' ), onclick: loadSaved } ) );
			} );
		}
		if ( m.tracks[ ed.lang ] ) {
			loadSaved();
		}
		wp.hooks.doAction( 'describewright.editor', root, m, ed, API );
	}

	/* ---------- settings form helpers ---------- */

	function settingsForm() {
		const test = document.getElementById( 'dw-test' );
		if ( ! test ) {
			return;
		}
		const out = document.getElementById( 'dw-test-result' );
		test.addEventListener( 'click', async () => {
			out.textContent = __( 'Testing…', 'describewright' );
			try {
				await api( '/test', { method: 'POST' } );
				out.textContent = '✓ ' + __( 'The AI provider answered and read the test image.', 'describewright' );
			} catch ( e ) {
				out.textContent = errorText( e );
			}
		} );
	}

	const API = { api, h, describeVideo, saveTrack, toVtt, parseVtt, clock, errorText, reload: load, settings: S, renderList: () => renderList(), view: () => state.view, validLang };
	window.describewright = API;

	settingsForm();
	if ( root ) {
		load().catch( ( e ) => {
			root.textContent = errorText( e );
		} );
		wp.hooks.doAction( 'describewright.ready', API );
	}
} )();
