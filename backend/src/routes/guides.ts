import { Router } from 'express';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import multer from 'multer';
import { z } from 'zod';
import { db, pool } from '../db';
import { err } from '../errors';
import { optionalAuth, requireAuth, requireRole } from '../middleware/auth';
import { rateLimit } from '../lib/rateLimit';
import { config } from '../config';
import { canVerify, normalizePhone } from '../lib/phone';
import { assertOtpSendAllowed, assertOtpVerifyAllowed, issueOtp, verifyOtp } from '../lib/otp';
import { sendSms } from '../lib/sms';
import { verifyMtn } from '../lib/mtn';
import { verifySafaricom } from '../lib/daraja';
import {
	MAX_LICENSE_BYTES,
	MAX_PHOTO_BYTES,
	MAX_PHOTOS_PER_GUIDE,
	SOCIAL_PLATFORMS,
	isAllowedSocialUrl,
	sniffImageMime,
	sniffLicenseMime
} from '../lib/images';
import type { GuideCountry, GuideCurrency, GuideRequestStatus, GuideStatus, SocialPlatform } from '../types';

export const guidesRouter = Router();

const upload = multer({
	storage: multer.memoryStorage(),
	limits: {
		fileSize: MAX_LICENSE_BYTES,
		files: MAX_PHOTOS_PER_GUIDE + 1,
		fields: 20,
		fieldSize: 1024 * 1024
	}
});

const applyUpload = upload.fields([
	{ name: 'photos', maxCount: MAX_PHOTOS_PER_GUIDE },
	{ name: 'license', maxCount: 1 }
]);

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });
const photoParamSchema = z.object({
	id: z.coerce.number().int().positive().optional(),
	photoId: z.coerce.number().int().positive()
});

const socialLinkSchema = z.object({
	platform: z.enum(SOCIAL_PLATFORMS),
	url: z.string().min(8).max(300)
});

const socialLinksSchema = z
	.array(socialLinkSchema)
	.max(SOCIAL_PLATFORMS.length)
	.superRefine((links, ctx) => {
		const seen = new Set<string>();
		links.forEach((link, index) => {
			if (seen.has(link.platform)) {
				ctx.addIssue({
					code: 'custom',
					message: `Only one ${link.platform} link is allowed.`,
					path: [index, 'platform']
				});
			}
			seen.add(link.platform);
			if (!isAllowedSocialUrl(link.platform, link.url)) {
				ctx.addIssue({
					code: 'custom',
					message: `Enter an https link on ${link.platform}'s domain.`,
					path: [index, 'url']
				});
			}
		});
	});

const textListSchema = (maxItems: number, maxLength: number) =>
	z.array(z.string().trim().min(2).max(maxLength)).min(1).max(maxItems);

const applySchema = z.object({
	name: z.string().trim().min(2).max(80),
	phone: z.string().min(8).max(20),
	phoneCode: z.string().regex(/^[0-9]{6}$/, 'Enter the 6-digit code.'),
	bio: z.string().trim().min(20).max(2000),
	country: z.enum(['UG', 'KE']),
	region: z.string().trim().min(2).max(100),
	languages: textListSchema(8, 40),
	specialties: textListSchema(8, 60),
	dayRateAmount: z.number().int().positive().max(10_000_000),
	dayRateCurrency: z.enum(['UGX', 'KES']),
	licenseNumber: z.string().trim().min(3).max(60),
	socialLinks: socialLinksSchema.default([]),
	consentPublish: z.literal(true)
});

const patchSchema = z
	.object({
		name: z.string().trim().min(2).max(80).optional(),
		phone: z.string().min(8).max(20).optional(),
		phoneCode: z.string().regex(/^[0-9]{6}$/, 'Enter the 6-digit code.').optional(),
		bio: z.string().trim().min(20).max(2000).optional(),
		country: z.enum(['UG', 'KE']).optional(),
		region: z.string().trim().min(2).max(100).optional(),
		languages: textListSchema(8, 40).optional(),
		specialties: textListSchema(8, 60).optional(),
		dayRateAmount: z.number().int().positive().max(10_000_000).optional(),
		dayRateCurrency: z.enum(['UGX', 'KES']).optional(),
		licenseNumber: z.string().trim().min(3).max(60).optional(),
		available: z.boolean().optional()
	})
	.superRefine((body, ctx) => {
		if (body.phone !== undefined && body.phoneCode === undefined) {
			ctx.addIssue({
				code: 'custom',
				message: 'Verify your new phone number with the code we sent.',
				path: ['phoneCode']
			});
		}
		if (body.phone === undefined && body.phoneCode !== undefined) {
			ctx.addIssue({ code: 'custom', message: 'Enter the phone number being verified.', path: ['phone'] });
		}
	});

const socialLinksBodySchema = z.object({ links: socialLinksSchema });

const phoneCodeRequestSchema = z.object({ phone: z.string().min(8).max(20) });

const createRequestSchema = z.object({
	startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.'),
	endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.'),
	groupSize: z.number().int().min(1).max(20),
	meetingPoint: z.string().trim().min(2).max(200),
	meetingLat: z.number().min(-90).max(90).optional(),
	meetingLng: z.number().min(-180).max(180).optional(),
	preferredLanguage: z.string().trim().min(2).max(40),
	notes: z.string().trim().max(1000).optional()
});

const declineSchema = z.object({ reason: z.string().trim().min(2).max(500).optional() });

const listQuerySchema = z.object({
	country: z.enum(['UG', 'KE']).optional(),
	region: z.string().trim().min(1).max(100).optional(),
	language: z.string().trim().min(1).max(40).optional()
});

interface GuideRow {
	id: number;
	user_id: number;
	phone: string | null;
	phone_verified: number;
	approved_phone: string | null;
	bio: string;
	country: GuideCountry;
	region: string;
	languages: string[];
	specialties: string[];
	day_rate_amount: number;
	day_rate_currency: GuideCurrency;
	license_number: string;
	approved_license_number: string | null;
	license_mime: string | null;
	license_size: number | null;
	has_license: boolean;
	has_pending_license: boolean;
	pending_license_mime: string | null;
	pending_license_size: number | null;
	consent_publish: number;
	status: GuideStatus;
	rejection_reason: string | null;
	pending_review: number;
	change_rejection_reason: string | null;
	available: number;
	created_at: string;
	updated_at: string;
}

const GUIDE_COLUMNS = `
	gp.id, gp.user_id, gp.phone, gp.phone_verified, gp.approved_phone,
	gp.bio, gp.country, gp.region, gp.languages, gp.specialties,
	gp.day_rate_amount, gp.day_rate_currency, gp.license_number, gp.approved_license_number,
	gp.license_mime, gp.license_size, (gp.license_doc IS NOT NULL) AS has_license,
	(gp.pending_license_doc IS NOT NULL) AS has_pending_license,
	gp.pending_license_mime, gp.pending_license_size, gp.consent_publish,
	gp.status, gp.rejection_reason, gp.pending_review, gp.change_rejection_reason,
	gp.available, gp.created_at, gp.updated_at
`;

async function getGuideByUserId(userId: number): Promise<GuideRow | undefined> {
	return (await db
		.prepare(`SELECT ${GUIDE_COLUMNS} FROM guide_profiles gp WHERE gp.user_id = ?`)
		.get(userId)) as GuideRow | undefined;
}

