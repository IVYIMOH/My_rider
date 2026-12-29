import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import multer from 'multer';
import { ApiError } from '../errors';

export function notFoundHandler(_req: Request, res: Response): void {
	res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } });
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
	if (err instanceof ApiError) {
		res.status(err.status).json({ error: { code: err.code, message: err.message } });
		return;
	}
	if (err instanceof ZodError) {
		res.status(400).json({
			error: { code: 'VALIDATION_ERROR', message: 'Invalid request.', issues: err.issues }
		});
		return;
	}
	if (err instanceof multer.MulterError) {
		const tooLarge = err.code === 'LIMIT_FILE_SIZE';
		res.status(400).json({
			error: {
				code: tooLarge ? 'FILE_TOO_LARGE' : 'UPLOAD_ERROR',
				message: tooLarge
					? 'The uploaded file is too large.'
					: 'The upload could not be processed.'
			}
		});
		return;
	}
	console.error(err);
	res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } });
}
