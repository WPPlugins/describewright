/* Describewright player: an "Audio description" button for every video with a descriptions track.
 * When on, each description is read aloud with the browser's voice (and announced to screen readers),
 * and the video is ducked while it speaks. */
( function () {
	const cfg = window.describewrightPlayer || {};
	const t = cfg.i18n || {};
	const PREF = 'describewright-ad';
	const synth = 'speechSynthesis' in window ? window.speechSynthesis : null;
	// The browser has one voice for the whole page. The player whose description it is reading owns it:
	// only the owner may cancel it, and a player that starts reading first stops the previous owner.
	let owner = null;

	function pref() {
		try {
			const v = window.localStorage.getItem( PREF );
			return v === null ? !! cfg.defaultOn : v === '1';
		} catch ( e ) {
			return !! cfg.defaultOn;
		}
	}
	function savePref( on ) {
		try {
			window.localStorage.setItem( PREF, on ? '1' : '0' );
		} catch ( e ) {}
	}

	function pickVoice( lang ) {
		if ( ! synth ) {
			return null;
		}
		const voices = synth.getVoices();
		const l = ( lang || '' ).toLowerCase();
		return voices.find( ( v ) => v.lang.toLowerCase() === l ) ||
			voices.find( ( v ) => v.lang.toLowerCase().startsWith( l.split( '-' )[ 0 ] ) ) ||
			null;
	}

	function setup( video ) {
		if ( video.dataset.describewright ) {
			return;
		}
		const tracks = Array.from( video.textTracks || [] ).filter( ( tr ) => tr.kind === 'descriptions' );
		if ( ! tracks.length ) {
			return;
		}
		video.dataset.describewright = '1';

		// Pick the track that matches the page language, else the first.
		const pageLang = ( document.documentElement.lang || '' ).slice( 0, 2 ).toLowerCase();
		let track = tracks.find( ( tr ) => ( tr.language || '' ).slice( 0, 2 ).toLowerCase() === pageLang ) || tracks[ 0 ];

		const bar = document.createElement( 'div' );
		bar.className = 'describewright-ad';
		const btn = document.createElement( 'button' );
		btn.type = 'button';
		btn.className = 'describewright-ad__button';
		btn.innerHTML = '<span class="describewright-ad__icon" aria-hidden="true">AD</span><span class="describewright-ad__label"></span>';
		bar.appendChild( btn );

		let select = null;
		if ( tracks.length > 1 ) {
			select = document.createElement( 'select' );
			select.className = 'describewright-ad__lang';
			select.setAttribute( 'aria-label', t.button || 'Audio description' );
			tracks.forEach( ( tr, i ) => {
				const o = document.createElement( 'option' );
				o.value = String( i );
				o.textContent = tr.label || tr.language;
				o.selected = tr === track;
				select.appendChild( o );
			} );
			bar.appendChild( select );
		}

		// Screen readers hear the description through this live region.
		const live = document.createElement( 'div' );
		live.className = 'describewright-ad__live';
		live.setAttribute( 'aria-live', 'polite' );
		live.setAttribute( 'role', 'status' );
		bar.appendChild( live );

		// The same description as text, for viewers who follow along by sight (screen readers use the live region).
		const now = document.createElement( 'p' );
		now.className = 'describewright-ad__now';
		now.setAttribute( 'aria-hidden', 'true' );
		now.hidden = true;
		bar.appendChild( now );
		function showNow( text ) {
			now.textContent = text || '';
			now.hidden = ! text || cfg.showText === false;
		}

		const host = video.closest( '.wp-video, .mejs-container' ) || video.closest( 'figure' ) || video;
		( host.closest( '.wp-video' ) || host ).insertAdjacentElement( 'afterend', bar );

		let on = pref();
		let speaking = false;
		let current = null;
		// The cue being read, so a description the viewer interrupts by pausing is read again on play.
		let speakingCue = null;
		const self = {};
		// After a language change, descriptions that started before this time are not read again.
		let skipUntil = -1;
		let volumeBefore = null;
		let duckedTo = null;

		function render() {
			btn.setAttribute( 'aria-pressed', on ? 'true' : 'false' );
			btn.querySelector( '.describewright-ad__label' ).textContent = ( t.button || 'Audio description' ) + ': ' + ( on ? t.on || 'On' : t.off || 'Off' );
			tracks.forEach( ( tr ) => {
				tr.mode = on && tr === track ? 'hidden' : 'disabled';
			} );
			if ( ! on ) {
				stop( true );
			}
		}

		function duck( yes ) {
			if ( yes && volumeBefore === null ) {
				volumeBefore = video.volume;
				duckedTo = Math.max( 0, volumeBefore * 0.35 );
				video.volume = duckedTo;
			} else if ( ! yes && volumeBefore !== null ) {
				// Keep a volume the viewer chose while the description was read.
				if ( Math.abs( video.volume - duckedTo ) < 0.01 ) {
					video.volume = volumeBefore;
				}
				volumeBefore = null;
				duckedTo = null;
			}
		}

		function finished() {
			speaking = false;
			speakingCue = null;
			duck( false );
			showNow( '' );
		}

		// Cancel the description being read. Callbacks of the cancelled utterance are ignored (current is cleared),
		// so the pause, the volume and the text are restored here and not left to those callbacks. Only the
		// owner of the voice cancels it, so this player never cuts off another player's description.
		function stop( resume ) {
			current = null;
			if ( owner === self ) {
				owner = null;
				if ( synth && ( speaking || synth.speaking || synth.pending ) ) {
					synth.cancel();
				}
			}
			speaking = false;
			speakingCue = null;
			duck( false );
			showNow( '' );
		}
		self.stop = stop;

		function speak( text, cue ) {
			showNow( text );
			live.textContent = '';
			// Announce after a tick so repeated text is still read.
			window.setTimeout( () => {
				live.textContent = ( t.description || 'Description:' ) + ' ' + text;
			}, 30 );
			if ( cfg.voiceMode === 'screenreader' || ! synth ) {
				return;
			}
			// Another player was reading: it stops before this one speaks.
			if ( owner && owner !== self ) {
				owner.stop( false );
			}
			owner = self;
			synth.cancel();
			const u = new window.SpeechSynthesisUtterance( text );
			u.lang = track.language || document.documentElement.lang || 'en';
			const v = pickVoice( u.lang );
			if ( v ) {
				u.voice = v;
			}
			u.rate = cfg.rate || 1;
			// cancel() can end the previous utterance after this one has started; only this one may finish.
			current = u;
			u.onend = u.onerror = () => {
				if ( current === u ) {
					current = null;
					if ( owner === self ) {
						owner = null;
					}
					finished();
				}
			};
			speaking = true;
			speakingCue = cue;
			duck( true );
			synth.speak( u );
			cue.__spoken = true;
		}

		function onCue() {
			if ( ! on || video.paused ) {
				return;
			}
			const cues = Array.from( track.activeCues || [] );
			if ( ! cues.length && ! speaking ) {
				showNow( '' );
			}
			cues.forEach( ( cue ) => {
				if ( ! cue.__seen ) {
					cue.__seen = true;
					if ( cue.startTime > skipUntil ) {
						speak( cue.text.replace( /<[^>]+>/g, '' ), cue );
					}
				}
			} );
		}

		function onSeek() {
			// A seek ends the description being read; playback continues from the new position.
			stop( true );
			skipUntil = -1;
			// Every language, not only the one playing: switching back later must not skip descriptions that
			// were read before the seek.
			tracks.forEach( ( tr ) => Array.from( tr.cues || [] ).forEach( ( c ) => {
				c.__seen = c.endTime < video.currentTime;
			} ) );
		}

		function attach( tr ) {
			tr.addEventListener( 'cuechange', onCue );
		}
		tracks.forEach( attach );

		btn.addEventListener( 'click', () => {
			on = ! on;
			savePref( on );
			render();
		} );
		if ( select ) {
			// A language change ends the description being read; the video plays on and the next description is in the new language.
			select.addEventListener( 'change', () => {
				stop( true );
				track = tracks[ parseInt( select.value, 10 ) ] || tracks[ 0 ];
				skipUntil = video.currentTime;
				render();
				// A disabled track has no cue list, so a seek made while another language played could not reset
				// this one: what lies ahead of the current time is unread again.
				Array.from( track.cues || [] ).forEach( ( c ) => {
					c.__seen = c.endTime < video.currentTime;
				} );
			} );
		}
		video.addEventListener( 'seeking', onSeek );
		// The viewer paused: stop reading and leave the video paused. A description cut off this way is read
		// again from the start when playback resumes inside it.
		video.addEventListener( 'pause', () => {
			if ( speaking && speakingCue && video.currentTime < speakingCue.endTime ) {
				speakingCue.__seen = false;
			}
			stop( false );
		} );
		video.addEventListener( 'play', () => {
			// cuechange does not fire for cues that were already active while the video was paused (a pause in the
			// middle of a description, or a seek into one while paused), so check them when playback starts.
			window.setTimeout( onCue, 0 );
		} );
		render();
	}

	function scan() {
		document.querySelectorAll( 'video' ).forEach( setup );
	}
	if ( synth && synth.onvoiceschanged !== undefined ) {
		synth.addEventListener( 'voiceschanged', () => {} );
	}
	if ( document.readyState === 'loading' ) {
		document.addEventListener( 'DOMContentLoaded', scan );
	} else {
		scan();
	}
	// MediaElement.js (the [video] shortcode) builds its player after load.
	window.addEventListener( 'load', () => window.setTimeout( scan, 300 ) );
} )();
