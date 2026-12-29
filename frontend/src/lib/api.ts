import { http, httpForm } from './http';
import { get } from 'svelte/store';
import { requireToken, session } from './auth';

export interface PricingConfig {
	currency: string;
	baseFare: number;
	perKm: number;
	perMinute: number;
	bookingFee: number;
	surgeMultiplier: number;
	minimumFare: number;
}

export interface VehicleClass {
	id: string;
	name: string;
	multiplier: number;
	seats: string;
}

export interface RideDriver {
	id: number;
	name: string;
	phone: string | null;
	association: string | null;
	vehicleClassId: string | null;
	rating: number;
	verified: boolean;
}

export interface Ride {
	id: number;
	userId: number;
	driverId: number | null;
	vehicleClassId: string;
	pickup: string;
	destination: string;
	pickupLat: number | null;
	pickupLng: number | null;
	destLat: number | null;
	destLng: number | null;
	distanceKm: number;
	durationMin: number;
	estimatedFare: number;
	status: 'searching' | 'active' | 'completed' | 'cancelled';
	createdAt: string;
	updatedAt: string;
	driver: RideDriver | null;
}

export interface AvailableDriver {
	id: number;
	userId: number;
	name: string;
	phone: string | null;
	association: string | null;
	vehicleClassId: string | null;
	rating: number;
	location: { lat: number; lng: number; updatedAt: string | null } | null;
}

export interface DriverMe {
	profile: {
		id: number;
		name: string;
		email: string;
		phone: string | null;
		association: string | null;
		vehicleClassId: string | null;
		verified: boolean;
		rating: number;
		online: boolean;
	};
	stats: {
		todayEarnings: number;
		onlineSeconds: number;
		rating: number;
	};
}

export interface Conversation {
	id: number;
	partnerId: number;
	partnerName: string;
	lastMessage: string | null;
}

export interface Message {
	id: number;
	senderId: number;
	senderName: string;
	body: string;
	createdAt: string;
}

export async function getPricing(): Promise<{ config: PricingConfig; vehicleClasses: VehicleClass[] }> {
	return http('/api/pricing');
}

export async function getVehicleClasses(): Promise<VehicleClass[]> {
	return http<{ vehicleClasses: VehicleClass[] }>('/api/vehicle-classes').then((r) => r.vehicleClasses);
}

export async function createRide(input: {
	vehicleClassId: string;
	pickup: string;
	destination: string;
	pickupLat?: number;
	pickupLng?: number;
	destLat?: number;
	destLng?: number;
	driverId?: number;
	distanceKm: number;
	durationMin: number;
}): Promise<Ride> {
	return http<{ ride: Ride }>('/api/rides', {
		method: 'POST',
		token: requireToken(),
		body: input
	}).then((r) => r.ride);
}

export async function getRides(): Promise<Ride[]> {
	return http<{ rides: Ride[] }>('/api/rides', { token: requireToken() }).then((r) => r.rides);
}

export async function getAvailableRides(): Promise<Ride[]> {
	return http<{ rides: Ride[] }>('/api/rides/available', { token: requireToken() }).then((r) => r.rides);
}

export async function getAvailableDrivers(): Promise<AvailableDriver[]> {
	return http<{ drivers: AvailableDriver[] }>('/api/drivers/available', { token: requireToken() }).then(
		(r) => r.drivers
	);
}

export async function getRide(id: number): Promise<Ride> {
	return http<{ ride: Ride }>(`/api/rides/${id}`, { token: requireToken() }).then((r) => r.ride);
}

export async function acceptRide(id: number): Promise<Ride> {
	return http<{ ride: Ride }>(`/api/rides/${id}/accept`, { method: 'POST', token: requireToken() }).then((r) => r.ride);
}

export async function completeRide(id: number): Promise<Ride> {
	return http<{ ride: Ride }>(`/api/rides/${id}/complete`, { method: 'POST', token: requireToken() }).then((r) => r.ride);
}

export async function cancelRide(id: number): Promise<Ride> {
	return http<{ ride: Ride }>(`/api/rides/${id}/cancel`, { method: 'POST', token: requireToken() }).then((r) => r.ride);
}

