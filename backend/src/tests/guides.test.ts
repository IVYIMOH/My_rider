import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import { Client } from 'pg';

const BASE_DB_URL =
	process.env.TEST_DATABASE_URL ??
	process.env.DATABASE_URL ??
	'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const TEST_DB_NAME = `sipi_guides_test_${process.pid}_${Date.now()}`;

let server: Server;
let baseUrl = '';
let appModule: typeof import('../app');
let dbModule: typeof import('../db');
let jwtModule: typeof import('../lib/jwt');
let passwordModule: typeof import('../lib/password');

function withDatabase(base: string, dbName: string): string {
	const url = new URL(base);
	url.pathname = `/${dbName}`;
	return url.toString();
}

function isLocalUrl(raw: string): boolean {
	const host = new URL(raw).hostname;
	return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function jpegBytes(): Buffer {
	return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(128, 0x11)]);
}

function pdfBytes(): Buffer {
	return Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'ascii');
}

before(async () => {
	const adminClient = new Client({
		connectionString: BASE_DB_URL,
		ssl: isLocalUrl(BASE_DB_URL) ? false : { rejectUnauthorized: false }
	});
	await adminClient.connect();
	await adminClient.query(`CREATE DATABASE ${TEST_DB_NAME}`);
	await adminClient.end();

	const testUrl = withDatabase(BASE_DB_URL, TEST_DB_NAME);
	process.env.DATABASE_URL = testUrl;
	process.env.DATABASE_SSL = 'false';
	process.env.JWT_SECRET = `test-secret-${randomBytes(8).toString('hex')}`;
	process.env.ALLOW_SEED = 'false';
	process.env.PHONE_MOCK = 'true';
	process.env.OTP_REQUESTS_PER_PHONE_HOUR = '1000';
	process.env.OTP_REQUESTS_PER_IP_HOUR = '10000';
	process.env.OTP_VERIFY_PER_PHONE_HOUR = '10000';
	process.env.OTP_COOLDOWN_SECONDS = '0';

	appModule = await import('../app');
	dbModule = await import('../db');
	jwtModule = await import('../lib/jwt');
	passwordModule = await import('../lib/password');
	await dbModule.initDb();

	await new Promise<void>((resolve) => {
		server = appModule.app.listen(0, () => resolve());
	});
	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
	if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
	if (dbModule) await dbModule.pool.end();

	const adminClient = new Client({
		connectionString: BASE_DB_URL,
		ssl: isLocalUrl(BASE_DB_URL) ? false : { rejectUnauthorized: false }
	});
	await adminClient.connect();
	await adminClient.query(`DROP DATABASE IF EXISTS ${TEST_DB_NAME} WITH (FORCE)`);
	await adminClient.end();
});

async function api(
	path: string,
	options: { method?: string; token?: string; body?: unknown; form?: FormData } = {}
): Promise<{ status: number; json: any; headers: Headers }> {
	const headers: Record<string, string> = {};
	if (options.token) headers.Authorization = `Bearer ${options.token}`;

	let body: string | FormData | undefined;
	if (options.form) {
		body = options.form;
	} else if (options.body !== undefined) {
		headers['Content-Type'] = 'application/json';
		body = JSON.stringify(options.body);
	}

	const res = await fetch(`${baseUrl}${path}`, {
		method: options.method ?? 'GET',
		headers,
		body
	});
	const text = await res.text();
	let json: any = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		json = text;
	}
	return { status: res.status, json, headers: res.headers };
}

let userSeq = 0;
async function createUser(
	name: string,
	role: 'tourist' | 'driver' | 'admin' | 'guide' = 'tourist'
): Promise<{ id: number; email: string; phone: string; token: string }> {
	const seq = ++userSeq;
	const email = `guide-test-${seq}-${Date.now()}@sipirider.test`;
	const phone = `+2567${String(10000000 + seq).slice(-8)}`;
	const info = await dbModule.db
		.prepare(
			`INSERT INTO users (name, email, phone, password_hash, role, status, email_verified, phone_verified)
			 VALUES (?, ?, ?, ?, ?, 'active', 1, 1)`
		)
		.run(name, email, phone, passwordModule.hashPassword('test-password'), role);
	const id = Number(info.lastInsertRowid);
	return { id, email, phone, token: jwtModule.signToken({ id, role }) };
}