async function getGuideById(id: number): Promise<GuideRow | undefined> {
	return (await db
		.prepare(`SELECT ${GUIDE_COLUMNS} FROM guide_profiles gp WHERE gp.id = ?`)
		.get(id)) as GuideRow | undefined;
}

function parsePayload(raw: unknown): unknown {
	if (typeof raw !== 'string') throw err.badRequest('Missing application details.', 'VALIDATION_ERROR');
	try {
		return JSON.parse(raw);
	} catch {
		throw err.badRequest('Invalid application details.', 'VALIDATION_ERROR');
	}
}

function validatePhoto(file: Express.Multer.File) {
	if (file.size > MAX_PHOTO_BYTES) {
		throw err.badRequest('Each photo must be 2 MB or smaller.', 'PHOTO_TOO_LARGE');
	}
	const mime = sniffImageMime(file.buffer);
	if (!mime) throw err.badRequest('Photos must be JPEG, PNG or WebP images.', 'INVALID_PHOTO_TYPE');
	return { buffer: file.buffer, mime, size: file.size };
}

function validateLicense(file: Express.Multer.File) {
	if (file.size > MAX_LICENSE_BYTES) {
		throw err.badRequest('License document must be 5 MB or smaller.', 'LICENSE_TOO_LARGE');
	}
	const mime = sniffLicenseMime(file.buffer);
	if (!mime) {
		throw err.badRequest('License document must be a PDF, JPEG, PNG or WebP file.', 'INVALID_LICENSE_TYPE');
	}
	return { buffer: file.buffer, mime, size: file.size };
}

function assertCurrencyMatchesCountry(country: GuideCountry, currency: GuideCurrency): void {
	if ((country === 'UG' && currency !== 'UGX') || (country === 'KE' && currency !== 'KES')) {
		throw err.badRequest(
			'Day rate currency must match the guide country (UGX for Uganda, KES for Kenya).',
			'CURRENCY_MISMATCH'
		);
	}
}