export async function getDriverMe(): Promise<DriverMe> {
	return http<DriverMe>('/api/drivers/me', { token: requireToken() });
}

export async function setDriverOnline(online: boolean): Promise<void> {
	await http('/api/drivers/me', { method: 'PATCH', token: requireToken(), body: { online } });
}

export async function submitDriverOnboarding(input: {
	fullName: string;
	association: string;
	vehicleClassId: string;
}): Promise<void> {
	await http('/api/drivers/onboarding', { method: 'POST', token: requireToken(), body: input });
}

export async function getConversations(): Promise<Conversation[]> {
	return http<{ conversations: Conversation[] }>('/api/messages', { token: requireToken() }).then(
		(r) => r.conversations
	);
}

export async function getConversationMessages(id: number): Promise<Message[]> {
	return http<{
		messages: Array<{
			id: number;
			sender_id: number;
			sender_name: string;
			body: string;
			created_at: string;
		}>;
	}>(`/api/messages/${id}`, { token: requireToken() }).then((r) =>
		r.messages.map((m) => ({
			id: m.id,
			senderId: m.sender_id,
			senderName: m.sender_name,
			body: m.body,
			createdAt: m.created_at
		}))
	);
}

export async function sendMessage(id: number, body: string): Promise<void> {
	await http(`/api/messages/${id}`, { method: 'POST', token: requireToken(), body: { body } });
}

export async function startConversation(recipientId: number, body: string): Promise<number> {
	return http<{ conversationId: number }>('/api/messages', {
		method: 'POST',
		token: requireToken(),
		body: { recipientId, body }
	}).then((r) => r.conversationId);
}

export async function getProfile(): Promise<{
	profile: {
		id: number;
		name: string;
		email: string;
		phone: string | null;
		role: string;
		emailVerified: boolean;
		phoneVerified: boolean;
	};
}> {
	return http('/api/profile', { token: requireToken() });
}

export async function updateProfile(input: { name?: string }): Promise<void> {
	await http('/api/profile', { method: 'PATCH', token: requireToken(), body: input });
}

/**
 * Step 1 of changing the account phone: texts a code to the NEW number.
 * Nothing is saved until confirmPhoneChange() succeeds.
 */
export async function startPhoneChange(phone: string): Promise<{ phone: string; devCode?: string }> {
	return http('/api/profile/phone', { method: 'POST', token: requireToken(), body: { phone } });
}

/** Step 2: confirms the code and saves the number as verified. */
export async function confirmPhoneChange(phone: string, code: string): Promise<void> {
	await http('/api/profile/phone/verify', {
		method: 'POST',
		token: requireToken(),
		body: { phone, code }
	});
}

// ---------------------------------------------------------------------------
// Guides
// ---------------------------------------------------------------------------

export type SocialPlatform = 'instagram' | 'facebook' | 'tiktok' | 'x' | 'youtube';
export type GuideStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
export type GuideRequestStatus = 'pending' | 'accepted' | 'declined' | 'cancelled' | 'completed';
export type GuidePhotoStatus = 'pending' | 'approved' | 'pending_delete';
export type GuideRequestActorRole = 'tourist' | 'guide' | 'admin' | 'system';

export interface GuideSocial {
	platform: SocialPlatform;
	url: string;
}

export interface GuideSummary {
	id: number;
	name: string;
	country: 'UG' | 'KE';
	region: string;
	languages: string[];
	specialties: string[];
	dayRate: { amount: number; currency: 'UGX' | 'KES' };
	available: boolean;
	photoUrl: string | null;
	socials: GuideSocial[];
	phone?: string | null;
}

export interface GuideDetail extends Omit<GuideSummary, 'photoUrl'> {
	bio: string;
	licenseVerified: boolean;
	photos: Array<{ id: number; url: string }>;
}

export interface GuideFilters {
	countries: Array<{ code: 'UG' | 'KE'; name: string }>;
	regions: string[];
	languages: string[];
}