async function applyAsGuide(
	token: string,
	overrides: Record<string, unknown> = {},
	opts: {
		photos?: Buffer[];
		license?: Buffer | null;
		omitLicense?: boolean;
		phoneCode?: string;
		requestCode?: boolean;
	} = {}
): Promise<{ status: number; json: any }> {
	const phone = overrides.phone as string | undefined;
	if (!phone) throw new Error('applyAsGuide tests must include a phone number.');
	let phoneCode = opts.phoneCode;
	if (phoneCode === undefined && opts.requestCode !== false) {
		const codeResponse = await api('/api/guides/phone-code', {
			method: 'POST',
			token,
			body: { phone }
		});
		assert.equal(codeResponse.status, 200, JSON.stringify(codeResponse.json));
		phoneCode = codeResponse.json.devCode as string;
	}
	const payload = {
		name: 'Test Guide',
		phone,
		phoneCode: phoneCode ?? '',
		bio: 'Experienced local guide who knows the trails, waterfalls and villages around Sipi Falls.',
		country: 'UG',
		region: 'Kapchorwa',
		languages: ['English', 'Swahili'],
		specialties: ['Sipi Falls hikes', 'Village walks'],
		dayRateAmount: 120000,
		dayRateCurrency: 'UGX',
		licenseNumber: 'UG-LIC-001',
		socialLinks: [{ platform: 'instagram', url: 'https://instagram.com/testguide' }],
		consentPublish: true,
		...overrides
	};
	const form = new FormData();
	form.append('payload', JSON.stringify(payload));
	const photos = opts.photos ?? [jpegBytes()];
	for (const [index, photo] of photos.entries()) {
		form.append('photos', new Blob([new Uint8Array(photo)], { type: 'image/jpeg' }), `photo${index}.jpg`);
	}
	if (!opts.omitLicense) {
		const license = opts.license === undefined ? pdfBytes() : opts.license;
		if (license) {
			form.append('license', new Blob([new Uint8Array(license)], { type: 'application/pdf' }), 'license.pdf');
		}
	}
	return api('/api/guides/apply', { method: 'POST', token, form });
}

async function createApprovedGuide(name = 'Approved Guide') {
	const user = await createUser(name, 'tourist');
	const applied = await applyAsGuide(user.token, { name, phone: user.phone });
	assert.equal(applied.status, 201, JSON.stringify(applied.json));
	const guideId = applied.json.guide.id as number;
	const admin = await createUser('Admin', 'admin');
	const approved = await api(`/api/admin/guides/${guideId}`, {
		method: 'PATCH',
		token: admin.token,
		body: { action: 'approve' }
	});
	assert.equal(approved.status, 200, JSON.stringify(approved.json));
	return { user, admin, guideId };
}

function requestBody(overrides: Record<string, unknown> = {}) {
	return {
		startDate: '2099-01-10',
		endDate: '2099-01-12',
		groupSize: 2,
		meetingPoint: 'Sipi Falls main gate',
		meetingLat: 1.3996,
		meetingLng: 34.4495,
		preferredLanguage: 'English',
		notes: 'First time in Uganda.',
		...overrides
	};
}