async function loadGuideMe(userId: number) {
	const row = await getGuideByUserId(userId);
	if (!row) return null;
	const user = (await db.prepare('SELECT name FROM users WHERE id = ?').get(userId)) as { name: string };
	const photos = (await db
		.prepare(
			'SELECT id, mime, size_bytes, position, status FROM guide_photos WHERE guide_id = ? ORDER BY position, id'
		)
		.all(row.id)) as Array<{
		id: number;
		mime: string;
		size_bytes: number;
		position: number;
		status: 'pending' | 'approved' | 'pending_delete';
	}>;
	const socials = (await db
		.prepare('SELECT platform, url, status FROM guide_social_links WHERE guide_id = ? ORDER BY platform')
		.all(row.id)) as Array<{
		platform: SocialPlatform;
		url: string;
		status: 'pending' | 'approved' | 'pending_delete';
	}>;

	const draftByPlatform = new Map<SocialPlatform, { platform: SocialPlatform; url: string }>();
	for (const social of socials) {
		if (social.status === 'pending') {
			draftByPlatform.set(social.platform, { platform: social.platform, url: social.url });
		} else if (social.status === 'approved' && !draftByPlatform.has(social.platform)) {
			draftByPlatform.set(social.platform, { platform: social.platform, url: social.url });
		}
	}
	const approvedByPlatform = new Map<SocialPlatform, { platform: SocialPlatform; url: string }>();
	for (const social of socials) {
		if (social.status === 'approved') {
			approvedByPlatform.set(social.platform, { platform: social.platform, url: social.url });
		} else if (social.status === 'pending_delete' && !approvedByPlatform.has(social.platform)) {
			approvedByPlatform.set(social.platform, { platform: social.platform, url: social.url });
		}
	}

	const license = row.has_pending_license
		? {
				mime: row.pending_license_mime,
				sizeBytes: row.pending_license_size,
				url: '/api/guides/me/license',
				pending: true
			}
		: row.has_license
			? {
					mime: row.license_mime,
					sizeBytes: row.license_size,
					url: '/api/guides/me/license',
					pending: false
				}
			: null;

	return {
		id: row.id,
		name: user.name,
		phone: row.phone,
		approvedPhone: row.approved_phone,
		phoneVerified: row.phone_verified === 1,
		bio: row.bio,
		country: row.country,
		region: row.region,
		languages: row.languages,
		specialties: row.specialties,
		dayRate: { amount: row.day_rate_amount, currency: row.day_rate_currency },
		licenseNumber: row.license_number,
		approvedLicenseNumber: row.approved_license_number,
		license,
		consentPublish: row.consent_publish === 1,
		status: row.status,
		rejectionReason: row.rejection_reason,
		pendingReview: row.pending_review === 1,
		changeRejectionReason: row.change_rejection_reason,
		available: row.available === 1,
		photos: photos.map((p) => ({
			id: p.id,
			url: `/api/guides/me/photos/${p.id}`,
			mime: p.mime,
			sizeBytes: p.size_bytes,
			position: p.position,
			status: p.status
		})),
		socials: [...draftByPlatform.values()],
		approvedSocials: [...approvedByPlatform.values()],
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

const PENDING_REVIEW_SQL = `
	UPDATE guide_profiles gp
	SET pending_review = CASE
		WHEN gp.status <> 'approved' THEN 0
		WHEN gp.phone IS DISTINCT FROM gp.approved_phone
		  OR gp.license_number IS DISTINCT FROM gp.approved_license_number
		  OR gp.pending_license_doc IS NOT NULL
		  OR EXISTS (
		    SELECT 1 FROM guide_photos p
		    WHERE p.guide_id = gp.id AND p.status IN ('pending','pending_delete')
		  )
		  OR EXISTS (
		    SELECT 1 FROM guide_social_links s
		    WHERE s.guide_id = gp.id AND s.status IN ('pending','pending_delete')
		  )
		THEN 1 ELSE 0 END,
		updated_at = now()
	WHERE gp.id = $1
`;

async function refreshPendingReview(guideId: number): Promise<void> {
	await pool.query(PENDING_REVIEW_SQL, [guideId]);
}

function assertOtpVerified(result: Awaited<ReturnType<typeof verifyOtp>>, userId: number): void {
	if (!result.ok) {
		switch (result.reason) {
			case 'NO_CODE':
				throw err.badRequest('Request a new code to continue.', 'OTP_NOT_FOUND');
			case 'EXPIRED':
				throw err.badRequest('That code has expired. Request a new one.', 'OTP_EXPIRED');
			case 'TOO_MANY_ATTEMPTS':
				throw err.rateLimited('Too many incorrect attempts. Request a new code.');
			default:
				throw err.badRequest(
					`Incorrect code. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? '' : 's'} left.`,
					'OTP_INVALID'
				);
		}
	}
	if (result.role !== 'guide' || result.userId !== userId) {
		throw err.badRequest('Request a new code to continue.', 'OTP_NOT_FOUND');
	}
}

async function consumePhoneOtp(userId: number, rawPhone: string, code: string) {
	const phone = normalizePhone(rawPhone);
	assertOtpVerifyAllowed(phone.e164);
	const result = await verifyOtp(phone.e164, code);
	assertOtpVerified(result, userId);
	return phone;
}

async function insertRequestEvent(
	client: PoolClient,
	requestId: number,
	fromStatus: GuideRequestStatus | null,
	toStatus: GuideRequestStatus,
	actorId: number,
	actorRole: 'tourist' | 'guide' | 'admin' | 'system',
	note?: string | null
): Promise<void> {
	await client.query(
		`INSERT INTO guide_request_events (request_id, from_status, to_status, actor_id, actor_role, note)
		 VALUES ($1, $2, $3, $4, $5, $6)`,
		[requestId, fromStatus, toStatus, actorId, actorRole, note ?? null]
	);
}

async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
	const client = await pool.connect();
	try {
		await client.query('BEGIN');
		const result = await fn(client);
		await client.query('COMMIT');
		return result;
	} catch (error) {
		await client.query('ROLLBACK');
		throw error;
	} finally {
		client.release();
	}
}

async function assertGuidePhoneAvailable(userId: number, e164: string): Promise<void> {
	const takenByUser = await db
		.prepare('SELECT id FROM users WHERE phone = ? AND id != ?')
		.get(e164, userId);
	if (takenByUser) throw err.conflict('That phone number is already in use.', 'PHONE_TAKEN');

	const takenByGuide = await db
		.prepare(
			'SELECT id FROM guide_profiles WHERE (approved_phone = ? OR phone = ?) AND user_id != ?'
		)
		.get(e164, e164, userId);
	if (takenByGuide) throw err.conflict('That phone number is already in use.', 'PHONE_TAKEN');
}

interface RequestEventRow {
	id: number;
	request_id: number;
	from_status: GuideRequestStatus | null;
	to_status: GuideRequestStatus;
	actor_id: number | null;
	actor_name: string | null;
	actor_role: 'tourist' | 'guide' | 'admin' | 'system';
	note: string | null;
	created_at: string | Date;
}

function mapRequestEvent(row: RequestEventRow) {
	return {
		id: row.id,
		fromStatus: row.from_status,
		toStatus: row.to_status,
		actorId: row.actor_id,
		actorName: row.actor_name,
		actorRole: row.actor_role,
		note: row.note,
		createdAt: new Date(row.created_at).toISOString()
	};
}

async function loadRequestEvents(requestIds: number[]) {
	const byRequest = new Map<number, ReturnType<typeof mapRequestEvent>[]>();
	if (requestIds.length === 0) return byRequest;

	const result = await pool.query<RequestEventRow>(
		`SELECT e.id, e.request_id, e.from_status, e.to_status, e.actor_id, u.name AS actor_name,
		        e.actor_role, e.note, e.created_at
		 FROM guide_request_events e
		 LEFT JOIN users u ON u.id = e.actor_id
		 WHERE e.request_id = ANY($1::int[])
		 ORDER BY e.request_id, e.id`,
		[requestIds]
	);
	for (const row of result.rows) {
		const list = byRequest.get(row.request_id) ?? [];
		list.push(mapRequestEvent(row));
		byRequest.set(row.request_id, list);
	}
	return byRequest;
}

async function getRequestEvents(requestId: number) {
	return (await loadRequestEvents([requestId])).get(requestId) ?? [];
}

async function loadTouristRequest(id: number, touristId: number) {
	const row = (await db
		.prepare(
			`SELECT r.id, r.guide_id, r.start_date::text AS start_date, r.end_date::text AS end_date,
			        r.group_size, r.meeting_point, r.meeting_lat, r.meeting_lng,
			        r.preferred_language, r.notes, r.status, r.decline_reason,
			        r.created_at, r.updated_at,
			        gu.name AS guide_name, gp.approved_phone AS guide_phone,
			        gp.country, gp.region,
			        (SELECT p.id FROM guide_photos p
			         WHERE p.guide_id = gp.id AND p.status IN ('approved','pending_delete')
			         ORDER BY p.position, p.id LIMIT 1) AS photo_id
			 FROM guide_requests r
			 JOIN guide_profiles gp ON gp.id = r.guide_id
			 JOIN users gu ON gu.id = gp.user_id
			 WHERE r.id = ? AND r.tourist_id = ?`
		)
		.get(id, touristId)) as Record<string, unknown> | undefined;
	if (!row) return null;

	return {
		id: row.id as number,
		guide: {
			id: row.guide_id as number,
			name: row.guide_name as string,
			country: row.country as GuideCountry,
			region: row.region as string,
			photoUrl: row.photo_id
				? `/api/guides/${row.guide_id as number}/photos/${row.photo_id as number}`
				: null
		},
		guidePhone: (row.guide_phone as string | null) ?? null,
		startDate: row.start_date as string,
		endDate: row.end_date as string,
		groupSize: row.group_size as number,
		meetingPoint: row.meeting_point as string,
		meetingLat: (row.meeting_lat as number | null) ?? null,
		meetingLng: (row.meeting_lng as number | null) ?? null,
		preferredLanguage: row.preferred_language as string,
		notes: (row.notes as string | null) ?? null,
		status: row.status as GuideRequestStatus,
		declineReason: (row.decline_reason as string | null) ?? null,
		events: await getRequestEvents(id),
		createdAt: row.created_at as string,
		updatedAt: row.updated_at as string
	};
}

function sendPrivateFile(res: Response, mime: string, data: Buffer, filename?: string) {
	res.setHeader('Content-Type', mime);
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Cache-Control', 'private, no-store');
	if (filename) res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
	res.send(data);
}

// ---------------------------------------------------------------------------
// Public browsing (approved guides only)
// ---------------------------------------------------------------------------

guidesRouter.get('/', optionalAuth, async (req, res) => {
	const query = listQuerySchema.parse(req.query);

	const rows = (await db
		.prepare(
			`SELECT gp.id, u.name, gp.country, gp.region, gp.languages, gp.specialties,
			        gp.day_rate_amount, gp.day_rate_currency, gp.available, gp.approved_phone
			 FROM guide_profiles gp JOIN users u ON u.id = gp.user_id
			 WHERE gp.status = 'approved'
			 ORDER BY u.name`
		)
		.all()) as Array<{
		id: number;
		name: string;
		country: GuideCountry;
		region: string;
		languages: string[];
		specialties: string[];
		day_rate_amount: number;
		day_rate_currency: GuideCurrency;
		available: number;
		approved_phone: string | null;
	}>;

	const photoRows = (await db
		.prepare(
			`SELECT p.id, p.guide_id FROM guide_photos p
			 JOIN guide_profiles gp ON gp.id = p.guide_id
			 WHERE gp.status = 'approved' AND p.status IN ('approved','pending_delete')
			 ORDER BY p.position, p.id`
		)
		.all()) as Array<{ id: number; guide_id: number }>;

	const socialRows = (await db
		.prepare(
			`SELECT DISTINCT ON (s.guide_id, s.platform) s.guide_id, s.platform, s.url
			 FROM guide_social_links s
			 JOIN guide_profiles gp ON gp.id = s.guide_id
			 WHERE gp.status = 'approved' AND s.status IN ('approved','pending_delete')
			 ORDER BY s.guide_id, s.platform, CASE WHEN s.status = 'approved' THEN 0 ELSE 1 END`
		)
		.all()) as Array<{ guide_id: number; platform: SocialPlatform; url: string }>;

	const firstPhoto = new Map<number, number>();
	for (const photo of photoRows) {
		if (!firstPhoto.has(photo.guide_id)) firstPhoto.set(photo.guide_id, photo.id);
	}
	const socialsByGuide = new Map<number, Array<{ platform: SocialPlatform; url: string }>>();
	for (const social of socialRows) {
		const list = socialsByGuide.get(social.guide_id) ?? [];
		list.push({ platform: social.platform, url: social.url });
		socialsByGuide.set(social.guide_id, list);
	}

	const countryNames: Record<GuideCountry, string> = { UG: 'Uganda', KE: 'Kenya' };
	const countries = [...new Set(rows.map((r) => r.country))].sort().map((code) => ({
		code,
		name: countryNames[code]
	}));
	const regions = [...new Set(rows.map((r) => r.region))].sort((a, b) => a.localeCompare(b));
	const languages = [...new Set(rows.flatMap((r) => r.languages))].sort((a, b) => a.localeCompare(b));

	const guides = rows
		.filter((r) => !query.country || r.country === query.country)
		.filter((r) => !query.region || r.region.toLowerCase() === query.region.toLowerCase())
		.filter((r) => !query.language || r.languages.some((l) => l.toLowerCase() === query.language!.toLowerCase()))
		.map((r) => {
			const photoId = firstPhoto.get(r.id);
			return {
				id: r.id,
				name: r.name,
				country: r.country,
				region: r.region,
				languages: r.languages,
				specialties: r.specialties,
				dayRate: { amount: r.day_rate_amount, currency: r.day_rate_currency },
				available: r.available === 1,
				photoUrl: photoId ? `/api/guides/${r.id}/photos/${photoId}` : null,
				socials: socialsByGuide.get(r.id) ?? [],
				...(req.user ? { phone: r.approved_phone } : {})
			};
		});

	res.json({ guides, filters: { countries, regions, languages } });
});

guidesRouter.get('/requests', requireAuth, async (req, res) => {
	const rows = (await db
		.prepare(
			`SELECT r.id, r.guide_id, r.start_date::text AS start_date, r.end_date::text AS end_date,
			        r.group_size, r.meeting_point, r.meeting_lat, r.meeting_lng,
			        r.preferred_language, r.notes, r.status, r.decline_reason,
			        r.created_at, r.updated_at,
			        gu.name AS guide_name, gp.approved_phone AS guide_phone,
			        gp.country, gp.region,
			        (SELECT p.id FROM guide_photos p
			         WHERE p.guide_id = gp.id AND p.status IN ('approved','pending_delete')
			         ORDER BY p.position, p.id LIMIT 1) AS photo_id
			 FROM guide_requests r
			 JOIN guide_profiles gp ON gp.id = r.guide_id
			 JOIN users gu ON gu.id = gp.user_id
			 WHERE r.tourist_id = ?
			 ORDER BY r.id DESC`
		)
		.all(req.user!.id)) as Array<Record<string, unknown>>;
	const eventsByRequest = await loadRequestEvents(rows.map((r) => r.id as number));

	res.json({
		requests: rows.map((r) => ({
			id: r.id as number,
			guide: {
				id: r.guide_id as number,
				name: r.guide_name as string,
				country: r.country as GuideCountry,
				region: r.region as string,
				photoUrl: r.photo_id
					? `/api/guides/${r.guide_id as number}/photos/${r.photo_id as number}`
					: null
			},
			guidePhone: (r.guide_phone as string | null) ?? null,
			startDate: r.start_date as string,
			endDate: r.end_date as string,
			groupSize: r.group_size as number,
			meetingPoint: r.meeting_point as string,
			meetingLat: (r.meeting_lat as number | null) ?? null,
			meetingLng: (r.meeting_lng as number | null) ?? null,
			preferredLanguage: r.preferred_language as string,
			notes: (r.notes as string | null) ?? null,
			status: r.status as GuideRequestStatus,
			declineReason: (r.decline_reason as string | null) ?? null,
			events: eventsByRequest.get(r.id as number) ?? [],
			createdAt: r.created_at as string,
			updatedAt: r.updated_at as string
		}))
	});
});

guidesRouter.post('/requests/:id/cancel', requireAuth, async (req, res) => {
	const { id } = idParamSchema.parse(req.params);
	await withTransaction(async (client) => {
		const result = await client.query<{ id: number; tourist_id: number; status: GuideRequestStatus }>(
			'SELECT id, tourist_id, status FROM guide_requests WHERE id = $1 FOR UPDATE',
			[id]
		);
		const row = result.rows[0];
		if (!row) throw err.notFound('Guide request not found.');
		if (row.tourist_id !== req.user!.id) throw err.forbidden();
		if (row.status !== 'pending' && row.status !== 'accepted') {
			throw err.badRequest('This request can no longer be cancelled.', 'REQUEST_NOT_CANCELLABLE');
		}
		await client.query(
			"UPDATE guide_requests SET status = 'cancelled', updated_at = now() WHERE id = $1",
			[id]
		);
		await insertRequestEvent(client, id, row.status, 'cancelled', req.user!.id, 'tourist');
	});
	const request = await loadTouristRequest(id, req.user!.id);
	res.json({ request });
});

// ---------------------------------------------------------------------------
// Guide application + self-service
// ---------------------------------------------------------------------------

guidesRouter.post('/phone-code', requireAuth, async (req, res) => {
	if (req.user!.role === 'admin') throw err.forbidden('Admin accounts cannot use a guide phone.');
	const body = phoneCodeRequestSchema.parse(req.body);
	const phone = normalizePhone(body.phone);
	await assertGuidePhoneAvailable(req.user!.id, phone.e164);
	assertOtpSendAllowed(phone.e164, req.ip ?? 'unknown');

	if (!config.phoneMock) {
		if (!canVerify(phone.operator)) {
			throw err.badRequest(
				`Phone verification is not yet available for ${phone.operator} numbers.`,
				'VERIFICATION_UNSUPPORTED'
			);
		}
		const result =
			phone.operator === 'mtn' ? await verifyMtn(phone.e164) : await verifySafaricom(phone.international);
		if (!result.valid) {
			throw err.badRequest('This phone number is not registered with the operator.', 'PHONE_NOT_REGISTERED');
		}
	}

	const { code, expiresAt } = await issueOtp(phone.e164, 'guide', req.user!.id);
	await sendSms(
		phone.e164,
		`Your SipiRider guide phone verification code is ${code}. It expires in ${config.otp.ttlMin} minutes. Never share it with anyone.`
	);

	res.json({
		message: 'We sent a 6-digit code to your phone.',
		phone: phone.e164,
		expiresAt: expiresAt.toISOString(),
		expiresInSeconds: config.otp.ttlMin * 60,
		...(config.phoneMock ? { devCode: code } : {})
	});
});

guidesRouter.post('/apply', requireAuth, applyUpload, async (req, res) => {
	if (req.user!.role === 'admin') throw err.forbidden('Admin accounts cannot apply as guides.');
	const payload = applySchema.parse(parsePayload(req.body?.payload));
	assertCurrencyMatchesCountry(payload.country, payload.dayRateCurrency);

	const files = (req.files ?? {}) as { [fieldname: string]: Express.Multer.File[] };
	const photoFiles = files.photos ?? [];
	const licenseFile = files.license?.[0];
	if (photoFiles.length === 0) throw err.badRequest('Add at least one photo.', 'PHOTO_REQUIRED');
	if (!licenseFile) throw err.badRequest('Upload your license document.', 'LICENSE_REQUIRED');
	const photos = photoFiles.map(validatePhoto);
	const license = validateLicense(licenseFile);

	const existing = await getGuideByUserId(req.user!.id);
	if (existing?.status === 'suspended') {
		throw err.forbidden('Your guide account is suspended.', 'GUIDE_SUSPENDED');
	}
	if (existing?.status === 'approved') {
		throw err.conflict('Your guide profile is already approved. Edit it instead.', 'GUIDE_ALREADY_APPROVED');
	}

	const phone = await consumePhoneOtp(req.user!.id, payload.phone, payload.phoneCode);
	await assertGuidePhoneAvailable(req.user!.id, phone.e164);

	await withTransaction(async (client) => {
		await client.query('UPDATE users SET name = $1, role = $2 WHERE id = $3', [
			payload.name,
			'guide',
			req.user!.id
		]);

		let guideId: number;
		if (existing) {
			guideId = existing.id;
			await client.query(
				`UPDATE guide_profiles
				 SET phone = $1, phone_verified = 1, approved_phone = NULL,
				     bio = $2, country = $3, region = $4, languages = $5, specialties = $6,
				     day_rate_amount = $7, day_rate_currency = $8,
				     license_number = $9, approved_license_number = NULL,
				     license_mime = $10, license_size = $11, license_doc = $12,
				     pending_license_mime = NULL, pending_license_size = NULL, pending_license_doc = NULL,
				     consent_publish = 1, consent_at = now(), status = 'pending',
				     rejection_reason = NULL, pending_review = 0, change_rejection_reason = NULL,
				     available = 1, updated_at = now()
				 WHERE id = $13`,
				[
					phone.e164,
					payload.bio,
					payload.country,
					payload.region,
					payload.languages,
					payload.specialties,
					payload.dayRateAmount,
					payload.dayRateCurrency,
					payload.licenseNumber,
					license.mime,
					license.size,
					license.buffer,
					guideId
				]
			);
			await client.query('DELETE FROM guide_photos WHERE guide_id = $1', [guideId]);
			await client.query('DELETE FROM guide_social_links WHERE guide_id = $1', [guideId]);
		} else {
			const inserted = await client.query<{ id: number }>(
				`INSERT INTO guide_profiles
				 (user_id, phone, phone_verified, bio, country, region, languages, specialties,
				  day_rate_amount, day_rate_currency, license_number, license_mime, license_size, license_doc,
				  consent_publish, consent_at, status, pending_review, available)
				 VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 1, now(), 'pending', 0, 1)
				 RETURNING id`,
				[
					req.user!.id,
					phone.e164,
					payload.bio,
					payload.country,
					payload.region,
					payload.languages,
					payload.specialties,
					payload.dayRateAmount,
					payload.dayRateCurrency,
					payload.licenseNumber,
					license.mime,
					license.size,
					license.buffer
				]
			);
			guideId = inserted.rows[0].id;
		}

		for (const [index, photo] of photos.entries()) {
			await client.query(
				`INSERT INTO guide_photos (guide_id, mime, size_bytes, data, position, status)
				 VALUES ($1, $2, $3, $4, $5, 'pending')`,
				[guideId, photo.mime, photo.size, photo.buffer, index]
			);
		}
		for (const link of payload.socialLinks) {
			await client.query(
				`INSERT INTO guide_social_links (guide_id, platform, url, status)
				 VALUES ($1, $2, $3, 'pending')`,
				[guideId, link.platform, link.url]
			);
		}
	});

	res.status(201).json({ guide: await loadGuideMe(req.user!.id) });
});

guidesRouter.use('/me', requireAuth, requireRole('guide'));

guidesRouter.get('/me', async (req, res) => {
	const guide = await loadGuideMe(req.user!.id);
	if (!guide) throw err.notFound('Guide profile not found. Complete your application first.');
	res.json({ guide });
});

guidesRouter.post('/me/resubmit', async (req, res) => {
	const row = await getGuideByUserId(req.user!.id);
	if (!row) throw err.notFound('Guide profile not found. Complete your application first.');
	if (row.status === 'suspended') throw err.forbidden('Your guide account is suspended.', 'GUIDE_SUSPENDED');
	if (row.status === 'approved') throw err.badRequest('Your guide profile is already approved.', 'GUIDE_ALREADY_APPROVED');
	if (!row.has_license) throw err.badRequest('Upload your license document before resubmitting.', 'LICENSE_REQUIRED');
	if (!row.phone || row.phone_verified !== 1) {
		throw err.badRequest('Verify your phone number before resubmitting.', 'PHONE_NOT_VERIFIED');
	}
	const stats = (await db
		.prepare('SELECT COUNT(*)::int AS c FROM guide_photos WHERE guide_id = ?')
		.get(row.id)) as { c: number };
	if (stats.c === 0) throw err.badRequest('Add at least one photo before resubmitting.', 'PHOTO_REQUIRED');

	await db
		.prepare(
			`UPDATE guide_profiles
			 SET status = 'pending', rejection_reason = NULL, pending_review = 0,
			     change_rejection_reason = NULL, available = 1, updated_at = now()
			 WHERE id = ?`
		)
		.run(row.id);
	res.json({ guide: await loadGuideMe(req.user!.id) });
});

guidesRouter.patch('/me', async (req, res) => {
	const body = patchSchema.parse(req.body);
	const row = await getGuideByUserId(req.user!.id);
	if (!row) throw err.notFound('Guide profile not found. Complete your application first.');
	if (row.status === 'suspended') throw err.forbidden('Your guide account is suspended.', 'GUIDE_SUSPENDED');

	const nextCountry = body.country ?? row.country;
	const nextCurrency = body.dayRateCurrency ?? row.day_rate_currency;
	assertCurrencyMatchesCountry(nextCountry, nextCurrency);

	if (body.available === true && row.status !== 'approved') {
		throw err.forbidden(
			'Your guide profile must be approved before you can take requests.',
			'GUIDE_NOT_APPROVED'
		);
	}

	let nextPhone = row.phone;
	let nextPhoneVerified = row.phone_verified;
	if (body.phone !== undefined) {
		if (!body.phoneCode) {
			throw err.badRequest('Verify your new phone number with the code we sent.', 'PHONE_CODE_REQUIRED');
		}
		const phone = await consumePhoneOtp(req.user!.id, body.phone, body.phoneCode);
		await assertGuidePhoneAvailable(req.user!.id, phone.e164);
		nextPhone = phone.e164;
		nextPhoneVerified = 1;
	}

	if (body.name !== undefined) {
		await db.prepare('UPDATE users SET name = ? WHERE id = ?').run(body.name, req.user!.id);
	}
	await db
		.prepare(
			`UPDATE guide_profiles
			 SET phone = ?, phone_verified = ?, bio = ?, country = ?, region = ?, languages = ?, specialties = ?,
			     day_rate_amount = ?, day_rate_currency = ?, license_number = ?,
			     available = ?, updated_at = now()
			 WHERE id = ?`
		)
		.run(
			nextPhone,
			nextPhoneVerified,
			body.bio ?? row.bio,
			nextCountry,
			body.region ?? row.region,
			body.languages ?? row.languages,
			body.specialties ?? row.specialties,
			body.dayRateAmount ?? row.day_rate_amount,
			nextCurrency,
			body.licenseNumber ?? row.license_number,
			body.available === undefined ? row.available : body.available ? 1 : 0,
			row.id
		);
	await refreshPendingReview(row.id);

	res.json({ guide: await loadGuideMe(req.user!.id) });
});

guidesRouter.put('/me/license', upload.single('license'), async (req, res) => {
	if (!req.file) throw err.badRequest('Attach your license document.', 'LICENSE_REQUIRED');
	const license = validateLicense(req.file);
	const row = await getGuideByUserId(req.user!.id);
	if (!row) throw err.notFound('Guide profile not found. Complete your application first.');
	if (row.status === 'suspended') throw err.forbidden('Your guide account is suspended.', 'GUIDE_SUSPENDED');

	if (row.status === 'approved') {
		await db
			.prepare(
				`UPDATE guide_profiles
				 SET pending_license_mime = ?, pending_license_size = ?, pending_license_doc = ?, updated_at = now()
				 WHERE id = ?`
			)
			.run(license.mime, license.size, license.buffer, row.id);
	} else {
		await db
			.prepare(
				`UPDATE guide_profiles
				 SET license_mime = ?, license_size = ?, license_doc = ?, updated_at = now()
				 WHERE id = ?`
			)
			.run(license.mime, license.size, license.buffer, row.id);
	}
	await refreshPendingReview(row.id);

	res.json({ guide: await loadGuideMe(req.user!.id) });
});

guidesRouter.get('/me/license', async (req, res) => {
	const row = (await db
		.prepare(
			`SELECT COALESCE(pending_license_mime, license_mime) AS mime,
			        COALESCE(pending_license_doc, license_doc) AS doc
			 FROM guide_profiles WHERE user_id = ?`
		)
		.get(req.user!.id)) as { mime: string | null; doc: Buffer | null } | undefined;
	if (!row?.doc || !row.mime) throw err.notFound('License document not found.');
	sendPrivateFile(res, row.mime, row.doc, 'guide-license');
});

guidesRouter.post('/me/photos', upload.single('photo'), async (req, res) => {
	if (!req.file) throw err.badRequest('Attach a photo.', 'PHOTO_REQUIRED');
	const photo = validatePhoto(req.file);
	const row = await getGuideByUserId(req.user!.id);
	if (!row) throw err.notFound('Guide profile not found. Complete your application first.');
	if (row.status === 'suspended') throw err.forbidden('Your guide account is suspended.', 'GUIDE_SUSPENDED');

	const stats = (await db
		.prepare('SELECT COUNT(*)::int AS c, COALESCE(MAX(position), -1)::int AS max_pos FROM guide_photos WHERE guide_id = ?')
		.get(row.id)) as { c: number; max_pos: number };
	if (stats.c >= MAX_PHOTOS_PER_GUIDE) {
		throw err.badRequest(`You can upload up to ${MAX_PHOTOS_PER_GUIDE} photos.`, 'TOO_MANY_PHOTOS');
	}

	await db
		.prepare(
			`INSERT INTO guide_photos (guide_id, mime, size_bytes, data, position, status)
			 VALUES (?, ?, ?, ?, ?, 'pending')`
		)
		.run(row.id, photo.mime, photo.size, photo.buffer, stats.max_pos + 1);
	await refreshPendingReview(row.id);

	res.status(201).json({ guide: await loadGuideMe(req.user!.id) });
});

guidesRouter.get('/me/photos/:photoId', async (req, res) => {
	const { photoId } = photoParamSchema.parse(req.params);
	const row = (await db
		.prepare(
			`SELECT p.mime, p.data FROM guide_photos p
			 JOIN guide_profiles gp ON gp.id = p.guide_id
			 WHERE p.id = ? AND gp.user_id = ?`
		)
		.get(photoId, req.user!.id)) as { mime: string; data: Buffer } | undefined;
	if (!row) throw err.notFound('Photo not found.');
	sendPrivateFile(res, row.mime, row.data);
});

guidesRouter.delete('/me/photos/:photoId', async (req, res) => {
	const { photoId } = photoParamSchema.parse(req.params);
	const row = await getGuideByUserId(req.user!.id);
	if (!row) throw err.notFound('Guide profile not found. Complete your application first.');
	if (row.status === 'suspended') throw err.forbidden('Your guide account is suspended.', 'GUIDE_SUSPENDED');

	const photo = (await db
		.prepare('SELECT id, status FROM guide_photos WHERE id = ? AND guide_id = ?')
		.get(photoId, row.id)) as { id: number; status: 'pending' | 'approved' | 'pending_delete' } | undefined;
	if (!photo) throw err.notFound('Photo not found.');
	if (photo.status === 'pending') {
		await db.prepare('DELETE FROM guide_photos WHERE id = ?').run(photoId);
	} else if (photo.status === 'approved') {
		const stats = (await db
			.prepare(
				`SELECT COUNT(*)::int AS c FROM guide_photos
				 WHERE guide_id = ? AND status IN ('approved','pending_delete')`
			)
			.get(row.id)) as { c: number };
		if (stats.c <= 1) throw err.badRequest('Keep at least one photo on your profile.', 'LAST_PHOTO');
		await db
			.prepare("UPDATE guide_photos SET status = 'pending_delete' WHERE id = ?")
			.run(photoId);
	} else {
		throw err.badRequest('Photo removal is already pending review.', 'PHOTO_DELETE_PENDING');
	}
	await refreshPendingReview(row.id);

	res.json({ guide: await loadGuideMe(req.user!.id) });
});

guidesRouter.put('/me/social-links', async (req, res) => {
	const body = socialLinksBodySchema.parse(req.body);
	const row = await getGuideByUserId(req.user!.id);
	if (!row) throw err.notFound('Guide profile not found. Complete your application first.');
	if (row.status === 'suspended') throw err.forbidden('Your guide account is suspended.', 'GUIDE_SUSPENDED');

	await withTransaction(async (client) => {
		const existing = (
			await client.query<{
				id: number;
				platform: SocialPlatform;
				url: string;
				status: 'pending' | 'approved' | 'pending_delete';
			}>(
				'SELECT id, platform, url, status FROM guide_social_links WHERE guide_id = $1 FOR UPDATE',
				[row.id]
			)
		).rows;

		await client.query("DELETE FROM guide_social_links WHERE guide_id = $1 AND status = 'pending'", [
			row.id
		]);

		const approved = new Map<SocialPlatform, { id: number; url: string }>();
		const pendingDelete = new Map<SocialPlatform, { id: number; url: string }>();
		for (const link of existing) {
			if (link.status === 'approved') {
				approved.set(link.platform, { id: link.id, url: link.url });
			} else if (link.status === 'pending_delete') {
				if (pendingDelete.has(link.platform)) {
					await client.query('DELETE FROM guide_social_links WHERE id = $1', [link.id]);
				} else {
					pendingDelete.set(link.platform, { id: link.id, url: link.url });
				}
			}
		}

		const desired = new Map(body.links.map((link) => [link.platform, link.url]));
		const platforms = new Set<SocialPlatform>([
			...approved.keys(),
			...pendingDelete.keys(),
			...desired.keys()
		]);

		for (const platform of platforms) {
			const nextUrl = desired.get(platform);
			const current = approved.get(platform);
			const removing = pendingDelete.get(platform);

			if (!nextUrl) {
				if (current) {
					if (removing) await client.query('DELETE FROM guide_social_links WHERE id = $1', [current.id]);
					else await client.query("UPDATE guide_social_links SET status = 'pending_delete' WHERE id = $1", [current.id]);
				}
				continue;
			}

			if (current) {
				if (current.url === nextUrl) {
					if (removing) await client.query('DELETE FROM guide_social_links WHERE id = $1', [removing.id]);
				} else {
					if (removing) await client.query('DELETE FROM guide_social_links WHERE id = $1', [removing.id]);
					await client.query(
						`INSERT INTO guide_social_links (guide_id, platform, url, status)
						 VALUES ($1, $2, $3, 'pending')`,
						[row.id, platform, nextUrl]
					);
				}
				continue;
			}

			if (removing) {
				if (removing.url === nextUrl) {
					await client.query("UPDATE guide_social_links SET status = 'approved' WHERE id = $1", [removing.id]);
				} else {
					await client.query(
						`INSERT INTO guide_social_links (guide_id, platform, url, status)
						 VALUES ($1, $2, $3, 'pending')`,
						[row.id, platform, nextUrl]
					);
				}
				continue;
			}

			await client.query(
				`INSERT INTO guide_social_links (guide_id, platform, url, status)
				 VALUES ($1, $2, $3, 'pending')`,
				[row.id, platform, nextUrl]
			);
		}

		await client.query('UPDATE guide_profiles SET updated_at = now() WHERE id = $1', [row.id]);
	});
	await refreshPendingReview(row.id);

	res.json({ guide: await loadGuideMe(req.user!.id) });
});

// ---------------------------------------------------------------------------
// Guide-side request handling
// ---------------------------------------------------------------------------

async function loadGuideRequest(id: number, guideId: number) {
	const row = (await db
		.prepare(
			`SELECT r.id, r.tourist_id, u.name AS tourist_name, u.phone AS tourist_phone,
			        r.start_date::text AS start_date, r.end_date::text AS end_date,
			        r.group_size, r.meeting_point, r.meeting_lat, r.meeting_lng,
			        r.preferred_language, r.notes, r.status, r.decline_reason,
			        r.created_at, r.updated_at
			 FROM guide_requests r JOIN users u ON u.id = r.tourist_id
			 WHERE r.id = ? AND r.guide_id = ?`
		)
		.get(id, guideId)) as Record<string, unknown> | undefined;
	if (!row) return null;
	return {
		id: row.id as number,
		touristId: row.tourist_id as number,
		touristName: row.tourist_name as string,
		touristPhone: row.status === 'accepted' ? ((row.tourist_phone as string | null) ?? null) : null,
		startDate: row.start_date as string,
		endDate: row.end_date as string,
		groupSize: row.group_size as number,
		meetingPoint: row.meeting_point as string,
		meetingLat: (row.meeting_lat as number | null) ?? null,
		meetingLng: (row.meeting_lng as number | null) ?? null,
		preferredLanguage: row.preferred_language as string,
		notes: (row.notes as string | null) ?? null,
		status: row.status as GuideRequestStatus,
		declineReason: (row.decline_reason as string | null) ?? null,
		events: await getRequestEvents(id),
		createdAt: row.created_at as string,
		updatedAt: row.updated_at as string
	};
}

guidesRouter.get('/me/requests', async (req, res) => {
	const row = await getGuideByUserId(req.user!.id);
	if (!row) throw err.notFound('Guide profile not found. Complete your application first.');
	const ids = (await db
		.prepare('SELECT id FROM guide_requests WHERE guide_id = ? ORDER BY id DESC')
		.all(row.id)) as Array<{ id: number }>;
	const requests = [];
	for (const item of ids) {
		const request = await loadGuideRequest(item.id, row.id);
		if (request) requests.push(request);
	}
	res.json({ requests });
});

guidesRouter.post('/me/requests/:id/accept', async (req, res) => {
	const { id } = idParamSchema.parse(req.params);
	const guide = await getGuideByUserId(req.user!.id);
	if (!guide) throw err.notFound('Guide profile not found. Complete your application first.');
	if (guide.status !== 'approved') {
		throw err.forbidden('Your guide profile must be approved to accept requests.', 'GUIDE_NOT_APPROVED');
	}

	await withTransaction(async (client) => {
		const lockedGuide = await client.query<{ id: number; status: GuideStatus }>(
			'SELECT id, status FROM guide_profiles WHERE id = $1 FOR UPDATE',
			[guide.id]
		);
		if (lockedGuide.rows[0]?.status !== 'approved') {
			throw err.forbidden('Your guide profile must be approved to accept requests.', 'GUIDE_NOT_APPROVED');
		}

		const result = await client.query<{
			id: number;
			guide_id: number;
			status: GuideRequestStatus;
			start_date: string;
			end_date: string;
		}>(
			`SELECT id, guide_id, status, start_date::text AS start_date, end_date::text AS end_date
			 FROM guide_requests WHERE id = $1 FOR UPDATE`,
			[id]
		);
		const request = result.rows[0];
		if (!request) throw err.notFound('Guide request not found.');
		if (request.guide_id !== guide.id) throw err.forbidden();
		if (request.status !== 'pending') {
			throw err.badRequest('Only pending requests can be accepted.', 'REQUEST_NOT_PENDING');
		}

		const overlap = await client.query<{ id: number }>(
			`SELECT id FROM guide_requests
			 WHERE guide_id = $1 AND id <> $2 AND status = 'accepted'
			   AND start_date <= $3::date AND end_date >= $4::date
			 LIMIT 1`,
			[guide.id, id, request.end_date, request.start_date]
		);
		if (overlap.rowCount) {
			throw err.conflict(
				'You already have an accepted request overlapping these dates.',
				'DATE_CONFLICT'
			);
		}

		await client.query(
			"UPDATE guide_requests SET status = 'accepted', updated_at = now() WHERE id = $1",
			[id]
		);
		await insertRequestEvent(client, id, 'pending', 'accepted', req.user!.id, 'guide');
	});

	res.json({ request: await loadGuideRequest(id, guide.id) });
});

guidesRouter.post('/me/requests/:id/decline', async (req, res) => {
	const { id } = idParamSchema.parse(req.params);
	const body = declineSchema.parse(req.body ?? {});
	const guide = await getGuideByUserId(req.user!.id);
	if (!guide) throw err.notFound('Guide profile not found. Complete your application first.');
	if (guide.status !== 'approved') {
		throw err.forbidden('Your guide profile must be approved to decline requests.', 'GUIDE_NOT_APPROVED');
	}

	await withTransaction(async (client) => {
		const lockedGuide = await client.query<{ id: number; status: GuideStatus }>(
			'SELECT id, status FROM guide_profiles WHERE id = $1 FOR UPDATE',
			[guide.id]
		);
		if (lockedGuide.rows[0]?.status !== 'approved') {
			throw err.forbidden('Your guide profile must be approved to decline requests.', 'GUIDE_NOT_APPROVED');
		}
		const result = await client.query<{ id: number; guide_id: number; status: GuideRequestStatus }>(
			'SELECT id, guide_id, status FROM guide_requests WHERE id = $1 FOR UPDATE',
			[id]
		);
		const request = result.rows[0];
		if (!request) throw err.notFound('Guide request not found.');
		if (request.guide_id !== guide.id) throw err.forbidden();
		if (request.status !== 'pending') {
			throw err.badRequest('Only pending requests can be declined.', 'REQUEST_NOT_PENDING');
		}
		await client.query(
			"UPDATE guide_requests SET status = 'declined', decline_reason = $1, updated_at = now() WHERE id = $2",
			[body.reason ?? null, id]
		);
		await insertRequestEvent(client, id, 'pending', 'declined', req.user!.id, 'guide', body.reason ?? null);
	});

	res.json({ request: await loadGuideRequest(id, guide.id) });
});

guidesRouter.post('/me/requests/:id/complete', async (req, res) => {
	const { id } = idParamSchema.parse(req.params);
	const guide = await getGuideByUserId(req.user!.id);
	if (!guide) throw err.notFound('Guide profile not found. Complete your application first.');
	if (guide.status !== 'approved') {
		throw err.forbidden('Your guide profile must be approved to complete requests.', 'GUIDE_NOT_APPROVED');
	}

	await withTransaction(async (client) => {
		const lockedGuide = await client.query<{ id: number; status: GuideStatus }>(
			'SELECT id, status FROM guide_profiles WHERE id = $1 FOR UPDATE',
			[guide.id]
		);
		if (lockedGuide.rows[0]?.status !== 'approved') {
			throw err.forbidden('Your guide profile must be approved to complete requests.', 'GUIDE_NOT_APPROVED');
		}
		const result = await client.query<{ id: number; guide_id: number; status: GuideRequestStatus }>(
			'SELECT id, guide_id, status FROM guide_requests WHERE id = $1 FOR UPDATE',
			[id]
		);
		const request = result.rows[0];
		if (!request) throw err.notFound('Guide request not found.');
		if (request.guide_id !== guide.id) throw err.forbidden();
		if (request.status !== 'accepted') {
			throw err.badRequest('Only accepted requests can be marked complete.', 'REQUEST_NOT_ACCEPTED');
		}
		await client.query(
			"UPDATE guide_requests SET status = 'completed', updated_at = now() WHERE id = $1",
			[id]
		);
		await insertRequestEvent(client, id, 'accepted', 'completed', req.user!.id, 'guide');
	});

	res.json({ request: await loadGuideRequest(id, guide.id) });
});

// ---------------------------------------------------------------------------
// Tourist request creation (rate-limited)
// ---------------------------------------------------------------------------

guidesRouter.post('/:id/requests', requireAuth, requireRole('tourist'), async (req, res) => {
	const { id } = idParamSchema.parse(req.params);
	const userKey = `guide-request:user:${req.user!.id}`;
	if (!rateLimit(userKey, 10, 60 * 60 * 1000)) {
		throw err.rateLimited('Too many guide requests. Please try again later.');
	}
	const ipKey = `guide-request:ip:${req.ip ?? 'unknown'}`;
	if (!rateLimit(ipKey, 60, 60 * 60 * 1000)) {
		throw err.rateLimited('Too many guide requests. Please try again later.');
	}

	const body = createRequestSchema.parse(req.body);
	const today = new Date().toISOString().slice(0, 10);
	if (body.startDate < today) {
		throw err.badRequest('Start date cannot be in the past.', 'INVALID_DATES');
	}
	if (body.endDate < body.startDate) {
		throw err.badRequest('End date must be on or after the start date.', 'INVALID_DATES');
	}

	const guide = (await db
		.prepare('SELECT id, status, available, approved_phone FROM guide_profiles WHERE id = ?')
		.get(id)) as
		| { id: number; status: GuideStatus; available: number; approved_phone: string | null }
		| undefined;
	if (!guide || guide.status !== 'approved') throw err.notFound('Guide not found.');
	if (guide.available !== 1) {
		throw err.badRequest('This guide is not currently accepting requests.', 'GUIDE_UNAVAILABLE');
	}

	const requestId = await withTransaction(async (client) => {
		const inserted = await client.query<{ id: number }>(
			`INSERT INTO guide_requests
			 (guide_id, tourist_id, start_date, end_date, group_size, meeting_point, meeting_lat, meeting_lng,
			  preferred_language, notes, status)
			 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending')
			 RETURNING id`,
			[
				guide.id,
				req.user!.id,
				body.startDate,
				body.endDate,
				body.groupSize,
				body.meetingPoint,
				body.meetingLat ?? null,
				body.meetingLng ?? null,
				body.preferredLanguage,
				body.notes ?? null
			]
		);
		const newId = inserted.rows[0].id;
		await insertRequestEvent(client, newId, null, 'pending', req.user!.id, 'tourist');
		return newId;
	});

	res.status(201).json({ request: await loadTouristRequest(requestId, req.user!.id) });
});

guidesRouter.get('/:id', optionalAuth, async (req, res) => {
	const { id } = idParamSchema.parse(req.params);
	const row = (await db
		.prepare(
			`SELECT gp.id, u.name, gp.bio, gp.country, gp.region, gp.languages, gp.specialties,
			        gp.day_rate_amount, gp.day_rate_currency, gp.available, gp.approved_phone
			 FROM guide_profiles gp JOIN users u ON u.id = gp.user_id
			 WHERE gp.id = ? AND gp.status = 'approved'`
		)
		.get(id)) as
		| {
				id: number;
				name: string;
				bio: string;
				country: GuideCountry;
				region: string;
				languages: string[];
				specialties: string[];
				day_rate_amount: number;
				day_rate_currency: GuideCurrency;
				available: number;
				approved_phone: string | null;
		  }
		| undefined;
	if (!row) throw err.notFound('Guide not found.');

	const photos = (await db
		.prepare(
			`SELECT id FROM guide_photos
			 WHERE guide_id = ? AND status IN ('approved','pending_delete')
			 ORDER BY position, id`
		)
		.all(id)) as Array<{ id: number }>;
	const socials = (await db
		.prepare(
			`SELECT DISTINCT ON (platform) platform, url FROM guide_social_links
			 WHERE guide_id = ? AND status IN ('approved','pending_delete')
			 ORDER BY platform, CASE WHEN status = 'approved' THEN 0 ELSE 1 END`
		)
		.all(id)) as Array<{ platform: SocialPlatform; url: string }>;

	res.json({
		guide: {
			id: row.id,
			name: row.name,
			bio: row.bio,
			country: row.country,
			region: row.region,
			languages: row.languages,
			specialties: row.specialties,
			dayRate: { amount: row.day_rate_amount, currency: row.day_rate_currency },
			available: row.available === 1,
			licenseVerified: true,
			photos: photos.map((p) => ({ id: p.id, url: `/api/guides/${id}/photos/${p.id}` })),
			socials,
			...(req.user ? { phone: row.approved_phone } : {})
		}
	});
});

guidesRouter.get('/:id/photos/:photoId', async (req, res) => {
	const params = photoParamSchema.parse(req.params);
	const row = (await db
		.prepare(
			`SELECT p.mime, p.data FROM guide_photos p
			 JOIN guide_profiles gp ON gp.id = p.guide_id
				 WHERE p.id = ? AND p.guide_id = ? AND gp.status = 'approved'
				   AND p.status IN ('approved','pending_delete')`
		)
		.get(params.photoId, params.id)) as { mime: string; data: Buffer } | undefined;
	if (!row) throw err.notFound('Photo not found.');
	res.setHeader('Content-Type', row.mime);
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Cache-Control', 'public, max-age=3600');
	res.send(row.data);
});
