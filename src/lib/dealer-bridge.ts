// Real dealer-site data for component previews (calendar events, testimonials).
//
// On a dealer site, some widgets are the platform's own jQuery plugins
// (/js/ds-events-Pro.js, /js/ds-testimonials-widget.min.js). They do not receive
// data from the server: in the browser they call a RELATIVE url, e.g.
//
//   GET /default.asp?page=xjsEventsJson&calendarIDs=12589&startdate=9/4/2026
//   GET /src/util/xxFeaturedSurveys.asp?amount=4
//
// and print the result with the template the component's JS gives them. That
// url works on the dealer's own domain. Inside a preview it resolves against
// THIS site (a 404), so the widget never gets any data.
//
// This does not change the component. Its JS stays exactly what the dealer
// site runs, so the author keeps full control of the plugin's options. The
// preview only redirects the widget's request to a small endpoint on the
// dealer site (events-json.asp, testimonials-json.asp) that forwards that same
// data with CORS headers.
//
// The request is made FROM THE BROWSER, never from this app's server, for the
// same reason as the inventory (see inventory.ts): the dealer site is behind
// Cloudflare, which refuses requests from Vercel's datacenter network but
// serves the very same url to a visitor's browser.

interface BridgeRoute {
	/** Name shown in the editor when the request fails. */
	label: string;
	/** Matches the component's JS when it talks to this platform endpoint. */
	usedBy: RegExp;
	/** Source of the regex (string, for the iframe) matching the widget's relative url. */
	request: string;
	/** Field of the endpoint's `{ ok, ... }` wrapper that holds the platform's original body. */
	field: string;
	/** Endpoint used when its PUBLIC_ env var is not set. */
	defaultUrl: string;
	/** Optional override from the environment (PUBLIC_ so Astro ships it to the browser). */
	envUrl: string | undefined;
}

const DEALER_ORIGIN = 'https://fedtraining1.clients.dealerspike.net';

/** Where the preview reads events from when PUBLIC_EVENTS_URL is not set. */
export const DEFAULT_EVENTS_URL = `${DEALER_ORIGIN}/events-json.asp`;

/** Where the preview reads testimonials from when PUBLIC_TESTIMONIALS_URL is not set. */
export const DEFAULT_TESTIMONIALS_URL = `${DEALER_ORIGIN}/testimonials-json.asp`;

function routes(): BridgeRoute[] {
	return [
		{
			label: 'Events',
			usedBy: /dsEventsPro|xjsEventsJson/,
			// "/default.asp?page=xjsEventsJson&calendarIDs=..." -> the query after the page name.
			request: '^\\/?default\\.asp\\?page=xjsEventsJson&?(.*)$',
			field: 'calendars',
			defaultUrl: DEFAULT_EVENTS_URL,
			envUrl: import.meta.env.PUBLIC_EVENTS_URL as string | undefined,
		},
		{
			label: 'Testimonials',
			usedBy: /SurveyWidget|xxFeaturedSurveys/,
			// "/src/util/xxFeaturedSurveys.asp?amount=4" (the query is optional).
			request: '^\\/?src\\/util\\/xxFeaturedSurveys\\.asp\\??(.*)$',
			field: 'testimonials',
			defaultUrl: DEFAULT_TESTIMONIALS_URL,
			envUrl: import.meta.env.PUBLIC_TESTIMONIALS_URL as string | undefined,
		},
	];
}

/** Dealer events endpoint. */
export function eventsUrl(): string {
	return routes()[0].envUrl?.trim() || DEFAULT_EVENTS_URL;
}

/** Dealer testimonials endpoint. */
export function testimonialsUrl(): string {
	return routes()[1].envUrl?.trim() || DEFAULT_TESTIMONIALS_URL;
}

/** Whether a component's JS talks to the events endpoint (the plugin or a hand-written call). */
export function usesEvents(jsCode: string): boolean {
	return routes()[0].usedBy.test(jsCode);
}

/** Whether a component's JS talks to the testimonials endpoint. */
export function usesTestimonials(jsCode: string): boolean {
	return routes()[1].usedBy.test(jsCode);
}

function jsonForScript(value: unknown): string {
	return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * The <script> that redirects the widgets' requests, or '' when the component's
 * JS uses none of them (its preview stays byte-identical). It goes right after
 * the preview's own scripts (jQuery is loaded there) and before the component's JS.
 *
 * Each endpoint wraps the platform's array as `{ ok, <field>: [...] }`; the
 * widgets expect the bare array, so the response is unwrapped before jQuery
 * parses it. If the request fails (the endpoints answer a non-200 status with
 * `{ ok: false, error }`) the widget stays silent, so the failure is also
 * reported to the editor, like any other error in the preview.
 */
export function dealerPreviewBridge(jsCode: string): string {
	const active = routes()
		.filter((route) => route.usedBy.test(jsCode))
		.map((route) => ({
			label: route.label,
			request: route.request,
			field: route.field,
			endpoint: route.envUrl?.trim() || route.defaultUrl,
		}));

	if (active.length === 0) return '';

	return `<script>
(function () {
	var ROUTES = ${jsonForScript(active)};
	var $ = window.jQuery;
	if (!$ || !$.ajaxPrefilter) return;

	ROUTES.forEach(function (route) {
		route.pattern = new RegExp(route.request, 'i');
	});

	$.ajaxPrefilter(function (options, original, jqXHR) {
		var url = options.url || '';
		var route = null;
		var match = null;
		for (var i = 0; i < ROUTES.length && !match; i++) {
			match = ROUTES[i].pattern.exec(url);
			if (match) route = ROUTES[i];
		}
		if (!match) return;

		options.url = route.endpoint + (match[1] ? '?' + match[1] : '');

		// jQuery decides "cross-domain" from the ORIGINAL (relative) url, before
		// prefilters run, so it believes this request is same-origin: it adds
		// X-Requested-With (which forces a CORS preflight the endpoint does not
		// answer) and, because a srcdoc page counts as "local", reports the
		// failure as a 404. The request is cross-domain now, so say so.
		options.crossDomain = true;

		// Keep a dataFilter the component set (the site's $.ajaxSetup may strip HTML comments).
		var previous = options.dataFilter;
		options.dataFilter = function (data, type) {
			if (previous) data = previous.call(this, data, type);
			try {
				var body = JSON.parse(data);
				if (body && body[route.field]) return JSON.stringify(body[route.field]);
			} catch (error) {
				// Not JSON: hand it to jQuery untouched.
			}
			return data;
		};

		jqXHR.fail(function (xhr, status, error) {
			parent.postMessage({
				source: 'ds-preview',
				kind: 'runtime-error',
				message: route.label + ': could not load the data (' + (xhr.status || status) + ' ' + (error || '') + ')',
				line: null,
			}, '*');
		});
	});
})();
</script>`;
}