export interface GuideRequestEvent {
	id: number;
	fromStatus: GuideRequestStatus | null;
	toStatus: GuideRequestStatus;
	actorId: number | null;
	actorName: string | null;
	actorRole: GuideRequestActorRole;
	note: string | null;
	createdAt: string;
}

export interface GuideRequest {
	id: number;
	guide: {
		id: number;
		name: string;
		country: 'UG' | 'KE';
		region: string;
		photoUrl: string | null;
	};
	guidePhone: string | null;
	startDate: string;
	endDate: string;
	groupSize: number;
	meetingPoint: string;
	meetingLat: number | null;
	meetingLng: number | null;
	preferredLanguage: string;
	notes: string | null;
	status: GuideRequestStatus;
	declineReason: string | null;
	events: GuideRequestEvent[];
	createdAt: string;
	updatedAt: string;
}

export interface GuideMeRequest {
	id: number;
	touristId: number;
	touristName: string;
	touristPhone: string | null;
	startDate: string;
	endDate: string;
	groupSize: number;
	meetingPoint: string;
	meetingLat: number | null;
	meetingLng: number | null;
	preferredLanguage: string;
	notes: string | null;
	status: GuideRequestStatus;
	declineReason: string | null;
	events: GuideRequestEvent[];
	createdAt: string;
	updatedAt: string;
}

export interface GuideMe {
	id: number;
	name: string;
	phone: string | null;
	approvedPhone: string | null;
	phoneVerified: boolean;
	bio: string;
	country: 'UG' | 'KE';
	region: string;
	languages: string[];
	specialties: string[];
	dayRate: { amount: number; currency: 'UGX' | 'KES' };
	licenseNumber: string;
	approvedLicenseNumber: string | null;
	license: { mime: string | null; sizeBytes: number | null; url: string; pending: boolean } | null;
	consentPublish: boolean;
	status: GuideStatus;
	rejectionReason: string | null;
	pendingReview: boolean;
	changeRejectionReason: string | null;
	available: boolean;
	photos: Array<{
		id: number;
		url: string;
		mime: string;
		sizeBytes: number;
		position: number;
		status: GuidePhotoStatus;
	}>;
	socials: GuideSocial[];
	approvedSocials: GuideSocial[];
	createdAt: string;
	updatedAt: string;
}

export async function getGuides(filters: {
	country?: string;
	region?: string;
	language?: string;
} = {}): Promise<{ guides: GuideSummary[]; filters: GuideFilters }> {
	const params = new URLSearchParams();
	if (filters.country) params.set('country', filters.country);
	if (filters.region) params.set('region', filters.region);
	if (filters.language) params.set('language', filters.language);
	const query = params.toString();
	return http(`/api/guides${query ? `?${query}` : ''}`, { token: get(session)?.token });
}

export async function getGuide(id: number): Promise<GuideDetail> {
	return http<{ guide: GuideDetail }>(`/api/guides/${id}`, { token: get(session)?.token }).then((r) => r.guide);
}

export async function sendGuidePhoneCode(phone: string): Promise<{
	message: string;
	phone: string;
	expiresAt: string;
	expiresInSeconds: number;
	devCode?: string;
}> {
	return http('/api/guides/phone-code', {
		method: 'POST',
		token: requireToken(),
		body: { phone }
	});
}

export async function createGuideRequest(
	guideId: number,
	input: {
		startDate: string;
		endDate: string;
		groupSize: number;
		meetingPoint: string;
		meetingLat?: number;
		meetingLng?: number;
		preferredLanguage: string;
		notes?: string;
	}
): Promise<{ id: number; status: GuideRequestStatus }> {
	return http<{ request: { id: number; status: GuideRequestStatus } }>(`/api/guides/${guideId}/requests`, {
		method: 'POST',
		token: requireToken(),
		body: input
	}).then((r) => r.request);
}

export async function getMyGuideRequests(): Promise<GuideRequest[]> {
	return http<{ requests: GuideRequest[] }>('/api/guides/requests', { token: requireToken() }).then(
		(r) => r.requests
	);
}

export async function cancelGuideRequest(id: number): Promise<void> {
	await http(`/api/guides/requests/${id}/cancel`, { method: 'POST', token: requireToken() });
}

