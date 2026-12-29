import type { SocialPlatform } from '../types';

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const MAX_LICENSE_BYTES = 5 * 1024 * 1024;
export const MAX_PHOTOS_PER_GUIDE = 6;

export const SOCIAL_PLATFORMS = ['instagram', 'facebook', 'tiktok', 'x', 'youtube'] as const;

const PLATFORM_DOMAINS: Record<SocialPlatform, string[]> = {
	instagram: ['instagram.com'],
	facebook: ['facebook.com'],
	tiktok: ['tiktok.com'],
	x: ['x.com', 'twitter.com'],
	youtube: ['youtube.com', 'youtu.be']
};

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Detects the image type from file bytes instead of trusting the client MIME. */
export function sniffImageMime(data: Buffer): 'image/jpeg' | 'image/png' | 'image/webp' | null {
	if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
		return 'image/jpeg';
	}
	if (data.length >= PNG_SIGNATURE.length && data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
		return 'image/png';
	}
	if (
		data.length >= 12 &&
		data.subarray(0, 4).toString('ascii') === 'RIFF' &&
		data.subarray(8, 12).toString('ascii') === 'WEBP'
	) {
		return 'image/webp';
	}
	return null;
}

/** License documents may be an image or a PDF. */
export function sniffLicenseMime(data: Buffer): string | null {
	if (data.length >= 5 && data.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
	return sniffImageMime(data);
}

/**
 * Social links must be https and point at the platform's own domain (or a
 * subdomain of it, e.g. m.facebook.com). This prevents lookalike hosts such
 * as instagram.evil.example and plain-http links.
 */
export function isAllowedSocialUrl(platform: SocialPlatform, raw: string): boolean {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:') return false;
	const host = url.hostname.toLowerCase();
	return PLATFORM_DOMAINS[platform].some((domain) => host === domain || host.endsWith(`.${domain}`));
}