test('application is private until approved, and license documents are admin/owner only', async () => {
	const applicant = await createUser('Pending Guide', 'tourist');
	const admin = await createUser('Admin', 'admin');
	const stranger = await createUser('Stranger', 'tourist');

	const applied = await applyAsGuide(applicant.token, { name: 'Pending Guide', phone: applicant.phone });
	assert.equal(applied.status, 201, JSON.stringify(applied.json));
	assert.equal(applied.json.guide.status, 'pending');
	assert.equal(applied.json.guide.phone, applicant.phone);
	assert.equal(applied.json.guide.phoneVerified, true);
	const guideId = applied.json.guide.id as number;

	const publicList = await api('/api/guides');
	assert.equal(publicList.status, 200);
	assert.ok(!publicList.json.guides.some((g: any) => g.id === guideId));

	const publicDetail = await api(`/api/guides/${guideId}`);
	assert.equal(publicDetail.status, 404);

	const ownerLicense = await api('/api/guides/me/license', { token: applicant.token });
	assert.equal(ownerLicense.status, 200);
	assert.equal(ownerLicense.headers.get('content-type'), 'application/pdf');
	assert.match(ownerLicense.headers.get('cache-control') ?? '', /no-store/);

	const strangerLicense = await api(`/api/admin/guides/${guideId}/license`, { token: stranger.token });
	assert.equal(strangerLicense.status, 403);
	const strangerModerate = await api(`/api/admin/guides/${guideId}`, {
		method: 'PATCH',
		token: stranger.token,
		body: { action: 'approve' }
	});
	assert.equal(strangerModerate.status, 403);

	const adminQueue = await api('/api/admin/guides?status=pending', { token: admin.token });
	assert.equal(adminQueue.status, 200);
	assert.ok(adminQueue.json.guides.some((g: any) => g.id === guideId));

	const adminLicense = await api(`/api/admin/guides/${guideId}/license`, { token: admin.token });
	assert.equal(adminLicense.status, 200);

	const approved = await api(`/api/admin/guides/${guideId}`, {
		method: 'PATCH',
		token: admin.token,
		body: { action: 'approve' }
	});
	assert.equal(approved.status, 200);
	assert.equal(approved.json.guide.status, 'approved');

	const listed = await api('/api/guides?country=UG&language=English');
	assert.equal(listed.status, 200);
	assert.ok(listed.json.guides.some((g: any) => g.id === guideId));
	const anonymousListedGuide = listed.json.guides.find((g: any) => g.id === guideId);
	assert.equal(anonymousListedGuide.phone, undefined);
	assert.ok(listed.json.filters.languages.includes('English'));
	const french = await api('/api/guides?language=French');
	assert.ok(!french.json.guides.some((g: any) => g.id === guideId));

	const detail = await api(`/api/guides/${guideId}`);
	assert.equal(detail.status, 200);
	assert.equal(detail.json.guide.licenseVerified, true);
	assert.equal(detail.json.guide.phone, undefined);
	assert.equal(detail.json.guide.email, undefined);
	assert.ok(detail.json.guide.photos.length >= 1);

	const signedInList = await api('/api/guides?country=UG&language=English', { token: stranger.token });
	assert.equal(signedInList.json.guides.find((g: any) => g.id === guideId).phone, applicant.phone);
	const signedInDetail = await api(`/api/guides/${guideId}`, { token: stranger.token });
	assert.equal(signedInDetail.json.guide.phone, applicant.phone);

	const photo = await api(`/api/guides/${guideId}/photos/${detail.json.guide.photos[0].id}`);
	assert.equal(photo.status, 200);
	assert.equal(photo.headers.get('content-type'), 'image/jpeg');
});

test('application validates consent, social URLs and image uploads', async () => {
	const applicant = await createUser('Validation Guide', 'tourist');

	const noConsent = await applyAsGuide(applicant.token, { phone: applicant.phone, consentPublish: false });
	assert.equal(noConsent.status, 400);

	const insecureLink = await applyAsGuide(applicant.token, {
		phone: applicant.phone,
		socialLinks: [{ platform: 'instagram', url: 'http://instagram.com/testguide' }]
	});
	assert.equal(insecureLink.status, 400);

	const wrongDomain = await applyAsGuide(applicant.token, {
		phone: applicant.phone,
		socialLinks: [{ platform: 'facebook', url: 'https://instagram.com/testguide' }]
	});
	assert.equal(wrongDomain.status, 400);

	const lookalike = await applyAsGuide(applicant.token, {
		phone: applicant.phone,
		socialLinks: [{ platform: 'instagram', url: 'https://instagram.evil.example/testguide' }]
	});
	assert.equal(lookalike.status, 400);

	const missingCode = await applyAsGuide(
		applicant.token,
		{ phone: applicant.phone },
		{ phoneCode: '123456', requestCode: false }
	);
	assert.equal(missingCode.status, 400);

	const codeResponse = await api('/api/guides/phone-code', {
		method: 'POST',
		token: applicant.token,
		body: { phone: applicant.phone }
	});
	assert.equal(codeResponse.status, 200, JSON.stringify(codeResponse.json));
	const wrongCode = String((Number(codeResponse.json.devCode) + 1) % 1_000_000).padStart(6, '0');
	const invalidCode = await applyAsGuide(
		applicant.token,
		{ phone: applicant.phone },
		{ phoneCode: wrongCode, requestCode: false }
	);
	assert.equal(invalidCode.status, 400);
	assert.equal(invalidCode.json.error.code, 'OTP_INVALID');

	const badPhoto = await applyAsGuide(
		applicant.token,
		{ phone: applicant.phone },
		{ photos: [Buffer.from('not an image')] }
	);
	assert.equal(badPhoto.status, 400);
	assert.equal(badPhoto.json.error.code, 'INVALID_PHOTO_TYPE');

	const missingLicense = await applyAsGuide(applicant.token, { phone: applicant.phone }, { omitLicense: true });
	assert.equal(missingLicense.status, 400);
	assert.equal(missingLicense.json.error.code, 'LICENSE_REQUIRED');

	const oversizedPhoto = Buffer.concat([
		Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
		Buffer.alloc(2 * 1024 * 1024 + 16, 0x22)
	]);
	const tooLarge = await applyAsGuide(
		applicant.token,
		{ phone: applicant.phone },
		{ photos: [oversizedPhoto] }
	);
	assert.equal(tooLarge.status, 400);
	assert.equal(tooLarge.json.error.code, 'PHOTO_TOO_LARGE');
});

