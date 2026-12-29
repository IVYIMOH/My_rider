export const API_BASE: string = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8080';

export class ApiError extends Error {
	status: number;
	code: string;

	constructor(failure: { status: number; code: string; message: string }) {
		super(failure.message);
		this.name = 'ApiError';
		this.status = failure.status;
		this.code = failure.code;
	}
}

interface HttpOptions {
	method?: string;
	body?: unknown;
	token?: string | null;
}

/** Resolves a server-relative asset path (e.g. /api/guides/1/photos/2) to a full URL. */
export function apiUrl(path: string | null | undefined): string | null {
	if (!path) return null;
	if (/^https?:\/\//i.test(path)) return path;
	return `${API_BASE}${path}`;
}

async function failureFromResponse(res: Response, token?: string | null): Promise<ApiError> {
	let failure = { status: res.status, code: 'UNKNOWN', message: `Request failed (${res.status})` };
	try {
		const data = (await res.json()) as { error?: { code?: string; message?: string } };
		failure = {
			status: res.status,
			code: data.error?.code ?? 'UNKNOWN',
			message: data.error?.message ?? failure.message
		};
	} catch {
		// keep default
	}
	// A 401 on a request that carried a token means the session is no longer
	// valid (expired, or the account no longer exists). Drop it so gated
	// pages fall back to the phone sign-in instead of a dead error screen.
	if (token && res.status === 401) {
		const { logout } = await import('./auth');
		logout();
	}
	return new ApiError(failure);
}

export async function http<T>(path: string, options: HttpOptions = {}): Promise<T> {
	const headers: Record<string, string> = { 'Content-Type': 'application/json' };
	if (options.token) headers['Authorization'] = `Bearer ${options.token}`;

	let res: Response;
	try {
		res = await fetch(`${API_BASE}${path}`, {
			method: options.method ?? 'GET',
			headers,
			body: options.body !== undefined ? JSON.stringify(options.body) : undefined
		});
	} catch {
		throw new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'Cannot reach the server.' });
	}

	if (!res.ok) {
		throw await failureFromResponse(res, options.token);
	}

	if (res.status === 204) return undefined as T;
	return (await res.json()) as T;
}

/** Multipart upload helper — lets fetch set the multipart boundary itself. */
export async function httpForm<T>(
	path: string,
	form: FormData,
	options: { method?: string; token?: string | null } = {}
): Promise<T> {
	const headers: Record<string, string> = {};
	if (options.token) headers['Authorization'] = `Bearer ${options.token}`;

	let res: Response;
	try {
		res = await fetch(`${API_BASE}${path}`, {
			method: options.method ?? 'POST',
			headers,
			body: form
		});
	} catch {
		throw new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'Cannot reach the server.' });
	}

	if (!res.ok) throw await failureFromResponse(res, options.token);
	if (res.status === 204) return undefined as T;
	return (await res.json()) as T;
}

/** Fetches an auth-protected binary resource (private photos, license docs). */
export async function httpBlob(path: string, token?: string | null): Promise<Blob> {
	const headers: Record<string, string> = {};
	if (token) headers['Authorization'] = `Bearer ${token}`;

	let res: Response;
	try {
		res = await fetch(`${API_BASE}${path}`, { headers });
	} catch {
		throw new ApiError({ status: 0, code: 'NETWORK_ERROR', message: 'Cannot reach the server.' });
	}
	if (!res.ok) throw await failureFromResponse(res, token);
	return await res.blob();
}
