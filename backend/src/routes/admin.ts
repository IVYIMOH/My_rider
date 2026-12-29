import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { db, pool } from '../db';
import { err } from '../errors';
import { hashPassword } from '../lib/password';
import { normalizePhone } from '../lib/phone';
import { requireAuth, requireRole } from '../middleware/auth';
import { getDriverById, revokeVerification } from '../lib/driverState';
import type { GuideRequestStatus, GuideStatus, PricingConfig, UserStatus } from '../types';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireRole('admin'));

const pricingSchema = z.object({
	config: z.object({
		currency: z.string().min(3).max(3),
		baseFare: z.number().nonnegative(),
		perKm: z.number().nonnegative(),
		perMinute: z.number().nonnegative(),
		bookingFee: z.number().nonnegative(),
		surgeMultiplier: z.number().nonnegative(),
		minimumFare: z.number().nonnegative()
	}),
	vehicleClasses: z.array(
		z.object({
			id: z.string().min(1).max(30),
			name: z.string().min(1).max(80),
			multiplier: z.number().positive(),
			seats: z.string().max(60).optional()
		})
	)
});

const driverPatchSchema = z.object({ verified: z.boolean() });
const userPatchSchema = z.object({ status: z.enum(['active', 'pending', 'suspended']) });
const guideActionSchema = z.object({
	action: z.enum(['approve', 'reject', 'suspend']),
	reason: z.string().trim().min(2).max(500).optional()
});

// Privileged account creation. This is the ONLY way to mint an admin or driver
// account over HTTP — /api/auth/register always produces a tourist. The router
// is mounted behind requireAuth + requireRole('admin'), so a valid admin JWT is
// required to reach it. For the very first admin on a fresh database, use
// `npm run create-admin` (scripts/create-admin.ts) instead.
const createUserSchema = z.object({
	name: z.string().min(2).max(80),
	email: z.string().email(),
	password: z.string().min(12).max(128),
	role: z.enum(['tourist', 'driver', 'admin']),
	phone: z.string().min(7).max(30).optional()
});

async function getConfigRow(): Promise<PricingConfig> {
	const row = (await db.prepare('SELECT * FROM pricing WHERE id = 1').get()) as Record<string, number | string>;
	return {
		currency: row.currency as string,
		baseFare: row.base_fare as number,
		perKm: row.per_km as number,
		perMinute: row.per_minute as number,
		bookingFee: row.booking_fee as number,
		surgeMultiplier: row.surge_multiplier as number,
		minimumFare: row.minimum_fare as number
	};
}

async function getVehicleClasses() {
	return db.prepare('SELECT id, name, multiplier, seats FROM vehicle_classes ORDER BY multiplier').all();
}

function capitalize(value: string): string {
	return value.charAt(0).toUpperCase() + value.slice(1);
}

adminRouter.get('/pricing', async (_req, res) => {
	res.json({ config: await getConfigRow(), vehicleClasses: await getVehicleClasses() });
});

adminRouter.put('/pricing', async (req, res) => {
	const body = pricingSchema.parse(req.body);
	const { config, vehicleClasses } = body;

	const client = await pool.connect();
	try {
		await client.query('BEGIN');
		await client.query(
			`UPDATE pricing SET currency = $1, base_fare = $2, per_km = $3, per_minute = $4, booking_fee = $5, surge_multiplier = $6, minimum_fare = $7 WHERE id = 1`,
			[
				config.currency,
				config.baseFare,
				config.perKm,
				config.perMinute,
				config.bookingFee,
				config.surgeMultiplier,
				config.minimumFare
			]
		);
		for (const vc of vehicleClasses) {
			await client.query(
				`INSERT INTO vehicle_classes (id, name, multiplier, seats) VALUES ($1, $2, $3, $4)
				 ON CONFLICT(id) DO UPDATE SET name = excluded.name, multiplier = excluded.multiplier, seats = excluded.seats`,
				[vc.id, vc.name, vc.multiplier, vc.seats ?? '']
			);
		}
		const placeholders = vehicleClasses.map((_, i) => `$${i + 1}`).join(',') || 'NULL';
		await client.query(
			`DELETE FROM vehicle_classes
			 WHERE id NOT IN (${placeholders})
			   AND id NOT IN (SELECT vehicle_class_id FROM drivers)
			   AND id NOT IN (SELECT vehicle_class_id FROM rides)`,
			vehicleClasses.map((vc) => vc.id)
		);
		await client.query('COMMIT');
	} catch (error) {
		await client.query('ROLLBACK');
		throw error;
	} finally {
		client.release();
	}

	res.json({ config: await getConfigRow(), vehicleClasses: await getVehicleClasses() });
});

