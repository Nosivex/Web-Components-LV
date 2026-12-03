// Real calendar events for component previews.
//
// On a dealer site, the events widget is the platform's own jQuery plugin
// (/js/ds-events-Pro.js). It does not receive data from the server: in the
// browser it calls
//
//   GET /default.asp?page=xjsEventsJson&calendarIDs=12589&startdate=9/4/2026
//
// and prints the result with the template the component's JS gives it. That
// URL is relative, so it works on the dealer's own domain. Inside a preview it
// resolves against THIS site (a 404), so the plugin never gets any events.
//
// This does not change the component. Its JS stays exactly what the dealer
// site runs, so the author keeps full control of the plugin's options
// (maxEvents, template, truncation, calendarIDs, editEvents, ...). The preview
// only redirects the plugin's request to events-json.asp, an endpoint on the
// dealer site that forwards that same data with CORS headers.
//
// The request is made FROM THE BROWSER, never from this app's server, for the
// same reason as the inventory (see inventory.ts): the dealer site is behind
// Cloudflare, which refuses requests from Vercel's datacenter network but
// serves the very same URL to a visitor's browser.

/** Where the preview reads events from when PUBLIC_EVENTS_URL is not set. */
export const DEFAULT_EVENTS_URL = 'https://fedtraining1.clients.dealerspike.net/events-json.asp';

/** Dealer endpoint. PUBLIC_ so Astro ships it to the browser, where it is used. */
export function eventsUrl(): string {
	return (import.meta.env.PUBLIC_EVENTS_URL as string | undefined)?.trim() || DEFAULT_EVENTS_URL;
}

/** Whether a component's JS talks to the events endpoint (the plugin or a hand-written call). */
export function usesEvents(jsCode: string): boolean {
	return /dsEventsPro|xjsEventsJson/.test(jsCode);
}

/**
 * The <script> that redirects the plugin's request. It goes right after the
 * preview's own scripts (jQuery is loaded there) and before the component's JS.
 *
 * events-json.asp wraps the platform's array as { ok, calendars: [...] }; the
 * plugin expects the bare array, so the response is unwrapped before jQuery
 * parses it. If the request fails (events-json.asp answers a non-200 status
 * with { ok: false, error }) the plugin stays silent, so the failure is also
 * reported to the editor, like any other error in the preview.
 */
export function eventsPreviewBridge(): string {
	const endpoint = JSON.stringify(eventsUrl()).replace(/</g, '\\u003c');

	return `<script>
(function () {
	var ENDPOINT = ${endpoint};
	var $ = window.jQuery;
	if (!$ || !$.ajaxPrefilter) return;

	// "/default.asp?page=xjsEventsJson&calendarIDs=..." -> the query after the page name.
	var EVENTS_REQUEST = /^\\/?default\\.asp\\?page=xjsEventsJson&?(.*)$/i;

	$.ajaxPrefilter(function (options, original, jqXHR) {
		var match = EVENTS_REQUEST.exec(options.url || '');
		if (!match) return;

		options.url = ENDPOINT + (match[1] ? '?' + match[1] : '');

		// jQuery decides "cross-domain" from the ORIGINAL (relative) url, before
		// prefilters run, so it believes this request is same-origin: it adds
		// X-Requested-With (which forces a CORS preflight the endpoint does not
		// answer) and, because a srcdoc page counts as "local", reports the
		// failure as a 404. The request is cross-domain now, so say so.
		options.crossDomain = true;

		// Keep a dataFilter the component set (the index's $.ajaxSetup strips HTML comments).
		var previous = options.dataFilter;
		options.dataFilter = function (data, type) {
			if (previous) data = previous.call(this, data, type);
			try {
				var body = JSON.parse(data);
				if (body && body.calendars) return JSON.stringify(body.calendars);
			} catch (error) {
				// Not JSON: hand it to jQuery untouched.
			}
			return data;
		};

		jqXHR.fail(function (xhr, status, error) {
			parent.postMessage({
				source: 'ds-preview',
				kind: 'runtime-error',
				message: 'Events: could not load the calendar (' + (xhr.status || status) + ' ' + (error || '') + ')',
				line: null,
			}, '*');
		});
	});
})();
</script>`;
}