test('request lifecycle enforces ownership, status transitions and phone privacy', async () => {
	const guideA = await createApprovedGuide('Guide A');
	const guideB = await createApprovedGuide('Guide B');
	const touristA = await createUser('Tourist A', 'tourist');
	const touristB = await createUser('Tourist B', 'tourist');

	const created = await api(`/api/guides/${guideA.guideId}/requests`, {
		method: 'POST',
		token: touristA.token,
		body: requestBody()
	});
	assert.equal(created.status, 201, JSON.stringify(created.json));
	assert.equal(created.json.request.status, 'pending');
	assert.equal(created.json.request.guidePhone, guideA.user.phone);
	assert.equal(created.json.request.events.length, 1);
	assert.equal(created.json.request.events[0].toStatus, 'pending');
	const requestId = created.json.request.id as number;

	const touristListPending = await api('/api/guides/requests', { token: touristA.token });
	const pendingItem = touristListPending.json.requests.find((r: any) => r.id === requestId);
	assert.equal(pendingItem.guidePhone, guideA.user.phone);

	const guideListPending = await api('/api/guides/me/requests', { token: guideA.user.token });
	const guidePendingItem = guideListPending.json.requests.find((r: any) => r.id === requestId);
	assert.equal(guidePendingItem.touristPhone, null);

	const otherTouristCancel = await api(`/api/guides/requests/${requestId}/cancel`, {
		method: 'POST',
		token: touristB.token
	});
	assert.equal(otherTouristCancel.status, 403);

	const otherGuideAccept = await api(`/api/guides/me/requests/${requestId}/accept`, {
		method: 'POST',
		token: guideB.user.token
	});
	assert.equal(otherGuideAccept.status, 403);

	const completeBeforeAccept = await api(`/api/guides/me/requests/${requestId}/complete`, {
		method: 'POST',
		token: guideA.user.token
	});
	assert.equal(completeBeforeAccept.status, 400);

	const accepted = await api(`/api/guides/me/requests/${requestId}/accept`, {
		method: 'POST',
		token: guideA.user.token
	});
	assert.equal(accepted.status, 200);
	assert.equal(accepted.json.request.status, 'accepted');
	assert.ok(accepted.json.request.touristPhone);
	assert.ok(accepted.json.request.events.some((event: any) => event.toStatus === 'accepted'));

	const touristListAccepted = await api('/api/guides/requests', { token: touristA.token });
	const acceptedItem = touristListAccepted.json.requests.find((r: any) => r.id === requestId);
	assert.equal(acceptedItem.guidePhone, guideA.user.phone);

	const acceptAgain = await api(`/api/guides/me/requests/${requestId}/accept`, {
		method: 'POST',
		token: guideA.user.token
	});
	assert.equal(acceptAgain.status, 400);

	const declineAfterAccept = await api(`/api/guides/me/requests/${requestId}/decline`, {
		method: 'POST',
		token: guideA.user.token,
		body: { reason: 'Too late' }
	});
	assert.equal(declineAfterAccept.status, 400);

	const completed = await api(`/api/guides/me/requests/${requestId}/complete`, {
		method: 'POST',
		token: guideA.user.token
	});
	assert.equal(completed.status, 200);
	assert.equal(completed.json.request.status, 'completed');
	assert.ok(completed.json.request.events.some((event: any) => event.toStatus === 'completed'));

	const cancelCompleted = await api(`/api/guides/requests/${requestId}/cancel`, {
		method: 'POST',
		token: touristA.token
	});
	assert.equal(cancelCompleted.status, 400);

	const second = await api(`/api/guides/${guideA.guideId}/requests`, {
		method: 'POST',
		token: touristA.token,
		body: requestBody({ startDate: '2099-02-01', endDate: '2099-02-02' })
	});
	const cancelled = await api(`/api/guides/requests/${second.json.request.id}/cancel`, {
		method: 'POST',
		token: touristA.token
	});
	assert.equal(cancelled.status, 200);
	assert.equal(cancelled.json.request.status, 'cancelled');
	assert.ok(cancelled.json.request.events.some((event: any) => event.toStatus === 'cancelled'));
});

