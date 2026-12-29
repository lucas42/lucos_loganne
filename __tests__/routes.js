import { jest } from '@jest/globals';
import request from 'supertest';
import getApp from '../src/routes/front-controller.js';
import { initEvents, migrateHookRecord, migrateWebhookShape, RETRY_COOLDOWN_MS, resetRetryCooldowns, resetEventsGetRateLimit, EVENTS_GET_RATE_LIMIT_MAX } from '../src/routes/events.js';
import { initProducers } from '../src/routes/producers.js';
import { resetViewGetRateLimit, VIEW_GET_RATE_LIMIT_MAX } from '../src/routes/view.js';
import { createAuthMiddleware } from '../src/auth.js';
import { RETRY_DELAY_MS, SECOND_RETRY_DELAY_MS, Webhooks } from '../src/webhooks.js';
import { _resetForTests as resetSaturationMetrics } from '../src/saturation-metrics.js';
let app;
beforeEach(() => {
	app = getApp('./src');
	app.auth = (req, res, next) => {next()};
	resetSaturationMetrics();
})
afterEach(() => {
	jest.resetModules();
	initEvents([], false);
	initProducers({});
	resetRetryCooldowns();
	resetEventsGetRateLimit();
	resetViewGetRateLimit();
});
// Retries only go to URLs which are configured for the event's type
const retryConfig = (extra = {}) => new Webhooks({ ...extra, test: ['', '1', '2', '3'].map(n => `http://example.com/hook${n}`) });