export async function getGuideMe(): Promise<GuideMe> {
	return http<{ guide: GuideMe }>('/api/guides/me', { token: requireToken() }).then((r) => r.guide);
}

export async function applyAsGuide(
	input: {
		name: string;
		phone: string;
		phoneCode: string;
		bio: string;
		country: 'UG' | 'KE';
		region: string;
		languages: string[];
		specialties: string[];
		dayRateAmount: number;
		dayRateCurrency: 'UGX' | 'KES';
		licenseNumber: string;
		socialLinks: GuideSocial[];
		consentPublish: true;
	},
	photos: File[],
	license: File
): Promise<GuideMe> {
	const form = new FormData();
	form.append('payload', JSON.stringify(input));
	for (const photo of photos) form.append('photos', photo, photo.name);
	form.append('license', license, license.name);
	return httpForm<{ guide: GuideMe }>('/api/guides/apply', form, {
		method: 'POST',
		token: requireToken()
	}).then((r) => r.guide);
}

export async function updateGuideMe(input: {
	name?: string;
	phone?: string;
	phoneCode?: string;
	bio?: string;
	country?: 'UG' | 'KE';
	region?: string;
	languages?: string[];
	specialties?: string[];
	dayRateAmount?: number;
	dayRateCurrency?: 'UGX' | 'KES';
	licenseNumber?: string;
	available?: boolean;
}): Promise<GuideMe> {
	return http<{ guide: GuideMe }>('/api/guides/me', {
		method: 'PATCH',
		token: requireToken(),
		body: input
	}).then((r) => r.guide);
}

export async function updateGuideSocials(links: GuideSocial[]): Promise<GuideMe> {
	return http<{ guide: GuideMe }>('/api/guides/me/social-links', {
		method: 'PUT',
		token: requireToken(),
		body: { links }
	}).then((r) => r.guide);
}

export async function uploadGuidePhoto(file: File): Promise<GuideMe> {
	const form = new FormData();
	form.append('photo', file, file.name);
	return httpForm<{ guide: GuideMe }>('/api/guides/me/photos', form, {
		method: 'POST',
		token: requireToken()
	}).then((r) => r.guide);
}

export async function deleteGuidePhoto(photoId: number): Promise<GuideMe> {
	return http<{ guide: GuideMe }>(`/api/guides/me/photos/${photoId}`, {
		method: 'DELETE',
		token: requireToken()
	}).then((r) => r.guide);
}

export async function uploadGuideLicense(file: File): Promise<GuideMe> {
	const form = new FormData();
	form.append('license', file, file.name);
	return httpForm<{ guide: GuideMe }>('/api/guides/me/license', form, {
		method: 'PUT',
		token: requireToken()
	}).then((r) => r.guide);
}

export async function resubmitGuide(): Promise<GuideMe> {
	return http<{ guide: GuideMe }>('/api/guides/me/resubmit', {
		method: 'POST',
		token: requireToken()
	}).then((r) => r.guide);
}

export async function getGuideMeRequests(): Promise<GuideMeRequest[]> {
	return http<{ requests: GuideMeRequest[] }>('/api/guides/me/requests', {
		token: requireToken()
	}).then((r) => r.requests);
}

export async function acceptGuideRequest(id: number): Promise<GuideMeRequest> {
	return http<{ request: GuideMeRequest }>(`/api/guides/me/requests/${id}/accept`, {
		method: 'POST',
		token: requireToken()
	}).then((r) => r.request);
}

export async function declineGuideRequest(id: number, reason?: string): Promise<GuideMeRequest> {
	return http<{ request: GuideMeRequest }>(`/api/guides/me/requests/${id}/decline`, {
		method: 'POST',
		token: requireToken(),
		body: { reason }
	}).then((r) => r.request);
}

export async function completeGuideRequest(id: number): Promise<GuideMeRequest> {
	return http<{ request: GuideMeRequest }>(`/api/guides/me/requests/${id}/complete`, {
		method: 'POST',
		token: requireToken()
	}).then((r) => r.request);
}