test('overlapping accepted requests are blocked and status history is available to admins', async () => {
	const guide = await createApprovedGuide('Overlap Guide');
	const touristA = await createUser('Overlap Tourist A', 'tourist');
	const touristB = await createUser('Overlap Tourist B', 'tourist');

	const first = await api(`/api/guides/${guide.guideId}/requests`, {
		method: 'POST',
		token: touristA.token,
		body: requestBody({ startDate: '2099-01-10', endDate: '2099-01-12' })
	});
	const overlapping = await api(`/api/guides/${guide.guideId}/requests`, {
		method: 'POST',
		token: touristB.token,
		body: requestBody({ startDate: '2099-01-12', endDate: '2099-01-14' })
	});
	const separate = await api(`/api/guides/${guide.guideId}/requests`, {
		method: 'POST',
		token: touristB.token,
		body: requestBody({ startDate: '2099-01-20', endDate: '2099-01-22' })
	});
	assert.equal(first.status, 201, JSON.stringify(first.json));
	assert.equal(overlapping.status, 201, JSON.stringify(overlapping.json));
	assert.equal(separate.status, 201, JSON.stringify(separate.json));

	const acceptFirst = await api(`/api/guides/me/requests/${first.json.request.id}/accept`, {
		method: 'POST',
		token: guide.user.token
	});
	assert.equal(acceptFirst.status, 200, JSON.stringify(acceptFirst.json));

	const conflict = await api(`/api/guides/me/requests/${overlapping.json.request.id}/accept`, {
		method: 'POST',
		token: guide.user.token
	});
	assert.equal(conflict.status, 409);
	assert.equal(conflict.json.error.code, 'DATE_CONFLICT');

	const acceptSeparate = await api(`/api/guides/me/requests/${separate.json.request.id}/accept`, {
		method: 'POST',
		token: guide.user.token
	});
	assert.equal(acceptSeparate.status, 200, JSON.stringify(acceptSeparate.json));

	const toDecline = await api(`/api/guides/${guide.guideId}/requests`, {
		method: 'POST',
		token: touristA.token,
		body: requestBody({ startDate: '2099-02-01', endDate: '2099-02-02' })
	});
	const declined = await api(`/api/guides/me/requests/${toDecline.json.request.id}/decline`, {
		method: 'POST',
		token: guide.user.token,
		body: { reason: 'Already booked on those dates.' }
	});
	assert.equal(declined.status, 200);
	assert.equal(declined.json.request.status, 'declined');
	const declineEvent = declined.json.request.events.find((event: any) => event.toStatus === 'declined');
	assert.equal(declineEvent.note, 'Already booked on those dates.');
	assert.equal(declineEvent.actorRole, 'guide');

	const adminRequests = await api('/api/admin/guide-requests', { token: guide.admin.token });
	assert.equal(adminRequests.status, 200);
	const adminFirst = adminRequests.json.requests.find((request: any) => request.id === first.json.request.id);
	assert.deepEqual(
		adminFirst.events.map((event: any) => event.toStatus),
		['pending', 'accepted']
	);
	const adminDeclined = adminRequests.json.requests.find(
		(request: any) => request.id === toDecline.json.request.id
	);
	assert.deepEqual(
		adminDeclined.events.map((event: any) => event.toStatus),
		['pending', 'declined']
	);
});

