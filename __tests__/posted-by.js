import { jest } from '@jest/globals';
import request from 'supertest';
import getApp from '../src/routes/front-controller.js';
import { initEvents, getEvents } from '../src/routes/events.js';
import { initProducers } from '../src/routes/producers.js';
import { createAuthMiddleware } from '../src/auth.js';

let app, warn;
beforeAll(() => {
	process.env.CLIENT_KEYS = [
		'lucos_eolas:production=eolaskey|loganne:write',
		'lucos_dns:production=dnskey|loganne:write',
		'lucos_photos:production=readkey|loganne:use',
		'lucos_time:production=unscopedkey',
	].join(';');
});
beforeEach(() => {
	app = getApp('./src');
	app.auth = createAuthMiddleware({ origin: 'https://aithne.l42.eu' }).middleware;
	warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	warn.mockRestore();
	initEvents([], false);
	initProducers({});
});
afterAll(() => {
	delete process.env.CLIENT_KEYS;
});

async function post(key, event) {
	const req = request(app).post('/events');
	if (key) req.set('Authorization', `Bearer ${key}`);
	const res = await req.send({ type: 'test', humanReadable: 'Test event', level: 'routine', ...event });
	expect(res.statusCode).toEqual(202);
	return getEvents()[0];
}

const rejections = () => warn.mock.calls.map(([message]) => message).filter(message => message.startsWith('Event would be rejected'));

describe('postedBy', () => {
	it.each([
		['a scoped key sending its own source', 'dnskey', { source: 'lucos_dns' }, 'lucos_dns'],
		['a second system\'s key', 'eolaskey', { source: 'lucos_eolas', type: 'itemCreated' }, 'lucos_eolas'],
	])('records the system for %s', async (_, key, event, system) => {
		expect((await post(key, event)).postedBy).toEqual(system);
		expect(rejections()).toEqual([]);
	});

	it.each([
		['no key', null, { source: 'lucos_dns' }, 1],
		['an unrecognised key', 'wrongkey', { source: 'lucos_dns' }, 1],
		['a key without loganne:write', 'readkey', { source: 'lucos_photos' }, 1],
		['an unscoped key', 'unscopedkey', { source: 'lucos_time' }, 1],
		['a source which is not the key\'s system', 'dnskey', { source: 'lucos_eolas' }, 2],
	])('records null for %s', async (_, key, event, rule) => {
		expect((await post(key, event)).postedBy).toBeNull();
		expect(rejections()).toEqual([expect.stringContaining(`failed rule ${rule} `)]);
	});

	it('replaces a postedBy sent in the event', async () => {
		expect((await post(null, { source: 'lucos_dns', postedBy: 'lucos_eolas' })).postedBy).toBeNull();
		expect((await post('dnskey', { source: 'lucos_dns', postedBy: 'lucos_eolas' })).postedBy).toEqual('lucos_dns');
	});

	it('drops other spellings of postedBy', async () => {
		const event = await post(null, { source: 'lucos_dns', PostedBy: 'lucos_eolas', POSTEDBY: 'lucos_eolas', 'po\u017ftedBy': 'lucos_eolas' });
		expect(Object.keys(event).filter(key => key.toUpperCase() === 'POSTEDBY')).toEqual(['postedBy']);
	});

	it('logs only the escaped, shortened source and type', async () => {
		await post('wrongkey', { source: 'a\nb', type: 'x'.repeat(200), humanReadable: 'secret detail' });
		expect(rejections()).toEqual([`Event would be rejected: source="a\\nb" type="${'x'.repeat(100)}" failed rule 1 (valid key with loganne:write)`]);
	});

	it.each(['/events/', '/EVENTS'])('accepts an unauthenticated event sent to %s', async path => {
		const res = await request(app).post(path).send({ source: 'lucos_dns', type: 'test', humanReadable: 'Test event' });
		expect(res.statusCode).toEqual(202);
	});

	it('loads events saved without postedBy, and keeps it on those saved with it', async () => {
		const base = { source: 'lucos_dns', type: 'test', humanReadable: 'Stored', level: 'routine', date: new Date().toISOString() };
		initEvents([{ ...base }, { ...base, postedBy: 'lucos_dns' }], false);
		expect(getEvents().map(event => event.postedBy)).toEqual([undefined, 'lucos_dns']);
	});
});
