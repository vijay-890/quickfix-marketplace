// Tanglish: Login token verify panni protected routes and role permissions check pannum.

import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import RefreshSession from '../models/RefreshSession.js';
import AppError from '../utils/AppError.js';
import asyncHandler from '../utils/asyncHandler.js';

export const protect = asyncHandler(async (req, _res, next) => {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice(7)
    : null;
  if (!token) throw new AppError('Please sign in to continue', 401);

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (
      typeof payload.sub !== 'string' ||
      !/^[a-f\d]{24}$/i.test(payload.sub) ||
      typeof payload.sid !== 'string' ||
      !/^[a-f\d]{24}$/i.test(payload.sid)
    )
      throw new Error('Invalid token subject');
  } catch {
    throw new AppError('Your session is invalid or has expired', 401);
  }

  const user = await User.findById(payload.sub);
  if (!user || !user.isActive) throw new AppError('This account is unavailable', 401);
  const session = await RefreshSession.exists({
    _id: payload.sid,
    user: user._id,
    revokedAt: null,
    expiresAt: { $gt: new Date() },
  });
  if (!session) throw new AppError('Your session has been signed out or expired', 401);
  req.user = user;
  next();
});

export const allowRoles =
  (...roles) =>
  (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role))
      return next(new AppError('You do not have permission to do that', 403));
    next();
  };