test('approved guide changes stay hidden until moderation and rejection restores the live version', async () => {
	const guide = await createApprovedGuide('Review Guide');
	const tourist = await createUser('Review Tourist', 'tourist');

	const bioEdit = await api('/api/guides/me', {
		method: 'PATCH',
		token: guide.user.token,
		body: { bio: 'Updated bio that is definitely long enough to pass validation rules.' }
	});
	assert.equal(bioEdit.status, 200);
	assert.equal(bioEdit.json.guide.status, 'approved');
	assert.equal(bioEdit.json.guide.pendingReview, false);

	const socialEdit = await api('/api/guides/me/social-links', {
		method: 'PUT',
		token: guide.user.token,
		body: { links: [{ platform: 'youtube', url: 'https://youtube.com/@testguide' }] }
	});
	assert.equal(socialEdit.status, 200);
	assert.equal(socialEdit.json.guide.status, 'approved');
	assert.equal(socialEdit.json.guide.pendingReview, true);

	const beforeSocialApproval = await api(`/api/guides/${guide.guideId}`, { token: tourist.token });
	assert.equal(beforeSocialApproval.status, 200);
	assert.deepEqual(
		beforeSocialApproval.json.guide.socials.map((social: any) => social.platform),
		['instagram']
	);
	assert.equal(beforeSocialApproval.json.guide.phone, guide.user.phone);

	const approveSocial = await api(`/api/admin/guides/${guide.guideId}`, {
		method: 'PATCH',
		token: guide.admin.token,
		body: { action: 'approve' }
	});
	assert.equal(approveSocial.status, 200, JSON.stringify(approveSocial.json));
	const afterSocialApproval = await api(`/api/guides/${guide.guideId}`, { token: tourist.token });
	assert.deepEqual(
		afterSocialApproval.json.guide.socials.map((social: any) => social.platform),
		['youtube']
	);

	const form = new FormData();
	form.append('photo', new Blob([new Uint8Array(jpegBytes())], { type: 'image/jpeg' }), 'extra.jpg');
	const photoEdit = await api('/api/guides/me/photos', { method: 'POST', token: guide.user.token, form });
	assert.equal(photoEdit.status, 201);
	assert.equal(photoEdit.json.guide.status, 'approved');
	assert.equal(photoEdit.json.guide.pendingReview, true);
	assert.equal(photoEdit.json.guide.photos.filter((photo: any) => photo.status === 'pending').length, 1);

	const beforePhotoApproval = await api(`/api/guides/${guide.guideId}`);
	assert.equal(beforePhotoApproval.json.guide.photos.length, 1);

	const rejectPhoto = await api(`/api/admin/guides/${guide.guideId}`, {
		method: 'PATCH',
		token: guide.admin.token,
		body: { action: 'reject', reason: 'The new photo is not clear enough.' }
	});
	assert.equal(rejectPhoto.status, 200, JSON.stringify(rejectPhoto.json));
	assert.equal(rejectPhoto.json.guide.status, 'approved');
	assert.equal(rejectPhoto.json.guide.changeRejectionReason, 'The new photo is not clear enough.');
	const afterPhotoReject = await api('/api/guides/me', { token: guide.user.token });
	assert.equal(afterPhotoReject.json.guide.pendingReview, false);
	assert.equal(afterPhotoReject.json.guide.photos.length, 1);

	const approvedPhoto = await api('/api/guides/me/photos', { method: 'POST', token: guide.user.token, form });
	assert.equal(approvedPhoto.status, 201);
	await api(`/api/admin/guides/${guide.guideId}`, {
		method: 'PATCH',
		token: guide.admin.token,
		body: { action: 'approve' }
	});
	const withTwoPhotos = await api(`/api/guides/${guide.guideId}`);
	assert.equal(withTwoPhotos.json.guide.photos.length, 2);
	const photoToRemove = withTwoPhotos.json.guide.photos[1].id as number;
	const pendingRemoval = await api(`/api/guides/me/photos/${photoToRemove}`, {
		method: 'DELETE',
		token: guide.user.token
	});
	assert.equal(pendingRemoval.status, 200);
	assert.ok(
		pendingRemoval.json.guide.photos.some(
			(photo: any) => photo.id === photoToRemove && photo.status === 'pending_delete'
		)
	);
	assert.equal((await api(`/api/guides/${guide.guideId}`)).json.guide.photos.length, 2);
	await api(`/api/admin/guides/${guide.guideId}`, {
		method: 'PATCH',
		token: guide.admin.token,
		body: { action: 'reject', reason: 'Keep both photos for now.' }
	});
	const restoredPhoto = await api('/api/guides/me', { token: guide.user.token });
	assert.ok(restoredPhoto.json.guide.photos.some((photo: any) => photo.id === photoToRemove && photo.status === 'approved'));
	assert.equal((await api(`/api/guides/${guide.guideId}`)).json.guide.photos.length, 2);

	const licenseEdit = await api('/api/guides/me', {
		method: 'PATCH',
		token: guide.user.token,
		body: { licenseNumber: 'UG-LIC-999' }
	});
	assert.equal(licenseEdit.status, 200);
	assert.equal(licenseEdit.json.guide.status, 'approved');
	assert.equal(licenseEdit.json.guide.pendingReview, true);
	const adminWithPendingLicenseNumber = await api('/api/admin/guides', { token: guide.admin.token });
	const adminPendingGuide = adminWithPendingLicenseNumber.json.guides.find((g: any) => g.id === guide.guideId);
	assert.equal(adminPendingGuide.licenseNumber, 'UG-LIC-999');
	assert.equal(adminPendingGuide.approvedLicenseNumber, 'UG-LIC-001');
	await api(`/api/admin/guides/${guide.guideId}`, {
		method: 'PATCH',
		token: guide.admin.token,
		body: { action: 'reject', reason: 'License number could not be confirmed.' }
	});
	const afterLicenseReject = await api('/api/guides/me', { token: guide.user.token });
	assert.equal(afterLicenseReject.json.guide.licenseNumber, 'UG-LIC-001');
	assert.equal(afterLicenseReject.json.guide.changeRejectionReason, 'License number could not be confirmed.');

	const nextPhone = '+256789000001';
	const phoneCodeResponse = await api('/api/guides/phone-code', {
		method: 'POST',
		token: guide.user.token,
		body: { phone: nextPhone }
	});
	assert.equal(phoneCodeResponse.status, 200, JSON.stringify(phoneCodeResponse.json));
	const phoneEdit = await api('/api/guides/me', {
		method: 'PATCH',
		token: guide.user.token,
		body: { phone: nextPhone, phoneCode: phoneCodeResponse.json.devCode }
	});
	assert.equal(phoneEdit.status, 200, JSON.stringify(phoneEdit.json));
	assert.equal(phoneEdit.json.guide.status, 'approved');
	assert.equal(phoneEdit.json.guide.pendingReview, true);
	assert.equal(phoneEdit.json.guide.phone, nextPhone);
	assert.equal(phoneEdit.json.guide.approvedPhone, guide.user.phone);

	const beforePhoneApproval = await api(`/api/guides/${guide.guideId}`, { token: tourist.token });
	assert.equal(beforePhoneApproval.json.guide.phone, guide.user.phone);
	const rejectPhone = await api(`/api/admin/guides/${guide.guideId}`, {
		method: 'PATCH',
		token: guide.admin.token,
		body: { action: 'reject', reason: 'We could not verify that number.' }
	});
	assert.equal(rejectPhone.status, 200, JSON.stringify(rejectPhone.json));
	const afterPhoneReject = await api('/api/guides/me', { token: guide.user.token });
	assert.equal(afterPhoneReject.json.guide.phone, guide.user.phone);
	assert.equal(afterPhoneReject.json.guide.pendingReview, false);
	assert.equal((await api(`/api/guides/${guide.guideId}`, { token: tourist.token })).json.guide.phone, guide.user.phone);

	const secondPhoneCode = await api('/api/guides/phone-code', {
		method: 'POST',
		token: guide.user.token,
		body: { phone: nextPhone }
	});
	await api('/api/guides/me', {
		method: 'PATCH',
		token: guide.user.token,
		body: { phone: nextPhone, phoneCode: secondPhoneCode.json.devCode }
	});
	await api(`/api/admin/guides/${guide.guideId}`, {
		method: 'PATCH',
		token: guide.admin.token,
		body: { action: 'approve' }
	});
	assert.equal((await api(`/api/guides/${guide.guideId}`, { token: tourist.token })).json.guide.phone, nextPhone);
	assert.equal((await api(`/api/guides/${guide.guideId}`)).json.guide.phone, undefined);

	const newLicense = Buffer.from('%PDF-1.4\nnew pending license\n%%EOF\n', 'ascii');
	const licenseForm = new FormData();
	licenseForm.append('license', new Blob([new Uint8Array(newLicense)], { type: 'application/pdf' }), 'license.pdf');
	const licenseUpload = await api('/api/guides/me/license', {
		method: 'PUT',
		token: guide.user.token,
		form: licenseForm
	});
	assert.equal(licenseUpload.status, 200);
	assert.equal(licenseUpload.json.guide.license.pending, true);
	const adminPendingLicense = await api(`/api/admin/guides/${guide.guideId}/license`, {
		token: guide.admin.token
	});
	assert.equal(adminPendingLicense.status, 200);
	assert.match(String(adminPendingLicense.json), /new pending license/);
});

