import { HttpError } from './HttpError.js';
export const MAX_AVATAR_BYTES = 150 * 1024;
function invalid(message) { throw new HttpError(400, message); }
function object(body) { if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Invalid profile details'); }
export function profileFields(body) {
  object(body);
  if (Object.keys(body).some(k => !['name','avatar'].includes(k))) invalid('Only name and profile photo may be changed');
  const result = {};
  if ('name' in body) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100 || /[\x00-\x1f\x7f]/.test(body.name)) invalid('Enter a valid name (1–100 characters)');
    result.name = body.name.trim();
  }
  if ('avatar' in body) {
    if (body.avatar === '') result.avatar = '';
    else {
      if (typeof body.avatar !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(body.avatar)) invalid('Upload a valid JPEG profile photo');
      const encoded = body.avatar.slice('data:image/jpeg;base64,'.length);
      if (encoded.length > Math.ceil(MAX_AVATAR_BYTES / 3) * 4) invalid('Profile photo is too large');
      const bytes = Buffer.from(encoded,'base64');
      if (bytes.length < 4 || bytes.length > MAX_AVATAR_BYTES || bytes.toString('base64') !== encoded || bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255 || bytes.at(-2) !== 255 || bytes.at(-1) !== 217) invalid('Invalid JPEG profile photo');
      result.avatar = body.avatar;
    }
  }
  if (!Object.keys(result).length) invalid('No profile changes provided');
  return result;
}
export function passwordFields(body) {
  object(body);
  if (Object.keys(body).some(k => !['currentPassword','newPassword','confirmPassword'].includes(k))) invalid('Invalid password change fields');
  const {currentPassword,newPassword,confirmPassword} = body;
  if (typeof currentPassword !== 'string' || !currentPassword || Buffer.byteLength(currentPassword,'utf8') > 72) invalid('Enter your current password');
  if (typeof newPassword !== 'string' || newPassword.length < 8 || Buffer.byteLength(newPassword,'utf8') > 72) invalid('New password must be at least 8 characters and at most 72 UTF-8 bytes');
  if (newPassword !== confirmPassword) invalid('New passwords do not match');
  if (currentPassword === newPassword) invalid('Choose a different password');
  return {currentPassword,newPassword};
}
export function currentRequesterName(request,names) {
  return names?.get(String(request?.requesterId)) || request?.requesterName || 'Unknown user';
}
