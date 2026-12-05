// Tanglish: Register, login, refresh/logout session, current user, and profile update API logic.

import jwt from 'jsonwebtoken';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import User from '../models/User.js';
import RefreshSession from '../models/RefreshSession.js';
import ProviderProfile from '../models/ProviderProfile.js';
import ServiceCategory from '../models/ServiceCategory.js';
import { ok } from '../utils/response.js';
import AppError from '../utils/AppError.js';
import asyncHandler from '../utils/asyncHandler.js';

const REFRESH_COOKIE = 'quickfix_refresh';
const refreshDays = Math.max(1, Number(process.env.JWT_REFRESH_EXPIRES_DAYS) || 7);
const refreshMaxAge = refreshDays * 24 * 60 * 60 * 1000;
const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
  path: '/api/auth',
  maxAge: refreshMaxAge,
});
const hashValue = (value) => createHash('sha256').update(value).digest('hex');
const getRefreshCookie = (req) =>
  req.headers.cookie
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${REFRESH_COOKIE}=`))
    ?.slice(REFRESH_COOKIE.length + 1) || null;
const safeUser = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  role: user.role,
  phone: user.phone,
  avatar: user.avatar,
});
const signAccessToken = (user, sessionId) =>
  jwt.sign(
    { sub: String(user._id), role: user.role, sid: String(sessionId) },
    process.env.JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    },
  );
const issueSession = async (user, res) => {
  const refreshToken = randomBytes(48).toString('hex');
  const csrfToken = randomBytes(32).toString('hex');
  const session = await RefreshSession.create({
    user: user._id,
    tokenHash: hashValue(refreshToken),
    csrfHash: hashValue(csrfToken),
    expiresAt: new Date(Date.now() + refreshMaxAge),
  });
  res.cookie(REFRESH_COOKIE, refreshToken, cookieOptions());
  return { token: signAccessToken(user, session._id), csrfToken };
};
const clearRefreshCookie = (res) =>
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
    path: '/api/auth',
  });
const verifyCsrf = (session, req) => {
  const supplied = req.get('x-csrf-token');
  if (!supplied || !/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const expectedHash = Buffer.from(session.csrfHash, 'hex');
  const suppliedHash = Buffer.from(hashValue(supplied), 'hex');
  return (
    expectedHash.length === suppliedHash.length && timingSafeEqual(expectedHash, suppliedHash)
  );
};

// Tanglish: Pudhu user validate panni customer/provider account create pannum.
export const register = asyncHandler(async (req, res) => {
  const { name, email, password, role = 'CUSTOMER' } = req.body;
  const safeRole = ['CUSTOMER', 'PROVIDER'].includes(String(role).toUpperCase())
    ? String(role).toUpperCase()
    : null;
  if (!safeRole) throw new AppError('Choose a customer or provider account', 400);
  const user = await User.create({ name, email, password, role: safeRole });
  if (safeRole === 'PROVIDER') await ProviderProfile.create({ user: user._id });
  const session = await issueSession(user, res);
  ok(res, { user: safeUser(user), ...session }, 'Your QuickFix account is ready', 201);
});

// Tanglish: Credentials verify panni short-lived access token + secure refresh cookie create pannum.
export const login = asyncHandler(async (req, res) => {
  const user = await User.findOne({ email: req.body.email.toLowerCase() }).select('+password');
  if (!user || !(await user.verifyPassword(req.body.password)))
    throw new AppError('Email or password is incorrect', 401);
  if (!user.isActive)
    throw new AppError('This account has been disabled. Contact support for help.', 403);
  const session = await issueSession(user, res);
  ok(res, { user: safeUser(user), ...session }, 'Welcome back');
});

// Tanglish: Expired access token-ku pudhu token issue panni refresh token rotate pannum.
export const refresh = asyncHandler(async (req, res) => {
  const rawToken = getRefreshCookie(req);
  if (!rawToken || !/^[a-f0-9]{96}$/i.test(rawToken)) {
    clearRefreshCookie(res);
    throw new AppError('Your session has expired. Please sign in again.', 401);
  }
  const session = await RefreshSession.findOne({
    tokenHash: hashValue(rawToken),
    expiresAt: { $gt: new Date() },
  }).populate('user');
  if (!session || !session.user?.isActive) {
    clearRefreshCookie(res);
    throw new AppError('Your session has expired. Please sign in again.', 401);
  }
  // A revoked token may be a parallel refresh request; don't clear a newer cookie.
  if (session.revokedAt)
    throw new AppError(
      'This refresh token has already been used. Please retry or sign in again.',
      401,
    );
  if (!verifyCsrf(session, req))
    throw new AppError('Session security check failed. Please retry.', 403);

  const nextRefreshToken = randomBytes(48).toString('hex');
  const nextCsrfToken = randomBytes(32).toString('hex');
  const nextHash = hashValue(nextRefreshToken);
  const revoked = await RefreshSession.findOneAndUpdate(
    { _id: session._id, revokedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { revokedAt: new Date(), replacedByHash: nextHash } },
    { new: true },
  );
  if (!revoked)
    throw new AppError(
      'This refresh token has already been used. Please retry or sign in again.',
      401,
    );
  const nextSession = await RefreshSession.create({
    user: session.user._id,
    tokenHash: nextHash,
    csrfHash: hashValue(nextCsrfToken),
    expiresAt: new Date(Date.now() + refreshMaxAge),
  });
  res.cookie(REFRESH_COOKIE, nextRefreshToken, cookieOptions());
  ok(
    res,
    { token: signAccessToken(session.user, nextSession._id), csrfToken: nextCsrfToken },
    'Session refreshed',
  );
});

// Tanglish: Current refresh session revoke panni browser cookie clear pannum.
export const logout = asyncHandler(async (req, res) => {
  const rawToken = getRefreshCookie(req);
  if (rawToken && /^[a-f0-9]{96}$/i.test(rawToken)) {
    const session = await RefreshSession.findOne({
      tokenHash: hashValue(rawToken),
      revokedAt: null,
    });
    if (session && !verifyCsrf(session, req))
      throw new AppError('Session security check failed. Please retry.', 403);
    if (session) {
      session.revokedAt = new Date();
      await session.save();
    }
  }
  clearRefreshCookie(res);
  ok(res, null, 'You have been signed out');
});

// Tanglish: Current signed-in user details return pannum.
export const me = asyncHandler(async (req, res) => {
  const profile =
    req.user.role === 'PROVIDER'
      ? await ProviderProfile.findOne({ user: req.user._id }).populate(
          'categories',
          'name icon slug',
        )
      : null;
  ok(res, { user: safeUser(req.user), profile });
});

// Tanglish: Current user profile fields update pannum.
export const updateMe = asyncHandler(async (req, res) => {
  const fields = {};
  for (const key of ['name', 'phone']) if (req.body[key] !== undefined) fields[key] = req.body[key];
  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: fields },
    { new: true, runValidators: true },
  );
  let profile = null;
  if (req.user.role === 'PROVIDER') {
    const permitted = [
      'bio',
      'skills',
      'categories',
      'experienceYears',
      'hourlyRate',
      'serviceArea',
    ];
    const update = Object.fromEntries(
      permitted.filter((k) => req.body[k] !== undefined).map((k) => [k, req.body[k]]),
    );
    if (update.categories) {
      if (!Array.isArray(update.categories) || update.categories.length > 12)
        throw new AppError('Choose up to 12 service categories', 400);
      const valid = await ServiceCategory.countDocuments({
        _id: { $in: update.categories },
        isActive: true,
      });
      if (valid !== new Set(update.categories.map(String)).size)
        throw new AppError('One or more selected service categories are unavailable', 400);
    }
    if (update.skills && (!Array.isArray(update.skills) || update.skills.length > 20))
      throw new AppError('Choose up to 20 skills', 400);
    profile = await ProviderProfile.findOneAndUpdate(
      { user: user._id },
      { $set: update },
      { new: true, runValidators: true },
    ).populate('categories', 'name icon slug');
  }
  ok(res, { user: safeUser(user), profile }, 'Profile saved');
});