test('admin moderation requires reasons and suspends access', async () => {
	const applicant = await createUser('Moderated Guide', 'tourist');
	const tourist = await createUser('Moderation Tourist', 'tourist');
	const admin = await createUser('Moderation Admin', 'admin');
	const applied = await applyAsGuide(applicant.token, {
		name: 'Moderated Guide',
		phone: applicant.phone
	});
	assert.equal(applied.status, 201, JSON.stringify(applied.json));
	const guideId = applied.json.guide.id as number;

	const noReason = await api(`/api/admin/guides/${guideId}`, {
		method: 'PATCH',
		token: admin.token,
		body: { action: 'reject' }
	});
	assert.equal(noReason.status, 400);
	assert.equal(noReason.json.error.code, 'REASON_REQUIRED');

	const rejected = await api(`/api/admin/guides/${guideId}`, {
		method: 'PATCH',
		token: admin.token,
		body: { action: 'reject', reason: 'License document is unreadable.' }
	});
	assert.equal(rejected.status, 200);
	assert.equal(rejected.json.guide.status, 'rejected');
	assert.equal(rejected.json.guide.rejectionReason, 'License document is unreadable.');
	assert.equal((await api(`/api/guides/${guideId}`)).status, 404);

	const rejectedMe = await api('/api/guides/me', { token: applicant.token });
	assert.equal(rejectedMe.json.guide.rejectionReason, 'License document is unreadable.');

	const cannotRequest = await api(`/api/guides/${guideId}/requests`, {
		method: 'POST',
		token: tourist.token,
		body: requestBody()
	});
	assert.equal(cannotRequest.status, 404);

	const resubmitted = await api('/api/guides/me/resubmit', {
		method: 'POST',
		token: applicant.token
	});
	assert.equal(resubmitted.status, 200, JSON.stringify(resubmitted.json));
	assert.equal(resubmitted.json.guide.status, 'pending');

	const approved = await api(`/api/admin/guides/${guideId}`, {
		method: 'PATCH',
		token: admin.token,
		body: { action: 'approve' }
	});
	assert.equal(approved.status, 200);
	assert.equal((await api(`/api/guides/${guideId}`)).status, 200);
	const suspended = await api(`/api/admin/guides/${guideId}`, {
		method: 'PATCH',
		token: admin.token,
		body: { action: 'suspend' }
	});
	assert.equal(suspended.status, 200);
	assert.equal(suspended.json.guide.status, 'suspended');
	assert.equal((await api(`/api/guides/${guideId}`)).status, 404);

	const suspendedEdit = await api('/api/guides/me', {
		method: 'PATCH',
		token: applicant.token,
		body: { bio: 'Trying to edit while suspended should not work at all.' }
	});
	assert.equal(suspendedEdit.status, 403);
	assert.equal(suspendedEdit.json.error.code, 'GUIDE_SUSPENDED');

	const adminRequests = await api('/api/admin/guide-requests', { token: admin.token });
	assert.equal(adminRequests.status, 200);
	assert.ok(Array.isArray(adminRequests.json.requests));
});