describe('Events Endpoint', () => {
	it('should store a valid event', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'Running some unit tests',
			});
		expect(postRes.statusCode).toEqual(202);
		expect(postRes.text).toEqual('Event being processed\n');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(1);

		// Check that a date was added and is recent
		expect(new Date() - new Date(getRes.body[0].date)).toBeLessThan(100);
	});
	it('should reject empty post request', async () => {
		const postRes = await request(app)
			.post('/events')
			.send();
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain('No JSON found');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should reject invalid json', async () => {
		const postRes = await request(app)
			.post('/events')
			.send('{invalid:"json"}')
			.type('json');
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain('Invalid JSON');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should reject missing source', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				type: 'test',
				humanReadable: 'Running some unit tests',
			});
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain('`source` not found');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should reject missing type', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				humanReadable: 'Running some unit tests',
			});
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain('`type` not found');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should reject missing human readable string', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
			});
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain('`humanReadable` not found');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should reject invalid uuid', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'Running some unit tests',
				uuid: 'bob-bob-123'
			});
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain('isn\'t a valid uuid');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should reject invalid date', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'Running some unit tests',
				date: 'tomorrow',
			});
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain('isn\'t a recognised date');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should accept valid date', async () => {
		// Use a recent date (1 hour ago) so it passes the 90-day retention policy
		const recentDate = new Date(Date.now() - 60 * 60 * 1000).toISOString();
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'Running some unit tests',
				date: recentDate,
			});
		expect(postRes.statusCode).toEqual(202);
		expect(postRes.text).toEqual('Event being processed\n');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].date).toEqual(recentDate);
	});
	it('should accept valid url', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'Running some unit tests',
				url: 'https://example.org/path',
			});
		expect(postRes.statusCode).toEqual(202);
		expect(postRes.text).toEqual('Event being processed\n');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].url).toEqual("https://example.org/path");
	});
	it('should reject invalid url', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'Running some unit tests',
				url: '/path',
			});
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain('isn\'t a valid url');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should accept no url', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'Running some unit tests',
			});
		expect(postRes.statusCode).toEqual(202);
		expect(postRes.text).toEqual('Event being processed\n');
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].url).toBeUndefined();
	});
	it('should store many recent events without trimming them', async () => {
		let count = 0;

		// Post 250 events (well below the 10,000 ceiling)
		for (; count < 250; count++) {
			const postRes = await request(app)
				.post('/events')
				.send({
					source: 'loganne_tests',
					type: 'multitest',
					count,
					humanReadable: 'Running some unit tests',
				});
			expect(postRes.statusCode).toEqual(202);
			expect(postRes.text).toEqual('Event being processed\n');
		}
		const getRes = await request(app).get('/events');

		// All 250 should be retained (all recent, below the 10,000 ceiling)
		expect(getRes.body.length).toEqual(250);

		// Check the events are in newest-first order
		await getRes.body.forEach(event => {
			count--;
			expect(event.count).toEqual(count);
		});
		expect(count).toEqual(0);
	});
	it('should trim events older than the retention period', async () => {
		// Load events via initEvents: one recent, one old (91 days ago)
		const recentDate = new Date().toISOString();
		const oldDate = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000).toISOString();
		initEvents([
			{ source: 'test', type: 'recent', humanReadable: 'Recent', date: recentDate },
			{ source: 'test', type: 'old', humanReadable: 'Old', date: oldDate },
		], false);

		// Post a new event to trigger trimming
		await request(app)
			.post('/events')
			.send({ source: 'loganne_tests', type: 'trigger', humanReadable: 'Trigger trim' });

		const getRes = await request(app).get('/events');
		// Only the 2 recent events should remain (the new one + the recent pre-loaded one)
		expect(getRes.body.length).toEqual(2);
		expect(getRes.body.map(e => e.type)).not.toContain('old');
	});
	it('should filter events by ?since= parameter', async () => {
		const t1 = new Date(Date.now() - 3000).toISOString(); // 3s ago
		const t2 = new Date(Date.now() - 2000).toISOString(); // 2s ago
		const t3 = new Date(Date.now() - 1000).toISOString(); // 1s ago
		initEvents([
			{ source: 'test', type: 'c', humanReadable: 'C', date: t3 },
			{ source: 'test', type: 'b', humanReadable: 'B', date: t2 },
			{ source: 'test', type: 'a', humanReadable: 'A', date: t1 },
		], false);

		// Request events since t2 — should only return the one at t3
		const getRes = await request(app).get(`/events?since=${encodeURIComponent(t2)}`);
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].type).toEqual('c');
	});
	it('should return 400 for invalid ?since= parameter', async () => {
		const getRes = await request(app).get('/events?since=not-a-date');
		expect(getRes.statusCode).toEqual(400);
		expect(getRes.text).toContain('Invalid');
	});
	it('should return recent events when ?since= is not provided', async () => {
		initEvents([
			{ source: 'test', type: 'a', humanReadable: 'A', date: new Date().toISOString() },
			{ source: 'test', type: 'b', humanReadable: 'B', date: new Date().toISOString() },
		], false);
		const getRes = await request(app).get('/events');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(2);
	});
	it('should exclude events older than DEFAULT_VIEW_WINDOW_MS when ?since= is not provided', async () => {
		const recentDate = new Date().toISOString();
		const oldDate = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(); // 8 days ago
		initEvents([
			{ source: 'test', type: 'recent', humanReadable: 'Recent', date: recentDate },
			{ source: 'test', type: 'old', humanReadable: 'Old', date: oldDate },
		], false);
		const getRes = await request(app).get('/events');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].type).toEqual('recent');
	});
	it('should accept a valid level field', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'A detail event',
				level: 'detail',
			});
		expect(postRes.statusCode).toEqual(202);
		const getRes = await request(app).get('/events?level=detail');
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].level).toEqual('detail');
	});
	it('should reject an unknown level field', async () => {
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'Bad level event',
				level: 'critical',
			});
		expect(postRes.statusCode).toEqual(400);
		expect(postRes.text).toContain("isn't a recognised level");
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(0);
	});
	it('should normalise absent level to routine', async () => {
		const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
		const postRes = await request(app)
			.post('/events')
			.send({
				source: 'loganne_tests',
				type: 'test',
				humanReadable: 'No level event',
			});
		expect(postRes.statusCode).toEqual(202);
		const getRes = await request(app).get('/events');
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].level).toEqual('routine');
		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('type=test'));
		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('source=loganne_tests'));
		warnSpy.mockRestore();
	});
	it('should filter GET /events by ?level=headline, returning only headline events', async () => {
		initEvents([
			{ source: 'test', type: 'h', humanReadable: 'Headline', date: new Date().toISOString(), level: 'headline' },
			{ source: 'test', type: 'n', humanReadable: 'Notable', date: new Date().toISOString(), level: 'notable' },
			{ source: 'test', type: 'r', humanReadable: 'Routine', date: new Date().toISOString(), level: 'routine' },
			{ source: 'test', type: 'd', humanReadable: 'Detail', date: new Date().toISOString(), level: 'detail' },
		], false);
		const getRes = await request(app).get('/events?level=headline');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].level).toEqual('headline');
	});
	it('should include all levels at or above the threshold for GET /events', async () => {
		initEvents([
			{ source: 'test', type: 'h', humanReadable: 'Headline', date: new Date().toISOString(), level: 'headline' },
			{ source: 'test', type: 'n', humanReadable: 'Notable', date: new Date().toISOString(), level: 'notable' },
			{ source: 'test', type: 'r', humanReadable: 'Routine', date: new Date().toISOString(), level: 'routine' },
			{ source: 'test', type: 'd', humanReadable: 'Detail', date: new Date().toISOString(), level: 'detail' },
		], false);
		const getRes = await request(app).get('/events?level=notable');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(2);
		expect(getRes.body.map(e => e.level)).toEqual(expect.arrayContaining(['headline', 'notable']));
	});
	it('should default to routine threshold for GET /events with no ?level=', async () => {
		initEvents([
			{ source: 'test', type: 'r', humanReadable: 'Routine', date: new Date().toISOString(), level: 'routine' },
			{ source: 'test', type: 'd', humanReadable: 'Detail', date: new Date().toISOString(), level: 'detail' },
		], false);
		const getRes = await request(app).get('/events');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].level).toEqual('routine');
	});
	it('should degrade unknown ?level= to routine for GET /events', async () => {
		initEvents([
			{ source: 'test', type: 'r', humanReadable: 'Routine', date: new Date().toISOString(), level: 'routine' },
			{ source: 'test', type: 'd', humanReadable: 'Detail', date: new Date().toISOString(), level: 'detail' },
		], false);
		const getRes = await request(app).get('/events?level=bogus');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].level).toEqual('routine');
	});
	it('should compose ?level= and ?since= for GET /events', async () => {
		const t1 = new Date(Date.now() - 3000).toISOString();
		const t2 = new Date(Date.now() - 2000).toISOString();
		const t3 = new Date(Date.now() - 1000).toISOString();
		initEvents([
			{ source: 'test', type: 'c', humanReadable: 'C', date: t3, level: 'headline' },
			{ source: 'test', type: 'b', humanReadable: 'B', date: t2, level: 'detail' },
			{ source: 'test', type: 'a', humanReadable: 'A', date: t1, level: 'headline' },
		], false);
		// since=t2 filters by time (only t3); level=headline filters by level — both apply
		const getRes = await request(app).get(`/events?since=${encodeURIComponent(t2)}&level=headline`);
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].type).toEqual('c');
	});
	it('should filter GET /events by ?source= returning only matching source events', async () => {
		initEvents([
			{ source: 'lucos_creds', type: 'credentialUpdated', humanReadable: 'Creds updated', date: new Date().toISOString(), level: 'routine' },
			{ source: 'lucos_photos', type: 'photoAdded', humanReadable: 'Photo added', date: new Date().toISOString(), level: 'routine' },
			{ source: 'lucos_creds', type: 'credentialDeleted', humanReadable: 'Creds deleted', date: new Date().toISOString(), level: 'routine' },
		], false);
		const getRes = await request(app).get('/events?source=lucos_creds');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(2);
		expect(getRes.body.every(e => e.source === 'lucos_creds')).toBe(true);
	});
	it('should filter GET /events by ?type= returning only matching type events', async () => {
		initEvents([
			{ source: 'lucos_creds', type: 'credentialUpdated', humanReadable: 'Creds updated', date: new Date().toISOString(), level: 'routine' },
			{ source: 'lucos_photos', type: 'credentialUpdated', humanReadable: 'Also credential', date: new Date().toISOString(), level: 'routine' },
			{ source: 'lucos_creds', type: 'credentialDeleted', humanReadable: 'Creds deleted', date: new Date().toISOString(), level: 'routine' },
		], false);
		const getRes = await request(app).get('/events?type=credentialUpdated');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(2);
		expect(getRes.body.every(e => e.type === 'credentialUpdated')).toBe(true);
	});
	it('should filter GET /events by both ?source= and ?type= together', async () => {
		initEvents([
			{ source: 'lucos_creds', type: 'credentialUpdated', humanReadable: 'Match', date: new Date().toISOString(), level: 'routine' },
			{ source: 'lucos_creds', type: 'credentialDeleted', humanReadable: 'Wrong type', date: new Date().toISOString(), level: 'routine' },
			{ source: 'lucos_photos', type: 'credentialUpdated', humanReadable: 'Wrong source', date: new Date().toISOString(), level: 'routine' },
			{ source: 'lucos_photos', type: 'photoAdded', humanReadable: 'Both wrong', date: new Date().toISOString(), level: 'routine' },
		], false);
		const getRes = await request(app).get('/events?source=lucos_creds&type=credentialUpdated');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].source).toEqual('lucos_creds');
		expect(getRes.body[0].type).toEqual('credentialUpdated');
	});
	it('should compose ?source= with ?since= and ?level= filters', async () => {
		const t1 = new Date(Date.now() - 3000).toISOString();
		const t2 = new Date(Date.now() - 2000).toISOString();
		const t3 = new Date(Date.now() - 1000).toISOString();
		// Events must be newest-first so the loop visits all three t3 events before
		// hitting "Too old" (t1) and breaking — otherwise the last two are never reached.
		initEvents([
			{ source: 'lucos_creds', type: 'credentialUpdated', humanReadable: 'Match', date: t3, level: 'routine' },
			{ source: 'lucos_photos', type: 'photoAdded', humanReadable: 'Wrong source', date: t3, level: 'routine' },
			{ source: 'lucos_creds', type: 'credentialUpdated', humanReadable: 'Below threshold', date: t3, level: 'detail' },
			{ source: 'lucos_creds', type: 'credentialUpdated', humanReadable: 'Too old', date: t1, level: 'routine' },
		], false);
		const getRes = await request(app).get(`/events?source=lucos_creds&type=credentialUpdated&since=${encodeURIComponent(t2)}&level=routine`);
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(1);
		expect(getRes.body[0].humanReadable).toEqual('Match');
	});
	it('should return all events when ?source= and ?type= are absent', async () => {
		initEvents([
			{ source: 'lucos_creds', type: 'credentialUpdated', humanReadable: 'A', date: new Date().toISOString(), level: 'routine' },
			{ source: 'lucos_photos', type: 'photoAdded', humanReadable: 'B', date: new Date().toISOString(), level: 'routine' },
		], false);
		const getRes = await request(app).get('/events');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body.length).toEqual(2);
	});
	it('should return 429 after the rate limit is exceeded on GET /events', async () => {
		for (let i = 0; i < EVENTS_GET_RATE_LIMIT_MAX; i++) {
			const res = await request(app).get('/events');
			expect(res.statusCode).toEqual(200);
		}
		const res = await request(app).get('/events');
		expect(res.statusCode).toEqual(429);
	});
});
describe("Info Endpoint", () => {

	it('should keep track of small number of events stored in memory', async () => {

		// Post fewer than the MAX_LIMIT of events
		for (let count = 0; count < 75; count++) {
			const postRes = await request(app)
				.post('/events')
				.send({
					source: 'loganne_tests',
					type: 'multitest',
					count,
					humanReadable: 'Running some unit tests',
				});
			expect(postRes.statusCode).toEqual(202);
			expect(postRes.text).toEqual('Event being processed\n');
		}
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.system).toEqual('lucos_loganne');
		expect(infoRes.body.metrics['event-count'].value).toEqual(75);
		expect(infoRes.body.checks['events-in-limit'].ok).toEqual(true);

	});
	it('should keep track of a large number of events stored in memory', async () => {

		// Post 234 events (all recent, below the 10,000 ceiling)
		for (let count = 0; count < 234; count++) {
			const postRes = await request(app)
				.post('/events')
				.send({
					source: 'loganne_tests',
					type: 'multitest',
					count,
					humanReadable: 'Running some unit tests',
				});
			expect(postRes.statusCode).toEqual(202);
			expect(postRes.text).toEqual('Event being processed\n');
		}
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.system).toEqual('lucos_loganne');

		// All 234 events should be counted (all are recent)
		expect(infoRes.body.metrics['event-count'].value).toEqual(234);
		expect(infoRes.body.checks['events-in-limit'].ok).toEqual(true);

	});
	it('should report zero webhook errors when no events have failed webhooks', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'ok event', date: new Date() },
		], false);
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.metrics['webhook-error-count'].value).toEqual(0);
		expect(infoRes.body.checks['webhook-error-rate'].ok).toEqual(true);
		// failThreshold:2 rides out the auto-retry window — see #454.
		expect(infoRes.body.checks['webhook-error-rate'].failThreshold).toEqual(2);
	});
	it('should include dependsOn list derived from webhook targets for webhook-error-rate check', async () => {
		app.webhooks = new Webhooks({
			consumerTokens: {
				'example.com': 'KEY_LUCOS_ARACHNE',
				'other.example.com': 'KEY_LUCOS_PHOTOS',
			},
			someEvent: [
				'https://example.com/webhook',
				'https://other.example.com/hook',
			],
		});
		const infoRes = await request(app).get('/_info');
		const dependsOn = infoRes.body.checks['webhook-error-rate'].dependsOn;
		// Computed from app.webhooks.listAllSystems() — see #456.
		// Accuracy of the mapping is covered by webhooks unit tests.
		expect(dependsOn).toEqual([
			'lucos_arachne',
			'lucos_photos',
		]);
	});
	it('should return empty dependsOn when no webhooks are configured', async () => {
		// app.webhooks not set — fallback to []
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.checks['webhook-error-rate'].dependsOn).toEqual([]);
	});
	it('should count events with webhook failures and fail check when any failures exist', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'ok event', date: new Date() },
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event', date: new Date(), webhooks: { status: 'failure' } },
			{ source: 'loganne_tests', type: 'test', humanReadable: 'another failed event', date: new Date(), webhooks: { status: 'failure' } },
		], false);
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.metrics['webhook-error-count'].value).toEqual(2);
		expect(infoRes.body.checks['webhook-error-rate'].ok).toEqual(false);
		// failThreshold:2 must still be reported when the check is failing,
		// so lucos_monitoring knows to wait for a second failing poll before
		// firing the alert — see #454.
		expect(infoRes.body.checks['webhook-error-rate'].failThreshold).toEqual(2);
	});

	// Saturation observability — see #484
	it('should report saturation metrics with default zero values when idle', async () => {
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.metrics['event-loop-lag-p99-ms'].value).toEqual(0);
		expect(infoRes.body.metrics['event-loop-lag-max-ms'].value).toEqual(0);
		expect(infoRes.body.metrics['outbound-deliveries-in-flight'].value).toEqual(0);
		expect(infoRes.body.metrics['events-post-p99-ms'].value).toEqual(0);
	});

	it('should mark all three saturation checks ok when idle', async () => {
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.checks['event-loop-lag-low'].ok).toEqual(true);
		expect(infoRes.body.checks['outbound-fan-out-within-capacity'].ok).toEqual(true);
		expect(infoRes.body.checks['events-post-responsive'].ok).toEqual(true);
	});

	it('should set failThreshold:2 on all three saturation checks', async () => {
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.checks['event-loop-lag-low'].failThreshold).toEqual(2);
		expect(infoRes.body.checks['outbound-fan-out-within-capacity'].failThreshold).toEqual(2);
		expect(infoRes.body.checks['events-post-responsive'].failThreshold).toEqual(2);
	});

	it('should count outbound deliveries in pending state across events', async () => {
		initEvents([
			{
				source: 'loganne_tests', type: 'test', humanReadable: 'event with pending hooks',
				date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000801',
				webhooks: {
					status: 'pending',
					all: {
						'https://a.example/hook': { status: 'pending', attempts: [] },
						'https://b.example/hook': { status: 'pending', attempts: [] },
						'https://c.example/hook': { status: 'success', attempts: [{ at: new Date().toISOString(), status: 'success', durationMs: 10 }] },
					},
				},
			},
			{
				source: 'loganne_tests', type: 'test', humanReadable: 'event with one pending hook',
				date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000802',
				webhooks: {
					status: 'pending',
					all: {
						'https://d.example/hook': { status: 'pending', attempts: [] },
						'https://e.example/hook': { status: 'failure', attempts: [{ at: new Date().toISOString(), status: 'failure', durationMs: 5 }] },
					},
				},
			},
		], false);
		const infoRes = await request(app).get('/_info');
		// 2 pending in first event + 1 pending in second = 3
		expect(infoRes.body.metrics['outbound-deliveries-in-flight'].value).toEqual(3);
		expect(infoRes.body.checks['outbound-fan-out-within-capacity'].ok).toEqual(true);
	});

	it('should fail outbound-fan-out-within-capacity when threshold is exceeded', async () => {
		// Build one event with 51 pending hooks (default threshold is 50)
		const pendingHooks = {};
		for (let i = 0; i < 51; i++) {
			pendingHooks[`https://hook-${i}.example/`] = { status: 'pending', attempts: [] };
		}
		initEvents([{
			source: 'loganne_tests', type: 'test', humanReadable: 'flood',
			date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000803',
			webhooks: { status: 'pending', all: pendingHooks },
		}], false);
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.metrics['outbound-deliveries-in-flight'].value).toEqual(51);
		expect(infoRes.body.checks['outbound-fan-out-within-capacity'].ok).toEqual(false);
	});

	it('should record POST /events latency for accepted events but not for 400 invalid bodies', async () => {
		// Accepted POST should produce a latency sample
		await request(app).post('/events').send({
			source: 'loganne_tests', type: 'test', humanReadable: 'ok event',
		});
		const infoRes1 = await request(app).get('/_info');
		// Some non-negative integer ms; should not be a default-zero placeholder beyond
		// our control because a real POST ran through the handler.
		expect(typeof infoRes1.body.metrics['events-post-p99-ms'].value).toBe('number');

		// Now do a 400 POST and verify p99 doesn't shift wildly to 0 (i.e. the
		// 400 path did not insert a synthetic measurement).
		resetSaturationMetrics();
		await request(app).post('/events').send({ /* missing source */ type: 'test', humanReadable: '...' });
		const infoRes2 = await request(app).get('/_info');
		// No accepted POST happened — buffer is empty — p99 is 0.
		expect(infoRes2.body.metrics['events-post-p99-ms'].value).toEqual(0);
	});
});
describe("Retry webhooks endpoint", () => {
	beforeEach(() => {app.webhooks = retryConfig()});

	it('should return 404 for an unknown uuid', async () => {
		const res = await request(app).post('/events/00000000-0000-0000-0000-000000000000/retry-webhooks');
		expect(res.statusCode).toEqual(404);
	});
	it('should return 400 when event has no failed webhooks', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'ok event', date: new Date(), uuid: 'a0000000-0000-4000-8000-000000000001', webhooks: { status: 'success', all: { 'http://example.com': { status: 'success' } } } },
		], false);
		const res = await request(app).post('/events/a0000000-0000-4000-8000-000000000001/retry-webhooks');
		expect(res.statusCode).toEqual(400);
	});
	it('should retry failed hooks and update webhook status on success', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event', date: new Date(), uuid: 'b0000000-0000-4000-8000-000000000002', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'Server returned Bad Gateway' } } } },
		], false);

		// Mock fetch to succeed
		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const res = await request(app).post('/events/b0000000-0000-4000-8000-000000000002/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(res.body.status).toEqual('success');

		// Webhook error count should now be zero
		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.metrics['webhook-error-count'].value).toEqual(0);
		expect(infoRes.body.checks['webhook-error-rate'].ok).toEqual(true);

		delete global.fetch;
	});
	it('should include Authorization header when retrying a hook with a configured consumer token', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event', date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000009', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'Server returned Bad Gateway' } } } },
		], false);

		process.env.KEY_EXAMPLE = 'test-token-123';
		app.webhooks = retryConfig({ consumerTokens: { 'example.com': 'KEY_EXAMPLE' } });

		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const res = await request(app).post('/events/e0000000-0000-4000-8000-000000000009/retry-webhooks');
		expect(res.statusCode).toEqual(200);

		expect(global.fetch).toHaveBeenCalledWith(
			'http://example.com/hook',
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer test-token-123' }),
			}),
		);

		delete global.fetch;
		delete process.env.KEY_EXAMPLE;
	});
	it('should set webhook status to pending before retrying', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event', date: new Date(), uuid: 'd0000000-0000-4000-8000-000000000004', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'Server returned Bad Gateway' } } } },
		], false);

		const statusesSeen = [];
		app.websocket = { send: jest.fn(event => statusesSeen.push(event.webhooks.status)) };

		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const res = await request(app).post('/events/d0000000-0000-4000-8000-000000000004/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(statusesSeen).toContain('pending');
		expect(statusesSeen[statusesSeen.length - 1]).toEqual('success');

		delete global.fetch;
	});
	it('should keep status as failure when retry also fails', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event', date: new Date(), uuid: 'c0000000-0000-4000-8000-000000000003', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'Server returned Bad Gateway' } } } },
		], false);

		// Mock fetch to fail again
		global.fetch = jest.fn().mockResolvedValue({ ok: false, statusText: 'Bad Gateway' });

		const res = await request(app).post('/events/c0000000-0000-4000-8000-000000000003/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(res.body.status).toEqual('failure');

		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.metrics['webhook-error-count'].value).toEqual(1);
		expect(infoRes.body.checks['webhook-error-rate'].ok).toEqual(false);

		delete global.fetch;
	});
	it('should return 429 if the same event is retried within the cooldown window', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event', date: new Date(), uuid: 'f0000000-0000-4000-8000-000000000001', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'Server returned Bad Gateway' } } } },
		], false);

		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const first = await request(app).post('/events/f0000000-0000-4000-8000-000000000001/retry-webhooks');
		expect(first.statusCode).toEqual(200);

		const second = await request(app).post('/events/f0000000-0000-4000-8000-000000000001/retry-webhooks');
		expect(second.statusCode).toEqual(429);
		expect(second.headers['retry-after']).toBeDefined();

		delete global.fetch;
	});
	it('should allow retrying different events independently within the cooldown window', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'event A', date: new Date(), uuid: 'f0000000-0000-4000-8000-000000000002', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'err' } } } },
			{ source: 'loganne_tests', type: 'test', humanReadable: 'event B', date: new Date(), uuid: 'f0000000-0000-4000-8000-000000000003', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'err' } } } },
		], false);

		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const resA = await request(app).post('/events/f0000000-0000-4000-8000-000000000002/retry-webhooks');
		expect(resA.statusCode).toEqual(200);

		// Different UUID should not be rate-limited
		const resB = await request(app).post('/events/f0000000-0000-4000-8000-000000000003/retry-webhooks');
		expect(resB.statusCode).toEqual(200);

		delete global.fetch;
	});
	it('should allow retrying after the cooldown window passes', async () => {
		jest.useFakeTimers();
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event', date: new Date(), uuid: 'f0000000-0000-4000-8000-000000000004', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'err' } } } },
		], false);

		// Mock fetch to always fail so hooks remain in failure state after each retry,
		// allowing us to verify the second call is permitted (not rate-limited) rather than 400.
		global.fetch = jest.fn().mockRejectedValue(new Error('Connection refused'));

		const first = await request(app).post('/events/f0000000-0000-4000-8000-000000000004/retry-webhooks');
		expect(first.statusCode).toEqual(200);

		await jest.advanceTimersByTimeAsync(RETRY_COOLDOWN_MS);

		const second = await request(app).post('/events/f0000000-0000-4000-8000-000000000004/retry-webhooks');
		expect(second.statusCode).toEqual(200);

		jest.useRealTimers();
		delete global.fetch;
	});
});
describe("Error page", () => {
	it('should return 404 for unknown page', () =>
		request(app)
			.get("/unknown")
			.expect(404)
			.expect(/Cannot GET/)
	);
});
describe("Icon Page", () => {
	it('should return a PNG for the icon', () =>
		request(app)
			.get("/icon")
			.expect(200)
			.expect('Content-Type', "image/png")
	);
});
describe("Stylesheet", () => {
	it('should return CSS for the stylesheet', () =>
		request(app)
			.get("/style.css")
			.expect(200)
			.expect('Content-Type', "text/css; charset=utf-8")
	);
});
describe("View Page", () => {
	it('should return HTML', () =>
		request(app)
		.get("/view")
		.expect(200)
		.expect("Content-Type", "text/html; charset=utf-8")
		.expect(/<ul id="events">/)
	);
	it('should show only headline events when ?level=headline is set', async () => {
		initEvents([
			{ source: 'test', type: 'a', humanReadable: 'Headline event', date: new Date().toISOString(), level: 'headline' },
			{ source: 'test', type: 'b', humanReadable: 'Routine event', date: new Date().toISOString(), level: 'routine' },
		], false);
		const res = await request(app).get('/view?level=headline');
		expect(res.statusCode).toEqual(200);
		expect(res.text).toContain('Headline event');
		expect(res.text).not.toContain('Routine event');
	});
	it('should show all events at the default level (routine and above)', async () => {
		initEvents([
			{ source: 'test', type: 'a', humanReadable: 'Routine event', date: new Date().toISOString(), level: 'routine' },
			{ source: 'test', type: 'b', humanReadable: 'Detail event', date: new Date().toISOString(), level: 'detail' },
		], false);
		const res = await request(app).get('/view');
		expect(res.statusCode).toEqual(200);
		expect(res.text).toContain('Routine event');
		expect(res.text).not.toContain('Detail event');
	});
	it('should degrade unknown ?level= to routine for /view', async () => {
		initEvents([
			{ source: 'test', type: 'a', humanReadable: 'Routine event', date: new Date().toISOString(), level: 'routine' },
			{ source: 'test', type: 'b', humanReadable: 'Detail event', date: new Date().toISOString(), level: 'detail' },
		], false);
		const res = await request(app).get('/view?level=unknown-value');
		expect(res.statusCode).toEqual(200);
		expect(res.text).toContain('Routine event');
		expect(res.text).not.toContain('Detail event');
	});
	it('should include level filter links for all four levels', async () => {
		const res = await request(app).get('/view');
		expect(res.statusCode).toEqual(200);
		expect(res.text).toContain('href="/view?level=detail"');
		expect(res.text).toContain('href="/view?level=routine"');
		expect(res.text).toContain('href="/view?level=notable"');
		expect(res.text).toContain('href="/view?level=headline"');
	});
	it('should mark the active level with aria-current="page"', async () => {
		const res = await request(app).get('/view?level=notable');
		expect(res.statusCode).toEqual(200);
		expect(res.text).toContain('href="/view?level=notable" aria-current="page"');
		expect(res.text).not.toContain('href="/view?level=routine" aria-current="page"');
	});
	it('should mark routine as active by default', async () => {
		const res = await request(app).get('/view');
		expect(res.statusCode).toEqual(200);
		expect(res.text).toContain('href="/view?level=routine" aria-current="page"');
		expect(res.text).not.toContain('href="/view?level=notable" aria-current="page"');
	});
	it('should mark included levels (at or above threshold) with data-included', async () => {
		const res = await request(app).get('/view?level=notable');
		expect(res.statusCode).toEqual(200);
		expect(res.text).toContain('href="/view?level=notable" aria-current="page" data-included');
		expect(res.text).toContain('href="/view?level=headline" data-included');
		expect(res.text).not.toContain('href="/view?level=routine" data-included');
		expect(res.text).not.toContain('href="/view?level=detail" data-included');
	});
	it('should mark all levels at or above default threshold as included', async () => {
		const res = await request(app).get('/view');
		expect(res.statusCode).toEqual(200);
		expect(res.text).toContain('href="/view?level=routine" aria-current="page" data-included');
		expect(res.text).toContain('href="/view?level=notable" data-included');
		expect(res.text).toContain('href="/view?level=headline" data-included');
		expect(res.text).not.toContain('href="/view?level=detail" data-included');
	});
	it('should return 429 after the rate limit is exceeded on GET /view', async () => {
		for (let i = 0; i < VIEW_GET_RATE_LIMIT_MAX; i++) {
			const res = await request(app).get('/view');
			expect(res.statusCode).toEqual(200);
		}
		const res = await request(app).get('/view');
		expect(res.statusCode).toEqual(429);
	});
});
describe("Front Page", () => {
	it('should redirect', () =>
		request(app)
		.get("/")
		.expect(302)
		.expect('Location', '/view')
	);
});
describe("Bearer Token Auth", () => {
	let authApp;
	const TEST_API_KEY = 'test-secret-key-12345';
	beforeEach(() => {
		authApp = getApp('./src');
		// Only the Bearer path and the no-cookie redirect are exercised here — neither
		// reaches aithne's verifier, so a sentinel that throws if called is safe
		// (construction-time-only _verifyFn injection, lucas42/lucos_aithne_jsclient#7/lucas42/lucos#268).
		const auth = createAuthMiddleware({
			origin: 'https://aithne.l42.eu',
			_verifyFn: () => { throw new Error('Test: real verifier should not be called'); },
		});
		authApp.auth = auth.middleware;
		process.env.CLIENT_KEYS = `lucos_test:development=${TEST_API_KEY}`;
		initEvents([], false);
	});
	afterEach(() => {
		delete process.env.CLIENT_KEYS;
	});
	it('should allow GET /events with a valid Bearer token', async () => {
		const getRes = await request(authApp)
			.get('/events')
			.set('Authorization', `Bearer ${TEST_API_KEY}`);
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.headers['content-type']).toContain('application/json');
	});
	it('should return 401 for GET /events with an invalid Bearer token', async () => {
		const getRes = await request(authApp)
			.get('/events')
			.set('Authorization', 'Bearer wrong-token');
		expect(getRes.statusCode).toEqual(401);
		expect(getRes.text).toContain('Unauthorized');
	});
	it('should not redirect to auth for GET /events with an invalid Bearer token', async () => {
		const getRes = await request(authApp)
			.get('/events')
			.set('Authorization', 'Bearer wrong-token');
		expect(getRes.statusCode).toEqual(401);
		expect(getRes.headers['location']).toBeUndefined();
	});
	it('should return WWW-Authenticate: Bearer header for GET /events with an invalid Bearer token', async () => {
		const getRes = await request(authApp)
			.get('/events')
			.set('Authorization', 'Bearer wrong-token');
		expect(getRes.statusCode).toEqual(401);
		expect(getRes.headers['www-authenticate']).toEqual('Bearer');
	});
	it('should redirect to aithne login for GET /events with no Authorization header', async () => {
		// Host must be a *.l42.eu name and the scheme must be https (as in
		// production, arriving via the reverse proxy over X-Forwarded-Proto) for
		// aithne.loginUrl() to embed a next= return URL — it validates the
		// returnUrl's origin and drops next= otherwise (ADR-0001 §2 open-redirect
		// guard). supertest's defaults (127.0.0.1, http) would otherwise fail that check.
		const getRes = await request(authApp)
			.get('/events')
			.set('Host', 'loganne.l42.eu')
			.set('X-Forwarded-Proto', 'https');
		expect(getRes.statusCode).toEqual(302);
		expect(getRes.headers['location']).toContain('/auth/login?next=');
	});
});
describe("Bulk retry webhooks endpoint", () => {
	beforeEach(() => {app.webhooks = retryConfig()});

	it('should return 200 with retriedCount 0 when no events have failed webhooks', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'ok event', date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000001', webhooks: { status: 'success', all: { 'http://example.com/hook': { status: 'success' } } } },
		], false);
		const res = await request(app).post('/events/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(res.body.retriedCount).toEqual(0);
	});
	it('should retry all failed events and report retriedCount', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event 1', date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000002', webhooks: { status: 'failure', all: { 'http://example.com/hook1': { status: 'failure', errorMessage: 'Server returned Bad Gateway' } } } },
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event 2', date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000003', webhooks: { status: 'failure', all: { 'http://example.com/hook2': { status: 'failure', errorMessage: 'Server returned Bad Gateway' } } } },
			{ source: 'loganne_tests', type: 'test', humanReadable: 'ok event', date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000004', webhooks: { status: 'success', all: { 'http://example.com/hook3': { status: 'success' } } } },
		], false);

		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const res = await request(app).post('/events/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(res.body.retriedCount).toEqual(2);

		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.metrics['webhook-error-count'].value).toEqual(0);
		expect(infoRes.body.checks['webhook-error-rate'].ok).toEqual(true);

		delete global.fetch;
	});
	it('should include Authorization header when bulk-retrying a hook with a configured consumer token', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'failed event', date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000099', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'Server returned Bad Gateway' } } } },
		], false);

		process.env.KEY_EXAMPLE = 'test-token-456';
		app.webhooks = retryConfig({ consumerTokens: { 'example.com': 'KEY_EXAMPLE' } });

		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const res = await request(app).post('/events/retry-webhooks');
		expect(res.statusCode).toEqual(200);

		expect(global.fetch).toHaveBeenCalledWith(
			'http://example.com/hook',
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer test-token-456' }),
			}),
		);

		delete global.fetch;
		delete process.env.KEY_EXAMPLE;
	});
	it('should not retry events where hooks have not failed', async () => {
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'ok event', date: new Date(), uuid: 'e0000000-0000-4000-8000-000000000005', webhooks: { status: 'success', all: { 'http://example.com/hook': { status: 'success' } } } },
		], false);

		global.fetch = jest.fn();

		const res = await request(app).post('/events/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(global.fetch).not.toHaveBeenCalled();

		delete global.fetch;
	});
	it('should retry events in chronological order (oldest first)', async () => {
		const oldDate = new Date(Date.now() - 3000).toISOString();
		const midDate = new Date(Date.now() - 2000).toISOString();
		const newDate = new Date(Date.now() - 1000).toISOString();
		// initEvents expects newest-first order
		initEvents([
			{ source: 'loganne_tests', type: 'test', humanReadable: 'newest', date: newDate, uuid: 'e2000000-0000-4000-8000-000000000001', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'err' } } } },
			{ source: 'loganne_tests', type: 'test', humanReadable: 'middle', date: midDate, uuid: 'e2000000-0000-4000-8000-000000000002', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'err' } } } },
			{ source: 'loganne_tests', type: 'test', humanReadable: 'oldest', date: oldDate, uuid: 'e2000000-0000-4000-8000-000000000003', webhooks: { status: 'failure', all: { 'http://example.com/hook': { status: 'failure', errorMessage: 'err' } } } },
		], false);

		const processedOrder = [];
		global.fetch = jest.fn((_url, opts) => {
			const body = JSON.parse(opts.body);
			processedOrder.push(body.uuid);
			return Promise.resolve({ ok: true });
		});

		const res = await request(app).post('/events/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(res.body.retriedCount).toEqual(3);
		expect(processedOrder).toEqual([
			'e2000000-0000-4000-8000-000000000003', // oldest
			'e2000000-0000-4000-8000-000000000002', // middle
			'e2000000-0000-4000-8000-000000000001', // newest
		]);

		delete global.fetch;
	});
	it('should return 429 if bulk retry is called twice within the cooldown window', async () => {

		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const first = await request(app).post('/events/retry-webhooks');
		expect(first.statusCode).toEqual(200);

		const second = await request(app).post('/events/retry-webhooks');
		expect(second.statusCode).toEqual(429);
		expect(second.headers['retry-after']).toBeDefined();

		delete global.fetch;
	});
	it('should allow bulk retry after the cooldown window passes', async () => {
		jest.useFakeTimers();
		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const first = await request(app).post('/events/retry-webhooks');
		expect(first.statusCode).toEqual(200);

		await jest.advanceTimersByTimeAsync(RETRY_COOLDOWN_MS);

		const second = await request(app).post('/events/retry-webhooks');
		expect(second.statusCode).toEqual(200);

		jest.useRealTimers();
		delete global.fetch;
	});
});
describe("Automatic webhook retry", () => {
	beforeEach(() => {
		jest.useFakeTimers();
	});
	afterEach(() => {
		jest.useRealTimers();
	});
	it('should auto-retry a failed hook after the delay and clear failure on success', async () => {
		// First call fails, second call (retry) succeeds
		global.fetch = jest.fn()
			.mockRejectedValueOnce(new Error('Connection refused'))
			.mockResolvedValueOnce({ ok: true });

		const webhooks = new Webhooks({ test: ['http://example.com/hook'] });
		const event = { type: 'test', webhooks: { all: {} } };
		let lastEvent = null;
		webhooks.trigger(event, e => { lastEvent = e; });

		// Wait for async fetch to settle
		await Promise.resolve();
		await Promise.resolve();

		// After initial failure, status should be failure
		expect(lastEvent.webhooks.status).toEqual('failure');

		// Advance timers to trigger the retry
		await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);

		// After retry succeeds, status should be success
		expect(lastEvent.webhooks.status).toEqual('success');

		delete global.fetch;
	});
	it('should remain failure if all three attempts fail', async () => {
		global.fetch = jest.fn().mockRejectedValue(new Error('Connection refused'));

		const webhooks = new Webhooks({ test: ['http://example.com/hook'] });
		const event = { type: 'test', webhooks: { all: {} } };
		let lastEvent = null;
		webhooks.trigger(event, e => { lastEvent = e; });

		await Promise.resolve();
		await Promise.resolve();

		expect(lastEvent.webhooks.status).toEqual('failure');

		// After first auto-retry also fails, a second retry is scheduled.
		// Status stays 'failure' between retries (only 'pending' while fetch is in flight).
		await jest.advanceTimersByTimeAsync(RETRY_DELAY_MS);

		expect(lastEvent.webhooks.status).toEqual('failure');

		// After second auto-retry also fails, status is permanently failure
		await jest.advanceTimersByTimeAsync(SECOND_RETRY_DELAY_MS);

		expect(lastEvent.webhooks.status).toEqual('failure');

		delete global.fetch;
	});
});