adminRouter.get('/drivers', async (_req, res) => {
	const rows = (await db
		.prepare(
			`SELECT dr.id, u.name, dr.association AS "group", dr.verified, dr.rating, u.phone, u.email
			 FROM drivers dr JOIN users u ON u.id = dr.user_id
			 ORDER BY dr.id`
		)
		.all()) as Array<Record<string, unknown>>;
	res.json({
		drivers: rows.map((r) => ({
			id: r.id as number,
			name: r.name as string,
			group: r.group as string | null,
			verified: r.verified === 1,
			rating: r.rating as number,
			phone: (r.phone as string | null) ?? undefined,
			email: r.email as string
		}))
	});
});

adminRouter.patch('/drivers/:id', async (req, res) => {
	const body = driverPatchSchema.parse(req.body);
	const id = Number(req.params.id);
	const row = await getDriverById(id);
	if (!row) throw err.notFound('Driver not found.');

	if (body.verified) {
		await db.prepare('UPDATE drivers SET verified = 1 WHERE id = ?').run(id);
	} else {
		// Not a bare `UPDATE drivers SET verified = 0`: revoking from here has to
		// take the driver offline and bank their online time exactly like the
		// self-service path in routes/drivers.ts, or an admin can leave a row at
		// online = 1 while verified = 0. See revokeVerification() for why both
		// halves matter.
		await revokeVerification(row, 'revoked by an admin');
	}

	res.json({ id, verified: body.verified });
});

adminRouter.get('/users', async (_req, res) => {
	const rows = (await db
		.prepare('SELECT id, name, role, status, email_verified, phone_verified, phone, created_at FROM users ORDER BY id')
		.all()) as Array<Record<string, unknown>>;
	res.json({
		users: rows.map((r) => ({
			id: r.id as number,
			name: r.name as string,
			role: capitalize(r.role as string),
			status: capitalize(r.status as string) as UserStatus,
			joinedAt: r.created_at as string,
			emailVerified: r.email_verified === 1,
			phoneVerified: r.phone_verified === 1,
			phone: (r.phone as string | null) ?? undefined
		}))
	});
});

adminRouter.post('/users', async (req, res) => {
	const body = createUserSchema.parse(req.body);
	const email = body.email.toLowerCase();

	if (await db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
		throw err.conflict('An account with this email already exists.', 'EMAIL_TAKEN');
	}

	let phone: string | null = body.phone ?? null;
	if (phone) {
		phone = normalizePhone(phone).e164;
		if (await db.prepare('SELECT id FROM users WHERE phone = ?').get(phone)) {
			throw err.conflict('An account with this phone number already exists.', 'PHONE_TAKEN');
		}
	}

	// Created by an admin, so the account is trusted: active and email-verified
	// up front. Drivers still need a drivers row (onboarding) and verified = 1
	// before they can accept rides.
	const info = await db
		.prepare(
			`INSERT INTO users (name, email, phone, password_hash, role, status, email_verified, phone_verified)
			 VALUES (?, ?, ?, ?, ?, 'active', 1, 0)`
		)
		.run(body.name.trim(), email, phone, hashPassword(body.password), body.role);

	const id = Number(info.lastInsertRowid);
	console.log(`[admin] user #${req.user!.id} created ${body.role} account #${id} (${email})`);

	res.status(201).json({
		user: { id, name: body.name.trim(), email, phone, role: body.role, status: 'active' }
	});
});

adminRouter.patch('/users/:id', async (req, res) => {
	const body = userPatchSchema.parse(req.body);
	const id = Number(req.params.id);
	const row = await db.prepare('SELECT id, role FROM users WHERE id = ?').get(id);
	if (!row) throw err.notFound('User not found.');
	await db.prepare('UPDATE users SET status = ? WHERE id = ?').run(body.status, id);
	res.json({ id, status: capitalize(body.status) });
});

// ---------------------------------------------------------------------------
// Guide moderation
// ---------------------------------------------------------------------------

type GuidePhotoStatus = 'pending' | 'approved' | 'pending_delete';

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