test('guide availability blocks new requests and guide routes are role-gated', async () => {
	const guide = await createApprovedGuide('Availability Guide');
	const tourist = await createUser('Availability Tourist', 'tourist');

	const touristOnGuideRoute = await api('/api/guides/me', { token: tourist.token });
	assert.equal(touristOnGuideRoute.status, 403);

	const unavailable = await api('/api/guides/me', {
		method: 'PATCH',
		token: guide.user.token,
		body: { available: false }
	});
	assert.equal(unavailable.status, 200);
	assert.equal(unavailable.json.guide.available, false);

	const blocked = await api(`/api/guides/${guide.guideId}/requests`, {
		method: 'POST',
		token: tourist.token,
		body: requestBody()
	});
	assert.equal(blocked.status, 400);
	assert.equal(blocked.json.error.code, 'GUIDE_UNAVAILABLE');

	await api('/api/guides/me', {
		method: 'PATCH',
		token: guide.user.token,
		body: { available: true }
	});
	const allowed = await api(`/api/guides/${guide.guideId}/requests`, {
		method: 'POST',
		token: tourist.token,
		body: requestBody()
	});
	assert.equal(allowed.status, 201);
});

test('guide request creation is rate-limited per tourist', async () => {
	const guide = await createApprovedGuide('Rate Limit Guide');
	const tourist = await createUser('Rate Limit Tourist', 'tourist');

	let lastStatus = 0;
	for (let i = 0; i < 11; i += 1) {
		const res = await api(`/api/guides/${guide.guideId}/requests`, {
			method: 'POST',
			token: tourist.token,
			body: requestBody({ startDate: '2099-03-01', endDate: '2099-03-02' })
		});
		lastStatus = res.status;
		if (i < 10) assert.equal(res.status, 201, JSON.stringify(res.json));
	}
	assert.equal(lastStatus, 429);
});