describe('Manual retry — attempt history', () => {
	beforeEach(() => {app.webhooks = retryConfig()});

	it('should append a success attempt to attempts[] and preserve the prior failure on per-event retry', async () => {
		initEvents([
			{
				source: 'loganne_tests', type: 'test', humanReadable: 'failed event',
				date: new Date(), uuid: 'a1000000-0000-4000-8000-000000000001',
				webhooks: {
					status: 'failure',
					all: {
						'http://example.com/hook': {
							status: 'failure',
							durationMs: 5000,
							attempts: [{ at: '2026-05-22T14:11:00.000Z', status: 'failure', durationMs: 5000, errorMessage: 'Server returned Bad Gateway' }],
						},
					},
				},
			},
		], false);

		global.fetch = jest.fn().mockResolvedValue({ ok: true });

		const res = await request(app).post('/events/a1000000-0000-4000-8000-000000000001/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(res.body.status).toEqual('success');

		const hookRecord = res.body.all['http://example.com/hook'];
		expect(hookRecord.attempts).toHaveLength(2);
		expect(hookRecord.attempts[0].status).toEqual('failure');
		expect(hookRecord.attempts[0].errorMessage).toEqual('Server returned Bad Gateway');
		expect(hookRecord.attempts[1].status).toEqual('success');
		expect(hookRecord.status).toEqual('success');

		delete global.fetch;
	});

	it('should append a failure attempt to attempts[] and preserve the prior failure on per-event retry that fails again', async () => {
		initEvents([
			{
				source: 'loganne_tests', type: 'test', humanReadable: 'failed event',
				date: new Date(), uuid: 'a1000000-0000-4000-8000-000000000002',
				webhooks: {
					status: 'failure',
					all: {
						'http://example.com/hook': {
							status: 'failure',
							durationMs: 5000,
							attempts: [{ at: '2026-05-22T14:11:00.000Z', status: 'failure', durationMs: 5000, errorMessage: 'Server returned Bad Gateway' }],
						},
					},
				},
			},
		], false);

		global.fetch = jest.fn().mockResolvedValue({ ok: false, statusText: 'Bad Gateway' });

		const res = await request(app).post('/events/a1000000-0000-4000-8000-000000000002/retry-webhooks');
		expect(res.statusCode).toEqual(200);
		expect(res.body.status).toEqual('failure');

		const hookRecord = res.body.all['http://example.com/hook'];
		expect(hookRecord.attempts).toHaveLength(2);
		expect(hookRecord.attempts[0].status).toEqual('failure');
		expect(hookRecord.attempts[1].status).toEqual('failure');

		delete global.fetch;
	});
});

describe('Backward compatibility — migrateHookRecord / migrateWebhookShape', () => {
	it('migrateHookRecord lifts old-shape fields into a single-entry attempts[]', () => {
		const hookRecord = {
			status: 'failure',
			durationMs: 30000,
			errorMessage: 'fetch failed (ETIMEDOUT)',
			errorPhase: 'response',
		};
		const eventDate = '2026-05-22T14:11:25.274Z';
		migrateHookRecord(hookRecord, eventDate);
		expect(hookRecord.attempts).toHaveLength(1);
		expect(hookRecord.attempts[0]).toEqual({
			at: '2026-05-22T14:11:25.274Z',
			status: 'failure',
			durationMs: 30000,
			errorMessage: 'fetch failed (ETIMEDOUT)',
			errorPhase: 'response',
		});
		expect(hookRecord.errorMessage).toBeUndefined();
		expect(hookRecord.errorPhase).toBeUndefined();
		// Top-level mirror fields remain
		expect(hookRecord.status).toEqual('failure');
		expect(hookRecord.durationMs).toEqual(30000);
	});

	it('migrateHookRecord is a no-op when attempts[] already exists', () => {
		const hookRecord = {
			status: 'success',
			durationMs: 100,
			attempts: [{ at: '2026-05-22T14:11:25.274Z', status: 'success', durationMs: 100 }],
		};
		migrateHookRecord(hookRecord, '2026-05-22T14:11:25.274Z');
		expect(hookRecord.attempts).toHaveLength(1);
	});

	it('migrateHookRecord handles a success record without errorMessage/errorPhase', () => {
		const hookRecord = { status: 'success', durationMs: 200 };
		migrateHookRecord(hookRecord, '2026-05-22T14:00:00.000Z');
		expect(hookRecord.attempts).toHaveLength(1);
		expect(hookRecord.attempts[0].errorMessage).toBeUndefined();
		expect(hookRecord.attempts[0].errorPhase).toBeUndefined();
	});

	it('migrateWebhookShape upgrades all per-URL records in an event', () => {
		const event = {
			date: new Date('2026-05-22T14:11:25.274Z'),
			webhooks: {
				status: 'failure',
				all: {
					'https://ceol.l42.eu/hook': { status: 'failure', durationMs: 30000, errorMessage: 'ETIMEDOUT', errorPhase: 'response' },
					'https://arachne.l42.eu/hook': { status: 'success', durationMs: 50 },
				},
			},
		};
		migrateWebhookShape(event);
		expect(event.webhooks.all['https://ceol.l42.eu/hook'].attempts).toHaveLength(1);
		expect(event.webhooks.all['https://ceol.l42.eu/hook'].attempts[0].errorMessage).toEqual('ETIMEDOUT');
		expect(event.webhooks.all['https://arachne.l42.eu/hook'].attempts).toHaveLength(1);
		expect(event.webhooks.all['https://arachne.l42.eu/hook'].attempts[0].status).toEqual('success');
	});

	it('initEvents migrates old-shape events loaded from disk on read', async () => {
		initEvents([
			{
				source: 'loganne_tests', type: 'test', humanReadable: 'pre-migration event',
				date: new Date(Date.now() - 60 * 1000), // 1 minute ago — always within the 7-day view window
				uuid: 'a2000000-0000-4000-8000-000000000001',
				webhooks: {
					status: 'failure',
					all: {
						'http://example.com/hook': {
							status: 'failure', durationMs: 30000,
							errorMessage: 'fetch failed (ETIMEDOUT)', errorPhase: 'response',
						},
					},
				},
			},
		], false);

		const getRes = await request(app).get('/events');
		expect(getRes.statusCode).toEqual(200);
		expect(getRes.body).toHaveLength(1);

		const hookRecord = getRes.body[0].webhooks.all['http://example.com/hook'];
		expect(hookRecord.attempts).toHaveLength(1);
		expect(hookRecord.attempts[0].status).toEqual('failure');
		expect(hookRecord.attempts[0].errorMessage).toEqual('fetch failed (ETIMEDOUT)');
		expect(hookRecord.attempts[0].errorPhase).toEqual('response');
		// Top-level per-URL error fields should be absent post-migration
		expect(hookRecord.errorMessage).toBeUndefined();
		expect(hookRecord.errorPhase).toBeUndefined();
	});

	it('webhook-error-rate check still works correctly after migration', async () => {
		initEvents([
			{
				source: 'loganne_tests', type: 'test', humanReadable: 'pre-migration failure',
				date: new Date(),
				uuid: 'a2000000-0000-4000-8000-000000000002',
				webhooks: {
					status: 'failure',
					all: { 'http://example.com/hook': { status: 'failure', durationMs: 5000, errorMessage: 'old error' } },
				},
			},
			{
				source: 'loganne_tests', type: 'test', humanReadable: 'ok event',
				date: new Date(),
				uuid: 'a2000000-0000-4000-8000-000000000003',
				webhooks: { status: 'success', all: { 'http://example.com/hook': { status: 'success', durationMs: 10 } } },
			},
		], false);

		const infoRes = await request(app).get('/_info');
		expect(infoRes.body.metrics['webhook-error-count'].value).toEqual(1);
		expect(infoRes.body.checks['webhook-error-rate'].ok).toEqual(false);
	});
});

describe('Producers Endpoint', () => {
	it('should return an empty object when no events have been received', async () => {
		const res = await request(app).get('/producers');
		expect(res.statusCode).toEqual(200);
		expect(res.headers['content-type']).toMatch(/application\/json/);
		expect(res.body).toEqual({});
	});
	it('should record a producer after a valid event is posted', async () => {
		await request(app)
			.post('/events')
			.send({ source: 'lucos_photos', type: 'photoUploaded', humanReadable: 'A photo was uploaded' });
		const res = await request(app).get('/producers');
		expect(res.statusCode).toEqual(200);
		expect(res.body).toEqual({ lucos_photos: ['photoUploaded'] });
	});
	it('should accumulate multiple event types from the same source', async () => {
		await request(app)
			.post('/events')
			.send({ source: 'lucos_photos', type: 'photoUploaded', humanReadable: 'A photo was uploaded' });
		await request(app)
			.post('/events')
			.send({ source: 'lucos_photos', type: 'albumCreated', humanReadable: 'An album was created' });
		const res = await request(app).get('/producers');
		expect(res.body['lucos_photos']).toEqual(['albumCreated', 'photoUploaded']); // sorted
	});
	it('should accumulate events from multiple sources', async () => {
		await request(app)
			.post('/events')
			.send({ source: 'lucos_photos', type: 'photoUploaded', humanReadable: 'Photo uploaded' });
		await request(app)
			.post('/events')
			.send({ source: 'lucos_arachne', type: 'ingestComplete', humanReadable: 'Ingest done' });
		const res = await request(app).get('/producers');
		expect(Object.keys(res.body).sort()).toEqual(['lucos_arachne', 'lucos_photos']);
		expect(res.body['lucos_arachne']).toEqual(['ingestComplete']);
		expect(res.body['lucos_photos']).toEqual(['photoUploaded']);
	});
	it('should be idempotent — posting the same event type twice does not duplicate it', async () => {
		await request(app)
			.post('/events')
			.send({ source: 'lucos_photos', type: 'photoUploaded', humanReadable: 'Photo 1' });
		await request(app)
			.post('/events')
			.send({ source: 'lucos_photos', type: 'photoUploaded', humanReadable: 'Photo 2' });
		const res = await request(app).get('/producers');
		expect(res.body['lucos_photos']).toEqual(['photoUploaded']); // still just one entry
	});
	it('should reflect producers pre-loaded via initProducers', async () => {
		initProducers({ lucos_media_manager: ['trackAdded', 'trackDeleted'] });
		const res = await request(app).get('/producers');
		expect(res.body).toEqual({ lucos_media_manager: ['trackAdded', 'trackDeleted'] });
	});
});

describe('Retrying stored delivery records', () => {
	const uuid = 'a1000000-0000-4000-8000-000000000001';
	const failure = () => ({ status: 'failure', attempts: [] });

	for (const type of ['test', 'unconfigured', 'consumerTokens', 'toString']) {
		it(`should only send to URLs configured for the event type (${type})`, async () => {
			const originalFetch = global.fetch;
			global.fetch = jest.fn().mockResolvedValue({ ok: true });
			app.webhooks = retryConfig({ consumerTokens: {} });
			initEvents([{ source: 'loganne_tests', type, humanReadable: 'stored', date: new Date(), uuid, webhooks: { status: 'failure', all: {
				'http://elsewhere.invalid/': failure(),
				'http://example.com/hook': failure(),
			} } }]);
			await request(app).post(`/events/${uuid}/retry-webhooks`);
			expect(global.fetch.mock.calls.map(([url]) => url)).toEqual(type === 'test' ? ['http://example.com/hook'] : []);
			global.fetch = originalFetch;
		});
	}
});

describe('Event field validation', () => {
	const valid = { source: 'loganne_tests', type: 'test', humanReadable: 'A test' };

	for (const key of ['source', 'type', 'humanReadable']) {
		it(`should reject a ${key} which isn't a string`, async () => {
			for (const value of [{ toString: 1 }, ['a'], 1, true]) {
				const res = await request(app).post('/events').send({ ...valid, [key]: value });
				expect(res.statusCode).toEqual(400);
			}
			expect((await request(app).get('/events')).body).toEqual([]);
		});
	}

	it('should discard webhooks supplied by the client', async () => {
		const webhooks = { status: 'failure', all: { 'http://example.invalid/': { status: 'failure', attempts: [] } } };
		const res = await request(app).post('/events').send({ ...valid, webhooks });
		expect(res.statusCode).toEqual(202);
		const [event] = (await request(app).get('/events')).body;
		expect(event.webhooks?.all?.['http://example.invalid/']).toBeUndefined();
	});
});
