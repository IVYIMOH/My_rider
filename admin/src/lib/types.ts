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
	seats?: string;
}

export interface Driver {
	id: number;
	name: string;
	group: string | null;
	verified: boolean;
	rating: number;
	phone?: string;
	email?: string;
}

export type UserStatus = 'Active' | 'Pending' | 'Suspended';
export type UserRole = 'Tourist' | 'Driver' | 'Guide' | 'Admin';

export interface User {
	id: number;
	name: string;
	role: UserRole;
	status: UserStatus;
	joinedAt: string;
	emailVerified?: boolean;
	phoneVerified?: boolean;
	phone?: string;
}

export interface AuthUser {
	id: number;
	name: string;
	email: string;
	role: 'admin';
	status: string;
	emailVerified: boolean;
	createdAt: string;
}

export type GuideStatus = 'pending' | 'approved' | 'rejected' | 'suspended';
export type GuideRequestStatus = 'pending' | 'accepted' | 'declined' | 'cancelled' | 'completed';
export type GuideAssetStatus = 'pending' | 'approved' | 'pending_delete';
export type GuideRequestActorRole = 'tourist' | 'guide' | 'admin' | 'system';

export interface AdminGuide {
	id: number;
	userId: number;
	name: string;
	email: string | null;
	phone: string | null;
	approvedPhone: string | null;
	phoneVerified: boolean;
	bio: string;
	country: string;
	region: string;
	languages: string[];
	specialties: string[];
	dayRate: { amount: number; currency: string };
	licenseNumber: string;
	approvedLicenseNumber: string | null;
	license: { mime: string | null; sizeBytes: number | null; url: string } | null;
	pendingLicense: { mime: string | null; sizeBytes: number | null; url: string } | null;
	photos: Array<{
		id: number;
		url: string;
		mime: string;
		sizeBytes: number;
		position: number;
		status: GuideAssetStatus;
	}>;
	socials: Array<{ platform: string; url: string; status: GuideAssetStatus }>;
	consentPublish: boolean;
	status: GuideStatus;
	rejectionReason: string | null;
	pendingReview: boolean;
	changeRejectionReason: string | null;
	available: boolean;
	createdAt: string;
	updatedAt: string;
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

export interface AdminGuideRequest {
	id: number;
	guide: { id: number; name: string; phone: string | null; region: string };
	tourist: { id: number; name: string; phone: string | null };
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