interface GuideRequestEventRow {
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

adminRouter.get('/guides', async (req, res) => {
	const query = z
		.object({ status: z.enum(['pending', 'approved', 'rejected', 'suspended']).optional() })
		.parse(req.query);

	let where = '';
	let params: string[] = [];
	if (query.status === 'pending') {
		where = "WHERE (gp.status = 'pending' OR (gp.status = 'approved' AND gp.pending_review = 1))";
	} else if (query.status === 'approved') {
		where = "WHERE gp.status = 'approved' AND gp.pending_review = 0";
	} else if (query.status) {
		where = 'WHERE gp.status = ?';
		params = [query.status];
	}

	const rows = (await db
		.prepare(
			`SELECT gp.id, gp.user_id, u.name, u.email, COALESCE(gp.phone, u.phone) AS phone,
			        gp.phone_verified, gp.approved_phone, gp.bio, gp.country, gp.region,
			        gp.languages, gp.specialties, gp.day_rate_amount, gp.day_rate_currency,
			        gp.license_number, gp.approved_license_number,
			        gp.license_mime, gp.license_size, (gp.license_doc IS NOT NULL) AS has_license,
			        gp.pending_license_mime, gp.pending_license_size,
			        (gp.pending_license_doc IS NOT NULL) AS has_pending_license,
			        gp.consent_publish, gp.status, gp.rejection_reason, gp.pending_review,
			        gp.change_rejection_reason, gp.available, gp.created_at, gp.updated_at
			 FROM guide_profiles gp JOIN users u ON u.id = gp.user_id
			 ${where}
			 ORDER BY gp.id DESC`
		)
		.all(...params)) as Array<Record<string, unknown>>;

	const photoRows = (await db
		.prepare(
			'SELECT id, guide_id, mime, size_bytes, position, status FROM guide_photos ORDER BY guide_id, position, id'
		)
		.all()) as Array<{
		id: number;
		guide_id: number;
		mime: string;
		size_bytes: number;
		position: number;
		status: GuidePhotoStatus;
	}>;
	const photosByGuide = new Map<number, Array<Record<string, unknown>>>();
	for (const photo of photoRows) {
		const list = photosByGuide.get(photo.guide_id) ?? [];
		list.push({
			id: photo.id,
			url: `/api/admin/guides/${photo.guide_id}/photos/${photo.id}`,
			mime: photo.mime,
			sizeBytes: photo.size_bytes,
			position: photo.position,
			status: photo.status
		});
		photosByGuide.set(photo.guide_id, list);
	}

	const socialRows = (await db
		.prepare('SELECT guide_id, platform, url, status FROM guide_social_links ORDER BY guide_id, platform, id')
		.all()) as Array<{
		guide_id: number;
		platform: string;
		url: string;
		status: GuidePhotoStatus;
	}>;
	const socialsByGuide = new Map<number, Array<{ platform: string; url: string; status: GuidePhotoStatus }>>();
	for (const social of socialRows) {
		const list = socialsByGuide.get(social.guide_id) ?? [];
		list.push({ platform: social.platform, url: social.url, status: social.status });
		socialsByGuide.set(social.guide_id, list);
	}

	res.json({
		guides: rows.map((r) => ({
			id: r.id as number,
			userId: r.user_id as number,
			name: r.name as string,
			email: (r.email as string | null) ?? null,
			phone: (r.phone as string | null) ?? null,
			approvedPhone: (r.approved_phone as string | null) ?? null,
			phoneVerified: r.phone_verified === 1,
			bio: r.bio as string,
			country: r.country as string,
			region: r.region as string,
			languages: r.languages as string[],
			specialties: r.specialties as string[],
			dayRate: { amount: r.day_rate_amount as number, currency: r.day_rate_currency as string },
			licenseNumber: r.license_number as string,
			approvedLicenseNumber: (r.approved_license_number as string | null) ?? null,
			license: r.has_license
				? {
						mime: (r.license_mime as string | null) ?? null,
						sizeBytes: (r.license_size as number | null) ?? null,
						url: `/api/admin/guides/${r.id as number}/license`
					}
				: null,
			pendingLicense: r.has_pending_license
				? {
						mime: (r.pending_license_mime as string | null) ?? null,
						sizeBytes: (r.pending_license_size as number | null) ?? null,
						url: `/api/admin/guides/${r.id as number}/license`
					}
				: null,
			photos: photosByGuide.get(r.id as number) ?? [],
			socials: socialsByGuide.get(r.id as number) ?? [],
			consentPublish: r.consent_publish === 1,
			status: r.status as GuideStatus,
			rejectionReason: (r.rejection_reason as string | null) ?? null,
			pendingReview: r.pending_review === 1,
			changeRejectionReason: (r.change_rejection_reason as string | null) ?? null,
			available: r.available === 1,
			createdAt: r.created_at as string,
			updatedAt: r.updated_at as string
		}))
	});
});

adminRouter.patch('/guides/:id', async (req, res) => {
	const body = guideActionSchema.parse(req.body);
	const id = z.coerce.number().int().positive().parse(req.params.id);
	if (body.action === 'reject' && !body.reason) {
		throw err.badRequest('A rejection reason is required.', 'REASON_REQUIRED');
	}

	const result = await withTransaction(async (client) => {
		const lockedResult = await client.query<{
			id: number;
			status: GuideStatus;
			pending_review: number;
			change_rejection_reason: string | null;
		}>(
			'SELECT id, status, pending_review, change_rejection_reason FROM guide_profiles WHERE id = $1 FOR UPDATE',
			[id]
		);
		const row = lockedResult.rows[0];
		if (!row) throw err.notFound('Guide not found.');

		if (body.action === 'suspend') {
			await client.query(
				`UPDATE guide_profiles
				 SET status = 'suspended', rejection_reason = $2, available = 0, updated_at = now()
				 WHERE id = $1`,
				[id, body.reason ?? null]
			);
			return {
				status: 'suspended' as GuideStatus,
				rejectionReason: body.reason ?? null,
				pendingReview: row.pending_review === 1,
				changeRejectionReason: row.change_rejection_reason
			};
		}

		if (body.action === 'reject') {
			if (row.status === 'approved') {
				await client.query("DELETE FROM guide_photos WHERE guide_id = $1 AND status = 'pending'", [id]);
				await client.query(
					"UPDATE guide_photos SET status = 'approved' WHERE guide_id = $1 AND status = 'pending_delete'",
					[id]
				);
				await client.query("DELETE FROM guide_social_links WHERE guide_id = $1 AND status = 'pending'", [
					id
				]);
				await client.query(
					"UPDATE guide_social_links SET status = 'approved' WHERE guide_id = $1 AND status = 'pending_delete'",
					[id]
				);
				await client.query(
					`UPDATE guide_profiles
					 SET phone = approved_phone,
					     phone_verified = CASE WHEN approved_phone IS NOT NULL THEN 1 ELSE 0 END,
					     license_number = COALESCE(approved_license_number, license_number),
					     pending_license_mime = NULL, pending_license_size = NULL, pending_license_doc = NULL,
					     pending_review = 0, change_rejection_reason = $2, updated_at = now()
					 WHERE id = $1`,
					[id, body.reason]
				);
				return {
					status: 'approved' as GuideStatus,
					rejectionReason: null,
					pendingReview: false,
					changeRejectionReason: body.reason ?? null
				};
			}

			await client.query(
				`UPDATE guide_profiles
				 SET status = 'rejected', rejection_reason = $2, available = 0,
				     pending_review = 0, change_rejection_reason = NULL, updated_at = now()
				 WHERE id = $1`,
				[id, body.reason]
			);
			return {
				status: 'rejected' as GuideStatus,
				rejectionReason: body.reason ?? null,
				pendingReview: false,
				changeRejectionReason: null
			};
		}

		await client.query("DELETE FROM guide_photos WHERE guide_id = $1 AND status = 'pending_delete'", [id]);
		await client.query("UPDATE guide_photos SET status = 'approved' WHERE guide_id = $1 AND status = 'pending'", [
			id
		]);

		// A pending social link replaces the previously approved row on the same
		// platform. Remove the old row first so the partial unique index holds.
		await client.query(
			`DELETE FROM guide_social_links old
			 WHERE old.guide_id = $1
			   AND old.status IN ('approved','pending_delete')
			   AND EXISTS (
			     SELECT 1 FROM guide_social_links pending
			     WHERE pending.guide_id = old.guide_id
			       AND pending.platform = old.platform
			       AND pending.status = 'pending'
			   )`,
			[id]
		);
		await client.query(
			"UPDATE guide_social_links SET status = 'approved' WHERE guide_id = $1 AND status = 'pending'",
			[id]
		);
		await client.query("DELETE FROM guide_social_links WHERE guide_id = $1 AND status = 'pending_delete'", [
			id
		]);

		await client.query(
			`UPDATE guide_profiles
			 SET approved_phone = CASE WHEN phone_verified = 1 THEN phone ELSE approved_phone END,
			     approved_license_number = license_number,
			     license_mime = CASE WHEN pending_license_doc IS NOT NULL THEN pending_license_mime ELSE license_mime END,
			     license_size = CASE WHEN pending_license_doc IS NOT NULL THEN pending_license_size ELSE license_size END,
			     license_doc = CASE WHEN pending_license_doc IS NOT NULL THEN pending_license_doc ELSE license_doc END,
			     pending_license_mime = NULL, pending_license_size = NULL, pending_license_doc = NULL,
			     status = 'approved', rejection_reason = NULL, pending_review = 0,
			     change_rejection_reason = NULL,
			     available = CASE WHEN status = 'approved' THEN available ELSE 1 END,
			     updated_at = now()
			 WHERE id = $1`,
			[id]
		);
		return {
			status: 'approved' as GuideStatus,
			rejectionReason: null,
			pendingReview: false,
			changeRejectionReason: null
		};
	});

	res.json({ guide: { id, ...result } });
});

adminRouter.get('/guides/:id/license', async (req, res) => {
	const id = z.coerce.number().int().positive().parse(req.params.id);
	const row = (await db
		.prepare(
			`SELECT COALESCE(pending_license_mime, license_mime) AS mime,
			        COALESCE(pending_license_doc, license_doc) AS doc
			 FROM guide_profiles WHERE id = ?`
		)
		.get(id)) as { mime: string | null; doc: Buffer | null } | undefined;
	const mime = row?.mime ?? null;
	const doc = row?.doc ?? null;
	if (!doc || !mime) throw err.notFound('License document not found.');
	res.setHeader('Content-Type', mime);
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Cache-Control', 'private, no-store');
	res.setHeader('Content-Disposition', 'inline; filename="guide-license"');
	res.send(doc);
});

adminRouter.get('/guides/:id/photos/:photoId', async (req, res) => {
	const guideId = Number(req.params.id);
	const photoId = Number(req.params.photoId);
	const row = (await db
		.prepare('SELECT mime, data FROM guide_photos WHERE id = ? AND guide_id = ?')
		.get(photoId, guideId)) as { mime: string; data: Buffer } | undefined;
	if (!row) throw err.notFound('Photo not found.');
	res.setHeader('Content-Type', row.mime);
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Cache-Control', 'private, no-store');
	res.send(row.data);
});

adminRouter.get('/guide-requests', async (_req, res) => {
	const rows = (await db
		.prepare(
			`SELECT r.id, r.start_date::text AS start_date, r.end_date::text AS end_date,
			        r.group_size, r.meeting_point, r.meeting_lat, r.meeting_lng,
			        r.preferred_language, r.notes, r.status, r.decline_reason,
			        r.created_at, r.updated_at,
			        gp.id AS guide_id, gu.name AS guide_name,
			        COALESCE(gp.approved_phone, gp.phone, gu.phone) AS guide_phone, gp.region,
			        tu.id AS tourist_id, tu.name AS tourist_name, tu.phone AS tourist_phone
			 FROM guide_requests r
			 JOIN guide_profiles gp ON gp.id = r.guide_id
			 JOIN users gu ON gu.id = gp.user_id
			 JOIN users tu ON tu.id = r.tourist_id
			 ORDER BY r.id DESC`
		)
		.all()) as Array<Record<string, unknown>>;

	const ids = rows.map((r) => r.id as number);
	const eventsByRequest = new Map<number, Array<Record<string, unknown>>>();
	if (ids.length > 0) {
		const eventResult = await pool.query<GuideRequestEventRow>(
			`SELECT e.id, e.request_id, e.from_status, e.to_status, e.actor_id, u.name AS actor_name,
			        e.actor_role, e.note, e.created_at
			 FROM guide_request_events e
			 LEFT JOIN users u ON u.id = e.actor_id
			 WHERE e.request_id = ANY($1::int[])
			 ORDER BY e.request_id, e.id`,
			[ids]
		);
		for (const event of eventResult.rows) {
			const list = eventsByRequest.get(event.request_id) ?? [];
			list.push({
				id: event.id,
				fromStatus: event.from_status,
				toStatus: event.to_status,
				actorId: event.actor_id,
				actorName: event.actor_name,
				actorRole: event.actor_role,
				note: event.note,
				createdAt: new Date(event.created_at).toISOString()
			});
			eventsByRequest.set(event.request_id, list);
		}
	}

	res.json({
		requests: rows.map((r) => ({
			id: r.id as number,
			guide: {
				id: r.guide_id as number,
				name: r.guide_name as string,
				phone: (r.guide_phone as string | null) ?? null,
				region: r.region as string
			},
			tourist: {
				id: r.tourist_id as number,
				name: r.tourist_name as string,
				phone: (r.tourist_phone as string | null) ?? null
			},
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
